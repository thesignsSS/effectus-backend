import { IncomingMessage, ServerResponse } from 'node:http';
import {
  CONTROL_COLUMNS,
  CONTROL_FIRST_MONTH,
  CONTROL_STATUSES,
  type ControlKind,
} from '../../domain/constants/proposal-control.js';
import { Logger } from '../../domain/interfaces/logger.interface.js';
import { ProfileStore } from '../../domain/interfaces/profile-store.interface.js';
import type { ProposalControlService } from '../../services/proposal-control.service.js';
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

const ROUTE = /^\/api\/proposal-control(?:\/(cell|delete|import|matricula))?$/;

/**
 * Controle de clientes e de usados (somente admin, chave do site):
 * - `GET /api/proposal-control?userId&kind=clients|used&month=AAAA-MM`
 * - `POST …/cell` (digitar) · `POST …/delete` (linha importada) · `POST …/import` · `POST …/matricula`
 */
export class ProposalControlHttpRoutes {
  constructor(
    private readonly service: ProposalControlService,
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
        this.logger.error('Controle: erro na rota', { pathname: requestUrl.pathname, error: message });
      }

      sendJson(response, statusCode, {
        ok: false,
        error: statusCode >= 500 ? 'Não consegui abrir o controle agora. Tente de novo em instantes.' : message,
      });
    }
  }

  private async route(request: IncomingMessage, requestUrl: URL): Promise<JsonObject> {
    const action = requestUrl.pathname.match(ROUTE)?.[1];

    if (request.method === 'GET' && !action) {
      await this.requireAdmin(requestUrl.searchParams.get('userId'));
      const kind = asKind(requestUrl.searchParams.get('kind'));
      return {
        rows: await this.service.list(kind, requestUrl.searchParams.get('month') ?? ''),
        columns: CONTROL_COLUMNS[kind],
        statuses: CONTROL_STATUSES,
        firstMonth: CONTROL_FIRST_MONTH,
      };
    }

    if (request.method !== 'POST' || !action) {
      throw new HttpError(405, 'Método não permitido');
    }

    const body = await this.readJsonBody(request);
    const admin = await this.requireAdmin(body.userId);
    const target = { proposalId: optionalId(body.proposalId), controlId: optionalId(body.controlId) };

    if (action === 'cell') {
      if (typeof body.key !== 'string') throw new HttpError(400, 'Coluna inválida');
      return { row: await this.service.edit(asKind(body.kind), target, body.key, body.value, admin) };
    }

    if (action === 'matricula') {
      return { row: await this.service.requestMatricula(target, admin) };
    }

    if (action === 'delete') {
      if (!target.controlId) throw new HttpError(400, 'Linha inválida');
      await this.service.removeImported(target.controlId);
      return {};
    }

    if (typeof body.text !== 'string' || !body.text.trim()) throw new HttpError(400, 'Cole a planilha');
    const month = typeof body.month === 'string' ? body.month : '';
    return { result: await this.service.import(body.text, month, body.confirm === true, admin) };
  }

  private async requireAdmin(userId: unknown): Promise<{ id: string; name: string }> {
    if (typeof userId !== 'string' || !userId) throw new HttpError(400, 'Usuário não informado');
    const profile = await this.profileStore.getById(userId);

    if (!profile?.isAdmin || !profile.isActive) {
      throw new HttpError(403, 'Apenas administradores podem usar o Controle');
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

function optionalId(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !UUID.test(value)) throw new HttpError(400, 'Linha inválida');
  return value;
}

function asKind(value: unknown): ControlKind {
  if (value === 'clients' || value === 'used') return value;
  throw new HttpError(400, 'Lista inválida');
}

function sendJson(response: ServerResponse, statusCode: number, payload: unknown): void {
  response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}
