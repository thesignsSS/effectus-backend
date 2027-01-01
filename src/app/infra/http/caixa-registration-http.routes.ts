import { CAIXA_FIELD_OPTIONS, CAIXA_OCCUPATION_OPTIONS } from '../../domain/constants/caixa-consistency.js';
import { incomeChecksForPeople } from '../../domain/constants/caixa-income-checks.js';
import type { AssistantActivity } from '../../services/effectus-assistant.service.js';
import { IncomingMessage, ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import {
  CAIXA_CONSULT_RESULT_STATUSES,
  CAIXA_ROBOT_RESULT_STATUSES,
  CaixaConsultResultStatus,
  CaixaRegistrationJob,
  CaixaRobotResultStatus,
  CaixaRobotState,
} from '../../domain/interfaces/caixa-registration-store.interface.js';
import { Logger } from '../../domain/interfaces/logger.interface.js';
import { ProfileStore } from '../../domain/interfaces/profile-store.interface.js';
import { ProposalStore } from '../../domain/interfaces/proposal-store.interface.js';
import {
  CaixaRegistrationService,
  caixaPersonLabel,
  caixaRobotView,
  caixaStatusLabel,
} from '../../services/caixa-registration.service.js';
import { parseLiveInput } from '../../services/caixa-robot-live.service.js';
import { CaixaRobotMachinesService, robotIdentity, type RobotIdentity } from '../../services/caixa-robot-machines.service.js';
import type { CaixaRobotAccessService } from '../../services/caixa-robot-access.service.js';
import type { EmailSyncActivity } from '../../services/proposal-email-reply-sync.service.js';
import type { ItbiFolderHttpRoutes } from './itbi-folder-http.routes.js';
import type { ItbiService } from '../../services/itbi.service.js';
import type { IncidentsHttpRoutes } from './incidents-http.routes.js';
import type { LaudoConsultationHttpRoutes } from './laudo-consultation-http.routes.js';
import type { MarketingHttpRoutes } from './marketing-http.routes.js';
import type { ProposalControlHttpRoutes } from './proposal-control-http.routes.js';
import type { NormativosHttpRoutes } from './normativos-http.routes.js';
import type { OfficeStats } from '../supabase/supabase-office-stats.store.js';
import { assertBodyIdentity, IdentityMismatchError } from './caller-identity.js';

export interface CaixaRegistrationRoutesConfig {
  /** Chave própria do robô (CAIXA_ROBOT_API_KEY); não é a chave do site. */
  robotApiKey?: string;
  maxBodyBytes: number;
}

type JsonObject = Record<string, unknown>;

class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

const PROPOSAL_ROUTE = /^\/api\/proposals\/([^/]+)\/caixa-registration(?:\/(reextract|reviewed|retry|screenshot|remove-person|itbi|consult|income-validation))?$/;
const ROBOT_RESULT_ROUTE = /^\/api\/caixa-robot\/jobs\/([^/]+)\/result$/;
const ROBOT_CONSULT_RESULT_ROUTE = /^\/api\/caixa-robot\/consult\/([^/]+)\/result$/;
const LAUDO_CLAIM_ROUTES = ['/api/caixa-robot/laudo/claim', '/api/caixa-robot/laudo/cartorios/claim'];
/** Fora de /api/caixa-robot/ de propósito: é do site e exige o token do usuário. */
const MACHINE_ROUTE = /^\/api\/caixa-machines\/(select|rename|revoke)$/;
const MACHINE_CREATE_ROUTE = '/api/caixa-machines/create';
/** Usada só pelo instalador: troca o código pela chave do computador. */
const INSTALL_ROUTE = '/api/caixa-robot/install';
const INSTALL_MAX_BYTES = 4 * 1024;
const ROBOT_STATES: CaixaRobotState[] = ['ready', 'busy', 'logged_out'];

/**
 * Rotas do cadastro automático no CAIXA Aqui.
 *
 * - `/api/caixa-robot/heartbeat|claim|jobs/:id/result`: usadas só pelo robô,
 *   autenticadas com a chave do computador ou com `CAIXA_ROBOT_API_KEY`.
 * - `/api/proposals/:id/caixa-registration…`, `/api/caixa-registrations/statuses`
 *   e `/api/caixa-robot/status`: usadas pelo site, com a chave normal do site.
 */
export class CaixaRegistrationHttpRoutes {
  constructor(
    private readonly config: CaixaRegistrationRoutesConfig,
    private readonly service: CaixaRegistrationService,
    private readonly profileStore: ProfileStore,
    private readonly proposalStore: ProposalStore,
    private readonly logger: Logger,
    private readonly machines: CaixaRobotMachinesService = new CaixaRobotMachinesService(null, logger),
  ) {}

  private emailActivity?: () => EmailSyncActivity;

  private officeStats?: () => Promise<OfficeStats>;

  private itbi?: Pick<ItbiService, 'getForProposal'>;

  private laudo?: LaudoConsultationHttpRoutes;

  private marketing?: MarketingHttpRoutes;

  private proposalControl?: ProposalControlHttpRoutes;

  private itbiFolder?: ItbiFolderHttpRoutes;

  private normativos?: NormativosHttpRoutes;

  private access?: CaixaRobotAccessService;

  private onInstalled?: (name: string) => Promise<unknown>;

  /** Chave própria de cada computador e instalador pelo site. */
  setRobotAccess(service: CaixaRobotAccessService, onInstalled: (name: string) => Promise<unknown>): void {
    this.access = service;
    this.onInstalled = onInstalled;
  }

  private incidents?: IncidentsHttpRoutes;

  /** Falhas do sistema (fase 1 do agente de triagem): mesma chave do site destas rotas. */
  setIncidents(routes: IncidentsHttpRoutes): void {
    this.incidents = routes;
  }

  /** Normativos da Caixa (RAG do assistente): mesma chave do site destas rotas. */
  setNormativos(routes: NormativosHttpRoutes): void {
    this.normativos = routes;
  }

  /** Marketing (imóveis para anúncios): mesma chave do site destas rotas. */
  setMarketing(routes: MarketingHttpRoutes): void {
    this.marketing = routes;
  }

  /** Controle de clientes e de usados (só admin): mesma chave do site destas rotas. */
  setProposalControl(routes: ProposalControlHttpRoutes): void {
    this.proposalControl = routes;
  }

  /** Pasta do ITBI (só admin): mesma chave do site destas rotas. */
  setItbiFolder(routes: ItbiFolderHttpRoutes): void {
    this.itbiFolder = routes;
  }

  /** Consulta de laudo no SIOPI: mesmas chaves (robô e site) destas rotas. */
  setLaudo(routes: LaudoConsultationHttpRoutes): void {
    this.laudo = routes;
  }

  /** Dados do requerimento de ITBI (espelho da proposta + Cadastro CAIXA). */
  setItbi(service: Pick<ItbiService, 'getForProposal'>): void {
    this.itbi = service;
  }

  /** Movimento do escritório, para o papo dos agentes na copa. */
  setOfficeStats(provider: () => Promise<OfficeStats>): void {
    this.officeStats = provider;
  }

  /** Leitor de e-mails, para aparecer na sala dos agentes. */
  private assistantActivity?: () => AssistantActivity;

  /** Assistente virtual do site, para a sala dos agentes. */
  setAssistantActivity(provider: () => AssistantActivity): void {
    this.assistantActivity = provider;
  }

  setEmailActivity(provider: () => EmailSyncActivity): void {
    this.emailActivity = provider;
  }

  /** Devolve `true` quando a rota é desta área (respondida ou recusada). */
  async handle(
    request: IncomingMessage,
    requestUrl: URL,
    response: ServerResponse,
    isSiteAuthorized: () => boolean,
  ): Promise<boolean> {
    const { pathname } = requestUrl;
    const method = request.method ?? 'GET';

    // Agente de triagem: chave própria, conferida pelas rotas das falhas.
    if (this.incidents?.isAgentRoute(pathname)) {
      await this.incidents.handleAgent(request, requestUrl, response);
      return true;
    }

    if (this.incidents?.isSiteRoute(pathname)) {
      if (!isSiteAuthorized()) {
        sendJson(response, 401, { ok: false, error: 'Não autorizado' });
        return true;
      }

      await this.incidents.handle(request, requestUrl, response);
      return true;
    }

    if (this.normativos?.isSiteRoute(pathname)) {
      if (!isSiteAuthorized()) {
        sendJson(response, 401, { ok: false, error: 'Não autorizado' });
        return true;
      }

      await this.normativos.handle(request, requestUrl, response);
      return true;
    }

    if (this.proposalControl?.isSiteRoute(pathname)) {
      if (!isSiteAuthorized()) {
        sendJson(response, 401, { ok: false, error: 'Não autorizado' });
        return true;
      }

      await this.proposalControl.handle(request, requestUrl, response);
      return true;
    }

    if (this.itbiFolder?.isSiteRoute(pathname)) {
      if (!isSiteAuthorized()) {
        sendJson(response, 401, { ok: false, error: 'Não autorizado' });
        return true;
      }

      await this.itbiFolder.handle(request, requestUrl, response);
      return true;
    }

    if (this.marketing?.isSiteRoute(pathname)) {
      if (!isSiteAuthorized()) {
        sendJson(response, 401, { ok: false, error: 'Não autorizado' });
        return true;
      }

      await this.marketing.handle(request, requestUrl, response);
      return true;
    }

    if (this.laudo && (this.laudo.isRobotRoute(method, pathname) || this.laudo.isSiteRoute(pathname))) {
      const asRobot = this.laudo.isRobotRoute(method, pathname);

      const robot = asRobot ? await this.identifyRobot(request) : null;

      if (asRobot ? !robot?.machine : !isSiteAuthorized()) {
        sendJson(response, 401, { ok: false, error: 'Não autorizado' });
        return true;
      }

      if (robot?.machine) {
        const { machine } = robot;
        await this.machines.seen(machine);

        // SIOPI: só o computador escolhido recebe consultas.
        if (LAUDO_CLAIM_ROUTES.includes(pathname) && !this.machines.mayWork(machine.id)) {
          sendJson(response, 200, { ok: true, job: null, lookup: null });
          return true;
        }
      }

      await this.laudo.handle(request, requestUrl, response, asRobot);
      return true;
    }

    const isRobotRoute =
      (method === 'POST' &&
        (pathname === '/api/caixa-robot/heartbeat' ||
          pathname === '/api/caixa-robot/claim' ||
          pathname === '/api/caixa-robot/live/sync')) ||
      (method === 'POST' && (pathname === '/api/caixa-robot/consult/claim' || ROBOT_CONSULT_RESULT_ROUTE.test(pathname))) ||
      (method === 'POST' && ROBOT_RESULT_ROUTE.test(pathname));
    const isInstallRoute = method === 'POST' && pathname === INSTALL_ROUTE;
    const isSiteRoute =
      PROPOSAL_ROUTE.test(pathname) ||
      (method === 'GET' && pathname === '/api/caixa-robot/status') ||
      (method === 'GET' && pathname === '/api/caixa-robot/live') ||
      (method === 'POST' && pathname === '/api/caixa-robot/live/input') ||
      (method === 'POST' && (pathname === MACHINE_CREATE_ROUTE || MACHINE_ROUTE.test(pathname))) ||
      (method === 'GET' && pathname === '/api/caixa-registrations/statuses') ||
      (method === 'GET' && pathname === '/api/agents/activity') ||
      (method === 'GET' && pathname === '/api/caixa-registrations/summary');

    if (!isRobotRoute && !isSiteRoute && !isInstallRoute) {
      return false;
    }

    try {
      if (isRobotRoute) {
        const robot = await this.identifyRobot(request);

        // Acesso cancelado: a resposta "fora de uso" faz o robô fechar a sessão da Caixa.
        if (robot.revoked && pathname === '/api/caixa-robot/live/sync') {
          sendJson(response, 200, { ok: true, active: false, viewerActive: false, commands: [] });
          return true;
        }

        if (!robot.machine) {
          throw new HttpError(401, 'Não autorizado');
        }

        await this.handleRobotRoute(request, requestUrl, response, robot.machine);
        return true;
      }

      if (isInstallRoute) {
        await this.handleInstall(request, response);
        return true;
      }

      if (!isSiteAuthorized()) {
        throw new HttpError(401, 'Não autorizado');
      }

      await this.handleSiteRoute(request, requestUrl, response);
    } catch (error) {
      const statusCode = error instanceof HttpError ? error.statusCode : statusFromMessage(error);
      const message = error instanceof Error ? error.message : String(error);

      if (statusCode >= 500) {
        this.logger.error('Cadastro CAIXA: erro na rota', { pathname, error: message });
      }

      sendJson(response, statusCode, { ok: false, error: message });
    }

    return true;
  }

  // ---- Robô -------------------------------------------------------------

  private async handleRobotRoute(
    request: IncomingMessage,
    requestUrl: URL,
    response: ServerResponse,
    machine: RobotIdentity,
  ): Promise<void> {
    const body = await this.readJsonBody(request);
    await this.machines.seen(machine);

    if (requestUrl.pathname === '/api/caixa-robot/live/sync') {
      const frame = body.frame as JsonObject | null | undefined;
      const result = this.machines.sync(machine.id, {
        frame:
          frame && typeof frame.image === 'string' && typeof frame.width === 'number' && typeof frame.height === 'number'
            ? { image: frame.image, width: frame.width, height: frame.height }
            : null,
        operator: optionalString(body.operator),
        busy: body.busy === true,
        released: body.released === true,
      });
      sendJson(response, 200, { ok: true, ...result });
      return;
    }

    if (requestUrl.pathname === '/api/caixa-robot/heartbeat') {
      const state = body.state;

      if (typeof state !== 'string' || !ROBOT_STATES.includes(state as CaixaRobotState)) {
        throw new HttpError(400, 'Campo inválido: state');
      }

      const message = optionalString(body.message);
      const robotVersion = optionalString(body.robotVersion);
      this.machines.heartbeat(machine.id, { state: state as CaixaRobotState, message, version: robotVersion });

      // Computador em espera: não muda a situação do robô nem avisa "sessão caiu".
      if (!this.machines.isActive(machine.id)) {
        sendJson(response, 200, { ok: true, status: null });
        return;
      }

      const status = await this.service.robotHeartbeat({ state: state as CaixaRobotState, message, robotVersion });
      sendJson(response, 200, { ok: true, status });
      return;
    }

    if (requestUrl.pathname === '/api/caixa-robot/claim') {
      const job = this.machines.mayWork(machine.id) ? await this.service.claimNextForRobot() : null;
      sendJson(response, 200, {
        ok: true,
        // Com cônjuge / 2º proponente, vai a pessoa da vez (o principal primeiro).
        job: job ? caixaRobotView(job) : null,
      });
      return;
    }

    // Consulta no CAIXA Aqui (só leitura), pedida no site.
    if (requestUrl.pathname === '/api/caixa-robot/consult/claim') {
      const job = this.machines.mayWork(machine.id) ? await this.service.claimConsultForRobot() : null;
      sendJson(response, 200, { ok: true, job });
      return;
    }

    const consultId = requestUrl.pathname.match(ROBOT_CONSULT_RESULT_ROUTE)?.[1];

    if (consultId) {
      const consultStatus = body.status;

      if (
        typeof consultStatus !== 'string' ||
        !CAIXA_CONSULT_RESULT_STATUSES.includes(consultStatus as CaixaConsultResultStatus)
      ) {
        throw new HttpError(400, 'Campo inválido: status');
      }

      await this.service.reportConsultResult({
        jobId: consultId,
        status: consultStatus as CaixaConsultResultStatus,
        message: optionalString(body.message) ?? '',
        snapshot: body.snapshot,
        screenshotBase64: optionalString(body.screenshotBase64) ?? undefined,
      });
      sendJson(response, 200, { ok: true });
      return;
    }

    const jobId = requestUrl.pathname.match(ROBOT_RESULT_ROUTE)?.[1] ?? '';
    const status = body.status;

    if (
      typeof status !== 'string' ||
      !CAIXA_ROBOT_RESULT_STATUSES.includes(status as CaixaRobotResultStatus)
    ) {
      throw new HttpError(400, 'Campo inválido: status');
    }

    const job = await this.service.reportRobotResult({
      jobId,
      status: status as CaixaRobotResultStatus,
      message: optionalString(body.message) ?? '',
      screenshotBase64: optionalString(body.screenshotBase64) ?? undefined,
    });
    sendJson(response, 200, { ok: true, status: job.status });
  }

  // ---- Site -------------------------------------------------------------

  private async handleSiteRoute(
    request: IncomingMessage,
    requestUrl: URL,
    response: ServerResponse,
  ): Promise<void> {
    const method = request.method ?? 'GET';
    const { pathname } = requestUrl;

    if (pathname === '/api/caixa-registrations/summary') {
      // Resumo da semana: motivos mais comuns de parada do cadastro. Somente admin.
      await this.requireAdmin(requiredParam(requestUrl, 'userId'));
      const days = Number(requestUrl.searchParams.get('days') ?? 7);
      sendJson(response, 200, {
        ok: true,
        summary: await this.service.getWeeklySummary(Number.isFinite(days) ? days : 7),
      });
      return;
    }

    if (pathname === '/api/agents/activity') {
      // Sala dos agentes: o que cada agente está fazendo agora. Somente admin.
      await this.requireAdmin(requiredParam(requestUrl, 'userId'));
      const activity = await this.service.getAgentActivity();
      const office = await (this.officeStats?.() ?? Promise.resolve(null)).catch((error: unknown) => {
        this.logger.warn('Movimento do escritório indisponível para a sala dos agentes', {
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      });
      const triage = await (this.incidents?.activity() ?? Promise.resolve(null)).catch(() => null);
      const security = await (this.incidents?.securityActivity() ?? Promise.resolve(null)).catch(() => null);
      sendJson(response, 200, {
        ok: true,
        activity: {
          ...activity,
          email: this.emailActivity?.() ?? null,
          office,
          triage,
          assistant: this.assistantActivity?.() ?? null,
          security,
        },
      });
      return;
    }

    if (pathname === '/api/caixa-robot/status') {
      await this.requireAdmin(requiredParam(requestUrl, 'userId'));
      const robot = await this.service.getRobotStatusForSite();
      sendJson(response, 200, { ok: true, robot: { ...robot, operator: this.machines.currentOperator } });
      return;
    }

    // Instalador para um computador novo. Somente admin.
    if (pathname === MACHINE_CREATE_ROUTE) {
      const body = await this.readJsonBody(request);
      const adminId = await this.requireAdmin(requiredBodyString(body, 'userId'));
      const access = this.requireAccess();
      let name: string;

      try {
        name = await this.machines.nameForNew(requiredBodyString(body, 'name'));
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        if (/inválid/.test(message)) throw new HttpError(409, message);
        throw error;
      }

      const installer = await access.createInstaller(name, adminId);
      sendJson(response, 200, {
        ok: true,
        name,
        expiresAt: installer.expiresAt,
        file: installer.content.toString('base64'),
      });
      return;
    }

    // Escolher em qual computador o robô trabalha, dar um nome a ele ou cancelar o acesso. Somente admin.
    const machineAction = pathname.match(MACHINE_ROUTE)?.[1];

    if (machineAction) {
      const body = await this.readJsonBody(request);
      const adminId = await this.requireAdmin(requiredBodyString(body, 'userId'));
      const id = requiredBodyString(body, 'machine');

      try {
        if (machineAction === 'rename') {
          await this.machines.rename(id, requiredBodyString(body, 'name'));
        } else if (machineAction === 'revoke') {
          // Primeiro a chave: se o resto falhar, o computador já não entra.
          await this.requireAccess().revoke(id);
          await this.machines.forget(id);
        } else {
          const chosen = await this.machines.select(id);

          if (chosen) {
            this.logger.info('Robô CAIXA: computador escolhido pelo site', { computador: chosen.name, adminId });
            await this.service.adoptRobotStatus({ state: chosen.state, message: chosen.message, robotVersion: chosen.version });
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        if (/inválid|desligado/.test(message)) throw new HttpError(409, message);
        throw error;
      }

      sendJson(response, 200, { ok: true, live: await this.liveView() });
      return;
    }

    // Tela ao vivo do robô (entrar no CAIXA Aqui pelo site). Somente admin.
    if (pathname === '/api/caixa-robot/live') {
      await this.requireAdmin(requiredParam(requestUrl, 'userId'));
      sendJson(response, 200, { ok: true, live: await this.liveView() });
      return;
    }

    if (pathname === '/api/caixa-robot/live/input') {
      const body = await this.readJsonBody(request);
      await this.requireAdmin(requiredBodyString(body, 'userId'));
      // Não registra o comando no log: pode ser a senha do operador.
      let input;

      try {
        input = parseLiveInput(body.input);
      } catch (error) {
        throw new HttpError(400, error instanceof Error ? error.message : 'Comando inválido');
      }

      try {
        this.machines.queue(input, optionalString(body.machine));
      } catch (error) {
        throw new HttpError(409, error instanceof Error ? error.message : 'Robô indisponível');
      }
      sendJson(response, 200, { ok: true });
      return;
    }

    if (pathname === '/api/caixa-registrations/statuses') {
      // Selo do quadro: só a situação, sem dados pessoais. Somente admin.
      await this.requireAdmin(requiredParam(requestUrl, 'userId'));
      const proposalIds = (requestUrl.searchParams.get('proposalIds') ?? '')
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
        .slice(0, 500);
      const items = await this.service.listStatuses(proposalIds);
      sendJson(response, 200, {
        ok: true,
        items: items.map((item) => ({ ...item, statusLabel: caixaStatusLabel(item.status) })),
      });
      return;
    }

    const [, proposalId, action] = pathname.match(PROPOSAL_ROUTE) ?? [];

    if (method === 'GET' && !action) {
      const userId = requiredParam(requestUrl, 'brokerUserId');
      const isAdmin = await this.canSeeProposal(userId, proposalId);
      const job = await this.service.getForProposal(proposalId);
      sendJson(response, 200, {
        ok: true,
        enabled: this.service.enabled,
        registration: job ? serializeJob(job, isAdmin) : null,
        // Etapa 4 dos normativos: o que conferir na validação de renda (com a referência do item).
        incomeChecks: job
          ? incomeChecksForPeople([
              { person: caixaPersonLabel(job, 0), data: job.registrationData },
              ...job.people.map((entry, index) => ({ person: caixaPersonLabel(job, index + 1), data: entry.registrationData })),
            ])
          : [],
        // Listas do CAIXA Aqui para o site sugerir nos campos (só admin edita o cadastro).
        options: isAdmin ? { fields: CAIXA_FIELD_OPTIONS, occupationByType: CAIXA_OCCUPATION_OPTIONS } : null,
      });
      return;
    }

    if (method === 'POST' && action === 'income-validation') {
      // Abriu a validação (admin ou corretor da proposta): o servidor completa o que estiver vazio.
      const userId = requiredParam(requestUrl, 'brokerUserId');
      await this.canSeeProposal(userId, proposalId);
      const filling = await this.service.startIncomeValidationPrefill({ proposalId, userId });
      sendJson(response, 200, { ok: true, filling });
      return;
    }

    if (method === 'GET' && action === 'income-validation') {
      // Validação de renda (admin ou corretor da proposta): tipo de renda e onde vai cada documento.
      const userId = requiredParam(requestUrl, 'brokerUserId');
      await this.canSeeProposal(userId, proposalId);
      const suggestion = await this.service.getIncomeValidationSuggestion({ proposalId, userId });
      sendJson(response, 200, { ok: true, ...suggestion });
      return;
    }

    if (method === 'GET' && action === 'itbi') {
      const adminUserId = await this.requireAdmin(requiredParam(requestUrl, 'brokerUserId'));

      if (!this.itbi) {
        throw new HttpError(503, 'Requerimento de ITBI indisponível');
      }

      const itbi = await this.itbi.getForProposal({ proposalId, adminUserId });
      sendJson(response, 200, { ok: true, ...itbi });
      return;
    }

    if (method === 'GET' && action === 'screenshot') {
      await this.requireAdmin(requiredParam(requestUrl, 'brokerUserId'));
      const screenshot = await this.service.getScreenshot(proposalId, requestUrl.searchParams.get('consulta') === '1');

      if (!screenshot) {
        throw new HttpError(404, 'Print não encontrado');
      }

      response.writeHead(200, {
        'Content-Type': 'image/png',
        'Cache-Control': 'private, max-age=60',
      });
      response.end(screenshot);
      return;
    }

    const body = await this.readJsonBody(request);
    const adminUserId = await this.requireAdmin(requiredBodyString(body, 'brokerUserId'));

    if (method === 'PATCH' && !action) {
      const data = body.data;

      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new HttpError(400, 'Campo obrigatório ausente: data');
      }

      const job = await this.service.updateData({
        proposalId,
        data: data as JsonObject,
        sendToRobot: body.sendToRobot === true,
        person: typeof body.person === 'number' ? body.person : 0,
      });
      sendJson(response, 200, { ok: true, registration: serializeJob(job, true) });
      return;
    }

    if (method === 'POST' && action === 'reextract') {
      const job = await this.service.reextract({ proposalId, adminUserId });
      sendJson(response, 200, { ok: true, registration: serializeJob(job, true) });
      return;
    }

    if (method === 'POST' && action === 'remove-person') {
      if (typeof body.person !== 'number') {
        throw new HttpError(400, 'Campo obrigatório ausente: person');
      }

      const job = await this.service.removePerson({ proposalId, person: body.person });
      sendJson(response, 200, { ok: true, registration: serializeJob(job, true) });
      return;
    }

    if (method === 'POST' && action === 'consult') {
      const job = await this.service.requestConsult({ proposalId, adminUserId });
      sendJson(response, 200, { ok: true, registration: serializeJob(job, true) });
      return;
    }

    if (method === 'POST' && action === 'retry') {
      const job = await this.service.retry({ proposalId, adminUserId });
      sendJson(response, 200, { ok: true, registration: serializeJob(job, true) });
      return;
    }

    if (method === 'POST' && action === 'reviewed') {
      const job = await this.service.markReviewed({ proposalId, adminUserId });
      sendJson(response, 200, { ok: true, registration: serializeJob(job, true) });
      return;
    }

    throw new HttpError(405, 'Método não permitido');
  }

  /** Confere acesso à proposta; devolve se o usuário é admin. */
  private async canSeeProposal(userId: string, proposalId: string): Promise<boolean> {
    const profile = await this.profileStore.getById(userId);

    if (!profile || !profile.isActive) {
      throw new HttpError(403, 'Sem permissão');
    }

    if (profile.isAdmin) {
      return true;
    }

    const proposal = await this.proposalStore.getById({ brokerUserId: userId, proposalId });

    if (!proposal) {
      throw new HttpError(404, 'Proposta não encontrada');
    }

    return false;
  }

  private async requireAdmin(userId: string): Promise<string> {
    const profile = await this.profileStore.getById(userId);

    if (!profile?.isAdmin || !profile.isActive) {
      throw new HttpError(403, 'Apenas administradores podem usar o cadastro CAIXA');
    }

    return userId;
  }

  /** Tela ao vivo + quais computadores têm chave própria ("Cancelar acesso"). */
  private async liveView() {
    await this.access?.load();
    const view = await this.machines.view();
    return {
      ...view,
      /** O servidor sabe criar instaladores ("Adicionar computador"). */
      canAddMachine: Boolean(this.access),
      machines: view.machines.map((machine) => ({ ...machine, ownKey: this.access?.hasOwnKey(machine.id) ?? false })),
    };
  }

  private requireAccess(): CaixaRobotAccessService {
    if (!this.access) throw new HttpError(503, 'Instalador indisponível neste servidor');
    return this.access;
  }

  /** O código do instalador é a autorização desta rota. */
  private async handleInstall(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await this.readJsonBody(request, INSTALL_MAX_BYTES);
    const installed = await this.requireAccess().redeem(optionalString(body.code) ?? '');

    if (!installed) {
      throw new HttpError(410, 'Este instalador já foi usado, venceu ou foi cancelado. Peça outro a um administrador.');
    }

    sendJson(response, 200, { ok: true, key: installed.key });
    // O aviso não pode atrapalhar a instalação.
    await this.onInstalled?.(installed.name).catch((error) =>
      this.logger.warn('Robô CAIXA: não consegui avisar da instalação', { error: error instanceof Error ? error.message : String(error) }),
    );
  }

  /** De qual computador é o pedido: chave própria dele ou a chave comum dos primeiros. */
  private async identifyRobot(request: IncomingMessage): Promise<{ machine: RobotIdentity | null; revoked?: boolean }> {
    const header = request.headers['x-robot-key'];
    const bearer = request.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
    const token = (Array.isArray(header) ? header[0] : header) ?? bearer;

    if (!token) return { machine: null };

    if (this.config.robotApiKey && safeCompare(token, this.config.robotApiKey)) {
      return { machine: robotIdentity(request.headers) };
    }

    const access = (await this.access?.identify(token)) ?? { status: 'unknown' as const };
    if (access.status === 'ok') return { machine: access.machine };
    return { machine: null, revoked: access.status === 'revoked' };
  }

  private async readJsonBody(request: IncomingMessage, maxBytes = this.config.maxBodyBytes): Promise<JsonObject> {
    const chunks: Buffer[] = [];
    let size = 0;

    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;

      if (size > maxBytes) {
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

function serializeJob(job: CaixaRegistrationJob, isAdmin: boolean) {
  const base = {
    status: job.status,
    statusLabel: caixaStatusLabel(job.status),
    updatedAt: job.updatedAt,
    finishedAt: job.finishedAt,
    reviewedAt: job.reviewedAt,
    // O corretor também vê: é o que ele precisa mandar.
    documentIssues: job.documentIssues ?? [],
  };

  if (!isAdmin) {
    return base;
  }

  return {
    ...base,
    id: job.id,
    clientCpf: job.clientCpf,
    clientName: job.clientName,
    registrationData: job.registrationData,
    missingFields: job.missingFields,
    people: job.people.map((person, index) => ({
      role: person.role,
      label: caixaPersonLabel(job, index + 1),
      registrationData: person.registrationData,
      missingFields: person.missingFields,
      resultMessage: person.resultMessage,
      completed: person.completed,
    })),
    currentPerson: job.currentPerson,
    caixaConsult: job.caixaConsult
      ? { ...job.caixaConsult, hasScreenshot: Boolean(job.caixaConsult.screenshotPath), screenshotPath: undefined }
      : null,
    extractionEngine: job.extractionEngine,
    resultMessage: job.resultMessage,
    hasScreenshot: Boolean(job.screenshotPath),
    attempts: job.attempts,
    reviewedBy: job.reviewedBy,
    claimedAt: job.claimedAt,
    createdAt: job.createdAt,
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

  if (message.includes('inválido') || message.includes('obrigatório')) {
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

function safeCompare(received: string, expected: string): boolean {
  const a = Buffer.from(received);
  const b = Buffer.from(expected);

  return a.length === b.length && timingSafeEqual(a, b);
}
