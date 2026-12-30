import type { ControlData, ControlKind, ControlProposal } from '../constants/proposal-control.js';
import type { MatriculaDocument } from '../constants/matricula-emission.js';
import type { ProposalStatus } from './proposal-store.interface.js';

export interface ControlRecord {
  id: string;
  proposalId: string | null;
  kind: ControlKind | null;
  month: string | null;
  data: ControlData;
}

export interface ControlRecordInput {
  id?: string;
  proposalId: string | null;
  kind: ControlKind | null;
  month: string | null;
  data: ControlData;
}

export interface ProposalControlStore {
  /** Linhas guardadas: de propostas, de um mês ou todas as de usados. */
  listByProposals(proposalIds: string[]): Promise<ControlRecord[]>;
  listByMonth(month: string): Promise<ControlRecord[]>;
  listUsed(): Promise<ControlRecord[]>;
  getById(id: string): Promise<ControlRecord | null>;
  save(record: ControlRecordInput, author: { id: string; name: string } | null): Promise<ControlRecord>;
  remove(id: string): Promise<void>;
  /** Propostas com tudo o que a linha precisa. */
  proposalsById(ids: string[]): Promise<ControlProposal[]>;
  proposalsCreatedBetween(from: string, to: string): Promise<ControlProposal[]>;
  usedProposals(statuses: ProposalStatus[]): Promise<ControlProposal[]>;
  proposalsByCpf(cpfs: string[]): Promise<ControlProposal[]>;
  /** Anexos das propostas, do mais antigo para o mais novo. */
  documentsOf(proposalIds: string[]): Promise<MatriculaDocument[]>;
}
