/**
 * Tela ao vivo do robô CAIXA no site, para qualquer admin entrar no CAIXA Aqui
 * com o próprio operador sem estar no computador do robô.
 *
 * O robô não recebe conexões (fica atrás do roteador do escritório): ele chama
 * o servidor a cada poucos segundos, manda a imagem da tela quando alguém está
 * olhando e recebe os cliques e teclas que o admin fez no site.
 *
 * Tudo fica só na memória do servidor. As teclas (que podem ser a senha do
 * operador) nunca são gravadas nem vão para o log: passam por aqui e são
 * entregues ao robô na chamada seguinte.
 */

export type LiveInput =
  | { type: 'click'; x: number; y: number }
  | { type: 'text'; text: string }
  | { type: 'key'; key: LiveKey }
  | { type: 'scroll'; deltaY: number }
  | { type: 'reload' };

export const LIVE_KEYS = ['Enter', 'Tab', 'Backspace', 'Escape', 'ArrowDown', 'ArrowUp'] as const;
export type LiveKey = (typeof LIVE_KEYS)[number];

export interface LiveFrame {
  /** JPEG em base64. */
  image: string;
  width: number;
  height: number;
  updatedAt: string;
}

export interface LiveView {
  frame: LiveFrame | null;
  operator: string | null;
  robotConnected: boolean;
  busy: boolean;
}

/** Alguém olhou a tela nesse intervalo: o robô manda imagens. */
const VIEWER_WINDOW_MS = 15_000;
/** Sem chamada do robô nesse intervalo: robô desconectado. */
const ROBOT_WINDOW_MS = 15_000;
/** Teclas/cliques que o robô não buscou nesse tempo são descartados. */
const COMMAND_TTL_MS = 30_000;
const MAX_COMMANDS = 100;

export class CaixaRobotLiveService {
  private frame: LiveFrame | null = null;
  private operator: string | null = null;
  private busy = false;
  private viewerSeenAt = 0;
  private robotSeenAt = 0;
  private commands: Array<{ input: LiveInput; queuedAt: number }> = [];

  constructor(private readonly now: () => number = Date.now) {}

  /** Chamada do robô: guarda a tela e o operador; devolve se há alguém olhando e os comandos. */
  robotSync(input: {
    frame?: { image: string; width: number; height: number } | null;
    operator?: string | null;
    busy?: boolean;
  }): { viewerActive: boolean; commands: LiveInput[] } {
    const now = this.now();
    this.robotSeenAt = now;
    this.operator = input.operator?.trim() || null;
    this.busy = input.busy === true;

    if (input.frame) {
      this.frame = { ...input.frame, updatedAt: new Date(now).toISOString() };
    }

    const viewerActive = now - this.viewerSeenAt < VIEWER_WINDOW_MS;

    if (!viewerActive) {
      // Ninguém olhando: não guarda tela velha (pode ter dados de cliente).
      this.frame = null;
    }

    // Cadastrando: o robô não aceita cliques; descarta para não aplicar depois.
    const commands = this.busy
      ? []
      : this.commands.filter((item) => now - item.queuedAt < COMMAND_TTL_MS).map((item) => item.input);
    this.commands = [];

    return { viewerActive, commands };
  }

  /** Site: devolve a tela atual e marca que há alguém olhando. */
  view(): LiveView {
    const now = this.now();
    this.viewerSeenAt = now;
    const robotConnected = now - this.robotSeenAt < ROBOT_WINDOW_MS;

    if (!robotConnected) {
      // Robô desligado: não mostra a última tela (velha) nem o operador.
      this.frame = null;
      this.operator = null;
    }

    return {
      frame: this.frame,
      operator: this.operator,
      robotConnected,
      busy: this.busy,
    };
  }

  /** Site: clique/tecla do admin para o robô aplicar. */
  queue(input: LiveInput): void {
    const now = this.now();

    if (now - this.robotSeenAt >= ROBOT_WINDOW_MS) {
      throw new Error('Robô desconectado: ligue o robô no computador dele.');
    }

    if (this.busy) {
      throw new Error('O robô está cadastrando agora; espere terminar para mexer na tela.');
    }

    this.viewerSeenAt = now;
    this.commands.push({ input, queuedAt: now });

    if (this.commands.length > MAX_COMMANDS) {
      this.commands.splice(0, this.commands.length - MAX_COMMANDS);
    }
  }

  get currentOperator(): string | null {
    return this.operator;
  }
}

/** Valida o comando vindo do site. Lança erro com "inválido" para virar 400. */
export function parseLiveInput(value: unknown): LiveInput {
  if (!value || typeof value !== 'object') {
    throw new Error('Comando inválido');
  }

  const input = value as Record<string, unknown>;
  const isCoordinate = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 10_000;

  switch (input.type) {
    case 'click':
      if (!isCoordinate(input.x) || !isCoordinate(input.y)) {
        throw new Error('Clique inválido');
      }

      return { type: 'click', x: Math.round(input.x as number), y: Math.round(input.y as number) };
    case 'text':
      if (typeof input.text !== 'string' || !input.text || input.text.length > 200) {
        throw new Error('Texto inválido');
      }

      return { type: 'text', text: input.text };
    case 'key':
      if (!LIVE_KEYS.includes(input.key as LiveKey)) {
        throw new Error('Tecla inválida');
      }

      return { type: 'key', key: input.key as LiveKey };
    case 'scroll':
      if (typeof input.deltaY !== 'number' || !Number.isFinite(input.deltaY) || Math.abs(input.deltaY) > 5_000) {
        throw new Error('Rolagem inválida');
      }

      return { type: 'scroll', deltaY: Math.round(input.deltaY) };
    case 'reload':
      return { type: 'reload' };
    default:
      throw new Error('Comando inválido');
  }
}
