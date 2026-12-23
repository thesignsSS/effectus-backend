/**
 * Reescreve a dúvida do corretor nos termos que os normativos da Caixa usam
 * ("aplicativo" → "plataforma digital", "nome sujo" → "restrição cadastral"),
 * para a busca achar o trecho certo. Devolve termos-chave separados por vírgula.
 */
const SYSTEM_PROMPT = [
  'Você ajuda a buscar trechos nos normativos da Caixa sobre crédito imobiliário, avaliação de risco e constatação de renda.',
  'Receba a dúvida de um corretor e devolva UMA linha com 3 a 8 termos-chave, separados por vírgula, como apareceriam no normativo.',
  'Troque linguagem do dia a dia pelo termo formal (ex.: holerite → contracheque; aplicativo/Uber → prestador de serviço por plataforma digital; nome sujo/limpou o nome → restrição cadastral, regularização da restrição, nova avaliação; aposentado → benefício previdenciário INSS).',
  'Mantenha exatamente nomes de ocupação, números de código e siglas citados na dúvida.',
  'Não responda a dúvida, não explique, não use aspas.',
].join('\n');

import { createOpenRouterFetch } from './openrouter-fetch.js';

const TIMEOUT_MS = 5000;
const SILENT = { info: () => undefined, warn: () => undefined };

export class OpenRouterNormativoQueryRewriter {
  constructor(
    private readonly config: { apiKey?: string; baseUrl: string; model: string; fallbackModel?: string },
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async rewrite(question: string): Promise<string> {
    if (!this.config.apiKey) return '';

    const chat = createOpenRouterFetch({
      feature: 'normativos',
      logger: SILENT,
      fallbackModel: this.config.fallbackModel,
      baseFetch: (url, init) => this.fetchImpl(url, init),
    });
    const response = await chat(`${this.config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.config.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        temperature: 0,
        max_tokens: 80,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: question },
        ],
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`Reescrita da busca falhou (${response.status})`);
    }

    const payload = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return (payload.choices?.[0]?.message?.content ?? '').split('\n')[0].replace(/["“”]/g, '').trim().slice(0, 300);
  }
}
