import { describe, expect, it, vi } from 'vitest';
import { SECURITY_LIMITS, SecurityWatchService } from '../../src/app/services/security-watch.service.js';

function build(admins: string[][] = [['a1']]) {
  let now = 1_000_000;
  const record = vi.fn(async (occurrence: Record<string, unknown>) => ({
    incident: { ...occurrence, id: 'i1', occurrences: 1 },
    outcome: 'created' as const,
  }));
  const notifyAdminsAboutIncident = vi.fn(async () => undefined);
  const names: Record<string, string> = { a1: 'ANA ADMIN', c1: 'CARLOS CORRETOR', n1: 'NOVA PESSOA' };
  const listAdminIds = vi.fn(async () => admins.shift() ?? ['a1']);
  const watch = new SecurityWatchService(
    { record } as never,
    { notifyAdminsAboutIncident },
    { getById: vi.fn(async (id: string) => (names[id] ? { fullName: names[id] } : null)) },
    listAdminIds,
    { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    () => now,
  );
  return { watch, record, notifyAdminsAboutIncident, advance: (ms: number) => (now += ms) };
}

describe('SecurityWatchService', () => {
  it('tentativa de agir como outro usuário vira alerta com os nomes e aviso no sino', async () => {
    const { watch, record, notifyAdminsAboutIncident } = build();
    await watch.onImpersonation({ tokenUserId: 'c1', claimedUserId: 'a1', route: 'GET /api/incidents', field: 'userId' });
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'seguranca',
        proposalId: null,
        fingerprint: 'seguranca:impersonacao:c1',
        message: expect.stringContaining('CARLOS CORRETOR pediu dados em nome de ANA ADMIN'),
      }),
    );
    expect(notifyAdminsAboutIncident).toHaveBeenCalledTimes(1);
  });

  it('chave errada: só avisa quando o mesmo endereço insiste, uma vez por janela', async () => {
    const { watch, record, advance } = build();
    for (let i = 0; i < SECURITY_LIMITS.badKeyPerIp - 1; i += 1) await watch.onBadKey({ ip: '1.2.3.4', route: 'GET /api/me' });
    await watch.onBadKey({ ip: '5.6.7.8', route: 'GET /api/me' });
    expect(record).not.toHaveBeenCalled();
    await watch.onBadKey({ ip: '1.2.3.4', route: 'GET /api/me' });
    expect(record).toHaveBeenCalledTimes(1);
    await watch.onBadKey({ ip: '1.2.3.4', route: 'GET /api/me' });
    expect(record).toHaveBeenCalledTimes(1);
    advance(SECURITY_LIMITS.windowMs + 1);
    for (let i = 0; i < SECURITY_LIMITS.badKeyPerIp; i += 1) await watch.onBadKey({ ip: '1.2.3.4', route: 'GET /api/me' });
    expect(record).toHaveBeenCalledTimes(2);
  });

  it('tokens inválidos: avisa ao chegar no limite', async () => {
    const { watch, record } = build();
    for (let i = 0; i < SECURITY_LIMITS.invalidTokens; i += 1) await watch.onInvalidToken({ ip: '1.2.3.4', route: 'GET /api/me' });
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ fingerprint: 'seguranca:token-invalido' }));
  });

  it('download em massa: proposta inteira (.zip) pesa mais; sem usuário não conta', async () => {
    const { watch, record } = build();
    await watch.onDocumentAccess({ userId: null, route: 'GET /api/proposals/:id/download', zip: true });
    for (let i = 0; i < 5; i += 1) await watch.onDocumentAccess({ userId: 'c1', route: 'GET /api/proposals/:id/download', zip: true });
    expect(record).not.toHaveBeenCalled();
    for (let i = 0; i < 5; i += 1) await watch.onDocumentAccess({ userId: 'c1', route: 'GET /api/proposals/:id/documents/:id/download' });
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ fingerprint: 'seguranca:download:c1', message: expect.stringContaining('CARLOS CORRETOR') }),
    );
  });

  it('novo administrador: a primeira conferência só guarda a lista', async () => {
    const { watch, record } = build([['a1'], ['a1', 'n1'], ['a1', 'n1']]);
    await watch.checkAdmins();
    expect(record).not.toHaveBeenCalled();
    await watch.checkAdmins();
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ fingerprint: 'seguranca:novo-admin:n1', message: expect.stringContaining('NOVA PESSOA') }),
    );
    await watch.checkAdmins();
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('falha ao registrar não derruba nada', async () => {
    const { watch, record, notifyAdminsAboutIncident } = build();
    record.mockRejectedValueOnce(new Error('tabela sem o tipo seguranca'));
    await expect(watch.onImpersonation({ tokenUserId: 'c1', route: 'x', field: 'userId' })).resolves.toBeUndefined();
    expect(notifyAdminsAboutIncident).not.toHaveBeenCalled();
  });
});

describe('achados do agente de segurança', () => {
  it('ganham prefixo fixo e título de segurança, e avisam no sino', async () => {
    const { watch, record, notifyAdminsAboutIncident } = build();
    const result = await watch.raiseFinding({ fingerprint: 'npm:backend:pacote-x', title: 'biblioteca com falha grave', message: 'pacote-x 1.0 (crítica)' });
    expect(result).toEqual({ recorded: true, fresh: true });
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'seguranca', fingerprint: 'seguranca:agente:npm:backend:pacote-x', title: 'Segurança — biblioteca com falha grave' }),
    );
    expect(notifyAdminsAboutIncident).toHaveBeenCalledTimes(1);
  });

  it('lista os administradores com nome', async () => {
    const { watch } = build([['a1', 'n1']]);
    expect(await watch.listAdmins()).toEqual([{ id: 'a1', name: 'ANA ADMIN' }, { id: 'n1', name: 'NOVA PESSOA' }]);
  });
});
