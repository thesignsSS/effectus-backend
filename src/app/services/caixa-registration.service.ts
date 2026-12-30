import { randomUUID } from 'node:crypto';
import {
  applyCaixaDefaults,
  applyCaixaExtractionRules,
  applyProposalFormOverrides,
  arrangeRegistrationPeople,
  expiredCnhDate,
  hasCivilCertificate,
  registrationPersonLabel,
  CaixaRegistrationDefaults,
  findMissingCaixaFields,
  sanitizeRegistrationData,
} from '../domain/constants/caixa-registration-rules.js';
import { Document } from '../domain/entities/document.entity.js';
import { applyAppDriverIncome, withoutAppDriverFields } from '../domain/constants/caixa-app-driver-income.js';
import {
  type CompanyOpeningLookup,
  fillIncomeTaxAdmission,
  incomeTaxAdmissionIssues,
  incomeTaxDocumentIssues,
} from '../domain/constants/caixa-income-tax-admission.js';
import { appendRegistrationAlert, REGISTRATION_ALERT_FIELD } from '../domain/constants/caixa-consistency.js';
import {
  findDocumentIssues,
  hasIdentityDocument,
  hasResidenceDocument,
  incompleteDocumentIssues,
  informalIncomeIssues,
  notAcceptedBenefitIssues,
} from '../domain/constants/document-checklist.js';
import { pngToA4Pdf } from '../infra/pdf/image-to-pdf.js';
import type { OpenRouterSimulationReader } from '../infra/llm/openrouter-simulation.reader.js';
import {
  buildActivityDescription,
  mergeSimulationValues,
  parseSimulationText,
  type SimulationValues,
} from '../domain/constants/simulation-values.js';
import {
  CAIXA_REGISTRATION_FORM_FILENAME_PREFIX,
  classifyIncomeDocument,
  DOCUMENT_KINDS_VERSION,
  DOCUMENT_KINDS_VERSION_KEY,
  incomeValidationTypeOf,
  type IncomeDocumentKind,
  type IncomeValidationType,
} from '../domain/constants/income-validation-documents.js';
import { buildCaixaWeeklySummary, type CaixaWeeklySummary } from '../domain/constants/caixa-weekly-summary.js';
import type { CustomerRegistrationData } from '../domain/constants/customer-registration-fields.constants.js';
import type { RegistrationCepChecker } from '../infra/http/correios-cep.js';
import {
  CaixaConsultResultStatus,
  CaixaRegistrationJob,
  CaixaRegistrationPerson,
  CaixaRegistrationStatus,
  CaixaRegistrationStore,
  CaixaRobotResultStatus,
  CaixaRobotState,
  CaixaRobotStatus,
} from '../domain/interfaces/caixa-registration-store.interface.js';
import {
  DECLARED_INFORMAL_INCOME_KEY,
  DECLARED_INFORMAL_START_KEY,
} from '../domain/constants/caixa-informal-income.js';
import { Logger } from '../domain/interfaces/logger.interface.js';
import { ProposalStore } from '../domain/interfaces/proposal-store.interface.js';
import {
  ExtractDocumentInfoUseCase,
  pdfPasswordCandidates,
  pdfPasswordCandidatesFromPeople,
  pdfPasswordCandidatesFromText,
  pdfPasswordsWrittenIn,
  ProtectedPdfError,
} from '../use-cases/extract-document-info.usecase.js';
import { GenerateCustomerRegistrationReportUseCase } from '../use-cases/generate-customer-registration-report.usecase.js';
import { generateDocumentFileName, getContentTypeByFilename, getFileExtension } from '../utils/file-validator.js';
import {
  INCOME_VALIDATION_FILLING_KEY,
  INCOME_VALIDATION_KEY,
  planIncomeValidationPrefill,
  type SavedIncomeValidation,
  type SavedIncomeValidationDocument,
} from '../domain/constants/income-validation-prefill.js';
import {
  CaixaAgreementLetterService,
  isNameMismatchWithReceita,
  isOtherAgreementBlock,
  isUnblockedReply,
  nameMismatchIssue,
} from './caixa-agreement-letter.service.js';
import { NotificationService } from './notification.service.js';
import { OneDriveService } from './onedrive.service.js';
import { RemittanceDocumentReading } from './remittance-session.service.js';

export interface CaixaRegistrationServiceConfig {
  enabled: boolean;
  defaults: CaixaRegistrationDefaults;
  /** Sem sinal do robô por mais que isso = "desligado" no site. */
  robotOfflineAfterMs: number;
  /** Pedido em `running` por mais que isso volta como falha. */
  runningTimeoutMs: number;
}

/** O que o corretor digitou na proposta e entra no cadastro CAIXA. */
export interface CaixaRegistrationForm {
  cpf?: string;
  email?: string;
  phone?: string;
  additionalInfo?: string;
  /** Renda mensal informal que o cliente declarou (Nova Proposta). */
  informalIncome?: string;
  /** Desde quando o cliente trabalha na atividade informal (Nova Proposta). */
  informalStartDate?: string;
}

/** Renda informal declarada, lida dos campos da Nova Proposta (form_data). */
export function declaredInformalFromForm(
  formData: Record<string, unknown> | undefined,
): Pick<CaixaRegistrationForm, 'informalIncome' | 'informalStartDate'> {
  const read = (key: string) => (typeof formData?.[key] === 'string' ? (formData[key] as string).trim() : '');
  return {
    informalIncome: read(DECLARED_INFORMAL_INCOME_KEY) || undefined,
    informalStartDate: read(DECLARED_INFORMAL_START_KEY) || undefined,
  };
}

export interface CaixaRegistrationSourceDocument {
  filename: string;
  buffer: Buffer;
}

/** Status em que o admin pode editar os dados e mandar de novo para o robô. */
/** Etapas da proposta em que o robô pode mexer no CAIXA Aqui (regra do escritório). */
const ROBOT_PROPOSAL_STATUSES = new Set<string>(['em_analise', 'pendente']);

/** Cadastro já feito no CAIXA Aqui. */
const DONE_STATUSES: CaixaRegistrationStatus[] = ['completed', 'already_registered'];

const REQUEUEABLE_STATUSES: CaixaRegistrationStatus[] = [
  'missing_data',
  'queued',
  'failed',
  'needs_review',
  'blocked',
];

const STATUS_LABELS: Record<CaixaRegistrationStatus, string> = {
  extracting: 'Lendo documentos',
  missing_data: 'Faltam dados',
  queued: 'Na fila do robô',
  running: 'Robô cadastrando',
  completed: 'Cadastrado (conferir)',
  already_registered: 'Já tinha cadastro',
  blocked: 'Cadastro bloqueado',
  failed: 'Falhou',
  needs_review: 'Conferir tela',
};

export function caixaStatusLabel(status: CaixaRegistrationStatus): string {
  return STATUS_LABELS[status];
}

/** Nome de cada pessoa na ordem do cadastro: 0 = proponente principal. */
export interface CaixaAgentActivity {
  robot: { state: string; online: boolean; message: string | null };
  reading: Array<{ id: string; proposalId: string; clientName: string }>;
  running: { id: string; proposalId: string; clientName: string; person: string } | null;
  counts: { queued: number; missingData: number; toReview: number; failed: number; doneToday: number };
  recent: Array<{
    id: string;
    proposalId: string;
    clientName: string;
    status: CaixaRegistrationStatus;
    statusLabel: string;
    updatedAt: string;
  }>;
  /** Validador de renda: preenchimentos da validação (memória deste servidor, zera no deploy). */
  validation: {
    filling: Array<{ proposalId: string; clientName: string }>;
    doneToday: number;
    failedToday: number;
    recent: IncomeValidationRunRecord[];
  };
}

export interface IncomeValidationRunRecord {
  proposalId: string;
  clientName: string;
  documents: number;
  fields: number;
  failed: boolean;
  finishedAt: string;
}

function saoPauloDay(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(date);
}

export function caixaPersonLabel(job: Pick<CaixaRegistrationJob, 'people'>, person: number): string {
  if (person === 0) {
    return 'Proponente principal';
  }

  const entry = job.people[person - 1];
  return entry ? registrationPersonLabel(entry.role) : `Pessoa ${person + 1}`;
}

/** Dados da pessoa: 0 = proponente principal; 1, 2... = cônjuge / 2º proponente. */
export function caixaPersonData(
  job: Pick<CaixaRegistrationJob, 'registrationData' | 'people'>,
  person: number,
): CaixaRegistrationJob['registrationData'] {
  return person === 0 ? job.registrationData : job.people[person - 1]?.registrationData ?? {};
}

/** O que vai para o robô: os dados de quem ele cadastra agora. */
export function caixaRobotView(job: CaixaRegistrationJob) {
  const data = caixaPersonData(job, job.currentPerson);

  return {
    id: job.id,
    proposalId: job.proposalId,
    clientCpf: data['CPF do Cliente'] || (job.currentPerson === 0 ? job.clientCpf : ''),
    clientName: data['Nome do Cliente Completo'] || (job.currentPerson === 0 ? job.clientName : ''),
    attempts: job.attempts,
    data,
  };
}

/** Faltam dados de alguém que o robô ainda vai cadastrar (da pessoa atual em diante)? */
function hasPendingMissing(job: Pick<CaixaRegistrationJob, 'missingFields' | 'people' | 'currentPerson'>): boolean {
  if (job.currentPerson === 0 && job.missingFields.length > 0) {
    return true;
  }

  return job.people.some(
    (person, index) => index + 1 >= job.currentPerson && !person.completed && person.missingFields.length > 0,
  );
}

/** Resumo de quem já foi cadastrado, para a mensagem do pedido. */
function doneSummary(job: Pick<CaixaRegistrationJob, 'people' | 'principalResultMessage'>, upTo: number): string[] {
  const lines: string[] = [];

  if (upTo > 0 && job.principalResultMessage) {
    lines.push(`Proponente principal: ${job.principalResultMessage}`);
  }

  job.people.slice(0, Math.max(0, upTo - 1)).forEach((person) => {
    if (person.completed && person.resultMessage) {
      lines.push(`${registrationPersonLabel(person.role)}: ${person.resultMessage}`);
    }
  });

  return lines;
}

/** Leitura que passa disto é abandonada (marcada como falha) e a fila segue. */
export const EXTRACTION_TIMEOUT_MS = 6 * 60_000;
/** Tempo extra por documento (OCR de PDF escaneado é lento) e o teto da leitura. */
export const EXTRACTION_TIMEOUT_PER_DOCUMENT_MS = 30_000;
export const EXTRACTION_TIMEOUT_MAX_MS = 20 * 60_000;

/** Limite da leitura de uma proposta: cresce com o número de documentos. */
export function extractionTimeoutMs(documentCount: number): number {
  return Math.min(
    EXTRACTION_TIMEOUT_MAX_MS,
    Math.max(EXTRACTION_TIMEOUT_MS, 2 * 60_000 + documentCount * EXTRACTION_TIMEOUT_PER_DOCUMENT_MS),
  );
}
/**
 * "Lendo documentos" sem atualização por mais que isto e fora da fila deste
 * servidor: o servidor reiniciou no meio.
 */
export const STALE_EXTRACTING_MS = 10 * 60_000;
/** Leitura perdida num reinício do servidor e começada de novo (só uma vez). */
const EXTRACTION_RESUMED_MESSAGE = 'O servidor reiniciou durante a leitura: lendo os documentos de novo.';

/** Consulta pedida para a pendência: espera o robô até isto, depois pede só os documentos. */
export const PENDING_CONSULT_WAIT_MS = 15 * 60_000;
/** Consulta recente vale para a pendência (não consulta de novo). */
const RECENT_CONSULT_MS = 6 * 60 * 60_000;

const EXTRACTION_FAILED_MESSAGE =
  'A leitura dos documentos não terminou (documentos grandes demais ou o servidor reiniciou). Use "Ler documentos de novo" ou complete os dados à mão.';

/** form_data sem a marca de "preenchendo a validação de renda". */
function withoutFillingMark(formData: Record<string, unknown> | undefined): Record<string, unknown> {
  const copy = { ...(formData ?? {}) };
  delete copy[INCOME_VALIDATION_FILLING_KEY];
  return copy;
}

/** Marca que o leitor grava quando a IA não respondeu e ficou só a leitura local. */
const AI_READING_FAILED = /a leitura por IA falhou/;

/** Aviso para o admin quando a leitura ficou sem IA (nada foi pedido ao corretor). */
export function aiFailedMessage(extractionEngine: string): string {
  const reason = /key limit exceeded|insufficient credits|\b402\b/i.test(extractionEngine)
    ? 'o limite de gasto da chave do OpenRouter acabou'
    : 'o serviço de IA não respondeu';
  return `A leitura por IA não funcionou agora (${reason}). Os dados abaixo vêm só da leitura local e podem estar incompletos. Nada foi pedido ao corretor: use "Ler documentos de novo" quando a IA voltar.`;
}

/** Quantos comentários do corretor entram na releitura (os mais recentes). */
const BROKER_REPLIES_LIMIT = 10;

/** Informações da proposta + o que o corretor escreveu nos comentários (respostas à pendência). */
export function withBrokerReplies(
  additionalInfo: string | undefined,
  comments: Array<{ authorRole: string; type: string; scope?: string | null; message: string }> = [],
): string {
  const replies = comments
    .filter(
      (comment) =>
        comment.authorRole === 'broker' &&
        (comment.type === 'comment' || comment.type === 'resubmission') &&
        comment.scope !== 'email' &&
        comment.message.trim(),
    )
    .slice(-BROKER_REPLIES_LIMIT)
    .map((comment) => comment.message.trim());
  return [additionalInfo?.trim(), ...replies.map((reply) => `Resposta do corretor: ${reply}`)]
    .filter(Boolean)
    .join('\n');
}

export class CaixaRegistrationService {
  private extractionChain: Promise<void> = Promise.resolve();
  /** Pedidos sendo lidos neste processo (os outros em "extracting" ficaram órfãos). */
  private readonly extractingNow = new Set<string>();

  /** Pedidos esperando a vez na fila de leitura (uma proposta por vez). */
  private readonly waitingExtraction = new Set<string>();

  /** Documento novo: espera mais anexos antes de reler (o corretor manda um por vez). */
  private readonly rereadTimers = new Map<string, ReturnType<typeof setTimeout>>();
  rereadDelayMs = 2 * 60 * 1000;

  constructor(
    private readonly config: CaixaRegistrationServiceConfig,
    private readonly store: CaixaRegistrationStore,
    private readonly proposalStore: ProposalStore,
    private readonly storageService: OneDriveService,
    private readonly extractDocumentInfo: ExtractDocumentInfoUseCase,
    private readonly registrationExtractor: GenerateCustomerRegistrationReportUseCase,
    private readonly notificationService: NotificationService,
    private readonly logger: Logger,
    private readonly agreementLetter?: Pick<
      CaixaAgreementLetterService,
      'sendForProposal' | 'requestDocuments' | 'clearRobotPending'
    >,
    /** Confere nos Correios o CEP lido/editado (PROP-598). */
    private readonly cepChecker?: RegistrationCepChecker,
    /** Lê os valores da simulação anexada, para a validação de renda. */
    private readonly simulationReader?: Pick<OpenRouterSimulationReader, 'read'>,
    /** Abertura da empresa pelo CNPJ: Data de Admissão do sócio com imposto de renda (PROP-621). */
    private readonly companyOpening?: CompanyOpeningLookup,
  ) {}

  /**
   * CEP que não existe nos Correios: troca pelo da mesma rua quando é seguro e
   * escreve em "Alertas do Cadastro" para o operador conferir antes do robô.
   * Com `previous`, só confere se o CEP mudou (alerta apagado não volta).
   */
  private async checkCep(
    data: CustomerRegistrationData,
    previous?: Partial<CustomerRegistrationData>,
  ): Promise<CustomerRegistrationData> {
    const cep = (data.CEP ?? '').replace(/\D/g, '');

    if (!this.cepChecker || cep.length !== 8 || (previous && cep === (previous.CEP ?? '').replace(/\D/g, ''))) {
      return data;
    }

    const check = await this.cepChecker({
      cep,
      street: data['Endereço'] ?? '',
      number: data['Número'] ?? '',
      district: data['Bairro'] ?? '',
      city: data['Município'] ?? '',
      uf: data['UF do Endereço'] ?? '',
    }).catch(() => ({}) as { cep?: string; alert?: string });

    if (!check.alert) {
      return data;
    }

    return {
      ...data,
      ...(check.cep ? { CEP: check.cep } : {}),
      [REGISTRATION_ALERT_FIELD]: appendRegistrationAlert(data[REGISTRATION_ALERT_FIELD], check.alert),
    };
  }

  get enabled(): boolean {
    return this.config.enabled;
  }

  /**
   * Chamado depois que a proposta é salva. Cria o pedido e agenda a leitura
   * dos documentos sem segurar a resposta do envio da proposta.
   */
  async startForProposal(input: {
    proposalId: string;
    proposalCode: string;
    /** Corretor da proposta: recebe no sino a lista de documentos que faltam. */
    brokerUserId?: string;
    clientName: string;
    brokerName: string;
    form: CaixaRegistrationForm;
    documents: CaixaRegistrationSourceDocument[];
    /** Cadastro já concluído antes: a leitura nova para em "Conferir" (não volta sozinha ao robô). */
    previousResult?: string | null;
    /** "Ler documentos de novo": sem pendência nem dado faltando, vai sozinho para a fila do robô. */
    reread?: boolean;
    /** Uso interno: senhas tiradas dos dados lidos das pessoas, para a 2ª leitura (PROP-613). */
    extraPdfPasswords?: string[];
  }): Promise<void> {
    if (!this.config.enabled) {
      return;
    }

    const job = await this.store.createForProposal({
      proposalId: input.proposalId,
      clientCpf: (input.form.cpf ?? '').replace(/\D/g, ''),
      clientName: input.clientName,
    });

    this.scheduleExtraction(job, input);
  }

  /**
   * Lê de novo todos os documentos da proposta (admin). Também serve para
   * propostas enviadas antes do robô existir: cria o pedido se não houver.
   */
  async reextract(input: { proposalId: string; adminUserId: string }): Promise<CaixaRegistrationJob> {
    const proposal = await this.proposalStore.getById({
      brokerUserId: input.adminUserId,
      proposalId: input.proposalId,
    });

    if (!proposal) {
      throw new Error('Proposta não encontrada');
    }

    const job =
      (await this.store.getByProposalId(input.proposalId)) ??
      (await this.store.createForProposal({
        proposalId: proposal.id,
        clientCpf: proposal.client.cpf.replace(/\D/g, ''),
        clientName: proposal.client.name,
      }));
    this.assertStatusIn(job, [...REQUEUEABLE_STATUSES, 'extracting', ...DONE_STATUSES]);
    const alreadyDone = DONE_STATUSES.includes(job.status);
    const previousResult = alreadyDone ? job.resultMessage || job.principalResultMessage || 'Cadastro concluído.' : null;

    const documents: CaixaRegistrationSourceDocument[] = [];

    for (const document of [...proposal.documents, ...proposal.incomeValidationDocuments]) {
      documents.push({
        filename: document.displayName || document.originalFilename,
        buffer: await this.storageService.download(document.storageLocation),
      });
    }

    const updated = await this.store.update(job.id, {
      status: 'extracting',
      resultMessage: null,
    });

    this.scheduleExtraction(updated, {
      proposalId: proposal.id,
      proposalCode: proposal.proposalCode,
      clientName: proposal.client.name,
      brokerName: proposal.brokerName,
      form: {
        cpf: proposal.client.cpf,
        email: proposal.client.email,
        phone: proposal.client.phone,
        // O corretor responde a pendência nos comentários ("a atividade é confeiteira"):
        // a releitura lê junto com as informações da proposta.
        additionalInfo: withBrokerReplies(proposal.additionalInfo, proposal.comments),
        ...declaredInformalFromForm(proposal.formData),
      },
      documents,
      previousResult,
      reread: true,
    });

    return updated;
  }

  async listStatuses(proposalIds: string[]) {
    return this.store.listStatusesByProposalIds(proposalIds);
  }

  async getForProposal(proposalId: string): Promise<CaixaRegistrationJob | null> {
    let job = await this.store.getByProposalId(proposalId);

    if (job?.status === 'extracting') {
      await this.failStaleExtractingJobs();
      job = await this.store.getByProposalId(proposalId);
    }

    return job ? this.pendIfConsultOverdue(job) : job;
  }

  // ---- Pendência de documentos ---------------------------------------------

  /**
   * Faltam documentos. Com CPF e o robô online: consulta o CAIXA Aqui antes,
   * para saber se o cliente está bloqueado por outro convênio e pedir a carta
   * no mesmo comentário. Sem CPF ou com o robô fora: pede só os documentos.
   */
  private async pendDocuments(job: CaixaRegistrationJob, issues: string[]): Promise<void> {
    if (!this.agreementLetter) {
      return;
    }

    try {
      const consult = job.caixaConsult;
      const finishedAt = consult?.status === 'done' && consult.finishedAt ? Date.parse(consult.finishedAt) : NaN;

      if (Number.isFinite(finishedAt) && Date.now() - finishedAt < RECENT_CONSULT_MS) {
        await this.pendFromConsult(job.proposalId, consult!.result, consult!.message, issues);
        return;
      }

      const cpf = (caixaPersonData(job, 0)['CPF do Cliente'] || job.clientCpf || '').replace(/\D/g, '');
      const robot = await this.getRobotStatusForSite();

      if (cpf.length !== 11 || !robot.online || robot.state === 'logged_out') {
        await this.agreementLetter.requestDocuments(job.proposalId, issues);
        return;
      }

      // Consulta já pedida pelo admin e ainda não terminou: só marca para a pendência.
      const caixaConsult =
        consult && consult.status !== 'done'
          ? { ...consult, forPending: true }
          : {
              status: 'queued' as const,
              requestedAt: new Date().toISOString(),
              requestedBy: 'pendencia-documentos',
              startedAt: null,
              finishedAt: null,
              result: null,
              message: null,
              snapshot: null,
              screenshotPath: consult?.screenshotPath ?? null,
              forPending: true,
            };
      await this.store.update(job.id, { caixaConsult });
      this.logger.info('Cadastro CAIXA: faltam documentos, consultando o CAIXA Aqui antes da pendência', {
        proposalId: job.proposalId,
      });
    } catch (error) {
      this.logger.warn('Cadastro CAIXA: falha ao preparar a pendência de documentos', {
        proposalId: job.proposalId,
        error: error instanceof Error ? error.message : String(error),
      });
      await this.agreementLetter.requestDocuments(job.proposalId, issues).catch(() => undefined);
    }
  }

  /**
   * Bloqueado por outro convênio: pede a carta junto com os documentos (ou,
   * com a carta anexada, manda para a agência e pede os documentos).
   * Outros resultados: pede só os documentos.
   */
  private async pendFromConsult(
    proposalId: string,
    result: string | null,
    message: string | null,
    issues: string[],
  ): Promise<void> {
    if (!this.agreementLetter) {
      return;
    }

    if (result === 'blocked' && isOtherAgreementBlock(message)) {
      const info = await this.agreementLetter.sendForProposal(proposalId, [], issues);
      this.logger.info('Cadastro CAIXA: consulta achou outro convênio', { proposalId, result: info.trim() });
      return;
    }

    if (issues.length > 0) {
      await this.agreementLetter.requestDocuments(proposalId, issues);
    }
  }

  /** Robô não fez a consulta da pendência a tempo: pede só os documentos. */
  private async pendIfConsultOverdue(job: CaixaRegistrationJob): Promise<CaixaRegistrationJob> {
    const consult = job.caixaConsult;

    if (!consult?.forPending || consult.status === 'done' || !this.agreementLetter) {
      return job;
    }

    if (Date.now() - Date.parse(consult.requestedAt) < PENDING_CONSULT_WAIT_MS) {
      return job;
    }

    const updated = await this.store.update(job.id, { caixaConsult: { ...consult, forPending: false } });
    await this.agreementLetter.requestDocuments(job.proposalId, job.documentIssues ?? []);
    return updated;
  }

  /**
   * Resposta da agência ao e-mail "Desbloquear cadastro" dizendo que desbloqueou:
   * a proposta volta para Em análise e o robô tenta concluir o cadastro de novo
   * (pedido do escritório, PROP-585). Só age se o cadastro está parado por
   * "outro convênio".
   */
  async handleAgencyReply(input: { proposalId: string; subject: string; text: string }): Promise<void> {
    if (!this.config.enabled || !isUnblockedReply(input.subject, input.text)) {
      return;
    }

    try {
      const job = await this.store.getByProposalId(input.proposalId);

      if (!job || job.status !== 'blocked' || !isOtherAgreementBlock(job.resultMessage)) {
        return;
      }

      const [adminUserId] = await this.notificationService.listAdminUserIds();

      if (!adminUserId) {
        return;
      }

      const proposal = await this.proposalStore.getById({ brokerUserId: adminUserId, proposalId: input.proposalId });

      if (proposal && proposal.status !== 'em_analise') {
        const result = await this.proposalStore.update({
          proposalId: input.proposalId,
          brokerUserId: adminUserId,
          status: 'em_analise',
        });
        const effects = result?.effects;

        if (effects?.statusChangedTo) {
          await this.safeNotify(() =>
            this.notificationService.notifyBrokerAboutStatusChanged({
              proposalId: input.proposalId,
              proposalCode: effects.proposalCode,
              brokerUserId: effects.brokerUserId,
              nextStatus: effects.statusChangedTo!,
            }),
          );
        }
      }

      await this.retry({ proposalId: input.proposalId, adminUserId });
      await this.proposalStore.appendAuditComment({
        proposalId: input.proposalId,
        actorUserId: adminUserId,
        actorRole: 'admin',
        actorName: 'Robô CAIXA',
        message:
          'A agência respondeu que o cadastro foi desbloqueado: a proposta voltou para Em análise e o robô vai tentar concluir o cadastro no CAIXA Aqui.',
      });
      this.logger.info('Cadastro CAIXA: agência desbloqueou; nova tentativa na fila', { proposalId: input.proposalId });
    } catch (error) {
      this.logger.error('Cadastro CAIXA: falha ao tratar o desbloqueio da agência', {
        proposalId: input.proposalId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Admin corrige/completa os dados. Se nada faltar, o pedido volta para a
   * fila; `sendToRobot: false` só salva.
   */
  async updateData(input: {
    proposalId: string;
    data: Record<string, unknown>;
    sendToRobot: boolean;
    /** 0 = proponente principal; 1, 2... = cônjuge / 2º proponente. */
    person?: number;
  }): Promise<CaixaRegistrationJob> {
    const job = await this.requireJob(input.proposalId);
    this.assertStatusIn(job, REQUEUEABLE_STATUSES);
    const person = input.person ?? 0;

    if (person < 0 || person > job.people.length) {
      throw new Error('Pessoa do cadastro não encontrada');
    }

    const previous = caixaPersonData(job, person);
    const edited = await this.checkCep(
      applyCaixaDefaults({ ...previous, ...sanitizeRegistrationData(input.data) }, this.config.defaults),
      previous,
    );
    const registrationData = person === 0 ? edited : job.registrationData;
    const missingFields = person === 0 ? findMissingCaixaFields(edited) : job.missingFields;
    const people = job.people.map((entry, index) =>
      index === person - 1 ? { ...entry, registrationData: edited, missingFields: findMissingCaixaFields(edited) } : entry,
    );
    let status: CaixaRegistrationStatus = job.status;

    if (hasPendingMissing({ missingFields, people, currentPerson: job.currentPerson })) {
      status = 'missing_data';
    } else if (input.sendToRobot) {
      status = 'queued';
    } else if (job.status === 'missing_data') {
      status = 'queued';
    }

    return this.store.update(job.id, {
      registrationData,
      people,
      missingFields,
      clientCpf: registrationData['CPF do Cliente'] || job.clientCpf,
      status,
      resultMessage: status === 'queued' ? null : job.resultMessage,
      editedByAdmin: true,
    });
  }

  /** Tira o cônjuge / 2º proponente do cadastro (a leitura achou alguém que não é proponente). */
  async removePerson(input: { proposalId: string; person: number }): Promise<CaixaRegistrationJob> {
    const job = await this.requireJob(input.proposalId);
    this.assertStatusIn(job, REQUEUEABLE_STATUSES);

    if (input.person < 1 || input.person > job.people.length) {
      throw new Error('Pessoa do cadastro não encontrada');
    }

    const people = job.people.filter((_, index) => index !== input.person - 1);
    let currentPerson = input.person < job.currentPerson ? job.currentPerson - 1 : job.currentPerson;
    let status: CaixaRegistrationStatus = job.status;
    let resultMessage = job.resultMessage;

    if (currentPerson > people.length) {
      // Era a última pessoa que faltava: quem sobrou já está cadastrado.
      currentPerson = people.length;
      status = 'completed';
      resultMessage = doneSummary({ ...job, people }, currentPerson + 1).join('\n\n') || job.principalResultMessage;
    } else if (hasPendingMissing({ missingFields: job.missingFields, people, currentPerson })) {
      status = 'missing_data';
    } else if (job.status === 'missing_data') {
      status = 'queued';
    }

    return this.store.update(job.id, { people, currentPerson, status, resultMessage, editedByAdmin: true });
  }

  /**
   * Admin pede para o robô tentar o cadastro de novo com os dados salvos,
   * qualquer que tenha sido o resultado anterior. Só não vale enquanto os
   * documentos estão sendo lidos ou o robô está no meio do cadastro.
   */
  async retry(input: { proposalId: string; adminUserId: string }): Promise<CaixaRegistrationJob> {
    const job = await this.requireJob(input.proposalId);
    this.assertStatusIn(job, [...REQUEUEABLE_STATUSES, 'completed', 'already_registered']);

    // Tudo já cadastrado: "tentar de novo" recomeça pelo proponente principal.
    const restart = job.status === 'completed' || job.status === 'already_registered';
    const currentPerson = restart ? 0 : job.currentPerson;
    const people = restart ? job.people.map((person) => ({ ...person, completed: false, resultMessage: null })) : job.people;
    const registrationData = applyCaixaDefaults(job.registrationData, this.config.defaults);
    const missingFields = findMissingCaixaFields(registrationData);

    if (hasPendingMissing({ missingFields, people, currentPerson })) {
      return this.store.update(job.id, {
        registrationData,
        missingFields,
        people,
        currentPerson,
        ...(restart ? { principalResultMessage: null } : {}),
        status: 'missing_data',
        resultMessage: 'Complete os campos que faltam para o robô tentar de novo.',
      });
    }

    this.logger.info('Cadastro CAIXA: admin pediu nova tentativa', {
      proposalId: input.proposalId,
      previousStatus: job.status,
      adminUserId: input.adminUserId,
    });

    return this.store.update(job.id, {
      registrationData,
      missingFields,
      people,
      currentPerson,
      ...(restart ? { principalResultMessage: null } : {}),
      status: 'queued',
      resultMessage: restart ? null : doneSummary(job, currentPerson).join('\n\n') || null,
      claimedAt: null,
      finishedAt: null,
      reviewedAt: null,
      reviewedBy: null,
    });
  }

  async markReviewed(input: { proposalId: string; adminUserId: string }): Promise<CaixaRegistrationJob> {
    const job = await this.requireJob(input.proposalId);
    this.assertStatusIn(job, ['completed', 'already_registered']);

    return this.store.update(job.id, {
      reviewedAt: new Date().toISOString(),
      reviewedBy: input.adminUserId,
    });
  }

  /** Print do último cadastro, ou da última consulta no CAIXA Aqui (`consult`). */
  async getScreenshot(proposalId: string, consult = false): Promise<Buffer | null> {
    const job = await this.store.getByProposalId(proposalId);
    const path = consult ? job?.caixaConsult?.screenshotPath : job?.screenshotPath;

    if (!path) {
      return null;
    }

    return this.storageService.download(path);
  }

  // ---- Robô -------------------------------------------------------------

  async claimNextForRobot(): Promise<CaixaRegistrationJob | null> {
    await this.failStaleRunningJobs();
    await this.failStaleExtractingJobs();

    const robotStatus = await this.store.getRobotStatus();

    // Com a sessão caída o robô não deve pegar nada (evita pedido preso em running).
    if (robotStatus?.state === 'logged_out') {
      return null;
    }

    return this.store.claimNextQueued((job) => this.proposalAllowsRobot(job.proposalId));
  }

  /**
   * Regra do escritório: o robô só mexe no CAIXA Aqui com a proposta em "Em análise"
   * ou "Pendente". Nas outras etapas o pedido fica na fila, esperando.
   */
  private async proposalAllowsRobot(proposalId: string): Promise<boolean> {
    try {
      const [adminUserId] = await this.notificationService.listAdminUserIds();

      if (!adminUserId) {
        return false;
      }

      const proposal = await this.proposalStore.getById({ brokerUserId: adminUserId, proposalId });
      return !!proposal && ROBOT_PROPOSAL_STATUSES.has(proposal.status);
    } catch (error) {
      this.logger.warn('caixa_registration.proposal_status_check_failed', {
        proposalId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  async reportRobotResult(input: {
    jobId: string;
    status: CaixaRobotResultStatus;
    message: string;
    screenshotBase64?: string;
  }): Promise<CaixaRegistrationJob> {
    const job = await this.store.getById(input.jobId);

    if (!job) {
      throw new Error('Pedido de cadastro não encontrado');
    }

    if (job.status !== 'running') {
      throw new Error(`Pedido de cadastro não está em execução (situação: ${job.status})`);
    }

    const screenshotPath = input.screenshotBase64
      ? await this.saveScreenshot(job, input.screenshotBase64)
      : job.screenshotPath;

    // Cadastro concluído: a tela final do CAIXA Aqui é a ficha cadastro (protocolo,
    // dados e assinaturas). Vai para a proposta, para a validação de renda.
    if (input.status === 'completed' && input.screenshotBase64) {
      await this.attachRegistrationForm(job, input.screenshotBase64);
    }

    if (input.status === 'session_lost') {
      return this.store.update(job.id, {
        status: 'queued',
        claimedAt: null,
        // Não conta como tentativa: a culpa foi da sessão, não do pedido.
        attempts: Math.max(0, job.attempts - 1),
        resultMessage: input.message,
        screenshotPath,
      });
    }

    // Cliente atendido por outro convênio: manda a carta de cancelamento para a agência.
    const letterInfo =
      input.status === 'blocked' && this.agreementLetter && isOtherAgreementBlock(input.message)
        ? await this.agreementLetter.sendForProposal(job.proposalId, [], job.documentIssues ?? [])
        : '';

    const message = `${input.message}${letterInfo}`;
    const success = input.status === 'completed' || input.status === 'already_registered';
    const current = job.currentPerson;
    const people = job.people.map((person, index) =>
      index === current - 1 ? { ...person, resultMessage: message, completed: success } : person,
    );
    const principalResultMessage = current === 0 && success ? message : job.principalResultMessage;

    // Concluiu uma pessoa e ainda há outra: passa para a próxima (cônjuge / 2º proponente).
    if (success && current < job.people.length) {
      const next = current + 1;
      const advanced = { ...job, people, principalResultMessage, currentPerson: next };
      const nextMissing = people[next - 1]!.missingFields.length > 0;
      const updated = await this.store.update(job.id, {
        status: nextMissing ? 'missing_data' : 'queued',
        people,
        currentPerson: next,
        principalResultMessage,
        resultMessage: [
          ...doneSummary(advanced, next),
          nextMissing
            ? `Faltam dados de ${caixaPersonLabel(job, next)} para o robô continuar.`
            : `Agora o robô cadastra: ${caixaPersonLabel(job, next)}.`,
        ].join('\n\n'),
        screenshotPath,
        claimedAt: null,
        attempts: 0,
      });

      this.logger.info('Cadastro CAIXA: pessoa concluída, seguindo para a próxima', {
        proposalId: job.proposalId,
        concluida: caixaPersonLabel(job, current),
        proxima: caixaPersonLabel(job, next),
      });

      if (nextMissing) {
        await this.notifyResult(updated);
      }

      return updated;
    }

    const withPeople = job.people.length > 0;
    const updated = await this.store.update(job.id, {
      status: input.status,
      ...(withPeople ? { people, principalResultMessage } : {}),
      resultMessage: withPeople
        ? [...doneSummary({ ...job, people, principalResultMessage }, current), `${caixaPersonLabel(job, current)}: ${message}`].join('\n\n')
        : message,
      screenshotPath,
      finishedAt: new Date().toISOString(),
    });

    await this.notifyResult(updated);

    // Nome diferente do CPF na Receita: pede ao corretor o documento atualizado
    // e a correção na Receita, com a proposta em Pendente.
    if (!success && this.agreementLetter && isNameMismatchWithReceita(input.message)) {
      const name = caixaPersonData(job, current)['Nome do Cliente Completo'];
      await this.agreementLetter.requestDocuments(job.proposalId, [nameMismatchIssue(caixaPersonLabel(job, current), name)]);
      this.logger.info('Cadastro CAIXA: nome divergente da Receita, proposta em pendência', {
        proposalId: job.proposalId,
        pessoa: caixaPersonLabel(job, current),
      });
    }

    return updated;
  }

  async robotHeartbeat(input: {
    state: CaixaRobotState;
    message: string | null;
    robotVersion: string | null;
  }): Promise<CaixaRobotStatus> {
    const previous = await this.store.getRobotStatus();
    const stateChanged = previous?.state !== input.state;
    const saved = await this.store.saveRobotStatus({ ...input, stateChanged });

    if (stateChanged && input.state === 'logged_out') {
      await this.safeNotify(() =>
        this.notificationService.notifyAdminsAboutCaixaRobotSessionLost(
          input.message ??
            'O robô voltou para a tela de login do CAIXA Aqui. Qualquer admin pode entrar pelo site (Propostas → "Entrar no CAIXA Aqui"); os cadastros ficam na fila até lá.',
        ),
      );
    }

    return saved;
  }

  /** O admin trocou o computador do robô: passa a valer a situação do novo, sem aviso de "sessão caiu". */
  async adoptRobotStatus(input: { state: CaixaRobotState; message: string | null; robotVersion: string | null }): Promise<void> {
    await this.store.saveRobotStatus({ ...input, stateChanged: true });
  }

  /**
   * Sala dos agentes (site, só admin): o que o robô e a leitura de documentos
   * estão fazendo agora, a fila e o que aconteceu nas últimas 24 h.
   */
  async getAgentActivity(): Promise<CaixaAgentActivity> {
    const [robot, jobs] = await Promise.all([
      this.getRobotStatusForSite(),
      this.store.listForActivity(new Date(Date.now() - 24 * 60 * 60_000), 200),
    ]);
    const today = saoPauloDay(new Date());
    const running = jobs.find((job) => job.status === 'running');
    const count = (...statuses: CaixaRegistrationStatus[]) =>
      jobs.filter((job) => statuses.includes(job.status)).length;

    return {
      robot: {
        state: robot.state,
        online: robot.online,
        message: 'message' in robot ? robot.message : null,
      },
      reading: jobs
        .filter((job) => job.status === 'extracting')
        .map((job) => ({ id: job.id, proposalId: job.proposalId, clientName: job.clientName })),
      running: running
        ? {
            id: running.id,
            proposalId: running.proposalId,
            clientName:
              caixaPersonData(running, running.currentPerson)['Nome do Cliente Completo'] ||
              running.clientName,
            person: caixaPersonLabel(running, running.currentPerson),
          }
        : null,
      counts: {
        queued: count('queued'),
        missingData: count('missing_data'),
        toReview: count('needs_review', 'blocked'),
        failed: count('failed'),
        doneToday: jobs.filter(
          (job) =>
            (job.status === 'completed' || job.status === 'already_registered') &&
            job.finishedAt !== null &&
            saoPauloDay(new Date(job.finishedAt)) === today,
        ).length,
      },
      recent: jobs.slice(0, 10).map((job) => ({
        id: job.id,
        proposalId: job.proposalId,
        clientName: job.clientName,
        status: job.status,
        statusLabel: caixaStatusLabel(job.status),
        updatedAt: job.updatedAt,
      })),
      validation: this.incomeValidationActivity(today),
    };
  }

  /** O que o validador de renda está fazendo e fez hoje (Sala dos agentes). */
  private incomeValidationActivity(today: string): CaixaAgentActivity['validation'] {
    const todays = this.validationRuns.filter((run) => saoPauloDay(new Date(run.finishedAt)) === today);
    return {
      filling: [...this.validationFilling.entries()].map(([proposalId, clientName]) => ({ proposalId, clientName })),
      doneToday: todays.filter((run) => !run.failed).length,
      failedToday: todays.filter((run) => run.failed).length,
      recent: this.validationRuns.slice(0, 10),
    };
  }

  async getRobotStatusForSite(): Promise<
    (CaixaRobotStatus & { online: boolean }) | { state: 'never_seen'; online: false }
  > {
    const status = await this.store.getRobotStatus();

    if (!status) {
      return { state: 'never_seen', online: false };
    }

    const online = Date.now() - new Date(status.lastSeenAt).getTime() < this.config.robotOfflineAfterMs;

    return { ...status, online };
  }

  // ---- Interno ----------------------------------------------------------

  private scheduleExtraction(
    job: CaixaRegistrationJob,
    input: Parameters<CaixaRegistrationService['startForProposal']>[0],
  ): void {
    // Uma leitura por vez: OCR e IA são pesados e o servidor é compartilhado com o bot.
    // Quem espera a vez não conta como "travado" (ver failStaleExtractingJobs).
    this.waitingExtraction.add(job.id);
    this.extractionChain = this.extractionChain
      .then(() => {
        this.waitingExtraction.delete(job.id);
        return this.runExtractionWithTimeout(job, input);
      })
      .catch((error) => {
        this.logger.error('Falha inesperada na fila de leitura do cadastro CAIXA', {
          proposalId: input.proposalId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }

  private async runExtractionWithTimeout(
    job: CaixaRegistrationJob,
    input: Parameters<CaixaRegistrationService['startForProposal']>[0],
  ): Promise<void> {
    const run = { abandoned: false };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), extractionTimeoutMs(input.documents.length));
    });
    this.extractingNow.add(job.id);

    try {
      const result = await Promise.race([
        this.runExtraction(job, input, run).then(() => 'done' as const),
        timeout,
      ]);

      if (result === 'timeout') {
        run.abandoned = true; // o resultado atrasado, se vier, é ignorado
        this.logger.error('Cadastro CAIXA: leitura passou do tempo limite', {
          proposalId: input.proposalId,
          documents: input.documents.length,
          timeoutMs: extractionTimeoutMs(input.documents.length),
        });
        await this.failExtraction(job.id, input.proposalCode);
      }
    } finally {
      clearTimeout(timer);
      this.extractingNow.delete(job.id);
    }
  }

  private async failExtraction(jobId: string, proposalCode?: string): Promise<void> {
    const failed = await this.store.update(jobId, {
      status: 'failed',
      resultMessage: EXTRACTION_FAILED_MESSAGE,
    });
    await this.notifyResult(failed, proposalCode);
  }

  /** Servidor reiniciou no meio da leitura: o pedido não fica preso em "Lendo documentos". */
  private async failStaleExtractingJobs(): Promise<void> {
    const stale = await this.store.listStaleExtracting(new Date(Date.now() - STALE_EXTRACTING_MS));

    for (const job of stale) {
      if (!this.extractingNow.has(job.id) && !this.waitingExtraction.has(job.id)) {
        await this.resumeOrFailExtraction(job);
      }
    }
  }

  /**
   * Servidor acabou de subir: leitura que estava em andamento se perdeu no
   * reinício. Começa de novo na hora, em vez de esperar 10 min e falhar.
   */
  async resumeInterruptedExtractions(): Promise<void> {
    if (!this.config.enabled) {
      return;
    }

    try {
      const lost = await this.store.listStaleExtracting(new Date());

      for (const job of lost) {
        if (!this.extractingNow.has(job.id) && !this.waitingExtraction.has(job.id)) {
          await this.resumeOrFailExtraction(job);
        }
      }
    } catch (error) {
      this.logger.warn('Cadastro CAIXA: não consegui retomar as leituras interrompidas', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Retoma uma vez; se já foi retomada e perdeu de novo, falha (evita repetir sem fim). */
  private async resumeOrFailExtraction(job: CaixaRegistrationJob): Promise<void> {
    const [adminUserId] = await this.notificationService.listAdminUserIds().catch(() => [] as string[]);

    if (job.resultMessage === EXTRACTION_RESUMED_MESSAGE || !adminUserId) {
      await this.failExtraction(job.id);
      return;
    }

    try {
      await this.reextract({ proposalId: job.proposalId, adminUserId });
      await this.store.update(job.id, { resultMessage: EXTRACTION_RESUMED_MESSAGE });
      this.logger.info('Cadastro CAIXA: leitura interrompida, lendo de novo', { proposalId: job.proposalId });
    } catch (error) {
      this.logger.warn('Cadastro CAIXA: não consegui retomar a leitura', {
        proposalId: job.proposalId,
        error: error instanceof Error ? error.message : String(error),
      });
      await this.failExtraction(job.id);
    }
  }

  private async runExtraction(
    job: CaixaRegistrationJob,
    input: Parameters<CaixaRegistrationService['startForProposal']>[0],
    run: { abandoned: boolean } = { abandoned: false },
  ): Promise<void> {
    try {
      const readings: RemittanceDocumentReading[] = [];
      const receivedAt = new Date().toISOString();
      // PDF com senha (extrato, contracheque): tenta o começo do CPF do cliente;
      // se não abrir, pula só esse arquivo e pede ao corretor sem senha (PROP-607).
      // Senha escrita pelo corretor nos comentários vem primeiro ("senha: 12345").
      const pdfPasswords = [
        ...new Set([
          ...pdfPasswordsWrittenIn(input.form.additionalInfo),
          ...pdfPasswordCandidates(input.form.cpf),
          ...(input.extraPdfPasswords ?? []),
        ]),
      ];
      const lockedSources: typeof input.documents = [];

      const readSource = async (source: (typeof input.documents)[number], passwords: string[]) => {
        const extension = getFileExtension(source.filename);
        const document = new Document(source.filename, extension, source.buffer, 'effectus-site', new Date());
        let reading: Awaited<ReturnType<ExtractDocumentInfoUseCase['execute']>>;
        try {
          reading = await this.extractDocumentInfo.execute({
            document,
            filename: source.filename,
            clientName: input.clientName,
            brokerName: input.brokerName,
            pdfPasswords: passwords,
          });
        } catch (error) {
          if (!(error instanceof ProtectedPdfError)) throw error;
          return 'locked' as const;
        }

        if (reading) {
          readings.push({
            filename: source.filename,
            originalName: source.filename,
            extension,
            text: reading.text,
            confidence: reading.confidence,
            receivedAt,
            visionInputs: reading.visionInputs,
          });
        }
        return 'read' as const;
      };

      for (const source of input.documents) {
        if ((await readSource(source, pdfPasswords)) === 'locked') lockedSources.push(source);
      }

      // Segunda tentativa (PROP-613): CPFs e datas de nascimento achados nos outros
      // documentos (cônjuge, 2º proponente, senha pela data de nascimento).
      const protectedFiles: string[] = [];
      const lockedAfterText: typeof input.documents = [];
      let textPasswords: string[] = [];
      if (lockedSources.length > 0) {
        const tried = new Set(pdfPasswords);
        textPasswords = pdfPasswordCandidatesFromText(
          [input.form.additionalInfo ?? '', ...readings.map((reading) => reading.text)],
        ).filter((password) => !tried.has(password));

        for (const source of lockedSources) {
          if (textPasswords.length === 0 || (await readSource(source, textPasswords)) === 'locked') {
            protectedFiles.push(source.filename);
            lockedAfterText.push(source);
          }
        }
      }

      const session = {
        id: randomUUID(),
        chatId: `proposal:${input.proposalId}`,
        clientName: input.clientName,
        brokerName: input.brokerName,
        startedAt: receivedAt,
        additionalMessages: input.form.additionalInfo ? [input.form.additionalInfo] : [],
        documentReadings: readings,
      };
      const { data: extracted, extractionEngine } =
        await this.registrationExtractor.extractRegistrationData(session);
      const civilCertificate = hasCivilCertificate(readings);
      const payslipAttached = readings.some(
        (reading) => classifyIncomeDocument(reading.originalName, reading.text) === 'contracheque',
      );

      // Leitura nova: os alertas da Effectus recomeçam (o CEP é conferido de novo).
      const checkedData = await this.checkCep({
        ...applyCaixaDefaults(
        applyCaixaExtractionRules(
          applyProposalFormOverrides(extracted, { ...input.form, name: input.clientName }),
          {
            additionalInfo: input.form.additionalInfo,
            hasCivilCertificate: civilCertificate,
            declaredInformalIncome: input.form.informalIncome,
            declaredInformalStart: input.form.informalStartDate,
            payslipAttached,
          },
        ),
        this.config.defaults,
        ),
        [REGISTRATION_ALERT_FIELD]: '',
      });
      // Motorista de aplicativo: renda formal pelos 4 últimos extratos do aplicativo.
      const appDriver = applyAppDriverIncome(checkedData, {
        documents: readings,
        additionalInfo: input.form.additionalInfo,
        declaredStart: input.form.informalStartDate,
      });
      const clientData = await fillIncomeTaxAdmission(appDriver.data, {
        declaredStart: input.form.informalStartDate,
        companyOpening: this.companyOpening,
      });

      // Cônjuge ou segundo proponente: o principal é quem tem a (maior) renda.
      const otherExtracted = await this.extractOtherPerson(session, clientData, input.proposalId);
      const otherAppDriver = otherExtracted
        ? applyAppDriverIncome(
            applyCaixaDefaults(
              applyCaixaExtractionRules(otherExtracted, { hasCivilCertificate: civilCertificate, otherPerson: true, payslipAttached }),
              this.config.defaults,
            ),
            { documents: readings, who: `de ${otherExtracted['Nome do Cliente Completo'] || '2º proponente'}` },
          )
        : undefined;
      const otherData = otherAppDriver
        ? await fillIncomeTaxAdmission(otherAppDriver.data, { companyOpening: this.companyOpening })
        : undefined;
      const appDriverIssues = input.previousResult ? [] : [...appDriver.issues, ...(otherAppDriver?.issues ?? [])];
      const arranged = arrangeRegistrationPeople(clientData, otherData);
      const registrationData = arranged.principal;
      const people: CaixaRegistrationPerson[] = arranged.second
        ? [
            {
              role: arranged.second.role,
              registrationData: arranged.second.data,
              missingFields: findMissingCaixaFields(arranged.second.data),
              resultMessage: null,
              completed: false,
            },
          ]
        : [];
      // PDF ainda trancado: tenta o CPF e o nascimento que a leitura achou de cada
      // pessoa (o do cônjuge pode estar só na foto do documento, PROP-613). Abriu:
      // lê tudo de novo uma vez, já com esse arquivo.
      if (lockedAfterText.length > 0 && !input.extraPdfPasswords) {
        const tried = new Set([...pdfPasswords, ...textPasswords]);
        const fromPeople = pdfPasswordCandidatesFromPeople([registrationData, arranged.second?.data, otherExtracted]).filter(
          (password) => !tried.has(password),
        );
        if (fromPeople.length > 0 && (await this.opensWithAny(lockedAfterText, fromPeople, input))) {
          if (run.abandoned) return;
          this.logger.info('Cadastro CAIXA: PDF com senha abriu com o CPF/nascimento lido das pessoas; lendo de novo', {
            proposalId: input.proposalId,
          });
          await this.runExtraction(job, { ...input, extraPdfPasswords: fromPeople }, run);
          return;
        }
      }

      const missingFields = findMissingCaixaFields(registrationData);
      // Tipo de cada documento lido: a validação de renda põe cada um no lugar certo.
      const documentKinds: Record<string, string> = {
        ...Object.fromEntries(
          readings.map((reading) => [reading.originalName, classifyIncomeDocument(reading.originalName, reading.text)]),
        ),
        [DOCUMENT_KINDS_VERSION_KEY]: DOCUMENT_KINDS_VERSION,
      };
      const simulationValues = await this.readSimulationValues(readings, documentKinds);
      const attachedKinds = readings.map((reading) => documentKinds[reading.originalName]!);
      // Documento anexado pela metade ou ilegível: pede inteiro. Depois do cadastro
      // concluído não: a releitura é só para o admin conferir.
      const incompleteIssues = (data: typeof registrationData, missing: string[], who?: string) =>
        input.previousResult || readings.length === 0
          ? []
          : incompleteDocumentIssues(
              withoutAppDriverFields(data, missing),
              {
                identity: hasIdentityDocument(data, attachedKinds),
                residence: hasResidenceDocument(data, attachedKinds),
                payslip: attachedKinds.includes('contracheque'),
                expiredCnh: expiredCnhDate(data),
              },
              who,
            );
      const documentIssues = [
        ...protectedFiles.map(
          (name) =>
            `Arquivo "${name}": está com senha e não abriu com o CPF dos participantes. Informe a senha deste anexo nos comentários (ex.: "senha do ${name}: 12345") ou mande o mesmo documento sem senha.`,
        ),
        ...findDocumentIssues(registrationData, {
        hasCivilCertificate: civilCertificate,
        // Estado civil lido dos documentos (antes da regra do solteiro) e o que o corretor escreveu.
        civilStatusHints: [extracted['Estado Civil'] ?? '', input.form.additionalInfo ?? ''],
        hasSpouse: arranged.second?.role === 'conjuge',
        documentsRead: readings.length,
        // Tudo que vai para o CAIXA Aqui precisa do documento anexado para conferir.
        attachedKinds,
          dataFromAttachments: true,
        }).filter((issue) => appDriverIssues.length === 0 || !issue.startsWith('Comprovante de renda')),
        // Aplicativo: mês de extrato que falta e desde quando trabalha nele.
        ...appDriverIssues,
        ...incompleteIssues(registrationData, missingFields),
        // Renda informal pela metade: pede ao corretor o que falta (atividade, início, valor).
        ...informalIncomeIssues(missingFields),
        // Imposto de renda não traz a Data de Admissão: pergunta o que não foi achado.
        ...(input.previousResult ? [] : [...incomeTaxDocumentIssues(registrationData), ...incomeTaxAdmissionIssues(registrationData)]),
        ...(input.previousResult
          ? []
          : people.flatMap(({ registrationData: other }) => {
              const who = other['Nome do Cliente Completo'] ? `de ${other['Nome do Cliente Completo']}` : 'do 2º proponente';
              return [...incomeTaxDocumentIssues(other, who), ...incomeTaxAdmissionIssues(other, who)];
            })),
        // Renda só de BPC/LOAS ou Bolsa Família: a Caixa não aceita.
        ...notAcceptedBenefitIssues(registrationData, {
          texts: readings.map((reading) => reading.text),
          attachedKinds,
        }),
        ...people.flatMap((person) =>
          informalIncomeIssues(
            person.missingFields,
            person.registrationData['Nome do Cliente Completo']
              ? `de ${person.registrationData['Nome do Cliente Completo']}`
              : 'do 2º proponente',
          ),
        ),
        ...people.flatMap((person) =>
          incompleteIssues(
            person.registrationData as typeof registrationData,
            // O endereço do 2º proponente é o do principal: não pede duas vezes.
            person.missingFields.filter((field) => !missingFields.includes(field) || !/^(CEP|Endereço|Número|Bairro)$|Comprovante de Residência$/.test(field)),
            person.registrationData['Nome do Cliente Completo']
              ? `de ${person.registrationData['Nome do Cliente Completo']}`
              : 'do 2º proponente',
          ),
        ),
      ];
      const missing = hasPendingMissing({ missingFields, people, currentPerson: 0 });
      // Já cadastrado antes: o admin confere e decide se manda atualizar no CAIXA Aqui.
      // Leitura de novo sem nenhuma pendência nem dado faltando: vai sozinha para a
      // fila do robô (sem esperar o admin clicar em "Salvar e enviar ao robô").
      // Regra do escritório: o robô só cadastra com os documentos anexados para conferir.
      // IA fora (limite da chave, provedor caído): só a leitura local, que não
      // acha boa parte dos dados. Não pede nada ao corretor nem põe em Pendente;
      // o admin lê de novo quando a IA voltar (PROP-608).
      const aiFailed = AI_READING_FAILED.test(extractionEngine);
      const missingDocuments = !input.previousResult && documentIssues.length > 0;
      const status: CaixaRegistrationStatus = missing || missingDocuments
        ? 'missing_data'
        : input.previousResult || aiFailed
          ? 'needs_review'
          : 'queued';
      const rereadMessage = aiFailed
        ? aiFailedMessage(extractionEngine)
        : missingDocuments && !missing
        ? 'Faltam documentos nos anexos (veja "Documentos pendentes"): o pedido foi para o corretor e o robô só cadastra depois que ele anexar.'
        : input.previousResult
        ? `Documentos lidos de novo depois do cadastro. Confira os dados e, se quiser atualizar no CAIXA Aqui, use "Tentar cadastrar de novo no CAIXA Aqui". Cadastro anterior: ${input.previousResult}`
        : input.reread && missing
          ? `Documentos lidos de novo, mas ainda faltam dados: o pedido não foi para o robô. ${
              missingDocuments
                ? 'O que falta foi pedido ao corretor (veja "Documentos pendentes").'
                : 'Confira os campos destacados.'
            }`
        : input.reread
          ? 'Documentos lidos de novo e sem pendências: enviado sozinho para o robô cadastrar no CAIXA Aqui.'
          : null;

      if (run.abandoned) {
        return;
      }

      const updated = await this.store.update(job.id, {
        registrationData,
        people,
        currentPerson: 0,
        principalResultMessage: null,
        missingFields,
        documentIssues,
        documentKinds,
        simulationValues,
        // Leitura nova: os dados voltam a ser os dos documentos.
        editedByAdmin: false,
        extractionEngine,
        clientCpf: registrationData['CPF do Cliente'] || job.clientCpf,
        clientName: registrationData['Nome do Cliente Completo'] || job.clientName,
        status,
        resultMessage:
          readings.length === 0 ? 'Nenhum documento pôde ser lido (só PDF e imagens são lidos).' : rereadMessage,
      });

      this.logger.info('Cadastro CAIXA: leitura concluída', {
        proposalId: input.proposalId,
        documentsRead: readings.length,
        status,
        missingFields: missingFields.length,
        otherPerson: arranged.second?.role ?? null,
        documentIssues: documentIssues.length,
      });

      // Corretor: lista do que falta mandar (só na leitura do envio da proposta).
      if (!aiFailed && input.brokerUserId && documentIssues.length > 0) {
        await this.safeNotify(() =>
          this.notificationService.notifyBrokerAboutDocumentIssues({
            proposalId: input.proposalId,
            proposalCode: input.proposalCode,
            brokerUserId: input.brokerUserId!,
            issues: documentIssues,
          }),
        );
      }

      // Falta documento ou está vencido: consulta o CPF no CAIXA Aqui (bloqueado?)
      // e pede tudo ao corretor num comentário só, com a proposta em Pendente.
      if (!aiFailed && documentIssues.length > 0) {
        await this.pendDocuments(updated, documentIssues);
      }

      // Releitura sem nenhuma pendência: a proposta parada em Pendente pelo robô
      // volta para Em análise.
      if (!aiFailed && input.reread && documentIssues.length === 0 && this.agreementLetter) {
        await this.agreementLetter.clearRobotPending(input.proposalId);
      }

      if (status === 'missing_data') {
        await this.notifyResult(updated, input.proposalCode);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error('Cadastro CAIXA: falha na leitura dos documentos', {
        proposalId: input.proposalId,
        error: message,
      });

      if (run.abandoned) {
        return;
      }

      const failed = await this.store.update(job.id, {
        status: 'failed',
        resultMessage: `Falha ao ler os documentos: ${message}`,
      });
      await this.notifyResult(failed, input.proposalCode);
    }
  }

  /** Algum dos PDFs trancados abre com estas senhas? (só testa; quem lê é a leitura de novo) */
  private async opensWithAny(
    sources: CaixaRegistrationSourceDocument[],
    passwords: string[],
    who: { clientName: string; brokerName: string },
  ): Promise<boolean> {
    for (const source of sources) {
      try {
        await this.extractDocumentInfo.execute({
          document: new Document(source.filename, getFileExtension(source.filename), source.buffer, 'effectus-site', new Date()),
          filename: source.filename,
          clientName: who.clientName,
          brokerName: who.brokerName,
          pdfPasswords: passwords,
        });
        return true;
      } catch (error) {
        if (!(error instanceof ProtectedPdfError)) return false;
      }
    }
    return false;
  }

  /** Lê o cônjuge / 2º proponente; falha aqui não derruba o cadastro do principal. */
  private async extractOtherPerson(
    session: Parameters<GenerateCustomerRegistrationReportUseCase['extractRegistrationData']>[0],
    client: CaixaRegistrationJob['registrationData'],
    proposalId: string,
  ) {
    try {
      return await this.registrationExtractor.extractOtherPersonData(session, {
        name: client['Nome do Cliente Completo'] ?? session.clientName,
        cpf: client['CPF do Cliente'] ?? '',
      });
    } catch (error) {
      this.logger.warn('Cadastro CAIXA: não consegui ler o cônjuge / 2º proponente', {
        proposalId,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  private async failStaleRunningJobs(): Promise<void> {
    const stale = await this.store.listStaleRunning(
      new Date(Date.now() - this.config.runningTimeoutMs),
    );

    for (const job of stale) {
      const updated = await this.store.update(job.id, {
        status: 'needs_review',
        resultMessage:
          'O robô começou este cadastro e não respondeu. Confira no CAIXA Aqui se o cadastro foi concluído antes de reenviar.',
        finishedAt: new Date().toISOString(),
      });
      await this.notifyResult(updated);
    }
  }

  /** Guarda a ficha cadastro (PDF da tela final) nos documentos da proposta; falha só vira aviso no log. */
  private async attachRegistrationForm(job: CaixaRegistrationJob, base64: string): Promise<void> {
    try {
      const [adminUserId] = await this.notificationService.listAdminUserIds();

      if (!adminUserId) {
        this.logger.warn('Cadastro CAIXA: sem admin para anexar a ficha cadastro', { proposalId: job.proposalId });
        return;
      }

      const data = caixaPersonData(job, job.currentPerson);
      const name = (data['Nome do Cliente Completo'] || job.clientName || 'cliente').trim();
      const cpf = (data['CPF do Cliente'] || job.clientCpf || '').replace(/\D/g, '');
      const title = `${CAIXA_REGISTRATION_FORM_FILENAME_PREFIX} - ${name}`;
      const png = Buffer.from(base64.replace(/^data:image\/\w+;base64,/, ''), 'base64');
      const pdf = await pngToA4Pdf(png, title);
      const filename = `ficha_cadastro_caixa_${cpf || job.proposalId}_${Date.now()}.pdf`;
      const storageLocation = await this.storageService.upload(pdf, filename, {
        clientName: job.clientName,
        brokerName: 'robo-caixa',
      });

      await this.proposalStore.addDocuments({
        brokerUserId: adminUserId,
        proposalId: job.proposalId,
        documentScope: 'proposal',
        documents: [
          {
            filename,
            originalFilename: `${title}.pdf`,
            storageLocation,
            contentType: 'application/pdf',
            sizeBytes: pdf.length,
            uploadedAt: new Date().toISOString(),
            uploadedByUserId: adminUserId,
          },
        ],
      });
      this.logger.info('Cadastro CAIXA: ficha cadastro anexada à proposta', { proposalId: job.proposalId });
    } catch (error) {
      this.logger.warn('Cadastro CAIXA: não consegui anexar a ficha cadastro', {
        proposalId: job.proposalId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async saveScreenshot(job: CaixaRegistrationJob, base64: string): Promise<string | null> {
    try {
      const buffer = Buffer.from(base64.replace(/^data:image\/\w+;base64,/, ''), 'base64');
      const filename = `caixa_cadastro_${job.clientCpf || job.proposalId}_${Date.now()}.png`;

      return await this.storageService.upload(buffer, filename, {
        clientName: job.clientName,
        brokerName: 'robo-caixa',
      });
    } catch (error) {
      this.logger.warn('Cadastro CAIXA: print do robô não foi salvo', {
        jobId: job.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return job.screenshotPath;
    }
  }

  private async notifyResult(job: CaixaRegistrationJob, proposalCode?: string): Promise<void> {
    // Com cônjuge / 2º proponente, o aviso fala de quem o robô estava cadastrando.
    const personName = caixaPersonData(job, job.currentPerson)['Nome do Cliente Completo'];
    const who =
      job.people.length > 0
        ? `${personName || job.clientName || 'cliente'} (${caixaPersonLabel(job, job.currentPerson).toLowerCase()})`
        : job.clientName || 'cliente';
    const pendingMissing = job.currentPerson === 0 ? job.missingFields : job.people[job.currentPerson - 1]?.missingFields ?? [];
    const missingFields = pendingMissing.length > 0 ? pendingMissing : job.people.flatMap((person) => person.missingFields);
    const ref = proposalCode ? ` (proposta ${proposalCode})` : '';
    const messages: Partial<Record<CaixaRegistrationStatus, { title: string; message: string }>> = {
      completed: {
        title: 'Cadastro CAIXA concluído',
        message:
          job.people.length > 0
            ? `O robô concluiu o cadastro de todas as pessoas da proposta${ref} no CAIXA Aqui (proponente principal e ${job.people.map((person) => registrationPersonLabel(person.role).toLowerCase()).join(', ')}). Confira se está tudo certo.`
            : `O robô concluiu o cadastro de ${who}${ref} no CAIXA Aqui. Confira se está tudo certo.`,
      },
      already_registered: {
        title: 'Cliente já tinha cadastro na CAIXA',
        message: `${who}${ref} já tinha cadastro no CAIXA Aqui. ${job.resultMessage ?? 'O robô não alterou nada.'}`,
      },
      blocked: isOtherAgreementBlock(job.resultMessage)
        ? {
            title: 'Cadastro CAIXA: cliente com outro convênio',
            message: `${who}${ref} está sendo atendido por outro convênio no CAIXA Aqui.${job.resultMessage?.split('liberar o cadastro.')[1] ?? ''}`,
          }
        : {
            title: 'Cadastro CAIXA bloqueado',
            message: `O cadastro de ${who}${ref} está bloqueado no CAIXA Aqui. Use o modelo "Desbloquear Cadastro".`,
          },
      failed: {
        title: 'Cadastro CAIXA falhou',
        message: `O cadastro de ${who}${ref} não foi concluído: ${job.resultMessage ?? 'erro desconhecido'}.`,
      },
      needs_review: {
        title: 'Cadastro CAIXA precisa de conferência',
        message: `O robô parou no cadastro de ${who}${ref}: ${job.resultMessage ?? 'tela desconhecida'}.`,
      },
      missing_data:
        missingFields.length === 0 && (job.documentIssues?.length ?? 0) > 0
          ? {
              title: 'Cadastro CAIXA: faltam documentos',
              message: `Faltam documentos para cadastrar ${who}${ref}; o pedido foi para o corretor: ${job.documentIssues!.slice(0, 3).join(' ')}`,
            }
          : {
              title: 'Cadastro CAIXA: faltam dados',
              message: `Faltam ${missingFields.length} campo(s) para cadastrar ${who}${ref}: ${missingFields.slice(0, 5).join(', ')}${missingFields.length > 5 ? '…' : ''}.`,
            },
    };
    const content = messages[job.status];

    if (!content) {
      return;
    }

    await this.safeNotify(() =>
      this.notificationService.notifyAdminsAboutCaixaRegistration({
        proposalId: job.proposalId,
        type: job.status === 'completed' ? 'caixa_registration_completed' : 'caixa_registration_attention',
        ...content,
      }),
    );
  }

  private async safeNotify(send: () => Promise<unknown>): Promise<void> {
    try {
      await send();
    } catch (error) {
      this.logger.warn('Cadastro CAIXA: aviso no sino não foi criado', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // ---- Documento novo na proposta -----------------------------------------

  /**
   * Corretor anexou documento, comentou na proposta em Pendente ou reenviou
   * para análise: se a proposta tem documento pendente (ou faltam dados), relê
   * sozinho depois de uns minutos, para juntar os anexos e comentários seguidos.
   */
  onDocumentsAdded(input: { proposalId: string; userId: string }): void {
    if (!this.config.enabled) {
      return;
    }

    clearTimeout(this.rereadTimers.get(input.proposalId));
    const timer = setTimeout(() => {
      this.rereadTimers.delete(input.proposalId);
      void this.rereadAfterNewDocuments(input).catch((error) =>
        this.logger.warn('Cadastro CAIXA: releitura por documento novo falhou', {
          proposalId: input.proposalId,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }, this.rereadDelayMs);
    timer.unref?.();
    this.rereadTimers.set(input.proposalId, timer);
  }

  /** Devolve o que fez (para os testes e o log). */
  async rereadAfterNewDocuments(input: {
    proposalId: string;
    userId: string;
  }): Promise<'reread' | 'admin_notified' | 'skipped'> {
    const job = await this.store.getByProposalId(input.proposalId);

    // Só antes do cadastro e quando algo faltava: na fila ou no robô não mexe.
    if (
      !job ||
      !['missing_data', 'needs_review', 'failed'].includes(job.status) ||
      ((job.documentIssues?.length ?? 0) === 0 && job.status !== 'missing_data')
    ) {
      return 'skipped';
    }

    if (job.editedByAdmin) {
      // Reler apagaria o que o admin corrigiu à mão: só avisa.
      await this.safeNotify(() =>
        this.notificationService.notifyAdminsAboutCaixaRegistration({
          proposalId: job.proposalId,
          type: 'caixa_registration_attention',
          title: 'Cadastro CAIXA: documento novo na proposta',
          message: `O corretor anexou documento novo em ${job.clientName || 'uma proposta'} com documentos pendentes. Os dados foram editados à mão, então não reli sozinho: confira e, se quiser, use "Ler documentos de novo".`,
        }),
      );
      return 'admin_notified';
    }

    await this.reextract({ proposalId: input.proposalId, adminUserId: input.userId });
    this.logger.info('Cadastro CAIXA: documento novo, lendo de novo', { proposalId: input.proposalId });
    return 'reread';
  }

  // ---- Consulta no CAIXA Aqui (só leitura) ----------------------------------

  /**
   * Admin pede para o robô ler o que o CAIXA Aqui já tem do CPF (cadastro,
   * comprovante de residência, rendas) antes de cadastrar. Nada é alterado lá.
   */
  async requestConsult(input: { proposalId: string; adminUserId: string }): Promise<CaixaRegistrationJob> {
    const job = await this.requireJob(input.proposalId);

    if (job.status === 'running' || job.status === 'extracting') {
      throw new Error('Espere o robô ou a leitura dos documentos terminar para consultar o CAIXA Aqui.');
    }

    const cpf = (caixaPersonData(job, 0)['CPF do Cliente'] || job.clientCpf || '').replace(/\D/g, '');

    if (cpf.length !== 11) {
      throw new Error('Informe o CPF do cliente no Cadastro CAIXA antes de consultar.');
    }

    const current = job.caixaConsult;
    const pendingSince = current && current.status !== 'done' ? Date.parse(current.startedAt ?? current.requestedAt) : NaN;

    // Já pedida e o robô ainda não terminou (há menos de 15 min): não pede de novo.
    if (Number.isFinite(pendingSince) && Date.now() - pendingSince < 15 * 60 * 1000) {
      return job;
    }

    return this.store.update(job.id, {
      caixaConsult: {
        status: 'queued',
        requestedAt: new Date().toISOString(),
        requestedBy: input.adminUserId,
        startedAt: null,
        finishedAt: null,
        result: null,
        message: null,
        snapshot: null,
        screenshotPath: current?.screenshotPath ?? null,
      },
    });
  }

  /** Robô sem cadastro na fila pega a próxima consulta (sempre do proponente principal). */
  async claimConsultForRobot(): Promise<ReturnType<typeof caixaRobotView> | null> {
    const job = await this.store.claimNextConsult();
    return job ? caixaRobotView({ ...job, currentPerson: 0 }) : null;
  }

  async reportConsultResult(input: {
    jobId: string;
    status: CaixaConsultResultStatus;
    message: string;
    snapshot?: unknown;
    screenshotBase64?: string;
  }): Promise<CaixaRegistrationJob> {
    const job = await this.store.getById(input.jobId);

    if (!job?.caixaConsult) {
      throw new Error('Consulta do CAIXA Aqui não encontrada');
    }

    if (input.status === 'session_lost') {
      return this.store.update(job.id, { caixaConsult: { ...job.caixaConsult, status: 'queued', startedAt: null } });
    }

    const screenshotPath = input.screenshotBase64
      ? await this.saveScreenshot(job, input.screenshotBase64)
      : job.caixaConsult.screenshotPath;

    this.logger.info('Cadastro CAIXA: consulta no CAIXA Aqui terminou', { proposalId: job.proposalId, result: input.status });

    const forPending = job.caixaConsult.forPending === true;

    const updated = await this.store.update(job.id, {
      caixaConsult: {
        ...job.caixaConsult,
        status: 'done',
        finishedAt: new Date().toISOString(),
        result: input.status,
        message: input.message.slice(0, 2000),
        snapshot: input.snapshot ?? null,
        screenshotPath,
        forPending: false,
      },
    });

    // Pedida para a pendência (faltam documentos) ou achou outro convênio: pede ao corretor.
    if (forPending || (input.status === 'blocked' && isOtherAgreementBlock(input.message))) {
      await this.pendFromConsult(job.proposalId, input.status, input.message, job.documentIssues ?? []).catch((error) =>
        this.logger.warn('Cadastro CAIXA: falha ao pedir a pendência depois da consulta', {
          proposalId: job.proposalId,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }

    return updated;
  }

  // ---- Resumo da semana -----------------------------------------------------

  /** Motivos mais comuns de "Conferir", falha e falta de dados nos últimos dias (admin). */
  async getWeeklySummary(days = 7): Promise<CaixaWeeklySummary> {
    const since = new Date(Date.now() - Math.min(Math.max(days, 1), 31) * 24 * 60 * 60_000);
    return buildCaixaWeeklySummary(await this.store.listForActivity(since, 1000), since);
  }

  // ---- Validação de renda -----------------------------------------------------

  /**
   * Sugestão para a validação de renda: formal/informal/mista pelo cadastro
   * lido e o tipo de cada documento da proposta (o site põe cada um no espaço
   * certo, só nos espaços vazios). Documento que não passou pela leitura é
   * classificado pelo nome.
   */
  async getIncomeValidationSuggestion(input: { proposalId: string; userId: string }): Promise<{
    incomeType: IncomeValidationType | null;
    documents: Array<{ documentId: string; name: string; kind: IncomeDocumentKind }>;
    values: SimulationValues & { activityDescription?: string };
  }> {
    const proposal = await this.proposalStore.getById({ brokerUserId: input.userId, proposalId: input.proposalId });

    if (!proposal) {
      throw new Error('Proposta não encontrada');
    }

    const job = await this.store.getByProposalId(input.proposalId);
    const who = { clientName: proposal.client.name, brokerName: proposal.brokerName };
    const cache = new Map<string, RemittanceDocumentReading | undefined>();
    // Tipos guardados com regras antigas são refeitos (uma vez).
    const upToDate = job?.documentKinds?.[DOCUMENT_KINDS_VERSION_KEY] === DOCUMENT_KINDS_VERSION;
    const kinds: Record<string, string> = upToDate ? { ...job!.documentKinds } : {};
    const nameOf = (document: { displayName: string; originalFilename: string; filename: string }) =>
      document.displayName || document.originalFilename || document.filename;
    const storedKind = (document: { displayName: string; originalFilename: string; filename: string }) =>
      kinds[nameOf(document)] ?? kinds[document.originalFilename] ?? kinds[document.filename];

    // Documento sem tipo guardado e que o nome não diz (ex.: "IMG_123.jpg", lido antes
    // desta função existir): lê agora e classifica pelo texto. Fica guardado.
    const unknown = proposal.documents.filter(
      (document) => !storedKind(document) && classifyIncomeDocument(nameOf(document)) === 'outro',
    );
    // Quatro por vez, no máximo 24: a primeira abertura não pode demorar demais.
    const queue = unknown.slice(0, 24);
    await Promise.all(
      Array.from({ length: Math.min(4, queue.length) }, async () => {
        for (let document = queue.shift(); document; document = queue.shift()) {
          const reading = await this.readDocumentNow(document, who, cache);
          kinds[nameOf(document)] = classifyIncomeDocument(nameOf(document), reading?.text ?? '');
        }
      }),
    );
    if (job && (unknown.length > 0 || !upToDate)) {
      for (const document of proposal.documents) {
        kinds[nameOf(document)] ??= classifyIncomeDocument(nameOf(document));
      }
      kinds[DOCUMENT_KINDS_VERSION_KEY] = DOCUMENT_KINDS_VERSION;
      await this.store.update(job.id, { documentKinds: kinds }).catch(() => undefined);
    }

    const kindOf = (document: { displayName: string; originalFilename: string; filename: string }) =>
      (storedKind(document) as IncomeDocumentKind | undefined) ?? classifyIncomeDocument(nameOf(document));
    const simulationValues =
      job?.simulationValues ??
      (await this.readSimulationNow(
        job,
        [...proposal.documents, ...(proposal.incomeValidationDocuments ?? [])].filter(
          (document) => kindOf(document) === 'simulacao',
        ),
        who,
        cache,
      ));
    const allPeople = job ? [job.registrationData, ...job.people.map((person) => person.registrationData)] : [];
    const incomeType = job ? incomeValidationTypeOf(allPeople) : null;
    const activityDescription = buildActivityDescription(allPeople);

    return {
      incomeType,
      values: {
        ...(simulationValues ?? {}),
        ...(activityDescription ? { activityDescription } : {}),
      },
      documents: proposal.documents.map((document) => ({
        documentId: document.id,
        name: nameOf(document),
        kind: kindOf(document),
      })),
    };
  }

  /**
   * Proposta lida antes de existir esta leitura (ou simulação/espelho anexado
   * depois): lê na hora a simulação ou o espelho e guarda o resultado, para
   * não precisar de "Ler de novo". Falha vira aviso no log.
   */
  /** Lê um documento da proposta (texto e imagens), uma vez por pedido; falha devolve undefined. */
  private async readDocumentNow(
    source: { displayName: string; originalFilename: string; filename: string; storageLocation: string },
    who: { clientName: string; brokerName: string },
    cache: Map<string, RemittanceDocumentReading | undefined>,
  ): Promise<RemittanceDocumentReading | undefined> {
    if (cache.has(source.storageLocation)) {
      return cache.get(source.storageLocation);
    }

    let result: RemittanceDocumentReading | undefined;
    try {
      const filename = source.displayName || source.originalFilename || source.filename;
      const extension = getFileExtension(filename);
      const reading = await this.extractDocumentInfo.execute({
        document: new Document(filename, extension, await this.storageService.download(source.storageLocation), 'effectus-site', new Date()),
        filename,
        clientName: who.clientName,
        brokerName: who.brokerName,
      });

      result = reading
        ? {
            filename,
            originalName: filename,
            extension,
            text: reading.text,
            confidence: reading.confidence,
            receivedAt: new Date().toISOString(),
            visionInputs: reading.visionInputs,
          }
        : undefined;
    } catch (error) {
      this.logger.warn('Validação de renda: não consegui ler um documento da proposta', {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    cache.set(source.storageLocation, result);
    return result;
  }

  private async readSimulationNow(
    job: CaixaRegistrationJob | null,
    documents: Array<{ displayName: string; originalFilename: string; filename: string; storageLocation: string }>,
    who: { clientName: string; brokerName: string },
    cache = new Map<string, RemittanceDocumentReading | undefined>(),
  ): Promise<SimulationValues | undefined> {
    if (documents.length === 0) {
      return undefined;
    }

    try {
      const readings: RemittanceDocumentReading[] = [];

      // A simulação mais recente primeiro; no máximo duas, para não demorar.
      for (const source of [...documents].reverse().slice(0, 2)) {
        const reading = await this.readDocumentNow(source, who, cache);
        if (reading) readings.push(reading);
      }

      const values = await this.readSimulationValues(
        readings,
        Object.fromEntries(readings.map((reading) => [reading.originalName, 'simulacao'])),
      );

      if (values && job) {
        await this.store.update(job.id, { simulationValues: values });
      }

      return values;
    } catch (error) {
      this.logger.warn('Validação de renda: não consegui ler a simulação/espelho na hora', {
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  /**
   * Valores da simulação anexada: IA primeiro, e o texto (rótulo seguido do
   * valor) completa o que a IA não trouxe. Sem simulação: nada.
   */
  private async readSimulationValues(
    readings: RemittanceDocumentReading[],
    kinds: Record<string, string>,
  ): Promise<SimulationValues | undefined> {
    const simulations = readings.filter((reading) => kinds[reading.originalName] === 'simulacao');
    let values: SimulationValues = {};

    for (const reading of simulations) {
      const byAi =
        (await this.simulationReader?.read({
          filename: reading.originalName,
          text: reading.text,
          imageDataUrls: (reading.visionInputs ?? []).map((input) => input.dataUrl),
        })) ?? {};
      values = mergeSimulationValues(values, mergeSimulationValues(byAi, parseSimulationText(reading.text)));
    }

    return Object.keys(values).length > 0 ? values : undefined;
  }

  /** Preenchimentos da validação de renda em andamento (neste servidor), por proposta. */
  private readonly prefillRuns = new Map<string, { marked: Promise<boolean>; done: Promise<void> }>();
  /** Sala dos agentes: validações sendo preenchidas agora (proposta → cliente) e as últimas feitas. */
  private readonly validationFilling = new Map<string, string>();
  private validationRuns: IncomeValidationRunRecord[] = [];

  private recordValidationRun(run: Omit<IncomeValidationRunRecord, 'finishedAt'>) {
    this.validationRuns = [{ ...run, finishedAt: new Date().toISOString() }, ...this.validationRuns].slice(0, 100);
  }

  /**
   * Proposta entrou em "Validação de Renda" (admin mudou a etapa ou corretor
   * enviou): o servidor preenche a validação sozinho. Enquanto isso a marca
   * INCOME_VALIDATION_FILLING_KEY fica no form_data e o site trava a tela;
   * no fim a marca sai e a tela volta a ser editável para conferência.
   * Só preenche o que estiver vazio; falha vira aviso no log.
   */
  async prefillIncomeValidation(input: { proposalId: string; userId: string }): Promise<void> {
    await this.prefillRun(input).done;
  }

  /**
   * Pedido do site ao abrir a validação: começa o preenchimento (ou junta-se
   * ao que já está em andamento) e responde assim que a marca estiver gravada
   * (true) — o resto segue em segundo plano. False: não havia o que fazer.
   */
  startIncomeValidationPrefill(input: { proposalId: string; userId: string }): Promise<boolean> {
    return this.prefillRun(input).marked;
  }

  /** Um preenchimento por proposta: o segundo pedido espera o mesmo. */
  private prefillRun(input: { proposalId: string; userId: string }) {
    const existing = this.prefillRuns.get(input.proposalId);

    if (existing) {
      return existing;
    }

    let resolveMarked: (value: boolean) => void = () => undefined;
    const marked = new Promise<boolean>((resolve) => {
      resolveMarked = resolve;
    });
    const done = this.runIncomeValidationPrefill(input, () => resolveMarked(true)).finally(() => {
      resolveMarked(false);
      this.prefillRuns.delete(input.proposalId);
    });
    const run = { marked, done };
    this.prefillRuns.set(input.proposalId, run);
    return run;
  }

  private async runIncomeValidationPrefill(
    input: { proposalId: string; userId: string },
    /** Chamado quando a marca já está gravada (a tela do site já pode travar). */
    onMarked: () => void,
  ): Promise<void> {
    const { proposalId, userId } = input;
    let marked = false;

    try {
      const start = await this.proposalStore.getById({ brokerUserId: userId, proposalId });
      const savedStart = (start?.formData?.[INCOME_VALIDATION_KEY] ?? {}) as SavedIncomeValidation;

      if (!start || savedStart.finalized) {
        return;
      }

      await this.proposalStore.update({
        proposalId,
        brokerUserId: userId,
        formData: { ...start.formData, [INCOME_VALIDATION_FILLING_KEY]: new Date().toISOString() },
      });
      marked = true;
      this.validationFilling.set(proposalId, start.client.name);
      onMarked();

      const suggestion = await this.getIncomeValidationSuggestion({ proposalId, userId });
      const plan = planIncomeValidationPrefill({
        saved: savedStart,
        incomeType: suggestion.incomeType,
        values: suggestion.values,
        documents: suggestion.documents,
        hasRegistrationForm: suggestion.documents.some((document) => document.kind === 'ficha_cadastro'),
      });

      // Cópia dos documentos da proposta para a validação (como "Usar documentos da proposta").
      const createdAt = new Date();
      const copies: Array<{
        fieldId: string;
        sourceId: string;
        document: Parameters<ProposalStore['addDocuments']>[0]['documents'][number];
      }> = [];

      for (const [index, copy] of plan.copies.entries()) {
        const source = start.documents.find((document) => document.id === copy.documentId);
        if (!source) continue;

        const originalFilename = source.displayName || source.originalFilename || source.filename;
        const buffer = await this.storageService.download(source.storageLocation);
        const filename = generateDocumentFileName({
          createdAt,
          sender: 'validacao',
          originalName: originalFilename,
          messageId: `vr${index + 1}`,
          clientName: start.client.name,
          brokerName: start.brokerName,
        });
        const storageLocation = await this.storageService.upload(buffer, filename, {
          clientName: start.client.name,
          brokerName: start.brokerName,
        });
        copies.push({
          fieldId: copy.fieldId,
          sourceId: source.id,
          document: {
            filename,
            originalFilename,
            storageLocation,
            contentType: getContentTypeByFilename(filename),
            sizeBytes: buffer.length,
            uploadedAt: createdAt.toISOString(),
            uploadedByUserId: userId,
          },
        });
      }

      if (copies.length > 0) {
        await this.proposalStore.addDocuments({
          brokerUserId: userId,
          proposalId,
          documentScope: 'income_validation',
          documents: copies.map((copy) => copy.document),
        });
      }

      // Lê de novo antes de gravar: não perde o que mudou em outras partes do form_data.
      const current = (await this.proposalStore.getById({ brokerUserId: userId, proposalId })) ?? start;
      const saved = (current.formData?.[INCOME_VALIDATION_KEY] ?? {}) as SavedIncomeValidation;
      const documentsByField: Record<string, SavedIncomeValidationDocument[]> = { ...(saved.documentsByField ?? {}) };

      for (const copy of copies) {
        const created = current.incomeValidationDocuments.find((document) => document.filename === copy.document.filename);
        documentsByField[copy.fieldId] = [
          ...(documentsByField[copy.fieldId] ?? []),
          {
            id: created?.id,
            name: created?.displayName || copy.document.originalFilename,
            sizeBytes: copy.document.sizeBytes,
            source: 'proposal_copy',
            sourceProposalDocumentId: copy.sourceId,
          },
        ];
      }

      const formData = withoutFillingMark(current.formData);
      const nothingToDo = copies.length === 0 && Object.keys(plan.patch).length === 0;
      await this.proposalStore.update({
        proposalId,
        brokerUserId: userId,
        // Nada a preencher: só tira a marca (sem mexer na validação, sem comentário de auditoria).
        formData: nothingToDo ? formData : {
          ...formData,
          [INCOME_VALIDATION_KEY]: {
            ...saved,
            ...plan.patch,
            documentsByField,
            autoFillNote: plan.notes.length > 0 ? `${plan.notes.join(' ')} Confira antes de enviar.` : '',
          },
        },
      });
      marked = false;
      if (!nothingToDo) {
        this.recordValidationRun({ proposalId, clientName: start.client.name, documents: copies.length, fields: Object.keys(plan.patch).length, failed: false });
      }

      this.logger.info('Validação de renda preenchida pelo servidor', {
        proposalId,
        documentos: copies.length,
        campos: Object.keys(plan.patch).length,
      });
    } catch (error) {
      this.logger.warn('Validação de renda: não consegui preencher sozinho', {
        proposalId,
        error: error instanceof Error ? error.message : String(error),
      });
      if (this.validationFilling.has(proposalId)) {
        this.recordValidationRun({ proposalId, clientName: this.validationFilling.get(proposalId) ?? '', documents: 0, fields: 0, failed: true });
      }
    } finally {
      this.validationFilling.delete(proposalId);
      if (marked) {
        // Não terminou: tira a marca para a tela não ficar travada.
        const current = await this.proposalStore.getById({ brokerUserId: userId, proposalId }).catch(() => undefined);
        if (current) {
          const formData = withoutFillingMark(current.formData);
          await this.proposalStore.update({ proposalId, brokerUserId: userId, formData }).catch(() => undefined);
        }
      }
    }
  }

  private async requireJob(proposalId: string): Promise<CaixaRegistrationJob> {
    const job = await this.store.getByProposalId(proposalId);

    if (!job) {
      throw new Error('Pedido de cadastro CAIXA não encontrado para esta proposta');
    }

    return job;
  }

  private assertStatusIn(job: CaixaRegistrationJob, allowed: CaixaRegistrationStatus[]): void {
    if (!allowed.includes(job.status)) {
      throw new Error(
        `Pedido inválido para a situação atual do cadastro (${STATUS_LABELS[job.status]})`,
      );
    }
  }
}

