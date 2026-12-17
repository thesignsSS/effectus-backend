import { describe, expect, it, vi } from 'vitest';
import { OpenRouterNormativoQueryRewriter } from '../../src/app/infra/llm/openrouter-normativo-query.rewriter.js';

describe('OpenRouterNormativoQueryRewriter', () => {
  it('devolve só a primeira linha, sem aspas', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: '"restrição cadastral, nova avaliação"\nexplicação' } }] })),
    );
    const rewriter = new OpenRouterNormativoQueryRewriter({ apiKey: 'k', baseUrl: 'https://ia.test', model: 'm' }, fetchMock as unknown as typeof fetch);

    expect(await rewriter.rewrite('cliente limpou o nome')).toBe('restrição cadastral, nova avaliação');
    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown[])[1] && ((fetchMock.mock.calls[0] as unknown[])[1] as RequestInit).body));
    expect(body.temperature).toBe(0);
  });

  it('sem chave não chama a IA', async () => {
    const fetchMock = vi.fn();
    const rewriter = new OpenRouterNormativoQueryRewriter({ baseUrl: 'https://ia.test', model: 'm' }, fetchMock as unknown as typeof fetch);
    expect(await rewriter.rewrite('x')).toBe('');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
