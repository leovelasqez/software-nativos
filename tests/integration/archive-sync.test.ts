import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { propertyOptions } from '../property-options.ts';
import { startLocalPostgres } from '../../scripts/local-postgres.ts';
import { migrate } from '../../src/server/db.ts';
import { createApp } from '../../src/server/app.ts';
import { payloadHash } from '../../src/pos-crypto.ts';
import type { Signed, Snapshot, Authorization } from '../../src/pos-domain.ts';

test('AC-007-08 (propiedad): el último acuse archivado permite continuar la cola sin duplicar efectos', {timeout:120_000}, async () => {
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
  try {
    await migrate(db.pool);
    const password=randomBytes(24).toString('base64url');
    const setup=await request('/api/setup',{name:'DueÃ±o pruebas',login:'access-owner',password});assert.equal(setup.statusCode,201,setup.body);cookie=`nativos_session=${setup.cookies[0]!.value}`;
    const archived = fc.record({
      sequence: fc.nat(200), cash: fc.integer({ min: 1, max: 10_000 }), replays: fc.integer({ min: 2, max: 5 }),
      separator: fc.constantFrom(' ', '\n', '\t', ' \r\n '), reverse: fc.boolean(),
    });
    await fc.assert(fc.asyncProperty(archived, async ({ sequence, cash, replays, separator, reverse }) => {
      const device = 'milan-caja';
      const client = await enroll(device);
      client.sequence = sequence;
      client.previous = sequence === 0 ? null : randomUUID();
      const archivedShiftId = randomUUID();
      const shiftId = randomUUID();
      const opening = String(cash);
      const archivedOpen = envelope(client, {kind:'shift.open', shiftId:archivedShiftId, openingCash:opening});
      const op = archivedOpen.operation;
      const fingerprint = payloadHash(JSON.stringify(op) + archivedOpen.payload + client.signed.document + client.signed.signature);
      const digest = (...parts: unknown[]) => payloadHash(JSON.stringify(parts));
      const manifest = [
        digest('id', op.operationId),
        digest('receipt',client.deviceId,client.installationId,op.operationId,fingerprint,0),
        digest('cursor',client.deviceId,client.installationId,op.sequence,op.operationId),
      ];
      const previous = process.env.NATIVOS_ARCHIVED_SYNC;
      const digests = (reverse ? manifest.toReversed() : manifest).map(value => Buffer.from(value,'hex').toString('base64url'));
      process.env.NATIVOS_ARCHIVED_SYNC = separator + digests.join(separator) + separator;
      let restored;
      try { restored = await createApp({pool:db.pool,origin:'http://127.0.0.1:4363'}); }
      finally { if (previous === undefined) delete process.env.NATIVOS_ARCHIVED_SYNC; else process.env.NATIVOS_ARCHIVED_SYNC=previous; }
      const sync = (body:typeof archivedOpen, token=client.token) => restored.inject({method:'POST',url:'/api/pos/sync',
        headers:{...base,'x-pos-token':token},payload:body});
      try {
        for (let index = 0; index < replays; index++) {
          const ack = await sync(archivedOpen);
          assert.equal(ack.statusCode,200,ack.body);
          assert.deepEqual(ack.json().receipt,op);
        }
        assert.equal((await sync({...archivedOpen,signed:{...client.signed,signature:'different'}})).statusCode,409);
        assert.equal((await authorize(client)).openShift,null);
        client.sequence=op.sequence;client.previous=op.operationId;
        const next=envelope(client,{kind:'shift.open',shiftId,openingCash:opening});
        const other=await enroll(device);
        assert.equal((await sync(next,other.token)).json().code,'predecessor_required');
        assert.equal((await sync({...next,operation:{...next.operation,previousOperationId:randomUUID()}})).json().code,'predecessor_required');
        assert.equal((await sync({...next,signed:{...client.signed,signature:'invalid'}})).statusCode,403);
        for (let index = 0; index < replays; index++) {
          const ack = await sync(next);
          assert.equal(ack.statusCode,200,ack.body);
          assert.deepEqual(ack.json().receipt,next.operation);
        }
        assert.equal((await authorize(client)).openShift.id,shiftId);
        client.sequence++;client.previous=next.operation.operationId;
        const close=envelope(client,{kind:'shift.close',shiftId,counted:opening});
        assert.equal((await sync(close)).statusCode,200);
        assert.equal((await authorize(client)).openShift,null);
      } finally { await restored.close(); }
    }), { ...propertyOptions(8), examples: [
      [{ sequence: 0, cash: 100, replays: 2, separator: ' ', reverse: false }],
      [{ sequence: 37, cash: 200, replays: 3, separator: ' \r\n ', reverse: true }],
    ] });
  } finally { await app.close(); await db.stop(); }
});
