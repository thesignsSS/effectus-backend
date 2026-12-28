/** Falhas do sistema registradas para o escritório e o agente de triagem. */
export const INCIDENT_KINDS = ['robo', 'fila', 'leitura', 'robo_offline', 'email', 'seguranca', 'banco'] as const;
export type IncidentKind = (typeof INCIDENT_KINDS)[number];

export const INCIDENT_STATUSES = ['nova', 'investigada', 'correcao_proposta', 'resolvida', 'ignorada'] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

/** Correção de dado sugerida pelo agente: o admin aplica com um clique (só salva, não manda ao robô). */
export interface IncidentSuggestion {
  /** 0 = proponente principal; 1, 2... = cônjuge / 2º proponente. */
  person: number;
  fields: Record<string, string>;
  reason: string;
}

export interface SystemIncident {
  id: string;
  fingerprint: string;
  kind: IncidentKind;
  proposalId: string | null;
  title: string;
  message: string;
  evidence: Record<string, unknown>;
  status: IncidentStatus;
  occurrences: number;
  firstSeenAt: string;
  lastSeenAt: string;
  diagnosis: string | null;
  prUrl: string | null;
  suggestion: IncidentSuggestion | null;
  resolvedAt: string | null;
  resolvedBy: string | null;
}

export interface IncidentOccurrence {
  /** Agrupa a mesma falha (ex.: "robo:<proposta>:needs_review:<mensagem>"). */
  fingerprint: string;
  /** Muda a cada ocorrência nova; o mesmo valor visto de novo não conta. */
  eventKey: string;
  kind: IncidentKind;
  proposalId: string | null;
  title: string;
  message: string;
  evidence: Record<string, unknown>;
}

/** created: falha nova · counted: repetiu · reopened: voltou depois de resolvida · unchanged: já registrada. */
export type IncidentRecordOutcome = 'created' | 'counted' | 'reopened' | 'unchanged';

export interface IncidentPatch {
  status?: IncidentStatus;
  diagnosis?: string | null;
  prUrl?: string | null;
  suggestion?: IncidentSuggestion | null;
  resolvedBy?: string | null;
}

export interface IncidentStore {
  record(occurrence: IncidentOccurrence): Promise<{ incident: SystemIncident; outcome: IncidentRecordOutcome }>;
  list(filter: { statuses?: IncidentStatus[]; limit: number }): Promise<SystemIncident[]>;
  getById(id: string): Promise<SystemIncident | null>;
  update(id: string, patch: IncidentPatch): Promise<SystemIncident>;
}
