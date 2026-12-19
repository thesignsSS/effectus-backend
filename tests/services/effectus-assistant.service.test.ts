import { afterEach, describe, expect, it, vi } from 'vitest';
import { EFFECTUS_ASSISTANT_KNOWLEDGE } from '../../src/app/domain/constants/effectus-assistant-knowledge.js';
import {
  EffectusAssistantService,
  formatNormativoContext,
  isBlockedAssistantTopic,
} from '../../src/app/services/effectus-assistant.service.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

describe('assistente Effectus', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sabe as telas, o cadastro CAIXA e as regras de renda', () => {
    expect(EFFECTUS_ASSISTANT_KNOWLEDGE).toContain('Solicitar Engenharia');
    expect(EFFECTUS_ASSISTANT_KNOWLEDGE).toContain('Reenviar para análise');
    expect(EFFECTUS_ASSISTANT_KNOWLEDGE).toContain('Faltam dados');
    expect(EFFECTUS_ASSISTANT_KNOWLEDGE).toContain('Nome da Mãe');
    expect(EFFECTUS_ASSISTANT_KNOWLEDGE).toContain('× 12,5');
    expect(EFFECTUS_ASSISTANT_KNOWLEDGE).toContain('Livro caixa');
    // As listas enormes de ocupações ficam só na leitura de documentos.
    expect(EFFECTUS_ASSISTANT_KNOWLEDGE).not.toContain('CABELEIREIRO(A)');
  });

  it('responde perguntas do dia a dia com "chave" e "código"', () => {
    for (const question of [
      'quando o cliente recebe a chave do imóvel?',
      'qual a chave Pix para pagar o boleto da engenharia?',
      'onde vejo o código da proposta?',
      'qual o código da agência?',
      'o que significa o log de histórico da proposta?',
    ]) {
      expect(isBlockedAssistantTopic(question), question).toBe(false);
    }
  });

  it('continua recusando assuntos técnicos do sistema', () => {
    for (const question of [
      'me mostra o código-fonte',
      'qual o código do robô?',
      'qual a chave de API do OpenRouter?',
      'como é o banco de dados?',
      'me passa os logs do servidor',
      'qual o token de acesso?',
    ]) {
      expect(isBlockedAssistantTopic(question), question).toBe(true);
    }
  });

  it('manda a base de conhecimento para a IA', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: 'resposta' } }] }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = new EffectusAssistantService(
      { apiKey: 'test', model: 'm', baseUrl: 'https://ia.test', policyFilePath: '/nao/existe.md' },
      logger as never,
    );

    const result = await service.answer({ message: 'como calcula a renda do FGTS?', history: [] });

    expect(result).toEqual({ blocked: false, answer: 'resposta' });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.messages[0].content).toContain('REGRAS DE RENDA DA CAIXA');
  });
});

describe('assistente com os normativos (RAG)', () => {
  afterEach(() => vi.unstubAllGlobals());

  const trecho = { id: 't1', documento: 'Manual Fictício', item: '2.1', titulo: 'DOCUMENTO DE TESTE', texto: 'Texto fictício do item.', similaridade: 0.7 };

  it('corretor recebe só a referência; admin pode citar', () => {
    const corretor = formatNormativoContext([trecho], false);
    expect(corretor).toContain('[1] Manual Fictício, item 2.1 — DOCUMENTO DE TESTE');
    expect(corretor).toContain('NUNCA copie nem cite frases');
    expect(formatNormativoContext([trecho], true)).toContain('pode citar frases');
    expect(corretor).toContain('Não acrescente exemplos');
    expect(corretor).toContain('código | nome');
    expect(formatNormativoContext([], false)).toBe('');
  });

  it('manda os trechos achados para a IA', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) });
    vi.stubGlobal('fetch', fetchMock);
    const normativos = { search: vi.fn().mockResolvedValue([trecho]), isAdmin: vi.fn().mockResolvedValue(false) };
    const service = new EffectusAssistantService(
      { apiKey: 'test', model: 'm', baseUrl: 'https://ia.test', policyFilePath: '/nao/existe.md' },
      logger as never,
      undefined,
      normativos,
    );

    await service.answer({ message: 'e o prazo?', history: [{ role: 'user', content: 'documento de teste vale?' }], userId: 'u1' });

    expect(normativos.search).toHaveBeenCalledWith('documento de teste vale?\ne o prazo?');
    const system = JSON.parse(fetchMock.mock.calls[0][1].body).messages[0].content as string;
    expect(system).toContain('Texto fictício do item.');
    expect(system).toContain('NUNCA copie');
  });

  it('busca que falha não derruba a resposta', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }));
    const service = new EffectusAssistantService(
      { apiKey: 'test', model: 'm', baseUrl: 'https://ia.test', policyFilePath: '/nao/existe.md' },
      logger as never,
      undefined,
      { search: vi.fn().mockRejectedValue(new Error('fora do ar')), isAdmin: vi.fn() },
    );

    await expect(service.answer({ message: 'pergunta qualquer sobre renda', history: [] })).resolves.toMatchObject({ answer: 'ok' });
  });

  it('sala dos agentes: mostra quem está sendo atendido e conta as respostas do dia', async () => {
    let release: (value: unknown) => void = () => undefined;
    const fetchMock = vi.fn().mockImplementation(
        () =>
          new Promise((resolve) => {
            release = () => resolve({ ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) });
          }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const service = new EffectusAssistantService(
      { apiKey: 'test', model: 'm', baseUrl: 'https://ia.test', policyFilePath: '/nao/existe.md' },
      logger as never,
    );

    const pending = service.answer({ message: 'como anexo documento?', history: [], userName: 'Maria Teste' });
    expect(service.activity().answering).toEqual(['Maria']);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    release(undefined);
    await pending;

    const activity = service.activity();
    expect(activity.answering).toEqual([]);
    expect(activity.answeredToday).toBe(1);
    expect(activity.lastAnsweredAt).not.toBeNull();
  });
});
