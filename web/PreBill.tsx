import { useState } from 'react';
import { money, when } from './format.ts';
import { normalizeCop } from './pos-ui.ts';
import { Dialog, Logo, Notice } from './components.tsx';
import { preBill, SUGGESTED_TIP } from '../src/pre-bill.ts';
import type { Adjustment, OrderV2 } from '../src/orders-domain.ts';
import type { Snapshot } from '../src/pos-domain.ts';

/**
 * Precuenta (Leo, 20-12-2026): tirilla para llevar a la mesa antes de cobrar.
 * Solo se imprime: no registra ventas, dinero ni inventario y funciona sin conexión.
 * La propina sugerida empieza en 10 % y el cajero la puede cambiar o quitar antes de imprimir.
 */
export function PreBillDialog({ order, snapshots, title, branchName, sellers, sellerId: initialSellerId, onSellerChange, customerName, tip: initialTip, onTipChange, onClose }: {
  order: OrderV2; snapshots: Snapshot[]; title: string; branchName: string; customerName: string;
  /** Vendedores activos de la sucursal: "Atendió" muestra el vendedor (Leo, 20-12), que luego se propone en el cobro. */
  sellers: { id: string; name: string }[]; sellerId: string; onSellerChange: (id: string) => void;
  tip?: Adjustment; onTipChange: (tip: Adjustment) => void; onClose: () => void;
}) {
  const [sellerId, setSellerIdState] = useState(initialSellerId);
  const seller = sellers.find(item => item.id === sellerId);
  const [tip, setTipState] = useState<Adjustment>(initialTip ?? SUGGESTED_TIP);
  type Mode = 'suggested' | 'percent' | 'amount' | 'none';
  const [mode, setMode] = useState<Mode>(() => tip.value === '0' ? 'none' : tip.kind === 'amount' ? 'amount' : tip.value === SUGGESTED_TIP.value ? 'suggested' : 'percent');
  const [printedAtMs] = useState(() => Date.now());
  const setTip = (next: Adjustment) => { setTipState(next); onTipChange(next); };
  const choose = (next: Mode) => {
    setMode(next);
    if (next === 'suggested') setTip(SUGGESTED_TIP);
    else if (next === 'none') setTip({ kind: 'amount', value: '0' });
    else setTip({ kind: next, value: mode === next ? tip.value : '' });
  };
  const applied: Adjustment = tip.kind === 'amount' ? { ...tip, value: normalizeCop(tip.value) || '0' } : { ...tip, value: tip.value.trim() || '0' };
  let bill: ReturnType<typeof preBill> | null = null; let error = '';
  try { bill = preBill(order, snapshots, applied); } catch (e) { error = (e as Error).message; }
  const tipLabel = tip.kind === 'percent' ? `Propina sugerida (${applied.value} %)` : 'Propina sugerida';
  return <Dialog className="receipt-dialog pre-bill-dialog" eyebrow="CAJA NATIVOS" title="Precuenta" onClose={onClose} focusSelector={sellerId ? '.pre-bill-print' : '[aria-label="Vendedor que atendió"]'}>
    <div className="pre-bill-tip receipt-screen-only">
      {sellers.length > 0 && <label>Atendió (vendedor)<select aria-label="Vendedor que atendió" value={sellerId} onChange={e => { setSellerIdState(e.target.value); onSellerChange(e.target.value); }}>
        <option value="">Selecciona un vendedor</option>{sellers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>}
      <div className="pre-bill-tip-options" role="group" aria-label="Propina de la precuenta">
        {([['suggested', 'Sugerida 10 %'], ['percent', 'Otro %'], ['amount', 'Valor'], ['none', 'Sin propina']] as const).map(([id, label]) =>
          <button type="button" key={id} aria-pressed={mode === id} onClick={() => choose(id)}>{label}</button>)}
      </div>
      {(mode === 'percent' || mode === 'amount') && <label>{mode === 'percent' ? 'Porcentaje de propina' : 'Propina (COP)'}
        <input autoFocus value={tip.value} inputMode="decimal" placeholder={mode === 'percent' ? 'Ej. 8' : 'Ej. 5.000'}
          onChange={e => setTip({ ...tip, value: e.target.value })}
          onBlur={() => { if (mode === 'amount' && tip.value.trim()) setTip({ ...tip, value: normalizeCop(tip.value) }); }} />
      </label>}
      <small>La propina que elijas aquí aparece al cobrar este pedido. Se puede cambiar también en el cobro.</small>
    </div>
    {error && <Notice error>{error}</Notice>}
    {bill && <div className="pos-receipt thermal-receipt pre-bill">
      <Logo />
      <h2>PRECUENTA</h2>
      <p className="pre-bill-head">{branchName} · {title}<br />{when(printedAtMs)}{seller ? ` · Atendió: ${seller.name}` : ''}<br />Cliente: {customerName}</p>
      {bill.lines.map((line, index) => <div className="receipt-line" key={index}>
        <p><strong>{line.quantity} × {line.name}</strong>
          {line.options.length > 0 && <><br /><small>{line.options.join(' · ')}</small></>}
          {Number(line.discount) > 0 && <><br /><small>Descuento: {money(line.discount)}</small></>}
        </p>
        <span>{money(line.amount)}</span>
      </div>)}
      <dl className="pre-bill-totals">
        {(Number(bill.shipping) > 0 || Number(bill.discount) > 0) && <div><dt>Productos</dt><dd>{money(bill.products)}</dd></div>}
        {Number(bill.discount) > 0 && <div className="pre-bill-note"><dt>Incluye descuentos por</dt><dd>{money(bill.discount)}</dd></div>}
        {Number(bill.shipping) > 0 && <div><dt>Domicilio</dt><dd>{money(bill.shipping)}</dd></div>}
        <div className="pre-bill-total"><dt>Total a pagar</dt><dd>{money(bill.total)}</dd></div>
      </dl>
      {bill.hasTip && <dl className="pre-bill-totals pre-bill-tip-totals">
        <div><dt>{tipLabel}</dt><dd>{money(bill.tip)}</dd></div>
        <div className="pre-bill-total"><dt>Total con propina</dt><dd>{money(bill.totalWithTip)}</dd></div>
      </dl>}
      {bill.hasTip && <p className="pre-bill-box">La propina es voluntaria. Puede aceptarla, cambiar su valor o no darla. Infórmelo a quien le atiende antes de pagar.</p>}
      <p className="pre-bill-box pre-bill-legal"><strong>Este documento no es una factura ni un comprobante de pago.</strong><br />El cobro se registra al cerrar la cuenta.</p>
      <div className="receipt-actions"><button type="button" className="primary pre-bill-print" onClick={() => window.print()}>Imprimir precuenta</button></div>
      <div className="receipt-screen-only"><Notice>Imprimir la precuenta no cobra ni cierra el pedido. Puedes seguir agregando productos y volver a imprimirla.</Notice></div>
    </div>}
  </Dialog>;
}
