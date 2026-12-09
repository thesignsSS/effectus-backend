import { randomUUID } from 'node:crypto';
import {
  applyCaixaDefaults,
  applyCaixaExtractionRules,
  applyProposalFormOverrides,
  hasCivilCertificate,
  CaixaRegistrationDefaults,
  findMissingCaixaFields,
  sanitizeRegistrationData,
} from '../domain/constants/caixa-registration-rules.js';
import { Document } from '../domain/entities/document.entity.js';
import {
  CaixaRegistrationJob,
  CaixaRegistrationStatus,
  CaixaRegistrationStore,
  CaixaRobotResultStatus,
  CaixaRobotState,
  CaixaRobotStatus,
} from '../domain/interfaces/caixa-registration-store.interface.js';
import { Logger } from '../domain/interfaces/logger.interface.js';
import { ProposalStore } from '../domain/interfaces/proposal-store.interface.js';
import { ExtractDocumentInfoUseCase } from '../use-cases/extract-document-info.usecase.js';
import { GenerateCustomerRegistrationReportUseCase } from '../use-cases/generate-customer-registration-report.usecase.js';
import { getFileExtension } from '../utils/file-validator.js';
import { CaixaAgreementLetterService, isOtherAgreementBlock, isUnblockedReply } from './caixa-agreement-letter.service.js';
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

export interface CaixaRegistrationSourceDocument {
  filename: string;
  buffer: Buffer;
}

/** Status em que o admin pode editar os dados e mandar de novo para o robô. */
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

export class CaixaRegistrationService {
  private extractionChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly config: CaixaRegistrationServiceConfig,
    private readonly store: CaixaRegistrationStore,
    private readonly proposalStore: ProposalStore,
    private readonly storageService: OneDriveService,
    private readonly extractDocumentInfo: ExtractDocumentInfoUseCase,
    private readonly registrationExtractor: GenerateCustomerRegistrationReportUseCase,
    private readonly notificationService: NotificationService,
    private readonly logger: Logger,
    private readonly agreementLetter?: Pick<CaixaAgreementLetterService, 'sendForProposal'>,
  ) {}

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
    clientName: string;
    brokerName: string;
    form: { cpf?: string; email?: string; phone?: string; additionalInfo?: string };
    documents: CaixaRegistrationSourceDocument[];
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
    this.assertStatusIn(job, [...REQUEUEABLE_STATUSES, 'extracting']);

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
        additionalInfo: proposal.additionalInfo,
      },
      documents,
    });

    return updated;
  }

  async listStatuses(proposalIds: string[]) {
    return this.store.listStatusesByProposalIds(proposalIds);
  }

  async getForProposal(proposalId: string): Promise<CaixaRegistrationJob | null> {
    return this.store.getByProposalId(proposalId);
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
  }): Promise<CaixaRegistrationJob> {
    const job = await this.requireJob(input.proposalId);
    this.assertStatusIn(job, REQUEUEABLE_STATUSES);

    const registrationData = applyCaixaDefaults(
      { ...job.registrationData, ...sanitizeRegistrationData(input.data) },
      this.config.defaults,
    );
    const missingFields = findMissingCaixaFields(registrationData);
    let status: CaixaRegistrationStatus = job.status;

    if (missingFields.length > 0) {
      status = 'missing_data';
    } else if (input.sendToRobot) {
      status = 'queued';
    } else if (job.status === 'missing_data') {
      status = 'queued';
    }

    return this.store.update(job.id, {
      registrationData,
      missingFields,
      clientCpf: registrationData['CPF do Cliente'] || job.clientCpf,
      status,
      resultMessage: status === 'queued' ? null : job.resultMessage,
    });
  }

  /**
   * Admin pede para o robô tentar o cadastro de novo com os dados salvos,
   * qualquer que tenha sido o resultado anterior. Só não vale enquanto os
   * documentos estão sendo lidos ou o robô está no meio do cadastro.
   */
  async retry(input: { proposalId: string; adminUserId: string }): Promise<CaixaRegistrationJob> {
    const job = await this.requireJob(input.proposalId);
    this.assertStatusIn(job, [...REQUEUEABLE_STATUSES, 'completed', 'already_registered']);

    const registrationData = applyCaixaDefaults(job.registrationData, this.config.defaults);
    const missingFields = findMissingCaixaFields(registrationData);

    if (missingFields.length > 0) {
      return this.store.update(job.id, {
        registrationData,
        missingFields,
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
      status: 'queued',
      resultMessage: null,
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

  async getScreenshot(proposalId: string): Promise<Buffer | null> {
    const job = await this.store.getByProposalId(proposalId);

    if (!job?.screenshotPath) {
      return null;
    }

    return this.storageService.download(job.screenshotPath);
  }

  // ---- Robô -------------------------------------------------------------

  async claimNextForRobot(): Promise<CaixaRegistrationJob | null> {
    await this.failStaleRunningJobs();

    const robotStatus = await this.store.getRobotStatus();

    // Com a sessão caída o robô não deve pegar nada (evita pedido preso em running).
    if (robotStatus?.state === 'logged_out') {
      return null;
    }

    return this.store.claimNextQueued();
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
        ? await this.agreementLetter.sendForProposal(job.proposalId)
        : '';

    const updated = await this.store.update(job.id, {
      status: input.status,
      resultMessage: `${input.message}${letterInfo}`,
      screenshotPath,
      finishedAt: new Date().toISOString(),
    });

    await this.notifyResult(updated);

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
    this.extractionChain = this.extractionChain
      .then(() => this.runExtraction(job, input))
      .catch((error) => {
        this.logger.error('Falha inesperada na fila de leitura do cadastro CAIXA', {
          proposalId: input.proposalId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }

  private async runExtraction(
    job: CaixaRegistrationJob,
    input: Parameters<CaixaRegistrationService['startForProposal']>[0],
  ): Promise<void> {
    try {
      const readings: RemittanceDocumentReading[] = [];
      const receivedAt = new Date().toISOString();

      for (const source of input.documents) {
        const extension = getFileExtension(source.filename);
        const document = new Document(
          source.filename,
          extension,
          source.buffer,
          'effectus-site',
          new Date(),
        );
        const reading = await this.extractDocumentInfo.execute({
          document,
          filename: source.filename,
          clientName: input.clientName,
          brokerName: input.brokerName,
        });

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
      }

      const { data: extracted, extractionEngine } =
        await this.registrationExtractor.extractRegistrationData({
          id: randomUUID(),
          chatId: `proposal:${input.proposalId}`,
          clientName: input.clientName,
          brokerName: input.brokerName,
          startedAt: receivedAt,
          additionalMessages: input.form.additionalInfo ? [input.form.additionalInfo] : [],
          documentReadings: readings,
        });

      const registrationData = applyCaixaDefaults(
        applyCaixaExtractionRules(
          applyProposalFormOverrides(extracted, { ...input.form, name: input.clientName }),
          {
            additionalInfo: input.form.additionalInfo,
            hasCivilCertificate: hasCivilCertificate(readings),
          },
        ),
        this.config.defaults,
      );
      const missingFields = findMissingCaixaFields(registrationData);
      const status: CaixaRegistrationStatus = missingFields.length > 0 ? 'missing_data' : 'queued';
      const updated = await this.store.update(job.id, {
        registrationData,
        missingFields,
        extractionEngine,
        clientCpf: registrationData['CPF do Cliente'] || job.clientCpf,
        status,
        resultMessage:
          readings.length === 0 ? 'Nenhum documento pôde ser lido (só PDF e imagens são lidos).' : null,
      });

      this.logger.info('Cadastro CAIXA: leitura concluída', {
        proposalId: input.proposalId,
        documentsRead: readings.length,
        status,
        missingFields: missingFields.length,
      });

      if (status === 'missing_data') {
        await this.notifyResult(updated, input.proposalCode);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error('Cadastro CAIXA: falha na leitura dos documentos', {
        proposalId: input.proposalId,
        error: message,
      });
      const failed = await this.store.update(job.id, {
        status: 'failed',
        resultMessage: `Falha ao ler os documentos: ${message}`,
      });
      await this.notifyResult(failed, input.proposalCode);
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
    const who = job.clientName || 'cliente';
    const ref = proposalCode ? ` (proposta ${proposalCode})` : '';
    const messages: Partial<Record<CaixaRegistrationStatus, { title: string; message: string }>> = {
      completed: {
        title: 'Cadastro CAIXA concluído',
        message: `O robô concluiu o cadastro de ${who}${ref} no CAIXA Aqui. Confira se está tudo certo.`,
      },
      already_registered: {
        title: 'Cliente já tinha cadastro na CAIXA',
        message: `${who}${ref} já tinha cadastro no CAIXA Aqui. O robô não alterou nada.`,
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
      missing_data: {
        title: 'Cadastro CAIXA: faltam dados',
        message: `Faltam ${job.missingFields.length} campo(s) para cadastrar ${who}${ref}: ${job.missingFields.slice(0, 5).join(', ')}${job.missingFields.length > 5 ? '…' : ''}.`,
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

