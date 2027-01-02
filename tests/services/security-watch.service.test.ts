import { describe, expect, it, vi } from 'vitest';
import { isSystemRoute, SECURITY_LIMITS, SecurityWatchService } from '../../src/app/services/security-watch.service.js';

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
    { notifyAdminsAboutIncident, notifyAdminsAboutFailures: vi.fn(async () => undefined) },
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

  it('download em massa: administrador só avisa a partir de 60; corretor continua em 30', async () => {
    const { watch, record } = build([['a1']]);
    await watch.checkAdmins();
    const open = async (userId: string, times: number) => {
      for (let i = 0; i < times; i += 1) await watch.onDocumentAccess({ userId, route: 'GET /api/proposals/:id/documents/:id/download' });
    };
    await open('a1', 59);
    await open('c1', 29);
    expect(record).not.toHaveBeenCalled();
    await open('c1', 1);
    expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ fingerprint: 'seguranca:download:c1' }));
    await open('a1', 1);
    expect(record).toHaveBeenCalledTimes(2);
    expect(record).toHaveBeenLastCalledWith(
      expect.objectContaining({ fingerprint: 'seguranca:download:a1', message: expect.stringContaining('60 documentos') }),
    );
  });

  it('download em massa: sem a lista de administradores, ou ao deixar de ser um, vale o limite de 30', async () => {
    const open = async (watch: SecurityWatchService) => {
      for (let i = 0; i < 30; i += 1) await watch.onDocumentAccess({ userId: 'a1', route: 'GET /api/proposals/:id/documents/:id/download' });
    };
    const fresh = build();
    await open(fresh.watch);
    expect(fresh.record).toHaveBeenCalledTimes(1);

    const removed = build([['a1', 'n1'], ['n1']]);
    await removed.watch.checkAdmins();
    await removed.watch.checkAdmins();
    await open(removed.watch);
    expect(removed.record).toHaveBeenCalledTimes(1);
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

describe('varreduras da internet', () => {
  /** Banco de mentira que sobrevive ao "reinício" do servidor. */
  function server(start: string) {
    const rows: Array<Record<string, any>> = [];
    let now = Date.parse(start);
    const store = {
      list: async () => rows.map((row) => ({ ...row })),
      record: async (item: Record<string, any>) => {
        let row = rows.find((other) => other.fingerprint === item.fingerprint);
        const outcome = row ? 'counted' : 'created';
        if (row) Object.assign(row, item);
        else rows.push((row = { ...item, id: `i${rows.length}`, status: 'nova', occurrences: 1 }));
        return { incident: row, outcome };
      },
      update: async (id: string, patch: Record<string, unknown>) => Object.assign(rows.find((row) => row.id === id)!, patch),
    };
    const incidentBell = vi.fn(async () => undefined);
    const summaryBell = vi.fn(async (_input: { title: string; message: string }) => undefined);
    const boot = () =>
      new SecurityWatchService(
        store as never,
        { notifyAdminsAboutIncident: incidentBell, notifyAdminsAboutFailures: summaryBell },
        { getById: async () => null },
        async () => ['a1'],
        { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        () => now,
      );
    return { rows, incidentBell, summaryBell, boot, at: (iso: string) => (now = Date.parse(iso)) };
  }
  const hit = async (watch: SecurityWatchService, ip: string, route: string, times: number = SECURITY_LIMITS.badKeyPerIp) => {
    for (let i = 0; i < times; i += 1) await watch.onBadKey({ ip, route });
  };

  it('separa rota do sistema de caminho de varredura', () => {
    for (const route of ['GET /api/me', 'GET /api/proposals/:id/documents']) expect(isSystemRoute(route)).toBe(true);
    for (const route of ['GET /', 'GET /search', 'GET /env-config.js', 'GET /api/.env', 'GET /api/v1/users', 'GET /apis']) {
      expect(isSystemRoute(route)).toBe(false);
    }
  });

  it('junta os endereços do dia num resumo só, mesmo com reinício, e toca o sino uma vez às 8h do dia seguinte', async () => {
    const env = server('2026-12-31T05:53:00Z');
    let watch = env.boot();
    await hit(watch, '1.1.1.1', 'GET /sitemap.xml');
    await watch.onRateBlocked({ ip: '1.1.1.1', reason: 'falhas' });
    watch = env.boot();
    env.at('2027-01-01T01:31:00Z'); // 22:31 de 31/12 em Fortaleza
    await Promise.all([hit(watch, '2.2.2.2', 'GET /search'), hit(watch, '3.3.3.3', 'GET /search')]);

    expect(env.rows).toHaveLength(1);
    expect(env.rows[0]).toMatchObject({ fingerprint: 'seguranca:varredura:2026-12-31', title: expect.stringContaining('31/12') });
    expect(env.rows[0].evidence.enderecos).toHaveLength(3);
    expect(env.incidentBell).not.toHaveBeenCalled();

    expect(await watch.sendScanSummary()).toBe(false); // ainda é dia 31
    env.at('2027-01-01T10:59:00Z');
    expect(await watch.sendScanSummary()).toBe(false); // 7:59
    env.at('2027-01-01T11:00:00Z');
    expect(await watch.sendScanSummary()).toBe(true);
    expect(env.summaryBell.mock.calls[0][0].message).toContain('3 em 31/12');
    expect(env.summaryBell.mock.calls[0][0].message.length).toBeLessThanOrEqual(80);
    expect(env.rows[0].status).toBe('resolvida');
    expect(await env.boot().sendScanSummary()).toBe(false);
    expect(env.summaryBell).toHaveBeenCalledTimes(1);
  });

  it('insistência em rota do sistema continua avisando na hora, e o bloqueio também', async () => {
    const env = server('2026-12-31T15:00:00Z');
    const watch = env.boot();
    await hit(watch, '4.4.4.4', 'GET /api/proposals');
    await watch.onRateBlocked({ ip: '4.4.4.4', reason: 'falhas' });
    expect(env.incidentBell).toHaveBeenCalledTimes(2);
  });

  it('bloqueio só fica quieto quando é varredura: misturada com o sistema, sessão falsa ou excesso avisa', async () => {
    const env = server('2026-12-31T15:00:00Z');
    const watch = env.boot();
    await hit(watch, '5.5.5.5', 'GET /search');
    await hit(watch, '5.5.5.5', 'GET /api/me', SECURITY_LIMITS.seriousPerIp);
    await watch.onRateBlocked({ ip: '5.5.5.5', reason: 'falhas' });
    await watch.onRateBlocked({ ip: '6.6.6.6', reason: 'falhas' });
    await hit(watch, '7.7.7.7', 'GET /search');
    await watch.onRateBlocked({ ip: '7.7.7.7', reason: 'excesso' });
    expect(env.incidentBell).toHaveBeenCalledTimes(3);
  });
});
