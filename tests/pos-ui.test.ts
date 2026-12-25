import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchesSearch, exactPayment, paymentPreview, cashSuggestions, sortProducts } from '../web/pos-ui.ts';
import { goalText, niceTicks, percent } from '../web/format.ts';
import fc from 'fast-check';
import { propertyOptions } from './property-options.ts';

test('AC-016-02: búsqueda por palabras, tildes y espacios', () => {
  assert.ok(matchesSearch('Café frío REF-20', '  CAFE   frio '));
  assert.ok(matchesSearch('Café frío REF-20', 'ref-20 cafe'));
  assert.equal(matchesSearch('Café frío REF-20', 'caliente'), false);
});
test('AC-016-05: importe recibido se deriva exactamente, cambio sólo válido en efectivo', () => {
  assert.deepEqual(paymentPreview('100.3', [{method:'cash',received:'50.1'},{method:'nequi',received:'50.2'}]), {received:'100.3',missing:'0',change:'0',error:''});
  assert.equal(paymentPreview('100', [{method:'cash',received:'100'},{method:'nequi',received:'50'}]).change, '50');
  const digital = paymentPreview('100', [{method:'cash',received:'10'},{method:'nequi',received:'101'}]);
  assert.equal(digital.change, null);
  assert.ok(digital.error);
  assert.equal(paymentPreview('100', [{method:'cash',received:'70'}]).missing,'30');
  assert.equal(paymentPreview('100', [{method:'cash',received:''}]).received,null);
  assert.ok(paymentPreview('100', [{method:'cash',received:'50'},{method:'cash',received:'50'}]).error);
});
test('AC-016-05: importe exacto conserva los otros pagos y resta con precisión', () => {
  const payments = [{method:'cash' as const,received:'0'},{method:'nequi' as const,received:'50.2'}];
  assert.deepEqual(exactPayment('100.3',payments,0),[{method:'cash',received:'50.1'},payments[1]]);
  assert.equal(payments[0]!.received,'0');
  assert.throws(()=>exactPayment('40',payments,0),/superan/);
});

test('cashSuggestions: valores redondos, crecientes y siempre mayores que el total', () => {
  assert.deepEqual(cashSuggestions('17000'), ['20000', '50000', '100000']);
  assert.deepEqual(cashSuggestions('5200'), ['10000', '20000', '50000']);
  assert.deepEqual(cashSuggestions('20000'), ['50000', '100000']);
  assert.deepEqual(cashSuggestions('300000'), []);
  fc.assert(fc.property(fc.integer({ min: 1, max: 5_000_000 }), total => {
    const list = cashSuggestions(String(total));
    assert.ok(list.length <= 3);
    for (let i = 0; i < list.length; i++) {
      assert.ok(Number(list[i]) > total);
      assert.equal(Number(list[i]) % 5000, 0);
      if (i) assert.ok(Number(list[i]) > Number(list[i - 1]));
    }
  }), propertyOptions());
});
test('Caja: el catálogo se ordena por categoría y nombre, con los tamaños en orden numérico', () => {
  const product = (category: string, name: string, presentation: string) => ({ category, name, presentation });
  const products = [product('Café', 'Capuchino', 'Taza'), product('Bowls', 'Emberá', '16 onzas'), product('Bowls', 'Emberá', '9 onzas'), product('Bowls', 'Árbol', '12 onzas'), product('', 'Suelto', 'Unidad')];
  assert.deepEqual(sortProducts(products).map(p => `${p.name} ${p.presentation}`), ['Árbol 12 onzas', 'Emberá 9 onzas', 'Emberá 16 onzas', 'Capuchino Taza', 'Suelto Unidad']);
  assert.equal(products[0]!.name, 'Capuchino', 'no cambia la lista original');
});
test('Porcentajes y metas en formato colombiano', () => {
  assert.equal(percent(8.25), '8,3 %'); assert.equal(percent(-17909), '-17.909,0 %');
  assert.equal(goalText({ comparison: 'lt', target: 35 }), 'Meta: menor a 35 %'); assert.equal(goalText({ comparison: 'gt', target: 12.5 }), 'Meta: mayor a 12,5 %');
});
test('Resumen (propiedad): el eje usa marcas redondas, parejas y contiene todas las ventas', () => {
  assert.deepEqual(niceTicks(0, 355800), [0, 100000, 200000, 300000, 400000]);
  fc.assert(fc.property(fc.integer({ min: -5_000_000, max: 0 }), fc.integer({ min: 1, max: 50_000_000 }), (low, high) => {
    const marks = niceTicks(low, high); const step = marks[1]! - marks[0]!;
    assert.ok(marks[0]! <= low && marks.at(-1)! >= high && marks.length <= 6);
    assert.ok(marks.includes(0) && marks.every((mark, i) => !i || Math.abs(mark - marks[i - 1]! - step) < 1e-6));
  }), propertyOptions(200));
});
