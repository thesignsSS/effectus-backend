import { readFile } from 'node:fs/promises';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CaixaRobotAccessRecord } from '../../src/app/domain/interfaces/caixa-robot-access-store.interface.js';
import { CaixaRobotAccessService } from '../../src/app/services/caixa-robot-access.service.js';

type Row = CaixaRobotAccessRecord & { codeHash: string; codeExpiresAt: string };
const logger = { info: vi.fn(), warn: vi.fn() };
let now: number;
let rows: Row[];
let store: Record<'list' | 'create' | 'redeem' | 'revoke' | 'revokePending', ReturnType<typeof vi.fn>>;

const template = () => readFile(new URL('../../instalador-robo/Instalar-Robo-CAIXA.bat', import.meta.url), 'utf8');
const build = () => new CaixaRobotAccessService(store as never, template, logger, () => now);
const codeIn = (file: Buffer) => /\$codigo = '([0-9a-f]{64})'/.exec(file.toString('utf8'))?.[1] ?? '';

beforeEach(() => {
  now = Date.parse('2027-01-01T12:00:00Z');
  rows = [];
  store = {
    list: vi.fn(async () => rows.filter((row) => row.keyHash).map((row) => ({ ...row }))),
    create: vi.fn(async (input) => void rows.push({ id: `id-${rows.length}`, keyHash: null, revoked: false, ...input })),
    redeem: vi.fn(async ({ codeHash, keyHash, now: at }) => {
      const row = rows.find((item) => item.codeHash === codeHash && !item.keyHash && !item.revoked && item.codeExpiresAt > at);
      return row ? { ...Object.assign(row, { keyHash }) } : null;
    }),
    revoke: vi.fn(async (id) => void rows.filter((row) => row.id === id).forEach((row) => (row.revoked = true))),
    revokePending: vi.fn(async (name) => void rows.filter((row) => row.name === name && !row.keyHash).forEach((row) => (row.revoked = true))),
  };
});

describe('acesso próprio de cada computador do robô', () => {
  it('o código do instalador vira a chave uma vez só, e só os resumos vão para o banco', async () => {
    const service = build();
    const code = codeIn((await service.createInstaller('PC TESTE', 'admin')).content);
    expect(code).toHaveLength(64);

    const installed = await service.redeem(code);
    expect(installed?.name).toBe('PC TESTE');
    expect(await service.redeem(code)).toBeNull();
    expect(JSON.stringify(rows)).not.toContain(code);
    expect(JSON.stringify(rows)).not.toContain(installed?.key);
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain(code);

    const access = await service.identify(installed!.key);
    expect(access).toMatchObject({ status: 'ok', machine: { name: 'PC TESTE', chosenByAdmin: true } });
    // Depois de reiniciar o servidor, é o mesmo computador.
    expect(await build().identify(installed!.key)).toEqual(access);
  });

  it('código vencido, trocado por outro ou inventado não instala', async () => {
    const service = build();
    const old = codeIn((await service.createInstaller('PC TESTE', 'admin')).content);
    const current = codeIn((await service.createInstaller('PC TESTE', 'admin')).content);
    expect(await service.redeem(old)).toBeNull();
    expect(await service.redeem('a'.repeat(64))).toBeNull();
    expect(await service.redeem('')).toBeNull();
    now += 24 * 60 * 60_000 + 1;
    expect(await service.redeem(current)).toBeNull();
  });

  it('cancelar vale na hora, só para aquele computador, e continua depois de reler o banco', async () => {
    const service = build();
    const install = async (name: string) => (await service.redeem(codeIn((await service.createInstaller(name, 'admin')).content)))!.key;
    const [a, b] = [await install('PC A'), await install('PC B')];
    const first = await service.identify(a);
    if (first.status !== 'ok') throw new Error('devia entrar');
    expect(service.hasOwnKey(first.machine.id)).toBe(true);

    await service.revoke(first.machine.id);
    expect((await service.identify(a)).status).toBe('revoked');
    expect((await service.identify(b)).status).toBe('ok');
    expect(service.hasOwnKey(first.machine.id)).toBe(false);
    now += 61_000;
    expect((await service.identify(a)).status).toBe('revoked');
    await expect(service.revoke('outro')).rejects.toThrow(/inválido/);
  });

  it('banco fora do ar: quem já entrou continua; chave desconhecida não', async () => {
    const service = build();
    const { key } = (await service.redeem(codeIn((await service.createInstaller('PC TESTE', 'admin')).content)))!;
    store.list.mockRejectedValue(new Error('fora'));
    now += 61_000;
    expect((await service.identify(key)).status).toBe('ok');
    expect((await service.identify('robo_inventada')).status).toBe('unknown');
    expect((await service.identify('chave-comum')).status).toBe('unknown');
  });

  it('o nome do computador não vira comando no instalador', async () => {
    const name = `x'; Remove-Item C:\\ $&`;
    const text = (await build().createInstaller(name, 'admin')).content.toString('utf8');
    expect(text).not.toContain('Remove-Item C:');
    expect(Buffer.from(/\$nome = '([A-Za-z0-9+/=]+)'/.exec(text)![1]!, 'base64').toString('utf8')).toBe(name);
    // O Windows precisa de CRLF em todas as linhas.
    expect(text.replaceAll('\r\n', '')).not.toContain('\n');
  });
});
