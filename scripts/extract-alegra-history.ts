// Extrae de la API de Alegra (solo lectura) todas las facturas de venta entre dos fechas y
// las guarda normalizadas para el Historial de Alegra de Nativos.
//
//   node scripts/extract-alegra-history.ts --from 2024-09-01 --to 2026-12-08 --out .local/alegra
//
// Autenticación: si existe ALEGRA_AUTHORIZATION ("Basic <base64 correo:token>") se envía;
// si no, se asume que el proxy de red la inyecta para api.alegra.com. En ese caso hay que correr
// con NODE_USE_ENV_PROXY=1: sin esa variable, fetch de Node ignora HTTPS_PROXY, la petición no
// pasa por el proxy y Alegra responde 401.
// Salida: invoices.ndjson (una factura por línea) y manifest.json (conteos y totales por mes,
// SHA-256, corte). La extracción por mes verifica que se obtuvo el total que declara Alegra.
import { createHash } from 'node:crypto';
import { mkdir, writeFile, appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { normalizeAlegraInvoice } from '../src/alegra-history.ts';
import type { HistoryInvoice } from '../src/alegra-history.ts';

const { values } = parseArgs({ options: {
  from: { type: 'string' }, to: { type: 'string' }, out: { type: 'string', default: '.local/alegra-history' },
  'payments-detail': { type: 'boolean', default: false },
} });
const from = values.from, to = values.to;
if (!from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new Error('Usa --from AAAA-MM-DD --to AAAA-MM-DD');
const base = 'https://api.alegra.com/api/v1';
const headers: Record<string, string> = { accept: 'application/json' };
if (process.env.ALEGRA_AUTHORIZATION) headers.authorization = process.env.ALEGRA_AUTHORIZATION;
else if ((process.env.HTTPS_PROXY || process.env.https_proxy) && process.env.NODE_USE_ENV_PROXY !== '1') {
  throw new Error('Sin ALEGRA_AUTHORIZATION la autenticación la pone el proxy: corre con NODE_USE_ENV_PROXY=1');
}

async function get(path: string): Promise<unknown> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(base + path, { headers });
    if (response.ok) return response.json();
    if ((response.status === 429 || response.status >= 500) && attempt < 8) {
      await new Promise(resolve => setTimeout(resolve, Math.min(60_000, 1000 * 2 ** attempt)));
      continue;
    }
    throw new Error(`Alegra respondió ${response.status} en ${path.split('?')[0]}: ${(await response.text()).slice(0, 300)}`);
  }
}
function months(start: string, end: string) {
  const result: { from: string; to: string; month: string }[] = [];
  let cursor = new Date(start.slice(0, 7) + '-01T00:00:00Z');
  while (cursor.toISOString().slice(0, 10) <= end) {
    const next = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1));
    const last = new Date(next.getTime() - 86_400_000).toISOString().slice(0, 10);
    const first = cursor.toISOString().slice(0, 10);
    result.push({ month: first.slice(0, 7), from: first < start ? start : first, to: last > end ? end : last });
    cursor = next;
  }
  return result;
}
const cents = (value: string) => { const [i, f = ''] = value.replace('-', '').split('.'); const v = BigInt(i!) * 1_000_000n + BigInt((f + '000000').slice(0, 6)); return value.startsWith('-') ? -v : v; };
const text = (value: bigint) => { const sign = value < 0n ? '-' : ''; const a = value < 0n ? -value : value; const f = (a % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, ''); return sign + (a / 1_000_000n).toString() + (f ? '.' + f : ''); };

await mkdir(values.out!, { recursive: true });
const file = join(values.out!, 'invoices.ndjson');
await writeFile(file, '');
const controls: Record<string, { declared: number; extracted: number; voided: number; total: string; discount: string }> = {};
const seen = new Set<string>();
for (const period of months(from, to)) {
  let start = 0; let declared = -1; const batch: HistoryInvoice[] = [];
  do {
    const query = new URLSearchParams({ start: String(start), limit: '30', metadata: 'true', order_field: 'id', order_direction: 'ASC',
      date_afterOrNow: period.from, date_beforeOrNow: period.to });
    const page = await get(`/invoices?${query}`) as { metadata?: { total?: number }; data?: unknown[] };
    declared = page.metadata?.total ?? declared;
    const data = page.data ?? [];
    for (const raw of data) {
      let source = raw as Record<string, unknown>;
      if (values['payments-detail'] && Number(source.totalPaid ?? 0) !== 0 && !Array.isArray(source.payments))
        source = await get(`/invoices/${encodeURIComponent(String(source.id))}`) as Record<string, unknown>;
      const invoice = normalizeAlegraInvoice(source);
      if (seen.has(invoice.sourceId)) continue; // la paginación de Alegra puede repetir el límite de página
      seen.add(invoice.sourceId); batch.push(invoice);
    }
    start += 30;
    if (!data.length) break;
  } while (start < declared);
  if (declared >= 10_000) throw new Error(`El mes ${period.month} supera el máximo que Alegra cuenta; divide el período.`);
  if (batch.length !== declared) throw new Error(`Mes ${period.month}: Alegra declara ${declared} facturas y se obtuvieron ${batch.length}.`);
  let total = 0n, discount = 0n;
  for (const invoice of batch) if (invoice.status !== 'void') { total += cents(invoice.total); discount += cents(invoice.discount); }
  controls[period.month] = { declared, extracted: batch.length, voided: batch.filter(i => i.status === 'void').length, total: text(total), discount: text(discount) };
  if (batch.length) await appendFile(file, batch.map(invoice => JSON.stringify(invoice)).join('\n') + '\n');
  process.stdout.write(`${period.month}: ${batch.length} facturas, total ${text(total)}\n`);
}
const body = await readFile(file);
const manifest = { source: 'alegra-api-v1', company: '1409782', timezone: 'America/Bogota', from, to, cutoff: to,
  extractedAt: new Date().toISOString(), invoices: seen.size, sha256: createHash('sha256').update(body).digest('hex'), bytes: body.length, months: controls };
await writeFile(join(values.out!, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
process.stdout.write(`Listo: ${seen.size} facturas en ${file}\n`);
