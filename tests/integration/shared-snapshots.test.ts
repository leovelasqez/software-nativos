import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { startLocalPostgres } from '../../scripts/local-postgres.ts';
import { migrate } from '../../src/server/db.ts';
import { createApp } from '../../src/server/app.ts';
import type { Snapshot } from '../../src/pos-domain.ts';

// Cada cambio de existencias crea un catálogo de Caja. Guardarlos completos llenaba el volumen de producción.
test('los catálogos de Caja comparten productos y recetas y se leen completos', { timeout: 120_000 }, async () => {
  const db = await startLocalPostgres(resolve('.local/shared-snapshots-' + randomUUID()), { password: randomBytes(32).toString('hex') });
  const app = await createApp({ pool: db.pool, origin: 'http://127.0.0.1:4363' });
  const base = { host: '127.0.0.1:4363', 'x-nativos-request': '1' };
  let cookie = '';
  const request = (url: string, payload: object, token?: string) => app.inject({ method: 'POST', url, payload, headers: { ...base, cookie, ...(token ? { 'x-pos-token': token } : {}) } });
  try {
    await migrate(db.pool);
    const setup = await request('/api/setup', { name: 'Dueño pruebas', login: 'shared-owner', password: randomBytes(24).toString('base64url') });
    assert.equal(setup.statusCode, 201, setup.body); cookie = `nativos_session=${setup.cookies[0]!.value}`;
    const enrolled = await request('/api/pos/enroll', { deviceId: 'centro-caja', installationId: randomUUID() }); assert.equal(enrolled.statusCode, 200, enrolled.body);
    const token = enrolled.json().token as string;
    const authorize = async (sellerSupport = true): Promise<Snapshot> => { const r = await request('/api/pos/authorize', { deviceId: 'centro-caja', previous: null, sellerSupport }, token); assert.equal(r.statusCode, 200, r.body); return r.json().snapshot; };
    const full = async (id: string) => (await db.pool.query<{ data: Snapshot }>('SELECT data FROM pos_full_snapshots WHERE id=$1', [id])).rows[0]!.data;
    const catalogs = async () => Number((await db.pool.query('SELECT count(*) FROM pos_snapshot_catalogs')).rows[0].count);

    for (let i = 0; i < 40; i++) {
      const id = `sintetico-${i}`;
      const data = { id, version: 1, name: `Producto sintético ${i}`, reference: id, category: 'Pruebas', unit: 'unit', presentation: 'Unidad', type: 'finished', price: '10000', tax: null, description: randomBytes(200).toString('hex') };
      await db.pool.query("INSERT INTO catalog_products(id,reference,kind,current_version) VALUES($1,$1,'finished',1)", [id]);
      await db.pool.query('INSERT INTO product_versions(product_id,version,data) VALUES($1,1,$2)', [id, data]);
    }
    await db.pool.query("INSERT INTO inventory_items(id,reference,name,kind,base_unit) VALUES('insumo','insumo','Insumo sintético','raw','g')");
    const warehouse = (await db.pool.query("SELECT id FROM warehouses WHERE branch_id='centro' AND is_default")).rows[0].id as string;
    const move = () => db.pool.query("INSERT INTO inventory_movements(id,item_id,warehouse_id,kind,quantity,reason) VALUES($1,'insumo',$2,'initial',1,'Ajuste sintético')", [randomUUID(), warehouse]);

    const issued: Snapshot[] = [await authorize()];
    for (let i = 0; i < 5; i++) { await move(); issued.push(await authorize()); }
    assert.equal(new Set(issued.map(s => s.id)).size, 6, 'cada cambio de existencias sigue creando su propio catálogo');
    assert.equal(await catalogs(), 1, 'productos y recetas se guardan una sola vez');
    for (const s of issued) assert.deepEqual(await full(s.id), s, 'la lectura devuelve exactamente lo entregado a la Caja');
    assert.deepEqual(await authorize(), issued.at(-1), 'el catálogo vigente se reutiliza completo');
    const sizes = (await db.pool.query('SELECT max(pg_column_size(s.data))::int AS own, max(pg_column_size(c.data))::int AS shared FROM pos_snapshots s JOIN pos_snapshot_catalogs c ON c.id=s.catalog_id')).rows[0];
    assert.ok(sizes.own * 10 < sizes.shared, `cada catálogo debe pesar mucho menos que la parte compartida: ${JSON.stringify(sizes)}`);

    await db.pool.query("INSERT INTO product_versions(product_id,version,data) SELECT product_id,2,data||'{\"version\":2,\"price\":\"12000\"}' FROM product_versions WHERE product_id='sintetico-0'");
    await db.pool.query("UPDATE catalog_products SET current_version=2 WHERE id='sintetico-0'");
    const edited = await authorize();
    assert.equal(await catalogs(), 2, 'editar un producto guarda una parte compartida nueva');
    assert.deepEqual(await full(edited.id), edited);
    assert.equal((await full(issued[0]!.id)).products.find(p => p.id === 'sintetico-0')!.price, '10000', 'los catálogos anteriores conservan su precio');

    const withoutSellers = await authorize(false);
    assert.equal('sellers' in withoutSellers, false); assert.deepEqual(await full(withoutSellers.id), withoutSellers);

    // Fila con el formato anterior a la migración: completa y sin parte compartida.
    const legacy = { ...issued[0]!, id: randomUUID() };
    await db.pool.query("INSERT INTO pos_snapshots(id,device_id,data) VALUES($1,'centro-caja',$2)", [legacy.id, legacy]);
    assert.deepEqual(await full(legacy.id), legacy);
    for (const sql of ["UPDATE pos_snapshot_catalogs SET data='{}'", 'DELETE FROM pos_snapshot_catalogs', 'TRUNCATE pos_snapshot_catalogs CASCADE'])
      await assert.rejects(db.pool.query(sql), /history_is_append_only/);
  } finally { await app.close(); await db.stop(); }
});
