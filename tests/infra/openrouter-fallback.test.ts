import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  OpenRouterCustomerRegistrationClient,
  describeOpenRouterError,
} from '../../src/app/infra/llm/openrouter-customer-registration.client.js';
import { looksLikeFormLabel } from '../../src/app/use-cases/generate-customer-registration-report.usecase.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const googleError = JSON.stringify({
  error: {
    message: 'Provider returned error',
    code: 502,
    metadata: { raw: JSON.stringify({ error: { code: 403, message: 'Permission denied', status: 'PERMISSION_DENIED' } }) },
  },
});

afterEach(() => vi.unstubAllGlobals());

describe('leitura por IA com modelo reserva', () => {
  it('resume o erro do provedor', () => {
    expect(describeOpenRouterError(502, googleError)).toBe('502: 403 PERMISSION_DENIED Permission denied');
  });

  it('usa o modelo reserva quando o principal recusa todas as tentativas', async () => {
    const models: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body: string }) => {
        const model = JSON.parse(init.body).model as string;
        models.push(model);
        return model === 'principal'
          ? new Response(googleError, { status: 502 })
          : new Response(JSON.stringify({ choices: [{ message: { content: '{"Nome do Cliente Completo":"FULANO TESTE"}' } }] }));
      }),
    );
    const client = new OpenRouterCustomerRegistrationClient(
      { apiKey: 'x', model: 'principal', fallbackModel: 'reserva', baseUrl: 'http://ia' },
      logger,
    );

    const data = await client.extract({ documentTexts: [], additionalMessages: [], clientName: 'Fulano', brokerName: 'B' });

    expect(models).toEqual(['principal', 'principal', 'principal', 'reserva']);
    expect(data?.['Nome do Cliente Completo']).toBe('FULANO TESTE');
  });
});

describe('nome lido como rótulo de formulário', () => {
  it('reconhece lixo e mantém nomes reais', () => {
    expect(looksLikeFormLabel('TIPO DE CONTAOPTANTEDATA DE ADMISSAO')).toBe(true);
    expect(looksLikeFormLabel('FULANO DE TAL DA SILVA')).toBe(false);
    expect(looksLikeFormLabel('MARIA DA CONCEIÇÃO SOUSA')).toBe(false);
    // Nascimento é sobrenome (PROP-602); rótulo só em DE NASCIMENTO ou grudado.
    expect(looksLikeFormLabel('MARIA DO NASCIMENTO SOUSA')).toBe(false);
    expect(looksLikeFormLabel('NASCIMENTO')).toBe(false);
    expect(looksLikeFormLabel('LOCAL DE NASCIMENTO')).toBe(true);
    expect(looksLikeFormLabel('DATANASCIMENTO')).toBe(true);
  });
});
