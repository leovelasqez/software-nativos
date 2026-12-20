import { useEffect, useRef } from 'react';
import { when } from './format.ts';
import { Dialog, Notice } from './components.tsx';
import { comandaTicket, type ComandaRecord } from '../src/comanda.ts';

/**
 * Comanda impresa (Leo, 20-12-2026): al enviar a preparación se abre la tirilla y se manda
 * a la impresora de la Caja (la misma de la precuenta y el comprobante). Solo lleva lo nuevo.
 * `autoPrint` abre el diálogo de impresión solo; desde "Comandas" se reimprime con el botón.
 */
export function ComandaDialog({ comanda, title, autoPrint, onClose }: { comanda: ComandaRecord; title?: string; autoPrint?: boolean; onClose: () => void }) {
  const ticket = comandaTicket(comanda, title);
  const printed = useRef(false);
  useEffect(() => {
    if (!autoPrint || printed.current || !ticket.lines.length) return;
    printed.current = true;
    // Espera a que el diálogo esté pintado para que la impresión tome la tirilla.
    const timer = setTimeout(() => window.print(), 150);
    return () => clearTimeout(timer);
  }, [autoPrint, ticket.lines.length]);
  return <Dialog className="receipt-dialog comanda-dialog" eyebrow="PREPARACIÓN" title="Comanda" onClose={onClose} focusSelector=".comanda-print">
    {!ticket.lines.length && <Notice>Esta comanda no tiene productos nuevos para preparar.</Notice>}
    {ticket.lines.length > 0 && <div className="pos-receipt thermal-receipt comanda">
      <h2>COMANDA</h2>
      <p className="comanda-title">{ticket.title}</p>
      <p className="comanda-head">{ticket.mode}{ticket.occurredAtMs ? <> · {when(ticket.occurredAtMs)}</> : null}{ticket.actorName ? <><br />Envió: {ticket.actorName}</> : null}</p>
      {ticket.lines.map((line, index) => <div className="comanda-line" key={index}>
        <p><strong>{line.quantity} × {line.name}</strong>
          {line.options.length > 0 && <><br /><span>{line.options.join(' · ')}</span></>}
          {line.notes && <><br /><em>Nota: {line.notes}</em></>}
        </p>
      </div>)}
      <p className="comanda-foot"><small>Comanda {comanda.id.slice(0, 8)}</small></p>
      <div className="receipt-actions"><button type="button" className="primary comanda-print" onClick={() => window.print()}>{autoPrint ? 'Imprimir de nuevo' : 'Imprimir comanda'}</button></div>
      <div className="receipt-screen-only"><Notice>La comanda ya quedó registrada. Si la impresora falló, pulsa imprimir de nuevo.</Notice></div>
    </div>}
  </Dialog>;
}
