import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import {
  assertBodyIdentity,
  CallerIdentityService,
  IdentityMismatchError,
  requiresUserToken,
  routeKey,
  verifiedCaller,
} from '../../src/app/infra/http/caller-identity.js';
import { IncidentsHttpRoutes } from '../../src/app/infra/http/incidents-http.routes.js';

const ADMIN = '11111111-1111-1111-1111-111111111111';
const CORRETOR = '22222222-2222-2222-2222-222222222222';
const TOKENS: Record<string, string> = { 'token-admin': ADMIN, 'token-corretor': CORRETOR };

function logger() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function service(now = () => 0) {
  const verify = vi.fn(async (token: string) => TOKENS[token] ?? null);
  return { identity: new CallerIdentityService(verify, logger() as never, now), verify };
}

function request(method: string, token?: string, body?: unknown) {
  return Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
    method,
    headers: token ? { 'x-user-token': token } : {},
  }) as unknown as IncomingMessage;
}

describe('CallerIdentityService', () => {
  it('pedido sem token passa (fase A) e é contado por rota, sem os ids', async () => {
    const { identity, verify } = service();
    const url = new URL(`http://x/api/proposals/${ADMIN}/documents?brokerUserId=${ADMIN}`);
    expect(await identity.check(request('GET'), url)).toEqual({ status: 'none' });
    await identity.check(request('GET'), url);
    expect(verify).not.toHaveBeenCalled();
    expect(identity.report().withoutToken).toEqual([{ route: 'GET /api/proposals/:id/documents', count: 2 }]);
  });

  it('token válido: guarda quem é e aceita o mesmo usuário na URL', async () => {
    const { identity } = service();
    const req = request('GET', 'token-corretor');
    const result = await identity.check(req, new URL(`http://x/api/proposals?brokerUserId=${CORRETOR}`));
    expect(result).toEqual({ status: 'ok', userId: CORRETOR });
    expect(verifiedCaller(req)).toBe(CORRETOR);
  });

  it('token de um usuário com outro userId na URL é recusado', async () => {
    const { identity } = service();
    const req = request('GET', 'token-corretor');
    const result = await identity.check(req, new URL(`http://x/api/incidents?userId=${ADMIN}`));
    expect(result).toMatchObject({ status: 'mismatch', field: 'userId' });
    expect(verifiedCaller(req)).toBeNull();
  });

  it('token inválido ou vencido é recusado', async () => {
    const { identity } = service();
    expect(await identity.check(request('GET', 'token-falso'), new URL('http://x/api/me'))).toEqual({ status: 'invalid' });
    expect(identity.report().counts.invalid).toBe(1);
  });

  it('guarda a conferência por alguns minutos', async () => {
    let now = 0;
    const { identity, verify } = service(() => now);
    await identity.check(request('GET', 'token-admin'), new URL('http://x/api/me'));
    await identity.check(request('GET', 'token-admin'), new URL('http://x/api/me'));
    expect(verify).toHaveBeenCalledTimes(1);
    now = 6 * 60 * 1000;
    await identity.check(request('GET', 'token-admin'), new URL('http://x/api/me'));
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it('Supabase fora do ar: recusa sem guardar, tenta de novo no próximo pedido', async () => {
    const verify = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(ADMIN);
    const identity = new CallerIdentityService(verify, logger() as never, () => 0);
    expect((await identity.check(request('GET', 'token-admin'), new URL('http://x/api/me'))).status).toBe('invalid');
    expect((await identity.check(request('GET', 'token-admin'), new URL('http://x/api/me'))).status).toBe('ok');
  });

  it('sem como conferir (sem Supabase), token nunca vale', async () => {
    const identity = new CallerIdentityService(null, logger() as never);
    expect((await identity.check(request('GET', 'token-admin'), new URL('http://x/api/me'))).status).toBe('invalid');
  });
});

describe('assertBodyIdentity', () => {
  it('recusa corpo com outro usuário só quando o pedido trouxe token', async () => {
    const { identity } = service();
    const req = request('POST', 'token-corretor');
    await identity.check(req, new URL('http://x/api/proposals'));
    expect(() => assertBodyIdentity(req, { brokerUserId: ADMIN })).toThrow(IdentityMismatchError);
    expect(() => assertBodyIdentity(req, { userId: ADMIN })).toThrow(IdentityMismatchError);
    expect(() => assertBodyIdentity(req, { brokerUserId: CORRETOR, ownerBrokerUserId: ADMIN })).not.toThrow();
    expect(() => assertBodyIdentity(request('POST'), { userId: ADMIN })).not.toThrow();
  });

  it('corretor com token não muda falha fingindo ser admin (403)', async () => {
    const { identity } = service();
    const routes = new IncidentsHttpRoutes(
      { getById: vi.fn(), update: vi.fn(), list: vi.fn(), record: vi.fn() } as never,
      vi.fn(),
      { getById: vi.fn(async () => ({ isActive: true, isAdmin: true })) } as never,
      logger() as never,
      { agentApiKey: 'x' },
    );
    const req = request('POST', 'token-corretor', { userId: ADMIN, status: 'resolvida' });
    const url = new URL('http://x/api/incidents/inc-1/status');
    await identity.check(req, url);
    let status = 0;
    const response = {
      writeHead: (code: number) => {
        status = code;
        return response;
      },
      end: () => undefined,
    } as unknown as ServerResponse;
    await routes.handle(req, url, response);
    expect(status).toBe(403);
  });
});

describe('checkSocket (chat em tempo real)', () => {
  it('sem token passa e conta; token de outra pessoa ou inválido é recusado', async () => {
    const { identity } = service();
    expect(await identity.checkSocket(null, ADMIN)).toEqual({ status: 'none' });
    expect(await identity.checkSocket('token-admin', ADMIN)).toEqual({ status: 'ok', userId: ADMIN });
    expect(await identity.checkSocket('token-corretor', ADMIN)).toMatchObject({ status: 'mismatch' });
    expect(await identity.checkSocket('token-falso', ADMIN)).toEqual({ status: 'invalid' });
    expect(identity.report().withoutToken).toEqual([{ route: 'WS /ws/chat', count: 1 }]);
  });
});

describe('routeKey', () => {
  it('troca ids por :id', () => {
    expect(routeKey('PATCH', `/api/proposals/${ADMIN}/status`)).toBe('PATCH /api/proposals/:id/status');
    expect(routeKey(undefined, '/api/jobs/42')).toBe('GET /api/jobs/:id');
  });
});

describe('requiresUserToken (fase C)', () => {
  it('rotas do site exigem token', () => {
    expect(requiresUserToken('GET', '/api/notifications')).toBe(true);
    // Atalho do iPhone: só a entrega dispensa o token; ver e apagar exigem.
    expect(requiresUserToken('POST', '/api/atalho/documentos')).toBe(false);
    expect(requiresUserToken('GET', '/api/atalho/documentos')).toBe(true);
    expect(requiresUserToken('DELETE', '/api/atalho/documentos')).toBe(true);
    expect(requiresUserToken('GET', '/api/atalho/chave')).toBe(true);
    expect(requiresUserToken('GET', '/api/invitations/pending-summary')).toBe(true);
    expect(requiresUserToken('GET', '/api/proposals/abc/documents/def/view')).toBe(true);
    expect(requiresUserToken('POST', '/api/assistant/chat')).toBe(true);
    expect(requiresUserToken('GET', '/api/caixa-robot/status')).toBe(true);
    expect(requiresUserToken('GET', '/api/caixa-robot/live')).toBe(true);
    expect(requiresUserToken('POST', '/api/caixa-robot/live/input')).toBe(true);
  });

  it('robô, agentes e fora de /api/ ficam de fora', () => {
    for (const path of ['heartbeat', 'claim', 'live/sync', 'consult/claim', 'consult/x/result', 'jobs/x/result', 'laudo/claim', 'laudo/x/result', 'laudo/cartorios/claim', 'laudo/cartorios/known', 'laudo/cartorios/result']) {
      expect(requiresUserToken('POST', '/api/caixa-robot/' + path)).toBe(false);
    }
    expect(requiresUserToken('GET', '/api/incident-agent/incidents')).toBe(false);
    expect(requiresUserToken('POST', '/api/incident-agent/incidents/x/diagnosis')).toBe(false);
    expect(requiresUserToken('GET', '/api/elias')).toBe(false);
    expect(requiresUserToken('GET', '/')).toBe(false);
    expect(requiresUserToken('GET', '/.env')).toBe(false);
  });
});
