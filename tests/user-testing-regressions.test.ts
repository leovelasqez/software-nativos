// Errores encontrados al usar el sistema como cajero (9-12-2026, prueba manual en producción).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { normalizeCop, addProductLine, matchesSearch } from '../web/pos-ui.ts';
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
