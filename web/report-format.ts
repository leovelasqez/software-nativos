export { reportLabel } from '../src/report-labels.ts';
const moneyFields = new Set(['commissionAmount','commissionKnown','unitAmount','products','discounts','discount','redemption','redeemedAmount','tips','tip','shipping','refunds','cash','digital','total','subtotal','rounding','gross','amount','paidAmount','pendingAmount','received','applied','cashApplied','cashDelta','change','tipPaid','shippingPaid','openingCash','expected','counted','difference']);
const dateFields = new Set(['occurredAt','occurredAtMs','openedAt','closedAt','createdAt']);
export const isNumericReportColumn = (key: string) => moneyFields.has(key) || ['quantity', 'minimum', 'earned', 'redeemed', 'earnedReversed', 'redeemedRestored'].includes(key);
const values: Record<string,string> = { sale:'Venta', refund:'Devolución', shift:'Turno', movement:'Movimiento', waste:'Desperdicio', internal_consumption:'Consumo interno', income:'Ingreso', expense:'Gasto', withdrawal:'Retiro', correction:'Corrección', cash:'Efectivo',card:'Tarjeta',transfer:'Transferencia',breb:'Bre-B',daviplata:'Daviplata',nequi:'Nequi',centro:'Centro',milan:'Milán' };
export function reportValue(key: string, value: unknown): string {
  if(value===null || value===undefined || value==='') return '—';
  if(typeof value==='boolean') return value?'Sí':'No';
  if(moneyFields.has(key) && /^-?\d+(\.\d+)?$/.test(String(value))) return new Intl.NumberFormat('es-CO',{style:'currency',currency:'COP',maximumFractionDigits:6}).format(Number(value));
  if(dateFields.has(key)) { const date = new Date(typeof value==='number'?value:String(value)); if(!Number.isNaN(date.valueOf())) return date.toLocaleString('es-CO',{timeZone:'America/Bogota'}); }
  if(key==='customer' && typeof value==='object') return String((value as {name?:string}).name ?? 'Consumidor final');
  if(typeof value==='object') return Array.isArray(value)?`${value.length} registros`:'Ver detalle';
  if(key==='quantity' || key==='minimum') return new Intl.NumberFormat('es-CO',{maximumFractionDigits:6}).format(Number(value));
  return ['kind','class','branchId','paymentMethod','method'].includes(key)?values[String(value)]??String(value):String(value);
}
export const reportColumns: Record<string,string[]> = {
  sellers:['sellerName','saleCount','refundCount','products','tips','commissionKnown','commissionAmount','commissionPending','commissionStatus'],
  cash:['kind','openedAt','occurredAt','openingCash','expected','counted','difference','amount'],
  inventory:['name','reference','warehouse','quantity','minimum'],
  purchases:['purchasedOn','supplier','paymentMethod','paidAmount'],
  expenses:['branchId','category','amount','paidAmount','pendingAmount'],
  waste:['occurredAt','item','kind','quantity','reason'],
  loyalty:['customerId','saleId','earned','redeemed','earnedReversed','redeemedRestored'],
};
