import { describe, expect, it, vi } from 'vitest';
import { NormativoKnowledgeService, NormativoStore, toTsQuery } from '../../src/app/services/normativo-knowledge.service.js';
import { OpenRouterEmbeddingsClient } from '../../src/app/infra/llm/openrouter-embeddings.client.js';

const TEXTO = [
  'MANUAL FICTÍCIO',
  '1\tOBJETIVO,1',
  '2\tPRAZOS,1',
  '3\tASSINATURA,2',
  'objetivo',
  'Texto fictício de objetivo com tamanho suficiente para virar um trecho.',
  'prazos',
  'Texto fictício sobre prazos com tamanho suficiente para virar um trecho.',
].join('\n');

function makeStore(found: Array<{ similaridade: number }> = []) {
  return {
    save: vi.fn(async (input) => ({ id: 'n1', nome: input.nome, arquivo: input.arquivo, ativo: true, trechos: input.trechos.length, enviadoPorNome: 'Admin', criadoEm: '' })),
    list: vi.fn(),
    remove: vi.fn(),
    search: vi.fn(async () => found.map((item, index) => ({ id: `t${index}`, documento: 'Manual', item: '1', titulo: '', texto: 'x', ...item }))),
  } satisfies NormativoStore;
}

describe('NormativoKnowledgeService', () => {
  it('divide, gera embeddings com a referência e guarda', async () => {
    const store = makeStore();
    const embedder = { embed: vi.fn(async (texts: string[]) => texts.map(() => [0.1, 0.2])) };
    const service = new NormativoKnowledgeService(store, embedder, async () => TEXTO);

    const saved = await service.upload({ nome: 'Manual Fictício', filename: 'm.docx', buffer: Buffer.from('x'), autor: { id: 'u', name: 'Admin' } });

    expect(saved.trechos).toBe(2);
    expect(embedder.embed.mock.calls[0][0][0]).toMatch(/^Manual Fictício, item 1 OBJETIVO\n/);
    expect(store.save.mock.calls[0][0].trechos[1]).toMatchObject({ item: '2', embedding: [0.1, 0.2] });
  });

  it('recusa arquivo sem texto', async () => {
    const service = new NormativoKnowledgeService(makeStore(), { embed: vi.fn() }, async () => '   ');
    await expect(service.upload({ nome: 'X', filename: 'x.pdf', buffer: Buffer.from('x'), autor: { id: 'u', name: 'A' } })).rejects.toThrow('não achei texto');
  });

  it('busca e deixa de fora o que está longe da pergunta', async () => {
    const store = makeStore([{ similaridade: 0.6 }, { similaridade: 0.1 }]);
    const service = new NormativoKnowledgeService(store, { embed: async () => [[1, 0]] }, async () => '');

    const found = await service.search('Holerite vale como renda?');

    expect(found).toHaveLength(1);
    expect(store.search).toHaveBeenCalledWith({ embedding: [1, 0], texto: 'holerite | vale | renda', limite: 6 });
  });

  it('monta a busca por palavra sem palavras vazias', () => {
    expect(toTsQuery('Qual o prazo do extrato de FGTS para o cliente?')).toBe('prazo | extrato | fgts');
    expect(toTsQuery('?')).toBe('');
  });
});

describe('OpenRouterEmbeddingsClient', () => {
  it('manda em lotes e devolve na ordem', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const input = JSON.parse(String(init?.body)).input as string[];
      return new Response(JSON.stringify({ data: input.map((text, index) => ({ index, embedding: [text.length] })).reverse() }));
    });
    const client = new OpenRouterEmbeddingsClient({ apiKey: 'k', baseUrl: 'https://ia.test' }, fetchMock as unknown as typeof fetch);

    const vectors = await client.embed(Array.from({ length: 70 }, (_, index) => 'a'.repeat(index + 1)));

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(vectors[0]).toEqual([1]);
    expect(vectors[69]).toEqual([70]);
  });
});
