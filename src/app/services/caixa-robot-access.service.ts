import { createHash, randomBytes } from 'node:crypto';
import type { CaixaRobotAccessRecord, CaixaRobotAccessStore } from '../domain/interfaces/caixa-robot-access-store.interface.js';
import type { Logger } from '../domain/interfaces/logger.interface.js';
import type { RobotIdentity } from './caixa-robot-machines.service.js';

/**
 * Acesso próprio de cada computador com o robô CAIXA.
 *
 * O admin pede um instalador para um computador; ele leva um código que vale uma
 * vez e 24 horas. O instalador troca o código pela chave daquele computador, que
 * o admin pode cancelar sem mexer nos outros. Quem foi instalado antes continua
 * com a chave comum (CAIXA_ROBOT_API_KEY).
 */

export const INSTALL_CODE_HOURS = 24;
const RELOAD_EVERY_MS = 60_000;
const KEY_PREFIX = 'robo_';
/** Marcas do arquivo modelo (instalador-robo/Instalar-Robo-CAIXA.bat). */
const CODE_MARK = '@@CODIGO@@';
const NAME_MARK = '@@NOME@@';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** Id do computador na lista: sai do acesso, não do que o robô diz de si. */
const machineIdOf = (accessId: string) => sha256(`computador:${accessId}`).slice(0, 16);

export type RobotAccess = { status: 'ok'; machine: RobotIdentity } | { status: 'revoked' } | { status: 'unknown' };

export class CaixaRobotAccessService {
  private byKey = new Map<string, CaixaRobotAccessRecord>();
  private lastLoad = -Infinity;
  private loading: Promise<void> | null = null;

  constructor(
    private readonly store: CaixaRobotAccessStore,
    private readonly readTemplate: () => Promise<string>,
    private readonly logger: Pick<Logger, 'info' | 'warn'>,
    private readonly now: () => number = Date.now,
  ) {}

  /** De qual computador é esta chave. */
  async identify(key: string): Promise<RobotAccess> {
    if (!key.startsWith(KEY_PREFIX)) return { status: 'unknown' };
    await this.load();
    const access = this.byKey.get(sha256(key));
    if (!access) return { status: 'unknown' };
    if (access.revoked) return { status: 'revoked' };
    return { status: 'ok', machine: { id: machineIdOf(access.id), name: access.name, chosenByAdmin: true } };
  }

  /** Este computador tem chave própria (dá para cancelar só ele)? */
  hasOwnKey(machineId: string): boolean {
    return Boolean(this.find(machineId));
  }

  /** Arquivo de instalação para um computador novo, já com o código dentro. */
  async createInstaller(name: string, adminId: string): Promise<{ content: Buffer; expiresAt: string }> {
    const template = await this.readTemplate();

    if (!template.includes(CODE_MARK) || !template.includes(NAME_MARK)) {
      throw new Error('Modelo do instalador sem as marcas do código e do nome');
    }

    const code = randomBytes(32).toString('hex');
    const now = this.now();
    const expiresAt = new Date(now + INSTALL_CODE_HOURS * 60 * 60_000).toISOString();
    // Pediu de novo para o mesmo computador: o instalador anterior deixa de valer.
    await this.store.revokePending(name, new Date(now).toISOString());
    await this.store.create({ name, codeHash: sha256(code), codeExpiresAt: expiresAt, createdBy: adminId });
    this.logger.info('Robô CAIXA: instalador criado', { computador: name, adminId });
    // O nome vai em base64: nada do que foi digitado vira comando no arquivo.
    const content = template
      .replaceAll(CODE_MARK, () => code)
      .replaceAll(NAME_MARK, () => Buffer.from(name, 'utf8').toString('base64'));
    return { content: Buffer.from(content, 'utf8'), expiresAt };
  }

  /** O instalador troca o código pela chave. Null: código usado, vencido ou cancelado. */
  async redeem(code: string): Promise<{ key: string; name: string } | null> {
    if (!/^[0-9a-f]{64}$/.test(code)) return null;
    const key = `${KEY_PREFIX}${randomBytes(32).toString('hex')}`;
    const keyHash = sha256(key);
    const access = await this.store.redeem({ codeHash: sha256(code), keyHash, now: new Date(this.now()).toISOString() });
    if (!access) return null;
    this.byKey.set(keyHash, access);
    this.logger.info('Robô CAIXA: computador instalado', { computador: access.name });
    return { key, name: access.name };
  }

  /** Cancela a chave deste computador na hora. */
  async revoke(machineId: string): Promise<void> {
    await this.load();
    const access = this.find(machineId);
    if (!access) throw new Error('Computador inválido: ele não tem chave própria');
    await this.store.revoke(access.id, new Date(this.now()).toISOString());
    access.revoked = true;
    this.logger.info('Robô CAIXA: acesso cancelado', { computador: access.name });
  }

  private find(machineId: string): CaixaRobotAccessRecord | undefined {
    return [...this.byKey.values()].find((access) => !access.revoked && machineIdOf(access.id) === machineId);
  }

  /** Banco fora do ar: segue com o que já conhece. */
  async load(): Promise<void> {
    if (this.now() - this.lastLoad < RELOAD_EVERY_MS) return;

    this.loading ??= (async () => {
      try {
        const known = this.byKey;
        const fresh = new Map<string, CaixaRobotAccessRecord>();
        for (const access of await this.store.list()) {
          if (access.keyHash) fresh.set(access.keyHash, access);
        }
        // Cancelado ou instalado enquanto a lista vinha: vale o que já está na memória.
        for (const [keyHash, access] of known) {
          const listed = fresh.get(keyHash);
          if (!listed || access.revoked) fresh.set(keyHash, access);
        }
        this.byKey = fresh;
      } catch (error) {
        this.logger.warn('Robô CAIXA: não consegui ler os acessos dos computadores', {
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        this.lastLoad = this.now();
        this.loading = null;
      }
    })();
    await this.loading;
  }
}
