import { randomUUID } from 'node:crypto';
import {
  LaudoAttachment,
  LaudoComment,
  LaudoConsultation,
  LaudoConsultationStatus,
  LaudoConsultationStore,
  LaudoResult,
  LaudoRobotResultStatus,
  SiopiCartorio,
  SiopiCartorioStore,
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

export const UFS = [
  'AC', 'AL', 'AM', 'AP', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MG', 'MS', 'MT', 'PA',
  'PB', 'PE', 'PI', 'PR', 'RJ', 'RN', 'RO', 'RR', 'RS', 'SC', 'SE', 'SP', 'TO',
] as const;

export type CartorioLookupStatus = 'pending' | 'running' | 'done' | 'failed';

export interface CartorioLookup {
  uf: string;
  municipio: string;
  status: CartorioLookupStatus;
  cartorios: SiopiCartorio[];
  message: string | null;
  updatedAt: number;
}

/** Lista de cartórios lida do SIOPI vale por 90 dias; busca parada volta para a fila em 2 min. */
export const CARTORIO_CACHE_MS = 90 * 24 * 60 * 60_000;
const CARTORIO_LOOKUP_STALE_MS = 2 * 60_000;
const CARTORIO_FAILED_RETRY_MS = 60_000;

export function normalizeUf(value: string): string {
  const uf = value.trim().toUpperCase();

  if (!(UFS as readonly string[]).includes(uf)) {
    throw new Error('UF inválida');
  }

  return uf;
}

/** Município em maiúsculas e sem acento, como o SIOPI pesquisa. */
export function normalizeMunicipio(value: string): string {
  const municipio = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9' -]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();

  if (municipio.length < 2 || municipio.length > 80) {
    throw new Error('Município inválido');
  }

  return municipio;
}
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

  /** Buscas de cartório (UF + município) feitas pelo robô no SIOPI; em memória. */
  private readonly cartorioLookups = new Map<string, CartorioLookup>();

  constructor(
    private readonly config: LaudoConsultationServiceConfig,
    private readonly store: LaudoConsultationStore,
    private readonly storage: LaudoStorage,
    private readonly logger: Logger,
    private readonly now: () => Date = () => new Date(),
    private readonly cartorioStore: SiopiCartorioStore | null = null,
  ) {}

  // ---- Site ----------------------------------------------------------------

  async create(input: {
    matricula: string;
    cartorio: string;
    uf?: string | null;
    municipio?: string | null;
    cartorioNome?: string | null;
    referencia?: string | null;
    userId: string;
    userName: string;
  }): Promise<LaudoConsultation> {
    return this.store.create({
      matricula: normalizeMatricula(input.matricula),
      cartorio: normalizeCartorio(input.cartorio),
      uf: input.uf ? normalizeUf(input.uf) : null,
      municipio: input.municipio ? normalizeMunicipio(input.municipio) : null,
      cartorioNome: input.cartorioNome?.trim().slice(0, 200) || null,
      referencia: input.referencia?.trim().slice(0, 200) || null,
      requestedBy: input.userId,
      requestedByName: input.userName,
    });
  }

  /** Admin vê todas; corretor, só as que ele pediu. */
  list(limit = 200, requestedBy?: string): Promise<LaudoConsultation[]> {
    return this.store.list(Math.min(Math.max(limit, 1), 500), requestedBy);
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

  /**
   * Cartórios de um município, lidos da busca de cartório do SIOPI. Sem lista
   * recente, pede ao robô e devolve `pending`; o site pergunta de novo.
   */
  async cartorios(ufInput: string, municipioInput: string): Promise<CartorioLookup> {
    const uf = normalizeUf(ufInput);
    const municipio = normalizeMunicipio(municipioInput);
    const key = `${uf}|${municipio}`;
    const now = this.now().getTime();
    const current = this.cartorioLookups.get(key);

    if (current) {
      const age = now - current.updatedAt;
      const fresh =
        (current.status === 'done' && age < CARTORIO_CACHE_MS) ||
        (current.status === 'failed' && age < CARTORIO_FAILED_RETRY_MS) ||
        current.status === 'pending' ||
        (current.status === 'running' && age < CARTORIO_LOOKUP_STALE_MS);

      if (fresh) {
        return current;
      }
    }

    // Lista já guardada (o robô percorre os municípios do CE quando está parado).
    const saved = await this.cartorioStore?.get(uf, municipio).catch((error: unknown) => {
      this.logger.warn('Consulta de laudo: lista de cartórios não lida do banco', {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    });

    if (saved && now - new Date(saved.updatedAt).getTime() < CARTORIO_CACHE_MS) {
      const done: CartorioLookup = {
        uf,
        municipio,
        status: 'done',
        cartorios: saved.cartorios,
        message: null,
        updatedAt: new Date(saved.updatedAt).getTime(),
      };
      this.cartorioLookups.set(key, done);
      return done;
    }

    const lookup: CartorioLookup = { uf, municipio, status: 'pending', cartorios: [], message: null, updatedAt: now };
    this.cartorioLookups.set(key, lookup);
    return lookup;
  }

  // ---- Robô ----------------------------------------------------------------

  /** Próxima busca de cartório para o robô fazer no SIOPI. */
  claimCartorioLookup(): { uf: string; municipio: string } | null {
    const now = this.now().getTime();

    for (const lookup of this.cartorioLookups.values()) {
      const stale = lookup.status === 'running' && now - lookup.updatedAt >= CARTORIO_LOOKUP_STALE_MS;

      if (lookup.status === 'pending' || stale) {
        lookup.status = 'running';
        lookup.updatedAt = now;
        return { uf: lookup.uf, municipio: lookup.municipio };
      }
    }

    return null;
  }

  /** Municípios da UF com lista de cartórios recente (o robô pula esses ao percorrer a UF). */
  async knownMunicipios(ufInput: string): Promise<string[]> {
    const uf = normalizeUf(ufInput);
    return this.cartorioStore
      ? this.cartorioStore.listMunicipios(uf, new Date(this.now().getTime() - CARTORIO_CACHE_MS))
      : [];
  }

  async reportCartorioLookup(input: {
    uf: string;
    municipio: string;
    ok: boolean;
    cartorios: SiopiCartorio[];
    message: string | null;
  }): Promise<CartorioLookup> {
    const uf = normalizeUf(input.uf);
    const municipio = normalizeMunicipio(input.municipio);
    const seen = new Set<string>();
    const cartorios = input.cartorios
      .map((item) => {
        try {
          return { codigo: normalizeCartorio(item.codigo), nome: item.nome.replace(/\s+/g, ' ').trim().slice(0, 200) };
        } catch {
          return null;
        }
      })
      .filter((item): item is SiopiCartorio => Boolean(item && !seen.has(item.codigo) && seen.add(item.codigo)))
      .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    const lookup: CartorioLookup = {
      uf,
      municipio,
      status: input.ok ? 'done' : 'failed',
      cartorios,
      message: input.message?.slice(0, 500) ?? null,
      updatedAt: this.now().getTime(),
    };
    this.cartorioLookups.set(`${uf}|${municipio}`, lookup);

    if (lookup.status === 'done') {
      await this.cartorioStore?.save(uf, municipio, cartorios).catch((error: unknown) => {
        this.logger.warn('Consulta de laudo: lista de cartórios não salva', {
          uf,
          municipio,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }

    return lookup;
  }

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
