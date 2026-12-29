import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Logger } from '../../domain/interfaces/logger.interface.js';
import type { ProfileStore } from '../../domain/interfaces/profile-store.interface.js';
import { InboxFullError, MAX_INBOX_FILE_BYTES, type ShortcutInboxService } from '../../services/shortcut-inbox.service.js';
import { verifiedCaller } from './caller-identity.js';

export const SHORTCUT_UPLOAD_PATH = '/api/atalho/documentos';
export const SHORTCUT_KEY_HEADER = 'x-chave-atalho';

/**
 * Atalho do iPhone:
 * - `POST /api/atalho/documentos`: o Atalho entrega um documento (formulário com arquivo, chave do corretor);
 * - `GET /api/atalho/chave`: a chave de quem está logado no site;
 * - `GET /api/atalho/documentos` e `DELETE …?ids=a,b`: o site busca e confirma os de quem está logado.
 */
export class ShortcutInboxHttpRoutes {
  constructor(
    private readonly inbox: ShortcutInboxService,
    private readonly profileStore: Pick<ProfileStore, 'getById'>,
    private readonly logger: Logger,
  ) {}

  /** Devolve false quando a rota não é daqui. `onBadKey` conta a tentativa com chave errada. */
  async handle(
    request: IncomingMessage,
    requestUrl: URL,
    response: ServerResponse,
    isSiteAuthorized: () => boolean,
    onBadKey: () => void,
  ): Promise<boolean> {
    if (!requestUrl.pathname.startsWith('/api/atalho/')) return false;

    try {
      if (request.method === 'POST' && requestUrl.pathname === SHORTCUT_UPLOAD_PATH) {
        await this.receive(request, response, onBadKey);
        return true;
      }

      // Daqui para baixo é o site: só a pessoa conferida pelo token, nunca um userId do pedido.
      const userId = verifiedCaller(request);
      if (!userId || !isSiteAuthorized()) {
        sendJson(response, 401, { ok: false, error: 'Sessão expirada. Entre de novo no site.' });
      } else if (request.method === 'GET' && requestUrl.pathname === '/api/atalho/chave') {
        sendJson(response, 200, { ok: true, key: this.inbox.keyFor(userId) });
      } else if (request.method === 'GET' && requestUrl.pathname === SHORTCUT_UPLOAD_PATH) {
        const files = this.inbox.list(userId).map(({ id, name, type, receivedAt, content }) => ({
          id, name, type, receivedAt, contentBase64: content.toString('base64'),
        }));
        sendJson(response, 200, { ok: true, files });
      } else if (request.method === 'DELETE' && requestUrl.pathname === SHORTCUT_UPLOAD_PATH) {
        this.inbox.remove(userId, (requestUrl.searchParams.get('ids') ?? '').split(',').filter(Boolean));
        sendJson(response, 200, { ok: true });
      } else {
        sendJson(response, 404, { ok: false, error: 'Rota não encontrada' });
      }
    } catch (error) {
      this.logger.error('Atalho do iPhone: erro na rota', { error: error instanceof Error ? error.message : String(error) });
      if (!response.headersSent) sendJson(response, 500, { ok: false, error: 'Não consegui receber agora. Tente de novo em instantes.' });
    }
    return true;
  }

  private async receive(request: IncomingMessage, response: ServerResponse, onBadKey: () => void): Promise<void> {
    const header = request.headers[SHORTCUT_KEY_HEADER];
    // A chave é conferida antes de ler o arquivo.
    const userId = this.inbox.ownerOf(Array.isArray(header) ? header[0] : header);
    if (!userId) {
      onBadKey();
      refuse(request, response, 401, 'Chave do atalho inválida. Copie a chave de novo no Effectus.');
      return;
    }
    if (!(await this.profileStore.getById(userId))?.isActive) {
      refuse(request, response, 403, 'Seu perfil está inativo.');
      return;
    }

    const body = await readBody(request, MAX_INBOX_FILE_BYTES + 64 * 1024);
    if (!body) {
      refuse(request, response, 413, 'Arquivo muito grande: o limite é 25 MB');
      return;
    }

    const files = await filesOf(body, request.headers['content-type'] ?? '');
    if (files.length === 0) {
      sendJson(response, 400, { ok: false, error: 'Nenhum documento chegou. Confira se o campo do atalho é do tipo Arquivo.' });
      return;
    }

    try {
      for (const file of files) this.inbox.add(userId, file);
    } catch (error) {
      if (!(error instanceof InboxFullError)) throw error;
      sendJson(response, 413, { ok: false, error: error.message });
      return;
    }
    sendJson(response, 201, { ok: true, received: files.length });
  }
}

async function readBody(request: IncomingMessage, limit: number): Promise<Buffer | null> {
  if (Number(request.headers['content-length'] ?? 0) > limit) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > limit) return null;
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

async function filesOf(body: Buffer, contentType: string) {
  if (!/^multipart\/form-data/i.test(contentType)) return [];
  let form: FormData;
  try {
    form = await new Response(new Uint8Array(body), { headers: { 'content-type': contentType } }).formData();
  } catch {
    return [];
  }
  const files: Array<{ name: string; type: string; content: Buffer }> = [];
  for (const value of form.values()) {
    if (typeof value === 'string' || value.size === 0) continue;
    files.push({ name: cleanName(value.name), type: value.type, content: Buffer.from(await value.arrayBuffer()) });
  }
  return files;
}

const cleanName = (name: string) =>
  (name.split(/[\\/]/).at(-1) ?? '').replace(/\p{Cc}/gu, '').trim().slice(0, 150) || 'documento';

/** Responde sem esperar o resto do arquivo. */
function refuse(request: IncomingMessage, response: ServerResponse, statusCode: number, error: string): void {
  response.setHeader('Connection', 'close');
  sendJson(response, statusCode, { ok: false, error });
  request.resume?.();
}

function sendJson(response: ServerResponse, statusCode: number, payload: unknown): void {
  response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(payload));
}
