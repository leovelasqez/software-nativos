import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import fc from 'fast-check';
import { xlsx } from '../src/server/xlsx.ts';
import { propertyOptions } from './property-options.ts';

test('AC-019-05 (propiedad): exportar textos Unicode produce un Excel legible con los caracteres válidos', async () => {
  const part = fc.tuple(fc.constantFrom('café', 'Ñ', '🥭', 'M&A', '<valor>', '"', '\t', '\n'),
    fc.constantFrom('', '\u0001', '\u000b', '\u001f', '\ud800', '\ufffe'));
  await fc.assert(fc.asyncProperty(fc.array(part, { minLength: 1, maxLength: 30 }), async parts => {
    const userText = 'Inicio ' + parts.map(([text, control]) => text + control).join('') + ' final';
    const clean = 'Inicio ' + parts.map(([text]) => text).join('') + ' final';
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Uint8Array.from(xlsx([{ name: 'Datos & café', rows: [[userText]] }])).buffer);
    const cell = workbook.getWorksheet('Datos & café')!.getCell('A1');
    assert.equal(cell.value, clean);
    assert.equal(cell.type, ExcelJS.ValueType.String);
  }), propertyOptions(40));
});

test('AC-019-05: Excel abre con caracteres de usuario, Unicode y controles no válidos en XML', async () => {
  const text = 'Nombre\u0001\u000b\ufffe\ud800 & < > " café 🥭\tfinal\nsegunda línea';
  const formula = '=HYPERLINK("https://example.invalid", "texto")';
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Uint8Array.from(xlsx([{ name: 'Datos', rows: [[text, formula]] }])).buffer);
  assert.equal(workbook.getWorksheet('Datos')!.getCell('A1').value, 'Nombre & < > " café 🥭\tfinal\nsegunda línea');
  assert.equal(workbook.getWorksheet('Datos')!.getCell('B1').value, formula);
  assert.equal(workbook.getWorksheet('Datos')!.getCell('B1').type, ExcelJS.ValueType.String);
});
