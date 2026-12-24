import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire, registerHooks, stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import fc from 'fast-check';
import pg from 'pg';
import { propertyOptions } from '../property-options.ts';
import { startLocalPostgres } from '../../scripts/local-postgres.ts';
import { migrate } from '../../src/server/db.ts';
import { createApp } from '../../src/server/app.ts';
import { findViolations } from '../../src/server/invariants.ts';
import { checkout, effectiveSale, emptyLine, refund, upgradeOrder } from '../../src/orders-domain.ts';
import type { CommandEvent, OrderV2, SaleV2 } from '../../src/orders-domain.ts';
import { signedDecimal } from '../../src/pos-domain.ts';
import type { Payment, PaymentMethod } from '../../src/pos-domain.ts';
import { decimal, formatted } from '../../src/catalog.ts';
import { addProductLine, checkoutSellers, fullOrderSelection } from '../../web/pos-ui.ts';

// Fuzzing de la Caja completa: el motor real del navegador (cifrado, IndexedDB, bloqueos y sincronización de fondo) contra
// la API real con PostgreSQL. Secuencias al azar de lo que hace un cajero (vender, dividir, canjear, devolver, mover efectivo,
// cerrar), mezcladas con cortes de internet, respuestas perdidas, respuestas lentas, dobles toques, fallos al guardar, dos
// navegadores en la misma caja y cambios desde Administración. Al volver internet, Caja y servidor deben contar lo mismo.
// Todos los datos son sintéticos. NATIVOS_FUZZ_RUNS cambia la cantidad de secuencias (la revisión semanal usa miles)
// y NATIVOS_FUZZ_MINUTES el tiempo máximo; NATIVOS_FUZZ_DEBUG=1 muestra cada paso y NATIVOS_FUZZ_TALLY=1, cuántas veces pasó cada cosa.

type Engine = typeof import('../../web/offline/engine.ts');
type State = Awaited<ReturnType<Engine['syncInBackground']>>;
type Net = 'ok' | 'offline' | 'lost' | 'error';
interface Browser {
  name: string; calls: Engine; records: Map<string, unknown>; cookies: Map<string, string>; locks: Map<string, Promise<unknown>>;
  net: Net; netFor: number; clock: number; failSave: boolean; held: (() => void)[] | null; ui: State | null; syncing: Promise<void> | null;
  retry: { key: string; id: string };
}
const context = new AsyncLocalStorage<{ browser: Browser; background?: boolean } | undefined>();
const here = () => { const value = context.getStore(); assert.ok(value, 'uso del navegador fuera de su contexto'); return value.browser; };

const HOST = '127.0.0.1:4391';
const realNow = Date.now.bind(Date);
let server: Awaited<ReturnType<typeof createApp>>;
let address = 0;

/** Lo mínimo del navegador que usa el motor de Caja, separado para cada navegador simulado. */
function installBrowserGlobals() {
  // El motor usa sintaxis que Node no ejecuta directamente; Vite la compila para el navegador.
  registerHooks({ load: (url, details, next) => url.includes('/web/offline/engine.ts')
    ? { format: 'module', shortCircuit: true, source: stripTypeScriptTypes(readFileSync(new URL(url.split('?')[0]!), 'utf8'), { mode: 'transform' }) } : next(url, details) });
  (globalThis as { require?: unknown }).require = createRequire(import.meta.url);
  const database = () => {
    const { records } = here(); const browser = here();
    return { close() {}, transaction: (_store: string, mode: string) => {
      const writes: [string, unknown][] = []; const tx: Record<string, unknown> = {
        objectStore: () => ({
          get: (key: string) => ({ result: records.get(key) }),
          put: (value: unknown, key: string) => { writes.push([key, value]); },
        }) };
      setImmediate(() => {
        if (mode === 'readwrite' && browser.failSave) { browser.failSave = false; (tx.onabort as () => void)?.(); return; }
        for (const [key, value] of writes) records.set(key, value);
        (tx.oncomplete as () => void)?.();
      });
      return tx;
    } };
  };
  const define = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  define('indexedDB', { open: () => { const request: { result?: unknown; onsuccess?: () => void } = {}; const db = database(); setImmediate(() => { request.result = db; request.onsuccess?.(); }); return request; } });
  define('localStorage', { setItem() {}, getItem: () => null });
  define('navigator', { locks: { request: (name: string, run: () => Promise<unknown>) => {
    const { locks } = here(); const next = (locks.get(name) ?? Promise.resolve()).then(run, run); locks.set(name, next.catch(() => undefined)); return next;
  } } });
  // Cada navegador puede tener el reloj corrido; el servidor (sin contexto) usa la hora real.
  Date.now = () => realNow() + (context.getStore()?.browser.clock ?? 0);
  define('fetch', async (url: string, init: { method: string; body?: string; headers: Record<string, string>; credentials?: string }) => {
    const store = context.getStore()!; const { browser } = store;
    const net = browser.net; if (net !== 'ok' && --browser.netFor <= 0) browser.net = 'ok';
    if (net === 'offline') throw new TypeError('Failed to fetch');
    if (store.background && browser.held) await new Promise<void>(release => browser.held!.push(release));
    if (net === 'error') return new Response('<html>502</html>', { status: 502 });
    const send = init.credentials !== 'omit';
    const r = await context.run(undefined, async () => await server.inject({ method: init.method as 'POST', url, ...(init.body === undefined ? {} : { payload: init.body }), remoteAddress: `10.${address >> 16 & 255}.${address >> 8 & 255}.${address++ & 255}`,
      headers: { ...init.headers, host: HOST, ...(send && browser.cookies.size ? { cookie: [...browser.cookies].map(c => c.join('=')).join('; ') } : {}) } }));
    assert.ok(r.statusCode < 500, `${init.method} ${url}: ${r.statusCode} ${r.body}`);
    if (net === 'lost') throw new TypeError('Failed to fetch');
    if (send) for (const cookie of r.cookies) if (cookie.value) browser.cookies.set(cookie.name, cookie.value); else browser.cookies.delete(cookie.name);
    return new Response(r.body, { status: r.statusCode });
  });
}

const step = fc.record({
  op: fc.oneof(
    { weight: 10, arbitrary: fc.constantFrom('add', 'add', 'quantity', 'edit', 'remove', 'metadata', 'prepare', 'cancel', 'tab', 'select', 'close-tab') },
    { weight: 9, arbitrary: fc.constantFrom('pay', 'pay', 'pay', 'redeem', 'refund', 'fix-payment') },
    { weight: 4, arbitrary: fc.constantFrom('cash', 'cash-fix', 'close', 'open') },
    { weight: 6, arbitrary: fc.constantFrom('sync', 'sync', 'slow-sync', 'slow-sync', 'answer') },
    { weight: 4, arbitrary: fc.constantFrom('offline', 'lost', 'server-error', 'online', 'save-fails', 'clock') },
    { weight: 4, arbitrary: fc.constantFrom('price', 'archive', 'count', 'purchase', 'void', 'recipe', 'rule', 'points', 'customer', 'seller') },
    { weight: 2, arbitrary: fc.constantFrom('resume', 'user', 'retry-business', 'cancel-redeem') }),
  who: fc.nat(3), a: fc.nat(9999), b: fc.nat(9999), c: fc.nat(9999), twice: fc.nat(4),
});
type Step = typeof step extends fc.Arbitrary<infer T> ? T : never;

/** Mensajes que la Caja muestra al cajero a propósito. Cualquier otro texto de error es un fallo. */
const unexpected = /undefined|not a function|Cannot read|JSON|null|NaN|is not|Falta la bodega|Falta la versión|No se encontró la versión|Acuse incorrecto|incomplet|Falta autorización|Falta el movimiento|Formato de/i;

// Fallos ya encontrados: siempre se repiten primero.
const go = (op: Step['op'], b = 1, a = 0, c = 0): Step => ({ op, who: 0, a, b, c, twice: 1 });
const known: [Step[]][] = [
  // 24-12-2026: el reloj del PC retrocede 3 h después de entrar; la comanda quedaba rechazada para siempre y trababa la fila.
  [[go('pay'), go('sync'), go('clock', 0, 60), go('add'), go('prepare'), go('close')]],
  // 24-12-2026: el reloj se adelanta 3 h; el cobro quedaba rechazado hasta que pasara esa hora y no dejaba vender.
  [[go('pay'), go('sync'), go('clock', 0, 180), go('add'), go('pay'), go('cash'), go('close')]],
];

const tally = new Map<string, number>();
const note = (text: string) => tally.set(text, (tally.get(text) ?? 0) + 1);
const pick = <T>(list: readonly T[], n: number): T | undefined => list.length ? list[n % list.length] : undefined;
const pesos = (n: number) => formatted(BigInt(n) * 1_000_000n);
const thousandths = (n: bigint) => formatted(n * 1000n);

test('Fuzzing de Caja: ventas, caja e inventario cuadran con el servidor tras cortes, dobles toques y cambios simultáneos', { timeout: 6 * 3600_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const cluster = await startLocalPostgres(resolve('.local/test-' + randomUUID()), { password: randomBytes(32).toString('hex') });
  const connect = (database: string) => { const pool = new pg.Pool({ ...cluster.connection, database, max: 6 }); pool.on('error', () => undefined); return pool; };
  const silenced = console.warn; console.warn = () => undefined;
  const debug = process.env.NATIVOS_FUZZ_DEBUG === '1';
  const realDate = Date.now;
  try {
    installBrowserGlobals();
    const engines = await Promise.all(['a', 'b'].map(id => import(new URL(`../../web/offline/engine.ts?browser=${id}`, import.meta.url).href) as Promise<Engine>));
    const makeBrowser = (i: number): Browser => ({ name: 'navegador ' + (i + 1), calls: engines[i]!, records: new Map(), cookies: new Map(), locks: new Map(), net: 'ok', netFor: 0, clock: 0, failSave: false, held: null, ui: null, syncing: null, retry: { key: '', id: '' } });
    const inside = <T>(browser: Browser, run: () => Promise<T>, background = false) => context.run({ browser, background }, run);

    // Base de partida: se prepara una vez y cada secuencia trabaja sobre una copia.
    await cluster.pool.query('CREATE DATABASE fuzz_base');
    const base = connect('fuzz_base'); await migrate(base);
    server = await createApp({ pool: base, origin: 'http://' + HOST, notificationScheduler: false });
    let adminCookie = '';
    const admin = async (method: 'POST' | 'PUT' | 'PATCH' | 'GET', url: string, payload?: object) => {
      const r = await server.inject({ method, url, ...(payload ? { payload } : {}), headers: { host: HOST, cookie: adminCookie, 'x-nativos-request': '1' } });
      assert.ok(r.statusCode < 500, `${method} ${url}: ${r.statusCode} ${r.body}`); return r;
    };
    const must = async (...args: Parameters<typeof admin>) => { const r = await admin(...args); assert.ok(r.statusCode < 300, `${args[1]}: ${r.statusCode} ${r.body}`); return r.json(); };
    const common = () => ({ operationId: randomUUID(), branchId: 'centro', reason: 'Prueba sintética de fuzzing' });
    const setup = await admin('POST', '/api/setup', { name: 'Dueña sintética', login: 'fuzz-owner', password }); assert.equal(setup.statusCode, 201, setup.body);
    adminCookie = `nativos_session=${setup.cookies[0]!.value}`;
    const product = async (i: number, price: string, tax: object | null, type = 'finished') => (await must('POST', '/api/products', { ...common(), type, name: `Producto ${i}`, reference: `F-${i}`, category: 'Pruebas', presentation: 'Unidad', unit: 'unit', price, tax, description: '' })).id as string;
    const finished = [await product(0, '3500', { label: 'IVA 19%', rate: '19', exempt: false }), await product(1, '12900', null), await product(2, '33', { label: 'Exento', rate: '0', exempt: true })];
    const prepared = await product(3, '7450', { label: 'IVA 8%', rate: '8', exempt: false }, 'prepared');
    const raw = (await must('POST', '/api/items', { ...common(), name: 'Pulpa sintética', reference: 'F-R', kind: 'raw', baseUnit: 'g' })).id as string;
    const recipe = (expectedActiveVersion: number, grams: number) => ({ ...common(), name: 'Receta', instructions: '', state: 'active', expectedActiveVersion,
      lines: [{ id: 'pulpa', itemId: raw, quantity: String(grams), unit: 'g', conversion: null, kind: 'ingredient' }],
      options: [{ id: 'extra', name: 'Adicional', kind: 'addition', replacesLineId: null, price: '1500', line: { id: 'extra-linea', itemId: raw, quantity: '15', unit: 'g', conversion: null, kind: 'ingredient' } }] });
    await must('POST', `/api/products/${prepared}/recipes`, recipe(0, 120));
    const supplier = (await must('POST', '/api/suppliers', { ...common(), name: 'Proveedor sintético' })).id as string;
    const customers: string[] = [];
    for (const n of [1, 2]) customers.push((await must('POST', '/api/customers', { operationId: randomUUID(), branchId: 'centro', name: `Cliente ${n}`, document: `F-${n}`, phone: '3000000000', email: '', address: '' })).id);
    await must('POST', '/api/loyalty/enroll', { operationId: randomUUID(), branchId: 'centro', customerId: customers[0] });
    await must('POST', '/api/loyalty/adjust', { operationId: randomUUID(), branchId: 'centro', customerId: customers[0], delta: '500', reason: 'Saldo inicial sintético' });
    for (const name of ['Vendedora uno', 'Vendedor dos']) await must('POST', '/api/sellers', { operationId: randomUUID(), name, active: true, branchIds: ['centro'], reason: 'Alta sintética' });
    await must('POST', '/api/users', { name: 'Cajero sintético', login: 'fuzz-cashier', password, role: 'cashier', branchIds: ['centro'], reason: 'Alta sintética' });
    const readyBrowsers = [0, 1].map(makeBrowser);
    for (const browser of readyBrowsers) await inside(browser, () => browser.calls.browserCall('/login', { login: 'fuzz-owner', password }));
    await server.close(); await base.end();
    const ready = readyBrowsers.map(b => ({ records: [...b.records], cookies: [...b.cookies] }));

    // Al vencer el tiempo no empiezan más secuencias; una que falle deja de reducirse y se informa la más corta hallada.
    let run = 0; const deadline = realNow() + Number(process.env.NATIVOS_FUZZ_MINUTES ?? 5) * 60_000;
    const sequence = async (steps: Step[]) => {
      if (realNow() > deadline) return;
      const name = 'fuzz_' + ++run; if (run % 100 === 0) console.log(`${run} secuencias`); await cluster.pool.query(`CREATE DATABASE ${name} TEMPLATE fuzz_base`);
      const pool = connect(name); server = await createApp({ pool, origin: 'http://' + HOST, notificationScheduler: false });
      const browsers = ready.map((r, i) => Object.assign(makeBrowser(i), { records: new Map(r.records), cookies: new Map(r.cookies) }));
      const q = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rows as T[];
      const log: string[] = []; const trace = (text: string) => { log.push(text); if (debug) console.log(text); };
      const confirmed = new Map<string, SaleV2>(); let conflict = false;

      const releaseNow = (b: Browser) => { const waiting = b.held ?? []; b.held = null; for (const go of waiting) go(); };
      const refresh = async (b: Browser) => { b.ui = await b.calls.browserCall<State>('/v2/state'); };
      /** Un toque del cajero: como en Pos.tsx, conserva el identificador hasta que la acción termina bien. */
      const tap = async (b: Browser, label: string, path: string, body: Record<string, unknown>, twice = false) => {
        const key = JSON.stringify({ path, ...body }); if (b.retry.key !== key) b.retry = { key, id: randomUUID() };
        const id = b.retry.id; const call = () => b.calls.browserCall<{ sale?: SaleV2; shiftReceipt?: unknown }>(path, { ...body, operationId: id });
        // Si la acción espera a que termine una sincronización lenta, la respuesta llega.
        const wake = setTimeout(() => releaseNow(b), 40);
        try {
          const results = await Promise.allSettled(twice ? [call(), call()] : [call()]);
          const done = results.find(r => r.status === 'fulfilled');
          if (!done) throw (results[0] as PromiseRejectedResult).reason;
          b.retry = { key: '', id: '' }; note(`${label} · bien`); trace(`${b.name} ${label}: bien`);
          for (const r of results) if (r.status === 'fulfilled' && r.value?.sale) { const before = confirmed.get(id); if (before) assert.equal(r.value.sale.total, before.total, 'doble toque con otro total'); confirmed.set(id, r.value.sale); }
          return done.value;
        } catch (e) {
          const error = e as Error; note(`${label} · ${error.message}`); trace(`${b.name} ${label}: ${error.message}`);
          if (error instanceof assert.AssertionError || error instanceof TypeError || error instanceof RangeError || unexpected.test(error.message)) throw new Error(`${label}: ${error.message}`, { cause: error });
          return null;
        } finally { clearTimeout(wake); await refresh(b).catch(e => { if ((e as Error).message !== 'Inicia sesión en esta caja.') throw e; b.ui = null; }); }
      };
      const send = (b: Browser, label: string, event: CommandEvent, twice = false) => tap(b, label, '/v2/command', { event }, twice);
      const startSync = (b: Browser, slow: boolean) => {
        if (slow && !b.held && !b.syncing) b.held = [];
        // La pantalla recibe el resultado cuando termina, sin detener la venta.
        const run = inside(b, async () => { try { const next = await b.calls.browserCall<State>('/sync'); if (b.ui) b.ui = next; } catch (e) { note(`sync · ${(e as Error).message}`); assert.ok(!(e instanceof TypeError) && !(e instanceof assert.AssertionError), String((e as Error).stack)); } }, true);
        const mine: Promise<void> = run.finally(() => { if (b.syncing === mine) b.syncing = null; }); b.syncing = mine; mine.catch(() => undefined); return mine;
      };
      const saleOf = (order: OrderV2, s: State, selection: { lineId: string; quantity: string }[], tip: { kind: 'amount' | 'percent'; value: string }, shipping: string, customerId: string | null, points: string) => {
        const member = s.loyalty?.members.find(m => m.customerId === customerId);
        return checkout(order, selection, s.orderSnapshots, tip, shipping, undefined, member && s.loyalty ? { rule: s.loyalty.rule, redeemedPoints: points, knownBalance: member.balance, memberSince: member.enrolledAtMs } : undefined).sale;
      };
      const paymentsFor = (total: string, a: number, b: number): Payment[] => {
        const due = decimal(total), whole = due / 1_000_000n, other = pick(['card', 'transfer', 'breb', 'daviplata', 'nequi'] as PaymentMethod[], a)!;
        if (a % 3 === 0) return [{ method: 'cash', received: formatted(due + BigInt(b % 4) * 5_000_000_000n) }];
        if (a % 3 === 1 || whole < 2n) return [{ method: other, received: total }];
        const digital = BigInt(b) % whole; return [{ method: other, received: formatted(digital * 1_000_000n) }, { method: 'cash', received: formatted(due - digital * 1_000_000n + BigInt(b % 2) * 1_000_000_000n) }];
      };

      const act = async (st: Step, b: Browser) => {
        const { op, a, c } = st, n = st.b, twice = st.twice === 0;
        if (!b.ui) { await tap(b, 'login', '/login', { login: st.who > 1 ? 'fuzz-cashier' : 'fuzz-owner', password }); if (!b.ui) return; }
        const s = b.ui!, order = s.order, own = s.shift?.actorId === s.user.id, locked = Boolean(s.redemptionPending) || s.reconciliationRequired;
        const line = pick(order.lines, a);
        switch (op) {
          case 'add': case 'quantity': case 'edit': case 'metadata': {
            if (locked || s.noOpenSale || !s.snapshot) return;
            const sellable = s.snapshot.products.filter(p => p.sellable);
            if (op === 'add' || !line && op !== 'metadata') {
              const p = pick(sellable, a); if (!p) return;
              const next = emptyLine({ id: randomUUID(), productId: p.id, snapshotId: s.snapshot.id, quantity: p.type === 'prepared' && n % 5 === 0 ? '2' : '1', optionIds: p.type === 'prepared' && c % 2 ? ['extra'] : [] });
              await send(b, 'agregar', { kind: 'order.save', order: { ...order, lines: p.type === 'prepared' ? [...order.lines, next] : addProductLine(order.lines, next) } }, twice);
            } else if (op === 'quantity') {
              const q = n % 3 === 0 ? decimal(line!.quantity) + 1_000_000n : n % 3 === 1 ? BigInt(c % 7000 + 1) * 1000n : BigInt(c % 9 + 1) * 1_000_000n;
              await send(b, 'cantidad', { kind: 'order.save', order: { ...order, lines: order.lines.map(l => l.id === line!.id ? { ...l, quantity: formatted(q) } : l) } }, twice);
            } else if (op === 'edit') {
              const discount = n % 2 ? { kind: 'percent' as const, value: String(c % 101) } : { kind: 'amount' as const, value: String(c % 4000) };
              await send(b, 'descuento', { kind: 'order.save', order: { ...order, lines: order.lines.map(l => l.id === line!.id ? { ...l, discount, notes: c % 3 ? '' : 'Sin azúcar' } : l) } });
            } else {
              const delivery = a % 2 === 0;
              await send(b, 'datos', { kind: 'order.save', order: { ...order, customerId: n % 3 ? customers[n % 2]! : null, mode: delivery ? 'delivery' : 'counter', address: delivery ? 'Dirección sintética' : '', shipping: delivery ? String(c % 9000) : '0' } });
            }
            return;
          }
          case 'remove': if (!locked && line) await send(b, 'quitar', { kind: 'order.cancel', orderId: order.id, revision: order.revision, lines: [{ lineId: line.id, quantity: line.quantity, preparedQuantity: '0' }], reason: 'Producto retirado' }, twice); return;
          case 'prepare': if (!locked && order.lines.length) await send(b, 'comanda', { kind: 'order.prepare', orderId: order.id, revision: order.revision }, twice); return;
          case 'cancel': {
            if (locked || !line) return; const whole = decimal(line.quantity) / 1000n, take = (BigInt(n) % whole + 1n) * 1000n, sent = decimal(line.sentQuantity);
            const made = (take < sent ? take : sent) * BigInt(c % 3) / 2n / 1000n * 1000n;
            await send(b, 'cancelar', { kind: 'order.cancel', orderId: order.id, revision: order.revision, lines: [{ lineId: line.id, quantity: formatted(take), preparedQuantity: formatted(made) }], reason: 'Cancelación sintética' }); return;
          }
          case 'tab': if (locked || !s.snapshot) return;
            if (!s.orders.length && !s.noOpenSale) await send(b, 'pestaña', { kind: 'order.save', order });
            await send(b, 'pestaña', { kind: 'order.save', order: upgradeOrder({ id: randomUUID(), revision: 0, snapshotId: s.snapshot.id, lines: [] }) }); return;
          case 'select': { const other = pick(s.orders, a); if (other) await tap(b, 'elegir pestaña', '/v2/select', { orderId: other.id }); return; }
          case 'close-tab': { const empty = s.orders.find(o => !o.lines.length); if (!locked && empty) await send(b, 'cerrar pestaña', { kind: 'order.cancel', orderId: empty.id, revision: empty.revision, lines: [], reason: 'Cierre de pedido vacío' }); return; }
          case 'pay': case 'redeem': {
            if (!s.shift && !s.otherBrowserShift && s.canCharge && !locked) { await tap(b, 'abrir turno', '/shift/open', { openingCash: String(c * 10) }, twice); return act({ ...st, op: 'add' }, b); }
            if (locked || !s.canCharge || !own || !order.lines.length) return;
            const { sellers, preferred } = checkoutSellers(s.snapshot, s.lastSellerId), seller = preferred ?? pick(sellers, a); if (!seller || !s.snapshot) return;
            const partial = n % 3 === 0;
            const selection = (partial ? order.lines.filter((_, i) => (c >> i) % 2 === 0).map((l, i) => ({ lineId: l.id, quantity: thousandths(BigInt(n + i) % (decimal(l.quantity) / 1000n) + 1n) })) : fullOrderSelection(order)); if (!selection.length) return;
            const finishes = selection.length === order.lines.length && selection.every(p => p.quantity === order.lines.find(l => l.id === p.lineId)!.quantity);
            const shipping = finishes ? order.shipping : '0', tip = c % 4 === 0 ? { kind: 'percent' as const, value: '10' } : { kind: 'amount' as const, value: String(c % 4 === 1 ? c % 3000 : 0) };
            const customerId = op === 'redeem' ? customers[0]! : order.customerId; let points = '0';
            try {
              if (op === 'redeem' && s.loyalty) {
                const member = s.loyalty.members.find(m => m.customerId === customerId), products = decimal(saleOf(order, s, selection, tip, shipping, null, '0').products);
                const limit = products * BigInt(s.loyalty.rule.maxPercent) / 100n / decimal(s.loyalty.rule.pointValue), balance = BigInt(member?.balance ?? '0'), room = limit < balance ? limit : balance;
                if (room > 0n) points = String(BigInt(a) % room + 1n);
              }
              const total = saleOf(order, s, selection, tip, shipping, customerId, points).total;
              await send(b, points === '0' ? 'cobrar' : 'canjear', { kind: 'sale.split', orderId: order.id, revision: order.revision, selection, customerId, tip, shipping, payments: paymentsFor(total, a, n), sellerId: seller.id, sellerSnapshotId: s.snapshot.id,
                ...(points === '0' ? {} : { points, ruleId: s.loyalty!.rule.id }) }, twice);
            } catch (e) { if ((e as Error).name !== 'CatalogError' && !/CatalogError/.test(String((e as Error).constructor.name))) throw e; note(`cobro sin vista previa · ${(e as Error).message}`); if (unexpected.test((e as Error).message)) throw e; }
            return;
          }
          case 'refund': {
            const sale = pick(s.sales, a); if (!s.canRefund || locked || !own || !sale) return;
            const before = s.refunds.filter(r => r.saleId === sale.id);
            const lines = sale.lines.flatMap((l, i) => { const left = decimal(l.quantity) - before.flatMap(r => r.lines).filter(x => x.lineId === l.id).reduce((sum, x) => sum + decimal(x.quantity), 0n);
              if (left <= 0n || (n >> i) % 3 === 0) return []; return [{ lineId: l.id, quantity: c % 2 ? formatted(left) : thousandths(BigInt(c) % (left / 1000n) + 1n), recoverable: l.productType === 'finished' && (a + i) % 2 === 0 }]; });
            const tip = n % 2 ? formatted(decimal(sale.tipPaid) - before.reduce((sum, r) => sum + decimal(r.tip), 0n)) : '0';
            const event = { kind: 'sale.refund' as const, saleId: sale.id, lines, tip, shipping: '0', payments: [] as Payment[], reason: 'Devolución sintética' };
            let total: string; try { total = refund(sale, before, event, false).total; } catch { return; }
            await send(b, 'devolver', { ...event, payments: [{ method: a % 2 ? 'cash' : 'nequi', received: total }] }, twice); return;
          }
          case 'fix-payment': { const id = pick(s.correctableSaleIds, a), sale = s.sales.find(x => x.id === id); if (!sale || locked || !own || !s.canCharge) return;
            await send(b, 'corregir medio', { kind: 'sale.payment_correction', saleId: sale.id, payments: paymentsFor(sale.total, n % 3 === 0 ? 1 : n, 0).map((p, _, all) => all.length === 1 ? { ...p, received: sale.total } : p), reason: 'Medio equivocado' }, twice); return; }
          case 'cash': if (s.canCashMovement && own) await tap(b, 'efectivo', '/cash/movement', { class: pick(['income', 'withdrawal', 'expense'], a), method: n % 4 ? 'cash' : 'card', amount: String(c + 1), reason: 'Movimiento sintético', reversesMovementId: null }, twice); return;
          case 'cash-fix': { const m = pick(s.cashMovements.filter(x => x.class !== 'correction'), a); if (m && s.canCashMovement && own) await tap(b, 'corregir efectivo', '/cash/movement', { class: 'correction', method: m.method, amount: m.amount, reason: 'Corrección sintética', reversesMovementId: m.id }, twice); return; }
          case 'open': if (!s.shift && !s.otherBrowserShift && s.canCharge && !locked) await tap(b, 'abrir turno', '/shift/open', { openingCash: String(c * 10) }, twice); return;
          case 'close': if (own && !locked && n % 2) await tap(b, 'cerrar turno', '/shift/close', { counted: c % 2 ? formatted(signedDecimal(s.shift!.expected) > 0n ? signedDecimal(s.shift!.expected) : 0n) : String(c) }, twice); return;
          case 'resume': if (s.canResumeShift && s.online) await tap(b, 'continuar turno', '/shift/resume', {}); return;
          case 'user': if (a % 3 === 0) { await tap(b, 'salir', '/logout', {}); await tap(b, 'login', '/login', { login: n % 2 ? 'fuzz-cashier' : 'fuzz-owner', password }); } return;
          case 'retry-business': if (s.reconciliationRequired && s.canRetryBusinessRejection && s.pending[0]!.errorCode === 'shift_conflict') conflict = true;
            if (s.reconciliationRequired && s.canRetryBusinessRejection && conflict) await tap(b, 'apartar', '/sync/retry-business', {}); return;
          case 'cancel-redeem': if (s.redemptionPending?.actorId === s.user.id) await tap(b, 'resolver canje', '/loyalty/resolve', { cancel: a % 2 === 0 }); return;
          case 'sync': releaseNow(b); await startSync(b, false); return;
          case 'slow-sync': void startSync(b, true); await new Promise(done => setTimeout(done, a % 12)); return;
          case 'answer': releaseNow(b); if (b.syncing) await b.syncing; return;
          case 'offline': b.net = 'offline'; b.netFor = a % 12 + 1; return;
          case 'lost': b.net = 'lost'; b.netFor = a % 3 + 1; return;
          case 'server-error': b.net = 'error'; b.netFor = a % 3 + 1; return;
          case 'online': b.net = 'ok'; return;
          case 'save-fails': b.failSave = true; return;
          // Windows corrige la hora del PC: segundos o minutos casi siempre, a veces horas.
          case 'clock': b.clock = (a % 240 - 120) * (n % 4 ? 1000 : 180_000); return;
        }
        await context.run(undefined, () => manage(st));
      };

      /** Cambios desde Administración mientras la Caja trabaja. */
      const manage = async ({ op, a, b: n, c }: Step) => {
        const item = pick(finished, a)!;
        const current = async (id: string) => (await q<{ data: { price: string; name: string; reference: string; category: string; presentation: string; unit: string; tax: unknown; description: string; type: string; version: number }; archived: boolean }>('SELECT v.data,p.archived_at IS NOT NULL AS archived FROM catalog_products p JOIN product_versions v ON v.product_id=p.id AND v.version=p.current_version WHERE p.id=$1', [id]))[0]!;
        let r: { statusCode: number; body: string } | null = null;
        if (op === 'price') { const id = pick([...finished, prepared], a)!, { data: p } = await current(id); r = await admin('PUT', `/api/products/${id}`, { ...common(), name: p.name, reference: p.reference, category: p.category, presentation: p.presentation, unit: p.unit, tax: p.tax, description: p.description, price: String(c % 20000 + 1), expectedVersion: p.version }); }
        if (op === 'archive') { const p = await current(finished[2]!); r = await admin('POST', `/api/products/${finished[2]}/${p.archived ? 'restore' : 'archive'}`, { ...common(), expectedVersion: p.data.version }); }
        if (op === 'recipe') { const [row] = await q<{ v: number }>('SELECT active_recipe_version AS v FROM catalog_products WHERE id=$1', [prepared]); r = await admin('POST', `/api/products/${prepared}/recipes`, recipe(row!.v, n % 300 + 1)); }
        if (op === 'count') r = await admin('POST', '/api/warehouses/centro-venta/counts', { ...common(), lines: [{ itemId: item, quantity: String(n % 100), unit: 'unit', conversion: null }] });
        if (op === 'purchase') {
          const [shift] = await q<{ id: string }>("SELECT id FROM pos_shifts WHERE device_id='centro-caja' AND closed_at IS NULL"), cash = shift && c % 3 > 0;
          r = await admin('POST', '/api/purchases', { ...common(), supplierId: supplier, warehouseId: 'centro-venta', purchasedOn: '2026-12-01', paymentMethod: cash ? 'caja' : 'Efectivo', ...(cash ? { cashShiftId: shift.id } : {}), paidAmount: pesos((n % 5 + 1) * (a + 1)),
            lines: [{ itemId: item, quantity: String(n % 5 + 1), unit: 'unit', conversion: null, unitPrice: String(a + 1) }] });
        }
        if (op === 'void') { const purchase = pick(await q<{ id: string }>('SELECT id FROM purchases ORDER BY created_at,id'), a); if (purchase) r = await admin('POST', `/api/purchases/${purchase.id}/void`, common()); }
        if (op === 'rule') r = await admin('POST', '/api/loyalty/rules', { operationId: randomUUID(), branchId: 'centro', earnEvery: String(a % 3000 + 1), pointValue: String(n % 40 + 1), maxPercent: String(c % 100 + 1), reason: 'Regla sintética' });
        if (op === 'points') r = await admin('POST', '/api/loyalty/adjust', { operationId: randomUUID(), branchId: 'centro', customerId: customers[0], delta: String(n % 2 ? a % 400 + 1 : -(a % 400 + 1)), reason: 'Ajuste sintético' });
        if (op === 'customer') r = await admin('POST', '/api/loyalty/enroll', { operationId: randomUUID(), branchId: 'centro', customerId: customers[1] });
        if (op === 'seller') { const row = pick(await q<{ data: { id: string; name: string; active: boolean; branchIds: string[]; version: number } }>('SELECT v.data FROM sellers s JOIN seller_versions v ON v.seller_id=s.id AND v.version=s.current_version ORDER BY s.name'), a)!.data;
          r = await admin('PATCH', `/api/sellers/${row.id}`, { operationId: randomUUID(), name: row.name, active: a % 2 ? true : !row.active, branchIds: row.branchIds, expectedVersion: row.version, reason: 'Cambio sintético' }); }
        if (r) { const code = r.statusCode < 300 ? 'bien' : `${r.statusCode} ${r.body}`; note(`administración ${op} · ${code}`); trace(`administración ${op}: ${code}`); }
      };

      const settle = async () => {
        for (const b of browsers) { b.net = 'ok'; b.failSave = false; b.clock = 0; releaseNow(b); if (b.syncing) await b.syncing; }
        for (const b of browsers) await inside(b, async () => {
          if (!b.ui) { await tap(b, 'login', '/login', { login: 'fuzz-owner', password }); assert.ok(b.ui, `${b.name}: no pudo entrar al volver internet`); }
          for (let i = 0; i < 12; i++) {
            await startSync(b, false); await refresh(b); const s = b.ui!;
            if (s.reconciliationRequired) {
              note(`conciliación · ${s.pending[0]!.errorCode} · ${s.pending[0]!.error}`); trace(`${b.name} conciliación: ${s.pending[0]!.errorCode} ${s.pending[0]!.error}`);
              // Solo dos navegadores que abren o cierran la misma caja sin verse pueden chocar; lo demás que se aparta es consecuencia de ese primer choque.
              if (s.pending[0]!.errorCode === 'shift_conflict') conflict = true;
              assert.ok(conflict && !unexpected.test(s.pending[0]!.error ?? ''), `${b.name}: el servidor rechazó una operación que la Caja confirmó: ${s.pending[0]!.errorCode} ${s.pending[0]!.error}`);
              assert.ok(s.canRetryBusinessRejection || s.canRetryAuthorizationRejection, `${b.name}: caja trabada sin salida: ${s.pending[0]!.errorCode} ${s.pending[0]!.error}`);
              await tap(b, 'apartar', s.canRetryBusinessRejection ? '/sync/retry-business' : '/sync/retry-authorization', {}); continue;
            }
            if (s.redemptionPending) { await tap(b, 'resolver canje', '/loyalty/resolve', { cancel: i > 0 }); continue; }
            if (!s.pending.length) break;
          }
          assert.deepEqual([b.ui!.pending, b.ui!.redemptionPending], [[], null], `${b.name}: con internet, la fila no se vacía`);
        });
        // El segundo navegador pudo cambiar algo que el primero todavía no ve.
        for (const b of browsers) await inside(b, async () => { await startSync(b, false); await refresh(b); });
      };

      const compare = async () => {
        assert.deepEqual(await findViolations(pool), []);
        const quarantined = new Set((await q<{ id: string }>('SELECT operation_id AS id FROM pos_quarantine')).map(r => r.id));
        const sales = new Map((await q<{ id: string; data: SaleV2 }>('SELECT id,data FROM pos_sales')).map(r => [r.id, r.data]));
        for (const [id, sale] of confirmed) if (!quarantined.has(id)) {
          const central = sales.get(id); assert.ok(central, `la venta ${id} que vio el cajero no está en el servidor`);
          assert.deepEqual([central.total, central.change, central.cashApplied, central.payments, central.consumption, central.receiptNumber], [sale.total, sale.change, sale.cashApplied, sale.payments, sale.consumption, sale.receiptNumber], 'venta distinta en el servidor');
        }
        const balances = new Map((await q<{ id: string; q: string }>("SELECT i.id,coalesce(b.quantity,0)::text AS q FROM inventory_items i LEFT JOIN inventory_balances b ON b.item_id=i.id AND b.warehouse_id='centro-venta'")).map(r => [r.id, signedDecimal(r.q)]));
        const [open] = await q<{ id: string; actor_id: string; expected: string }>(`SELECT id,actor_id,(opening_cash+(SELECT coalesce(sum(cash_applied),0) FROM pos_sales WHERE shift_id=s.id)+(SELECT coalesce(sum(cash_applied),0) FROM pos_refunds WHERE shift_id=s.id)
          +(SELECT coalesce(sum(cash_delta),0) FROM pos_cash_movements WHERE shift_id=s.id)+(SELECT coalesce(sum(cash_applied),0) FROM pos_payment_corrections WHERE shift_id=s.id))::text AS expected FROM pos_shifts s WHERE device_id='centro-caja' AND closed_at IS NULL`);
        const closed = new Map((await q<{ id: string; expected: string; difference: string }>('SELECT id,expected::text,difference::text FROM pos_shifts WHERE closed_at IS NOT NULL')).map(r => [r.id, r]));
        const orders = new Map((await q<{ id: string; data: OrderV2 }>('SELECT id,data FROM pos_orders_v2')).map(r => [r.id, r.data]));
        const points = new Map((await q<{ id: string; b: string }>('SELECT customer_id AS id,balance::text AS b FROM loyalty_members')).map(r => [r.id, r.b]));
        for (const b of browsers) {
          const s = b.ui!, same = (what: string, mine: unknown, central: unknown) => assert.deepEqual(mine, central, `${b.name}: ${what} distinto al servidor`);
          for (const row of s.stock) same(`inventario de ${row.itemId}`, signedDecimal(row.quantity), balances.get(row.itemId));
          for (const m of s.loyalty?.members ?? []) same('saldo de puntos', m.balance, points.get(m.customerId));
          for (const mine of s.sales) if (!quarantined.has(mine.id)) assert.ok(sales.has(mine.id), `${b.name}: muestra una venta que el servidor no tiene`);
          if (!quarantined.size) {
            if (s.shift) {
              same('turno abierto', s.shift.id, open?.id);
              // El turno de otro responsable se muestra solo como aviso: su detalle llega cuando esa persona entra.
              if (s.shift.actorId === s.user.id) same('efectivo esperado', signedDecimal(s.shift.expected), signedDecimal(open!.expected));
              const cash = s.currentShiftPreview!.payments.find(p => p.method === 'cash')!;
              if (s.shift.actorId === s.user.id) same('efectivo del resumen del turno', signedDecimal(s.shift.openingCash) + signedDecimal(cash.net), signedDecimal(open!.expected));
            }
            for (const o of s.orders) same('pedido abierto', o, orders.get(o.id));
            for (const r of s.shiftReceipts) { const central = closed.get(r.shiftId); assert.ok(central, `${b.name}: cierre que el servidor no tiene`);
              same('cierre', [signedDecimal(r.shift.expected), signedDecimal(r.shift.difference)], [signedDecimal(central.expected), signedDecimal(central.difference)]);
              const cash = r.payments.find(p => p.method === 'cash')!; same('efectivo del comprobante de cierre', signedDecimal(r.shift.openingCash) + signedDecimal(cash.net), signedDecimal(central.expected)); }
          }
          for (const sale of s.sales) assert.equal(sale.payments.reduce((sum, p) => sum + decimal(p.applied), 0n), decimal(effectiveSale(sale, []).total));
        }
      };

      try {
        for (const b of browsers) await inside(b, () => refresh(b));
        // El primer navegador hace la mayor parte del trabajo; el segundo interrumpe.
        const work = async () => { for (const st of steps) { const b = browsers[st.who === 3 ? 1 : 0]!; trace(`· ${b.name} ${st.op}`); await inside(b, () => act(st, b)); } await settle(); await compare(); };
        let watchdog: NodeJS.Timeout; const stuck = new Promise<never>((_, reject) => { watchdog = setTimeout(() => reject(new Error('La Caja quedó trabada: ninguna acción avanza.')), 60_000); });
        await Promise.race([work(), stuck]).finally(() => clearTimeout(watchdog));
      } catch (error) {
        (error as Error).message += `\nPasos:\n  ${log.join('\n  ')}`; throw error;
      } finally {
        for (const b of browsers) { releaseNow(b); await Promise.race([b.syncing?.catch(() => undefined), new Promise(done => setTimeout(done, 2000))]); }
        await server.close(); await pool.end(); await cluster.pool.query(`DROP DATABASE ${name} WITH (FORCE)`);
      }
    };
    await t.test('secuencias al azar', () => fc.assert(fc.asyncProperty(fc.array(step, { minLength: 10, maxLength: 60, size: 'max' }), sequence),
      { ...propertyOptions(Number(process.env.NATIVOS_FUZZ_RUNS ?? 12)), examples: known, endOnFailure: process.env.NATIVOS_FUZZ_SHRINK === '0' }));
    if (process.env.NATIVOS_FUZZ_RUNS) console.log(`${run} secuencias ejecutadas`);
    if (process.env.NATIVOS_FUZZ_TALLY) console.log([...tally].sort().map(([k, v]) => `${v}\t${k}`).join('\n'));
  } finally { console.warn = silenced; Date.now = realDate; await cluster.stop(); }
});
