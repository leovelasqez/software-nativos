import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { SharedShift } from '../shift-continuation.ts';
import type { CashMovement } from '../pos-domain.ts';
import type { RefundV2, PaymentCorrection } from '../orders-domain.ts';
import { legacySale } from '../orders-domain.ts';
import { formatted } from '../catalog.ts';
import { signedDecimal } from '../pos-domain.ts';
import { loadSnapshots } from './pos-snapshots.ts';

type CashMovementRow = { id: string; shift_id: string; class: CashMovement['class']; payment_method: CashMovement['method']; amount: string; cash_delta: string; reason: string; reverses_id: string | null; occurred_at: Date; actor_name: string; data: { source?: string; purchaseId?: string } };
export function cashMovementFromRow(m: CashMovementRow): CashMovement {
  return { id: m.id, shiftId: m.shift_id, class: m.class, method: m.payment_method, amount: formatted(signedDecimal(m.amount)), cashDelta: formatted(signedDecimal(m.cash_delta)),
    reason: m.reason, reversesMovementId: m.reverses_id, occurredAtMs: new Date(m.occurred_at).getTime(), actorName: m.actor_name,
    ...(m.data?.source === 'purchase' && m.data.purchaseId ? { purchaseId: m.data.purchaseId } : {}) };
}
const cashMovementSelect = `SELECT m.id,m.shift_id,m.class,m.payment_method,m.amount::text,m.cash_delta::text,m.reason,m.reverses_id,m.occurred_at,m.data,u.name AS actor_name
    FROM pos_cash_movements m JOIN app_users u ON u.id=m.actor_id`;
export async function shiftCashMovements(c: PoolClient, shiftId: string, purchasesOnly = false) {
  return (await c.query<CashMovementRow>(`${cashMovementSelect} WHERE m.shift_id=$1${purchasesOnly ? ` AND m.data->>'source'='purchase'` : ''} ORDER BY m.occurred_at,m.id`, [shiftId])).rows.map(cashMovementFromRow);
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

const md5 = (value: string) => createHash('md5').update(value).digest('hex');

/**
 * Digest de los turnos que ve esta Caja, sin leer sus ventas: un turno cerrado ya no cambia, así que basta su id, y
 * del abierto bastan los ids de sus operaciones, que solo se agregan. La primera mitad resume todo el estado; la
 * segunda, solo los cierres en orden: permite saber después cuáles ya tenía la Caja y enviarle los que faltan.
 */
export async function shiftsDigest(c: PoolClient, deviceId: string, installationId: string, actorId: string) {
  const state = (await c.query<{ closed: string; ids: string; open: string | null; names: string }>(`WITH local AS (
      SELECT id,actor_id,closed_at FROM pos_shifts WHERE device_id=$1 AND closed_at IS NOT NULL AND (installation_id=$2 OR $2=ANY(resumed_installations)))
    SELECT (SELECT md5(coalesce(string_agg(id,',' ORDER BY closed_at,id),'')) FROM local WHERE actor_id=$3) AS closed,
      (SELECT md5(coalesce(string_agg(id,',' ORDER BY id),'')) FROM local) AS ids,
      (SELECT md5(jsonb_build_array(s.id,s.actor_id,s.installation_id,s.resumed_installations,
          (SELECT string_agg(id,',' ORDER BY id) FROM pos_sales WHERE shift_id=s.id),(SELECT string_agg(id,',' ORDER BY id) FROM pos_refunds WHERE shift_id=s.id),
          (SELECT string_agg(id,',' ORDER BY id) FROM pos_cash_movements WHERE shift_id=s.id),(SELECT string_agg(id,',' ORDER BY id) FROM pos_payment_corrections WHERE shift_id=s.id))::text)
        FROM pos_shifts s WHERE s.device_id=$1 AND s.closed_at IS NULL) AS open,
      (SELECT md5(jsonb_agg(jsonb_build_array(id,name) ORDER BY id)::text) FROM app_users) AS names`, [deviceId, installationId, actorId])).rows[0]!;
  return md5(JSON.stringify([deviceId, installationId, actorId, state])) + state.closed;
}

/** Cierres que se envían a una Caja de la que no se sabe qué tiene: guarda sus propios cierres, solo faltan los recientes. */
const RECENT_CLOSED_SHIFTS = 30;
/** Cierres posteriores a los que resume el digest de la Caja. */
export function closedShiftsAfter(ids: string[], knownDigest: string | undefined) {
  const known = knownDigest?.slice(32), hash = createHash('md5');
  for (let count = 0; known && count <= ids.length; count++) {
    if (count) hash.update((count > 1 ? ',' : '') + ids[count - 1]);
    if (hash.copy().digest('hex') === known) return ids.slice(count);
  }
  return ids.slice(-RECENT_CLOSED_SHIFTS);
}

type ShiftRow = { id: string; actor_id: string; actor_name: string; opening_cash: string; opened_at: Date; closed_at: Date | null; counted: string | null; expected: string | null; difference: string | null; current_expected: string | null };
const amount = (value: string) => formatted(signedDecimal(value));
function byShift<T extends { shift_id: string }>(rows: T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) { const group = groups.get(row.shift_id); if (group) group.push(row); else groups.set(row.shift_id, [row]); }
  return groups;
}

/** El turno compartido abierto y los cierres que la Caja todavía no tiene. */
export async function sharedShifts(c: PoolClient, deviceId: string, installationId: string, actorId: string, knownDigest?: string): Promise<SharedShift[]> {
  const closed = (await c.query<{ id: string }>(`SELECT id FROM pos_shifts WHERE device_id=$1 AND actor_id=$3 AND closed_at IS NOT NULL
    AND (installation_id=$2 OR $2=ANY(resumed_installations)) ORDER BY closed_at,id`, [deviceId, installationId, actorId])).rows.map(row => row.id);
  const shifts = (await c.query<ShiftRow>(`SELECT s.id,s.actor_id,u.name AS actor_name,s.opening_cash,s.opened_at,s.closed_at,s.counted,s.expected,s.difference,
    CASE WHEN s.closed_at IS NULL THEN (s.opening_cash+(SELECT coalesce(sum(cash_applied),0) FROM pos_sales WHERE shift_id=s.id)
    +(SELECT coalesce(sum(cash_applied),0) FROM pos_refunds WHERE shift_id=s.id)
    +(SELECT coalesce(sum(cash_delta),0) FROM pos_cash_movements WHERE shift_id=s.id)
    +(SELECT coalesce(sum(cash_applied),0) FROM pos_payment_corrections WHERE shift_id=s.id))::text END AS current_expected
    FROM pos_shifts s JOIN app_users u ON u.id=s.actor_id WHERE s.id=ANY($4::text[]) OR (s.device_id=$1 AND s.actor_id=$3 AND s.closed_at IS NULL
    AND cardinality(s.resumed_installations)>0 AND (s.installation_id=$2 OR $2=ANY(s.resumed_installations))) ORDER BY s.opened_at`,
  [deviceId, installationId, actorId, closedShiftsAfter(closed, knownDigest)])).rows;
  if (!shifts.length) return [];
  const ids = [shifts.map(row => row.id)];
  const salesRows = (await c.query<{ shift_id: string; data: Record<string, unknown> }>('SELECT shift_id,data FROM pos_sales WHERE shift_id=ANY($1::text[]) ORDER BY occurred_at,id', ids)).rows;
  const snapshotIds = [...new Set(salesRows.filter(row => !('products' in row.data)).flatMap(row => (row.data.lines as { snapshotId: string }[]).map(line => line.snapshotId)))];
  const snapshots = await loadSnapshots(c, deviceId, snapshotIds);
  const salesByShift = byShift(salesRows);
  const refundsByShift = byShift((await c.query<{ shift_id: string; data: RefundV2 }>('SELECT shift_id,data FROM pos_refunds WHERE shift_id=ANY($1::text[]) ORDER BY id', ids)).rows);
  const movementsByShift = byShift((await c.query<CashMovementRow>(`${cashMovementSelect} WHERE m.shift_id=ANY($1::text[]) ORDER BY m.occurred_at,m.id`, ids)).rows);
  const correctionsByShift = byShift((await c.query<{ shift_id: string; data: PaymentCorrection }>('SELECT shift_id,data FROM pos_payment_corrections WHERE shift_id=ANY($1::text[]) ORDER BY occurred_at,id', ids)).rows);
  return shifts.map(row => {
    const sales = (salesByShift.get(row.id) ?? []).map(r => legacySale(r.data, snapshots)), refunds = (refundsByShift.get(row.id) ?? []).map(r => r.data);
    return {
      shift: { id: row.id, actorId: row.actor_id, actorName: row.actor_name, openingCash: amount(row.opening_cash), expected: amount((row.closed_at ? row.expected : row.current_expected)!),
        openedAtMs: new Date(row.opened_at).getTime(), closedAtMs: row.closed_at ? new Date(row.closed_at).getTime() : null,
        counted: row.counted === null ? null : amount(row.counted), difference: row.difference === null ? null : amount(row.difference) },
      sales, refunds, cashMovements: (movementsByShift.get(row.id) ?? []).map(cashMovementFromRow), paymentCorrections: (correctionsByShift.get(row.id) ?? []).map(r => r.data),
      tip: formatted(sales.reduce((n, s) => n + signedDecimal(s.tipPaid), 0n) - refunds.reduce((n, r) => n + signedDecimal(r.tip), 0n)),
      shipping: formatted(sales.reduce((n, s) => n + signedDecimal(s.shippingPaid), 0n) - refunds.reduce((n, r) => n + signedDecimal(r.shipping), 0n)),
    };
  });
}
