import { Logger } from '../../domain/interfaces/logger.interface.js';
import { createOpenRouterFetch } from './openrouter-fetch.js';

export interface OpenRouterAgreementLetterClassifierConfig {
  apiKey?: string;
  model: string;
  /** Modelo usado se o principal falhar. */
  fallbackModel?: string;
  baseUrl: string;
}

/**
 * Pergunta à IA (a mesma que lê os documentos do cadastro) se o documento é
 * uma carta de cancelamento de atendimento por outro convênio/correspondente
 * CAIXA. Serve para foto de carta escrita à mão, que o OCR não lê.
 * Devolve `undefined` quando não dá para perguntar (sem chave, erro).
 */
export class OpenRouterAgreementLetterClassifier {
  constructor(
    private readonly config: OpenRouterAgreementLetterClassifierConfig,
    private readonly logger: Logger,
  ) {}

  async isAgreementLetter(input: { filename: string; text: string; imageDataUrls: string[] }): Promise<boolean | undefined> {
    if (!this.config.apiKey || (!input.text.trim() && input.imageDataUrls.length === 0)) {
      return undefined;
    }

    try {
      const chat = createOpenRouterFetch({ feature: 'carta', logger: this.logger, fallbackModel: this.config.fallbackModel });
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
                'Você classifica documentos de um correspondente imobiliário da CAIXA.',
                'Diga se o documento é uma CARTA DE CANCELAMENTO: o cliente pede para cancelar o atendimento,',
                'a avaliação de risco ou as propostas feitas por outro convênio/correspondente CAIXA Aqui',
                '(para poder ser atendido por outro). Pode ser digitada ou escrita à mão, com letra ruim.',
                'O texto costuma ser quase sempre o mesmo, mudando só nome e CPF: "Eu, NOME, CPF: ..., autorizo o',
                'cancelamento da minha avaliação ativa para que possa fazer uma nova. Data: ... Ass.: ...".',
                'Pode trazer duas pessoas (cliente e cônjuge) na mesma folha. Se o documento diz isso, é a carta.',
                'RG, CNH, comprovantes, contracheques, certidões e outros documentos NÃO são a carta.',
                'Responda só JSON: {"cartaDeCancelamento": true|false}.',
              ].join(' '),
            },
            {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: `Arquivo: ${input.filename}\nTexto lido (pode estar vazio ou com erros):\n${input.text.slice(0, 4000)}`,
                },
                ...input.imageDataUrls.slice(0, 3).map((url) => ({ type: 'image_url', image_url: { url } })),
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
      const content = payload.choices?.[0]?.message?.content ?? '';
      const match = content.match(/"cartaDeCancelamento"\s*:\s*(true|false)/i);

      return match ? match[1].toLowerCase() === 'true' : undefined;
    } catch (error) {
      this.logger.warn('Carta de cancelamento: a IA não conseguiu classificar o documento', {
        filename: input.filename,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }
}
