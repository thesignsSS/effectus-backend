import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CaixaRobotMachineRecord } from '../../src/app/domain/interfaces/caixa-robot-machine-store.interface.js';
import {
  CaixaRobotMachinesService,
  LEGACY_MACHINE_ID,
  robotIdentity,
} from '../../src/app/services/caixa-robot-machines.service.js';

const A = { id: 'aaaaaaaaaaaaaaaa', name: 'PC-A' };
const B = { id: 'bbbbbbbbbbbbbbbb', name: 'PC-B' };
const LEGACY = { id: LEGACY_MACHINE_ID, name: '' };

let now: number;
let rows: CaixaRobotMachineRecord[];
let store: { list: ReturnType<typeof vi.fn>; save: ReturnType<typeof vi.fn>; select: ReturnType<typeof vi.fn> };
const logger = { info: vi.fn(), warn: vi.fn() };

const build = () => new CaixaRobotMachinesService(store as never, logger as never, () => now);

/** O robô chama a cada 3 s. */
async function sync(service: CaixaRobotMachinesService, machine: typeof A, input: Record<string, unknown> = {}) {
  await service.seen(machine);
  return service.sync(machine.id, { busy: false, operator: null, ...input } as never);
}

beforeEach(() => {
  now = Date.parse('2026-12-30T12:00:00Z');
  rows = [];
  store = {
    list: vi.fn(async () => rows),
    save: vi.fn(async (row) => {
      const found = rows.find((item) => item.id === row.id);
      if (found) Object.assign(found, row);
      else rows.push({ ...row, selected: false });
    }),
    select: vi.fn(async (id) => rows.forEach((row) => (row.selected = row.id === id))),
  };
});

describe('robô em mais de um computador', () => {
  it('o primeiro que aparece trabalha; o segundo fica em espera', async () => {
    const service = build();
    expect((await sync(service, A)).active).toBe(true);
    expect((await sync(service, B)).active).toBe(false);
    expect(service.mayWork(A.id)).toBe(true);
    expect(service.mayWork(B.id)).toBe(false);
    expect(rows.find((row) => row.selected)?.id).toBe(A.id);
  });

  it('a troca espera o anterior terminar o cadastro e fechar a sessão', async () => {
    const service = build();
    await sync(service, A, { busy: true, operator: 'FULANO' });
    await sync(service, B);
    await service.select(B.id);

    expect(service.mayWork(A.id)).toBe(false);
    expect(service.mayWork(B.id)).toBe(false);
    expect((await service.view()).waitingFor).toBe('PC-A');
    expect(() => service.queue({ type: 'text', text: 'x' }, B.id)).toThrow(/PC-A está terminando/);

    // Terminou o cadastro, mas ainda não fechou a sessão.
    await sync(service, A);
    expect(service.mayWork(B.id)).toBe(false);

    await sync(service, A, { released: true });
    expect(service.mayWork(B.id)).toBe(true);
    expect((await service.view()).waitingFor).toBeNull();
  });

  it('se o anterior desligar no meio da troca, o novo é liberado', async () => {
    const service = build();
    await sync(service, A, { busy: true });
    await sync(service, B);
    await service.select(B.id);
    now += 31_000;
    await sync(service, B);
    expect(service.mayWork(B.id)).toBe(true);
  });

  it('se o anterior travar ligado, a espera tem limite', async () => {
    const service = build();
    await sync(service, A);
    await sync(service, B);
    await service.select(B.id);
    now += 16 * 60_000;
    await sync(service, A, { busy: true });
    await sync(service, B);
    expect(service.mayWork(B.id)).toBe(true);
  });

  it('não escolhe computador desligado nem desconhecido', async () => {
    const service = build();
    await sync(service, A);
    await sync(service, B);
    now += 31_000;
    await sync(service, A);
    await expect(service.select(B.id)).rejects.toThrow(/PC-B está desligado/);
    await expect(service.select('nada')).rejects.toThrow(/inválido/);
    expect(service.isActive(A.id)).toBe(true);
  });

  it('desligar o escolhido não passa a vez sozinho', async () => {
    const service = build();
    await sync(service, A);
    now += 10 * 60_000;
    await sync(service, B);
    expect(service.isActive(B.id)).toBe(false);
  });

  it('a tecla não vai para outro computador se a escolha mudou no meio', async () => {
    const service = build();
    await sync(service, A);
    await sync(service, B);
    service.queue({ type: 'text', text: 'senha' }, A.id);
    await service.select(B.id);
    await sync(service, B);
    expect(() => service.queue({ type: 'text', text: 'senha' }, A.id)).toThrow(/mudou para PC-B/);
    // A que ficou na fila também não chega a ninguém.
    expect((await sync(service, A, { released: true })).commands).toEqual([]);
    expect((await sync(service, B)).commands).toEqual([]);
  });

  it('computador em espera não manda a tela dele para o site', async () => {
    const service = build();
    await sync(service, A);
    await service.view();
    const result = await sync(service, B, { frame: { image: 'segredo', width: 1, height: 1 } });
    expect(result.viewerActive).toBe(false);
    expect(JSON.stringify(await service.view())).not.toContain('segredo');
  });

  it('a escolha e o nome continuam depois de o servidor reiniciar', async () => {
    const first = build();
    await sync(first, A);
    await sync(first, B);
    await first.select(B.id);
    await first.rename(B.id, '  Recepção ');

    const second = build();
    expect((await sync(second, A)).active).toBe(false);
    expect((await sync(second, B)).active).toBe(true);
    expect((await second.view()).machine).toEqual({ id: B.id, name: 'Recepção' });
  });

  it('nome repetido ou vazio é recusado', async () => {
    const service = build();
    await sync(service, A);
    await sync(service, B);
    await expect(service.rename(B.id, 'pc-a')).rejects.toThrow(/já existe/);
    await expect(service.rename(B.id, '   ')).rejects.toThrow(/inválido/);
  });

  it('versão antiga trabalha até se atualizar, e o mesmo computador assume', async () => {
    const service = build();
    expect((await sync(service, LEGACY)).active).toBe(true);
    expect(store.select).not.toHaveBeenCalled();
    now += 35_000;
    expect((await sync(service, A)).active).toBe(true);
    expect(rows.find((row) => row.selected)?.id).toBe(A.id);
    expect((await service.view()).machines.map((item) => item.name)).toEqual(['PC-A']);
  });

  it('banco fora do ar: o robô segue, e a escolha do admin volta quando o banco volta', async () => {
    rows = [{ ...B, selected: true, lastSeenAt: new Date(now).toISOString() }];
    store.list.mockRejectedValueOnce(new Error('fora do ar'));
    const service = build();
    expect((await sync(service, A)).active).toBe(true);
    expect(store.select).not.toHaveBeenCalled();
    now += 61_000;
    await sync(service, A);
    expect(service.isActive(B.id)).toBe(true);
  });

  it('se não gravar a escolha, nada muda', async () => {
    const service = build();
    await sync(service, A);
    await sync(service, B);
    store.select.mockRejectedValueOnce(new Error('fora do ar'));
    await expect(service.select(B.id)).rejects.toThrow('fora do ar');
    expect(service.mayWork(A.id)).toBe(true);
  });

  it('lê o computador dos cabeçalhos e aceita acento no nome', () => {
    expect(robotIdentity({ 'x-robot-machine': 'abcdef0123456789', 'x-robot-name': encodeURIComponent('RECEPÇÃO') })).toEqual({
      id: 'abcdef0123456789',
      name: 'RECEPÇÃO',
    });
    expect(robotIdentity({}).id).toBe(LEGACY_MACHINE_ID);
    expect(robotIdentity({ 'x-robot-machine': "x'; drop" }).id).toBe(LEGACY_MACHINE_ID);
    expect(robotIdentity({ 'x-robot-machine': 'abcdef0123456789', 'x-robot-name': '%E0%A4%A' }).name).toBe('');
  });
});
