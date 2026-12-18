import { IncomingMessage, ServerResponse } from 'node:http';
import {
  LAUDO_ROBOT_RESULT_STATUSES,
  LaudoConsultation,
  LaudoResult,
  LaudoRobotResultStatus,
} from '../../domain/interfaces/laudo-consultation-store.interface.js';
import { Logger } from '../../domain/interfaces/logger.interface.js';
import { ProfileStore } from '../../domain/interfaces/profile-store.interface.js';
import { LAUDO_STATUS_LABEL, LaudoConsultationService } from '../../services/laudo-consultation.service.js';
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

const LIST_ROUTE = '/api/laudo-consultations';
const CARTORIOS_ROUTE = '/api/laudo-consultations/cartorios';
const ROBOT_CARTORIO_CLAIM_ROUTE = '/api/caixa-robot/laudo/cartorios/claim';
const ROBOT_CARTORIO_RESULT_ROUTE = '/api/caixa-robot/laudo/cartorios/result';
const ROBOT_CARTORIO_KNOWN_ROUTE = '/api/caixa-robot/laudo/cartorios/known';
const ITEM_ROUTE = /^\/api\/laudo-consultations\/([^/]+)(?:\/(comments|attachments|retry))?$/;
const ATTACHMENT_ROUTE = /^\/api\/laudo-consultations\/([^/]+)\/attachments\/([^/]+)$/;
const ROBOT_CLAIM_ROUTE = '/api/caixa-robot/laudo/claim';
const ROBOT_RESULT_ROUTE = /^\/api\/caixa-robot\/laudo\/([^/]+)\/result$/;
const RESULT_KEYS: Array<keyof LaudoResult> = [
  'ordemServico',
  'situacaoLaudo',
  'dataPecaTecnica',
  'dataValidade',
  'prazoValidade',
  'valorAtribuido',
  'valorCompraVenda',
  'cidadeUf',
];

/**
 * Consulta de laudo no SIOPI (Engenharia → Consulta de laudo). Admin ou usuário
 * com a permissão "Consulta de laudo" (profiles.can_consult_laudo).
 *
 * - Site (chave do site): `/api/laudo-consultations…`.
 * - Robô (`CAIXA_ROBOT_API_KEY`): `/api/caixa-robot/laudo/claim` e `/:id/result`;
 *   busca de cartórios: `/api/caixa-robot/laudo/cartorios/claim` e `/result`.
 */
export class LaudoConsultationHttpRoutes {
  constructor(
    private readonly service: LaudoConsultationService,
    private readonly profileStore: ProfileStore,
    private readonly logger: Logger,
    private readonly maxBodyBytes: number,
  ) {}

  isRobotRoute(method: string, pathname: string): boolean {
    return (
      method === 'POST' &&
      (pathname === ROBOT_CLAIM_ROUTE ||
        pathname === ROBOT_CARTORIO_CLAIM_ROUTE ||
        pathname === ROBOT_CARTORIO_RESULT_ROUTE ||
        pathname === ROBOT_CARTORIO_KNOWN_ROUTE ||
        ROBOT_RESULT_ROUTE.test(pathname))
    );
  }

  isSiteRoute(pathname: string): boolean {
    return pathname === LIST_ROUTE || ITEM_ROUTE.test(pathname) || ATTACHMENT_ROUTE.test(pathname);
  }

  /** Chamado já autenticado (robô ou site) pelas rotas do cadastro CAIXA. */
  async handle(request: IncomingMessage, requestUrl: URL, response: ServerResponse, asRobot: boolean): Promise<void> {
    try {
      if (asRobot) {
        await this.handleRobot(request, requestUrl, response);
      } else {
        await this.handleSite(request, requestUrl, response);
      }
    } catch (error) {
      const statusCode = error instanceof HttpError ? error.statusCode : statusFromMessage(error);
      const message = error instanceof Error ? error.message : String(error);

      if (statusCode >= 500) {
        this.logger.error('Consulta de laudo: erro na rota', { pathname: requestUrl.pathname, error: message });
      }

      sendJson(response, statusCode, { ok: false, error: message });
    }
  }

  private async handleRobot(request: IncomingMessage, requestUrl: URL, response: ServerResponse): Promise<void> {
    const body = await this.readJsonBody(request);

    if (requestUrl.pathname === ROBOT_CARTORIO_CLAIM_ROUTE) {
      sendJson(response, 200, { ok: true, lookup: this.service.claimCartorioLookup() });
      return;
    }

    if (requestUrl.pathname === ROBOT_CARTORIO_KNOWN_ROUTE) {
      const municipios = await this.service.knownMunicipios(requiredBodyString(body, 'uf'));
      sendJson(response, 200, { ok: true, municipios });
      return;
    }

    if (requestUrl.pathname === ROBOT_CARTORIO_RESULT_ROUTE) {
      const cartorios = Array.isArray(body.cartorios)
        ? body.cartorios.slice(0, 500).flatMap((item) => {
            const entry = item as JsonObject;
            const codigo = optionalString(entry?.codigo);
            return codigo ? [{ codigo, nome: optionalString(entry.nome) ?? '' }] : [];
          })
        : [];
      const lookup = await this.service.reportCartorioLookup({
        uf: requiredBodyString(body, 'uf'),
        municipio: requiredBodyString(body, 'municipio'),
        ok: body.ok === true,
        cartorios,
        message: optionalString(body.message),
      });
      sendJson(response, 200, { ok: true, status: lookup.status, count: lookup.cartorios.length });
      return;
    }

    if (requestUrl.pathname === ROBOT_CLAIM_ROUTE) {
      const state = body.state === 'ready' ? 'ready' : body.state === 'logged_out' ? 'logged_out' : null;

      if (!state) {
        throw new HttpError(400, 'Campo inválido: state');
      }

      const job = await this.service.claimForRobot(state, optionalString(body.message));
      sendJson(response, 200, {
        ok: true,
        job: job
          ? {
              id: job.id,
              matricula: job.matricula,
              cartorio: job.cartorio,
              uf: job.uf,
              municipio: job.municipio,
              attempts: job.attempts,
            }
          : null,
      });
      return;
    }

    const id = requestUrl.pathname.match(ROBOT_RESULT_ROUTE)?.[1] ?? '';
    const status = body.status;

    if (typeof status !== 'string' || !LAUDO_ROBOT_RESULT_STATUSES.includes(status as LaudoRobotResultStatus)) {
      throw new HttpError(400, 'Campo inválido: status');
    }

    const updated = await this.service.reportRobotResult({
      id,
      status: status as LaudoRobotResultStatus,
      message: (optionalString(body.message) ?? '').slice(0, 2000),
      result: parseResult(body.result),
      screenshotBase64: optionalString(body.screenshotBase64) ?? undefined,
    });
    sendJson(response, 200, { ok: true, status: updated.status });
  }

  private async handleSite(request: IncomingMessage, requestUrl: URL, response: ServerResponse): Promise<void> {
    const method = request.method ?? 'GET';
    const { pathname } = requestUrl;

    if (pathname === CARTORIOS_ROUTE && method === 'GET') {
      await this.requireAccess(requiredParam(requestUrl, 'userId'));
      const lookup = await this.service.cartorios(requiredParam(requestUrl, 'uf'), requiredParam(requestUrl, 'municipio'));
      sendJson(response, 200, {
        ok: true,
        status: lookup.status,
        cartorios: lookup.cartorios,
        message: lookup.message,
        siopi: this.service.siopiStatus(),
      });
      return;
    }

    if (pathname === LIST_ROUTE && method === 'GET') {
      const user = await this.requireAccess(requiredParam(requestUrl, 'userId'));
      // Corretor vê só as consultas que ele pediu; admin vê todas.
      const items = await this.service.list(200, user.isAdmin ? undefined : user.id);
      sendJson(response, 200, {
        ok: true,
        items: items.map(serialize),
        siopi: this.service.siopiStatus(),
        // O site mostra o filtro "Pedida por" só para admin.
        isAdmin: user.isAdmin,
      });
      return;
    }

    if (pathname === LIST_ROUTE && method === 'POST') {
      const body = await this.readJsonBody(request);
      const admin = await this.requireAccess(requiredBodyString(body, 'userId'));
      const created = await this.service.create({
        matricula: requiredBodyString(body, 'matricula'),
        cartorio: requiredBodyString(body, 'cartorio'),
        uf: optionalString(body.uf),
        municipio: optionalString(body.municipio),
        cartorioNome: optionalString(body.cartorioNome),
        referencia: optionalString(body.referencia),
        userId: admin.id,
        userName: admin.name,
      });
      sendJson(response, 201, { ok: true, item: serialize(created) });
      return;
    }

    const attachmentMatch = pathname.match(ATTACHMENT_ROUTE);

    if (attachmentMatch && method === 'GET') {
      const user = await this.requireAccess(requiredParam(requestUrl, 'userId'));
      await this.requireOwnOrAdmin(user, attachmentMatch[1]);
      const { file, attachment } = await this.service.downloadAttachment(attachmentMatch[1], attachmentMatch[2]);
      response.writeHead(200, {
        'Content-Type': attachment.contentType,
        'Content-Length': file.length,
        'Content-Disposition': `inline; filename="${encodeURIComponent(attachment.filename)}"`,
      });
      response.end(file);
      return;
    }

    const [, id, action] = pathname.match(ITEM_ROUTE) ?? [];

    if (!id) {
      throw new HttpError(404, 'Rota não encontrada');
    }

    if (method === 'GET' && !action) {
      const user = await this.requireAccess(requiredParam(requestUrl, 'userId'));
      sendJson(response, 200, { ok: true, item: serialize(await this.requireOwnOrAdmin(user, id)) });
      return;
    }

    if (method !== 'POST' || !action) {
      throw new HttpError(405, 'Método não permitido');
    }

    const body = await this.readJsonBody(request);
    const admin = await this.requireAccess(requiredBodyString(body, 'userId'));
    await this.requireOwnOrAdmin(admin, id);
    let updated: LaudoConsultation;

    if (action === 'retry') {
      updated = await this.service.retry(id);
    } else if (action === 'comments') {
      updated = await this.service.addComment(
        id,
        { id: admin.id, name: admin.name, role: admin.isAdmin ? 'admin' : 'broker' },
        requiredBodyString(body, 'message'),
      );
    } else {
      const base64 = requiredBodyString(body, 'base64').replace(/^data:[^;]+;base64,/, '');
      updated = await this.service.addAttachment(id, {
        filename: requiredBodyString(body, 'filename'),
        contentType: optionalString(body.contentType) ?? 'application/octet-stream',
        file: Buffer.from(base64, 'base64'),
        uploadedBy: admin.name,
        source: 'user',
      });
    }

    sendJson(response, 200, { ok: true, item: serialize(updated) });
  }

  /** Corretor só mexe nas consultas que ele pediu (as outras "não existem" para ele). */
  private async requireOwnOrAdmin(user: { id: string; isAdmin: boolean }, id: string): Promise<LaudoConsultation> {
    const consultation = await this.service.get(id);

    if (!user.isAdmin && consultation.requestedBy !== user.id) {
      throw new HttpError(404, 'Consulta de laudo não encontrada');
    }

    return consultation;
  }

  /** Admin ou usuário liberado em Administração (permissão "Consulta de laudo"). */
  private async requireAccess(userId: string): Promise<{ id: string; name: string; isAdmin: boolean }> {
    const profile = await this.profileStore.getById(userId);

    if (!profile?.isActive || !(profile.isAdmin || profile.canConsultLaudo)) {
      throw new HttpError(403, 'Sem permissão para a consulta de laudo');
    }

    return { id: userId, name: profile.fullName || 'Usuário', isAdmin: profile.isAdmin };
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

export function serialize(item: LaudoConsultation) {
  return {
    id: item.id,
    matricula: item.matricula,
    cartorio: item.cartorio,
    uf: item.uf,
    municipio: item.municipio,
    cartorioNome: item.cartorioNome,
    referencia: item.referencia,
    status: item.status,
    statusLabel: LAUDO_STATUS_LABEL[item.status],
    resultMessage: item.resultMessage,
    result: item.result,
    comments: item.comments,
    // Sem o caminho no storage: o site baixa pela rota do anexo.
    attachments: item.attachments.map(({ storageLocation: _storageLocation, ...rest }) => rest),
    attempts: item.attempts,
    requestedByName: item.requestedByName,
    finishedAt: item.finishedAt,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

function parseResult(value: unknown): LaudoResult | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const source = value as JsonObject;
  const result = Object.fromEntries(
    RESULT_KEYS.map((key) => [key, optionalString(source[key])?.slice(0, 200) ?? null]),
  ) as unknown as LaudoResult;

  return RESULT_KEYS.some((key) => result[key]) ? result : null;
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

function requiredBodyString(body: JsonObject, key: string): string {
  const value = body[key];

  if (typeof value !== 'string' || !value.trim()) {
    throw new HttpError(400, `Campo obrigatório ausente: ${key}`);
  }

  return value.trim();
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
