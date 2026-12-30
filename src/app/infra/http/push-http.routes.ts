import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Logger } from '../../domain/interfaces/logger.interface.js';
import type { PushService } from '../../services/push.service.js';
import { areDeviceKeysValid, isPushEndpoint } from '../push/web-push.js';
import { verifiedCaller } from './caller-identity.js';

const ROUTE = /^\/api\/push\/(key|subscribe|unsubscribe)$/;
const MAX_BODY_BYTES = 8 * 1024;

/**
 * Aviso no celular (qualquer usuário do site, sempre para si mesmo):
 * - `GET /api/push/key` · `POST /api/push/subscribe` · `POST /api/push/unsubscribe`
 */
export class PushHttpRoutes {
  constructor(
    private readonly service: Pick<PushService, 'publicKey' | 'subscribe' | 'unsubscribe'>,
    private readonly logger: Logger,
  ) {}

  isSiteRoute(pathname: string): boolean {
    return ROUTE.test(pathname);
  }

  async handle(request: IncomingMessage, requestUrl: URL, response: ServerResponse): Promise<void> {
    const action = requestUrl.pathname.match(ROUTE)?.[1];
    // Vale só quem está no token: ninguém ativa ou desativa o aparelho de outra pessoa.
    const userId = verifiedCaller(request);
    if (!userId) return sendJson(response, 401, { ok: false, error: 'Sessão expirada. Entre de novo no site.' });

    try {
      if (request.method === 'GET' && action === 'key') {
        return sendJson(response, 200, { ok: true, publicKey: await this.service.publicKey() });
      }
      if (request.method !== 'POST' || action === 'key') {
        return sendJson(response, 405, { ok: false, error: 'Método não permitido' });
      }

      const body = await readBody(request);
      const endpoint = typeof body?.endpoint === 'string' ? body.endpoint : '';
      if (!isPushEndpoint(endpoint)) return sendJson(response, 400, { ok: false, error: 'Este navegador não aceita avisos.' });

      if (action === 'unsubscribe') {
        await this.service.unsubscribe(endpoint, userId);
        return sendJson(response, 200, { ok: true });
      }

      const p256dh = typeof body?.p256dh === 'string' ? body.p256dh : '';
      const auth = typeof body?.auth === 'string' ? body.auth : '';
      if (!areDeviceKeysValid(p256dh, auth)) return sendJson(response, 400, { ok: false, error: 'Este navegador não aceita avisos.' });
      await this.service.subscribe({ endpoint, userId, p256dh, auth }, body?.confirm === true);
      return sendJson(response, 200, { ok: true });
    } catch (error) {
      this.logger.error('Aviso no celular: erro na rota', {
        pathname: requestUrl.pathname,
        error: error instanceof Error ? error.message : String(error),
      });
      return sendJson(response, 500, { ok: false, error: 'Não consegui ativar os avisos agora. Tente de novo em instantes.' });
    }
  }
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(buffer);
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function sendJson(response: ServerResponse, statusCode: number, payload: unknown): void {
  response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}
