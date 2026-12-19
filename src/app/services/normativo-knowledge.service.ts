import { chunkNormativo, NormativoTrecho, referenciaTrecho } from '../domain/normativos/normativo-chunker.js';
import type { TextEmbedder } from '../infra/llm/openrouter-embeddings.client.js';

export type NormativoResumo = {
  id: string;
  nome: string;
  arquivo: string;
  ativo: boolean;
  trechos: number;
  enviadoPorNome: string;
  criadoEm: string;
};

export type TrechoEncontrado = {
  id: string;
  documento: string;
  item: string;
  titulo: string;
  texto: string;
  similaridade: number;
  /** Entrou por bater palavra exata (ocupação, código), mesmo longe no sentido. */
  exato?: boolean;
};

/** Reescreve a dúvida em termos do normativo (ver OpenRouterNormativoQueryRewriter). */
export interface NormativoQueryRewriter {
  rewrite(question: string): Promise<string>;
}

export interface NormativoStore {
  save(input: {
    nome: string;
    arquivo: string;
    autor: { id: string; name: string };
    trechos: Array<NormativoTrecho & { embedding: number[] }>;
  }): Promise<NormativoResumo>;
  list(): Promise<NormativoResumo[]>;
  remove(id: string): Promise<void>;
  search(input: { embedding: number[]; texto: string; limite: number }): Promise<TrechoEncontrado[]>;
}

/** Trecho muito longe da pergunta não entra (nem gasta a IA). */
const MIN_SIMILARIDADE = 0.25;

/** Palavras que não ajudam a busca por palavra. */
const STOPWORDS = new Set(
  'que qual quais como para pelo pela pelos pelas com sem uma uns umas dos das nos nas aos não sim mais menos isso esse essa este esta pode posso preciso cliente caixa quando onde quem tem ter ser são está estão foi sobre entre também deve devo fazer faz'.split(' '),
);

/**
 * Palavras comuns do assunto: aparecem em quase todo trecho do manual e, na
 * busca por palavra, empurram para fora a tabela que tem o termo específico.
 */
const GENERIC_TERMS = new Set(
  'quê renda rendas formal informal benefício beneficio benefícios beneficios inss espécie especie espécies código codigo tabela ocupação ocupacao entra entram conta contam vale valem aceita aceito aceitos considerado considera comprova comprovar comprovação comprovacao comprovante documento documentos proponente cadastro cadastrar valor mensal tipo'.split(' '),
);

/** Trechos achados só pelo termo específico entram além do limite (no máximo estes). */
const MAX_ESPECIFICOS = 2;

/**
 * Normativos da Caixa para o assistente (RAG): o admin envia o arquivo, o
 * servidor divide em trechos, gera os embeddings e guarda; a busca devolve os
 * trechos mais próximos da pergunta.
 */
export class NormativoKnowledgeService {
  constructor(
    private readonly store: NormativoStore,
    private readonly embedder: TextEmbedder,
    private readonly extractText: (buffer: Buffer, filename: string) => Promise<string>,
    private readonly rewriter?: NormativoQueryRewriter,
  ) {}

  async upload(input: {
    nome: string;
    filename: string;
    buffer: Buffer;
    autor: { id: string; name: string };
  }): Promise<NormativoResumo> {
    const nome = input.nome.trim();
    if (!nome) throw new Error('Nome do normativo obrigatório');

    const text = await this.extractText(input.buffer, input.filename);
    const trechos = chunkNormativo(text);

    if (trechos.length === 0) {
      throw new Error('Arquivo inválido: não achei texto no normativo');
    }

    // O embedding leva documento e item junto: ajuda a achar pelo nome da seção.
    const embeddings = await this.embedder.embed(
      trechos.map((trecho) => `${referenciaTrecho(nome, trecho.item)} ${trecho.titulo}\n${trecho.texto}`),
    );

    return this.store.save({
      nome,
      arquivo: input.filename,
      autor: input.autor,
      trechos: trechos.map((trecho, index) => ({ ...trecho, embedding: embeddings[index] })),
    });
  }

  list(): Promise<NormativoResumo[]> {
    return this.store.list();
  }

  remove(id: string): Promise<void> {
    return this.store.remove(id);
  }

  async search(question: string, limite = 6): Promise<TrechoEncontrado[]> {
    return (await this.searchWithTerms(question, limite)).trechos;
  }

  /**
   * Busca com os termos do normativo: a dúvida é reescrita (se der) e vai
   * junto no embedding; a busca por palavra usa só os termos reescritos, que
   * são específicos (palavras genéricas da pergunta trazem trecho errado).
   */
  async searchWithTerms(question: string, limite = 6): Promise<{ termos: string; trechos: TrechoEncontrado[] }> {
    const pergunta = question.trim();
    if (!pergunta) return { termos: '', trechos: [] };

    const termos = this.rewriter ? await this.rewriter.rewrite(pergunta).catch(() => '') : '';
    const [embedding] = await this.embedder.embed([termos ? `${pergunta}\n${termos}` : pergunta]);
    const texto = toTsQuery(termos || pergunta);
    // Termo específico da pergunta (ocupação, código): busca à parte, porque as
    // palavras comuns ("renda formal") tomam a frente na busca junta.
    const especifico = specificTsQuery(pergunta);
    const [trechos, porTermo] = await Promise.all([
      this.store.search({ embedding, texto, limite }),
      especifico && especifico !== texto
        ? this.store.search({ embedding, texto: especifico, limite: MAX_ESPECIFICOS }).catch(() => [] as TrechoEncontrado[])
        : Promise.resolve([] as TrechoEncontrado[]),
    ]);
    const extras = porTermo
      .filter((trecho) => trecho.exato && !trechos.some((found) => found.id === trecho.id))
      .slice(0, MAX_ESPECIFICOS);

    return {
      termos,
      trechos: [...trechos, ...extras].filter((trecho) => trecho.exato || trecho.similaridade >= MIN_SIMILARIDADE),
    };
  }
}

/** "Holerite vale como renda?" → "holerite | vale | renda" (to_tsquery, qualquer palavra). */
export function toTsQuery(question: string): string {
  const words = question
    .toLowerCase()
    .match(/[a-zà-ú]{3,}|\d{2,}/g)
    ?.filter((word) => !STOPWORDS.has(word));

  return [...new Set(words ?? [])].slice(0, 16).join(' | ');
}

/** Só os termos específicos da pergunta (sem as palavras comuns do assunto): "cabeleireiro", "41". */
export function specificTsQuery(question: string): string {
  return toTsQuery(question)
    .split(' | ')
    .filter((word) => word && !GENERIC_TERMS.has(word))
    .join(' | ');
}
