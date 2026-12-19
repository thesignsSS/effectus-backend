import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * Fase D da segurança: o que todo pedido ao servidor passa antes das rotas.
 *
 * - CORS só para o site (effectuscb.com) e para o site rodando no PC (localhost).
 *   Robô, agentes e WhatsApp não usam navegador, então CORS não muda nada para eles.
 * - Cabeçalhos de proteção do navegador em todas as respostas.
 * - Limite por endereço: muitas chamadas seguidas, ou muitas chamadas com chave/
 *   sessão errada, deixam o endereço esperando alguns minutos (429).
 */

export const ALLOWED_ORIGINS = new Set(['https://effectuscb.com', 'https://www.effectuscb.com']);
const LOCAL_ORIGIN = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/;

export function isAllowedOrigin(origin: string): boolean {
  return ALLOWED_ORIGINS.has(origin) || LOCAL_ORIGIN.test(origin);
}

export const SECURITY_HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

function header(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/** Cabeçalhos de proteção + CORS. Devolve a origem recusada, se houver (para o relatório). */
export function applyProtectionHeaders(request: IncomingMessage, response: ServerResponse): string | null {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    response.setHeader(name, value);
  }
  response.setHeader('Vary', 'Origin');

  const origin = header(request, 'origin');
  if (!origin) return null;
  if (!isAllowedOrigin(origin)) return origin;

  response.setHeader('Access-Control-Allow-Origin', origin);
  response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key, x-user-token');
  response.setHeader('Access-Control-Max-Age', '600');
  return null;
}

export const RATE_LIMITS = {
  /** Chamadas por endereço em 5 minutos (o escritório todo junto fica bem abaixo). */
  requests: 3000,
  requestsWindowMs: 5 * 60_000,
  /** Chave ou sessão errada por endereço em 10 minutos. */
  failures: 40,
  failuresWindowMs: 10 * 60_000,
  /** Quanto tempo o endereço fica esperando. */
  blockMs: 10 * 60_000,
};

/** Rotas com chave própria e forte (robô e agentes): fora do limite. */
const EXEMPT_PREFIXES = ['/api/caixa-robot/', '/api/incident-agent/'];

export function isRateLimitExempt(pathname: string, ip: string): boolean {
  return (
    EXEMPT_PREFIXES.some((prefix) => pathname.startsWith(prefix)) ||
    ip === '127.0.0.1' ||
    ip === '::1' ||
    ip === '::ffff:127.0.0.1'
  );
}

type Blocked = { until: number; reason: 'excesso' | 'falhas' };

export class RateLimiter {
  private readonly requests = new Map<string, number[]>();
  private readonly failures = new Map<string, number[]>();
  private readonly blocked = new Map<string, Blocked>();
  private readonly refusedOrigins = new Map<string, number>();
  private blockedCount = 0;
  private onBlock: ((input: { ip: string; reason: Blocked['reason'] }) => void) | null = null;

  constructor(
    private readonly limits = RATE_LIMITS,
    private readonly now: () => number = Date.now,
  ) {}

  setOnBlock(listener: (input: { ip: string; reason: Blocked['reason'] }) => void): void {
    this.onBlock = listener;
  }

  /** Segundos de espera, se o endereço está bloqueado; senão conta a chamada e devolve 0. */
  hit(ip: string): number {
    const now = this.now();
    const block = this.blocked.get(ip);
    if (block && block.until > now) return Math.ceil((block.until - now) / 1000);
    if (block) this.blocked.delete(ip);

    if (this.push(this.requests, ip, now, this.limits.requestsWindowMs) > this.limits.requests) {
      return this.block(ip, 'excesso', now);
    }
    return 0;
  }

  /** Chave ou sessão errada vinda desse endereço. */
  fail(ip: string): void {
    const now = this.now();
    if (this.push(this.failures, ip, now, this.limits.failuresWindowMs) > this.limits.failures) {
      this.block(ip, 'falhas', now);
    }
  }

  refusedOrigin(origin: string): void {
    if (this.refusedOrigins.size < 50 || this.refusedOrigins.has(origin)) {
      this.refusedOrigins.set(origin.slice(0, 120), (this.refusedOrigins.get(origin) ?? 0) + 1);
    }
  }

  report() {
    const now = this.now();
    return {
      blockedNow: [...this.blocked.entries()]
        .filter(([, block]) => block.until > now)
        .map(([ip, block]) => ({ ip, reason: block.reason, until: new Date(block.until).toISOString() })),
      blockedTotal: this.blockedCount,
      refusedOrigins: [...this.refusedOrigins.entries()].map(([origin, count]) => ({ origin, count })),
    };
  }

  /** Limpa endereços parados (chamado de tempos em tempos). */
  prune(): void {
    const now = this.now();
    for (const [map, windowMs] of [
      [this.requests, this.limits.requestsWindowMs],
      [this.failures, this.limits.failuresWindowMs],
    ] as const) {
      for (const [ip, times] of map) {
        const kept = times.filter((time) => now - time < windowMs);
        if (kept.length) map.set(ip, kept);
        else map.delete(ip);
      }
    }
    for (const [ip, block] of this.blocked) if (block.until <= now) this.blocked.delete(ip);
  }

  private push(map: Map<string, number[]>, ip: string, now: number, windowMs: number): number {
    const times = (map.get(ip) ?? []).filter((time) => now - time < windowMs);
    times.push(now);
    map.set(ip, times);
    return times.length;
  }

  private block(ip: string, reason: Blocked['reason'], now: number): number {
    this.blocked.set(ip, { until: now + this.limits.blockMs, reason });
    this.requests.delete(ip);
    this.failures.delete(ip);
    this.blockedCount += 1;
    this.onBlock?.({ ip, reason });
    return Math.ceil(this.limits.blockMs / 1000);
  }
}

/** Resposta de "espere um pouco". */
export function sendTooManyRequests(response: ServerResponse, retryAfterSeconds: number): void {
  response.statusCode = 429;
  response.setHeader('Retry-After', String(retryAfterSeconds));
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.end(JSON.stringify({ ok: false, error: 'Muitas tentativas seguidas. Espere alguns minutos e tente de novo.' }));
}
