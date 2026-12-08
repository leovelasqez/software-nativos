import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { propertyOptions } from '../property-options.ts';
import { startLocalPostgres } from '../../scripts/local-postgres.ts';
import { migrate } from '../../src/server/db.ts';
import { createApp } from '../../src/server/app.ts';

test('AC-011-04/06 (propiedad): un respaldo íntegro restaura datos y dependencias en cualquier orden de tablas', { timeout: 120_000 }, async () => {
  const base = resolve('.local/backup-test-' + randomUUID()); const directory = resolve(base, 'backups');
  const db = await startLocalPostgres(base, { password: randomBytes(32).toString('hex') });
  const app = await createApp({ pool: db.pool, origin: 'http://127.0.0.1:4360', backupDirectory: directory, backupRestoreDatabase: 'restore_check', backupRestoreConnection: db.connection });
  try {
    await migrate(db.pool); const password = randomBytes(24).toString('base64url');
    const setup = await app.inject({ method: 'POST', url: '/api/setup', payload: { name: 'Dueño respaldo', login: 'owner-backup', password }, headers: { host: '127.0.0.1:4360', 'x-nativos-request': '1' } });
    assert.equal(setup.statusCode, 201, setup.body); const headers = { host: '127.0.0.1:4360', cookie: `nativos_session=${setup.cookies[0]!.value}`, 'x-nativos-request': '1' };
    // Relational regression: the backup must restore parents before sale/event movements,
    // preserve configured seed rows, and include causal cost reconciliations.
    const actor = (await db.pool.query('SELECT id FROM app_users')).rows[0].id;
    const seller = await app.inject({ method: 'POST', url: '/api/sellers', headers, payload: {
      operationId: randomUUID(), name: 'Vendedor del respaldo', active: true, branchIds: ['centro'], reason: 'AC-020-07 respaldo de identidad' } });
    assert.equal(seller.statusCode, 200, seller.body);
    const product = await app.inject({ method: 'POST', url: '/api/products', headers, payload: {
      operationId: randomUUID(), branchId: 'centro', reason: 'AC-020-07 producto de respaldo', type: 'finished', name: 'Producto del respaldo',
      reference: 'BK-COMMISSION', category: 'Pruebas', presentation: 'Unidad', unit: 'unit', price: '10000', tax: null, description: '' } });
    assert.equal(product.statusCode, 200, product.body);
    const commission = await app.inject({ method: 'POST', url: '/api/seller-commissions/' + product.json().id, headers, payload: {
      operationId: randomUUID(), expectedVersion: 0, amount: '1000', reason: 'AC-020-07 comisión de respaldo' } });
    assert.equal(commission.statusCode, 200, commission.body);
    await db.pool.query("UPDATE branches SET name='Centro configurado' WHERE id='centro'");
    await db.pool.query("INSERT INTO inventory_items(id,name,reference,kind,base_unit) VALUES('backup-item','Artículo sintético','BK-1','raw','g')");
    await db.pool.query("INSERT INTO inventory_cost_reconciliations(id,warehouse_id,item_id,actor_id,unit_cost,effective_from,reason) VALUES('backup-cost','centro-venta','backup-item',$1,2,'2026-09-25','Conciliación sintética')",[actor]);
    await db.pool.query("INSERT INTO pos_shifts(id,device_id,branch_id,actor_id,opening_cash,opened_at) VALUES('backup-shift','centro-caja','centro',$1,150000,now())",[actor]);
    await db.pool.query("UPDATE pos_shifts SET resumed_installations=ARRAY['backup-resumed'] WHERE id='backup-shift'");
    await db.pool.query("INSERT INTO pos_sales(id,order_id,shift_id,device_id,branch_id,actor_id,receipt_number,data,cash_applied,occurred_at,review_required) VALUES('backup-sale','backup-order','backup-shift','centro-caja','centro',$1,'backup-receipt','{}',10000,now(),false)",[actor]);
    await db.pool.query("INSERT INTO pos_order_events(id,device_id,actor_id,data) VALUES('backup-event','centro-caja',$1,'{}')",[actor]);
    await db.pool.query("INSERT INTO inventory_movements(id,item_id,warehouse_id,kind,quantity,reason,sale_id,event_id) VALUES('backup-movement','backup-item','centro-venta','sale',-100,'Venta sintética','backup-sale','backup-event')");
    await db.pool.query("INSERT INTO notification_intents(id,dedupe_key,type,branch_id,causal_id,recipient_role,state,data) VALUES('backup-notification','backup-notification','shift_closed','centro','backup-shift','owner','delivered','{}')");
    await db.pool.query("INSERT INTO notification_attempts(id,intent_id,outcome,provider_message_id,started_at,finished_at) VALUES('backup-attempt','backup-notification','delivered','wamid.backup',now(),now())");
    await db.pool.query("INSERT INTO notification_delivery_events(id,intent_id,delivery_id,provider_message_id,status) VALUES('backup-delivery','backup-notification','backup-attempt','wamid.backup','delivered')");
    const created = await app.inject({ method: 'POST', url: '/api/backups', headers }); assert.equal(created.statusCode, 201, created.body);
    const manifest = created.json(); assert.equal(manifest.coverage, 'server-synchronized-only'); assert.match(manifest.sha256, /^[a-f0-9]{64}$/);
    const snapshot = JSON.parse(await readFile(resolve(directory, `backup-${manifest.id}.json`),'utf8'));
    // inventory_balances is derived from inventory_movements by trigger and rebuilt on restore.
    const databaseTables = (await db.pool.query("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename NOT IN ('schema_migrations','inventory_balances')")).rows.map(row=>row.tablename).sort();
    assert.deepEqual(Object.keys(snapshot.rows).sort(),databaseTables, 'Every business table must be covered');
    assert.equal(snapshot.rows.inventory_cost_reconciliations.length,1);
    assert.equal(snapshot.rows.notification_delivery_events.length,1);assert.equal(snapshot.rows.notification_attempts.length,1);
    assert.equal(snapshot.rows.sellers.length,1); assert.equal(snapshot.rows.seller_versions[0].data.name,'Vendedor del respaldo');
    assert.equal(snapshot.rows.product_commissions.length,1); assert.equal(snapshot.rows.product_commission_versions[0].data.amount,'1000');
    assert.deepEqual(snapshot.rows.pos_shifts[0].resumed_installations,['backup-resumed']);
    const listed = await app.inject({ method: 'GET', url: '/api/backups', headers: { host: '127.0.0.1:4360', cookie: headers.cookie } }); assert.equal(listed.statusCode, 200); assert.deepEqual(listed.json().items.map((item: { id: string }) => item.id), [manifest.id]);
    const verified = await app.inject({ method: 'POST', url: `/api/backups/${manifest.id}/verify`, headers }); assert.equal(verified.statusCode, 200, verified.body);
    const missingConfirmation = await app.inject({ method: 'POST', url: `/api/backups/${manifest.id}/restore-check`, headers }); assert.equal(missingConfirmation.statusCode, 400, missingConfirmation.body);
    const restored = await app.inject({ method: 'POST', url: `/api/backups/${manifest.id}/restore-check`, payload: { confirm: `RESTORE ${manifest.id}` }, headers }); assert.equal(restored.statusCode, 200, restored.body); assert.equal(restored.json().reconciled, true); assert.ok(restored.json().tables.every((row: { sourceRows: number; restoredRows: number }) => row.sourceRows === row.restoredRows));
    assert.ok(restored.json().tables.every((row: { contentMatches: boolean })=>row.contentMatches));
    const secondRestore = await app.inject({ method: 'POST', url: `/api/backups/${manifest.id}/restore-check`, payload: { confirm: `RESTORE ${manifest.id}` }, headers }); assert.equal(secondRestore.statusCode, 409, secondRestore.body); assert.equal(secondRestore.json().code, 'restore_destination_exists');
    const backupPath = resolve(directory, `backup-${manifest.id}.json`);
    const manifestPath = resolve(directory, `backup-${manifest.id}.manifest.json`);
    const originalBackup = await readFile(backupPath);
    const originalManifest = await readFile(manifestPath);
    let trial = 0;
    try {
      await fc.assert(fc.asyncProperty(fc.shuffledSubarray(databaseTables, {
        minLength: databaseTables.length, maxLength: databaseTables.length,
      }), async tables => {
        const rows = Object.fromEntries(tables.map(table => [table, snapshot.rows[table]]));
        const bytes = Buffer.from(JSON.stringify({ ...snapshot, rows }));
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        await writeFile(backupPath, bytes);
        await writeFile(manifestPath, JSON.stringify({ ...manifest, bytes: bytes.length, sha256 }));
        const destination = await createApp({ pool: db.pool, origin: 'http://127.0.0.1:4360',
          backupDirectory: directory, backupRestoreDatabase: `restore_property_${++trial}`, backupRestoreConnection: db.connection });
        try {
          const result = await destination.inject({ method: 'POST', url: `/api/backups/${manifest.id}/restore-check`,
            payload: { confirm: `RESTORE ${manifest.id}` }, headers });
          assert.equal(result.statusCode, 200, result.body);
          assert.deepEqual(result.json().tables, restored.json().tables);
        } finally { await destination.close(); }
      }), propertyOptions(5));
    } finally {
      await writeFile(backupPath, originalBackup);
      await writeFile(manifestPath, originalManifest);
    }
    const failedApp = await createApp({pool:db.pool,origin:'http://127.0.0.1:4360',backupDirectory:directory,backupRestoreDatabase:'restore_failed',backupRestoreConnection:db.connection});
    try {
      const brokenManifest=(await app.inject({method:'POST',url:'/api/backups',headers})).json();
      const brokenPath=resolve(directory,`backup-${brokenManifest.id}.json`);
      const broken=JSON.parse(await readFile(brokenPath,'utf8'));
      async function persistBroken() {const bytes=Buffer.from(JSON.stringify(broken)); await writeFile(brokenPath,bytes); await writeFile(resolve(directory,`backup-${brokenManifest.id}.manifest.json`),JSON.stringify({...brokenManifest,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}));}
      const costs=broken.rows.inventory_cost_reconciliations; delete broken.rows.inventory_cost_reconciliations; await persistBroken();
      const incomplete=await failedApp.inject({method:'POST',url:`/api/backups/${brokenManifest.id}/restore-check`,payload:{confirm:`RESTORE ${brokenManifest.id}`},headers});
      assert.equal(incomplete.statusCode,409); assert.equal(incomplete.json().code,'backup_incomplete');
      assert.equal((await db.pool.query("SELECT 1 FROM pg_database WHERE datname='restore_failed'")).rowCount,0);
      broken.rows.inventory_cost_reconciliations=costs; broken.rows.inventory_movements[0].sale_id='missing-sale'; await persistBroken();
      const failed=await failedApp.inject({method:'POST',url:`/api/backups/${brokenManifest.id}/restore-check`,payload:{confirm:`RESTORE ${brokenManifest.id}`},headers}); assert.equal(failed.statusCode,400);
      const target=new Pool({...db.connection,database:'restore_failed'});
      try {assert.equal((await target.query('SELECT count(*) FROM pos_sales')).rows[0].count,'0'); assert.equal((await target.query("SELECT name FROM branches WHERE id='centro'")).rows[0].name,'Centro'); assert.equal((await target.query("SELECT tgenabled FROM pg_trigger WHERE tgname='loyalty_rule_immutable'")).rows[0].tgenabled,'O');}
      finally {await target.end();}
      assert.equal((await db.pool.query('SELECT count(*) FROM pos_sales')).rows[0].count,'1');
    } finally {await failedApp.close();}
    const path = resolve(directory, `backup-${manifest.id}.json`); await writeFile(path, Buffer.concat([await readFile(path), Buffer.from('alterado')]));
    const invalid = await app.inject({ method: 'POST', url: `/api/backups/${manifest.id}/verify`, headers }); assert.equal(invalid.statusCode, 409, invalid.body); assert.equal(invalid.json().code, 'backup_invalid');
    assert.equal((await db.pool.query("SELECT count(*) FROM audit_events WHERE action IN ('backup.created','backup.verified')")).rows[0].count, '3');
  } finally { await app.close(); await db.stop(); await rm(base, { recursive: true, force: true }); }
});
