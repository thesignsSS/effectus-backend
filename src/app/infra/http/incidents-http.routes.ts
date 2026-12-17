import { IncomingMessage, ServerResponse } from 'node:http';
import {
  INCIDENT_STATUSES,
  IncidentStatus,
  IncidentStore,
  SystemIncident,
} from '../../domain/interfaces/incident-store.interface.js';
import { Logger } from '../../domain/interfaces/logger.interface.js';
import { ProfileStore } from '../../domain/interfaces/profile-store.interface.js';

type JsonObject = Record<string, unknown>;

class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

const LIST_ROUTE = '/api/incidents';
const SCAN_ROUTE = '/api/incidents/scan';
const STATUS_ROUTE = /^\/api\/incidents\/([^/]+)\/status$/;
const MAX_BODY_BYTES = 64 * 1024;

/**
 * Falhas do sistema (somente admin, chave do site):
 * - `GET /api/incidents?userId=&status=nova,investigada` — lista (mais recentes primeiro)
 * - `POST /api/incidents/:id/status` — { userId, status, diagnosis?, prUrl? }
 * - `POST /api/incidents/scan` — { userId }: o monitor olha agora
 */
export class IncidentsHttpRoutes {
  constructor(
    private readonly store: IncidentStore,
    private readonly scan: () => Promise<number>,
    private readonly profileStore: ProfileStore,
    private readonly logger: Logger,
  ) {}

  isSiteRoute(pathname: string): boolean {
    return pathname === LIST_ROUTE || pathname === SCAN_ROUTE || STATUS_ROUTE.test(pathname);
  }

  async handle(request: IncomingMessage, requestUrl: URL, response: ServerResponse): Promise<void> {
    try {
      await this.route(request, requestUrl, response);
    } catch (error) {
      const statusCode = error instanceof HttpError ? error.statusCode : /não encontrad/.test(String(error)) ? 404 : 500;
      const message = error instanceof Error ? error.message : String(error);

      if (statusCode >= 500) {
        this.logger.error('Falhas: erro na rota', { pathname: requestUrl.pathname, error: message });
      }

      sendJson(response, statusCode, { ok: false, error: message });
    }
  }

  private async route(request: IncomingMessage, requestUrl: URL, response: ServerResponse): Promise<void> {
    const method = request.method ?? 'GET';
    const { pathname } = requestUrl;

    if (method === 'GET' && pathname === LIST_ROUTE) {
      await this.requireAdmin(requestUrl.searchParams.get('userId') ?? '');
      const statuses = (requestUrl.searchParams.get('status') ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter((item): item is IncidentStatus => (INCIDENT_STATUSES as readonly string[]).includes(item));
      const limit = Math.min(500, Math.max(1, Number(requestUrl.searchParams.get('limit')) || 200));
      const items = await this.store.list({ statuses, limit });
      sendJson(response, 200, { ok: true, items: items.map(serialize) });
      return;
    }

    if (method === 'POST' && pathname === SCAN_ROUTE) {
      const body = await readJsonBody(request);
      await this.requireAdmin(stringField(body, 'userId'));
      sendJson(response, 200, { ok: true, fresh: await this.scan() });
      return;
    }

    const match = pathname.match(STATUS_ROUTE);
    if (method === 'POST' && match) {
      const body = await readJsonBody(request);
      const admin = await this.requireAdmin(stringField(body, 'userId'));
      const status = stringField(body, 'status');

      if (!(INCIDENT_STATUSES as readonly string[]).includes(status)) {
        throw new HttpError(400, 'Campo inválido: status');
      }

      const updated = await this.store.update(decodeURIComponent(match[1]), {
        status: status as IncidentStatus,
        resolvedBy: admin,
        ...(typeof body.diagnosis === 'string' ? { diagnosis: body.diagnosis.trim().slice(0, 8000) || null } : {}),
        ...(typeof body.prUrl === 'string' ? { prUrl: body.prUrl.trim().slice(0, 500) || null } : {}),
      });
      sendJson(response, 200, { ok: true, item: serialize(updated) });
      return;
    }

    throw new HttpError(405, 'Método não suportado');
  }

  private async requireAdmin(userId: string): Promise<string> {
    if (!userId) {
      throw new HttpError(400, 'Campo obrigatório ausente: userId');
    }

    const profile = await this.profileStore.getById(userId);

    if (!profile?.isAdmin || !profile.isActive) {
      throw new HttpError(403, 'Apenas administradores veem as falhas do sistema');
    }

    return userId;
  }
}

export function serialize(incident: SystemIncident) {
  return {
    id: incident.id,
    kind: incident.kind,
    proposalId: incident.proposalId,
    title: incident.title,
    message: incident.message,
    evidence: incident.evidence,
    status: incident.status,
    occurrences: incident.occurrences,
    firstSeenAt: incident.firstSeenAt,
    lastSeenAt: incident.lastSeenAt,
    diagnosis: incident.diagnosis,
    prUrl: incident.prUrl,
    resolvedAt: incident.resolvedAt,
  };
}

function sendJson(response: ServerResponse, statusCode: number, payload: unknown): void {
  response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}

function stringField(body: JsonObject, key: string): string {
  const value = body[key];

  if (typeof value !== 'string' || !value.trim()) {
    throw new HttpError(400, `Campo obrigatório ausente: ${key}`);
  }

  return value.trim();
}

async function readJsonBody(request: IncomingMessage): Promise<JsonObject> {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;

    if (size > MAX_BODY_BYTES) {
      throw new HttpError(413, 'Corpo da requisição acima do limite');
    }

    chunks.push(buffer);
  }

  if (size === 0) return {};

  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed as JsonObject;
  } catch {
    throw new HttpError(400, 'JSON inválido');
  }
}
