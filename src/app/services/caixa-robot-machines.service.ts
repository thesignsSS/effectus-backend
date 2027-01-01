import type { CaixaRobotState } from '../domain/interfaces/caixa-registration-store.interface.js';
import type { CaixaRobotMachineStore } from '../domain/interfaces/caixa-robot-machine-store.interface.js';
import type { Logger } from '../domain/interfaces/logger.interface.js';
import { CaixaRobotLiveService, type LiveInput, type LiveView } from './caixa-robot-live.service.js';

/**
 * Robô CAIXA instalado em mais de um computador.
 *
 * Todos ficam ligados, mas só o escolhido pelo admin trabalha: recebe cadastros,
 * consultas e laudos. Ao trocar, o anterior termina o que está fazendo, fecha a
 * sessão da Caixa e avisa; só então o novo é liberado (o mesmo operador em dois
 * computadores derruba a sessão).
 *
 * O nome e a escolha ficam no banco; a situação de cada um, só na memória.
 */

/** Robô de versão antiga, que ainda não diz em que computador está. */
export const LEGACY_MACHINE_ID = 'antigo';

const ONLINE_MS = 30_000;
/** O robô antigo reinicia ao se atualizar: passado isso, o novo assume o lugar dele. */
const LEGACY_GONE_MS = 20_000;
/** Limite de espera pelo computador anterior, se ele travar. */
const RELEASE_LIMIT_MS = 15 * 60_000;
const SAVE_EVERY_MS = 60 * 60_000;
const RELOAD_EVERY_MS = 60_000;
/** Computador que não aparece há tanto tempo sai da lista. */
const HIDE_AFTER_MS = 30 * 24 * 60 * 60_000;
const NAME_MAX = 40;

export interface RobotIdentity {
  id: string;
  name: string;
  /** Instalado pelo site: só trabalha depois que um admin escolher, nunca por ser o primeiro. */
  chosenByAdmin?: boolean;
}

export interface RobotMachineView {
  id: string;
  name: string;
  active: boolean;
  online: boolean;
  state: CaixaRobotState | null;
  busy: boolean;
  operator: string | null;
  version: string | null;
  lastSeenAt: string | null;
}

interface Machine {
  id: string;
  name: string;
  lastSeenAt: number;
  savedAt: number;
  state: CaixaRobotState | null;
  message: string | null;
  version: string | null;
  busy: boolean;
  operator: string | null;
  released: boolean;
  live: CaixaRobotLiveService;
}

export class CaixaRobotMachinesService {
  private readonly machines = new Map<string, Machine>();
  private selectedId: string | null = null;
  private releasing: { id: string; since: number } | null = null;
  private loaded = false;
  private loading: Promise<void> | null = null;
  private lastLoadTry = -Infinity;

  constructor(
    private readonly store: CaixaRobotMachineStore | null,
    private readonly logger: Pick<Logger, 'info' | 'warn'>,
    private readonly now: () => number = Date.now,
  ) {}

  /** Todo pedido do robô passa por aqui: registra que o computador está ligado. */
  async seen(identity: RobotIdentity): Promise<void> {
    await this.load();
    const now = this.now();
    let machine = this.machines.get(identity.id);

    if (!machine) {
      machine = this.create(identity.id, identity.name);
      this.machines.set(machine.id, machine);
    }

    machine.lastSeenAt = now;

    if (now - machine.savedAt > SAVE_EVERY_MS) {
      machine.savedAt = now;
      await this.persist(() => this.saveRecord(machine));
    }

    const selected = this.selectedId ? this.machines.get(this.selectedId) : undefined;
    const legacyGone =
      this.selectedId === LEGACY_MACHINE_ID &&
      identity.id !== LEGACY_MACHINE_ID &&
      now - (selected?.lastSeenAt ?? 0) > LEGACY_GONE_MS;

    // Ninguém escolhido ainda (primeiro uso): vale o primeiro que apareceu.
    if ((!this.selectedId || legacyGone) && !identity.chosenByAdmin) {
      this.selectedId = machine.id;
      this.logger.info('Robô CAIXA: computador em uso', { computador: machine.name });
      await this.persistSelection(machine);
    }
  }

  isActive(id: string): boolean {
    return this.selectedId === id;
  }

  /** Pode pegar trabalho: é o escolhido e o anterior já soltou a sessão. */
  mayWork(id: string): boolean {
    return this.isActive(id) && !this.waitingFor();
  }

  heartbeat(id: string, input: { state: CaixaRobotState; message: string | null; version: string | null }): void {
    const machine = this.machines.get(id);

    if (machine) {
      machine.state = input.state;
      machine.message = input.message;
      machine.version = input.version;
    }
  }

  sync(
    id: string,
    input: Parameters<CaixaRobotLiveService['robotSync']>[0] & { released?: boolean },
  ): { active: boolean; viewerActive: boolean; commands: LiveInput[] } {
    const machine = this.machines.get(id);

    if (!machine) {
      return { active: false, viewerActive: false, commands: [] };
    }

    const active = this.isActive(id);
    machine.busy = input.busy === true;
    machine.operator = input.operator?.trim() || null;
    // O robô antigo não sabe fechar a sessão: basta não estar cadastrando.
    machine.released = input.released === true || (id === LEGACY_MACHINE_ID && !machine.busy);
    const result = machine.live.robotSync(active ? input : { ...input, frame: null });

    // Fora de uso: nunca recebe cliques nem teclas (podem ser uma senha).
    return active ? { active, ...result } : { active, viewerActive: false, commands: [] };
  }

  async view(): Promise<LiveView & { machine: { id: string; name: string } | null; waitingFor: string | null; machines: RobotMachineView[] }> {
    await this.load();
    const machine = this.selected();
    const live = machine?.live.view() ?? { frame: null, operator: null, robotConnected: false, busy: false };
    return {
      ...live,
      machine: machine ? { id: machine.id, name: machine.name } : null,
      waitingFor: this.waitingFor()?.name ?? null,
      machines: this.list(),
    };
  }

  /** Clique/tecla do admin. `expectedId` é o computador que ele estava vendo. */
  queue(input: LiveInput, expectedId: string | null): void {
    const machine = this.selected();

    if (!machine) {
      throw new Error('Robô desconectado: ligue o robô no computador dele.');
    }

    // Outro admin trocou o computador: a tecla não pode ir para outra tela.
    if (expectedId && expectedId !== machine.id) {
      throw new Error(`O computador em uso mudou para ${machine.name}. Confira a tela antes de digitar.`);
    }

    const waiting = this.waitingFor();

    if (waiting) {
      throw new Error(`Espere: ${waiting.name} está terminando e fechando a sessão da Caixa.`);
    }

    machine.live.queue(input);
  }

  /** Admin escolhe o computador que vai trabalhar. Devolve null se já era ele. */
  async select(id: string): Promise<{ name: string; state: CaixaRobotState; message: string | null; version: string | null } | null> {
    await this.load();
    const machine = this.machines.get(id);

    if (!machine) {
      throw new Error('Computador inválido');
    }

    if (this.selectedId === id) {
      return null;
    }

    if (!this.online(machine)) {
      throw new Error(`${machine.name} está desligado. Ligue o robô nele e tente de novo.`);
    }

    const previous = this.selected();
    // Grava antes de trocar: se falhar, nada muda.
    if (machine.id !== LEGACY_MACHINE_ID) {
      await this.store?.save(this.record(machine));
      await this.store?.select(machine.id);
    }

    this.selectedId = id;
    this.releasing = null;

    if (previous && this.online(previous)) {
      previous.released = false;
      this.releasing = { id: previous.id, since: this.now() };
    }

    this.logger.info('Robô CAIXA: computador trocado', { de: previous?.name ?? null, para: machine.name });
    // A mensagem de quem estava sem sessão é a de espera, que deixou de valer.
    const state = machine.state ?? 'logged_out';
    return { name: machine.name, state, message: state === 'logged_out' ? null : machine.message, version: machine.version };
  }

  /** Nome pronto para um computador novo; recusa vazio ou repetido. */
  async nameForNew(value: string): Promise<string> {
    await this.load();
    const clean = cleanName(value);

    if (!clean) {
      throw new Error('Nome inválido');
    }

    if (this.hasName(clean)) {
      throw new Error('Nome inválido: já existe um computador com esse nome');
    }

    return clean;
  }

  /** Acesso cancelado: sai da lista e deixa de ser o escolhido. */
  async forget(id: string): Promise<void> {
    await this.load();
    await this.store?.remove(id);
    this.machines.delete(id);

    if (this.selectedId === id) {
      this.selectedId = null;
    }
  }

  async rename(id: string, name: string): Promise<void> {
    await this.load();
    const machine = this.machines.get(id);
    const clean = cleanName(name);

    if (!machine || id === LEGACY_MACHINE_ID) {
      throw new Error('Computador inválido');
    }

    if (!clean) {
      throw new Error('Nome inválido');
    }

    if (this.hasName(clean, id)) {
      throw new Error('Nome inválido: já existe um computador com esse nome');
    }

    await this.store?.save({ ...this.record(machine), name: clean });
    machine.name = clean;
  }

  list(): RobotMachineView[] {
    const now = this.now();
    return [...this.machines.values()]
      .filter((machine) => this.isActive(machine.id) || this.online(machine) || (machine.id !== LEGACY_MACHINE_ID && now - machine.lastSeenAt < HIDE_AFTER_MS))
      .map((machine) => {
        const online = this.online(machine);
        return {
          id: machine.id,
          name: machine.name,
          active: this.isActive(machine.id),
          online,
          state: online ? machine.state : null,
          busy: online && machine.busy,
          operator: online ? machine.operator : null,
          version: machine.version,
          lastSeenAt: machine.lastSeenAt ? new Date(machine.lastSeenAt).toISOString() : null,
        };
      })
      .sort((a, b) => Number(b.active) - Number(a.active) || Number(b.online) - Number(a.online) || a.name.localeCompare(b.name, 'pt-BR'));
  }

  get currentOperator(): string | null {
    const machine = this.selected();
    return machine && this.online(machine) ? machine.operator : null;
  }

  // ---- Interno ----------------------------------------------------------

  private selected(): Machine | undefined {
    return this.selectedId ? this.machines.get(this.selectedId) : undefined;
  }

  private hasName(name: string, exceptId?: string): boolean {
    return [...this.machines.values()].some((other) => other.id !== exceptId && other.name.toLowerCase() === name.toLowerCase());
  }

  private online(machine: Machine): boolean {
    return this.now() - machine.lastSeenAt < ONLINE_MS;
  }

  /** Computador anterior que ainda não soltou a sessão, ou null. */
  private waitingFor(): Machine | null {
    if (!this.releasing) {
      return null;
    }

    const machine = this.machines.get(this.releasing.id);

    if (!machine || machine.released || !this.online(machine) || this.now() - this.releasing.since > RELEASE_LIMIT_MS) {
      this.releasing = null;
      return null;
    }

    return machine;
  }

  private create(id: string, name: string): Machine {
    return {
      id,
      name: id === LEGACY_MACHINE_ID ? 'Robô (versão antiga)' : cleanName(name) || 'Computador sem nome',
      lastSeenAt: 0,
      savedAt: -Infinity,
      state: null,
      message: null,
      version: null,
      busy: false,
      operator: null,
      released: false,
      live: new CaixaRobotLiveService(this.now),
    };
  }

  private record(machine: Machine) {
    return { id: machine.id, name: machine.name, lastSeenAt: new Date(machine.lastSeenAt).toISOString() };
  }

  private async saveRecord(machine: Machine): Promise<void> {
    if (machine.id !== LEGACY_MACHINE_ID) {
      await this.store?.save(this.record(machine));
    }
  }

  private async persistSelection(machine: Machine): Promise<void> {
    // Sem ter lido o banco não grava: poderia trocar a escolha que um admin fez.
    if (this.loaded && machine.id !== LEGACY_MACHINE_ID) {
      await this.persist(async () => {
        await this.store?.save(this.record(machine));
        await this.store?.select(machine.id);
      });
    }
  }

  /** O banco fora do ar não pode parar o robô: segue com o que está na memória. */
  private async persist(action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error) {
      this.logger.warn('Robô CAIXA: não consegui gravar o computador', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private load(): Promise<void> {
    if (this.loaded || (!this.loading && this.now() - this.lastLoadTry < RELOAD_EVERY_MS)) {
      return Promise.resolve();
    }

    this.lastLoadTry = this.now();
    this.loading ??= this.persist(async () => {
      for (const record of (await this.store?.list()) ?? []) {
        const machine = this.machines.get(record.id) ?? this.create(record.id, record.name);
        machine.name = record.name;
        machine.lastSeenAt = Math.max(machine.lastSeenAt, Date.parse(record.lastSeenAt) || 0);
        this.machines.set(record.id, machine);

        if (record.selected) {
          this.selectedId = record.id;
        }
      }
      this.loaded = true;
    }).finally(() => {
      this.loading = null;
    });
    return this.loading;
  }
}

function cleanName(value: string): string {
  return value.replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
}

/** Computador que mandou o pedido, dos cabeçalhos do robô. */
export function robotIdentity(headers: Record<string, string | string[] | undefined>): RobotIdentity {
  const id = String(headers['x-robot-machine'] ?? '');

  if (!/^[0-9a-f]{12,64}$/.test(id)) {
    return { id: LEGACY_MACHINE_ID, name: '' };
  }

  let name = '';

  try {
    name = decodeURIComponent(String(headers['x-robot-name'] ?? ''));
  } catch {
    // Nome malformado: fica "Computador sem nome".
  }

  return { id, name };
}
