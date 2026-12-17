import type { SimulationValues } from '../constants/simulation-values.js';
import { CustomerRegistrationData } from '../constants/customer-registration-fields.constants.js';

export const CAIXA_REGISTRATION_STATUSES = [
  'extracting',
  'missing_data',
  'queued',
  'running',
  'completed',
  'already_registered',
  'blocked',
  'failed',
  'needs_review',
] as const;

export type CaixaRegistrationStatus = (typeof CAIXA_REGISTRATION_STATUSES)[number];

/** Resultados que o robô pode devolver ao terminar um pedido. */
export const CAIXA_ROBOT_RESULT_STATUSES = [
  'completed',
  'already_registered',
  'blocked',
  'failed',
  'needs_review',
  // A sessão caiu no meio do pedido: o pedido volta para a fila sem contar como erro.
  'session_lost',
] as const;

export type CaixaRobotResultStatus = (typeof CAIXA_ROBOT_RESULT_STATUSES)[number];

export type CaixaRobotState = 'ready' | 'busy' | 'logged_out';

/** Respostas do robô na consulta (só leitura) do CPF no CAIXA Aqui. */
export const CAIXA_CONSULT_RESULT_STATUSES = [
  'completed',
  'not_registered',
  'blocked',
  'needs_review',
  // A sessão caiu: a consulta volta para a fila.
  'session_lost',
] as const;

export type CaixaConsultResultStatus = (typeof CAIXA_CONSULT_RESULT_STATUSES)[number];

/**
 * "Consultar no CAIXA Aqui": o robô lê o que a Caixa já tem do CPF (cadastro,
 * comprovante de residência, rendas) sem alterar nada, antes de cadastrar.
 */
export interface CaixaConsult {
  status: 'queued' | 'running' | 'done';
  requestedAt: string;
  requestedBy: string;
  startedAt: string | null;
  finishedAt: string | null;
  result: Exclude<CaixaConsultResultStatus, 'session_lost'> | null;
  message: string | null;
  /** O que o robô leu (campos de cada parte e listas de rendas). */
  snapshot: unknown;
  screenshotPath: string | null;
  /**
   * Pedida porque faltam documentos: quando terminar, a pendência vai para o
   * corretor num pedido só (com a carta de cancelamento se estiver bloqueado).
   */
  forPending?: boolean;
}

export type CaixaRegistrationPersonRole = 'conjuge' | 'segundo_proponente';

/**
 * Cônjuge ou segundo proponente da proposta. O robô cadastra primeiro o
 * proponente principal (quem tem a renda ou a maior renda) e depois cada um destes.
 */
export interface CaixaRegistrationPerson {
  role: CaixaRegistrationPersonRole;
  registrationData: Partial<CustomerRegistrationData>;
  missingFields: string[];
  /** O que o robô respondeu no cadastro desta pessoa. */
  resultMessage: string | null;
  completed: boolean;
}

export interface CaixaRegistrationJob {
  id: string;
  proposalId: string;
  clientCpf: string;
  clientName: string;
  status: CaixaRegistrationStatus;
  registrationData: Partial<CustomerRegistrationData>;
  missingFields: string[];
  extractionEngine: string | null;
  resultMessage: string | null;
  screenshotPath: string | null;
  attempts: number;
  reviewedAt: string | null;
  reviewedBy: string | null;
  claimedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Outras pessoas a cadastrar depois do proponente principal (pode ser vazio). */
  people: CaixaRegistrationPerson[];
  /** Quem o robô cadastra agora: 0 = proponente principal; 1 = people[0]; ... */
  currentPerson: number;
  /** Resposta do robô no cadastro do proponente principal (guardada ao passar para a próxima pessoa). */
  principalResultMessage: string | null;
  /** Última consulta (só leitura) no CAIXA Aqui. */
  caixaConsult?: CaixaConsult | null;
  /** Documentos que faltam ou estão vencidos, vistos na última leitura (o corretor vê). */
  documentIssues?: string[];
  /** Admin mexeu nos dados depois da última leitura: documento novo não relê sozinho. */
  editedByAdmin?: boolean;
  /** Tipo de cada documento lido (nome do arquivo → tipo), para a validação de renda. */
  documentKinds?: Record<string, string>;
  /** Valores lidos da simulação (imóvel, entrada, financiado, prestação), para a validação de renda. */
  simulationValues?: SimulationValues;
}

export interface CaixaRobotStatus {
  state: CaixaRobotState;
  message: string | null;
  robotVersion: string | null;
  lastSeenAt: string;
  stateChangedAt: string;
}

export interface CaixaRegistrationJobPatch {
  status?: CaixaRegistrationStatus;
  clientCpf?: string;
  clientName?: string;
  registrationData?: Partial<CustomerRegistrationData>;
  missingFields?: string[];
  extractionEngine?: string | null;
  resultMessage?: string | null;
  screenshotPath?: string | null;
  attempts?: number;
  reviewedAt?: string | null;
  reviewedBy?: string | null;
  claimedAt?: string | null;
  finishedAt?: string | null;
  people?: CaixaRegistrationPerson[];
  currentPerson?: number;
  principalResultMessage?: string | null;
  caixaConsult?: CaixaConsult | null;
  documentIssues?: string[];
  editedByAdmin?: boolean;
  documentKinds?: Record<string, string>;
  simulationValues?: SimulationValues;
}

export interface CaixaRegistrationStore {
  /** Cria o pedido da proposta, ou devolve o existente sem alterar. */
  createForProposal(input: {
    proposalId: string;
    clientCpf: string;
    clientName: string;
  }): Promise<CaixaRegistrationJob>;
  getByProposalId(proposalId: string): Promise<CaixaRegistrationJob | null>;
  getById(id: string): Promise<CaixaRegistrationJob | null>;
  listStatusesByProposalIds(
    proposalIds: string[],
  ): Promise<Array<{ proposalId: string; status: CaixaRegistrationStatus }>>;
  update(id: string, patch: CaixaRegistrationJobPatch): Promise<CaixaRegistrationJob>;
  /**
   * Passa o pedido mais antigo em `queued` para `running` e o devolve.
   * Só um robô consegue pegar cada pedido (update condicionado ao status).
   * `canRun`: pula (deixa na fila) os pedidos que ainda não podem ir para o robô.
   */
  claimNextQueued(canRun?: (job: CaixaRegistrationJob) => Promise<boolean>): Promise<CaixaRegistrationJob | null>;
  /** Passa a consulta mais antiga pedida no site para "running" e devolve o pedido. */
  claimNextConsult(): Promise<CaixaRegistrationJob | null>;
  /** Pedidos em `running` desde antes de `olderThan` (robô travou ou foi desligado). */
  listStaleRunning(olderThan: Date): Promise<CaixaRegistrationJob[]>;
  /** Pedidos em "Lendo documentos" sem atualização desde olderThan. */
  listStaleExtracting(olderThan: Date): Promise<CaixaRegistrationJob[]>;
  /** Pedidos mexidos desde `since` ou ainda em andamento (sala dos agentes). */
  listForActivity(since: Date, limit: number): Promise<CaixaRegistrationJob[]>;
  getRobotStatus(): Promise<CaixaRobotStatus | null>;
  saveRobotStatus(input: {
    state: CaixaRobotState;
    message: string | null;
    robotVersion: string | null;
    stateChanged: boolean;
  }): Promise<CaixaRobotStatus>;
}
