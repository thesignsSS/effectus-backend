import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { clientIp } from '../../src/app/infra/http/caller-identity.js';
import {
  applyProtectionHeaders,
  isAllowedOrigin,
  isRateLimitExempt,
  RateLimiter,
} from '../../src/app/infra/http/http-protection.js';

function fakeResponse() {
  const headers: Record<string, string> = {};
  return {
    headers,
    response: { setHeader: (name: string, value: string) => (headers[name.toLowerCase()] = value) } as unknown as ServerResponse,
  };
}

function fakeRequest(headers: Record<string, string>) {
  return { headers, socket: { remoteAddress: '10.0.0.9' } } as unknown as IncomingMessage;
}

describe('CORS e cabeçalhos de proteção', () => {
  it('só o site e o PC de desenvolvimento podem ler as respostas no navegador', () => {
    expect(isAllowedOrigin('https://effectuscb.com')).toBe(true);
    expect(isAllowedOrigin('https://www.effectuscb.com')).toBe(true);
    expect(isAllowedOrigin('http://localhost:5173')).toBe(true);
    expect(isAllowedOrigin('http://127.0.0.1:4173')).toBe(true);
    expect(isAllowedOrigin('https://effectuscb.com.golpe.example')).toBe(false);
    expect(isAllowedOrigin('http://effectuscb.com')).toBe(false);
    expect(isAllowedOrigin('https://outro-site.example')).toBe(false);
  });

  it('devolve a origem do site e os cabeçalhos de proteção', () => {
    const { headers, response } = fakeResponse();
    expect(applyProtectionHeaders(fakeRequest({ origin: 'https://effectuscb.com' }), response)).toBeNull();
    expect(headers['access-control-allow-origin']).toBe('https://effectuscb.com');
    expect(headers['access-control-allow-headers']).toContain('x-user-token');
    expect(headers['strict-transport-security']).toContain('max-age=');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['x-frame-options']).toBe('DENY');
  });

  it('site estranho não recebe permissão e fica anotado', () => {
    const { headers, response } = fakeResponse();
    expect(applyProtectionHeaders(fakeRequest({ origin: 'https://outro-site.example' }), response)).toBe('https://outro-site.example');
    expect(headers['access-control-allow-origin']).toBeUndefined();
    expect(headers['x-content-type-options']).toBe('nosniff');
  });

  it('robô e chamadas sem navegador (sem origem) seguem normais', () => {
    const { headers, response } = fakeResponse();
    expect(applyProtectionHeaders(fakeRequest({}), response)).toBeNull();
    expect(headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('endereço de quem chamou', () => {
  it('usa o último da lista (o que o proxy anotou), não o que quem chama inventa', () => {
    expect(clientIp(fakeRequest({ 'x-forwarded-for': '1.1.1.1, 203.0.113.7' }))).toBe('203.0.113.7');
    expect(clientIp(fakeRequest({ 'x-forwarded-for': '203.0.113.7' }))).toBe('203.0.113.7');
    expect(clientIp(fakeRequest({}))).toBe('10.0.0.9');
  });
});

describe('limite de chamadas por endereço', () => {
  const limits = { requests: 5, requestsWindowMs: 60_000, failures: 3, failuresWindowMs: 60_000, blockMs: 120_000 };

  it('chamadas demais: espera e depois libera', () => {
    let now = 0;
    const limiter = new RateLimiter(limits, () => now);
    const blocked: string[] = [];
    limiter.setOnBlock(({ ip, reason }) => blocked.push(`${ip}:${reason}`));
    for (let i = 0; i < 5; i++) expect(limiter.hit('1.2.3.4')).toBe(0);
    expect(limiter.hit('1.2.3.4')).toBe(120);
    expect(limiter.hit('5.6.7.8')).toBe(0);
    expect(blocked).toEqual(['1.2.3.4:excesso']);
    now = 60_000;
    expect(limiter.hit('1.2.3.4')).toBe(60);
    now = 121_000;
    expect(limiter.hit('1.2.3.4')).toBe(0);
    expect(limiter.report().blockedTotal).toBe(1);
  });

  it('muitas chaves ou sessões erradas bloqueiam o endereço', () => {
    const now = 0;
    const limiter = new RateLimiter(limits, () => now);
    for (let i = 0; i < 3; i++) limiter.fail('9.9.9.9');
    expect(limiter.hit('9.9.9.9')).toBe(0);
    limiter.fail('9.9.9.9');
    expect(limiter.hit('9.9.9.9')).toBeGreaterThan(0);
    expect(limiter.report().blockedNow).toEqual([expect.objectContaining({ ip: '9.9.9.9', reason: 'falhas' })]);
  });

  it('janela anda: chamadas antigas deixam de contar', () => {
    let now = 0;
    const limiter = new RateLimiter(limits, () => now);
    for (let i = 0; i < 5; i++) limiter.hit('1.2.3.4');
    now = 61_000;
    expect(limiter.hit('1.2.3.4')).toBe(0);
    limiter.prune();
  });

  it('robô, agentes e o próprio servidor ficam fora do limite', () => {
    expect(isRateLimitExempt('/api/caixa-robot/live', '203.0.113.7')).toBe(true);
    expect(isRateLimitExempt('/api/incident-agent/security', '203.0.113.7')).toBe(true);
    expect(isRateLimitExempt('/api/me', '127.0.0.1')).toBe(true);
    expect(isRateLimitExempt('/api/me', '203.0.113.7')).toBe(false);
    expect(isRateLimitExempt('/api/caixa-registrations/summary', '203.0.113.7')).toBe(false);
  });

  it('anota sites estranhos que tentaram ler o servidor', () => {
    const limiter = new RateLimiter(limits);
    limiter.refusedOrigin('https://outro-site.example');
    limiter.refusedOrigin('https://outro-site.example');
    expect(limiter.report().refusedOrigins).toEqual([{ origin: 'https://outro-site.example', count: 2 }]);
  });
});
