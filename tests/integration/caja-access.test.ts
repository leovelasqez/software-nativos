import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { propertyOptions } from '../property-options.ts';
import { startLocalPostgres } from '../../scripts/local-postgres.ts';
import { migrate } from '../../src/server/db.ts';
import { createApp } from '../../src/server/app.ts';
import { tokenHash } from '../../src/server/security.ts';
import { payloadHash } from '../../src/pos-crypto.ts';
import { upgradeOrder } from '../../src/orders-domain.ts';
import type { Signed, Snapshot, Authorization } from '../../src/pos-domain.ts';

test('AC-018-01/02/04 — migración, navegadores independientes, permisos y turnos', {timeout:180_000}, async t => {
  const db=await startLocalPostgres(resolve('.local/caja-access-'+randomUUID()), {password:randomBytes(32).toString('hex')});
  const app=await createApp({pool:db.pool,origin:'http://127.0.0.1:4363'});
  const base={host:'127.0.0.1:4363','x-nativos-request':'1'};
  let cookie='';
  const request=(url:string,payload:object,token?:string)=>app.inject({method:'POST',url,payload,headers:{...base,cookie,...(token?{'x-pos-token':token}:{})}});
  type Client={installationId:string;deviceId:string;token:string;signed:Signed;snapshot:Snapshot;sequence:number;previous:string|null};
  const authorize=async (client:Pick<Client,'deviceId'|'token'>)=>{
    const r=await request('/api/pos/authorize',{deviceId:client.deviceId,previous:null},client.token);assert.equal(r.statusCode,200,r.body);return r.json();
  };
  const enroll=async (deviceId:string,installationId:string=randomUUID()):Promise<Client>=>{
    const r=await request('/api/pos/enroll',{deviceId,installationId});assert.equal(r.statusCode,200,r.body);
    return {...r.json(),...await authorize(r.json()),sequence:0,previous:null};
  };
  const envelope=(client:Client,event:object,version=1)=>{
    const payload=JSON.stringify({...event,occurredAtMs:Date.now()});const a=JSON.parse(client.signed.document) as Authorization;
    return {operation:{version:1,operationId:randomUUID(),deviceId:client.deviceId,branchId:a.grant.branchId,actorId:a.grant.actorId,sequence:client.sequence+1,previousOperationId:client.previous,payloadHash:payloadHash(payload),payloadVersion:version},payload,signed:client.signed};
  };
  const send=async (client:Client,event:object,version=1)=>{
    const body=envelope(client,event,version);const r=await request('/api/pos/sync',body,client.token);
    if(r.statusCode===200){client.sequence++;client.previous=body.operation.operationId;}return {r,body};
  };
  try{
    // Install the historical schema and register its checksums, as a real upgrade.
    await db.pool.query('CREATE TABLE schema_migrations(name text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
    for(const name of (await readdir('migrations')).filter(n=>n.endsWith('.sql')&&n<'019').sort()){
      const sql=(await readFile('migrations/'+name,'utf8')).replaceAll('\r\n','\n');await db.pool.query(sql);
      await db.pool.query('INSERT INTO schema_migrations(name,checksum) VALUES($1,$2)',[name,createHash('sha256').update(sql).digest('hex')]);
    }
    const password=randomBytes(24).toString('base64url');
    const setup=await request('/api/setup',{name:'Dueño pruebas',login:'access-owner',password});assert.equal(setup.statusCode,201,setup.body);cookie=`nativos_session=${setup.cookies[0]!.value}`;
    const actor=(await db.pool.query("SELECT id FROM app_users WHERE login='access-owner'")).rows[0].id;
    await db.pool.query("UPDATE app_users SET actions=array_remove(actions,'cash.movement') WHERE id=$1",[actor]);
    const legacyToken=randomBytes(32).toString('base64url'),legacyInstallation=randomUUID(),legacyOperation=randomUUID(),legacyShift=randomUUID();
    await db.pool.query('INSERT INTO pos_terminals(device_id,installation_id,token_hash,last_sequence,last_operation_id) VALUES($1,$2,$3,1,$4)',['centro-caja',legacyInstallation,tokenHash(legacyToken),legacyOperation]);
    await db.pool.query('INSERT INTO pos_receipts(operation_id,device_id,sequence,fingerprint,response) VALUES($1,$2,1,$3,$4)',[legacyOperation,'centro-caja','legacy-fingerprint',JSON.stringify({legacy:true})]);
    await db.pool.query('INSERT INTO pos_shifts(id,device_id,branch_id,actor_id,opening_cash,opened_at) VALUES($1,$2,$3,$4,12000,now())',[legacyShift,'centro-caja','centro',actor]);
    await migrate(db.pool);await migrate(db.pool);
    assert.equal((await db.pool.query("SELECT array_positions(actions,'cash.movement') AS positions FROM app_users WHERE id=$1",[actor])).rows[0].positions.length,1);
    const oldReceipt=(await db.pool.query('SELECT * FROM pos_receipts WHERE operation_id=$1',[legacyOperation])).rows[0];
    assert.equal(oldReceipt.installation_id,legacyInstallation);assert.deepEqual(oldReceipt.response,{legacy:true});assert.equal(oldReceipt.fingerprint,'legacy-fingerprint');
    assert.equal((await db.pool.query('SELECT installation_id FROM pos_shifts WHERE id=$1',[legacyShift])).rows[0].installation_id,legacyInstallation);
    await assert.rejects(db.pool.query('UPDATE pos_receipts SET fingerprint=$1 WHERE operation_id=$2',['tamper',legacyOperation]));
    const old:Client={deviceId:'centro-caja',installationId:legacyInstallation,token:legacyToken,...await authorize({deviceId:'centro-caja',token:legacyToken}),sequence:1,previous:legacyOperation};
    assert.equal(old.snapshot.serverSequence,1);assert.equal(old.snapshot.serverOperationId,legacyOperation);
    const first=await enroll('centro-caja');const second=await enroll('centro-caja');const milan=await enroll('milan-caja',first.installationId);
    await t.test('Ambas cajas, tokens conservados y secuencia 1 independiente',async()=>{
      for(const client of [first,second,milan]){
        const order=upgradeOrder({id:randomUUID(),revision:0,snapshotId:client.snapshot.id,lines:[]});
        const {r,body}=await send(client,{kind:'order.save',order,shiftId:null},2);assert.equal(r.statusCode,200,r.body);
        assert.equal((await request('/api/pos/sync',body,client.token)).statusCode,200);
        if(client===first)assert.equal((await request('/api/pos/sync',body,second.token)).statusCode,403);
      }
      assert.equal((await authorize(old)).snapshot.serverSequence,1);
      assert.equal((await authorize(first)).snapshot.serverSequence,1);
      assert.equal((await db.pool.query('SELECT count(*) FROM pos_receipts')).rows[0].count,'4');
    });
    await t.test('Turno anterior sigue abierto; otra instalación no lo cierra ni duplica',async()=>{
      assert.equal((await authorize(first)).openShift.id,legacyShift);
      assert.equal((await send(first,{kind:'shift.open',shiftId:randomUUID(),openingCash:'0'})).r.json().code,'shift_conflict');
      assert.equal((await send(first,{kind:'shift.close',shiftId:legacyShift,counted:'12000'})).r.statusCode,409);
      assert.equal((await send(old,{kind:'shift.close',shiftId:legacyShift,counted:'12000'})).r.statusCode,200);
      assert.equal((await authorize(first)).openShift,null);
      const opened=await send(first,{kind:'shift.open',shiftId:randomUUID(),openingCash:'500'});assert.equal(opened.r.statusCode,200,opened.r.body);
      assert.equal((await authorize(second)).snapshot.serverSequence,1);
      assert.equal((await send(milan,{kind:'shift.open',shiftId:randomUUID(),openingCash:'700'})).r.statusCode,200);
      assert.equal((await db.pool.query('SELECT count(*) FROM pos_shifts WHERE closed_at IS NULL')).rows[0].count,'2');
    });
    await t.test('AC-018-05/06/07 — continuar, sincronizar pendientes sin duplicar y cerrar el mismo turno',async()=>{
      const shiftId=(await authorize(first)).openShift.id;
      const movement=(amount:string)=>({kind:'cash.movement',shiftId,movementId:randomUUID(),class:'income',method:'cash',amount,reason:'Prueba de continuación',reversesMovementId:null});
      const pending=envelope(first,movement('100'));
      assert.equal((await send(second,movement('50'))).r.statusCode,409);
      assert.equal((await request('/api/pos/shift/resume',{deviceId:milan.deviceId,shiftId},milan.token)).statusCode,409);
      for(let i=0;i<2;i++)assert.equal((await request('/api/pos/shift/resume',{deviceId:second.deviceId,shiftId},second.token)).statusCode,200);
      assert.equal((await db.pool.query("SELECT count(*) FROM audit_events WHERE action='pos.shift.resumed'")).rows[0].count,'1');
      let remote=(await authorize(second)).sharedShifts[0];
      assert.equal(remote.shift.id,shiftId);assert.equal(remote.shift.openingCash,'500');assert.equal(remote.shift.expected,'500');
      assert.equal((await request('/api/pos/sync',pending,first.token)).statusCode,200);first.sequence++;first.previous=pending.operation.operationId;
      assert.equal((await request('/api/pos/sync',pending,first.token)).statusCode,200);
      const added=await send(second,movement('50'));assert.equal(added.r.statusCode,200,added.r.body);
      assert.equal((await request('/api/pos/sync',added.body,second.token)).statusCode,200);
      for(const client of [first,second]){remote=(await authorize(client)).sharedShifts[0];assert.equal(remote.shift.expected,'650');assert.equal(remote.cashMovements.length,2);}
      const late=envelope(first,movement('25'));
      const closed=await send(second,{kind:'shift.close',shiftId,counted:'650'});assert.equal(closed.r.statusCode,200,closed.r.body);
      remote=(await authorize(first)).sharedShifts[0];assert.ok(remote.shift.closedAtMs);assert.equal(remote.shift.expected,'650');assert.equal(remote.shift.difference,'0');
      assert.equal((await authorize(first)).openShift,null);
      assert.equal((await request('/api/pos/sync',late,first.token)).statusCode,409);
      assert.equal((await authorize(first)).snapshot.serverSequence,first.sequence);
      assert.equal((await db.pool.query('SELECT count(*) FROM pos_cash_movements WHERE shift_id=$1',[shiftId])).rows[0].count,'2');
      const persisted=(await db.pool.query('SELECT * FROM pos_shifts WHERE id=$1',[shiftId])).rows[0];
      assert.equal(persisted.installation_id,first.installationId);assert.deepEqual(persisted.resumed_installations,[second.installationId]);
    });
    await t.test('AC-018-05/06/07 (propiedad): dos instalaciones concilian movimientos tardíos bajo un solo turno', async () => {
      const amount = fc.integer({ min: 1, max: 25_000 });
      await fc.assert(fc.asyncProperty(amount, amount, fc.array(amount, { minLength: 1, maxLength: 5 }),
        async (opening, deferred, online) => {
          const shiftId = randomUUID();
          const opened = await send(first, { kind: 'shift.open', shiftId, openingCash: String(opening) });
          assert.equal(opened.r.statusCode, 200, opened.r.body);
          try {
            const motion = (value: number) => ({ kind: 'cash.movement', shiftId, movementId: randomUUID(), class: 'income',
              method: 'cash', amount: String(value), reason: 'Prueba sintética de continuación', reversesMovementId: null });
            const queued = envelope(first, motion(deferred));
            const joined = await request('/api/pos/shift/resume', { deviceId: second.deviceId, shiftId }, second.token);
            assert.equal(joined.statusCode, 200, joined.body);
            const movements: string[] = [];
            for (const value of online) {
              const event = motion(value);
              const { r, body } = await send(second, event);
              assert.equal(r.statusCode, 200, r.body);
              assert.equal((await request('/api/pos/sync', body, second.token)).statusCode, 200);
              movements.push(event.movementId);
            }
            const acknowledged = await request('/api/pos/sync', queued, first.token);
            assert.equal(acknowledged.statusCode, 200, acknowledged.body);
            first.sequence = queued.operation.sequence;
            first.previous = queued.operation.operationId;
            assert.equal((await request('/api/pos/sync', queued, first.token)).statusCode, 200);
            movements.push(JSON.parse(queued.payload).movementId);
            const expected = String(opening + deferred + online.reduce((sum, value) => sum + value, 0));
            for (const terminal of [first, second]) {
              const { sharedShifts, snapshot } = await authorize(terminal);
              const ledger = sharedShifts.find((item: { shift: { id: string } }) => item.shift.id === shiftId);
              assert.equal(ledger?.shift.actorId, actor);
              assert.equal(ledger?.shift.openingCash, String(opening));
              assert.equal(ledger?.shift.expected, expected);
              assert.deepEqual(ledger?.cashMovements.map((event: { id: string }) => event.id).sort(), movements.toSorted());
              assert.equal(snapshot.serverSequence, terminal.sequence);
              assert.equal(snapshot.serverOperationId, terminal.previous);
            }
            const closed = await send(second, { kind: 'shift.close', shiftId, counted: expected });
            assert.equal(closed.r.statusCode, 200, closed.r.body);
            assert.equal((await authorize(first)).openShift, null);
          } finally {
            const current = await authorize(first);
            if (current.openShift?.id === shiftId) {
              first.sequence = current.snapshot.serverSequence;
              first.previous = current.snapshot.serverOperationId;
              await send(first, { kind: 'shift.close', shiftId, counted: '0' });
            }
          }
        }), propertyOptions(6));
    });
    await t.test('AC-018-12/13 — cajero entra en navegadores nuevos con sus credenciales y conserva permisos',async()=>{
      const ownShift=randomUUID();assert.equal((await send(first,{kind:'shift.open',shiftId:ownShift,openingCash:'0'})).r.statusCode,200);
      const source=await enroll('milan-caja');
      const user=await request('/api/users',{name:'Cajero prueba',login:'access-cashier',password,role:'cashier',branchIds:['centro'],reason:'Prueba de acceso'});assert.equal(user.statusCode,201,user.body);
      cookie='';
      const countBefore=(await db.pool.query('SELECT count(*) FROM pos_terminals')).rows[0].count;
      assert.equal((await request('/api/pos/enroll',{deviceId:'centro-caja',installationId:randomUUID()})).statusCode,401);
      assert.equal((await request('/api/login',{login:'access-cashier',password:'incorrect-synthetic-password'})).statusCode,401);
      assert.equal((await db.pool.query('SELECT count(*) FROM pos_terminals')).rows[0].count,countBefore);
      const login=await request('/api/login',{login:'access-cashier',password});assert.equal(login.statusCode,200,login.body);cookie=`nativos_session=${login.cookies[0]!.value}`;
      const fresh=await enroll('centro-caja'),another=await enroll('centro-caja');
      assert.notEqual(fresh.installationId,another.installationId);assert.notEqual(fresh.token,another.token);
      assert.equal(JSON.parse(fresh.signed.document).principal.actorId,user.json().id);
      const order=upgradeOrder({id:randomUUID(),revision:0,snapshotId:fresh.snapshot.id,lines:[]});
      const sent=await send(fresh,{kind:'order.save',order,shiftId:null},2);assert.equal(sent.r.statusCode,200,sent.r.body);
      assert.equal((await request('/api/pos/sync',sent.body,another.token)).statusCode,403);
      // Existing callers may still send sourceDeviceId when creating a new profile.
      const approved=await request('/api/pos/enroll',{deviceId:'centro-caja',installationId:source.installationId,sourceDeviceId:'milan-caja'},source.token);
      assert.equal(approved.statusCode,200,approved.body);
      const authorized=await request('/api/pos/authorize',{deviceId:'centro-caja',previous:null},approved.json().token);
      assert.equal(authorized.statusCode,200,authorized.body);
      assert.equal(JSON.parse(authorized.json().signed.document).principal.actorId,user.json().id);
      assert.equal((await request('/api/pos/enroll',{deviceId:'centro-caja',installationId:randomUUID(),sourceDeviceId:'milan-caja'},source.token)).statusCode,200);
      // Knowing an installation ID must not allow another browser to replace its token.
      const cookiePrepared=await request('/api/pos/enroll',{deviceId:'centro-caja',installationId:fresh.installationId});assert.equal(cookiePrepared.statusCode,200,cookiePrepared.body);fresh.token=cookiePrepared.json().token;
      const cookieRecovered=await request('/api/pos/enroll',{deviceId:'centro-caja',installationId:fresh.installationId},another.token);assert.equal(cookieRecovered.statusCode,200);fresh.token=cookieRecovered.json().token;
      const repeated=await request('/api/pos/enroll',{deviceId:'centro-caja',installationId:fresh.installationId},fresh.token);
      assert.equal(repeated.statusCode,200,repeated.body);assert.equal(repeated.json().token,fresh.token);
      assert.equal((await authorize(fresh)).snapshot.serverSequence,fresh.sequence);
      assert.equal((await request('/api/pos/enroll',{deviceId:'centro-caja',installationId:source.installationId,sourceDeviceId:'milan-caja'},'x'.repeat(43))).statusCode,200);
      assert.equal((await request('/api/pos/enroll',{deviceId:'milan-caja',installationId:source.installationId,sourceDeviceId:'centro-caja'},approved.json().token)).statusCode,403);
      assert.equal((await authorize(first)).snapshot.serverSequence,first.sequence);
      await db.pool.query('UPDATE pos_terminals SET active=false WHERE device_id=$1 AND installation_id=$2',['milan-caja',source.installationId]);
      assert.equal((await request('/api/pos/enroll',{deviceId:'centro-caja',installationId:source.installationId,sourceDeviceId:'milan-caja'},source.token)).statusCode,200);
      await db.pool.query('UPDATE pos_terminals SET active=true WHERE device_id=$1 AND installation_id=$2',['milan-caja',source.installationId]);
      assert.equal((await request('/api/pos/authorize',{deviceId:'milan-caja',previous:null},milan.token)).statusCode,403);
      assert.equal((await request('/api/pos/authorize',{deviceId:'centro-caja',previous:null},'x'.repeat(43))).statusCode,409);
      assert.equal((await request('/api/pos/shift/resume',{deviceId:second.deviceId,shiftId:ownShift},second.token)).statusCode,403);
      const recovery=await request('/api/pos/enroll',{deviceId:'centro-caja',installationId:source.installationId,sourceDeviceId:'milan-caja'},source.token);
      assert.equal(recovery.statusCode,200,recovery.body);
      assert.equal((await request('/api/pos/authorize',{deviceId:'centro-caja',previous:null},recovery.json().token)).statusCode,200);
      assert.equal((await request('/api/pos/enroll',{deviceId:'milan-caja',installationId:randomUUID()})).statusCode,403);
      // AC-018-15: repair this same browser with its current account credentials.
      const cursorBefore=(await db.pool.query('SELECT last_sequence,last_operation_id FROM pos_terminals WHERE device_id=$1 AND installation_id=$2',[fresh.deviceId,fresh.installationId])).rows[0];
      const shiftsBefore=(await db.pool.query('SELECT * FROM pos_shifts ORDER BY id')).rows;
      const credentials={deviceId:fresh.deviceId,installationId:fresh.installationId,login:'access-cashier',password};
      for(const failure of ['stale','missing','inactive']){
        const oldToken=fresh.token;
        await db.pool.query('UPDATE pos_terminals SET token_hash=$3,active=$4 WHERE device_id=$1 AND installation_id=$2',[fresh.deviceId,fresh.installationId,tokenHash(randomBytes(32).toString('base64url')),failure!=='inactive']);
        // AC-018-16: the login session authorizes access independently of the browser token.
        const sessionAccess=await app.inject({method:'POST',url:'/api/pos/authorize',payload:{deviceId:fresh.deviceId,previous:null},headers:{...base,cookie,'x-pos-installation':fresh.installationId,'x-pos-token':'obsolete-token'}});
        assert.equal(sessionAccess.statusCode,200,sessionAccess.body);
        assert.equal(JSON.parse(sessionAccess.json().signed.document).principal.actorId,user.json().id);
        assert.equal(sessionAccess.json().snapshot.serverSequence,fresh.sequence);
        const anonymousAccess=await app.inject({method:'POST',url:'/api/pos/authorize',payload:{deviceId:fresh.deviceId,previous:null},headers:{...base,'x-pos-installation':fresh.installationId}});
        assert.equal(anonymousAccess.statusCode,401);
        assert.equal((await request('/api/pos/enroll',{...credentials,password:'ignored-for-authenticated-session'},oldToken)).statusCode,200);
        assert.equal((await request('/api/pos/enroll',{...credentials,login:'access-owner'},oldToken)).statusCode,200);
        const restored=await request('/api/pos/enroll',credentials,failure==='missing'?undefined:oldToken);
        assert.equal(restored.statusCode,200,restored.body);assert.equal(restored.json().installationId,fresh.installationId);
        fresh.token=restored.json().token;assert.notEqual(fresh.token,oldToken);
        assert.equal((await authorize(fresh)).snapshot.serverSequence,fresh.sequence);
        assert.equal((await request('/api/pos/authorize',{deviceId:fresh.deviceId,previous:null},oldToken)).statusCode,409);
        assert.deepEqual((await db.pool.query('SELECT last_sequence,last_operation_id FROM pos_terminals WHERE device_id=$1 AND installation_id=$2',[fresh.deviceId,fresh.installationId])).rows[0],cursorBefore);
      }
      assert.deepEqual((await db.pool.query('SELECT * FROM pos_shifts ORDER BY id')).rows,shiftsBefore);
      const recoveryAudit=(await db.pool.query("SELECT changes FROM audit_events WHERE reason='Preparación del cursor de Caja para la sesión'")).rows;
      assert.ok(recoveryAudit.length>=3);assert.ok(!JSON.stringify(recoveryAudit).includes(password));assert.ok(!JSON.stringify(recoveryAudit).includes('password'));
      await db.pool.query("UPDATE devices SET active=false WHERE id='centro-caja'");
      assert.equal((await request('/api/pos/enroll',{deviceId:'centro-caja',installationId:randomUUID()})).statusCode,404);
      assert.equal((await request('/api/pos/enroll',credentials)).statusCode,404);
      await db.pool.query("UPDATE devices SET active=true WHERE id='centro-caja'");
      const actions=(await db.pool.query('SELECT actions FROM app_users WHERE id=$1',[user.json().id])).rows[0].actions;
      await db.pool.query('UPDATE app_users SET actions=$2 WHERE id=$1',[user.json().id,[]]);
      assert.equal((await request('/api/pos/enroll',{deviceId:'centro-caja',installationId:randomUUID()})).statusCode,403);
      await db.pool.query('UPDATE app_users SET actions=$2,active=false WHERE id=$1',[user.json().id,actions]);
      assert.equal((await request('/api/pos/enroll',{deviceId:'centro-caja',installationId:randomUUID()})).statusCode,401);
      assert.equal((await request('/api/login',{login:'access-cashier',password})).statusCode,401);
      await db.pool.query('UPDATE app_users SET active=true WHERE id=$1',[user.json().id]);
      await db.pool.query("UPDATE sessions SET expires_at=now()-interval '1 second' WHERE user_id=$1",[user.json().id]);
      assert.equal((await request('/api/pos/enroll',{deviceId:'centro-caja',installationId:randomUUID()})).statusCode,401);
    });
  }finally{await app.close();await db.stop();}
});
