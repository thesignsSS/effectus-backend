import { describe, expect, it, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { LaudoConsultationHttpRoutes } from '../../src/app/infra/http/laudo-consultation-http.routes.js';

const ITEMS = [
  { id: 'l1', matricula: '111', cartorio: 'C1', requestedBy: 'corretor-a', requestedByName: 'ANA', status: 'completed' },
  { id: 'l2', matricula: '222', cartorio: 'C2', requestedBy: 'corretor-b', requestedByName: 'BRUNO', status: 'completed' },
].map((item) => ({
  uf: null,
  municipio: null,
  cartorioNome: null,
  referencia: null,
  resultMessage: null,
  result: null,
  comments: [],
  attachments: [],
  attempts: 1,
  claimedAt: null,
  finishedAt: null,
  createdAt: '2026-12-16T10:00:00Z',
  updatedAt: '2026-12-16T10:00:00Z',
  ...item,
}));

function build() {
  const service = {
    list: vi.fn(async (_limit: number, requestedBy?: string) =>
      requestedBy ? ITEMS.filter((item) => item.requestedBy === requestedBy) : ITEMS,
    ),
    get: vi.fn(async (id: string) => {
      const item = ITEMS.find((entry) => entry.id === id);
      if (!item) throw new Error('Consulta de laudo não encontrada');
      return item;
    }),
    siopiStatus: vi.fn(() => ({ online: true })),
  };
  const profiles: Record<string, { isActive: boolean; isAdmin: boolean; canConsultLaudo: boolean; fullName: string }> = {
    admin: { isActive: true, isAdmin: true, canConsultLaudo: false, fullName: 'ADMIN' },
    'corretor-a': { isActive: true, isAdmin: false, canConsultLaudo: true, fullName: 'ANA' },
  };
  const profileStore = { getById: vi.fn(async (id: string) => profiles[id] ?? null) };
  const routes = new LaudoConsultationHttpRoutes(
    service as never,
    profileStore as never,
    { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    1_000_000,
  );
  return { routes, service };
}

async function get(routes: LaudoConsultationHttpRoutes, path: string) {
  let status = 0;
  let body = '';
  const response = {
    writeHead: (code: number) => {
      status = code;
      return response;
    },
    end: (chunk?: string) => {
      body = chunk ?? '';
    },
  } as unknown as ServerResponse;
  const request = { method: 'GET' } as IncomingMessage;
  await routes.handle(request, new URL(`http://x${path}`), response, false);
  return { status, json: JSON.parse(body) as Record<string, unknown> };
}

describe('consulta de laudo: quem vê o quê', () => {
  it('admin vê todas e recebe isAdmin', async () => {
    const { routes } = build();
    const { json } = await get(routes, '/api/laudo-consultations?userId=admin');
    expect((json.items as Array<{ id: string }>).map((item) => item.id)).toEqual(['l1', 'l2']);
    expect(json.isAdmin).toBe(true);
  });

  it('corretor vê só as dele e não abre a dos colegas', async () => {
    const { routes, service } = build();
    const list = await get(routes, '/api/laudo-consultations?userId=corretor-a');
    expect(service.list).toHaveBeenCalledWith(200, 'corretor-a');
    expect((list.json.items as Array<{ id: string }>).map((item) => item.id)).toEqual(['l1']);
    expect(list.json.isAdmin).toBe(false);

    expect((await get(routes, '/api/laudo-consultations/l1?userId=corretor-a')).status).toBe(200);
    expect((await get(routes, '/api/laudo-consultations/l2?userId=corretor-a')).status).toBe(404);
    expect((await get(routes, '/api/laudo-consultations/l2/attachments/x?userId=corretor-a')).status).toBe(404);
    expect((await get(routes, '/api/laudo-consultations/l2?userId=admin')).status).toBe(200);
  });
});
