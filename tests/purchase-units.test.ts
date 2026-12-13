import test from 'node:test';
import assert from 'node:assert/strict';
import { PACKAGE_UNIT, purchaseConversion, purchasePreview, purchaseUnits } from '../src/purchase-units.ts';
import { toBase } from '../src/catalog.ts';

const line = (quantity: string, unit: string, unitPrice: string, packageContent = '') => ({ quantity, unit, unitPrice, packageContent });

test('Compras: se registran en kg, litros o paquetes y entran en la unidad base', () => {
  assert.deepEqual(purchaseUnits('g').map(u => u.value), ['g', 'kg', PACKAGE_UNIT]);
  assert.deepEqual(purchaseUnits('ml').map(u => u.value), ['ml', 'l', PACKAGE_UNIT]);
  assert.deepEqual(purchaseUnits('unit').map(u => u.value), ['unit', PACKAGE_UNIT]);
  // 2 kg a $8.000/kg = 2000 g a $8/g, igual que la conversión manual de antes.
  assert.deepEqual(purchasePreview(line('2', 'kg', '8000'), 'g'), { baseQuantity: '2000', lineTotal: '16000', basePrice: 8 });
  assert.deepEqual(purchasePreview(line('1.5', 'l', '4000'), 'ml'), { baseQuantity: '1500', lineTotal: '6000', basePrice: 4 });
  assert.deepEqual(purchasePreview(line('3', PACKAGE_UNIT, '12000', '24'), 'unit'), { baseQuantity: '72', lineTotal: '36000', basePrice: 500 });
  assert.equal(purchasePreview(line('3', PACKAGE_UNIT, '12000'), 'unit'), null);
  assert.equal(purchasePreview(line('', 'kg', '1'), 'g'), null);
  assert.equal(purchasePreview(line('2', 'kg', ''), 'g'), null);
});

test('Compras: la conversión enviada es la que el servidor acepta', () => {
  assert.equal(purchaseConversion('kg', 'g', ''), null);
  const conversion = purchaseConversion(PACKAGE_UNIT, 'g', '500');
  assert.deepEqual(conversion, { factor: '500', source: 'Paquete de 500 g' });
  for (const [unit, base, content] of [['kg', 'g', ''], ['l', 'ml', ''], ['g', 'g', ''], [PACKAGE_UNIT, 'ml', '250']] as const)
    assert.doesNotThrow(() => toBase('2', unit, base, purchaseConversion(unit, base, content)));
});
