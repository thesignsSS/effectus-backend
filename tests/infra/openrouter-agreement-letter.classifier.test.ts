import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpenRouterAgreementLetterClassifier } from '../../src/app/infra/llm/openrouter-agreement-letter.classifier.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const config = { apiKey: 'k', model: 'm', baseUrl: 'https://ia.test' };
const input = { filename: 'foto.jpeg', text: '', imageDataUrls: ['data:image/jpeg;base64,AAA'] };

function answer(content: string, ok = true) {
  return vi.fn(async () => ({ ok, status: ok ? 200 : 500, json: async () => ({ choices: [{ message: { content } }] }) }));
}

describe('IA: é a carta de cancelamento?', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('lê a resposta da IA e manda a imagem junto', async () => {
    const fetchMock = answer('{"cartaDeCancelamento": true}');
    vi.stubGlobal('fetch', fetchMock);

    await expect(new OpenRouterAgreementLetterClassifier(config, logger).isAgreementLetter(input)).resolves.toBe(true);
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body);
    expect(JSON.stringify(body.messages[1].content)).toContain('data:image/jpeg;base64,AAA');
  });

  it('"false" vira não; erro ou resposta estranha vira "não sei"', async () => {
    vi.stubGlobal('fetch', answer('{"cartaDeCancelamento": false}'));
    await expect(new OpenRouterAgreementLetterClassifier(config, logger).isAgreementLetter(input)).resolves.toBe(false);

    vi.stubGlobal('fetch', answer('não sei', true));
    await expect(new OpenRouterAgreementLetterClassifier(config, logger).isAgreementLetter(input)).resolves.toBeUndefined();

    vi.stubGlobal('fetch', answer('', false));
    await expect(new OpenRouterAgreementLetterClassifier(config, logger).isAgreementLetter(input)).resolves.toBeUndefined();
  });

  it('sem chave da IA ou sem nada para olhar: não pergunta', async () => {
    const fetchMock = answer('{"cartaDeCancelamento": true}');
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      new OpenRouterAgreementLetterClassifier({ ...config, apiKey: undefined }, logger).isAgreementLetter(input),
    ).resolves.toBeUndefined();
    await expect(
      new OpenRouterAgreementLetterClassifier(config, logger).isAgreementLetter({ ...input, imageDataUrls: [] }),
    ).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
