export type LaudoConsultationStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'not_found'
  | 'needs_review'
  | 'failed';

/** O que o robô pode devolver ao terminar uma consulta. */
export const LAUDO_ROBOT_RESULT_STATUSES = ['completed', 'not_found', 'needs_review', 'failed', 'session_lost'] as const;
export type LaudoRobotResultStatus = (typeof LAUDO_ROBOT_RESULT_STATUSES)[number];

/** "Dados da Atribuição de Valor" do laudo, como aparecem no SIOPI. */
export interface LaudoResult {
  ordemServico: string | null;
  situacaoLaudo: string | null;
  dataPecaTecnica: string | null;
  dataValidade: string | null;
  prazoValidade: string | null;
  valorAtribuido: string | null;
  valorCompraVenda: string | null;
  cidadeUf: string | null;
}

export interface LaudoComment {
  id: string;
  authorId: string | null;
  authorName: string;
  authorRole: 'admin' | 'broker' | 'robot';
  message: string;
  createdAt: string;
}

export interface LaudoAttachment {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  storageLocation: string;
  uploadedBy: string;
  source: 'robot' | 'user';
  uploadedAt: string;
}

export interface LaudoConsultation {
  id: string;
  matricula: string;
  cartorio: string;
  /** Localidade do cartório, como na busca de cartório do SIOPI. */
  uf: string | null;
  municipio: string | null;
  cartorioNome: string | null;
  referencia: string | null;
  status: LaudoConsultationStatus;
  resultMessage: string | null;
  result: LaudoResult | null;
  comments: LaudoComment[];
  attachments: LaudoAttachment[];
  attempts: number;
  requestedBy: string | null;
  requestedByName: string | null;
  claimedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type LaudoConsultationPatch = Partial<
  Pick<
    LaudoConsultation,
    | 'status'
    | 'resultMessage'
    | 'result'
    | 'comments'
    | 'attachments'
    | 'attempts'
    | 'claimedAt'
    | 'finishedAt'
  >
>;

export interface LaudoConsultationStore {
  create(input: {
    matricula: string;
    cartorio: string;
    uf: string | null;
    municipio: string | null;
    cartorioNome: string | null;
    referencia: string | null;
    requestedBy: string;
    requestedByName: string;
  }): Promise<LaudoConsultation>;
  getById(id: string): Promise<LaudoConsultation | null>;
  /** Mais recentes primeiro; com `requestedBy`, só as pedidas por esse usuário. */
  list(limit: number, requestedBy?: string): Promise<LaudoConsultation[]>;
  update(id: string, patch: LaudoConsultationPatch): Promise<LaudoConsultation>;
  /** Pega o próximo da fila (mais antigo em `queued`) e marca como `running`. */
  claimNext(): Promise<LaudoConsultation | null>;
  /** Devolve à fila os que ficaram em `running` desde antes de `before`. */
  requeueStale(before: Date): Promise<number>;
}

/** Cartório como aparece na busca de cartório (lupa) do SIOPI. */
export interface SiopiCartorio {
  codigo: string;
  nome: string;
}

/** Lista de cartórios por município, guardada para o site (UF → Município → Cartório). */
export interface SiopiCartorioStore {
  get(uf: string, municipio: string): Promise<{ cartorios: SiopiCartorio[]; updatedAt: string } | null>;
  save(uf: string, municipio: string, cartorios: SiopiCartorio[]): Promise<void>;
  /** Municípios da UF já lidos depois de `since`. */
  listMunicipios(uf: string, since: Date): Promise<string[]>;
}
