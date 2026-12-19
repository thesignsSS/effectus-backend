import { createHmac, timingSafeEqual } from 'node:crypto';
import { IncomingMessage, ServerResponse } from 'node:http';
import type { CaixaRegistrationJob } from '../../domain/interfaces/caixa-registration-store.interface.js';
import {
  INCIDENT_STATUSES,
  IncidentStatus,
  IncidentStore,
  IncidentSuggestion,
  SystemIncident,
} from '../../domain/interfaces/incident-store.interface.js';
import { Logger } from '../../domain/interfaces/logger.interface.js';
import type { IncidentReflex } from '../../domain/interfaces/incident-reflex-store.interface.js';
import type { IncidentWeeklyReport } from '../../services/incident-weekly-report.service.js';
import { ProfileStore } from '../../domain/interfaces/profile-store.interface.js';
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

const LIST_ROUTE = '/api/incidents';
const SCAN_ROUTE = '/api/incidents/scan';
const REPORT_ROUTE = '/api/incidents/report';
const REFLEXES_ROUTE = '/api/incidents/reflexes';
const REFLEX_ITEM_ROUTE = /^\/api\/incidents\/reflexes\/([^/]+)$/;

/** Fase 4: reflexos aprendidos e relatório da semana. */
export interface IncidentLearning {
  reflexes: {
    list(): Promise<IncidentReflex[]>;
    setActive(id: string, active: boolean): Promise<IncidentReflex>;
    learnFrom(incident: SystemIncident): Promise<IncidentReflex | null>;
  };
  report: { build(days?: number): Promise<IncidentWeeklyReport> };
}
const STATUS_ROUTE = /^\/api\/incidents\/([^/]+)\/status$/;
const APPLY_ROUTE = /^\/api\/incidents\/([^/]+)\/apply$/;
const AGENT_LIST_ROUTE = '/api/incident-agent/incidents';
/** Para acompanhar a segurança (fase A): pedidos do site com/sem token do usuário. */
const AGENT_SECURITY_ROUTE = '/api/incident-agent/security';
/** Agente de segurança (fase 2): administradores atuais e achados do PC do escritório. */
const AGENT_SECURITY_ADMINS_ROUTE = '/api/incident-agent/security/admins';
const AGENT_SECURITY_FINDINGS_ROUTE = '/api/incident-agent/security/findings';

export type SecurityAgentTools = {
  listAdmins(): Promise<Array<{ id: string; name: string }>>;
  raiseFinding(input: { fingerprint: string; title: string; message: string; evidence?: Record<string, unknown> }): Promise<{ recorded: boolean; fresh: boolean }>;
};
const AGENT_ITEM_ROUTE = /^\/api\/incident-agent\/incidents\/([^/]+)\/(context|screenshot|diagnosis)$/;
/** O agente só marca como investigada ou com correção proposta; fechar é com o admin. */
const AGENT_STATUSES: IncidentStatus[] = ['investigada', 'correcao_proposta'];

/**
 * Chave do agente quando INCIDENT_AGENT_API_KEY não está configurada: derivada
 * da chave do robô, que o servidor e o PC do robô já têm. Não dá para voltar à
 * chave do robô a partir dela, e ela só lê falhas e grava diagnóstico.
 * O agente local (rafael-bot/agente-triagem/falhas.mjs) faz a mesma conta.
 */
export function deriveIncidentAgentKey(robotKey: string | undefined): string | undefined {
  return robotKey ? createHmac('sha256', robotKey).update('effectus-incident-agent').digest('base64url') : undefined;
}

/** O que o agente pode usar do cadastro CAIXA (só ler; aplicar sugestão é do admin). */
export interface IncidentCaixaAccess {
  getForProposal(proposalId: string): Promise<CaixaRegistrationJob | null>;
  getScreenshot(proposalId: string, consult?: boolean): Promise<Buffer | null>;
  updateData(input: {
    proposalId: string;
    data: Record<string, unknown>;
    sendToRobot: boolean;
    person?: number;
  }): Promise<CaixaRegistrationJob>;
}
const MAX_BODY_BYTES = 64 * 1024;

/**
 * Falhas do sistema (somente admin, chave do site):
 * - `GET /api/incidents?userId=&status=nova,investigada` — lista (mais recentes primeiro)
 * - `POST /api/incidents/:id/status` — { userId, status, diagnosis?, prUrl? }
 * - `POST /api/incidents/scan` — { userId }: o monitor olha agora
 * - `POST /api/incidents/:id/apply` — { userId }: aplica a sugestão do agente (só salva os dados)
 *
 * Agente de triagem (chave própria INCIDENT_AGENT_API_KEY, cabeçalho x-agent-key):
 * - `GET /api/incident-agent/incidents?status=nova`
 * - `GET /api/incident-agent/incidents/:id/context` — falha + pedido do robô
 * - `GET /api/incident-agent/incidents/:id/screenshot` — print do robô (PNG)
 * - `POST /api/incident-agent/incidents/:id/diagnosis` — { status, diagnosis, prUrl?, suggestion? }
 */
export class IncidentsHttpRoutes {
  constructor(
    private readonly store: IncidentStore,
    private readonly scan: () => Promise<{ fresh: number; errors: number; lastError?: string }>,
    private readonly profileStore: ProfileStore,
    private readonly logger: Logger,
    private readonly agent: {
      agentApiKey?: string;
      caixa?: IncidentCaixaAccess;
      /** Sino para os admins quando o agente propõe correção (PR ou sugestão). */
      notifyProposal?: (incident: SystemIncident) => Promise<unknown>;
    } = {},
    private readonly learning?: IncidentLearning,
  ) {}

  isSiteRoute(pathname: string): boolean {
    return (
      pathname === LIST_ROUTE ||
      pathname === SCAN_ROUTE ||
      pathname === REPORT_ROUTE ||
      pathname === REFLEXES_ROUTE ||
      REFLEX_ITEM_ROUTE.test(pathname) ||
      STATUS_ROUTE.test(pathname) ||
      APPLY_ROUTE.test(pathname)
    );
  }

  isAgentRoute(pathname: string): boolean {
    return (
      pathname === AGENT_LIST_ROUTE ||
      pathname === AGENT_SECURITY_ROUTE ||
      pathname === AGENT_SECURITY_ADMINS_ROUTE ||
      pathname === AGENT_SECURITY_FINDINGS_ROUTE ||
      AGENT_ITEM_ROUTE.test(pathname)
    );
  }

  /** Rotas do agente: autenticadas aqui pela chave própria (não é a chave do site). */
  /** Última vez que o agente de triagem falou com o servidor (memória; zera no deploy). */
  private lastAgentAt: string | null = null;
  private securityReport: (() => unknown) | null = null;

  /** Relatório de quem chamou o servidor com/sem token (CallerIdentityService.report). */
  setSecurityReport(provider: () => unknown): void {
    this.securityReport = provider;
  }

  private lastAgentAction: string | null = null;

  /** Para a sala dos agentes: o que o agente de triagem está fazendo. */
  async activity(): Promise<{
    open: number;
    fresh: number;
    proposed: number;
    lastAgentAt: string | null;
    lastAgentAction: string | null;
  }> {
    const all = await this.store.list({ statuses: ['nova', 'investigada', 'correcao_proposta'], limit: 200 });
    const items = all.filter((item) => item.kind !== 'seguranca');
    return {
      open: items.length,
      fresh: items.filter((item) => item.status === 'nova').length,
      proposed: items.filter((item) => item.status === 'correcao_proposta').length,
      lastAgentAt: this.lastAgentAt,
      lastAgentAction: this.lastAgentAction,
    };
  }

  private securityTools: SecurityAgentTools | null = null;
  private lastSecurityAgentAt: string | null = null;
  private lastSecurityAgentAction: string | null = null;

  /** Última passada do agente de segurança (memória; zera no deploy). */
  securityAgentLastSeen(): string | null {
    return this.lastSecurityAgentAt;
  }

  setSecurityTools(tools: SecurityAgentTools): void {
    this.securityTools = tools;
  }

  private securityWatchActivity: (() => { raised: number; lastRaisedAt: string | null; watching: boolean }) | null = null;

  setSecurityActivity(provider: () => { raised: number; lastRaisedAt: string | null; watching: boolean }): void {
    this.securityWatchActivity = provider;
  }

  /** Para a sala dos agentes: o agente de segurança (vigia do servidor + alertas abertos). */
  async securityActivity() {
    const open = (await this.store.list({ statuses: ['nova', 'investigada', 'correcao_proposta'], limit: 200 })).filter(
      (item) => item.kind === 'seguranca',
    );
    const report = this.securityReport?.() as { counts?: Record<string, number> } | null | undefined;
    return {
      open: open.length,
      fresh: open.filter((item) => item.status === 'nova').length,
      lastAlertAt: open.map((item) => item.lastSeenAt).sort().at(-1) ?? null,
      watching: this.securityWatchActivity?.().watching ?? false,
      tokens: report?.counts ?? null,
      lastAgentAt: this.lastSecurityAgentAt,
      lastAgentAction: this.lastSecurityAgentAction,
    };
  }

  async handleAgent(request: IncomingMessage, requestUrl: URL, response: ServerResponse): Promise<void> {
    await this.safely(requestUrl, response, async () => {
      if (!this.isAgentAuthorized(request)) {
        throw new HttpError(401, 'Não autorizado');
      }
      const action = requestUrl.pathname.endsWith('/diagnosis')
        ? 'escrevendo diagnóstico'
        : requestUrl.pathname === AGENT_SECURITY_FINDINGS_ROUTE
          ? 'anotando um achado'
          : requestUrl.pathname === AGENT_SECURITY_ADMINS_ROUTE
            ? 'conferindo os administradores'
            : requestUrl.pathname === AGENT_LIST_ROUTE
              ? 'olhando as falhas novas'
              : 'investigando uma falha';
      // Os dois agentes usam a mesma chave; o de segurança se apresenta (x-agent-name: seguranca).
      const name = request.headers['x-agent-name'];
      if ((Array.isArray(name) ? name[0] : name) === 'seguranca') {
        this.lastSecurityAgentAt = new Date().toISOString();
        this.lastSecurityAgentAction = action;
      } else {
        this.lastAgentAt = new Date().toISOString();
        this.lastAgentAction = action;
      }
      await this.agentRoute(request, requestUrl, response);
    });
  }

  async handle(request: IncomingMessage, requestUrl: URL, response: ServerResponse): Promise<void> {
    await this.safely(requestUrl, response, () => this.route(request, requestUrl, response));
  }

  private async safely(requestUrl: URL, response: ServerResponse, run: () => Promise<void>): Promise<void> {
    try {
      await run();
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
      const result = await this.scan();
      sendJson(response, 200, { ok: true, ...result });
      return;
    }

    if (method === 'GET' && pathname === REPORT_ROUTE) {
      await this.requireAdmin(requestUrl.searchParams.get('userId') ?? '');
      if (!this.learning) throw new HttpError(404, 'Relatório indisponível');
      const days = Math.min(90, Math.max(1, Number(requestUrl.searchParams.get('days')) || 7));
      sendJson(response, 200, { ok: true, report: await this.learning.report.build(days) });
      return;
    }

    if (method === 'GET' && pathname === REFLEXES_ROUTE) {
      await this.requireAdmin(requestUrl.searchParams.get('userId') ?? '');
      sendJson(response, 200, { ok: true, items: this.learning ? await this.learning.reflexes.list() : [] });
      return;
    }

    const reflexItem = pathname.match(REFLEX_ITEM_ROUTE);
    if (method === 'POST' && reflexItem) {
      const body = await readJsonBody(request);
      await this.requireAdmin(stringField(body, 'userId'));
      if (!this.learning) throw new HttpError(404, 'Reflexos indisponíveis');
      if (typeof body.active !== 'boolean') throw new HttpError(400, 'Campo inválido: active');
      const item = await this.learning.reflexes.setActive(decodeURIComponent(reflexItem[1]), body.active);
      sendJson(response, 200, { ok: true, item });
      return;
    }

    const apply = pathname.match(APPLY_ROUTE);
    if (method === 'POST' && apply) {
      const body = await readJsonBody(request);
      const admin = await this.requireAdmin(stringField(body, 'userId'));
      const incident = await this.requireIncident(decodeURIComponent(apply[1]));

      if (!incident.suggestion || !incident.proposalId || !this.agent.caixa) {
        throw new HttpError(400, 'Esta falha não tem sugestão para aplicar');
      }

      // Só salva: quem manda ao robô é o admin, pela proposta.
      await this.agent.caixa.updateData({
        proposalId: incident.proposalId,
        data: incident.suggestion.fields,
        sendToRobot: false,
        person: incident.suggestion.person,
      });
      const updated = await this.store.update(incident.id, {
        status: 'resolvida',
        resolvedBy: admin,
        diagnosis: [incident.diagnosis, 'Sugestão aplicada pelo escritório.'].filter(Boolean).join('\n'),
      });
      sendJson(response, 200, { ok: true, item: serialize(updated) });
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
      // Ignorada: 3 iguais ignoradas viram reflexo (falha aqui não atrapalha o escritório).
      const reflex = this.learning
        ? await this.learning.reflexes.learnFrom(updated).catch((error: unknown) => {
            this.logger.warn('Falhas: não consegui aprender o reflexo', { error: String(error) });
            return null;
          })
        : null;
      sendJson(response, 200, { ok: true, item: serialize(updated), reflex });
      return;
    }

    throw new HttpError(405, 'Método não suportado');
  }

  private async agentRoute(request: IncomingMessage, requestUrl: URL, response: ServerResponse): Promise<void> {
    const method = request.method ?? 'GET';
    const { pathname } = requestUrl;

    if (method === 'GET' && pathname === AGENT_SECURITY_ADMINS_ROUTE) {
      if (!this.securityTools) throw new HttpError(503, 'Vigia de segurança desligado');
      sendJson(response, 200, { ok: true, admins: await this.securityTools.listAdmins() });
      return;
    }

    if (method === 'POST' && pathname === AGENT_SECURITY_FINDINGS_ROUTE) {
      if (!this.securityTools) throw new HttpError(503, 'Vigia de segurança desligado');
      const body = await readJsonBody(request);
      const fingerprint = stringField(body, 'fingerprint').trim();
      const title = stringField(body, 'title').trim();
      const message = stringField(body, 'message').trim();
      if (!fingerprint || !title || !message) {
        throw new HttpError(400, 'Campos obrigatórios: fingerprint, title, message');
      }
      const evidence = body.evidence && typeof body.evidence === 'object' && !Array.isArray(body.evidence)
        ? (body.evidence as Record<string, unknown>)
        : {};
      sendJson(response, 200, { ok: true, ...(await this.securityTools.raiseFinding({ fingerprint, title, message, evidence })) });
      return;
    }

    if (method === 'GET' && pathname === AGENT_SECURITY_ROUTE) {
      sendJson(response, 200, { ok: true, report: this.securityReport?.() ?? null });
      return;
    }

    if (method === 'GET' && pathname === AGENT_LIST_ROUTE) {
      const statuses = (requestUrl.searchParams.get('status') ?? 'nova')
        .split(',')
        .map((item) => item.trim())
        .filter((item): item is IncidentStatus => (INCIDENT_STATUSES as readonly string[]).includes(item));
      // Alertas de segurança são do agente de segurança (?kind=seguranca); o de triagem não os vê.
      const onlySecurity = requestUrl.searchParams.get('kind') === 'seguranca';
      const items = (await this.store.list({ statuses, limit: 100 })).filter(
        (item) => (item.kind === 'seguranca') === onlySecurity,
      );
      sendJson(response, 200, { ok: true, items: items.map(serialize) });
      return;
    }

    const [, rawId, action] = pathname.match(AGENT_ITEM_ROUTE) ?? [];
    const incident = await this.requireIncident(decodeURIComponent(rawId ?? ''));

    if (method === 'GET' && action === 'context') {
      const job = incident.proposalId && this.agent.caixa ? await this.agent.caixa.getForProposal(incident.proposalId) : null;
      sendJson(response, 200, { ok: true, incident: serialize(incident), job: job ? agentJobView(job) : null });
      return;
    }

    if (method === 'GET' && action === 'screenshot') {
      const image = incident.proposalId && this.agent.caixa ? await this.agent.caixa.getScreenshot(incident.proposalId) : null;
      if (!image) {
        throw new HttpError(404, 'Print não encontrado');
      }
      response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': image.length });
      response.end(image);
      return;
    }

    if (method === 'POST' && action === 'diagnosis') {
      const body = await readJsonBody(request);
      const status = stringField(body, 'status') as IncidentStatus;

      if (!AGENT_STATUSES.includes(status)) {
        throw new HttpError(400, 'Campo inválido: status (investigada ou correcao_proposta)');
      }

      const updated = await this.store.update(incident.id, {
        status,
        diagnosis: stringField(body, 'diagnosis').slice(0, 8000),
        ...(typeof body.prUrl === 'string' && /^https:\/\/github\.com\//.test(body.prUrl.trim())
          ? { prUrl: body.prUrl.trim().slice(0, 500) }
          : {}),
        ...(body.suggestion !== undefined ? { suggestion: parseSuggestion(body.suggestion) } : {}),
      });
      if (status === 'correcao_proposta' && incident.status !== 'correcao_proposta' && this.agent.notifyProposal) {
        await this.agent.notifyProposal(updated).catch((error: unknown) =>
          this.logger.warn('Falhas: aviso da correção proposta não foi enviado', { error: String(error) }),
        );
      }
      sendJson(response, 200, { ok: true, item: serialize(updated) });
      return;
    }

    throw new HttpError(405, 'Método não suportado');
  }

  private async requireIncident(id: string): Promise<SystemIncident> {
    const incident = id ? await this.store.getById(id) : null;
    if (!incident) {
      throw new HttpError(404, 'Falha não encontrada');
    }
    return incident;
  }

  private isAgentAuthorized(request: IncomingMessage): boolean {
    const key = this.agent.agentApiKey;
    if (!key) {
      this.logger.error('INCIDENT_AGENT_API_KEY não configurada; rotas do agente recusadas');
      return false;
    }
    const header = request.headers['x-agent-key'];
    const token = (Array.isArray(header) ? header[0] : header) ?? '';
    const a = Buffer.from(token);
    const b = Buffer.from(key);
    return a.length === b.length && timingSafeEqual(a, b);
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
    suggestion: incident.suggestion,
    resolvedAt: incident.resolvedAt,
  };
}

/** O que o agente precisa do pedido do robô para investigar. */
function agentJobView(job: CaixaRegistrationJob) {
  return {
    status: job.status,
    resultMessage: job.resultMessage,
    principalResultMessage: job.principalResultMessage,
    extractionEngine: job.extractionEngine,
    attempts: job.attempts,
    missingFields: job.missingFields,
    documentIssues: job.documentIssues ?? [],
    documentKinds: job.documentKinds ?? {},
    registrationData: job.registrationData,
    people: job.people.map((person) => ({
      role: person.role,
      registrationData: person.registrationData,
      missingFields: person.missingFields,
      resultMessage: person.resultMessage,
      completed: person.completed,
    })),
    currentPerson: job.currentPerson,
    caixaConsult: job.caixaConsult
      ? { status: job.caixaConsult.status, result: job.caixaConsult.result, message: job.caixaConsult.message, snapshot: job.caixaConsult.snapshot }
      : null,
    hasScreenshot: Boolean(job.screenshotPath),
    updatedAt: job.updatedAt,
  };
}

function parseSuggestion(value: unknown): IncidentSuggestion | null {
  if (value === null) return null;
  const raw = value as { person?: unknown; fields?: unknown; reason?: unknown };
  const fields =
    raw && typeof raw.fields === 'object' && raw.fields && !Array.isArray(raw.fields)
      ? Object.fromEntries(
          Object.entries(raw.fields as Record<string, unknown>)
            .filter(([, item]) => typeof item === 'string')
            .slice(0, 40)
            .map(([key, item]) => [key.slice(0, 80), String(item).slice(0, 500)]),
        )
      : {};

  if (Object.keys(fields).length === 0 || typeof raw.reason !== 'string' || !raw.reason.trim()) {
    throw new HttpError(400, 'Campo inválido: suggestion ({ person, fields, reason })');
  }

  const person = Number.isInteger(raw.person) && (raw.person as number) >= 0 ? (raw.person as number) : 0;
  return { person, fields, reason: raw.reason.trim().slice(0, 2000) };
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
    assertBodyIdentity(request, parsed);
    return parsed as JsonObject;
  } catch (error) {
    if (error instanceof IdentityMismatchError) throw new HttpError(403, error.message);
    throw new HttpError(400, 'JSON inválido');
  }
}
