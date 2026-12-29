import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { createClient } from '@supabase/supabase-js';
import type { Logger } from '../../domain/interfaces/logger.interface.js';

/**
 * Quem está chamando o servidor pelo site.
 *
 * O site manda o token da sessão do Supabase no cabeçalho `x-user-token` (o
 * `Authorization` já leva a chave do site). O servidor confere o token com o
 * Supabase e guarda quem é a pessoa. Se o pedido disser outro usuário
 * (`userId`/`brokerUserId` na URL ou no corpo), é recusado.
 *
 * Fase C: pedido do site SEM token é recusado (401). Ficam de fora só as rotas
 * que não vêm do site: as do robô CAIXA Aqui (chave do robô) e as dos agentes
 * (x-agent-key). Pedidos sem token continuam contados por rota.
 */

export const USER_TOKEN_HEADER = 'x-user-token';

/** Campos em que o pedido diz quem é o usuário. */
export const IDENTITY_FIELDS = ['userId', 'brokerUserId', 'corretorUserId'] as const;

const CACHE_MS = 5 * 60 * 1000;
const CACHE_MAX = 2000;

export class IdentityMismatchError extends Error {
  constructor() {
    // "Sem permissão" vira 403 no tratamento de erro do servidor.
    super('Sem permissão: o pedido não é do usuário logado');
  }
}

/** Endereço de quem chamou (atrás do Traefik vem em x-forwarded-for). */
/**
 * Endereço de quem chamou. Vale o último da lista x-forwarded-for: é o que o
 * proxy da hospedagem (Traefik) anota. Os primeiros quem chama pode inventar.
 */
export function clientIp(request: IncomingMessage): string {
  const forwarded = request.headers['x-forwarded-for'];
  const last = (Array.isArray(forwarded) ? forwarded.join(',') : forwarded)
    ?.split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .at(-1);
  return last || request.socket?.remoteAddress || 'desconhecido';
}

/** Quem quer saber das recusas (vigia de segurança). */
export type CallerListener = {
  onImpersonation(input: { tokenUserId: string; claimedUserId?: string; route: string; field: string }): Promise<void>;
  onInvalidToken(input: { ip: string; route: string }): Promise<void>;
};

export type TokenVerifier = (token: string) => Promise<string | null>;

export type CallerCheck =
  | { status: 'none' }
  | { status: 'ok'; userId: string }
  | { status: 'invalid' }
  | { status: 'mismatch'; userId: string; field: string };

const verifiedCallers = new WeakMap<IncomingMessage, string>();
let bodyMismatchListener: ((input: { tokenUserId: string; claimedUserId: string; route: string; field: string }) => void) | null = null;

/** Recusa no corpo do pedido também vai para o vigia de segurança. */
export function onBodyMismatch(listener: typeof bodyMismatchListener) {
  bodyMismatchListener = listener;
}

/**
 * Rotas que não vêm do site e por isso não levam token de usuário:
 * - robô CAIXA Aqui: POST em /api/caixa-robot/* (menos live/input, que é do site);
 * - agentes de triagem e de segurança: /api/incident-agent/*;
 * - Atalho do iPhone: POST em /api/atalho/documentos (chave do corretor);
 * - /api/elias (teste de vida).
 * Fora de /api/ (GET /, varreduras) segue o tratamento normal.
 */
export function requiresUserToken(method: string | undefined, pathname: string): boolean {
  if (!pathname.startsWith('/api/')) return false;
  if (pathname === '/api/elias') return false;
  if (pathname.startsWith('/api/incident-agent/')) return false;
  if (method === 'POST' && pathname === '/api/atalho/documentos') return false;
  if (method === 'POST' && pathname.startsWith('/api/caixa-robot/') && pathname !== '/api/caixa-robot/live/input') {
    return false;
  }
  return true;
}

/** Usuário conferido pelo token deste pedido (null se o pedido não trouxe token). */
export function verifiedCaller(request: IncomingMessage): string | null {
  return verifiedCallers.get(request) ?? null;
}

/** Recusa corpo que diga outro usuário que não o do token. Sem token, não faz nada. */
export function assertBodyIdentity(request: IncomingMessage, body: unknown): void {
  const userId = verifiedCallers.get(request);
  if (!userId || !body || typeof body !== 'object' || Array.isArray(body)) return;
  const record = body as Record<string, unknown>;
  for (const field of IDENTITY_FIELDS) {
    const value = record[field];
    if (typeof value === 'string' && value.trim() && value.trim() !== userId) {
      bodyMismatchListener?.({
        tokenUserId: userId,
        claimedUserId: value.trim(),
        route: routeKey(request.method, new URL(request.url ?? '/', 'http://localhost').pathname),
        field,
      });
      throw new IdentityMismatchError();
    }
  }
}

/** Caminho sem ids, para contar por rota: /api/proposals/<uuid>/documents → /api/proposals/:id/documents */
export function routeKey(method: string | undefined, pathname: string): string {
  const path = pathname
    .split('/')
    .map((part) => (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(part) || /^\d+$/.test(part) ? ':id' : part))
    .join('/');
  return `${method ?? 'GET'} ${path}`;
}

export function supabaseTokenVerifier(config: { url?: string; serviceRoleKey?: string }): TokenVerifier | null {
  if (!config.url || !config.serviceRoleKey) return null;
  const client = createClient(config.url, config.serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
  return async (token) => {
    const { data, error } = await client.auth.getUser(token);
    return error || !data.user ? null : data.user.id;
  };
}

export class CallerIdentityService {
  private readonly cache = new Map<string, { userId: string | null; until: number }>();
  private readonly withoutToken = new Map<string, number>();
  private readonly counts = { ok: 0, invalid: 0, mismatch: 0, none: 0 };
  private readonly since = new Date().toISOString();
  private listener: CallerListener | null = null;

  constructor(
    private readonly verify: TokenVerifier | null,
    private readonly logger: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  setListener(listener: CallerListener) {
    this.listener = listener;
  }

  private tell(run: (listener: CallerListener) => Promise<void>) {
    if (!this.listener) return;
    run(this.listener).catch((error: unknown) =>
      this.logger.warn('Segurança: vigia não recebeu o aviso', { error: String(error) }),
    );
  }

  /** Confere o token do pedido e a identidade dita na URL. */
  async check(request: IncomingMessage, requestUrl: URL): Promise<CallerCheck> {
    const header = request.headers[USER_TOKEN_HEADER];
    const token = (Array.isArray(header) ? header[0] : header)?.trim();

    if (!token) {
      this.counts.none += 1;
      const key = routeKey(request.method, requestUrl.pathname);
      this.withoutToken.set(key, (this.withoutToken.get(key) ?? 0) + 1);
      return { status: 'none' };
    }

    const userId = await this.resolveToken(token);
    const route = routeKey(request.method, requestUrl.pathname);
    if (!userId) {
      this.counts.invalid += 1;
      this.tell((listener) => listener.onInvalidToken({ ip: clientIp(request), route }));
      return { status: 'invalid' };
    }

    for (const field of IDENTITY_FIELDS) {
      for (const value of requestUrl.searchParams.getAll(field)) {
        if (value.trim() && value.trim() !== userId) {
          this.counts.mismatch += 1;
          this.logger.warn('Pedido com usuário diferente do token recusado', { rota: route, campo: field });
          this.tell((listener) => listener.onImpersonation({ tokenUserId: userId, claimedUserId: value.trim(), route, field }));
          return { status: 'mismatch', userId, field };
        }
      }
    }

    verifiedCallers.set(request, userId);
    this.counts.ok += 1;
    return { status: 'ok', userId };
  }

  /**
   * Conexão do chat em tempo real (WebSocket): o token vem na URL (`token`),
   * junto com o `userId` que a conexão diz ser. Mesmas regras do HTTP.
   */
  async checkSocket(token: string | null | undefined, claimedUserId: string): Promise<CallerCheck> {
    const route = 'WS /ws/chat';
    if (!token?.trim()) {
      this.counts.none += 1;
      this.withoutToken.set(route, (this.withoutToken.get(route) ?? 0) + 1);
      return { status: 'none' };
    }
    const userId = await this.resolveToken(token.trim());
    if (!userId) {
      this.counts.invalid += 1;
      this.tell((listener) => listener.onInvalidToken({ ip: 'chat', route }));
      return { status: 'invalid' };
    }
    if (claimedUserId && claimedUserId !== userId) {
      this.counts.mismatch += 1;
      this.logger.warn('Pedido com usuário diferente do token recusado', { rota: route, campo: 'userId' });
      this.tell((listener) => listener.onImpersonation({ tokenUserId: userId, claimedUserId, route, field: 'userId' }));
      return { status: 'mismatch', userId, field: 'userId' };
    }
    this.counts.ok += 1;
    return { status: 'ok', userId };
  }

  /** Para acompanhar a fase A: quantos pedidos vieram com/sem token e de quais rotas. */
  report() {
    return {
      since: this.since,
      verifierReady: Boolean(this.verify),
      counts: { ...this.counts },
      withoutToken: [...this.withoutToken.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([route, count]) => ({ route, count })),
    };
  }

  private async resolveToken(token: string): Promise<string | null> {
    if (!this.verify) return null;
    const key = createHash('sha256').update(token).digest('hex');
    const cached = this.cache.get(key);
    const now = this.now();
    if (cached && cached.until > now) return cached.userId;

    let userId: string | null = null;
    try {
      userId = await this.verify(token);
    } catch (error) {
      // Supabase fora do ar: não guarda no cache, para tentar de novo no próximo pedido.
      this.logger.error('Falha ao conferir o token do usuário', { error: error instanceof Error ? error.message : String(error) });
      return null;
    }

    if (this.cache.size >= CACHE_MAX) {
      for (const [entry, value] of this.cache) {
        if (value.until <= now || this.cache.size >= CACHE_MAX) this.cache.delete(entry);
        if (this.cache.size < CACHE_MAX / 2) break;
      }
    }
    this.cache.set(key, { userId, until: now + (userId ? CACHE_MS : 30_000) });
    return userId;
  }
}
