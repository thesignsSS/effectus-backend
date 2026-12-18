import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { IncidentsHttpRoutes } from '../../src/app/infra/http/incidents-http.routes.js';

const INCIDENT = {
  id: 'inc-1',
  fingerprint: 'fila:p1',
  kind: 'fila',
  proposalId: 'p1',
  title: 'Na fila do robô há 4 h',
  message: 'Parado',
  evidence: {},
  status: 'nova',
  occurrences: 1,
  firstSeenAt: '2026-12-16T10:00:00Z',
  lastSeenAt: '2026-12-16T10:00:00Z',
  diagnosis: null,
  prUrl: null,
  suggestion: { person: 0, fields: { 'Nome da Mãe': 'MARIA TESTE' }, reason: 'Está na identidade' },
  resolvedAt: null,
  resolvedBy: null,
};

function build() {
  const store = {
    list: vi.fn(async () => [INCIDENT]),
    update: vi.fn(async (_id: string, patch: Record<string, unknown>) => ({ ...INCIDENT, ...patch })),
    record: vi.fn(),
    getById: vi.fn(async (id: string) => (id === 'inc-1' ? INCIDENT : null)),
  };
  const scan = vi.fn(async () => ({ fresh: 2, errors: 0 }));
  const notifyProposal = vi.fn(async () => undefined);
  const learning = {
    reflexes: {
      list: vi.fn(async () => []),
      setActive: vi.fn(async (id: string, active: boolean) => ({ id, active })),
      learnFrom: vi.fn(async () => null),
    },
    report: { build: vi.fn(async (days?: number) => ({ seen: 0, days })) },
  };
  const caixa = {
    getForProposal: vi.fn(async () => null),
    getScreenshot: vi.fn(async () => null),
    updateData: vi.fn(async () => ({})),
  };
  const profiles: Record<string, { isActive: boolean; isAdmin: boolean }> = {
    admin: { isActive: true, isAdmin: true },
    corretor: { isActive: true, isAdmin: false },
  };
  const routes = new IncidentsHttpRoutes(
    store as never,
    scan,
    { getById: vi.fn(async (id: string) => profiles[id] ?? null) } as never,
    { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    { agentApiKey: 'chave-do-agente', caixa: caixa as never, notifyProposal },
    learning,
  );
  return { routes, store, scan, caixa, notifyProposal, learning };
}

async function call(routes: IncidentsHttpRoutes, method: string, path: string, body?: unknown, agentKey?: string, agentName?: string) {
  let status = 0;
  let text = '';
  const request = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
    method,
    headers: { ...(agentKey ? { 'x-agent-key': agentKey } : {}), ...(agentName ? { 'x-agent-name': agentName } : {}) },
  }) as unknown as IncomingMessage;
  const response = {
    writeHead: (code: number) => {
      status = code;
      return response;
    },
    end: (chunk?: string) => {
      text = chunk ?? '';
    },
  } as unknown as ServerResponse;
  const url = new URL(`http://x${path}`);
  await (routes.isAgentRoute(url.pathname) ? routes.handleAgent(request, url, response) : routes.handle(request, url, response));
  return { status, json: JSON.parse(text) };
}

describe('rotas das falhas do sistema', () => {
  it('só admin vê', async () => {
    const { routes } = build();
    expect((await call(routes, 'GET', '/api/incidents?userId=corretor')).status).toBe(403);
    const ok = await call(routes, 'GET', '/api/incidents?userId=admin&status=nova,xyz');
    expect(ok.status).toBe(200);
    expect(ok.json.items[0]).toMatchObject({ id: 'inc-1', kind: 'fila' });
  });

  it('filtra só situações válidas', async () => {
    const { routes, store } = build();
    await call(routes, 'GET', '/api/incidents?userId=admin&status=nova,xyz');
    expect(store.list).toHaveBeenCalledWith({ statuses: ['nova'], limit: 200 });
  });

  it('muda a situação com quem resolveu', async () => {
    const { routes, store } = build();
    const result = await call(routes, 'POST', '/api/incidents/inc-1/status', { userId: 'admin', status: 'resolvida', diagnosis: 'Etapa errada' });
    expect(result.status).toBe(200);
    expect(store.update).toHaveBeenCalledWith('inc-1', { status: 'resolvida', resolvedBy: 'admin', diagnosis: 'Etapa errada' });
    expect((await call(routes, 'POST', '/api/incidents/inc-1/status', { userId: 'admin', status: 'feita' })).status).toBe(400);
  });

  it('roda o monitor na hora', async () => {
    const { routes, scan } = build();
    expect((await call(routes, 'POST', '/api/incidents/scan', { userId: 'admin' })).json).toEqual({ ok: true, fresh: 2, errors: 0 });
    expect(scan).toHaveBeenCalled();
  });

  it('aplicar sugestão só salva os dados (não manda ao robô) e fecha a falha', async () => {
    const { routes, caixa, store } = build();
    const result = await call(routes, 'POST', '/api/incidents/inc-1/apply', { userId: 'admin' });
    expect(result.status).toBe(200);
    expect(caixa.updateData).toHaveBeenCalledWith({ proposalId: 'p1', data: { 'Nome da Mãe': 'MARIA TESTE' }, sendToRobot: false, person: 0 });
    expect(store.update).toHaveBeenCalledWith('inc-1', expect.objectContaining({ status: 'resolvida', resolvedBy: 'admin' }));
    expect((await call(routes, 'POST', '/api/incidents/inc-1/apply', { userId: 'corretor' })).status).toBe(403);
  });

  describe('agente de triagem', () => {
    it('precisa da chave própria', async () => {
      const { routes } = build();
      expect((await call(routes, 'GET', '/api/incident-agent/incidents')).status).toBe(401);
      expect((await call(routes, 'GET', '/api/incident-agent/incidents', undefined, 'errada')).status).toBe(401);
      const ok = await call(routes, 'GET', '/api/incident-agent/incidents', undefined, 'chave-do-agente');
      expect(ok.status).toBe(200);
    });

    it('escreve diagnóstico e sugestão, mas não fecha a falha', async () => {
      const { routes, store, notifyProposal } = build();
      const ok = await call(
        routes,
        'POST',
        '/api/incident-agent/incidents/inc-1/diagnosis',
        { status: 'correcao_proposta', diagnosis: 'Mãe na identidade', prUrl: 'https://github.com/org/repo/pull/1', suggestion: { fields: { 'Nome da Mãe': 'MARIA TESTE' }, reason: 'RG' } },
        'chave-do-agente',
      );
      expect(ok.status).toBe(200);
      expect(store.update).toHaveBeenCalledWith('inc-1', {
        status: 'correcao_proposta',
        diagnosis: 'Mãe na identidade',
        prUrl: 'https://github.com/org/repo/pull/1',
        suggestion: { person: 0, fields: { 'Nome da Mãe': 'MARIA TESTE' }, reason: 'RG' },
      });
      expect(notifyProposal).toHaveBeenCalledTimes(1);
      const closing = await call(routes, 'POST', '/api/incident-agent/incidents/inc-1/diagnosis', { status: 'resolvida', diagnosis: 'x' }, 'chave-do-agente');
      expect(closing.status).toBe(400);
    });
  });

  it('chave derivada da chave do robô é estável e diferente dela', async () => {
    const { deriveIncidentAgentKey } = await import('../../src/app/infra/http/incidents-http.routes.js');
    const derived = deriveIncidentAgentKey('chave-do-robo-teste');
    expect(derived).toBe(deriveIncidentAgentKey('chave-do-robo-teste'));
    expect(derived).not.toContain('chave-do-robo-teste');
    expect(deriveIncidentAgentKey(undefined)).toBeUndefined();
  });

  it('sala dos agentes: conta as falhas abertas e lembra quando o agente passou', async () => {
    const { routes } = build();
    expect((await routes.activity()).lastAgentAt).toBeNull();
    await call(routes, 'GET', '/api/incident-agent/incidents', undefined, 'chave-do-agente');
    const activity = await routes.activity();
    expect(activity.lastAgentAt).not.toBeNull();
    expect(activity.lastAgentAction).toBe('olhando as falhas novas');
    expect(activity.open).toBeGreaterThanOrEqual(0);
  });

  it('fase 4: ignorar ensina reflexo; relatório e reflexos só para admin', async () => {
    const { routes, learning } = build();
    await call(routes, 'POST', '/api/incidents/inc-1/status', { userId: 'admin', status: 'ignorada' });
    expect(learning.reflexes.learnFrom).toHaveBeenCalledWith(expect.objectContaining({ status: 'ignorada' }));

    const report = await call(routes, 'GET', '/api/incidents/report?userId=admin&days=7');
    expect(report.status).toBe(200);
    expect(learning.report.build).toHaveBeenCalledWith(7);
    expect((await call(routes, 'GET', '/api/incidents/report?userId=corretor')).status).toBe(403);

    expect((await call(routes, 'GET', '/api/incidents/reflexes?userId=admin')).status).toBe(200);
    const off = await call(routes, 'POST', '/api/incidents/reflexes/r1', { userId: 'admin', active: false });
    expect(off.status).toBe(200);
    expect(learning.reflexes.setActive).toHaveBeenCalledWith('r1', false);
    expect((await call(routes, 'POST', '/api/incidents/reflexes/r1', { userId: 'admin', active: 'nao' })).status).toBe(400);
  });
});

describe('rotas do agente de segurança', () => {
  it('achado vira alerta; admins listados; só com a chave do agente', async () => {
    const { routes } = build();
    const raiseFinding = vi.fn(async () => ({ recorded: true, fresh: true }));
    routes.setSecurityTools({ listAdmins: vi.fn(async () => [{ id: 'a1', name: 'ANA ADMIN' }]), raiseFinding });

    expect((await call(routes, 'GET', '/api/incident-agent/security/admins')).status).toBe(401);
    const admins = await call(routes, 'GET', '/api/incident-agent/security/admins', undefined, 'chave-do-agente', 'seguranca');
    expect(admins.json.admins).toEqual([{ id: 'a1', name: 'ANA ADMIN' }]);

    const bad = await call(routes, 'POST', '/api/incident-agent/security/findings', { title: 'x' }, 'chave-do-agente', 'seguranca');
    expect(bad.status).toBe(400);
    const ok = await call(
      routes,
      'POST',
      '/api/incident-agent/security/findings',
      { fingerprint: 'npm:site:pacote', title: 'biblioteca com falha', message: 'pacote 1.0', evidence: { severity: 'high' } },
      'chave-do-agente',
      'seguranca',
    );
    expect(ok.json).toMatchObject({ ok: true, recorded: true, fresh: true });
    expect(raiseFinding).toHaveBeenCalledWith({ fingerprint: 'npm:site:pacote', title: 'biblioteca com falha', message: 'pacote 1.0', evidence: { severity: 'high' } });
  });

  it('a sala mostra o agente de segurança separado do de triagem', async () => {
    const { routes } = build();
    routes.setSecurityTools({ listAdmins: vi.fn(async () => []), raiseFinding: vi.fn() });
    await call(routes, 'GET', '/api/incident-agent/security/admins', undefined, 'chave-do-agente', 'seguranca');
    const security = await routes.securityActivity();
    const triage = await routes.activity();
    expect(security.lastAgentAction).toBe('conferindo os administradores');
    expect(triage.lastAgentAt).toBeNull();
  });

  it('a lista do agente de triagem não traz alerta de segurança', async () => {
    const { routes, store } = build();
    store.list.mockResolvedValueOnce([INCIDENT, { ...INCIDENT, id: 'sec-1', kind: 'seguranca' }] as never);
    const triage = await call(routes, 'GET', '/api/incident-agent/incidents?status=nova', undefined, 'chave-do-agente');
    expect(triage.json.items.map((item: { id: string }) => item.id)).toEqual(['inc-1']);
    store.list.mockResolvedValueOnce([INCIDENT, { ...INCIDENT, id: 'sec-1', kind: 'seguranca' }] as never);
    const security = await call(routes, 'GET', '/api/incident-agent/incidents?status=nova&kind=seguranca', undefined, 'chave-do-agente', 'seguranca');
    expect(security.json.items.map((item: { id: string }) => item.id)).toEqual(['sec-1']);
  });
});
