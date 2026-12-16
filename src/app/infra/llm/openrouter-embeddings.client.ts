/**
 * Embeddings pela OpenRouter (mesma chave do resto): transforma texto em
 * números para a busca por sentido nos normativos.
 */
export const NORMATIVO_EMBEDDING_MODEL = 'openai/text-embedding-3-small';
/** Tamanho do vetor desse modelo (a coluna do banco tem o mesmo). */
export const NORMATIVO_EMBEDDING_DIMENSIONS = 1536;

const BATCH = 64;

export interface TextEmbedder {
  embed(texts: string[]): Promise<number[][]>;
}

export class OpenRouterEmbeddingsClient implements TextEmbedder {
  constructor(
    private readonly config: { apiKey?: string; baseUrl: string; model?: string },
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async embed(texts: string[]): Promise<number[][]> {
    if (!this.config.apiKey) {
      throw new Error('OPENROUTER_API_KEY não configurada');
    }

    const vectors: number[][] = [];

    for (let start = 0; start < texts.length; start += BATCH) {
      const batch = texts.slice(start, start + BATCH);
      const response = await this.fetchImpl(`${this.config.baseUrl}/embeddings`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.config.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: this.config.model ?? NORMATIVO_EMBEDDING_MODEL, input: batch }),
      });

      if (!response.ok) {
        const body = await response.text();
        throw new Error(`Embeddings OpenRouter falhou (${response.status}): ${body.slice(0, 300)}`);
      }

      const payload = (await response.json()) as { data?: Array<{ index?: number; embedding?: number[] }> };
      const data = [...(payload.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

      if (data.length !== batch.length || data.some((item) => !Array.isArray(item.embedding))) {
        throw new Error('Embeddings OpenRouter: resposta incompleta');
      }

      vectors.push(...data.map((item) => item.embedding as number[]));
    }

    return vectors;
  }
}
