/**
 * Comanda impresa (Leo, 20-12-2026): al pulsar "Enviar a preparación" se registra la comanda
 * y se imprime en la impresora de la Caja. La tirilla lleva solo lo NUEVO de ese envío:
 * lo que ya se había enviado antes no se repite para que cocina no lo prepare dos veces.
 */
export interface ComandaRecord {
  id: string; orderId?: string; label: string; mode?: 'counter' | 'table' | 'delivery'; actorName?: string; occurredAtMs?: number;
  lines: { name: string; quantity: string; newlySent: string; options: string[]; notes: string }[];
}
export interface ComandaTicket { title: string; mode: string; actorName: string; occurredAtMs: number | null; lines: { quantity: string; name: string; options: string[]; notes: string }[]; }

const MODES = { counter: 'Mostrador', table: 'Mesa', delivery: 'Domicilio' } as const;
const positive = (n: string) => /^\d+(\.\d+)?$/.test(n.trim()) && Number(n) > 0;

/** Unidades que todavía no se han enviado a preparación en un pedido. */
export function unsentUnits(lines: { quantity: string; sentQuantity: string }[]): number {
  return lines.reduce((n, l) => n + Math.max(0, Number(l.quantity) - Number(l.sentQuantity)), 0);
}

export function comandaTicket(comanda: ComandaRecord, title?: string): ComandaTicket {
  const mode = MODES[comanda.mode ?? 'counter'];
  const label = comanda.label.trim();
  return {
    title: title?.trim() || (label ? (comanda.mode === 'table' ? `Mesa ${label}` : label) : mode),
    mode, actorName: comanda.actorName ?? '', occurredAtMs: comanda.occurredAtMs ?? null,
    lines: comanda.lines.filter(l => positive(l.newlySent)).map(l => ({
      quantity: l.newlySent, name: l.name, options: l.options.filter(o => o.trim()), notes: (l.notes ?? '').trim(),
    })),
  };
}
