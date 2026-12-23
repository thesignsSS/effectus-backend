import { Logger } from '../../domain/interfaces/logger.interface.js';
import { createOpenRouterFetch } from './openrouter-fetch.js';
import { parseMoney, type SimulationValues } from '../../domain/constants/simulation-values.js';

/**
 * Pergunta à IA (a mesma que lê os documentos do cadastro) os valores de uma
 * simulação de financiamento: imóvel, entrada, financiado e prestação.
 * Só o que estiver escrito no documento. Devolve `undefined` quando não dá
 * para perguntar (sem chave, erro).
 */
export class OpenRouterSimulationReader {
  constructor(
    private readonly config: { apiKey?: string; model: string; fallbackModel?: string; baseUrl: string },
    private readonly logger: Logger,
  ) {}

  async read(input: { filename: string; text: string; imageDataUrls: string[] }): Promise<SimulationValues | undefined> {
    if (!this.config.apiKey || (!input.text.trim() && input.imageDataUrls.length === 0)) {
      return undefined;
    }

    try {
      const chat = createOpenRouterFetch({ feature: 'simulacao', logger: this.logger, fallbackModel: this.config.fallbackModel });
      const response = await chat(`${this.config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: this.config.model,
          temperature: 0,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content: [
                'Você lê simulações de financiamento habitacional e espelhos de proposta (CAIXA ou outro banco).',
                'Copie do documento, em reais, só valores que estiverem ESCRITOS nele:',
                'valorImovel (valor do imóvel ou de avaliação/compra), valorEntrada (entrada ou recursos próprios),',
                'valorFinanciado (valor do financiamento) e prestacao (primeira prestação ou encargo inicial).',
                'Não calcule nem estime: o que não estiver escrito fica null.',
                'Responda só JSON: {"valorImovel": "R$ ...", "valorEntrada": ..., "valorFinanciado": ..., "prestacao": ...}.',
              ].join(' '),
            },
            {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: `Arquivo: ${input.filename}\nTexto lido (pode estar vazio ou com erros):\n${input.text.slice(0, 8000)}`,
                },
                ...input.imageDataUrls.slice(0, 2).map((url) => ({ type: 'image_url', image_url: { url } })),
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(60_000),
      });

      if (!response.ok) {
        throw new Error(`OpenRouter respondeu ${response.status}`);
      }

      const payload = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
      return parseSimulationJson(payload.choices?.[0]?.message?.content ?? '');
    } catch (error) {
      this.logger.warn('Simulação: a IA não conseguiu ler os valores', {
        filename: input.filename,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }
}

export function parseSimulationJson(content: string): SimulationValues | undefined {
  const json = content.match(/\{[\s\S]*\}/)?.[0];

  if (!json) {
    return undefined;
  }

  const data = JSON.parse(json) as Record<string, unknown>;
  const values: SimulationValues = {};
  const pairs: Array<[keyof SimulationValues, unknown]> = [
    ['propertyValue', data.valorImovel],
    ['downPaymentValue', data.valorEntrada],
    ['financedAmountValue', data.valorFinanciado],
    ['financingInstallmentValue', data.prestacao],
  ];

  for (const [key, raw] of pairs) {
    const amount = parseMoney(raw);
    if (amount !== undefined) values[key] = amount;
  }

  return values;
}
