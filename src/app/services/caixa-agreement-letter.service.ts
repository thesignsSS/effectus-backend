import { Document } from '../domain/entities/document.entity.js';
import { Logger } from '../domain/interfaces/logger.interface.js';
import type { ExtractDocumentInfoUseCase } from '../use-cases/extract-document-info.usecase.js';
import { ProposalDocument, ProposalStore } from '../domain/interfaces/proposal-store.interface.js';
import { GmailSmtpEmailService } from './gmail-smtp-email.service.js';
import { NotificationService } from './notification.service.js';
import { OneDriveService } from './onedrive.service.js';
import { ProposalEmailReplySyncService } from './proposal-email-reply-sync.service.js';

/** Mesmo endereço dos modelos de e-mail da proposta no site. */
export const AGENCY_EMAIL = 'ag4551ce03@caixa.gov.br';
/** Mesmo assunto e texto do modelo "Desbloquear Cadastro" do site (pedido do escritório). */
export const AGREEMENT_LETTER_SUBJECT = 'Desbloquear cadastro';

/** O robô devolve isto quando a Caixa avisa que o cliente está com outro convênio. */
export function isOtherAgreementBlock(message: string | null | undefined): boolean {
  return /outro conv[eê]nio/i.test(message ?? '');
}

/** Carta de cancelamento: arquivo com "carta" ou "cancel" no nome (regra do escritório). */
export function isAgreementLetter(document: Pick<ProposalDocument, 'originalFilename' | 'displayName'>): boolean {
  const name = `${document.displayName ?? ''} ${document.originalFilename ?? ''}`
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  return /carta|cancel/i.test(name);
}

export function buildAgreementLetterText(clientName: string, clientCpf: string): string {
  return `Bom Dia,\n\n${clientName}\n${clientCpf}\n\nAt,\nRafael Ribeiro`;
}

/**
 * Cliente atendido por outro convênio no CAIXA Aqui: manda a carta de
 * cancelamento da proposta para a agência, como o modelo de e-mail do site.
 * Devolve o texto que vai junto da mensagem do robô no site.
 */
export class CaixaAgreementLetterService {
  constructor(
    private readonly proposalStore: ProposalStore,
    private readonly storageService: OneDriveService,
    private readonly emailService: GmailSmtpEmailService,
    private readonly replySync: ProposalEmailReplySyncService,
    private readonly notificationService: NotificationService,
    private readonly logger: Logger,
    /** Lê o texto do documento anexado (PDF/foto) para ver se é a carta. */
    private readonly documentReader?: Pick<ExtractDocumentInfoUseCase, 'execute'>,
  ) {}

  /**
   * Corretor anexou documentos: se a proposta está esperando a carta de
   * cancelamento (pedida pelo robô) e algum documento é a carta (pelo nome ou
   * pelo texto), manda para a agência com o modelo "Desbloquear cadastro".
   * Não bloqueia o envio dos documentos: erros só vão para o log.
   */
  async onDocumentsAdded(
    proposalId: string,
    documents: Array<{ storageLocation: string; originalFilename: string; buffer: Buffer }>,
  ): Promise<void> {
    try {
      const [adminUserId] = await this.notificationService.listAdminUserIds();

      if (!adminUserId || documents.length === 0) {
        return;
      }

      const proposal = await this.proposalStore.getById({ brokerUserId: adminUserId, proposalId });

      if (!proposal || !proposal.comments.some((comment) => comment.message.includes(MISSING_LETTER_MARKER))) {
        return; // a proposta não está esperando a carta
      }

      if (findAlreadySent(proposal.comments)) {
        return;
      }

      const letters: string[] = [];
      const unreadable: string[] = [];

      for (const document of documents) {
        if (isAgreementLetter({ originalFilename: document.originalFilename, displayName: '' })) {
          letters.push(document.storageLocation);
          continue;
        }

        const text = await this.readText(document);

        if (text === null) {
          unreadable.push(document.originalFilename);
        } else if (looksLikeAgreementLetter(text)) {
          letters.push(document.storageLocation);
        }
      }

      if (letters.length > 0) {
        const result = await this.sendForProposal(proposalId, letters);
        this.logger.info('Cadastro CAIXA: carta anexada pelo corretor', { proposalId, result: result.trim() });
        return;
      }

      if (unreadable.length > 0) {
        // Não deu para ler (ex.: foto sem OCR): avisa o admin em vez de mandar qualquer arquivo para a agência.
        await this.proposalStore.appendAuditComment({
          proposalId,
          actorUserId: adminUserId,
          actorRole: 'admin',
          actorName: 'Robô CAIXA',
          message: `Documento anexado (${unreadable.map((name) => `"${name}"`).join(', ')}), mas não consegui ler para conferir se é a carta de cancelamento. Se for, mande pelo modelo "Desbloquear Cadastro" ou renomeie o arquivo com "carta".`,
        });
      }
    } catch (error) {
      this.logger.error('Cadastro CAIXA: falha ao conferir a carta anexada', {
        proposalId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Texto do documento, ou `null` quando não deu para ler. */
  private async readText(document: { originalFilename: string; buffer: Buffer }): Promise<string | null> {
    if (!this.documentReader) {
      return null;
    }

    const extension = document.originalFilename.split('.').pop()?.toLowerCase() ?? '';
    const result = await this.documentReader
      .execute({
        document: new Document(document.originalFilename, extension, document.buffer, 'effectus-site', new Date()),
        filename: document.originalFilename,
      })
      .catch(() => undefined);
    const text = result?.text?.trim() ?? '';

    return text.length >= 40 ? text : null;
  }

  async sendForProposal(proposalId: string, extraLetterLocations: string[] = []): Promise<string> {
    try {
      const [adminUserId] = await this.notificationService.listAdminUserIds();

      if (!adminUserId) {
        return ' Não enviei a carta de cancelamento: não há administrador cadastrado.';
      }

      const proposal = await this.proposalStore.getById({ brokerUserId: adminUserId, proposalId });

      if (!proposal) {
        return ' Não enviei a carta de cancelamento: proposta não encontrada.';
      }

      const alreadySent = findAlreadySent(proposal.comments);

      if (alreadySent) {
        return ` A carta de cancelamento já foi enviada para a agência em ${formatDate(alreadySent.createdAt)}; aguarde a liberação e use "Tentar de novo".`;
      }

      // Só os documentos da proposta: os recebidos por e-mail são respostas da agência.
      const letters = proposal.documents.filter(
        (document) => isAgreementLetter(document) || extraLetterLocations.includes(document.storageLocation),
      );

      if (letters.length === 0) {
        await this.askBrokerForLetter(proposalId, adminUserId, proposal.status);
        return ' Não achei a carta de cancelamento nos documentos da proposta (arquivo com "carta" ou "cancel" no nome): a proposta foi para Pendente pedindo a carta ao corretor. Quando ela for anexada, use "Tentar de novo" e a carta vai para a agência.';
      }

      const attachments = await Promise.all(
        letters.map(async (letter) => ({
          filename: letter.originalFilename,
          content: await this.storageService.download(letter.storageLocation),
          contentType: letter.contentType,
        })),
      );
      const subject = AGREEMENT_LETTER_SUBJECT;
      const messageIds = await this.emailService.send({
        to: [AGENCY_EMAIL],
        subject,
        text: buildAgreementLetterText(proposal.client.name, proposal.client.cpf),
        attachments,
      });

      await this.replySync.trackSent({
        proposalId,
        brokerUserId: adminUserId,
        recipients: [AGENCY_EMAIL],
        subject,
        messageIds,
      });

      const names = letters.map((letter) => `"${letter.originalFilename}"`).join(', ');
      await this.proposalStore.appendAuditComment({
        proposalId,
        actorUserId: adminUserId,
        actorRole: 'admin',
        actorName: 'Robô CAIXA',
        // "(carta de cancelamento)": marca o envio mesmo quando o nome do arquivo não diz que é a carta.
        message: `E-mail "${subject}" enviado para "${AGENCY_EMAIL}". Anexos: ${names} (carta de cancelamento).`,
        scope: 'email',
        attachments: letters.map((letter) => ({ id: letter.id, filename: letter.originalFilename })),
      });

      this.logger.info('Cadastro CAIXA: carta de cancelamento enviada à agência', {
        proposalId,
        attachments: letters.length,
      });

      return ` Carta de cancelamento enviada para a agência (${AGENCY_EMAIL}); quando liberarem, use "Tentar de novo".`;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error('Cadastro CAIXA: falha ao enviar a carta de cancelamento', { proposalId, error: message });
      return ` Não consegui enviar a carta de cancelamento (${message.slice(0, 200)}); envie pelo e-mail da proposta.`;
    }
  }

  /**
   * Sem carta: põe a proposta em Pendente com o pedido da carta (vira comentário
   * de pendência para o corretor) e avisa o corretor no sino.
   */
  private async askBrokerForLetter(proposalId: string, adminUserId: string, currentStatus: string): Promise<void> {
    if (currentStatus === 'pendente') {
      // Já pendente por outro motivo: só acrescenta o pedido nos comentários.
      await this.proposalStore.appendAuditComment({
        proposalId,
        actorUserId: adminUserId,
        actorRole: 'admin',
        actorName: 'Robô CAIXA',
        message: MISSING_LETTER_PENDING_REASON,
      });
      return;
    }

    const result = await this.proposalStore.update({
      proposalId,
      brokerUserId: adminUserId,
      status: 'pendente',
      pendingReason: MISSING_LETTER_PENDING_REASON,
    });
    const effects = result?.effects;

    if (effects?.statusChangedTo) {
      await this.notificationService
        .notifyBrokerAboutStatusChanged({
          proposalId,
          proposalCode: effects.proposalCode,
          brokerUserId: effects.brokerUserId,
          nextStatus: effects.statusChangedTo,
        })
        .catch((error: unknown) =>
          this.logger.warn('Cadastro CAIXA: aviso de pendência ao corretor não foi criado', {
            proposalId,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
    }
  }
}

export const MISSING_LETTER_PENDING_REASON =
  'Cliente já está sendo atendido por outro convênio no CAIXA Aqui. Anexe na proposta a carta de cancelamento assinada pelo cliente (nome do arquivo com "carta" ou "cancelamento") e reenvie para análise.';

/** Trecho do pedido de carta (comentário de pendência): a proposta está esperando a carta. */
const MISSING_LETTER_MARKER = 'Anexe na proposta a carta de cancelamento';

/** Já enviado: e-mail "Desbloquear cadastro" com a carta em anexo (ou o antigo "Cancelar convênio"). */
function findAlreadySent<T extends { scope?: string | null; message: string; createdAt: string }>(
  comments: T[],
): T | undefined {
  return comments.find(
    (comment) =>
      comment.scope === 'email' &&
      (comment.message.includes('"Cancelar convênio"') ||
        (comment.message.includes(`"${AGREEMENT_LETTER_SUBJECT}"`) && /Anexos:.*(carta|cancel)/i.test(comment.message))),
  );
}

/** Texto de carta de cancelamento do atendimento por outro convênio/correspondente. */
export function looksLikeAgreementLetter(text: string): boolean {
  const plain = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
  return /CANCEL/.test(plain) && /CONVENIO|CORRESPONDENTE|CAIXA AQUI|ATENDIMENTO|AVALIACAO DE RISCO/.test(plain);
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('pt-BR', { timeZone: 'America/Fortaleza' });
}
