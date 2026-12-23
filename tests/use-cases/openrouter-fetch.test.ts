import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createOpenRouterFetch,
  openRouterSpendToday,
  resetOpenRouterSpendForTests,
} from '../../src/app/infra/llm/openrouter-fetch.js';

const ok = (model: string, cost: number) =>
  new Response(JSON.stringify({ model, choices: [{ message: { content: '{}' } }], usage: { prompt_tokens: 100, completion_tokens: 10, cost } }), {
    status: 200,
  });

describe('fetch do OpenRouter com custo e modelo reserva', () => {
  beforeEach(() => resetOpenRouterSpendForTests());

  it('pede o custo, registra no log e soma no total do dia', async () => {
    const baseFetch = vi.fn(async () => ok('google/gemini-3.1-flash-lite', 0.0012));
    const logger = { info: vi.fn(), warn: vi.fn() };
    const chat = createOpenRouterFetch({ feature: 'carta', logger, baseFetch });

    const response = await chat('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: 'google/gemini-3.1-flash-lite', messages: [] }),
    });

    expect(response.ok).toBe(true);
    expect((await response.json()).choices[0].message.content).toBe('{}');
    const sent = JSON.parse(String((baseFetch.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(sent.usage).toEqual({ include: true });
    expect(logger.info).toHaveBeenCalledWith('IA: custo da chamada', expect.objectContaining({ finalidade: 'carta', custoUsd: 0.0012 }));
    expect(openRouterSpendToday().total).toBeCloseTo(0.0012);
    expect(openRouterSpendToday().byFeature.carta).toBeCloseTo(0.0012);
  });

  it('modelo barato falhou: tenta uma vez com o reserva', async () => {
    const baseFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('{"error":{"message":"No endpoints found matching your data policy"}}', { status: 404 }))
      .mockResolvedValueOnce(ok('google/gemini-3.8-flash', 0.01));
    const logger = { info: vi.fn(), warn: vi.fn() };
    const chat = createOpenRouterFetch({ feature: 'simulacao', logger, fallbackModel: 'google/gemini-3.8-flash', baseFetch });

    const response = await chat('u', { method: 'POST', body: JSON.stringify({ model: 'google/gemini-3.1-flash-lite' }) });

    expect(response.ok).toBe(true);
    expect(baseFetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(baseFetch.mock.calls[1][1].body)).model).toBe('google/gemini-3.8-flash');
    expect(logger.warn).toHaveBeenCalledWith('IA: modelo falhou, tentando o reserva', expect.anything());
  });

  it('sem reserva: devolve o erro como veio', async () => {
    const baseFetch = vi.fn(async () => new Response('limite', { status: 402 }));
    const chat = createOpenRouterFetch({ feature: 'cadastro', logger: { info: vi.fn(), warn: vi.fn() }, baseFetch });
    const response = await chat('u', { method: 'POST', body: JSON.stringify({ model: 'm' }) });
    expect(response.status).toBe(402);
    expect(await response.text()).toBe('limite');
  });
});
