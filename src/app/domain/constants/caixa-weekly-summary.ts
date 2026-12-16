import type {
  CaixaRegistrationJob,
  CaixaRegistrationStatus,
} from '../interfaces/caixa-registration-store.interface.js';

/** Pedidos que pararam e precisaram de alguém: é deles que saem os motivos. */
const STOPPED_STATUSES: CaixaRegistrationStatus[] = ['needs_review', 'failed', 'blocked', 'missing_data'];

export interface CaixaSummaryReason {
  reason: string;
  count: number;
  /** Até 3 propostas com esse motivo, para abrir e conferir. */
  proposalIds: string[];
}

export interface CaixaWeeklySummary {
  since: string;
  total: number;
  byStatus: Array<{ status: CaixaRegistrationStatus; count: number }>;
  reasons: CaixaSummaryReason[];
  consults: { total: number; stoppedEarly: number };
}

/**
 * Motivo sem o que muda de cliente para cliente (números, valores entre aspas),
 * para casos iguais caírem no mesmo grupo.
 */
export function normalizeReason(text: string): string {
  return text
    .replace(/"[^"]*"/g, '"…"')
    .replace(/\d[\d./-]*/g, '#')
    .replace(/\s+/g, ' ')
    .replace(/[\s.;:,]+$/, '')
    .trim()
    .slice(0, 160);
}

/** Um pedido pode ter vários motivos (cada problema do robô, cada campo que falta). */
export function reasonsOf(job: Pick<CaixaRegistrationJob, 'status' | 'resultMessage' | 'missingFields'>): string[] {
  if (job.status === 'missing_data') {
    return job.missingFields.map((field) => `Faltam dados: ${field}`);
  }

  const message = (job.resultMessage ?? '').trim();

  if (!message) {
    return ['Sem mensagem do robô'];
  }

  const problems = message.match(/^Não concluí o cadastro porque:\s*(.+)$/s)?.[1];

  if (problems) {
    return problems.split(/;\s+/).map((problem) => normalizeReason(problem));
  }

  // Mensagem longa: o começo (até o primeiro ":" ou ".") diz o motivo.
  return [normalizeReason(message.split(/(?<=[.:])\s/)[0] ?? message)];
}

export function buildCaixaWeeklySummary(jobs: CaixaRegistrationJob[], since: Date): CaixaWeeklySummary {
  const inPeriod = jobs.filter((job) => Date.parse(job.updatedAt) >= since.getTime());
  const statusCount = new Map<CaixaRegistrationStatus, number>();
  const reasons = new Map<string, CaixaSummaryReason>();

  for (const job of inPeriod) {
    statusCount.set(job.status, (statusCount.get(job.status) ?? 0) + 1);

    if (!STOPPED_STATUSES.includes(job.status)) {
      continue;
    }

    // O mesmo motivo duas vezes no mesmo pedido conta uma vez.
    for (const reason of new Set(reasonsOf(job))) {
      const entry = reasons.get(reason) ?? { reason, count: 0, proposalIds: [] };
      entry.count += 1;

      if (entry.proposalIds.length < 3) {
        entry.proposalIds.push(job.proposalId);
      }

      reasons.set(reason, entry);
    }
  }

  const consults = inPeriod.filter((job) => job.caixaConsult?.status === 'done');
  const stoppedEarly = consults.filter((job) => {
    const snapshot = job.caixaConsult?.snapshot as { stoppedReason?: string | null } | null | undefined;
    return Boolean(snapshot?.stoppedReason);
  });

  return {
    since: since.toISOString(),
    total: inPeriod.length,
    byStatus: [...statusCount.entries()]
      .map(([status, count]) => ({ status, count }))
      .sort((a, b) => b.count - a.count),
    reasons: [...reasons.values()].sort((a, b) => b.count - a.count).slice(0, 15),
    consults: { total: consults.length, stoppedEarly: stoppedEarly.length },
  };
}
