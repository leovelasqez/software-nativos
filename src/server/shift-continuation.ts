import type { PoolClient } from 'pg';
import type { SharedShift } from '../shift-continuation.ts';
import type { CashMovement, Snapshot } from '../pos-domain.ts';
import type { RefundV2, PaymentCorrection } from '../orders-domain.ts';
import { legacySale } from '../orders-domain.ts';
import { formatted } from '../catalog.ts';
import { signedDecimal } from '../pos-domain.ts';

type CashMovementRow = { id: string; shift_id: string; class: CashMovement['class']; payment_method: CashMovement['method']; amount: string; cash_delta: string; reason: string; reverses_id: string | null; occurred_at: Date; actor_name: string; data: { source?: string; purchaseId?: string } };
export function cashMovementFromRow(m: CashMovementRow): CashMovement {
  return { id: m.id, shiftId: m.shift_id, class: m.class, method: m.payment_method, amount: formatted(signedDecimal(m.amount)), cashDelta: formatted(signedDecimal(m.cash_delta)),
    reason: m.reason, reversesMovementId: m.reverses_id, occurredAtMs: new Date(m.occurred_at).getTime(), actorName: m.actor_name,
    ...(m.data?.source === 'purchase' && m.data.purchaseId ? { purchaseId: m.data.purchaseId } : {}) };
}
export async function shiftCashMovements(c: PoolClient, shiftId: string, purchasesOnly = false) {
  return (await c.query<CashMovementRow>(`SELECT m.id,m.shift_id,m.class,m.payment_method,m.amount::text,m.cash_delta::text,m.reason,m.reverses_id,m.occurred_at,m.data,u.name AS actor_name
    FROM pos_cash_movements m JOIN app_users u ON u.id=m.actor_id WHERE m.shift_id=$1${purchasesOnly ? ` AND m.data->>'source'='purchase'` : ''} ORDER BY m.occurred_at,m.id`, [shiftId])).rows.map(cashMovementFromRow);
}
/** Correcciones de medio de pago de las ventas de un turno, en orden. */
export async function shiftPaymentCorrections(c: PoolClient, shiftId: string) {
  return (await c.query<{ data: PaymentCorrection }>('SELECT data FROM pos_payment_corrections WHERE shift_id=$1 ORDER BY occurred_at,id', [shiftId])).rows.map(r => r.data);
}

/** Salidas de compras pagadas con el efectivo de la caja (y sus devoluciones) del turno abierto de esta caja.
 * Se registran en Administración, no en la Caja: la Caja las incorpora a su efectivo esperado al sincronizar. */
export async function purchaseCashMovements(c: PoolClient, deviceId: string) {
  const open = (await c.query<{ id: string }>('SELECT id FROM pos_shifts WHERE device_id=$1 AND closed_at IS NULL', [deviceId])).rows[0];
  return open ? shiftCashMovements(c, open.id, true) : [];
}

export async function closedShiftIds(c: PoolClient, deviceId: string, installationId: string) {
  return (await c.query<{ id: string }>(`SELECT id FROM pos_shifts WHERE device_id=$1 AND closed_at IS NOT NULL
    AND (installation_id=$2 OR $2=ANY(resumed_installations)) ORDER BY id`, [deviceId, installationId])).rows.map(row => row.id);
}

export async function sharedShifts(c: PoolClient, deviceId: string, installationId: string, actorId: string): Promise<SharedShift[]> {
  const shifts = (await c.query(`SELECT s.*,u.name AS actor_name,
    (s.opening_cash+(SELECT coalesce(sum(cash_applied),0) FROM pos_sales WHERE shift_id=s.id)
    +(SELECT coalesce(sum(cash_applied),0) FROM pos_refunds WHERE shift_id=s.id)
    +(SELECT coalesce(sum(cash_delta),0) FROM pos_cash_movements WHERE shift_id=s.id)
    +(SELECT coalesce(sum(cash_applied),0) FROM pos_payment_corrections WHERE shift_id=s.id))::text AS current_expected
    FROM pos_shifts s JOIN app_users u ON u.id=s.actor_id WHERE s.device_id=$1 AND s.actor_id=$3
    AND (cardinality(s.resumed_installations)>0 OR s.closed_at IS NOT NULL) AND (s.installation_id=$2 OR $2=ANY(s.resumed_installations)) ORDER BY s.opened_at`, [deviceId,installationId,actorId])).rows;
  if (!shifts.length) return [];
  const result: SharedShift[] = [];
  for (const row of shifts) {
    const rawSales = (await c.query('SELECT data FROM pos_sales WHERE shift_id=$1 ORDER BY occurred_at,id',[row.id])).rows.map(r=>r.data);
    const snapshotIds = [...new Set(rawSales.filter(s=>!('products' in s)).flatMap(s=>(s.lines as {snapshotId:string}[]).map(l=>l.snapshotId)))];
    const snapshots = snapshotIds.length ? (await c.query<{data:Snapshot}>('SELECT data FROM pos_full_snapshots WHERE device_id=$1 AND id=ANY($2::text[])',[deviceId,snapshotIds])).rows.map(r=>r.data) : [];
    const sales = rawSales.map(s=>legacySale(s,snapshots));
    const refunds = (await c.query<{data:RefundV2}>('SELECT data FROM pos_refunds WHERE shift_id=$1 ORDER BY id',[row.id])).rows.map(r=>r.data);
    const cashMovements = await shiftCashMovements(c,row.id), paymentCorrections = await shiftPaymentCorrections(c,row.id);
    result.push({shift:{id:row.id,actorId:row.actor_id,actorName:row.actor_name,openingCash:formatted(signedDecimal(row.opening_cash)),expected:formatted(signedDecimal(row.closed_at?row.expected:row.current_expected)),openedAtMs:new Date(row.opened_at).getTime(),closedAtMs:row.closed_at?new Date(row.closed_at).getTime():null,counted:row.counted===null?null:formatted(signedDecimal(row.counted)),difference:row.difference===null?null:formatted(signedDecimal(row.difference))},sales,refunds,cashMovements,paymentCorrections,
      tip:formatted(sales.reduce((n,s)=>n+signedDecimal(s.tipPaid),0n)-refunds.reduce((n,r)=>n+signedDecimal(r.tip),0n)),
      shipping:formatted(sales.reduce((n,s)=>n+signedDecimal(s.shippingPaid),0n)-refunds.reduce((n,r)=>n+signedDecimal(r.shipping),0n))});
  }
  return result;
}
