import type { IncidentKind } from './incident-store.interface.js';

/** Regra aprendida: falhas com esta assinatura o monitor ignora sozinho. */
export interface IncidentReflex {
  id: string;
  /** "<tipo>:<mensagem sem números>" (ver incidentSignature). */
  signature: string;
  kind: IncidentKind;
  sampleTitle: string;
  sampleMessage: string;
  action: 'ignorar';
  active: boolean;
  createdBy: string;
  createdAt: string;
  disabledAt: string | null;
}

export interface IncidentReflexStore {
  list(): Promise<IncidentReflex[]>;
  create(input: Pick<IncidentReflex, 'signature' | 'kind' | 'sampleTitle' | 'sampleMessage' | 'createdBy'>): Promise<IncidentReflex>;
  setActive(id: string, active: boolean): Promise<IncidentReflex>;
  /** Última vez que uma tarefa periódica rodou (ex.: "relatorio_semanal_falhas"). */
  getLastRun(key: string): Promise<string | null>;
  setLastRun(key: string, at: string): Promise<void>;
}
