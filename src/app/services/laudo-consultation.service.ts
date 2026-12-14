import { randomUUID } from 'node:crypto';
import {
  LaudoAttachment,
  LaudoComment,
  LaudoConsultation,
  LaudoConsultationStatus,
  LaudoConsultationStore,
  LaudoResult,
  LaudoRobotResultStatus,
} from '../domain/interfaces/laudo-consultation-store.interface.js';
import { Logger } from '../domain/interfaces/logger.interface.js';

export interface LaudoStorage {
  upload(file: Buffer, filename: string, options?: { clientName?: string; brokerName?: string }): Promise<string>;
  download(location: string): Promise<Buffer>;
}

export interface LaudoConsultationServiceConfig {
  /** Pedido em `running` há mais tempo que isso volta para a fila. */
  runningTimeoutMs: number;
  /** Sem sinal do robô há mais tempo que isso: SIOPI aparece como desconectado. */
  robotOfflineAfterMs: number;
  /** Tentativas antes de desistir quando a sessão do SIOPI cai no meio. */
  maxAttempts: number;
}

export type SiopiState = 'ready' | 'logged_out';

export const LAUDO_ROBOT_NAME = 'Robô SIOPI';
const MAX_COMMENT_LENGTH = 4000;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

export const LAUDO_STATUS_LABEL: Record<LaudoConsultationStatus, string> = {
  queued: 'Na fila',
  running: 'Consultando',
  completed: 'Concluída',
  not_found: 'Não encontrado',
  needs_review: 'Conferir',
  failed: 'Falhou',
};

/** Matrícula: só dígitos (o SIOPI não aceita pontos). */
export function normalizeMatricula(value: string): string {
  const digits = value.replace(/\D/g, '');

  if (!digits || digits.length > 12) {
    throw new Error('Matrícula inválida: informe só os números da matrícula');
  }

  return digits;
}

/** Cartório no formato do SIOPI (código CNJ com dígito: "01930-7"). */
export function normalizeCartorio(value: string): string {
  const digits = value.replace(/\D/g, '');

  if (digits.length < 2 || digits.length > 7) {
    throw new Error('Cartório inválido: use o código do cartório, ex.: 01930-7');
  }

  return `${digits.slice(0, -1).padStart(5, '0')}-${digits.slice(-1)}`;
}

/** Texto do comentário automático com o resultado. */
export function laudoResultComment(result: LaudoResult): string {
  const parts = [
    `Valor atribuído: ${result.valorAtribuido ?? 'não informado'}`,
    `Data de validade: ${result.dataValidade ?? 'não informada'}`,
  ];

  if (result.ordemServico) {
    parts.push(`OS ${result.ordemServico}`);
  }

  return parts.join(' — ');
}

export class LaudoConsultationService {
  private siopi: { state: SiopiState; message: string | null; lastSeenAt: number } | null = null;

  constructor(
    private readonly config: LaudoConsultationServiceConfig,
    private readonly store: LaudoConsultationStore,
    private readonly storage: LaudoStorage,
    private readonly logger: Logger,
    private readonly now: () => Date = () => new Date(),
  ) {}

  // ---- Site ----------------------------------------------------------------

  async create(input: {
    matricula: string;
    cartorio: string;
    referencia?: string | null;
    userId: string;
    userName: string;
  }): Promise<LaudoConsultation> {
    return this.store.create({
      matricula: normalizeMatricula(input.matricula),
      cartorio: normalizeCartorio(input.cartorio),
      referencia: input.referencia?.trim().slice(0, 200) || null,
      requestedBy: input.userId,
      requestedByName: input.userName,
    });
  }

  list(limit = 200): Promise<LaudoConsultation[]> {
    return this.store.list(Math.min(Math.max(limit, 1), 500));
  }

  async get(id: string): Promise<LaudoConsultation> {
    const consultation = await this.store.getById(id);

    if (!consultation) {
      throw new Error('Consulta de laudo não encontrada');
    }

    return consultation;
  }

  async retry(id: string): Promise<LaudoConsultation> {
    const consultation = await this.get(id);

    if (consultation.status === 'running' || consultation.status === 'queued') {
      return consultation;
    }

    return this.store.update(id, { status: 'queued', resultMessage: null, finishedAt: null });
  }

  async addComment(
    id: string,
    author: { id: string | null; name: string; role: LaudoComment['authorRole'] },
    message: string,
  ): Promise<LaudoConsultation> {
    const text = message.trim().slice(0, MAX_COMMENT_LENGTH);

    if (!text) {
      throw new Error('Comentário obrigatório');
    }

    const consultation = await this.get(id);
    const comment: LaudoComment = {
      id: randomUUID(),
      authorId: author.id,
      authorName: author.name,
      authorRole: author.role,
      message: text,
      createdAt: this.now().toISOString(),
    };

    return this.store.update(id, { comments: [...consultation.comments, comment] });
  }

  async addAttachment(
    id: string,
    input: { filename: string; contentType: string; file: Buffer; uploadedBy: string; source: LaudoAttachment['source'] },
  ): Promise<LaudoConsultation> {
    if (input.file.length === 0) {
      throw new Error('Anexo inválido: arquivo vazio');
    }

    if (input.file.length > MAX_ATTACHMENT_BYTES) {
      throw new Error('Anexo inválido: arquivo acima de 10 MB');
    }

    const consultation = await this.get(id);
    const filename = safeFilename(input.filename);
    const storageLocation = await this.storage.upload(input.file, `laudo_${consultation.matricula}_${Date.now()}_${filename}`, {
      clientName: `laudo ${consultation.matricula}`,
      brokerName: 'consulta-laudo',
    });
    const attachment: LaudoAttachment = {
      id: randomUUID(),
      filename,
      contentType: input.contentType || 'application/octet-stream',
      sizeBytes: input.file.length,
      storageLocation,
      uploadedBy: input.uploadedBy,
      source: input.source,
      uploadedAt: this.now().toISOString(),
    };

    return this.store.update(id, { attachments: [...consultation.attachments, attachment] });
  }

  async downloadAttachment(id: string, attachmentId: string): Promise<{ file: Buffer; attachment: LaudoAttachment }> {
    const consultation = await this.get(id);
    const attachment = consultation.attachments.find((item) => item.id === attachmentId);

    if (!attachment) {
      throw new Error('Anexo não encontrado');
    }

    return { file: await this.storage.download(attachment.storageLocation), attachment };
  }

  /** Situação da sessão do SIOPI na janela do robô, para a tela do site. */
  siopiStatus(): { state: SiopiState | 'offline'; message: string | null; lastSeenAt: string | null } {
    if (!this.siopi || this.now().getTime() - this.siopi.lastSeenAt > this.config.robotOfflineAfterMs) {
      return { state: 'offline', message: null, lastSeenAt: this.siopi ? new Date(this.siopi.lastSeenAt).toISOString() : null };
    }

    return {
      state: this.siopi.state,
      message: this.siopi.message,
      lastSeenAt: new Date(this.siopi.lastSeenAt).toISOString(),
    };
  }

  // ---- Robô ----------------------------------------------------------------

  /** O robô avisa como está o SIOPI e, se está logado, recebe o próximo pedido. */
  async claimForRobot(state: SiopiState, message: string | null): Promise<LaudoConsultation | null> {
    this.siopi = { state, message, lastSeenAt: this.now().getTime() };

    if (state !== 'ready') {
      return null;
    }

    const requeued = await this.store.requeueStale(new Date(this.now().getTime() - this.config.runningTimeoutMs));

    if (requeued > 0) {
      this.logger.warn('Consulta de laudo: pedidos parados voltaram para a fila', { requeued });
    }

    return this.store.claimNext();
  }

  async reportRobotResult(input: {
    id: string;
    status: LaudoRobotResultStatus;
    message: string;
    result?: LaudoResult | null;
    screenshotBase64?: string;
  }): Promise<LaudoConsultation> {
    const consultation = await this.get(input.id);

    if (consultation.status !== 'running') {
      throw new Error('Consulta de laudo inválido: o pedido não está em andamento');
    }

    const finishedAt = this.now().toISOString();

    if (input.status === 'session_lost') {
      const giveUp = consultation.attempts >= this.config.maxAttempts;
      return this.store.update(input.id, {
        status: giveUp ? 'failed' : 'queued',
        resultMessage: giveUp ? `Sessão do SIOPI caiu ${consultation.attempts} vezes durante a consulta.` : input.message,
        finishedAt: giveUp ? finishedAt : null,
      });
    }

    let updated = await this.store.update(input.id, {
      status: input.status,
      resultMessage: input.message || null,
      result: input.result ?? (input.status === 'completed' ? null : consultation.result),
      finishedAt,
    });

    if (input.screenshotBase64) {
      try {
        const file = Buffer.from(input.screenshotBase64.replace(/^data:image\/\w+;base64,/, ''), 'base64');
        updated = await this.addAttachment(input.id, {
          filename: `laudo-${consultation.matricula}-${finishedAt.slice(0, 10)}.png`,
          contentType: 'image/png',
          file,
          uploadedBy: LAUDO_ROBOT_NAME,
          source: 'robot',
        });
      } catch (error) {
        this.logger.warn('Consulta de laudo: print do robô não foi salvo', {
          id: input.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // Com valores lidos, o comentário traz valor e validade; em "Conferir", também o motivo.
    const comment = input.result
      ? [laudoResultComment(input.result), input.status === 'completed' ? '' : input.message.trim()]
          .filter(Boolean)
          .join('\n')
      : input.message.trim();

    if (comment) {
      updated = await this.addComment(input.id, { id: null, name: LAUDO_ROBOT_NAME, role: 'robot' }, comment);
    }

    return updated;
  }
}

function safeFilename(value: string): string {
  const cleaned = value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\w.\- ]+/g, '_')
    .trim()
    .slice(-120);

  return cleaned || 'anexo';
}
