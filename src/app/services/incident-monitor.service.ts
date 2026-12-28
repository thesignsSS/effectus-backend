import type {
  CaixaRegistrationJob,
  CaixaRegistrationStore,
  CaixaRobotStatus,
} from '../domain/interfaces/caixa-registration-store.interface.js';
import type {
  IncidentOccurrence,
  IncidentStore,
  SystemIncident,
} from '../domain/interfaces/incident-store.interface.js';
import type { Logger } from '../domain/interfaces/logger.interface.js';
import { isOtherAgreementBlock } from './caixa-agreement-letter.service.js';
import type { EmailSyncActivity } from './proposal-email-reply-sync.service.js';
import { messageKey } from './incident-reflex.service.js';

/** Fase 4: reflexos (o que não registrar) e o relatório semanal. */
export interface IncidentMonitorHooks {
  reflexes?: {
    refresh(): Promise<void>;
    shouldSkip(occurrence: Pick<IncidentOccurrence, 'kind' | 'message'>): boolean;
  };
  weeklyReport?: { maybeSend(): Promise<boolean> };
  /** SQLs que faltam rodar no banco. */
  database?: { check(): Promise<IncidentOccurrence | undefined> };
}

export interface IncidentNotifier {
  notifyAdminsAboutIncident(incident: SystemIncident): Promise<unknown>;
}

export interface IncidentMonitorOptions {
  /** Pedido parado na fila por mais que isto vira falha (decisão do escritório: 2 h). */
  stuckQueueMs: number;
  /** Robô sem dar sinal de vida por mais que isto, em horário de expediente. */
  robotOfflineMs: number;
  /** De quanto em quanto tempo o monitor olha. */
  intervalMs: number;
  /** Vezes que a mesma falha precisa acontecer para avisar no sino (as já avisadas por outro caminho). */
  repeatAlertAt: number;
}

export const DEFAULT_INCIDENT_MONITOR_OPTIONS: IncidentMonitorOptions = {
  stuckQueueMs: 2 * 60 * 60_000,
  robotOfflineMs: 15 * 60_000,
  intervalMs: 10 * 60_000,
  repeatAlertAt: 3,
};

const STATUS_LABEL: Partial<Record<CaixaRegistrationJob['status'], string>> = {
  failed: 'falhou',
  needs_review: 'pediu conferência da tela',
  blocked: 'foi bloqueado no CAIXA Aqui',
};

/** Tipos que já avisam no sino por outro caminho (resultado do robô): só avisa quando repete. */
const ALREADY_NOTIFIED = new Set<IncidentOccurrence['kind']>(['robo']);

const isReadingFailure = (message: string | null) =>
  /^(Falha ao ler os documentos|A leitura dos documentos não terminou)/.test(message ?? '');

/** Segunda a sexta, 8h às 18h no horário de Fortaleza (UTC-3, sem horário de verão). */
export function isBusinessHours(now: Date): boolean {
  const local = new Date(now.getTime() - 3 * 60 * 60_000);
  const day = local.getUTCDay();
  const hour = local.getUTCHours();
  return day >= 1 && day <= 5 && hour >= 8 && hour < 18;
}

/**
 * Fase 1 do agente de triagem: olha de tempos em tempos os pedidos do robô
 * CAIXA, o sinal de vida do robô e o leitor de e-mails, e registra cada falha
 * com as provas em `system_incidents`. Não conserta nada: só registra e avisa.
 */
export class IncidentMonitorService {
  private timer?: NodeJS.Timeout;
  private scanning = false;
  private hooks: IncidentMonitorHooks = {};

  constructor(
    private readonly incidents: IncidentStore,
    private readonly jobs: Pick<CaixaRegistrationStore, 'listForActivity' | 'getRobotStatus'>,
    private readonly notifier: IncidentNotifier,
    private readonly logger: Logger,
    private readonly emailActivity?: () => EmailSyncActivity,
    private readonly options: IncidentMonitorOptions = DEFAULT_INCIDENT_MONITOR_OPTIONS,
    private readonly now: () => Date = () => new Date(),
  ) {}

  setHooks(hooks: IncidentMonitorHooks): void {
    this.hooks = hooks;
  }

  start(): void {
    this.timer = setInterval(() => void this.scan(), this.options.intervalMs);
    this.timer.unref();
    setTimeout(() => void this.scan(), 60_000).unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Uma passada: falhas novas (ou reabertas) e quantas não consegui registrar. */
  async scan(): Promise<{ fresh: number; errors: number; lastError?: string }> {
    if (this.scanning) return { fresh: 0, errors: 0 };
    this.scanning = true;
    let errors = 0;
    let lastError: string | undefined;

    try {
      await this.hooks.reflexes?.refresh();
      const reflexes = this.hooks.reflexes;
      const occurrences = (await this.collect()).filter((occurrence) => !reflexes?.shouldSkip(occurrence));
      let fresh = 0;

      for (const occurrence of occurrences) {
        try {
          const { incident, outcome } = await this.incidents.record(occurrence);
          if (outcome === 'created' || outcome === 'reopened') fresh += 1;
          if (this.shouldNotify(incident, outcome)) {
            await this.notifier.notifyAdminsAboutIncident(incident).catch((error: unknown) =>
              this.logger.warn('Falhas: aviso no sino não foi enviado', { error: String(error) }),
            );
          }
        } catch (error) {
          errors += 1;
          lastError = error instanceof Error ? error.message : String(error);
          this.logger.error('Falhas: não consegui registrar', { fingerprint: occurrence.fingerprint, error: lastError });
        }
      }

      await this.hooks.weeklyReport?.maybeSend();
      return { fresh, errors, lastError };
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      this.logger.error('Falhas: monitor não conseguiu olhar o sistema', { error: lastError });
      return { fresh: 0, errors: errors + 1, lastError };
    } finally {
      this.scanning = false;
    }
  }

  private shouldNotify(incident: SystemIncident, outcome: string): boolean {
    if (incident.status === 'ignorada' || outcome === 'unchanged') return false;
    if (outcome === 'created' || outcome === 'reopened') return !ALREADY_NOTIFIED.has(incident.kind);
    // Repetiu: avisa uma vez, quando chega no limite.
    return outcome === 'counted' && incident.occurrences === this.options.repeatAlertAt;
  }

  private async collect(): Promise<IncidentOccurrence[]> {
    const now = this.now();
    const jobs = await this.jobs.listForActivity(new Date(now.getTime() - 24 * 60 * 60_000), 500);
    const found = jobs.flatMap((job) => this.fromJob(job, now));
    const robot = await this.jobs.getRobotStatus();
    const offline = this.fromRobot(robot, now);
    if (offline) found.push(offline);
    const email = this.fromEmail();
    if (email) found.push(email);
    const database = await this.hooks.database?.check();
    if (database) found.push(database);
    return found;
  }

  private fromJob(job: CaixaRegistrationJob, now: Date): IncidentOccurrence[] {
    const found: IncidentOccurrence[] = [];
    const evidence = {
      jobId: job.id,
      status: job.status,
      resultMessage: job.resultMessage,
      extractionEngine: job.extractionEngine,
      screenshotPath: job.screenshotPath,
      attempts: job.attempts,
      missingFields: job.missingFields,
      claimedAt: job.claimedAt,
      finishedAt: job.finishedAt,
      updatedAt: job.updatedAt,
    };
    const who = job.clientName ? ` — ${job.clientName}` : '';
    const label = STATUS_LABEL[job.status];

    // Bloqueio por outro convênio é tratado pela carta de cancelamento: não é falha do sistema.
    if (label && !(job.status === 'blocked' && isOtherAgreementBlock(job.resultMessage))) {
      const kind = job.status === 'failed' && isReadingFailure(job.resultMessage) ? 'leitura' : 'robo';
      found.push({
        fingerprint: `${kind}:${job.proposalId}:${job.status}:${messageKey(job.resultMessage)}`,
        eventKey: job.finishedAt ?? job.updatedAt,
        kind,
        proposalId: job.proposalId,
        title: kind === 'leitura' ? `Leitura dos documentos falhou${who}` : `Robô CAIXA ${label}${who}`,
        message: job.resultMessage ?? 'Sem mensagem.',
        evidence,
      });
    }

    if (job.status !== 'extracting' && /a leitura por IA falhou/.test(job.extractionEngine ?? '')) {
      found.push({
        fingerprint: `leitura_ia:${job.proposalId}`,
        eventKey: job.extractionEngine ?? '',
        kind: 'leitura',
        proposalId: job.proposalId,
        title: `Leitura por IA falhou, ficou só a leitura local${who}`,
        message: job.extractionEngine ?? '',
        evidence,
      });
    }

    if (job.status === 'queued' && now.getTime() - Date.parse(job.updatedAt) > this.options.stuckQueueMs) {
      const hours = Math.floor((now.getTime() - Date.parse(job.updatedAt)) / (60 * 60_000));
      found.push({
        fingerprint: `fila:${job.proposalId}`,
        eventKey: job.updatedAt,
        kind: 'fila',
        proposalId: job.proposalId,
        title: `Na fila do robô há ${hours} h${who}`,
        message: `O pedido está na fila desde ${job.updatedAt} e o robô não pegou (${job.attempts} tentativas). Confira a etapa da proposta (o robô só pega Em análise ou Pendente) e se o robô está ligado.`,
        evidence,
      });
    }

    return found;
  }

  private fromRobot(robot: CaixaRobotStatus | null, now: Date): IncidentOccurrence | undefined {
    if (!robot || !isBusinessHours(now)) return undefined;
    const silentMs = now.getTime() - Date.parse(robot.lastSeenAt);
    if (silentMs <= this.options.robotOfflineMs) return undefined;

    return {
      fingerprint: 'robo_offline',
      eventKey: robot.lastSeenAt,
      kind: 'robo_offline',
      proposalId: null,
      title: 'Robô CAIXA sem sinal de vida',
      message: `O robô não dá sinal desde ${robot.lastSeenAt} (${Math.round(silentMs / 60_000)} min). Confira se o PC do robô está ligado e veja logs\\robo.log.`,
      evidence: { lastSeenAt: robot.lastSeenAt, state: robot.state, robotVersion: robot.robotVersion, message: robot.message },
    };
  }

  private fromEmail(): IncidentOccurrence | undefined {
    const activity = this.emailActivity?.();
    if (!activity?.lastError) return undefined;

    return {
      fingerprint: `email:${messageKey(activity.lastError)}`,
      eventKey: activity.lastFinishedAt ?? activity.lastStartedAt ?? activity.lastError,
      kind: 'email',
      proposalId: null,
      title: 'Leitor de e-mails com erro',
      message: activity.lastError,
      evidence: { ...activity },
    };
  }
}
