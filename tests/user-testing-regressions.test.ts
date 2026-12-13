// Errores encontrados al usar el sistema como cajero (9-12-2026, prueba manual en producción).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { normalizeCop, addProductLine, matchesSearch, followTotal, pendingPointsText, formatCopInput, copFieldValue } from '../web/pos-ui.ts';
import { recentKey, compareRecent } from '../src/server/reports-api.ts';
import { propertyOptions } from './property-options.ts';

test('UAT-0912-01 (propiedad): un importe en pesos con puntos de miles conserva su valor', () => {
  const es = new Intl.NumberFormat('es-CO', { useGrouping: true, maximumFractionDigits: 0 });
  fc.assert(fc.property(fc.integer({ min: 0, max: 999_999_999_999 }), n => {
    assert.equal(Number(normalizeCop(es.format(n))), n);
    assert.equal(Number(normalizeCop(String(n))), n);
  }), propertyOptions());
  assert.equal(normalizeCop('50.000'), '50000');
  assert.equal(normalizeCop('1.250.000,5'), '1250000.5');
  assert.equal(normalizeCop('12,5'), '12.5');
  assert.equal(normalizeCop('15000.000000'), '15000.000000');
  assert.equal(normalizeCop('-500'), '-500');
});

test('UAT-0912-02 (propiedad): los informes de operaciones van de la más reciente a la más antigua', () => {
  fc.assert(fc.property(fc.array(fc.record({ id: fc.uuid(), at: fc.integer({ min: 1, max: 4_102_444_800_000 }) }), { maxLength: 40 }), rows => {
    const items = rows.map(r => ({ id: r.id, occurredAt: new Date(r.at).toISOString() }));
    const sorted = [...items].sort((a, b) => compareRecent(recentKey(a), recentKey(b)));
    for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i - 1]!.occurredAt >= sorted[i]!.occurredAt);
  }), propertyOptions());
  assert.ok(recentKey({ id: 'b', openedAt: '2026-12-08T20:11:30.000Z' }) > recentKey({ id: 'a', openedAt: '2026-11-18T09:39:41.000Z' }));
  assert.ok(recentKey({ id: 'p', purchasedOn: '2026-12-01' }) > recentKey({ id: 'q', purchasedOn: '2026-11-30' }));
  assert.match(recentKey({ id: 'x', occurredAtMs: 1796778000000 }), /^[0-9]{15}_x$/);
});

test('UAT-0912-03 (propiedad): tocar de nuevo un producto suma una unidad a su línea intacta', () => {
  const line = (id: string, extra: object = {}) => ({ id, productId: 'p', snapshotId: 's', quantity: '1', optionIds: [] as string[], notes: '', discount: { kind: 'amount', value: '0' }, sentQuantity: '0', ...extra });
  fc.assert(fc.property(fc.integer({ min: 1, max: 30 }), taps => {
    let lines = [line('l0')];
    for (let i = 1; i < taps; i++) lines = addProductLine(lines, line('l' + i));
    assert.equal(lines.length, 1); assert.equal(lines[0]!.quantity, String(taps));
  }), propertyOptions());
  for (const changed of [{ notes: 'sin hielo' }, { sentQuantity: '1' }, { discount: { kind: 'amount', value: '500' } }, { optionIds: ['o'] }])
    assert.equal(addProductLine([line('a', changed)], line('b')).length, 2);
  assert.equal(addProductLine([line('a', { productId: 'otro' })], line('b')).length, 2);
});

test('UAT-0912-04: la búsqueda de Productos ignora tildes y mayúsculas', () => {
  assert.ok(matchesSearch('Atún y vinagreta de soya PP-204', 'atun'));
  assert.ok(matchesSearch('Atún y vinagreta de soya PP-204', 'pp-204'));
  assert.equal(matchesSearch('Atún y vinagreta de soya PP-204', 'zzqx'), false);
});

// Segunda ronda (9-12-2026, noche): canje de puntos, devoluciones y cierre.
test('UAT-0912-05 (propiedad): el importe recibido sigue al total mientras el cajero no lo haya cambiado', () => {
  const amount = fc.integer({ min: 0, max: 5_000_000 }).map(String);
  fc.assert(fc.property(amount, amount, amount, (before, next, typed) => {
    // Sin tocar: un solo pago con el total anterior pasa al total nuevo (p. ej. tras un canje).
    assert.deepEqual(followTotal([{ method: 'cash', received: before }], before, next), [{ method: 'cash', received: next }]);
    // Escrito por el cajero (distinto del total anterior y de 0): se conserva.
    if (typed !== before && typed !== '0' && typed !== next) assert.deepEqual(followTotal([{ method: 'cash', received: typed }], before, next), [{ method: 'cash', received: typed }]);
    // Pago mixto: nunca se reescribe.
    const mixed = [{ method: 'cash', received: before }, { method: 'card', received: typed }];
    assert.equal(followTotal(mixed, before, next), mixed);
  }), propertyOptions());
  assert.deepEqual(followTotal([{ method: 'cash', received: '2.000' }], '2000', '1900'), [{ method: 'cash', received: '1900' }]);
});

test('UAT-0912-06 (propiedad): el aviso de puntos pendientes solo nombra cantidades reales', () => {
  fc.assert(fc.property(fc.nat(500), fc.nat(500), fc.nat(500), (earned, reversed, restored) => {
    const text = pendingPointsText(earned, reversed, restored);
    assert.doesNotMatch(text, /\b0 punto/);
    if (restored) assert.match(text, new RegExp(`${restored} puntos? a restituir`));
    if (reversed) assert.match(text, new RegExp(`${reversed} puntos? a revertir`));
    if (earned) assert.match(text, new RegExp(`${earned} puntos? ganados?`));
  }), propertyOptions());
  assert.equal(pendingPointsText(0, 1, 10), 'Pendiente de sincronizar: 10 puntos a restituir y 1 punto a revertir.');
});

test('UAT-0912-07 / UAT-1312-01: el cajero usa Caja salvo que tenga permiso de compras o inventario; los demás roles conservan Administración', async () => {
  const { adminAvailable } = await import('../web/format.ts');
  const { defaultActions } = await import('../src/permissions.ts');
  assert.equal(adminAvailable({ role: 'cashier', actions: defaultActions('cashier') }), false);
  assert.equal(adminAvailable({ role: 'cashier' }), false);
  for (const extra of ['purchase.write', 'inventory.manage']) assert.equal(adminAvailable({ role: 'cashier', actions: [...defaultActions('cashier'), extra] }), true);
  assert.equal(adminAvailable({ role: 'cashier', actions: [...defaultActions('cashier'), 'purchase.read'] }), false);
  for (const role of ['owner', 'manager'] as const) assert.equal(adminAvailable({ role, actions: defaultActions(role) }), true);
});

// 10-12-2026: un gasto de $100.000 quedó como $1.000.000 en Caja Centro porque el campo
// de importe no mostraba separadores de miles mientras se escribía.
test('UAT-1012-01 (propiedad): el importe se ve con puntos de miles al teclearlo y conserva su valor', () => {
  fc.assert(fc.property(fc.integer({ min: 0, max: 999_999_999_999 }), n => {
    const digits = String(n);
    let typed = '';
    for (const key of digits) typed = formatCopInput(typed + key);
    assert.equal(typed, new Intl.NumberFormat('es-CO', { useGrouping: 'always', maximumFractionDigits: 0 }).format(n));
    assert.equal(normalizeCop(typed), digits);
    assert.equal(formatCopInput(typed), typed);
  }), propertyOptions());
  assert.equal(formatCopInput('1000000'), '1.000.000');
  assert.equal(formatCopInput('1.0000'), '10.000');
  assert.equal(formatCopInput('2500,5'), '2.500,5');
  assert.equal(normalizeCop(formatCopInput('2500,5')), '2500.5');
  assert.equal(formatCopInput('$ 15.000'), '15.000');
  assert.equal(copFieldValue('14000.000000'), '14.000');
  assert.equal(copFieldValue('12.5'), '12,5');
  assert.equal(copFieldValue(undefined), '');
});
