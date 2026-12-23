import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import type { FastifyInstance } from 'fastify';

const brotli = promisify(brotliCompress), gzipAsync = promisify(gzip);
/** Por debajo de esto la respuesta cabe en un paquete: comprimir solo gastaría procesador. */
const MIN_BYTES = 1_400;

export function acceptedEncoding(header: string | undefined): 'br' | 'gzip' | null {
  const accepted = new Set((header ?? '').toLowerCase().split(',').flatMap(entry => {
    const [name, ...parameters] = entry.split(';').map(part => part.trim());
    return parameters.some(parameter => /^q=0(\.0*)?$/.test(parameter)) ? [] : [name];
  }));
  return accepted.has('br') ? 'br' : accepted.has('gzip') ? 'gzip' : null;
}

/** Comprime las respuestas JSON y de texto. Los archivos de la interfaz ya vienen comprimidos desde el build. */
export function registerCompression(app: FastifyInstance) {
  app.addHook('onSend', async (request, reply, payload) => {
    if (typeof payload !== 'string' || reply.statusCode === 204 || reply.statusCode === 304 || reply.hasHeader('content-encoding')
      || !/^(application\/json|text\/)/.test(String(reply.getHeader('content-type') ?? ''))) return payload;
    reply.header('Vary', 'Accept-Encoding');
    const encoding = acceptedEncoding(request.headers['accept-encoding']);
    if (!encoding || Buffer.byteLength(payload) < MIN_BYTES) return payload;
    const body = encoding === 'br'
      ? await brotli(payload, { params: { [constants.BROTLI_PARAM_QUALITY]: 4, [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT } })
      : await gzipAsync(payload);
    reply.header('Content-Encoding', encoding).removeHeader('content-length');
    return body;
  });
}
