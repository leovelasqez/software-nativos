import {buildShiftReceipt,buildShiftPreview} from '../../src/shift-receipt.ts';
import { retainedSnapshots, withOrderWarehouses } from './snapshot-retention.ts';
import { pruneHistory } from './history-retention.ts';
import type {ShiftReceipt} from '../../src/shift-receipt.ts';
import {orderNumbers,selectionAfterUpdate} from '../order-navigation.ts';
import {locked,readState,writeState} from './storage.ts';
import {hash,passwordHash,verifyPassword,verify} from './crypto.ts';
import {authorize,MAX_CLOCK_SKEW_MS} from '../../src/authorization.ts';
import {clockOffset,serverClock} from '../../src/authorization-clock.ts';
import {isRetryableBusinessRejection,isRetryableClockAuthorizationRejection,isRetryableInventoryRejection,rebaseOperations,transition} from '../../src/sync.ts';
import {CatalogError,decimal,formatted} from '../../src/catalog.ts';
import {signedDecimal,cashMovementDelta,canRegisterManualCashMovement,MANUAL_CASH_MOVEMENT_DENIED} from '../../src/pos-domain.ts';
import {applyOrderEvent,eventAction,upgradeOrder,describeLine,effectiveSale} from '../../src/orders-domain.ts';
import type {OrderV2,OrderEvent,CommandEvent,Customer,SaleV2,RefundV2,PaymentCorrection} from '../../src/orders-domain.ts';
import type {Authorization,Signed,Snapshot,PosEvent,CashMovement,CashMovementClass,PaymentMethod} from '../../src/pos-domain.ts';
import type {Operation,Action} from '../../src/contracts.ts';
import type {LoyaltyCache} from '../../src/loyalty.ts';
import type {Shift,Outbox} from '../../src/pos/store.ts';
import type {SharedShift} from '../../src/shift-continuation.ts';
import * as shape from './generated/validators.js';
type Result=ReturnType<typeof applyOrderEvent>&{cashMovement?:CashMovement};
type Entry={operation:Operation;payload:string;signedId:string;state:Outbox['state'];error:string|null;errorCode?:string|null};
type Staged={entry:Entry;result:Result;fingerprint:string;actorId:string};
type Acknowledgement={kind:'accepted';receipt:Operation;quarantined?:{code:string;message:string}};
type Authorized={signed:Signed;digest?:string;unchanged?:true;snapshot?:Snapshot;customers?:Customer[];loyalty?:LoyaltyCache;openShift?:{id:string;actorId:string;actorName:string}|null;sharedShifts?:SharedShift[];closedShiftIds?:string[];purchaseCashMovements?:CashMovement[];shiftsDigest?:string;shiftsUnchanged?:true};
/** Una petición de la sincronización y lo necesario para saber, al volver, si su respuesta todavía aplica. */
export type SyncStep={deviceId:string;path:string;body:unknown}&({kind:'send';operationId:string}|{kind:'refresh';login:string;signature:string;sequence:number});
export type SyncReply={result?:unknown;error?:unknown};
const needsCredential=(error:unknown)=>error instanceof RemoteError&&['device_auth','device_revoked'].includes(error.code);
export type OrderPreview = {
 lines: { details: ReturnType<typeof describeLine> | null; error: string | null }[];
 total: string | null;
};
export interface BrowserData{
 version:1;installationId:string;sequence:number;previous:string|null;lastSyncAtMs:number|null;high:number;
 terminal?:{deviceId:string;branchId:string;installationId:string;token:string;publicKey:string};
 users:Record<string,{signed:Signed;passwordHash:string;revoked:boolean;actorId?:string}>;grants:Record<string,Signed>;
 session:{login:string;expires:number}|null;snapshots:Snapshot[];snapshotId:string|null;customers:Customer[];loyalty:LoyaltyCache|null;
 orders:Record<string,{actorId:string;order:OrderV2}>;selected:Record<string,string>;shifts:Shift[];sales:SaleV2[];refunds:RefundV2[];
 events:{id:string;actorId:string;event:OrderEvent|PosEvent;result:Result}[];stock:{sequence:number;itemId:string;quantity:string}[];
 outbox:Entry[];commands:Record<string,{fingerprint:string;response:Record<string,unknown>}>;staged:Staged|null;
 failures:Record<string,{count:number;until:number}>;retired?:boolean;authDigest?:{digest:string;snapshotId:string};
 /** Último estado de turnos que dio el servidor y que esta Caja aplicó: permite pedirle que no lo reenvíe si no cambió. */
 shiftsDigest?:{digest:string;sharedShiftIds:string[];closedShiftIds:string[];purchaseCashMovements:CashMovement[]};
 /** Diferencia hora del servidor - hora del equipo medida al validar el acceso online. */
 clockOffsetMs?:number;
 /** Estado aislado de las otras cajas activadas en este mismo navegador. */
 terminalProfiles?:Record<string,BrowserData>;
 centralOpenShift?:{id:string;actorId:string;actorName:string}|null;
 sharedShifts?:Record<string,SharedShift>;
 /** Salidas de efectivo por compras registradas en Administración con "Efectivo de la caja", por turno. */
 purchaseCashMovements?:Record<string,CashMovement[]>;
 shiftReceipts?:Record<string,ShiftReceipt>;
 /** Operaciones que el servidor apartó para revisión del dueño en lugar de bloquear la caja. */
 quarantined?:{operationId:string;kind:string;code:string;message:string;atMs:number}[];
 /** El cajero eligió apartar los rechazos de negocio: vale hasta que la fila quede vacía. */
 quarantineUntilEmpty?:boolean;
 /** Turnos que este navegador creía abiertos y el servidor ya no tiene (p. ej. borrados en una limpieza). */
 orphanedShifts?:{id:string;actorName:string;openedAtMs:number;detectedAtMs:number}[];
 /** Cierres centrales conocidos cuyo detalle conserva el responsable original. */
 closedShiftIds?:string[];
 lastSellers?:Record<string,string>;
 /** Última caja elegida por actor; nunca se hereda la de otra cuenta. */
 lastTerminals?:Record<string,string>;
}
export const blankData=():BrowserData=>({version:1,installationId:crypto.randomUUID(),sequence:0,previous:null,lastSyncAtMs:null,high:0,users:{},grants:{},session:null,snapshots:[],snapshotId:null,customers:[],loyalty:null,orders:{},selected:{},shifts:[],sales:[],refunds:[],events:[],stock:[],outbox:[],commands:{},staged:null,failures:{}});
const legacySequenceConflict='La secuencia ya fue utilizada por otra operación.';
const isSequenceConflict=(entry:Entry)=>entry.state==='reconciliation_required'&&(entry.errorCode==='sequence_conflict'||entry.error===legacySequenceConflict);
export class RemoteError extends Error{constructor(public status:number,public code:string,message:string){super(message);}}
let online=false;let connectionChecked=false;let message='';let startWall=Date.now(),startMono=performance.now();
/** Hora del servidor estimada: la hora del equipo corregida con el desfase medido al validar. */
const trustedNow=(data:BrowserData)=>serverClock(Date.now(),data.clockOffsetMs);
export class BrowserEngine{
 constructor(readonly db:IDBDatabase,public data:BrowserData){}
 async save(){await writeState(this.db,this.data);}
 async remote<T>(path:string,body?:unknown,anonymous=false,timeoutMs=5000):Promise<T>{let r:Response;try{r=await fetch('/api'+path,{method:body===undefined?'GET':'POST',credentials:anonymous?'omit':'same-origin',cache:'no-store',signal:AbortSignal.timeout(timeoutMs),headers:{'Content-Type':'application/json','X-Nativos-Request':'1',...(this.data.terminal?{'X-Pos-Token':this.data.terminal.token,'X-Pos-Installation':this.data.installationId}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});}catch{online=false;connectionChecked=true;throw new RemoteError(0,'network','Sin conexión. Las operaciones permanecen en este navegador.');}online=true;connectionChecked=true;
  if(!r.ok){
   const detail=await r.json().catch(()=>null);
   throw new RemoteError(r.status,detail?.code??'http_error',detail?.message??('El servidor respondió con error '+r.status+'.'));
  }
  try { return await r.json(); }
  catch { throw new RemoteError(502,'invalid_response','Respuesta incompleta del servidor. Vuelve a intentarlo.'); }
 }
 async recoverTerminalCredential() {
  const deviceId=this.data.terminal!.deviceId;
  this.data.terminal=await this.remote('/pos/enroll',{deviceId,installationId:this.data.installationId});
 }
 async signedRequest<T>(path:string, body:unknown):Promise<T> {
  try {
   return await this.remote<T>(path,body,true);
  } catch (error) {
   if (!needsCredential(error)) throw error;
   // The session can restore this installation. The original grant still identifies the actor.
   try {
    await this.recoverTerminalCredential();
   } catch (recoveryError) {
    if (recoveryError instanceof RemoteError && [401,403,404].includes(recoveryError.status)) throw error;
    throw recoveryError;
   }
   try { await this.save(); }
   catch { throw new RemoteError(503,'credential_save_failed','No se pudo guardar la credencial de Caja. Se volverá a intentar.'); }
   return this.remote<T>(path,body,true);
  }
 }
 now(){return trustedNow(this.data);}
 /** Hora de una operación nueva. Si el reloj del equipo retrocede, una hora anterior al acceso validado o a la apertura
  * del turno sería rechazada siempre por el servidor y trabaría la fila. */
 eventTime(){return Math.max(this.now(),this.data.high,this.shift()?.openedAtMs??0);}
 loginName(){const s=this.data.session;if(!s||s.expires<=Date.now())throw new Error('Inicia sesión en esta caja.');return s.login;}
 async auth(action:Action='data.read',login=this.loginName()){
  const t=this.data.terminal,u=this.data.users[login];if(!t||!u||u.revoked||this.data.retired)throw new Error('Inicia sesión en esta caja.');const a=await verify(u.signed,t.publicKey);
  if(a.grant.deviceId!==t.deviceId||a.grant.branchId!==t.branchId)throw new Error('Autorización de otra caja.');
  const decision=authorize({principal:a.principal,verifiedGrant:a.grant,action,branchId:t.branchId,deviceId:t.deviceId,mode:'offline',nowMs:this.now(),lastObservedAtMs:this.data.high});
  if(!decision.allowed)throw new Error(decision.reason==='offline_expired'?'Han pasado siete días. Inicia sesión online para volver a cobrar.':decision.reason==='clock_untrusted'?'El reloj retrocedió. Revalida tu acceso online.':'No tienes permiso para esta operación.');
  if(['sale.charge','sale.refund','shift.open'].includes(action)&&Date.now()+MAX_CLOCK_SKEW_MS<startWall+performance.now()-startMono)throw new Error('El reloj retrocedió. Revalida tu acceso online.');return a;
 }
 async cachedActorId(login:string,data=this.data){
  const user=data.users[login];
  if(user?.signed.document&&data.terminal)return (await verify(user.signed,data.terminal.publicKey)).grant.actorId;
  return user?.actorId;
 }
 async accept(...input:Parameters<BrowserEngine['adopt']>){await this.adopt(...input);await this.save();}
 /** Aplica la respuesta de authorize sin guardarla: quien llama guarda una sola vez. */
 async adopt(login:string,verifier:string,result:{signed:Signed;snapshot:Snapshot;customers:Customer[];loyalty:LoyaltyCache;openShift?:{id:string;actorId:string;actorName:string}|null;sharedShifts?:SharedShift[];closedShiftIds?:string[];purchaseCashMovements?:CashMovement[]},expectedActorId?:string){
  const a=await verify(result.signed,this.data.terminal!.publicKey);if(!shape.snapshot(result.snapshot)||result.snapshot.deviceId!==a.grant.deviceId||result.snapshot.branchId!==a.grant.branchId||a.grant.deviceId!==this.data.terminal!.deviceId||a.grant.branchId!==this.data.terminal!.branchId||a.grant.actorId!==a.principal.actorId)throw new Error('Catálogo incompleto. Conserva la descarga anterior.');
  const cached=this.data.users[login],boundActorId=cached?.passwordHash===verifier?await this.cachedActorId(login):undefined;
  if((cached?.passwordHash===verifier&&Boolean(verifier)&&boundActorId===undefined)||(expectedActorId!==undefined&&a.grant.actorId!==expectedActorId)||(boundActorId!==undefined&&a.grant.actorId!==boundActorId))
   throw new Error('La sesión online corresponde a otro usuario. Inicia sesión con tu cuenta para revalidar Caja.');
  this.data.users[login]={signed:result.signed,passwordHash:verifier,revoked:false,actorId:a.grant.actorId};this.data.high=a.grant.validatedAtMs;this.data.clockOffsetMs=clockOffset(a.grant.validatedAtMs,Date.now());startWall=Date.now();startMono=performance.now();this.data.customers=result.customers;this.data.loyalty=result.loyalty;this.data.centralOpenShift=result.openShift??null;
  if(!this.data.outbox.length){
   if(!this.data.staged&&result.snapshot.serverSequence>this.data.sequence){const previous=result.snapshot.serverOperationId;if((result.snapshot.serverSequence===0&&previous!==null)||(result.snapshot.serverSequence>0&&typeof previous!=='string'))throw new Error('El servidor no entregó un cursor de Caja completo.');this.data.sequence=result.snapshot.serverSequence;this.data.previous=previous??null;}
   if(!this.data.snapshots.some(s=>s.id===result.snapshot.id))this.data.snapshots.push(result.snapshot);this.data.snapshotId=result.snapshot.id;this.data.snapshots=retainedSnapshots(this.data);this.data.lastSyncAtMs=Date.now();
  }
  if(!this.data.outbox.length&&!this.data.staged){
   this.data.closedShiftIds=[...new Set([...(this.data.closedShiftIds??[]),...(result.closedShiftIds??[])])].filter(id=>this.data.shifts.some(s=>s.id===id&&s.closedAtMs===null));
   // Sin pendientes, el servidor ya recibió la apertura de cada turno local. Si no lo tiene abierto
   // ni cerrado, el turno fue borrado allá: deja de bloquear la caja, sin enviar ninguna operación.
   if(result.openShift!==undefined&&Array.isArray(result.closedShiftIds)){
    for(const s of this.data.shifts){
     if(s.closedAtMs!==null||s.id===result.openShift?.id||this.data.closedShiftIds.includes(s.id)||result.sharedShifts?.some(x=>x.shift.id===s.id)||this.data.orphanedShifts?.some(o=>o.id===s.id))continue;
     (this.data.orphanedShifts??=[]).push({id:s.id,actorName:s.actorName,openedAtMs:s.openedAtMs,detectedAtMs:Date.now()});
    }
   }
   const position=<T extends {id:string}>(rows:T[])=>new Map(rows.map((row,i)=>[row.id,i]));
   const put=<T extends {id:string}>(rows:T[],at:Map<string,number>,row:T)=>{const i=at.get(row.id);if(i===undefined){at.set(row.id,rows.length);rows.push(row);}else rows[i]=row;};
   const shiftAt=position(this.data.shifts),saleAt=position(this.data.sales),refundAt=position(this.data.refunds);
   for(const shared of result.sharedShifts??[]){
    this.data.sharedShifts??={};this.data.sharedShifts[shared.shift.id]=shared;
    put(this.data.shifts,shiftAt,structuredClone(shared.shift));
    for(const sale of shared.sales)put(this.data.sales,saleAt,sale);
    for(const refund of shared.refunds)put(this.data.refunds,refundAt,refund);
    if(shared.shift.closedAtMs!==null){
     const receipt=this.receiptFor(shared.shift);this.data.shiftReceipts??={};this.data.shiftReceipts[receipt.shiftId]=receipt;
     for(const command of Object.values(this.data.commands))if((command.response.shift as Shift|undefined)?.id===receipt.shiftId&&command.response.shiftReceipt)command.response={shift:structuredClone(shared.shift),shiftReceipt:receipt};
    }
   }
  }
  this.notePurchaseCash(result.purchaseCashMovements);
  pruneHistory(this.data);
 }
 /** Incorpora al turno abierto local las salidas de compras pagadas con su efectivo (y sus devoluciones al anular). */
 notePurchaseCash(movements:CashMovement[]|undefined){
  for(const m of movements??[]){
   const shift=this.data.shifts.find(s=>s.id===m.shiftId);
   // Un turno compartido ya recibe del servidor su libro y su esperado completos.
   if(!shift||shift.closedAtMs!==null||this.data.sharedShifts?.[shift.id])continue;
   const known=(this.data.purchaseCashMovements??={})[shift.id]??=[];
   if(known.some(k=>k.id===m.id))continue;
   known.push(m);shift.expected=formatted(signedDecimal(shift.expected)+signedDecimal(m.cashDelta));
  }
 }
 async login(login:string,password:string,sessionExists=false,expectedActorId?:string){
  login=login.toLowerCase();
  try{
   if(!sessionExists){const session=await this.remote<{actorId:string}>('/login',{login,password});expectedActorId=session.actorId;}
   const me=await this.remote<{user:{id:string;login:string;role:string};branches:{id:string;name:string}[]}>('/me');
   if(me.user.login!==login||(expectedActorId!==undefined&&me.user.id!==expectedActorId))throw new Error('La sesión online corresponde a otro usuario. Inicia sesión con tu cuenta para revalidar Caja.');
   expectedActorId=me.user.id;
   let verifier=password?await passwordHash(password):this.data.users[login]?.passwordHash??'';
   if(!password&&this.data.users[login]){
    const boundActorId=await this.cachedActorId(login);
    if((boundActorId!==undefined&&boundActorId!==expectedActorId)||(boundActorId===undefined&&Boolean(verifier)))throw new Error('La cuenta cambió. Ingresa tu contraseña para habilitar Caja de nuevo.');
   }
   const devices=await this.devicesFor(me.branches),preferred=this.data.lastTerminals?.[expectedActorId];
   const device=devices.find(d=>d.id===preferred)??devices[0];
   if(!device)throw new Error('Tu cuenta no tiene una caja activa en sus sucursales autorizadas. Consulta al dueño.');
   if(!password&&!verifier){
    const profile=this.data.terminalProfiles?.[device.id],user=profile?.users[login];
    if(profile&&user){
     const actorId=await this.cachedActorId(login,profile);
     if(actorId!==expectedActorId&&Boolean(user.passwordHash))throw new Error('La cuenta cambió. Ingresa tu contraseña para habilitar Caja de nuevo.');
     if(actorId===expectedActorId)verifier=user.passwordHash;
    }
   }
   await this.enterTerminal(device.id,login,verifier,expectedActorId);
   message='';return {needsEnrollment:false};
  }catch(e){if(!(e instanceof RemoteError)||e.status!==0)throw e;await this.offlineLogin(login,password,expectedActorId);return {needsEnrollment:false};}
 }
 async devicesFor(branches:{id:string;name:string}[]){
  // Todas a la vez: con internet lento, preguntar una por una sumaba una espera por sucursal al ingreso.
  const details=await Promise.all(branches.map(branch=>this.remote<{devices:{id:string;name:string;active:boolean}[]}>('/branches/'+branch.id)));
  const devices=details.flatMap((detail,i)=>detail.devices.filter(d=>d.active).map(d=>({id:d.id,name:d.name,branchName:branches[i]!.name})));
  return devices.sort((a,b)=>a.id.localeCompare(b.id));
 }
 loadProfile(deviceId:string,terminal?:BrowserData['terminal']){
  const current=this.data,profiles=structuredClone(current.terminalProfiles??{});
  if(current.terminal){const {terminalProfiles:_ignored,...profile}=structuredClone(current);profiles[current.terminal.deviceId]=profile;}
  const saved=profiles[deviceId];
  if(saved?.terminal&&(saved.terminal.deviceId!==deviceId||saved.installationId!==current.installationId||saved.terminal.installationId!==current.installationId))throw new Error('Perfil de otra instalación. Conserva los datos de Caja.');
  const next=saved?structuredClone(saved):blankData();
  next.installationId=current.installationId;next.terminalProfiles=profiles;next.lastTerminals={...current.lastTerminals};next.session=null;
  if(terminal)next.terminal=terminal;
  this.data=next;
 }
 async enterTerminal(deviceId:string,login:string,verifier:string,actorId:string){
  const previous=structuredClone(this.data);
  try{
   const existingProfile=this.data.terminal?.deviceId===deviceId||Boolean(this.data.terminalProfiles?.[deviceId]?.terminal);
   if(this.data.terminal?.deviceId!==deviceId){
    const saved=this.data.terminalProfiles?.[deviceId];
    // A failed first preparation can retry without replacing an unseen server token.
    const installationId=this.data.terminal?this.data.installationId:crypto.randomUUID();
    const terminal=saved?.terminal??await this.remote<NonNullable<BrowserData['terminal']>>('/pos/enroll',{deviceId,installationId,sourceDeviceId:this.data.terminal?.deviceId});
    this.data.installationId=installationId;
    this.loadProfile(deviceId,terminal);
   }
   if(existingProfile){
    await this.recoverTerminalCredential();
    for(const entry of this.data.outbox){
     if(entry.errorCode==='device_revoked'||entry.errorCode==='device_auth'){
      entry.state='retry';entry.error=null;entry.errorCode=null;
     }
    }
   }
   await this.sync(false);
   await this.accept(login,verifier,await this.remote('/pos/authorize',{sellerSupport:true,deviceId,previous:null}),actorId);
   this.data.session={login,expires:Date.now()+12*3600_000};
   await this.auth();this.data.lastTerminals??={};this.data.lastTerminals[actorId]=deviceId;await this.save();
   if(!previous.terminal)await navigator.storage?.persist?.().catch(()=>false);
  }catch(error){this.data=previous;await this.save();throw error;}
 }
 async offlineLogin(login:string,password:string,expectedActorId?:string){
  const fail=this.data.failures[login];if(fail&&fail.until>Date.now())throw new Error('Espera antes de volver a intentar el acceso offline.');
  const profiles=[this.data,...Object.values(this.data.terminalProfiles??{}).filter(p=>p.terminal?.deviceId!==this.data.terminal?.deviceId)];
  const candidates:{deviceId:string;actorId:string}[]=[];
  for(const profile of profiles){
   const user=profile.users[login],terminal=profile.terminal;
   if(!terminal||!user?.passwordHash||user.revoked||profile.retired||!await verifyPassword(password,user.passwordHash))continue;
   let a:Authorization;try{a=await verify(user.signed,terminal.publicKey);}catch{continue;}
   if(expectedActorId!==undefined&&a.grant.actorId!==expectedActorId)continue;
   if(authorize({principal:a.principal,verifiedGrant:a.grant,action:'data.read',branchId:terminal.branchId,deviceId:terminal.deviceId,mode:'offline',nowMs:trustedNow(profile),lastObservedAtMs:profile.high}).allowed)candidates.push({deviceId:terminal.deviceId,actorId:a.grant.actorId});
  }
  const preferred=candidates.find(c=>this.data.lastTerminals?.[c.actorId]===c.deviceId),candidate=preferred??candidates.sort((a,b)=>a.deviceId.localeCompare(b.deviceId))[0];
  if(!candidate){const count=(fail?.count??0)+1;this.data.failures[login]={count,until:count>=5?Date.now()+300000:0};await this.save();throw new Error('Credenciales offline incorrectas.');}
  const previous=structuredClone(this.data);
  try{
   if(this.data.terminal?.deviceId!==candidate.deviceId)this.loadProfile(candidate.deviceId);
   await this.auth('data.read',login);this.data.session={login,expires:Date.now()+12*3600_000};delete this.data.failures[login];
   this.data.lastTerminals??={};this.data.lastTerminals[candidate.actorId]=candidate.deviceId;await this.save();
  }catch(error){this.data=previous;await this.save();throw error;}
 }
 async session(){const me=await this.remote<{user:{id:string;login:string}}>('/me');return this.login(me.user.login,'',true,me.user.id);}
 async preparePassword(password:string){
  const login=this.loginName(),user=this.data.users[login]!;if(user.passwordHash&&await this.cachedActorId(login)!==undefined)return;
  if(!password)throw new Error('Ingresa tu contraseña para habilitar el acceso sin conexión.');
  const session=await this.remote<{actorId:string}>('/login',{login,password});
  const boundActorId=await this.cachedActorId(login);
  if(boundActorId!==undefined&&boundActorId!==session.actorId)throw new Error('La cuenta cambió. Inicia sesión de nuevo para activar Caja.');
  const verifier=await passwordHash(password);
  if(this.data.terminal){
   const authorization=await this.remote<Parameters<BrowserEngine['accept']>[2]>('/pos/authorize',{
    deviceId:this.data.terminal.deviceId, sellerSupport:true, previous:null
   });
   await this.accept(login,verifier,authorization,session.actorId);
   return;
  }
  // Before enrollment there is no installation yet: keep the verifier for it.
  user.passwordHash=verifier;user.actorId=session.actorId;await this.save();
 }
 async terminals(){const me=await this.remote<{branches:{id:string;name:string}[]}>('/me');return this.devicesFor(me.branches);}
 async switchTerminal(deviceId:string){
  const current=this.data.terminal;if(!current||current.deviceId===deviceId)return this.state();
  await this.sync();
  if(this.data.outbox.length||this.data.staged)throw new Error('Sincroniza o resuelve los pendientes antes de cambiar de sucursal.');
  const login=this.loginName(),user=this.data.users[login]!,a=await this.auth();
  await this.enterTerminal(deviceId,login,user.passwordHash,a.grant.actorId);
  return this.state();
 }
 ledgerFor(shift:Shift){
  const shared=this.data.sharedShifts?.[shift.id];
  const events=this.data.events.filter(e=>e.event.shiftId===shift.id);
  return {
   sales:[...events.flatMap(e=>e.result.sale?[e.result.sale]:[]),...(shared?.sales??[])],
   refunds:[...events.flatMap(e=>e.result.refund?[e.result.refund]:[]),...(shared?.refunds??[])],
   cashMovements:[...events.flatMap(e=>e.result.cashMovement?[e.result.cashMovement]:[]),...(shared?.cashMovements??[]),...(this.data.purchaseCashMovements?.[shift.id]??[]).filter(m=>!shared?.cashMovements.some(x=>x.id===m.id))],
   paymentCorrections:[...events.flatMap(e=>'correction' in e.result&&e.result.correction?[e.result.correction]:[]),...(shared?.paymentCorrections??[])]
  };
 }
 /** Correcciones de medio de pago conocidas en este navegador (propias y de turnos compartidos), sin repetir. */
 paymentCorrections():PaymentCorrection[]{
  const all=[...this.data.events.flatMap(e=>'correction' in e.result&&e.result.correction?[e.result.correction]:[]),...Object.values(this.data.sharedShifts??{}).flatMap(s=>s.paymentCorrections??[])];
  return [...new Map(all.map(c=>[c.id,c])).values()];
 }
 /** Ventas del turno abierto propio que todavía admiten corregir su medio de pago (sin devoluciones). */
 correctableSaleIds(actorId:string){
  const shift=this.shift();if(!shift||shift.actorId!==actorId)return [];
  return this.ledgerFor(shift).sales.filter(s=>!this.data.refunds.some(r=>r.saleId===s.id)).map(s=>s.id);
 }
 receiptFor(shift:Shift):ShiftReceipt{
  const terminal=this.data.terminal!;
  return buildShiftReceipt(shift,terminal.branchId,terminal.deviceId,this.ledgerFor(shift));
 }
 shift(){return this.data.shifts.find(s=>s.closedAtMs===null&&!this.data.closedShiftIds?.includes(s.id)&&!this.data.orphanedShifts?.some(o=>o.id===s.id))??null;}
 async checkShiftOpening(){
  try{await this.refresh();}catch(error){if(!(error instanceof RemoteError)||error.status!==0)throw error;}
  if(this.shift())throw new Error('Esta caja ya tiene un turno abierto. Continúalo desde Turno.');
  const remote=this.data.centralOpenShift;
  if(remote&&!this.data.shifts.some(s=>s.id===remote.id))throw new Error(`Esta caja tiene un turno abierto de ${remote.actorName} en otro navegador. Entra a Turno para continuar el mismo turno con su responsable.`);
 }
 async resumeShift(){
  this.ensureWritable();await this.auth('shift.open');await this.sync(false);
  if(this.data.outbox.length||this.data.staged)throw new Error('Sincroniza los pendientes de este navegador antes de continuar el turno.');
  await this.refresh();const a=await this.auth('sale.charge'),shift=this.data.centralOpenShift;
  if(!shift||shift.actorId!==a.grant.actorId)throw new Error('Inicia sesión con el responsable del turno para continuarlo.');
  if(!this.shift())await this.remote('/pos/shift/resume',{deviceId:this.data.terminal!.deviceId,shiftId:shift.id});
  await this.refresh();return this.state();
 }
 snapshot(){return this.data.snapshots.find(s=>s.id===this.data.snapshotId)??null;}
 current(actorId:string){const list=Object.values(this.data.orders).filter(o=>o.actorId===actorId&&!o.order.closed);return list.find(o=>o.order.id===this.data.selected[actorId])?.order??list.at(-1)?.order??upgradeOrder({id:crypto.randomUUID(),revision:0,snapshotId:this.data.snapshotId??'',lines:[]});}
 async state(){const a=await this.auth();let canCharge=true,restriction='',canRefund=true,canReauthorize=false;try{await this.auth('sale.charge');}catch(e){canCharge=false;const reason=(e as Error).message;canReauthorize=reason==='El reloj retrocedió. Revalida tu acceso online.';restriction=canReauthorize?'':reason;}try{await this.auth('sale.refund');}catch{canRefund=false;}
  const d=this.data,corrections=this.paymentCorrections(),order=this.current(a.grant.actorId),snapshot=this.snapshot(),shift=this.shift(),lastClosedShift=d.shifts.filter(s=>s.closedAtMs!==null).at(-1)??null;const stock=new Map(snapshot?.stock.map(i=>[i.itemId,signedDecimal(i.quantity)])??[]);for(const m of d.stock.filter(m=>m.sequence>(snapshot?.serverSequence??0)))stock.set(m.itemId,(stock.get(m.itemId)??0n)+signedDecimal(m.quantity));
  const ledger=d.sharedShifts?.[shift?.id??lastClosedShift?.id??''];
  // An acknowledged operation may still be absent from the last downloaded ledger.
  const localEvents=d.events.filter(e=>e.event.shiftId===(shift?.id??lastClosedShift?.id)&&(!ledger||e.result.sale&&!ledger.sales.some(s=>s.id===e.result.sale!.id)||e.result.refund&&!ledger.refunds.some(r=>r.id===e.result.refund!.id)||e.result.cashMovement&&!ledger.cashMovements.some(m=>m.id===e.result.cashMovement!.id)));
  let tip=ledger?signedDecimal(ledger.tip):0n,shipping=ledger?signedDecimal(ledger.shipping):0n;for(const e of localEvents){if(e.result.sale){tip+=signedDecimal(e.result.sale.tipPaid);shipping+=signedDecimal(e.result.sale.shippingPaid);}if(e.result.refund){tip-=signedDecimal(e.result.refund.tip);shipping-=signedDecimal(e.result.refund.shipping);}}
  const loyaltyPending=d.outbox.flatMap(o=>{const s=d.sales.find(s=>s.id===o.operation.operationId);if(s?.loyalty)return[{id:s.id,customerId:s.customer!.id,earned:s.loyalty.earnedPoints,reversed:'0',restored:'0'}];const r=d.refunds.find(r=>r.id===o.operation.operationId);return r?.loyalty?[{id:r.id,customerId:r.loyalty.customerId,earned:'0',reversed:r.loyalty.earnedReversed,restored:r.loyalty.redeemedRestored}]:[];});
  const reconciliation=d.outbox.find(o=>o.state==='reconciliation_required');const syncBlocked=Boolean(reconciliation);if(syncBlocked){canCharge=false;restriction='Concilia las operaciones pendientes antes de continuar.';canRefund=false;}
  const lines = order.lines.map(line => {
   try { return { details: describeLine(line, d.snapshots), error: null }; }
   catch (error) {
    if (!(error instanceof CatalogError)) throw error;
    return { details: null, error: error.message };
   }
  });
  const preview: OrderPreview | null = lines.length ? {
   lines,
   total: lines.some(line => !line.details) ? null : formatted(lines.reduce((sum, line) => sum + decimal(line.details!.amount), 0n)),
  } : null;
  return {offlinePasswordReady:Boolean(d.users[this.loginName()]?.passwordHash),quarantined:(d.quarantined??[]).filter(q=>Date.now()-q.atMs<7*86400000),canRetryBusinessRejection:d.outbox.some(isRetryableBusinessRejection),orphanedShift:d.orphanedShifts?.filter(o=>Date.now()-o.detectedAtMs<86400000).at(-1)??null,lastSellerId:d.lastSellers?.[a.grant.actorId]??null,sharedShift:Boolean(ledger),canResumeShift:d.centralOpenShift?.actorId===a.grant.actorId,otherBrowserShift:d.centralOpenShift&&!d.shifts.some(s=>s.id===d.centralOpenShift!.id)?d.centralOpenShift:null,noOpenSale:d.selected[a.grant.actorId]===''&&!Object.values(d.orders).some(o=>o.actorId===a.grant.actorId&&!o.order.closed),user:{id:a.grant.actorId,name:a.actorName},branchId:a.grant.branchId,deviceId:a.grant.deviceId,expiresAtMs:a.grant.expiresAtMs,online,connectionChecked,message,canCharge:canCharge&&!d.staged,canCashMovement:a.principal.actions.includes('cash.movement')&&!d.staged&&!syncBlocked,restriction,canReauthorize,canRefund,snapshot,orderSnapshots:withOrderWarehouses(d),snapshots:d.snapshots,order,orderNumbers:orderNumbers(Object.values(d.orders).filter(o=>o.actorId===a.grant.actorId).map(o=>o.order),order),orders:Object.values(d.orders).filter(o=>o.actorId===a.grant.actorId&&!o.order.closed).map(o=>o.order),customers:d.customers,shift,lastClosedShift,currentShiftPreview:shift?buildShiftPreview(shift,a.grant.branchId,a.grant.deviceId,this.ledgerFor(shift),this.now()):null,pendingShiftIds:d.outbox.flatMap(o=>{const event=JSON.parse(o.payload) as PosEvent;return event.kind==='shift.close'?[event.shiftId]:[];}),shiftReceipts:d.shifts.filter(s=>s.closedAtMs!==null).sort((a,b)=>b.closedAtMs!-a.closedAtMs!).map(s=>d.shiftReceipts?.[s.id]??this.receiptFor(s)),shiftSummary:{tip:formatted(tip),shipping:formatted(shipping)},preview,sales:d.sales.slice(-50).reverse().map(s=>effectiveSale(s,corrections)),correctableSaleIds:this.correctableSaleIds(a.grant.actorId),refunds:d.refunds,cashMovements:[...(ledger?.cashMovements??[]),...localEvents.flatMap(e=>e.result.cashMovement?[e.result.cashMovement]:[]),...(d.purchaseCashMovements?.[shift?.id??lastClosedShift?.id??'']??[]).filter(m=>!ledger?.cashMovements.some(x=>x.id===m.id))].sort((x,y)=>x.occurredAtMs-y.occurredAtMs).reverse(),events:d.events.filter(e=>e.actorId===a.grant.actorId).slice(-50).reverse(),stock:[...stock].map(([itemId,q])=>({itemId,quantity:formatted(q),negative:q<0n})),pending:d.outbox.map(o=>({id:o.operation.operationId,sequence:o.operation.sequence,state:o.state,error:o.error,errorCode:o.errorCode??null})),reconciliationRequired:syncBlocked,canReconcileSequence:Boolean(reconciliation&&isSequenceConflict(reconciliation)),canRetryInventoryRejection:Boolean(reconciliation&&isRetryableInventoryRejection(reconciliation)),canRetryAuthorizationRejection:Boolean(reconciliation&&isRetryableClockAuthorizationRejection(reconciliation)),reconciliationMessage:reconciliation?.error??null,lastSyncAtMs:d.lastSyncAtMs,loyalty:d.loyalty,loyaltyPending,redemptionPending:d.staged?{id:d.staged.entry.operation.operationId,actorId:d.staged.actorId,total:d.staged.result.sale?.total}:null};
 }
 async archive(a:Authorization){this.data.grants[a.grant.grantId]=this.data.users[this.loginName()]!.signed;this.data.high=Math.max(this.data.high,this.now());}
 ensureWritable(){if(this.data.outbox.some(o=>o.state==='reconciliation_required'))throw new Error('Concilia las operaciones pendientes antes de continuar.');}
 async entry(id:string,event:OrderEvent|PosEvent,a:Authorization,version:1|2|3|4):Promise<Entry>{const payload=JSON.stringify(event);return {operation:{version:1,operationId:id,deviceId:a.grant.deviceId,branchId:a.grant.branchId,actorId:a.grant.actorId,sequence:this.data.sequence+1,previousOperationId:this.data.previous,payloadHash:await hash(payload),payloadVersion:version},payload,signedId:a.grant.grantId,state:'pending',error:null};}
 async replay(id:string,intent:unknown,actorId:string){const fingerprint=await hash(JSON.stringify({actor:actorId,intent}));const old=this.data.commands[id];if(old&&old.fingerprint!==fingerprint)throw new Error('Identificador utilizado por otro comando.');return {fingerprint,response:old?.response};}
 record(entry:Entry,fingerprint:string,response:Record<string,unknown>){this.data.outbox.push(entry);this.data.sequence=entry.operation.sequence;this.data.previous=entry.operation.operationId;this.data.commands[entry.operation.operationId]={fingerprint,response};}
 apply(staged:Staged){const d=this.data,{result:r,entry:e,actorId}=staged,id=e.operation.operationId;if(r.order){const selected=selectionAfterUpdate(Object.values(d.orders).filter(o=>o.actorId===actorId).map(o=>o.order),d.selected[actorId],r.order);d.orders[r.order.id]={actorId,order:r.order};if(selected)d.selected[actorId]=selected;else if(JSON.parse(e.payload).kind==='order.cancel')d.selected[actorId]='';else delete d.selected[actorId];}if(r.sale){d.sales.push(r.sale);if(r.sale.sellerId){d.lastSellers??={};d.lastSellers[actorId]=r.sale.sellerId;}}if(r.refund)d.refunds.push(r.refund);d.events.push({id,actorId,event:JSON.parse(e.payload) as OrderEvent|PosEvent,result:r});if(r.sale||r.refund||r.cashMovement||r.correction){const s=this.shift()!;s.expected=formatted(signedDecimal(s.expected)+signedDecimal(r.cashDelta));}for(const m of r.movements)d.stock.push({sequence:e.operation.sequence,itemId:m.itemId,quantity:m.quantity});this.record(e,staged.fingerprint,r);}
 async command(id:string,input:CommandEvent){if(!shape.command(input))throw new Error('Revisa los campos del pedido.');let a=await this.auth();const intent={kind:'orders.v2',event:input};const replay=await this.replay(id,intent,a.grant.actorId);if(replay.response)return replay.response;this.ensureWritable();if(input.kind==='sale.split'&&(!input.sellerId||!input.sellerSnapshotId))throw new Error('Selecciona un vendedor para este cobro.');if(this.data.staged)throw new Error('Recupera o cancela el canje pendiente.');await this.auth(eventAction(input));if(input.kind==='order.save'&&input.order.lines.some(l=>l.discount.value!=='0'))await this.auth('sale.discount');
  const redeem=input.kind==='sale.split'&&BigInt(input.points??'0')>0n;if(redeem){if(!a.principal.actions.includes('loyalty.redeem'))throw new Error('No tienes permiso para canjear.');await this.sync(false);if(this.data.outbox.length)throw new Error('Sincroniza los pendientes antes de canjear.');await this.refresh();a=await this.auth('sale.charge');}
  const body=structuredClone(input);if(body.kind==='sale.split'){const p=body.points??'0',quoted=body.ruleId;delete body.points;delete body.ruleId;const cache=this.data.loyalty,member=cache?.members.find(m=>m.customerId===body.customerId);if(quoted&&quoted!==cache?.rule.id)throw new Error('Las reglas cambiaron. Revisa el cobro.');if(redeem&&!member)throw new Error('Inscribe al cliente antes de canjear.');if(cache&&member)body.loyalty={rule:cache.rule,redeemedPoints:p,knownBalance:member.balance,memberSince:member.enrolledAtMs};}
  if('orderId'in body){const old=this.data.orders[body.orderId]?.order;if(old?.revision===0&&body.revision===0){await this.command(crypto.randomUUID(),{kind:'order.save',order:old});body.revision=1;}}
  this.useCurrentCatalog(body);
  const event:OrderEvent={...body,occurredAtMs:this.eventTime(),shiftId:this.shift()?.id??null};const orderId=event.kind==='order.save'?event.order.id:'orderId'in event?event.orderId:null;const owned=orderId?this.data.orders[orderId]:null;if(owned&&owned.actorId!==a.grant.actorId)throw new Error('El pedido pertenece a otro usuario.');const shift=this.shift();if(['sale.split','sale.refund','sale.payment_correction'].includes(event.kind)&&(!shift||shift.actorId!==a.grant.actorId))throw new Error('Abre un turno propio para cobrar o devolver.');if(event.kind==='sale.payment_correction'&&!this.ledgerFor(shift!).sales.some(s=>s.id===event.saleId))throw new Error('Solo puedes corregir ventas del turno abierto.');
  const cid=event.kind==='sale.split'?event.customerId:event.kind==='order.save'?event.order.customerId:null;const customer=this.data.customers.find(c=>c.id===cid)??null;if(cid&&!customer)throw new Error('Selecciona un cliente sincronizado.');const originalSale=event.kind==='sale.refund'||event.kind==='sale.payment_correction'?this.data.sales.find(s=>s.id===event.saleId)??null:null;
  const entry=await this.entry(id,event,a,event.kind==='sale.payment_correction'||event.kind==='sale.split'&&event.sellerId||originalSale?.sellerId?4:event.kind==='sale.split'&&event.loyalty||originalSale?.loyalty?3:2);const result=applyOrderEvent(event,{id,receiptNumber:`${a.grant.branchId}-${a.grant.deviceId}-${this.data.installationId}-${entry.operation.sequence}`,actorId:a.grant.actorId,actorName:a.actorName,branchId:a.grant.branchId,deviceId:a.grant.deviceId,order:owned?.order??null,snapshots:withOrderWarehouses(this.data),customer,originalSale,refunds:originalSale?this.data.refunds.filter(r=>r.saleId===originalSale.id):[],corrections:originalSale?this.paymentCorrections().filter(c=>c.saleId===originalSale.id):[]});
  if (event.kind === 'order.cancel' && result.order) {
   // Validate newly created remainders before committing, keeping older queued events replayable.
   const cancelled = new Set(event.lines.map(line => line.lineId));
   for (const line of result.order.lines) {
    if (cancelled.has(line.id)) describeLine(line, this.data.snapshots);
   }
  }
  await this.archive(a);const staged={entry,result,fingerprint:replay.fingerprint,actorId:a.grant.actorId};if(redeem){this.data.staged=staged;await this.save();return this.recover();}this.apply(staged);await this.save();return result;
 }
 /** La pantalla pudo quedar un catálogo atrás mientras sincronizaba: lo que se agrega ahora toma el vigente. Lo ya guardado conserva el suyo. */
 useCurrentCatalog(body:CommandEvent){
  const current=this.data.snapshotId,missing=(id:string)=>!this.data.snapshots.some(s=>s.id===id);
  if(!current)return;
  if(body.kind==='sale.split'&&body.sellerSnapshotId&&missing(body.sellerSnapshotId))body.sellerSnapshotId=current;
  if(body.kind!=='order.save')return;
  const saved=this.data.orders[body.order.id]?.order;
  if(!saved&&missing(body.order.snapshotId))body.order.snapshotId=current;
  for(const line of body.order.lines)if(missing(line.snapshotId)&&!saved?.lines.some(l=>l.id===line.id&&l.snapshotId===line.snapshotId))line.snapshotId=current;
 }
 async shiftCommand(id:string,kind:'shift.open'|'shift.close',value:string){let a=await this.auth();const intent={kind,value};const replay=await this.replay(id,intent,a.grant.actorId);if(replay.response)return replay.response;this.ensureWritable();await this.auth(kind);decimal(value);if(this.data.staged)throw new Error('Resuelve el canje pendiente.');if(kind==='shift.close'&&this.data.sharedShifts?.[this.shift()?.id??'']){await this.sync(false);if(this.data.outbox.length)throw new Error('Sincroniza los pendientes antes de cerrar el turno compartido.');await this.refresh();a=await this.auth(kind);}const existing=this.shift();if(kind==='shift.open'?existing!==null:!existing||existing.actorId!==a.grant.actorId)throw new Error('La caja tiene otro turno o no te pertenece.');if(kind==='shift.open'){await this.checkShiftOpening();a=await this.auth(kind);}const now=this.eventTime();const event:PosEvent=kind==='shift.open'?{kind,shiftId:crypto.randomUUID(),openingCash:value,occurredAtMs:now}:{kind,shiftId:existing!.id,counted:value,occurredAtMs:now};const entry=await this.entry(id,event,a,1);let shift:Shift;if(kind==='shift.open'){shift={id:event.shiftId,actorId:a.grant.actorId,actorName:a.actorName,openingCash:value,expected:value,openedAtMs:now,closedAtMs:null,counted:null,difference:null};this.data.shifts.push(shift);}else{shift=existing!;shift.closedAtMs=now;shift.counted=value;shift.difference=formatted(decimal(value)-signedDecimal(shift.expected));}const shiftReceipt=kind==='shift.close'?this.receiptFor(shift):undefined;if(shiftReceipt){this.data.shiftReceipts??={};this.data.shiftReceipts[shift.id]=shiftReceipt;}const response={shift:structuredClone(shift),...(shiftReceipt?{shiftReceipt}:{})};await this.archive(a);this.record(entry,replay.fingerprint,response);await this.save();return response;}
 async cashMovementCommand(id:string,input:{class:CashMovementClass;method:PaymentMethod;amount:string;reason:string;reversesMovementId:string|null;category?:string}){
  let a=await this.auth();
  const intent={kind:'cash.movement',...input};
  const replay=await this.replay(id,intent,a.grant.actorId);
  if(replay.response)return {cashMovement:replay.response.cashMovement};
  this.ensureWritable();
  if(this.data.staged)throw new Error('Resuelve el canje pendiente.');
  if(!a.principal.actions.includes('cash.movement'))throw new Error('No tienes permiso para registrar movimientos de caja.');
  if(!canRegisterManualCashMovement(a.principal.role,input.class,input.method))throw new Error(MANUAL_CASH_MOVEMENT_DENIED);
  await this.remote('/me');
  await this.refresh();
  a=await this.auth();
  const shift=this.shift();
  if(!shift||shift.actorId!==a.grant.actorId)throw new Error('Abre un turno propio antes de registrar el movimiento.');
  const delta=cashMovementDelta(shift.id,this.ledgerFor(shift).cashMovements,input);
  const event:PosEvent={kind:'cash.movement',shiftId:shift.id,movementId:crypto.randomUUID(),class:input.class,method:input.method,amount:input.amount,reason:input.reason.trim(),reversesMovementId:input.reversesMovementId,...(input.class==='expense'&&input.category?{category:input.category}:{}),occurredAtMs:this.eventTime()};
  const entry=await this.entry(id,event,a,1);
  const movement:CashMovement={id:event.movementId,shiftId:shift.id,class:event.class,method:event.method,amount:formatted(decimal(event.amount)),cashDelta:formatted(delta),reason:event.reason,reversesMovementId:event.reversesMovementId,occurredAtMs:event.occurredAtMs,actorName:a.actorName};
  const result:Result={order:null,sale:null,refund:null,correction:null,comanda:null,movements:[],warehouseId:'',cashDelta:movement.cashDelta,cashMovement:movement};
  await this.archive(a);
  this.apply({entry,result,fingerprint:replay.fingerprint,actorId:a.grant.actorId});
  await this.save();
  return {cashMovement:movement};
 }
 async recover(cancel=false){const s=this.data.staged;if(!s)return null;const signed=this.data.grants[s.entry.signedId];if(!signed)throw new Error('Falta autorización histórica.');if(cancel){const result=await this.signedRequest<{committed:boolean}>('/pos/redemption/cancel',{operationId:s.entry.operation.operationId,deviceId:s.entry.operation.deviceId,signed});if(!result.committed){this.data.staged=null;await this.save();return null;}}
  const result=await this.signedRequest<{kind:'accepted';receipt:Operation}>('/pos/sync',{operation:s.entry.operation,payload:s.entry.payload,signed});if(result.kind!=='accepted'||transition('pending',s.entry.operation,result)!=='acknowledged')throw new Error('Acuse incorrecto. Conserva el intento.');this.apply(s);this.data.outbox=this.data.outbox.filter(o=>o.operation.operationId!==s.entry.operation.operationId);this.data.staged=null;await this.save();return s.result;
 }
 async refresh(){const login=this.loginName(),u=this.data.users[login];if(!u||!this.data.terminal)return;try{await this.applyRefresh(login,await this.signedRequest<Authorized>('/pos/authorize',this.refreshRequest(u.signed)));}catch(e){await this.noteDenied(login,e);throw e;}}
 async noteDenied(login:string,error:unknown){if(error instanceof RemoteError&&error.status===403){this.data.users[login]!.revoked=true;await this.save();}}
 /** Catálogo y turnos ya guardados aquí que el servidor puede no reenviar. */
 knownDownloads(){
  // Send the digest of the catalog/customers/loyalty already stored here so the server can skip resending them.
  const known=this.data.authDigest,cached=known&&known.snapshotId===this.data.snapshotId?this.data.snapshots.find(s=>s.id===known.snapshotId):undefined;
  // Lo mismo para turnos compartidos, cierres y salidas por compras, siempre que conserve aquí cada turno que describe.
  const knownShifts=this.data.shiftsDigest,shiftsCached=knownShifts&&knownShifts.sharedShiftIds.every(id=>this.data.sharedShifts?.[id])?knownShifts:undefined;
  return {known,cached,shiftsCached};
 }
 refreshRequest(previous:Signed){const {known,cached,shiftsCached}=this.knownDownloads();return {sellerSupport:true,deviceId:this.data.terminal!.deviceId,previous,...(cached?{knownDigest:known!.digest}:{}),...(shiftsCached?{knownShiftsDigest:shiftsCached.digest}:{})};}
 async applyRefresh(login:string,r:Authorized){
  const {known,cached,shiftsCached}=this.knownDownloads();
  const unchanged=r.unchanged===true&&cached!==undefined&&r.digest===known!.digest;
  if(!unchanged&&!r.snapshot)throw new Error('Catálogo incompleto. Conserva la descarga anterior.');
  const shiftsUnchanged=r.shiftsUnchanged===true&&shiftsCached!==undefined&&r.shiftsDigest===shiftsCached.digest;
  if(r.shiftsUnchanged===true&&!shiftsUnchanged){delete this.data.shiftsDigest;await this.save();throw new Error('Turnos incompletos. Conserva la descarga anterior.');}
  const shifts:Pick<Authorized,'sharedShifts'|'closedShiftIds'|'purchaseCashMovements'>=shiftsUnchanged?{sharedShifts:shiftsCached!.sharedShiftIds.map(id=>this.data.sharedShifts![id]!).filter(s=>s.shift.closedAtMs===null),closedShiftIds:shiftsCached!.closedShiftIds,purchaseCashMovements:shiftsCached!.purchaseCashMovements}:{...(r.sharedShifts?{sharedShifts:r.sharedShifts}:{}),...(r.closedShiftIds?{closedShiftIds:r.closedShiftIds}:{}),...(r.purchaseCashMovements?{purchaseCashMovements:r.purchaseCashMovements}:{})};
  // adopt() solo guarda los turnos compartidos cuando no hay operaciones pendientes.
  const shiftsApplied=!this.data.outbox.length&&!this.data.staged;
  const snapshot=unchanged?cached!:r.snapshot!;
  await this.adopt(login,this.data.users[login]!.passwordHash,{...r,...shifts,snapshot,customers:unchanged?this.data.customers:r.customers??[],loyalty:unchanged?{...this.data.loyalty!,asOfMs:(JSON.parse(r.signed.document) as Authorization).grant.validatedAtMs}:r.loyalty!});
  // Only remember the digest when this browser actually adopted the catalog it describes.
  if(r.digest&&this.data.snapshotId===snapshot.id)this.data.authDigest={digest:r.digest,snapshotId:snapshot.id};else delete this.data.authDigest;
  if(r.shiftsDigest&&shiftsApplied&&Array.isArray(shifts.sharedShifts)&&Array.isArray(shifts.closedShiftIds))this.data.shiftsDigest={digest:r.shiftsDigest,sharedShiftIds:(shiftsUnchanged?shiftsCached!.sharedShiftIds:shifts.sharedShifts.map(x=>x.shift.id)).filter(id=>this.data.sharedShifts?.[id]),closedShiftIds:shifts.closedShiftIds,purchaseCashMovements:shifts.purchaseCashMovements??[]};else delete this.data.shiftsDigest;await this.save();
 }
 async reauthorize(){const login=this.loginName(),u=this.data.users[login],terminal=this.data.terminal;if(!u||!terminal)throw new Error('Inicia sesión en esta caja.');const result=await this.remote<{signed:Signed;snapshot:Snapshot;customers:Customer[];loyalty:LoyaltyCache}>('/pos/authorize',{sellerSupport:true,deviceId:terminal.deviceId,previous:null});await this.accept(login,u.passwordHash,result);message='';return this.state();}
 async reconcileSequence(){const conflict=this.data.outbox.find(isSequenceConflict);if(!conflict)throw new Error('No hay un conflicto de secuencia recuperable.');if(this.data.staged)throw new Error('Resuelve primero el canje pendiente.');const login=this.loginName(),u=this.data.users[login]!,result=await this.signedRequest<{signed:Signed;snapshot:Snapshot;customers:Customer[];loyalty:LoyaltyCache}>('/pos/authorize',{sellerSupport:true,deviceId:this.data.terminal!.deviceId,previous:u.signed});await this.accept(login,u.passwordHash,result);const cursor={sequence:result.snapshot.serverSequence,operationId:result.snapshot.serverOperationId??null};if(cursor.sequence>0&&!cursor.operationId)throw new Error('El servidor no entregó un cursor de Caja completo.');if(cursor.sequence<conflict.operation.sequence)throw new Error('El cursor central no confirma la colisión. Sincroniza nuevamente.');const old=this.data.outbox.map(o=>o.operation),rebased=rebaseOperations(old,cursor),sequences=new Map(old.map((o,i)=>[o.sequence,rebased[i]!.sequence]));this.data.stock=this.data.stock.map(row=>sequences.has(row.sequence)?{...row,sequence:sequences.get(row.sequence)!}:row);for(let i=0;i<this.data.outbox.length;i++){const entry=this.data.outbox[i]!,operation=rebased[i]!,receiptNumber=`${operation.branchId}-${operation.deviceId}-${this.data.installationId}-${operation.sequence}`;entry.operation=operation;entry.state='pending';entry.error=null;entry.errorCode=null;const sale=this.data.sales.find(s=>s.id===operation.operationId);if(sale)sale.receiptNumber=receiptNumber;const event=this.data.events.find(e=>e.id===operation.operationId);if(event?.result.sale)event.result.sale.receiptNumber=receiptNumber;const response=this.data.commands[operation.operationId]?.response as Result|undefined;if(response?.sale)response.sale.receiptNumber=receiptNumber;}const last=rebased.at(-1)!;this.data.sequence=last.sequence;this.data.previous=last.operationId;message='';await this.save();await this.sync(false);if(!this.data.outbox.length)await this.refresh();return this.state();}
 async retryInventoryRejection(){const rejection=this.data.outbox.find(isRetryableInventoryRejection);if(!rejection)throw new Error('No hay un rechazo de inventario recuperable.');if(this.data.staged)throw new Error('Resuelve primero el canje pendiente.');rejection.state='retry';rejection.error=null;rejection.errorCode=null;message='';await this.save();await this.sync(false);if(!this.data.outbox.length)await this.refresh();return this.state();}
 noteQuarantine(entry:Entry,quarantined?:{code:string;message:string}){
  if(!quarantined)return;
  let kind='operación';try{kind=String((JSON.parse(entry.payload) as {kind?:unknown}).kind??kind);}catch{}
  (this.data.quarantined??=[]).push({operationId:entry.operation.operationId,kind,code:quarantined.code,message:quarantined.message,atMs:Date.now()});
  this.data.quarantined=this.data.quarantined.slice(-50);
 }
 async retryBusinessRejection(){const rejection=this.data.outbox.find(isRetryableBusinessRejection);if(!rejection)throw new Error('No hay un rechazo que se pueda apartar para revisión.');if(this.data.staged)throw new Error('Resuelve primero el canje pendiente.');rejection.state='retry';rejection.error=null;rejection.errorCode=null;this.data.quarantineUntilEmpty=true;message='';await this.save();await this.sync(false);if(!this.data.outbox.length)await this.refresh();return this.state();}
 async retryAuthorizationRejection(){const rejection=this.data.outbox.find(isRetryableClockAuthorizationRejection);if(!rejection)throw new Error('No hay un rechazo de autorización recuperable.');if(this.data.staged)throw new Error('Resuelve primero el canje pendiente.');rejection.state='retry';rejection.error=null;rejection.errorCode=null;message='';await this.save();await this.sync(false);if(!this.data.outbox.length)await this.refresh();return this.state();}
 outgoing(o:Entry){const signed=this.data.grants[o.signedId];if(!signed)throw new Error('Falta autorización histórica.');return {operation:o.operation,payload:o.payload,signed,...(this.data.quarantineUntilEmpty?{quarantine:true}:{})};}
 async acknowledge(o:Entry,r:Acknowledgement){if(r.kind!=='accepted'||transition(o.state,o.operation,r)!=='acknowledged')throw new Error('Acuse incorrecto.');this.noteQuarantine(o,r.quarantined);this.data.outbox=this.data.outbox.filter(p=>p.operation.operationId!==o.operation.operationId);await this.save();}
 async noteUnsent(o:Entry,e:unknown){message=(e as Error).message;o.state=e instanceof RemoteError&&(e.status===0||e.status>=500||e.status===429||e.code==='predecessor_required')?'retry':'reconciliation_required';o.error=message;o.errorCode=e instanceof RemoteError?e.code:null;if(e instanceof RemoteError&&e.code==='device_revoked')for(const u of Object.values(this.data.users))u.revoked=true;await this.save();}
 /** Sincroniza sin soltar la Caja: para acciones que necesitan el resultado antes de seguir. El envío habitual es syncInBackground. */
 async sync(refresh=true){if(!this.data.terminal)return;message='';for(const o of [...this.data.outbox]){if(o.state==='reconciliation_required'){const issue=o.error??'Pendiente de conciliación.';try{await this.remote('/me');}catch(e){if(e instanceof RemoteError&&e.status===0){message=e.message;return;}}message=issue;return;}try{await this.acknowledge(o,await this.signedRequest<Acknowledgement>('/pos/sync',this.outgoing(o)));}catch(e){await this.noteUnsent(o,e);return;}}
  if(!this.data.outbox.length&&this.data.quarantineUntilEmpty){delete this.data.quarantineUntilEmpty;await this.save();}
  if(this.data.staged){try{await this.recover();}catch(e){message=(e as Error).message;return;}}if(refresh){try{await this.refresh();}catch(e){message=(e as Error).message;}}
 }
 /** Siguiente petición de la sincronización, para enviarla con la Caja libre. null: no queda nada por pedir. */
 async nextStep():Promise<SyncStep|null>{
  await this.auth();
  const login=this.loginName(),u=this.data.users[login]!,deviceId=this.data.terminal!.deviceId,o=this.data.outbox[0];
  // Un canje a medias, una revisión pendiente o el cierre de un apartado son raros y ya bloquean el cobro: siguen el camino completo.
  if(this.data.staged||o?.state==='reconciliation_required'||!o&&this.data.quarantineUntilEmpty){await this.sync();return null;}
  if(!o)return {kind:'refresh',deviceId,login,signature:u.signed.signature,sequence:this.data.sequence,path:'/pos/authorize',body:this.refreshRequest(u.signed)};
  try{return {kind:'send',deviceId,operationId:o.operation.operationId,path:'/pos/sync',body:this.outgoing(o)};}catch(e){await this.noteUnsent(o,e);return null;}
 }
 /** Guarda el resultado de una petición. Mientras viajaba pudo haber cobros, otro usuario u otra sucursal: se relee todo. */
 async finishStep(step:SyncStep,reply:SyncReply):Promise<SyncStep|null>{
  if(this.data.terminal?.deviceId!==step.deviceId)return null;
  if(needsCredential(reply.error)){await this.auth();await this.sync();return null;}
  if(step.kind==='send'){
   const o=this.data.outbox.find(p=>p.operation.operationId===step.operationId);
   // Si otra acción ya la confirmó, el servidor devolvió el mismo acuse y no hay nada que cambiar.
   if(o)try{if(reply.error)throw reply.error;await this.acknowledge(o,reply.result as Acknowledgement);}catch(e){await this.noteUnsent(o,e);return null;}
   return this.nextStep();
  }
  // Una autorización más reciente u operaciones ya enviadas dejan vieja esta respuesta.
  const replaced=this.data.session?.login!==step.login||this.data.users[step.login]?.signed.signature!==step.signature;
  if(replaced||!reply.error&&!this.data.outbox.length&&!this.data.staged&&this.data.sequence!==step.sequence){if(!reply.error)message='';return null;}
  try{if(reply.error)throw reply.error;await this.applyRefresh(step.login,reply.result as Authorized);message='';}catch(e){message=(e as Error).message;await this.noteDenied(step.login,e);}
  return null;
 }
}
export async function useEngine<T>(fn:(e:BrowserEngine)=>Promise<T>){return locked(async db=>{const data=await readState<BrowserData>(db)??blankData();if(data.version!==1)throw new Error('Versión de Caja incompatible. Conserva los datos.');const e=new BrowserEngine(db,data);return fn(e);});}
type State=Awaited<ReturnType<BrowserEngine['state']>>;
let queued:Promise<State>|null=null;
/** Envía los pendientes y actualiza dejando vender: la red se espera con la Caja libre y solo guardar el resultado la ocupa.
 * Un segundo bloqueo evita dos envíos a la vez entre pestañas; quien pide sincronizar mientras otro espera comparte ese turno. */
export function syncInBackground():Promise<State>{
 if(queued)return queued;
 const run:Promise<State>=Promise.resolve().then(async()=>await navigator.locks.request('nativos-caja-sync',async()=>{
  queued=null;
  let current:{engine:BrowserEngine;step:SyncStep|null}=await useEngine(async engine=>({engine,step:await engine.nextStep()}));
  while(current.step){
   const {engine,step}=current;
   const reply:SyncReply=await engine.remote(step.path,step.body,true).then(result=>({result}),error=>({error}));
   current=await useEngine(async next=>({engine:next,step:await next.finishStep(step,reply)}));
  }
  return useEngine(e=>e.state());
 }));
 queued=run;run.catch(()=>{if(queued===run)queued=null;});
 return run;
}
export async function browserCall<T>(path:string,body:Record<string,unknown>={}):Promise<T>{
 if(path==='/sync')return await syncInBackground() as T;
 // Solo consulta la red: no ocupa la Caja mientras espera.
 if(path==='/terminals')return await (await useEngine(async e=>e)).terminals() as T;
 return useEngine(async e=>{
 let result:unknown;
 if(path==='/login')result=await e.login(String(body.login),String(body.password));
 else if(path==='/session')result=await e.session();
 else if(path==='/prepare-offline-password'){await e.auth();await e.preparePassword(String(body.password??''));result=await e.state();}
 else if(path==='/terminal/switch')result=await e.switchTerminal(String(body.deviceId));
 else if(path==='/logout'){localStorage.setItem('nativos-session-ended',String(Date.now()));e.data.session=null;await e.save();try{await e.remote('/logout',{});}catch{}result={ok:true};}
 else if(path==='/v2/dismiss-draft'){const a=await e.auth();e.ensureWritable();if(e.data.staged||Object.values(e.data.orders).some(o=>o.actorId===a.grant.actorId&&!o.order.closed))throw new Error('El pedido cambió. Recarga la caja.');e.data.selected[a.grant.actorId]='';await e.save();result=await e.state();}
 else if(path==='/v2/state')result=await e.state();
 else if(path==='/v2/command')result=await e.command(String(body.operationId),body.event as CommandEvent);
 else if(path==='/v2/select'){const a=await e.auth();const row=e.data.orders[String(body.orderId)];if(!row||row.order.closed||row.actorId!==a.grant.actorId)throw new Error('Pedido de otro usuario.');e.data.selected[a.grant.actorId]=row.order.id;await e.save();result=await e.state();}
 else if(path==='/shift/resume')result=await e.resumeShift();
 else if(path==='/shift/open'||path==='/shift/close')result=await e.shiftCommand(String(body.operationId),path==='/shift/open'?'shift.open':'shift.close',String(body.openingCash??body.counted));
 else if(path==='/cash/movement')result=await e.cashMovementCommand(String(body.operationId),body as {class:CashMovementClass;method:PaymentMethod;amount:string;reason:string;reversesMovementId:string|null;category?:string});
 else if(path==='/sync/reconcile'){await e.auth();result=await e.reconcileSequence();}
 else if(path==='/sync/retry-inventory'){await e.auth();result=await e.retryInventoryRejection();}
 else if(path==='/sync/retry-business'){await e.auth();result=await e.retryBusinessRejection();}
 else if(path==='/sync/retry-authorization'){await e.auth();result=await e.retryAuthorizationRejection();}
 else if(path==='/reauthorize')result=await e.reauthorize();
 else if(path==='/loyalty/resolve'){const a=await e.auth();if(e.data.staged?.actorId!==a.grant.actorId)throw new Error('El canje debe resolverlo su responsable.');result=await e.recover(body.cancel===true);}
 else if(path==='/loyalty/refresh'){await e.auth();await e.refresh();result=e.data.loyalty;}
 else if(path==='/loyalty/enroll'){await e.auth();result=await e.remote('/loyalty/enroll',body);await e.refresh();}
 else throw new Error('Operación de Caja desconocida.');return result as T;
 });}
