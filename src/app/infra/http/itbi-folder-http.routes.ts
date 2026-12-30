import { IncomingMessage, ServerResponse } from 'node:http';
import { ITBI_ITEM_KEYS, type ItbiItemKey } from '../../domain/constants/itbi-folder.js';
import { Logger } from '../../domain/interfaces/logger.interface.js';
import { ProfileStore } from '../../domain/interfaces/profile-store.interface.js';
import type { ItbiFolderService } from '../../services/itbi-folder.service.js';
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

const ROUTE = /^\/api\/itbi-folder(?:\/(read|item|city))?$/;

/**
 * Pasta do ITBI (somente admin, chave do site):
 * - `GET /api/itbi-folder?userId&proposalId`
 * - `POST …/read` (lê os anexos que faltam) · `POST …/item` · `POST …/city`
 */
export class ItbiFolderHttpRoutes {
  constructor(
    private readonly service: ItbiFolderService,
    private readonly profileStore: ProfileStore,
    private readonly logger: Logger,
    private readonly maxBodyBytes: number,
  ) {}

  isSiteRoute(pathname: string): boolean {
    return ROUTE.test(pathname);
  }

  async handle(request: IncomingMessage, requestUrl: URL, response: ServerResponse): Promise<void> {
    try {
      sendJson(response, 200, { ok: true, ...(await this.route(request, requestUrl)) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const statusCode = error instanceof HttpError ? error.statusCode : /supabase/i.test(message) ? 500 : 400;

      if (statusCode >= 500) {
        this.logger.error('Pasta do ITBI: erro na rota', { pathname: requestUrl.pathname, error: message });
      }

      sendJson(response, statusCode, {
        ok: false,
        error: statusCode >= 500 ? 'Não consegui abrir a pasta do ITBI agora. Tente de novo em instantes.' : message,
      });
    }
  }

  private async route(request: IncomingMessage, requestUrl: URL): Promise<JsonObject> {
    const action = requestUrl.pathname.match(ROUTE)?.[1];

    if (request.method === 'GET' && !action) {
      const admin = await this.requireAdmin(requestUrl.searchParams.get('userId'));
      return { folder: await this.service.get(asId(requestUrl.searchParams.get('proposalId')), admin) };
    }

    if (request.method !== 'POST' || !action) {
      throw new HttpError(405, 'Método não permitido');
    }

    const body = await this.readJsonBody(request);
    const admin = await this.requireAdmin(body.userId);
    const proposalId = asId(body.proposalId);

    if (action === 'read') return { folder: await this.service.read(proposalId, admin) };

    if (action === 'city') {
      if (typeof body.link !== 'string' || typeof body.notes !== 'string') throw new HttpError(400, 'Dados inválidos');
      return { folder: await this.service.setCity(proposalId, { link: body.link, notes: body.notes }, admin) };
    }

    const key = ITBI_ITEM_KEYS.find((item) => item === body.key) as ItbiItemKey | undefined;
    if (!key) throw new HttpError(400, 'Item inválido');
    const { documents, checked, skipped } = body;
    if (documents !== undefined && !(Array.isArray(documents) && documents.length <= 100 && documents.every((id) => typeof id === 'string'))) {
      throw new HttpError(400, 'Documentos inválidos');
    }
    const change = {
      ...(documents !== undefined ? { documents: documents as string[] } : {}),
      ...(typeof checked === 'boolean' ? { checked } : {}),
      ...(typeof skipped === 'boolean' ? { skipped } : {}),
    };
    return { folder: await this.service.setItem(proposalId, key, change, admin) };
  }

  private async requireAdmin(userId: unknown): Promise<{ id: string; name: string }> {
    if (typeof userId !== 'string' || !userId) throw new HttpError(400, 'Usuário não informado');
    const profile = await this.profileStore.getById(userId);

    if (!profile?.isAdmin || !profile.isActive) {
      throw new HttpError(403, 'Apenas administradores podem usar a pasta do ITBI');
    }

    return { id: userId, name: profile.fullName || 'Administrador' };
  }

  private async readJsonBody(request: IncomingMessage): Promise<JsonObject> {
    const chunks: Buffer[] = [];
    let size = 0;

    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > this.maxBodyBytes) throw new HttpError(413, 'Corpo da requisição acima do limite');
      chunks.push(buffer);
    }

    try {
      const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
      assertBodyIdentity(request, parsed);
      return parsed as JsonObject;
    } catch (error) {
      if (error instanceof IdentityMismatchError) throw new HttpError(403, error.message);
      throw new HttpError(400, 'JSON inválido');
    }
  }
}

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function asId(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new HttpError(400, 'Proposta inválida');
  return value;
}

function sendJson(response: ServerResponse, statusCode: number, payload: unknown): void {
  response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}
