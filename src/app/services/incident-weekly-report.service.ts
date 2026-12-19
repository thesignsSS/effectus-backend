import type { IncidentReflex, IncidentReflexStore } from '../domain/interfaces/incident-reflex-store.interface.js';
import type { IncidentKind, IncidentStore, SystemIncident } from '../domain/interfaces/incident-store.interface.js';
import type { Logger } from '../domain/interfaces/logger.interface.js';
import type { ReflexNotifier } from './incident-reflex.service.js';

const JOB_KEY = 'relatorio_semanal_falhas';
const OPEN = new Set(['nova', 'investigada', 'correcao_proposta']);
/** Fortaleza: UTC-3, sem horário de verão. */
const FORTALEZA_OFFSET_MS = 3 * 60 * 60_000;

export interface IncidentWeeklyReport {
  from: string;
  to: string;
  /** Falhas que aconteceram na semana (novas ou repetidas). */
  seen: number;
  /** Falhas que apareceram pela primeira vez na semana. */
  fresh: number;
  byKind: Partial<Record<IncidentKind, number>>;
  resolved: number;
  ignored: number;
  /** Abertas agora (nova, investigada ou correção proposta), de qualquer semana. */
  openNow: number;
  waitingApproval: number;
  prs: Array<{ title: string; prUrl: string; status: string }>;
  topRepeated: Array<{ id: string; title: string; occurrences: number; status: string }>;
  reflexesActive: number;
  reflexesNew: Array<Pick<IncidentReflex, 'id' | 'sampleTitle' | 'createdAt'>>;
  /** Agente de segurança (fase 3): os alertas não entram nos números de falhas acima. */
  security: WeeklySecurity;
}

/** Contadores do servidor desde o último deploy (vivem só na memória). */
export interface SecuritySnapshot {
  since: string | null;
  logins: { ok: number; invalid: number; mismatch: number; none: number } | null;
  blockedTotal: number;
  blockedNow: number;
  refusedOrigins: number;
  lastAgentAt: string | null;
}

export interface WeeklySecurity {
  /** Alertas de segurança que apareceram ou repetiram na semana. */
  seen: number;
  fresh: number;
  resolved: number;
  openNow: number;
  open: Array<{ id: string; title: string; lastSeenAt: string | null }>;
  server: SecuritySnapshot | null;
}

/** Segunda-feira 8h (Fortaleza) desta semana, em UTC. */
export function mondayEight(now: Date): Date {
  const local = new Date(now.getTime() - FORTALEZA_OFFSET_MS);
  const daysSinceMonday = (local.getUTCDay() + 6) % 7;
  const monday = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - daysSinceMonday, 8);
  return new Date(monday + FORTALEZA_OFFSET_MS);
}

/**
 * Relatório semanal do agente de triagem (fase 4): toda segunda, depois das
 * 8h, um resumo das falhas da semana no sino dos administradores. O resumo
 * completo fica na tela "Falhas do sistema".
 */
export class IncidentWeeklyReportService {
  constructor(
    private readonly incidents: Pick<IncidentStore, 'list'>,
    private readonly reflexes: Pick<IncidentReflexStore, 'list' | 'getLastRun' | 'setLastRun'>,
    private readonly notifier: ReflexNotifier,
    private readonly logger: Logger,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private securitySnapshot: (() => SecuritySnapshot) | null = null;

  setSecuritySnapshot(provider: () => SecuritySnapshot): void {
    this.securitySnapshot = provider;
  }

  async build(days = 7): Promise<IncidentWeeklyReport> {
    const to = this.now();
    const from = new Date(to.getTime() - days * 24 * 60 * 60_000);
    const since = from.getTime();
    const everything = await this.incidents.list({ limit: 1000 });
    const all = everything.filter((item) => item.kind !== 'seguranca');
    const alerts = everything.filter((item) => item.kind === 'seguranca');
    const inWeek = (value: string | null) => Boolean(value) && Date.parse(value as string) >= since;
    const seen = all.filter((item) => inWeek(item.lastSeenAt));
    const byKind: Partial<Record<IncidentKind, number>> = {};
    for (const item of seen) byKind[item.kind] = (byKind[item.kind] ?? 0) + 1;
    const closedInWeek = (item: SystemIncident, status: string) => item.status === status && inWeek(item.resolvedAt);
    const reflexes = await this.reflexes.list().catch(() => [] as IncidentReflex[]);
    const alertsInWeek = alerts.filter((item) => inWeek(item.lastSeenAt));
    const alertsOpen = alerts.filter((item) => OPEN.has(item.status));
    let server: SecuritySnapshot | null = null;
    try {
      server = this.securitySnapshot?.() ?? null;
    } catch {
      server = null;
    }

    return {
      from: from.toISOString(),
      to: to.toISOString(),
      seen: seen.length,
      fresh: seen.filter((item) => inWeek(item.firstSeenAt)).length,
      byKind,
      resolved: all.filter((item) => closedInWeek(item, 'resolvida')).length,
      ignored: all.filter((item) => closedInWeek(item, 'ignorada')).length,
      openNow: all.filter((item) => OPEN.has(item.status)).length,
      waitingApproval: all.filter((item) => item.status === 'correcao_proposta').length,
      prs: seen
        .filter((item): item is SystemIncident & { prUrl: string } => Boolean(item.prUrl))
        .map((item) => ({ title: item.title, prUrl: item.prUrl, status: item.status })),
      topRepeated: [...seen]
        .filter((item) => item.occurrences > 1)
        .sort((a, b) => b.occurrences - a.occurrences)
        .slice(0, 5)
        .map((item) => ({ id: item.id, title: item.title, occurrences: item.occurrences, status: item.status })),
      reflexesActive: reflexes.filter((reflex) => reflex.active).length,
      reflexesNew: reflexes
        .filter((reflex) => inWeek(reflex.createdAt))
        .map((reflex) => ({ id: reflex.id, sampleTitle: reflex.sampleTitle, createdAt: reflex.createdAt })),
      security: {
        seen: alertsInWeek.length,
        fresh: alertsInWeek.filter((item) => inWeek(item.firstSeenAt)).length,
        resolved: alerts.filter((item) => closedInWeek(item, 'resolvida')).length,
        openNow: alertsOpen.length,
        open: alertsOpen.slice(0, 10).map((item) => ({ id: item.id, title: item.title, lastSeenAt: item.lastSeenAt })),
        server,
      },
    };
  }

  /** O monitor chama a cada passada: manda uma vez por semana, segunda depois das 8h. */
  async maybeSend(): Promise<boolean> {
    const now = this.now();
    const due = mondayEight(now);
    if (now.getTime() < due.getTime()) return false;

    try {
      const last = await this.reflexes.getLastRun(JOB_KEY);
      if (last && Date.parse(last) >= due.getTime()) return false;
      // Marca antes de avisar: se o aviso falhar, não repete a cada 10 minutos.
      await this.reflexes.setLastRun(JOB_KEY, now.toISOString());
      const report = await this.build(7);
      await this.notifier.notifyAdminsAboutFailures({ title: 'Falhas: relatório da semana', message: weeklyLine(report) });
      await this.notifier
        .notifyAdminsAboutFailures({ title: 'Segurança: relatório da semana', message: securityLine(report.security) })
        .catch((error: unknown) => this.logger.warn('Segurança: resumo semanal não foi enviado', { error: String(error) }));
      return true;
    } catch (error) {
      this.logger.warn('Falhas: relatório semanal não foi enviado', { error: String(error) });
      return false;
    }
  }
}

/** Uma linha (cabe no sino): o resto fica na tela. */
export function weeklyLine(report: IncidentWeeklyReport): string {
  if (report.seen === 0) return 'Nenhuma falha na semana. Tudo em dia.';
  const parts = [`${report.seen} falha(s)`, `${report.resolved} resolvida(s)`, `${report.openNow} aberta(s)`];
  if (report.waitingApproval > 0) parts.push(`${report.waitingApproval} p/ aprovar`);
  return `Semana: ${parts.join(', ')}.`;
}

/** Uma linha para o sino: alertas da semana e o que o servidor barrou. */
export function securityLine(security: WeeklySecurity): string {
  const parts: string[] = [];
  parts.push(security.openNow > 0 ? `${security.openNow} alerta(s) aberto(s)` : 'nenhum alerta aberto');
  if (security.fresh > 0) parts.push(`${security.fresh} novo(s)`);
  const server = security.server;
  if (server) {
    const refused = (server.logins?.invalid ?? 0) + (server.logins?.mismatch ?? 0);
    if (refused > 0) parts.push(`${refused} login(s) recusado(s)`);
    if (server.blockedTotal > 0) parts.push(`${server.blockedTotal} IP(s) bloqueado(s)`);
  }
  return `Segurança: ${parts.join(', ')}.`;
}
