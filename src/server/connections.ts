import type { Socket } from 'node:net';
import type { FastifyInstance } from 'fastify';

/**
 * Hace que `app.close()` termine en cuanto acaban las solicitudes en curso. Sin esto espera a dos tipos de conexión:
 * - Las que Chrome y Edge abren por adelantado sin enviar nada: Node no las cuenta como inactivas y no hay límite de espera.
 * - La de una solicitud que estaba en curso al empezar el cierre: queda abierta 72 s para reutilizarla.
 */
export function registerPromptClose(app: FastifyInstance) {
  const unused = new Set<Socket>(); let closing = false;
  app.server.on('connection', socket => {
    if (closing) { socket.destroy(); return; }
    unused.add(socket); socket.once('close', () => unused.delete(socket));
  });
  app.server.on('request', request => unused.delete(request.socket));
  app.addHook('onSend', async (_request, reply) => { if (closing) reply.header('Connection', 'close'); });
  app.addHook('preClose', async () => { closing = true; for (const socket of unused) socket.destroy(); });
}
