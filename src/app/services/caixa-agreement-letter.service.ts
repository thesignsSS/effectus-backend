import { NOT_ATTACHED } from '../domain/constants/document-checklist.js';
import { classifyIncomeDocument } from '../domain/constants/income-validation-documents.js';
import { Document } from '../domain/entities/document.entity.js';
import { Logger } from '../domain/interfaces/logger.interface.js';
import type { ExtractDocumentInfoUseCase } from '../use-cases/extract-document-info.usecase.js';
import type { OpenRouterAgreementLetterClassifier } from '../infra/llm/openrouter-agreement-letter.classifier.js';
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

/** O CAIXA Aqui recusa quando o nome digitado não é o que está no CPF (ex.: nome de casada). */
export function isNameMismatchWithReceita(message: string | null | undefined): boolean {
  const text = (message ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return /nome\b[^.\n]*divergente[^.\n]*receita/i.test(text);
}

/** Pendência do nome divergente da Receita (mesmo pedido que o escritório faz). */
export function nameMismatchIssue(personLabel: string, name: string | null | undefined): string {
  const who = name?.trim() ? `${name.trim()} (${personLabel.toLowerCase()})` : personLabel.toLowerCase();
  return `Documento de identificação de ${who} atualizado: o CAIXA Aqui recusou o cadastro porque o nome está diferente do que consta na Receita Federal. Se o nome mudou (ex.: nome de casada), envie o documento com o nome atual e corrija o nome na Receita.`;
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
    /** IA que olha o documento quando o texto não basta (ex.: carta escrita à mão). */
    private readonly classifier?: Pick<OpenRouterAgreementLetterClassifier, 'isAgreementLetter'>,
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
        const verdict = await this.classify(document);

        if (verdict === 'letter') {
          letters.push(document.storageLocation);
        } else if (verdict === 'unknown') {
          unreadable.push(document.originalFilename);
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

  /**
   * Documento renomeado: se o nome novo diz que é a carta (com "carta" ou
   * "cancel") e a proposta está esperando a carta, manda para a agência.
   */
  async onDocumentRenamed(proposalId: string, displayName: string): Promise<void> {
    try {
      if (!isAgreementLetter({ originalFilename: '', displayName })) {
        return;
      }

      const [adminUserId] = await this.notificationService.listAdminUserIds();

      if (!adminUserId) {
        return;
      }

      const proposal = await this.proposalStore.getById({ brokerUserId: adminUserId, proposalId });

      if (
        !proposal ||
        !proposal.comments.some((comment) => comment.message.includes(MISSING_LETTER_MARKER)) ||
        findAlreadySent(proposal.comments)
      ) {
        return;
      }

      // sendForProposal acha a carta pelo nome novo (displayName).
      const result = await this.sendForProposal(proposalId);
      this.logger.info('Cadastro CAIXA: carta renomeada pelo usuário', { proposalId, result: result.trim() });
    } catch (error) {
      this.logger.error('Cadastro CAIXA: falha ao conferir a carta renomeada', {
        proposalId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Documentos sem tipo pelo nome que, lidos, são a carta de cancelamento. */
  private async findLettersByContent<T extends ProposalDocument>(documents: T[]): Promise<T[]> {
    const found: T[] = [];

    for (const document of documents) {
      const name = document.displayName || document.originalFilename;

      // RG, contracheque, conta...: o nome já diz o que é, não é a carta.
      if (classifyIncomeDocument(name) !== 'outro') {
        continue;
      }

      try {
        const buffer = await this.storageService.download(document.storageLocation);

        if ((await this.classify({ originalFilename: document.originalFilename, buffer })) === 'letter') {
          found.push(document);
        }
      } catch (error) {
        this.logger.warn('Carta de cancelamento: não consegui ler o documento', {
          filename: name,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return found;
  }

  /**
   * É a carta? 1) nome com "carta"/"cancel"; 2) texto lido (PDF/OCR) da carta;
   * 3) a IA olha o documento (foto de carta escrita à mão, letra ruim).
   */
  private async classify(document: {
    originalFilename: string;
    buffer: Buffer;
  }): Promise<'letter' | 'not_letter' | 'unknown'> {
    if (isAgreementLetter({ originalFilename: document.originalFilename, displayName: '' })) {
      return 'letter';
    }

    if (!this.documentReader) {
      return 'unknown';
    }

    const extension = document.originalFilename.split('.').pop()?.toLowerCase() ?? '';
    const result = await this.documentReader
      .execute({
        document: new Document(document.originalFilename, extension, document.buffer, 'effectus-site', new Date()),
        filename: document.originalFilename,
      })
      .catch(() => undefined);
    const text = result?.text?.trim() ?? '';
    const readable = text.length >= 40;

    if (readable && looksLikeAgreementLetter(text)) {
      return 'letter';
    }

    const byAi = await this.classifier?.isAgreementLetter({
      filename: document.originalFilename,
      text,
      imageDataUrls: (result?.visionInputs ?? []).map((image) => image.dataUrl),
    });

    if (byAi !== undefined) {
      return byAi ? 'letter' : 'not_letter';
    }

    return readable ? 'not_letter' : 'unknown';
  }

  /**
   * A leitura achou documento faltando ou vencido: pede ao corretor nos
   * comentários e põe a proposta em Pendente. Se a proposta já espera a carta
   * de cancelamento (cliente bloqueado por outro convênio), a carta vai junto
   * no mesmo pedido. Só em Em análise/Pendente: etapa adiantada não volta.
   */
  async requestDocuments(proposalId: string, documentIssues: string[]): Promise<void> {
    try {
      if (documentIssues.length === 0) {
        return;
      }

      const [adminUserId] = await this.notificationService.listAdminUserIds();

      if (!adminUserId) {
        return;
      }

      const proposal = await this.proposalStore.getById({ brokerUserId: adminUserId, proposalId });

      if (!proposal || !['em_analise', 'pendente'].includes(proposal.status)) {
        return;
      }

      const needsLetter =
        proposal.comments.some((comment) => comment.message.includes(MISSING_LETTER_MARKER)) &&
        !findAlreadySent(proposal.comments) &&
        !proposal.documents.some((document) => isAgreementLetter(document));

      await this.markPending(proposalId, adminUserId, proposal, buildPendingReason(documentIssues, needsLetter));
    } catch (error) {
      this.logger.error('Cadastro CAIXA: falha ao pedir os documentos pendentes', {
        proposalId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Releitura sem nenhuma pendência: se a proposta está em Pendente por pedido
   * do robô, volta para Em análise e avisa o corretor. Pendência posta por uma
   * pessoa, ou carta de cancelamento ainda faltando, não mexe. Devolve se voltou.
   */
  async clearRobotPending(proposalId: string): Promise<boolean> {
    try {
      const [adminUserId] = await this.notificationService.listAdminUserIds();
      if (!adminUserId) return false;

      const proposal = await this.proposalStore.getById({ brokerUserId: adminUserId, proposalId });
      if (!proposal || proposal.status !== 'pendente') return false;

      const lastPending = [...proposal.comments].reverse().find((comment) => comment.type === 'pending_reason');
      if (!lastPending || lastPending.authorName !== ROBOT_NAME) return false;

      const waitingLetter =
        (proposal.pendingReason ?? lastPending.message).includes(MISSING_LETTER_MARKER) &&
        !proposal.documents.some((document) => isAgreementLetter(document));
      if (waitingLetter) return false;

      const result = await this.proposalStore.update({
        proposalId,
        brokerUserId: adminUserId,
        status: 'em_analise',
        commentMessage: RESOLVED_PENDING_COMMENT,
        actorName: ROBOT_NAME,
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
          .catch(() => undefined);
      }

      this.logger.info('Cadastro CAIXA: pendências resolvidas, proposta voltou para Em análise', { proposalId });
      return true;
    } catch (error) {
      this.logger.error('Cadastro CAIXA: falha ao tirar a proposta de Pendente', {
        proposalId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /**
   * Cliente bloqueado por outro convênio. Sem a carta: pede a carta junto com
   * os documentos que faltam. Com a carta: manda para a agência e, se faltar
   * documento, põe em Pendente com o que falta.
   */
  async sendForProposal(
    proposalId: string,
    extraLetterLocations: string[] = [],
    documentIssues: string[] = [],
  ): Promise<string> {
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

      const pendingDocuments = async () => {
        if (documentIssues.length === 0) {
          return '';
        }

        await this.markPending(proposalId, adminUserId, proposal, buildPendingReason(documentIssues, false));
        return ' A proposta foi para Pendente pedindo ao corretor os documentos que faltam.';
      };

      if (alreadySent) {
        return ` A carta de cancelamento já foi enviada para a agência em ${formatDate(alreadySent.createdAt)}; aguarde a liberação e use "Tentar de novo".${await pendingDocuments()}`;
      }

      // Só os documentos da proposta: os recebidos por e-mail são respostas da agência.
      let letters = proposal.documents.filter(
        (document) => isAgreementLetter(document) || extraLetterLocations.includes(document.storageLocation),
      );

      // Nome sem "carta": lê os documentos sem tipo pelo nome (ex.: "WhatsApp Image…")
      // e reconhece a carta pelo texto, que é quase sempre o mesmo.
      if (letters.length === 0) {
        letters = await this.findLettersByContent(proposal.documents);
      }

      if (letters.length === 0) {
        await this.markPending(proposalId, adminUserId, proposal, buildPendingReason(documentIssues, true));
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

      return ` Carta de cancelamento enviada para a agência (${AGENCY_EMAIL}); quando liberarem, use "Tentar de novo".${await pendingDocuments()}`;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error('Cadastro CAIXA: falha ao enviar a carta de cancelamento', { proposalId, error: message });
      return ` Não consegui enviar a carta de cancelamento (${message.slice(0, 200)}); envie pelo e-mail da proposta.`;
    }
  }

  /**
   * Põe a proposta em Pendente com o pedido (vira comentário de pendência para
   * o corretor e o "Motivo atual da pendência") e avisa o corretor no sino.
   * Já pendente: troca o motivo pelo pedido novo. Mesmo pedido: não repete.
   * Reenviado sem resolver (mesmo pedido do robô de antes): manda só um aviso
   * curto apontando o pedido anterior, em vez da lista inteira de novo.
   */
  private async markPending(
    proposalId: string,
    adminUserId: string,
    proposal: {
      status: string;
      pendingReason?: string;
      comments: Array<{ message: string; type?: string; authorName?: string; createdAt?: string }>;
    },
    fullReason: string,
  ): Promise<void> {
    const previous = [...proposal.comments]
      .reverse()
      .find(
        (comment) =>
          comment.type === 'pending_reason' && comment.authorName === ROBOT_NAME && !comment.message.startsWith(REPEATED_PENDING_PREFIX),
      );
    const repeated = previous?.message === fullReason;
    const reason = repeated ? buildRepeatedPendingReason(fullReason, previous?.createdAt) : fullReason;

    if (
      proposal.status === 'pendente' &&
      (proposal.pendingReason === reason ||
        proposal.pendingReason === fullReason ||
        proposal.comments.at(-1)?.message === reason ||
        proposal.comments.at(-1)?.message === fullReason)
    ) {
      return;
    }

    const result = await this.proposalStore.update({
      proposalId,
      brokerUserId: adminUserId,
      status: 'pendente',
      pendingReason: reason,
      actorName: ROBOT_NAME,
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

/** Começo do aviso curto quando o corretor reenvia sem resolver o pedido anterior. */
export const REPEATED_PENDING_PREFIX = 'Reenviado, mas continua faltando o mesmo do pedido anterior';

/**
 * Aviso curto para pedido repetido: só os títulos do que falta (o texto completo
 * está no pedido anterior). Mantém o pedido da carta, que o sistema acompanha.
 */
export function buildRepeatedPendingReason(fullReason: string, previousAt?: string): string {
  const when = previousAt ? new Date(previousAt) : undefined;
  const shown =
    when && !Number.isNaN(when.getTime())
      ? ` (${when.toLocaleString('pt-BR', { timeZone: 'America/Fortaleza', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })})`
      : '';
  const titles = fullReason
    .split('\n')
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2).split(':')[0]!.replace(/\s*\(.*$/, '').trim())
    .filter((title, index, all) => title && all.indexOf(title) === index);
  // O texto da carta fica: o sistema acompanha por ele se a proposta espera a carta.
  const letter = fullReason.includes(MISSING_LETTER_MARKER)
    ? [MISSING_LETTER_MARKER + '.']
    : [];

  return [
    `${REPEATED_PENDING_PREFIX}${shown}: ${titles.join('; ') || 'veja o pedido anterior'}.`,
    ...letter,
    'Confira o pedido anterior, anexe o que falta e reenvie para análise.',
  ].join('\n');
}

export const MISSING_LETTER_PENDING_REASON =
  'Cliente já está sendo atendido por outro convênio no CAIXA Aqui. Anexe na proposta a carta de cancelamento assinada pelo cliente (nome do arquivo com "carta" ou "cancelamento") e reenvie para análise.';

/**
 * Pedido ao corretor: documentos que faltam e, se o cliente está bloqueado por
 * outro convênio, a carta de cancelamento, tudo num comentário só.
 */
export function buildPendingReason(documentIssues: string[], needsLetter: boolean): string {
  if (documentIssues.length === 0) {
    return MISSING_LETTER_PENDING_REASON;
  }

  const items = [
    ...documentIssues,
    ...(needsLetter
      ? [
          'Carta de cancelamento: o cliente já está sendo atendido por outro convênio no CAIXA Aqui. Anexe na proposta a carta de cancelamento assinada pelo cliente (nome do arquivo com "carta" ou "cancelamento").',
        ]
      : []),
  ];

  return [
    'Para seguir com o cadastro na Caixa, falta:',
    ...items.map((item) => `- ${item}`),
    'Anexe o que falta na proposta e reenvie para análise.',
    ...(documentIssues.some((issue) => issue.endsWith(NOT_ATTACHED))
      ? ['Se já anexou, mande de novo com o nome do documento no arquivo (ex.: "RG", "conta de luz", "contracheque").']
      : []),
  ].join('\n');
}

/** Quem assina os pedidos automáticos na proposta. */
const ROBOT_NAME = 'Robô CAIXA';

/** Comentário do robô quando a releitura não acha mais pendência. */
export const RESOLVED_PENDING_COMMENT =
  'Conferi os documentos e as informações novas: as pendências foram resolvidas. Proposta de volta para Em análise.';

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

/**
 * Resposta da agência ao e-mail da carta ("Desbloquear cadastro") dizendo que
 * desbloqueou/liberou/cancelou o outro convênio. "Não foi liberado" não conta.
 */
export function isUnblockedReply(sentSubject: string, replyText: string): boolean {
  if (!/desbloquear cadastro|cancelar conv/i.test(sentSubject)) {
    return false;
  }

  const plain = replyText
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const positive = /(desbloquead|liberad|cancelad|excluid|baixad|regularizad)/;
  const negated =
    /\bnao\s+(foi\s+|esta\s+|estao\s+|foram\s+|pode\s+ser\s+|conseguimos\s+|consegui\s+|sera\s+)?(desbloquead|liberad|cancelad|excluid|baixad|regularizad)/;

  return positive.test(plain) && !negated.test(plain);
}

/** Texto de carta de cancelamento do atendimento por outro convênio/correspondente. */
export function looksLikeAgreementLetter(text: string): boolean {
  const plain = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ');
  // Modelo de sempre: "autorizo o cancelamento da minha avaliação ativa para que possa fazer uma nova".
  // Letra de mão: o OCR troca letras ("CAMMELAMENTO", "PAITORIZO", "ANVA"). Basta "avaliação",
  // "fazer" e um pedaço de "autorizo" ou de "cancelamento".
  const standard =
    /[VU]ALIA/.test(plain) &&
    /FAZER/.test(plain) &&
    /TORIZ|CANCEL|[CK]\w{0,4}[LM]AMEN/.test(plain);
  return (
    standard ||
    (/CANCEL/.test(plain) && /CONVENIO|CORRESPONDENTE|CAIXA AQUI|ATENDIMENTO|AVALIACAO DE RISCO|AVALIACAO ATIVA/.test(plain))
  );
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('pt-BR', { timeZone: 'America/Fortaleza' });
}
