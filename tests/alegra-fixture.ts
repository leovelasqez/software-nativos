// Forma real (sintética) de una factura POS devuelta por la API de Alegra.
export function alegraInvoice(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id: String(id), date: '2026-12-08', datetime: '2026-12-08 20:41:21', status: 'closed',
    client: { id: '2', name: 'Consumidor final', identification: '222222222222' },
    numberTemplate: { id: '1', prefix: null, number: String(id - 21), fullNumber: String(id - 21) },
    subtotal: 17000, discount: 0, tax: 0, total: 17000, totalPaid: 17000, balance: 0,
    seller: { id: '16', name: 'GABY' }, paymentMethod: 'CASH', paymentForm: 'CASH', originApp: 'POS',
    items: [{ id: '379', name: 'copo semillas chía', price: 17000, discount: 0, quantity: 1, tax: [], total: 17000 }],
    payments: [{ id: '49567', date: '2026-12-08', amount: 17000, paymentMethod: 'cash', status: 'open' }],
    warehouse: { id: '1', name: 'Principal' }, station: { name: 'MILAN', id: '256934' },
    ...overrides,
  };
}
