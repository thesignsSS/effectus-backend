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

  async build(days = 7): Promise<IncidentWeeklyReport> {
    const to = this.now();
    const from = new Date(to.getTime() - days * 24 * 60 * 60_000);
    const since = from.getTime();
    const all = await this.incidents.list({ limit: 1000 });
    const inWeek = (value: string | null) => Boolean(value) && Date.parse(value as string) >= since;
    const seen = all.filter((item) => inWeek(item.lastSeenAt));
    const byKind: Partial<Record<IncidentKind, number>> = {};
    for (const item of seen) byKind[item.kind] = (byKind[item.kind] ?? 0) + 1;
    const closedInWeek = (item: SystemIncident, status: string) => item.status === status && inWeek(item.resolvedAt);
    const reflexes = await this.reflexes.list().catch(() => [] as IncidentReflex[]);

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
