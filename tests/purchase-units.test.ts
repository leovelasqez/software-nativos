import test from 'node:test';
import assert from 'node:assert/strict';
import { PACKAGE_UNIT, purchaseConversion, purchasePreview, purchaseUnits, quantityHasText } from '../src/purchase-units.ts';
import { toBase } from '../src/catalog.ts';

const line = (quantity: string, unit: string, lineTotal: string, packageContent = '') => ({ quantity, unit, lineTotal, packageContent });

test('Compras: se registran en kg, litros o paquetes y entran en la unidad base', () => {
  assert.deepEqual(purchaseUnits('g').map(u => u.value), ['g', 'lb', 'kg', PACKAGE_UNIT]);
  assert.deepEqual(purchaseUnits('ml').map(u => u.value), ['ml', 'l', PACKAGE_UNIT]);
  assert.deepEqual(purchaseUnits('unit').map(u => u.value), ['unit', PACKAGE_UNIT]);
  // Se escribe el valor total pagado: 2 kg por $16.000 = 2000 g a $8/g.
  assert.deepEqual(purchasePreview(line('2', 'kg', '16000'), 'g'), { baseQuantity: '2000', unitPrice: '8000', basePrice: 8 });
  assert.deepEqual(purchasePreview(line('1.5', 'l', '6000'), 'ml'), { baseQuantity: '1500', unitPrice: '4000', basePrice: 4 });
  assert.deepEqual(purchasePreview(line('3', PACKAGE_UNIT, '36000', '24'), 'unit'), { baseQuantity: '72', unitPrice: '12000', basePrice: 500 });
  // Caso del video (15-12-2026): 7 libras de banano por $14.000 son 3500 g a $4/g, no $14.000 por gramo.
  assert.deepEqual(purchasePreview(line('7', 'lb', '14000'), 'g'), { baseQuantity: '3500', unitPrice: '2000', basePrice: 4 });
  // 900 ml de leche por $19.200: el precio por ml no es exacto y se redondea a 6 decimales.
  assert.equal(purchasePreview(line('900', 'ml', '19200'), 'ml')?.unitPrice, '21.333333');
  assert.equal(purchasePreview(line('3', PACKAGE_UNIT, '12000'), 'unit'), null);
  assert.equal(purchasePreview(line('', 'kg', '1'), 'g'), null);
  assert.equal(purchasePreview(line('2', 'kg', ''), 'g'), null);
  assert.equal(purchasePreview(line('900 ML', 'ml', '19200'), 'ml'), null);
});

test('Compras: una cantidad escrita con letras se avisa en el momento', () => {
  for (const typed of ['900 ML', '7 LIBRAS', '2kg', 'x']) assert.equal(quantityHasText(typed), true, typed);
  for (const typed of ['900', '2.5', '2,5', '']) assert.equal(quantityHasText(typed), false, typed);
});

test('Compras: la conversión enviada es la que el servidor acepta', () => {
  assert.equal(purchaseConversion('kg', 'g', ''), null);
  const conversion = purchaseConversion(PACKAGE_UNIT, 'g', '500');
  assert.deepEqual(conversion, { factor: '500', source: 'Paquete de 500 g' });
  for (const [unit, base, content] of [['kg', 'g', ''], ['lb', 'g', ''], ['l', 'ml', ''], ['g', 'g', ''], [PACKAGE_UNIT, 'ml', '250']] as const)
    assert.doesNotThrow(() => toBase('2', unit, base, purchaseConversion(unit, base, content)));
});
