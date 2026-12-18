import { IncomingMessage, ServerResponse } from 'node:http';
import { referenciaTrecho } from '../../domain/normativos/normativo-chunker.js';
import { Logger } from '../../domain/interfaces/logger.interface.js';
import { ProfileStore } from '../../domain/interfaces/profile-store.interface.js';
import { NormativoKnowledgeService } from '../../services/normativo-knowledge.service.js';
import { assertBodyIdentity, IdentityMismatchError } from './caller-identity.js';

type JsonObject = Record<string, unknown>;

class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

const LIST_ROUTE = '/api/normativos';
const SEARCH_ROUTE = '/api/normativos/busca';
const DELETE_ROUTE = /^\/api\/normativos\/([^/]+)\/delete$/;

/**
 * Normativos da Caixa (somente admin, chave do site):
 * - `GET /api/normativos` · `POST /api/normativos` (envia arquivo em base64)
 * - `POST /api/normativos/:id/delete`
 * - `GET /api/normativos/busca?q=` (testar a busca: trechos com referência)
 */
export class NormativosHttpRoutes {
  constructor(
    private readonly service: NormativoKnowledgeService,
    private readonly profileStore: ProfileStore,
    private readonly logger: Logger,
    private readonly maxBodyBytes: number,
  ) {}

  isSiteRoute(pathname: string): boolean {
    return pathname === LIST_ROUTE || pathname === SEARCH_ROUTE || DELETE_ROUTE.test(pathname);
  }

  async handle(request: IncomingMessage, requestUrl: URL, response: ServerResponse): Promise<void> {
    try {
      await this.route(request, requestUrl, response);
    } catch (error) {
      const statusCode = error instanceof HttpError ? error.statusCode : statusFromMessage(error);
      const message = error instanceof Error ? error.message : String(error);

      if (statusCode >= 500) {
        this.logger.error('Normativos: erro na rota', { pathname: requestUrl.pathname, error: message });
      }

      sendJson(response, statusCode, { ok: false, error: message });
    }
  }

  private async route(request: IncomingMessage, requestUrl: URL, response: ServerResponse): Promise<void> {
    const method = request.method ?? 'GET';
    const { pathname } = requestUrl;

    if (method === 'GET' && pathname === LIST_ROUTE) {
      await this.requireAdmin(requiredParam(requestUrl, 'userId'));
      sendJson(response, 200, { ok: true, items: await this.service.list() });
      return;
    }

    if (method === 'GET' && pathname === SEARCH_ROUTE) {
      await this.requireAdmin(requiredParam(requestUrl, 'userId'));
      const { termos, trechos } = await this.service.searchWithTerms(requiredParam(requestUrl, 'q'));
      sendJson(response, 200, {
        ok: true,
        termos,
        items: trechos.map((trecho) => ({
          ...trecho,
          referencia: referenciaTrecho(trecho.documento, trecho.item),
        })),
      });
      return;
    }

    if (method === 'POST' && pathname === LIST_ROUTE) {
      const body = await this.readJsonBody(request);
      const admin = await this.requireAdmin(requiredString(body, 'userId'));
      const filename = requiredString(body, 'filename');
      const buffer = Buffer.from(requiredString(body, 'contentBase64'), 'base64');

      if (buffer.length === 0) {
        throw new HttpError(400, 'Arquivo inválido: vazio');
      }

      const nome = typeof body.nome === 'string' && body.nome.trim() ? body.nome.trim() : filename.replace(/\.[^.]+$/, '');
      const item = await this.service.upload({ nome, filename, buffer, autor: admin });
      this.logger.info('Normativo enviado', { nome: item.nome, trechos: item.trechos, por: admin.name });
      sendJson(response, 200, { ok: true, item });
      return;
    }

    const remove = pathname.match(DELETE_ROUTE);
    if (method === 'POST' && remove) {
      const body = await this.readJsonBody(request);
      await this.requireAdmin(requiredString(body, 'userId'));
      await this.service.remove(remove[1]);
      sendJson(response, 200, { ok: true });
      return;
    }

    throw new HttpError(405, 'Método não suportado');
  }

  private async requireAdmin(userId: string): Promise<{ id: string; name: string }> {
    const profile = await this.profileStore.getById(userId);

    if (!profile?.isAdmin || !profile.isActive) {
      throw new HttpError(403, 'Apenas administradores podem cuidar dos normativos');
    }

    return { id: userId, name: profile.fullName || 'Administrador' };
  }

  private async readJsonBody(request: IncomingMessage): Promise<JsonObject> {
    const chunks: Buffer[] = [];
    let size = 0;

    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;

      if (size > this.maxBodyBytes) {
        throw new HttpError(413, 'Arquivo acima do limite');
      }

      chunks.push(buffer);
    }

    if (size === 0) {
      return {};
    }

    try {
      const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf-8'));

      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('not an object');
      }

      assertBodyIdentity(request, parsed);

      return parsed as JsonObject;
    } catch (error) {
      if (error instanceof IdentityMismatchError) throw new HttpError(403, error.message);
      throw new HttpError(400, 'JSON inválido');
    }
  }
}

function sendJson(response: ServerResponse, statusCode: number, payload: unknown): void {
  response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}

function statusFromMessage(error: unknown): number {
  const message = error instanceof Error ? error.message : String(error);

  if (message.includes('não encontrad')) {
    return 404;
  }

  if (message.includes('inválid') || message.includes('obrigatóri')) {
    return 400;
  }

  return 500;
}

function requiredParam(requestUrl: URL, key: string): string {
  const value = requestUrl.searchParams.get(key)?.trim();

  if (!value) {
    throw new HttpError(400, `Campo obrigatório ausente: ${key}`);
  }

  return value;
}

function requiredString(body: JsonObject, key: string): string {
  const value = body[key];

  if (typeof value !== 'string' || !value.trim()) {
    throw new HttpError(400, `Campo obrigatório ausente: ${key}`);
  }

  return value.trim();
}
