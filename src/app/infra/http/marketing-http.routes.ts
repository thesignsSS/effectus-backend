import { IncomingMessage, ServerResponse } from 'node:http';
import {
  MarketingProperty,
  PROPERTY_STATUSES,
  PROPERTY_TYPES,
} from '../../domain/interfaces/marketing-property-store.interface.js';
import { Logger } from '../../domain/interfaces/logger.interface.js';
import { ProfileStore } from '../../domain/interfaces/profile-store.interface.js';
import { MarketingPropertyService } from '../../services/marketing-property.service.js';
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

const LIST_ROUTE = '/api/marketing/properties';
const ITEM_ROUTE = /^\/api\/marketing\/properties\/([^/]+)(?:\/(delete|photos))?$/;
const PHOTO_ROUTE = /^\/api\/marketing\/properties\/([^/]+)\/photos\/([^/]+)(?:\/(delete|cover))?$/;

/**
 * Marketing (somente admin, chave do site):
 * - `GET|POST /api/marketing/properties`
 * - `GET|POST /api/marketing/properties/:id` (POST = editar) · `POST …/:id/delete`
 * - `POST …/:id/photos` · `GET …/:id/photos/:photoId` · `POST …/:id/photos/:photoId/delete|cover`
 */
export class MarketingHttpRoutes {
  constructor(
    private readonly service: MarketingPropertyService,
    private readonly profileStore: ProfileStore,
    private readonly logger: Logger,
    private readonly maxBodyBytes: number,
  ) {}

  isSiteRoute(pathname: string): boolean {
    return pathname === LIST_ROUTE || ITEM_ROUTE.test(pathname) || PHOTO_ROUTE.test(pathname);
  }

  async handle(request: IncomingMessage, requestUrl: URL, response: ServerResponse): Promise<void> {
    try {
      await this.route(request, requestUrl, response);
    } catch (error) {
      const statusCode = error instanceof HttpError ? error.statusCode : statusFromMessage(error);
      const message = error instanceof Error ? error.message : String(error);

      if (statusCode >= 500) {
        this.logger.error('Marketing: erro na rota', { pathname: requestUrl.pathname, error: message });
      }

      sendJson(response, statusCode, { ok: false, error: message });
    }
  }

  private async route(request: IncomingMessage, requestUrl: URL, response: ServerResponse): Promise<void> {
    const method = request.method ?? 'GET';
    const { pathname } = requestUrl;

    if (method === 'GET') {
      await this.requireAdmin(requiredParam(requestUrl, 'userId'));
      const photo = pathname.match(PHOTO_ROUTE);

      if (photo && !photo[3]) {
        const { file, photo: info } = await this.service.downloadPhoto(photo[1], photo[2]);
        response.writeHead(200, {
          'Content-Type': info.contentType,
          'Content-Length': file.length,
          'Cache-Control': 'private, max-age=3600',
        });
        response.end(file);
        return;
      }

      if (pathname === LIST_ROUTE) {
        const items = await this.service.list();
        sendJson(response, 200, {
          ok: true,
          items: items.map(serialize),
          options: { types: PROPERTY_TYPES, statuses: PROPERTY_STATUSES },
        });
        return;
      }

      const [, id, action] = pathname.match(ITEM_ROUTE) ?? [];

      if (id && !action) {
        sendJson(response, 200, { ok: true, item: serialize(await this.service.get(id)) });
        return;
      }

      throw new HttpError(404, 'Rota não encontrada');
    }

    if (method !== 'POST') {
      throw new HttpError(405, 'Método não permitido');
    }

    const body = await this.readJsonBody(request);
    const admin = await this.requireAdmin(requiredString(body, 'userId'));
    const input = { ...body };
    delete input.userId;

    if (pathname === LIST_ROUTE) {
      const created = await this.service.create(input, admin);
      sendJson(response, 201, { ok: true, item: serialize(created) });
      return;
    }

    const photo = pathname.match(PHOTO_ROUTE);

    if (photo) {
      const updated =
        photo[3] === 'cover'
          ? await this.service.setCover(photo[1], photo[2])
          : photo[3] === 'delete'
            ? await this.service.removePhoto(photo[1], photo[2])
            : null;

      if (!updated) {
        throw new HttpError(405, 'Método não permitido');
      }

      sendJson(response, 200, { ok: true, item: serialize(updated) });
      return;
    }

    const [, id, action] = pathname.match(ITEM_ROUTE) ?? [];

    if (!id) {
      throw new HttpError(404, 'Rota não encontrada');
    }

    if (action === 'delete') {
      await this.service.remove(id);
      sendJson(response, 200, { ok: true });
      return;
    }

    if (action === 'photos') {
      const base64 = requiredString(body, 'base64').replace(/^data:[^;]+;base64,/, '');
      const updated = await this.service.addPhoto(id, {
        filename: requiredString(body, 'filename'),
        contentType: requiredString(body, 'contentType'),
        file: Buffer.from(base64, 'base64'),
      });
      sendJson(response, 200, { ok: true, item: serialize(updated) });
      return;
    }

    sendJson(response, 200, { ok: true, item: serialize(await this.service.update(id, input)) });
  }

  private async requireAdmin(userId: string): Promise<{ id: string; name: string }> {
    const profile = await this.profileStore.getById(userId);

    if (!profile?.isAdmin || !profile.isActive) {
      throw new HttpError(403, 'Apenas administradores podem usar o Marketing');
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
        throw new HttpError(413, 'Corpo da requisição acima do limite');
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

/** Sem o caminho no storage: o site baixa a foto pela rota. */
export function serialize(item: MarketingProperty) {
  return {
    ...item,
    photos: item.photos.map(({ storageLocation: _storageLocation, ...rest }) => rest),
  };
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
