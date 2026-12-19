export const reportNames = {
  sales: 'Ventas', products: 'Ventas por producto', sellers: 'Ventas por vendedor', cash: 'Caja', inventory: 'Inventario',
  purchases: 'Compras', expenses: 'Gastos de proveedor', waste: 'Desperdicio y consumo', loyalty: 'Fidelización',
} as const;
export type ReportKind = keyof typeof reportNames;

const labels: Record<string, string> = {
  sellerId: 'Vendedor', sellerName: 'Vendedor', sellerVersion: 'Versión de vendedor', sellerSnapshotId: 'Versión de equipo',
  commissionLines: 'Comisiones por producto', unitAmount: 'Comisión por unidad', ruleVersion: 'Versión de comisión',
  commissionAmount: 'Comisión total', commissionKnown: 'Comisión conocida', commissionPending: 'Líneas pendientes',
  commissionStatus: 'Estado de comisión', saleCount: 'Ventas', refundCount: 'Devoluciones',
  id: 'Identificador', kind: 'Tipo', branchId: 'Sucursal', occurredAt: 'Fecha', occurredAtMs: 'Fecha', receiptNumber: 'Comprobante',
  name: 'Nombre', reference: 'Referencia', presentation: 'Presentación', customer: 'Cliente', customerId: 'Cliente',
  document: 'Documento', phone: 'Celular', products: 'Productos', discounts: 'Descuentos', discount: 'Descuento',
  redemption: 'Canje de puntos', redeemedAmount: 'Valor canjeado', tips: 'Propinas', tip: 'Propina', shipping: 'Domicilio',
  refunds: 'Devoluciones', cash: 'Efectivo', digital: 'Pagos digitales', total: 'Total', subtotal: 'Subtotal',
  rounding: 'Redondeo', gross: 'Importe bruto', amount: 'Importe', paidAmount: 'Pagado', pendingAmount: 'Por pagar', received: 'Recibido',
  category: 'Categoría', units: 'Unidades netas', soldUnits: 'Unidades vendidas', refundedUnits: 'Unidades devueltas',
  lastSoldAt: 'Última venta', status: 'Estado',
  applied: 'Aplicado', cashApplied: 'Efectivo aplicado', cashDelta: 'Movimiento de efectivo', change: 'Cambio',
  tipPaid: 'Propina pagada', shippingPaid: 'Domicilio pagado', warehouse: 'Bodega', warehouseId: 'Bodega',
  item: 'Artículo', itemId: 'Artículo', quantity: 'Cantidad', minimum: 'Mínimo', supplier: 'Proveedor', supplierId: 'Proveedor',
  purchasedOn: 'Fecha de compra', paymentMethod: 'Medio de pago', method: 'Medio', openingCash: 'Base de apertura',
  expected: 'Esperado', counted: 'Contado', difference: 'Diferencia', openedAt: 'Apertura', closedAt: 'Cierre',
  actorName: 'Responsable', reason: 'Motivo', class: 'Clase', lines: 'Productos', payments: 'Pagos', payment: 'Pago',
  consumption: 'Consumo de inventario', loyalty: 'Puntos', earned: 'Ganados', redeemed: 'Canjeados',
  earnedReversed: 'Puntos revertidos', redeemedRestored: 'Puntos restituidos', saleId: 'Venta relacionada',
  orderId: 'Pedido', shiftId: 'Turno', deviceId: 'Caja', productId: 'Producto', lineId: 'Línea', notes: 'Notas',
  recoverable: 'Reingresa al inventario', actorId: 'ID del responsable', snapshotId: 'Versión del catálogo',
  unit: 'Unidad', customerName: 'Cliente', invoiceNumber: 'Factura', paymentStatus: 'Estado de pago', lineCount: 'Artículos', detail: 'Detalle', entries: 'Detalle', delta: 'Puntos', uncollected: 'Puntos no cobrados',
  reviewRequired: 'Requiere revisión', warnings: 'Alertas', pointBalance: 'Saldo de puntos', balanceAfter: 'Saldo posterior',
};

export function reportLabel(key: string): string {
  return Object.hasOwn(labels, key) ? labels[key]! : key.replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' ');
}
