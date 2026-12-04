import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { propertyOptions } from './property-options.ts';
import { authorize, defaultActions, isWithinGrantClock, MAX_CLOCK_SKEW_MS, publicProduct } from '../src/authorization.ts';
import { isGrant, isPrincipal, WEEK_MS } from '../src/contracts.ts';
import type { Action, OfflineGrant, Principal, Role } from '../src/contracts.ts';

// Synthetic identities/time, never business configuration or real user records.
const start = 1_800_000_000_000;
function principal(role: Role = 'cashier'): Principal {
  return { version: 1, actorId: 'test-user', kind: 'human', role, active: true,
    branchIds: ['test-centro'], actions: defaultActions(role) };
}
function grant(): OfflineGrant {
  return { version: 1, grantId: 'test-grant', actorId: 'test-user', deviceId: 'test-device',
    branchId: 'test-centro', validatedAtMs: start, expiresAtMs: start + WEEK_MS,
    actions: defaultActions('cashier') };
}
function request(action: Action = 'sale.charge') {
  return { principal: principal(), action, branchId: 'test-centro', deviceId: 'test-device',
    mode: 'offline' as const, verifiedGrant: grant(), nowMs: start + 1, lastObservedAtMs: start };
}

test('AC-007-03/06, AC-019-07 (propiedad): la deriva admitida y el vencimiento preservan la recuperación', () => {
  const week = 7 * 24 * 60 * 60 * 1000;
  const offset = fc.oneof(
    fc.integer({ min: -10_000, max: 10_000 }),
    fc.integer({ min: week - 10_000, max: week + 10_000 }),
    fc.integer({ min: 0, max: 2 * week }),
  );
  fc.assert(fc.property(offset, fc.integer({ min: 0, max: 10_000 }),
    fc.constantFrom('sale.charge', 'shift.open', 'sale.cancel', 'sale.discount'), (elapsed, clockRollback, action) => {
      const nowMs = start + elapsed;
      const lastObservedAtMs = Math.max(start, nowMs + clockRollback);
      const input = { ...request(action), nowMs, lastObservedAtMs };
      const trusted = elapsed >= -5000 && clockRollback <= 5000;
      assert.equal(authorize(input).allowed, trusted && elapsed < week);
      assert.equal(isWithinGrantClock(nowMs, start), elapsed >= -5000);
      for (const recovery of ['data.read', 'order.write', 'shift.close'] as const) {
        assert.equal(authorize({ ...input, action: recovery }).allowed, true);
      }
    }), { ...propertyOptions(), examples: [
    [-5001, 0, 'sale.charge'], [-5000, 0, 'shift.open'], [0, 5000, 'sale.cancel'],
    [0, 5001, 'sale.discount'], [week - 1, 0, 'sale.charge'], [week, 0, 'shift.open'],
  ] });
});
test('AC-001-01 parcial: alcance explícito para todos los roles, incluso dueño', () => {
  for (const role of ['owner', 'manager', 'cashier'] as const) {
    assert.deepEqual(authorize({ ...request(), principal: principal(role), mode: 'online',
      branchId: 'test-milan' }), { allowed: false, reason: 'branch_denied' });
    assert.deepEqual(authorize({ ...request(), principal: principal(role), mode: 'online' }), { allowed: true });
  }
});
test('AC-001-03 parcial: altas, descuentos y cancelaciones sin aprobación online', () => {
  for (const role of ['owner', 'manager', 'cashier'] as const) {
    for (const action of ['product.create', 'recipe.create', 'customer.create',
      'sale.discount', 'sale.cancel', 'loyalty.enroll', 'loyalty.redeem'] as const) {
      assert.deepEqual(authorize({ ...request(action), principal: principal(role), mode: 'online' }), { allowed: true });
    }
  }
});
test('REQ-001-02: compras del encargado limitadas a su local; cajero sin acceso por defecto', () => {
  for (const action of ['purchase.read', 'purchase.write'] as const) {
    assert.equal(authorize({ ...request(action), principal: principal('manager'), mode: 'online' }).allowed, true);
    assert.equal(authorize({ ...request(action), principal: principal('manager'), branchId: 'test-milan', mode: 'online' }).allowed, false);
    assert.equal(authorize({ ...request(action), mode: 'online' }).allowed, false);
  }
});
test('REQ-001-02: costos y ajustes de puntos exclusivos del dueño incluso con concesión errónea', () => {
  for (const role of ['manager', 'cashier'] as const) {
    for (const action of ['cost.read', 'cost.write', 'loyalty.adjust'] as const) {
      const p = principal(role); p.actions.push(action);
      assert.equal(authorize({ ...request(action), principal: p, mode: 'online' }).allowed, false);
      assert.equal(authorize({ ...request(action), principal: principal('owner'), mode: 'online' }).allowed, true);
    }
  }
});
test('AC-001-02 parcial: proyección no filtra costos presentes ni campos futuros o anidados', () => {
  const stored = { id: 'test-product', name: 'Fixture', finalPrice: '1000',
    taxAssignment: { id: 'test-tax', label: 'Fixture', secretCost: '999' },
    unitCost: '999', margin: '1', purchase: { amount: '999' }, futureSecret: 'hidden' };
  assert.deepEqual(publicProduct(stored), { id: 'test-product', name: 'Fixture', finalPrice: '1000',
    taxAssignment: { id: 'test-tax', label: 'Fixture' } });
  assert.equal(publicProduct({ ...stored, taxAssignment: null }).taxAssignment, null);
  assert.equal(stored.unitCost, '999');
});
test('AC-007-03: matriz offline permite operación local y bloquea operaciones centrales', () => {
  const allowed = ['data.read', 'order.write', 'sale.discount', 'sale.cancel', 'sale.charge', 'sale.refund', 'shift.open', 'shift.close'];
  for (const action of defaultActions('owner')) {
    const r = request(action);
    r.verifiedGrant.actions = defaultActions('owner');
    assert.equal(authorize({ ...r, principal: principal('owner') }).allowed, allowed.includes(action), action);
  }
});
test('AC-007-06: cobra hasta el último ms, bloquea al límite exacto y después', () => {
  assert.equal(authorize({ ...request(), nowMs: start + WEEK_MS - 1 }).allowed, true);
  for (const delta of [WEEK_MS, WEEK_MS + 1, WEEK_MS * 2]) {
    for (const action of ['sale.charge', 'shift.open', 'sale.discount', 'sale.cancel'] as const) {
      assert.deepEqual(authorize({ ...request(action), nowMs: start + delta }), { allowed: false, reason: 'offline_expired' });
    }
    for (const action of ['data.read', 'order.write', 'shift.close'] as const) {
      assert.equal(authorize({ ...request(action), nowMs: start + delta }).allowed, true);
    }
  }
});
test('AC-007-03/06: reloj regresivo bloquea cobro, conserva recuperación autorizada', () => {
  assert.equal(authorize({ ...request(), nowMs: start - MAX_CLOCK_SKEW_MS }).allowed, true);
  assert.equal(isWithinGrantClock(start - MAX_CLOCK_SKEW_MS, start), true);
  assert.equal(isWithinGrantClock(start - MAX_CLOCK_SKEW_MS - 1, start), false);
  for (const r of [{ ...request(), nowMs: start - MAX_CLOCK_SKEW_MS - 1 }, { ...request(), lastObservedAtMs: start + MAX_CLOCK_SKEW_MS + 2 }]) {
    assert.deepEqual(authorize(r), { allowed: false, reason: 'clock_untrusted' });
    assert.equal(authorize({ ...r, action: 'data.read' }).allowed, true);
  }
});
test('AC-007-03: no reutilizar concesión ajena ni ampliar permisos', () => {
  for (const key of ['actorId', 'deviceId', 'branchId'] as const) {
    const g = grant(); g[key] = 'other';
    assert.equal(authorize({ ...request(), verifiedGrant: g }).allowed, false);
  }
  assert.equal(authorize({ ...request(), verifiedGrant: { ...grant(), actions: [] } }).allowed, false);
  assert.equal(authorize({ ...request(), principal: { ...principal(), actions: [] } }).allowed, false);
  assert.equal(authorize({ ...request(), verifiedGrant: undefined }).allowed, false);
});
test('REQ-001-02 y REQ-007-03: revocación conocida y agentes offline denegados', () => {
  for (const mode of ['online', 'offline'] as const) {
    assert.equal(authorize({ ...request(), mode, principal: { ...principal(), active: false } }).allowed, false);
  }
  assert.equal(authorize({ ...request(), principal: { ...principal(), kind: 'agent' } }).allowed, false);
  assert.equal(authorize({ ...request(), mode: 'online', principal: { ...principal(), kind: 'agent' } }).allowed, true);
});
test('REQ-001-02/REQ-007-03: contratos rechazan contexto malformado y permisos desconocidos', () => {
  assert.equal(isPrincipal({ ...principal(), secret: 'unexpected' }), false);
  assert.equal(isPrincipal({ ...principal(), role: 'admin' }), false);
  assert.equal(isPrincipal({ ...principal(), actions: ['all'] }), false);
  assert.equal(isPrincipal({ ...principal(), actions: ['data.read', 'data.read'] }), false);
  for (const nowMs of [NaN, Infinity, -1, 1.5]) {
    assert.equal(authorize({ ...request(), nowMs }).allowed, false);
  }
  assert.equal(authorize({ ...request(), action: 'all' }).allowed, false);
  assert.equal(authorize({ ...request(), branchId: '' }).allowed, false);
  assert.equal(authorize({ ...request(), principal: null }).allowed, false);
});
test('AC-007-03: duración inválida, versión y fechas fuera de contrato rechazadas', () => {
  for (const expiresAtMs of [start, start - 1, start + WEEK_MS + 1, Infinity]) {
    assert.equal(isGrant({ ...grant(), expiresAtMs }), false);
  }
  assert.equal(isGrant({ ...grant(), version: 2 }), false);
  assert.equal(isGrant({ ...grant(), validatedAtMs: 1.5 }), false);
  assert.equal(isGrant(grant()), true);
});


test('REQ-004-06/REQ-007-03: devolución exige permiso vigente y no es recuperación tras siete días',()=>{
  for(const role of ['owner','manager'] as const){const r={...request('sale.refund'),principal:principal(role),verifiedGrant:{...grant(),actions:defaultActions(role)}};assert.equal(authorize(r).allowed,true);assert.deepEqual(authorize({...r,nowMs:start+WEEK_MS}),{allowed:false,reason:'offline_expired'});assert.deepEqual(authorize({...r,lastObservedAtMs:start+MAX_CLOCK_SKEW_MS+2}),{allowed:false,reason:'clock_untrusted'});}
  assert.equal(authorize(request('sale.refund')).allowed,false);
});
