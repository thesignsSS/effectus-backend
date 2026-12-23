import type { Logger } from '../../domain/interfaces/logger.interface.js';

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

interface DaySpend {
  day: string;
  total: number;
  calls: number;
  byFeature: Record<string, number>;
}

let spend: DaySpend = { day: '', total: 0, calls: 0, byFeature: {} };

/** Quanto a IA (OpenRouter) já custou hoje, por finalidade. Zera à meia-noite (UTC). */
export function openRouterSpendToday(): DaySpend {
  const day = new Date().toISOString().slice(0, 10);
  if (spend.day !== day) spend = { day, total: 0, calls: 0, byFeature: {} };
  return spend;
}

/** Só para os testes. */
export function resetOpenRouterSpendForTests(): void {
  spend = { day: '', total: 0, calls: 0, byFeature: {} };
}

/**
 * fetch para o /chat/completions do OpenRouter que:
 * - pede o custo da chamada (usage) e registra no log com a finalidade;
 * - com modelo reserva: se o modelo pedido falhar (fora do ar, sem endpoint
 *   com a política de dados da conta), tenta uma vez com o reserva.
 * Devolve a resposta como o fetch devolveria.
 */
export function createOpenRouterFetch(options: {
  feature: string;
  logger: Pick<Logger, 'info' | 'warn'>;
  fallbackModel?: string;
  baseFetch?: FetchLike;
}): FetchLike {
  const baseFetch: FetchLike = options.baseFetch ?? ((url, init) => fetch(url, init));

  const call = async (url: string, init: RequestInit, body: Record<string, unknown> | undefined) => {
    const response = await baseFetch(url, body ? { ...init, body: JSON.stringify(body) } : init);
    // Resposta sem corpo legível (ex.: dublê de teste): devolve como veio.
    if (!response.ok || typeof response.text !== 'function') return response;

    const text = await response.text();
    try {
      const payload = JSON.parse(text) as {
        model?: string;
        usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
      };
      const cost = Number(payload.usage?.cost ?? 0);
      const today = openRouterSpendToday();
      today.total += cost;
      today.calls += 1;
      today.byFeature[options.feature] = (today.byFeature[options.feature] ?? 0) + cost;
      options.logger.info('IA: custo da chamada', {
        finalidade: options.feature,
        modelo: payload.model ?? body?.model,
        tokensEntrada: payload.usage?.prompt_tokens,
        tokensSaida: payload.usage?.completion_tokens,
        custoUsd: Number(cost.toFixed(5)),
        totalHojeUsd: Number(today.total.toFixed(4)),
      });
    } catch {
      // resposta sem JSON: quem chamou trata
    }
    return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers });
  };

  return async (url, init) => {
    let body: Record<string, unknown> | undefined;
    try {
      body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    } catch {
      body = undefined;
    }
    if (body) body = { ...body, usage: { include: true } };

    const response = await call(url, init, body);
    const fallback = options.fallbackModel;
    if (response.ok || !body || !fallback || body.model === fallback) return response;

    options.logger.warn('IA: modelo falhou, tentando o reserva', {
      finalidade: options.feature,
      modelo: body.model,
      reserva: fallback,
      status: response.status,
    });
    return call(url, init, { ...body, model: fallback });
  };
}
