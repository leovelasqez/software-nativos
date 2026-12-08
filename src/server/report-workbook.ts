import { reportLabel, reportNames } from '../report-labels.ts';
import type { ReportKind } from '../report-labels.ts';
import { xlsx } from './xlsx.ts';

export type ReportContext = {
  kind: ReportKind;
  branchIds: string[];
  from: string | null;
  to: string | null;
  timeZone: 'America/Bogota';
  filters: Record<'productId' | 'customerId' | 'supplierId' | 'paymentMethod' | 'sellerId', string | null>;
  lastSynchronizedAt: Record<string, string | null>;
};

const workbookLabels: Record<string, string> = {
  sellerId: 'ID del vendedor', customerId: 'ID del cliente', supplierId: 'ID del proveedor', productId: 'ID del producto',
  warehouseId: 'ID de la bodega', itemId: 'ID del artículo', occurredAtMs: 'Fecha (milisegundos)',
  lines: 'Detalle de productos', saleCount: 'Número de ventas', refundCount: 'Número de devoluciones',
};
const columnLabel = (key: string) => Object.hasOwn(workbookLabels, key) ? workbookLabels[key]! : reportLabel(key);
// null is an empty cell (e.g. an item without a minimum), not the text "null".
const cell = (value: unknown) => value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : value;

export function reportWorkbook(context: ReportContext, branches: Map<string, string>,
  items: Record<string, unknown>[], totals: Record<string, string>) {
  const branchCaption = (id: string) => branches.get(id) ?? id;
  const columns = [...new Set(items.flatMap(item => Object.keys(item)))];
  return xlsx([
    { name: 'Contexto', rows: [
      ['Campo', 'Valor'],
      ['Informe', reportNames[context.kind]],
      ['Sucursales', context.branchIds.map(branchCaption).join(', ')],
      ['Identificadores de sucursal', context.branchIds.join(', ')],
      ['Desde', context.from ?? 'Sin límite'],
      ['Hasta', context.to ?? 'Sin límite'],
      ['Zona horaria del informe', context.timeZone],
      ['Moneda', 'COP'],
      ['Cobertura', 'Operaciones sincronizadas'],
      ...Object.entries(context.filters).filter(([, value]) => value !== null)
        .map(([key, value]) => [`Filtro: ${columnLabel(key)}`, value]),
      ...context.branchIds.map(id => [`Última sincronización (UTC) · ${branchCaption(id)}`, context.lastSynchronizedAt[id] ?? 'Sin confirmar']),
    ] },
    { name: 'Datos', rows: [columns.map(columnLabel), ...items.map(item => columns.map(column => cell(item[column])))] },
    { name: 'Totales', rows: [['Concepto', 'Importe'], ...Object.entries(totals).map(([key, value]) => [reportLabel(key), value])] },
  ]);
}
