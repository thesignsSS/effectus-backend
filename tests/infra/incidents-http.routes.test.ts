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
  resolvedAt: null,
  resolvedBy: null,
};

function build() {
  const store = {
    list: vi.fn(async () => [INCIDENT]),
    update: vi.fn(async (_id: string, patch: Record<string, unknown>) => ({ ...INCIDENT, ...patch })),
    record: vi.fn(),
  };
  const scan = vi.fn(async () => 2);
  const profiles: Record<string, { isActive: boolean; isAdmin: boolean }> = {
    admin: { isActive: true, isAdmin: true },
    corretor: { isActive: true, isAdmin: false },
  };
  const routes = new IncidentsHttpRoutes(
    store as never,
    scan,
    { getById: vi.fn(async (id: string) => profiles[id] ?? null) } as never,
    { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
  );
  return { routes, store, scan };
}

async function call(routes: IncidentsHttpRoutes, method: string, path: string, body?: unknown) {
  let status = 0;
  let text = '';
  const request = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { method }) as unknown as IncomingMessage;
  const response = {
    writeHead: (code: number) => {
      status = code;
      return response;
    },
    end: (chunk?: string) => {
      text = chunk ?? '';
    },
  } as unknown as ServerResponse;
  await routes.handle(request, new URL(`http://x${path}`), response);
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
    expect((await call(routes, 'POST', '/api/incidents/scan', { userId: 'admin' })).json).toEqual({ ok: true, fresh: 2 });
    expect(scan).toHaveBeenCalled();
  });
});
