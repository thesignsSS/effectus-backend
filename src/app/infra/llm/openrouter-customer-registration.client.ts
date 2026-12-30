import { createOpenRouterFetch } from './openrouter-fetch.js';
import {
  CUSTOMER_REGISTRATION_FIELDS,
  CustomerRegistrationData,
  emptyCustomerRegistrationData,
} from '../../domain/constants/customer-registration-fields.constants.js';
import { currentProofMonth } from '../../domain/constants/address-from-proof.js';
import { EXTRA_INCOMES_READING_KEY, parseExtraIncomes, writeExtraIncomes } from '../../domain/constants/caixa-extra-incomes.js';
import { INCOME_RULES_PROMPT } from '../../domain/constants/caixa-income-rules.js';
import {
  CustomerRegistrationExtractionInput,
  CustomerRegistrationExtractor,
} from '../../domain/interfaces/customer-registration-extractor.interface.js';
import { Logger } from '../../domain/interfaces/logger.interface.js';

export interface OpenRouterCustomerRegistrationClientConfig {
  apiKey?: string;
  model: string;
  /** Usado quando o modelo principal recusa ou falha em todas as tentativas. */
  fallbackModel?: string;
  baseUrl: string;
}

/**
 * Erro do OpenRouter em poucas palavras: o provedor costuma devolver um JSON
 * dentro de outro ("Provider returned error" + raw do Google).
 */
export function describeOpenRouterError(status: number, body: string): string {
  const pick = (text: string): string | undefined => {
    try {
      const data = JSON.parse(text) as { error?: { message?: string; status?: string; code?: number; metadata?: { raw?: string } } };
      const inner = data.error?.metadata?.raw ? pick(data.error.metadata.raw) : undefined;
      if (inner) return inner;
      const parts = [data.error?.code, data.error?.status, data.error?.message].filter(Boolean);
      return parts.length ? parts.join(' ') : undefined;
    } catch {
      return undefined;
    }
  };

  return `${status}: ${(pick(body) ?? body).replace(/\s+/g, ' ').slice(0, 300)}`;
}

interface OpenRouterChatResponse {
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
}

type OpenRouterContentPart =
  | {
      type: 'text';
      text: string;
    }
  | {
      type: 'image_url';
      image_url: {
        url: string;
      };
    };

type OpenRouterMessageContent =
  | string
  | OpenRouterContentPart[];

interface ImageBudget {
  /** Máximo de imagens numa chamada. */
  images: number;
  /** Máximo de bytes somando as imagens (data URL em base64). */
  bytes: number;
}

type ExtractionDocument = CustomerRegistrationExtractionInput['documentTexts'][number];
type ExtractionImage = ExtractionDocument['visionInputs'][number];

/** Primeira tentativa: cabe com folga no limite de envio da IA. */
const IMAGE_BUDGET: ImageBudget = { images: 14, bytes: 14_000_000 };
/** Texto de um documento que vai para a IA (PDF longo é cortado). */
const MAX_DOCUMENT_TEXT_CHARS = 15_000;
const REQUEST_TIMEOUT_MS = 120_000;

/**
 * Escolhe as imagens dentro do limite. Na frente, os documentos de
 * identificação (CNH, RG, CTPS: datas e números pequenos que o OCR erra) e as
 * fotos; depois os com pouco texto (escaneados: a IA só os entende pela
 * imagem). De cada documento a 1ª página antes das seguintes, para nenhum
 * documento ficar sem imagem.
 */
export function selectImages(
  documents: ExtractionDocument[],
  budget: ImageBudget,
): Array<{ document: ExtractionDocument; image: ExtractionImage }> {
  const ordered = documents
    .map((document, index) => ({ document, index }))
    .filter(({ document }) => document.visionInputs.length > 0)
    .sort(
      (a, b) =>
        imagePriority(a.document) - imagePriority(b.document) ||
        Number(hasUsefulText(a.document)) - Number(hasUsefulText(b.document)) ||
        a.index - b.index,
    )
    .map(({ document }) => document);
  const selected: Array<{ document: ExtractionDocument; image: ExtractionImage }> = [];
  const maxPages = Math.max(0, ...ordered.map((document) => document.visionInputs.length));
  let bytes = 0;

  for (let page = 0; page < maxPages; page += 1) {
    for (const document of ordered) {
      const image = document.visionInputs[page];

      if (!image || selected.length >= budget.images) {
        continue;
      }

      if (bytes + image.dataUrl.length > budget.bytes) {
        continue; // grande demais para o que resta; tenta as próximas
      }

      bytes += image.dataUrl.length;
      selected.push({ document, image });
    }
  }

  return selected;
}

const IDENTITY_DOCUMENT =
  /HABILITA[ÇC][ÃA]O|\bCNH\b|DETRAN|RENACH|CARTEIRA DE IDENTIDADE|REGISTRO GERAL|IDENTIDADE|CARTEIRA DE TRABALHO|\bCTPS\b|PIS\s*\/\s*PASEP/i;
const PHOTO_FILE = /\.(jpe?g|png|heic|heif|webp)$/i;

/** 0 = identificação, 1 = foto (no WhatsApp costuma ser documento pessoal), 2 = o resto. */
function imagePriority(document: ExtractionDocument): number {
  if (IDENTITY_DOCUMENT.test(`${document.filename} ${document.originalName ?? ''} ${document.text.slice(0, 3000)}`)) {
    return 0;
  }

  return PHOTO_FILE.test(document.originalName ?? document.filename) ? 1 : 2;
}

function hasUsefulText(document: ExtractionDocument): boolean {
  return (document.text.match(/[\p{L}\p{N}]/gu) ?? []).length >= 300;
}

export class OpenRouterCustomerRegistrationClient
  implements CustomerRegistrationExtractor
{
  constructor(
    private readonly config: OpenRouterCustomerRegistrationClientConfig,
    private readonly logger: Logger,
  ) {}

  async extract(
    input: CustomerRegistrationExtractionInput,
  ): Promise<CustomerRegistrationData | undefined> {
    if (!this.config.apiKey) {
      this.logger.warn('OpenRouter não configurado; usando extração local');
      return undefined;
    }

    // Proposta com muitos PDFs escaneados vira dezenas de imagens grandes e a
    // chamada falha. Manda um lote limitado e, se ainda falhar, tenta de novo
    // com menos imagens e por fim só com o texto.
    // Se o modelo principal recusar tudo (ex.: o Google devolve 403 para uma
    // proposta), tenta o modelo reserva antes de cair na leitura local.
    const reduced = { images: 6, bytes: 6_000_000 };
    const textOnly = { images: 0, bytes: 0 };
    const attempts: Array<{ model: string; budget: ImageBudget }> = [
      { model: this.config.model, budget: IMAGE_BUDGET },
      { model: this.config.model, budget: reduced },
      { model: this.config.model, budget: textOnly },
      ...(this.config.fallbackModel && this.config.fallbackModel !== this.config.model
        ? [
            { model: this.config.fallbackModel, budget: reduced },
            { model: this.config.fallbackModel, budget: textOnly },
          ]
        : []),
    ];
    const errors: string[] = [];

    for (const { model, budget } of attempts) {
      try {
        return await this.request(input, budget, model);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(`${model}, ${budget.images} imagens: ${message.slice(0, 200)}`);
        this.logger.warn('Leitura por IA falhou; tentando de novo', {
          model,
          images: budget.images,
          error: message,
        });
      }
    }

    // O primeiro erro é o do modelo principal; o último, o do reserva.
    throw new Error(errors.length > 1 ? `${errors[0]} | ... | ${errors[errors.length - 1]}` : errors.join(''));
  }

  /**
   * Só a identidade, só a filiação. Usado quando a leitura principal deixou o
   * Nome da Mãe vazio (ex.: RG do Ceará, com os dois nomes da filiação sem rótulo
   * e a foto deitada: PROP-602).
   */
  async extractParents(input: {
    clientName: string;
    document: ExtractionDocument;
  }): Promise<Partial<Record<string, string>> | undefined> {
    if (!this.config.apiKey) {
      return undefined;
    }

    const prompt = [
      `Documento: ${input.document.originalName || input.document.filename}. Cliente: ${input.clientName}.`,
      'Pode ser RG, CIN, CNH ou certidão. A foto pode estar deitada ou de cabeça para baixo: leia do mesmo jeito.',
      'Leia a FILIAÇÃO da pessoa cliente. No RG a filiação são dois nomes em linhas seguidas, sem escrever "pai" e "mãe": o primeiro é o pai e o segundo é a mãe. Com um nome só, é a mãe. Na CNH a filiação fica abaixo do nome, também pai e depois mãe.',
      'Responda só JSON com as chaves "Nome do Pai" e "Nome da Mãe", em maiúsculas, como estão no documento.',
      'Documento sem filiação ou nome que não dá para ler: string vazia. Não invente.',
      '',
      'Texto do documento:',
      input.document.text.slice(0, 6_000) || '(sem texto; veja a imagem)',
    ].join('\n');
    return this.askAboutDocument(prompt, input.document, 'Leitura da filiação pela identidade falhou');
  }

  /** Uma pergunta só sobre um documento (texto + até 2 imagens), com o modelo reserva. */
  private async askAboutDocument(
    prompt: string,
    document: ExtractionDocument,
    failureMessage: string,
  ): Promise<Partial<Record<string, string>> | undefined> {
    const content: OpenRouterContentPart[] = [{ type: 'text', text: prompt }];

    for (const image of document.visionInputs.slice(0, 2)) {
      content.push({ type: 'image_url', image_url: { url: image.dataUrl } });
    }

    const models = [this.config.model, this.config.fallbackModel].filter(
      (model, index, all): model is string => Boolean(model) && all.indexOf(model) === index,
    );
    const chat = createOpenRouterFetch({ feature: 'filiacao', logger: this.logger });

    for (const model of models) {
      try {
        const response = await chat(`${this.config.baseUrl}/chat/completions`, {
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          method: 'POST',
          headers: { Authorization: `Bearer ${this.config.apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            temperature: 0,
            response_format: { type: 'json_object' },
            messages: [{ role: 'user', content }],
          }),
        });

        if (!response.ok) {
          throw new Error(`IA recusou (${describeOpenRouterError(response.status, await response.text())})`);
        }

        const payload = (await response.json()) as OpenRouterChatResponse;
        const parsed = this.parseJson(payload.choices?.[0]?.message?.content ?? '') as Record<string, unknown>;
        return Object.fromEntries(
          Object.entries(parsed).map(([key, value]) => [key, typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '']),
        );
      } catch (error) {
        this.logger.warn(failureMessage, {
          model,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return undefined;
  }

  /**
   * Só o comprovante de residência, só os campos de endereço. Usado quando a
   * leitura principal (muitos documentos juntos) deixou o endereço vazio.
   */
  async extractAddress(input: {
    clientName: string;
    document: ExtractionDocument;
  }): Promise<Partial<Record<string, string>> | undefined> {
    if (!this.config.apiKey) {
      return undefined;
    }

    const prompt = [
      `Documento: ${input.document.originalName || input.document.filename}. Cliente: ${input.clientName}.`,
      'É um comprovante de residência (conta de luz, água, telefone, internet, gás, boleto ou similar).',
      'Leia o endereço do destinatário/titular (normalmente no cabeçalho, perto do nome do cliente; não o da empresa emissora) e a data do documento.',
      'Responda só JSON com as chaves: "CEP" (8 dígitos), "Endereço" (tipo e nome do logradouro, sem número, com o tipo como está escrito: "TR DAS FLORES" fica "TR DAS FLORES"; TR e TV são travessa), "Número" (só o número, sem zeros à esquerda; "SN" só se estiver escrito S/N ou SN — conta da Enel rural: "Setor SAO JOSE 00167 00167" é logradouro "SETOR SAO JOSE" e número "167"), "Complemento", "Bairro", "Município", "UF do Endereço" (sigla), "Mês do Comprovante de Residência" (MM, do vencimento; se o vencimento for num mês depois do atual, use o da emissão), "Ano do Comprovante de Residência" (AAAA, da mesma data).',
      `Mês atual: ${currentProofMonth()}.`,
      'Campo que não aparece: string vazia. Não invente.',
      '',
      'Texto do documento:',
      input.document.text.slice(0, 8_000) || '(sem texto; veja a imagem)',
    ].join('\n');
    const content: OpenRouterContentPart[] = [{ type: 'text', text: prompt }];

    for (const image of input.document.visionInputs.slice(0, 2)) {
      content.push({ type: 'image_url', image_url: { url: image.dataUrl } });
    }

    const models = [this.config.model, this.config.fallbackModel].filter(
      (model, index, all): model is string => Boolean(model) && all.indexOf(model) === index,
    );
    const chat = createOpenRouterFetch({ feature: 'endereco', logger: this.logger });

    for (const model of models) {
      try {
        const response = await chat(`${this.config.baseUrl}/chat/completions`, {
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          method: 'POST',
          headers: { Authorization: `Bearer ${this.config.apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            temperature: 0,
            response_format: { type: 'json_object' },
            messages: [{ role: 'user', content }],
          }),
        });

        if (!response.ok) {
          throw new Error(`IA recusou (${describeOpenRouterError(response.status, await response.text())})`);
        }

        const payload = (await response.json()) as OpenRouterChatResponse;
        const parsed = this.parseJson(payload.choices?.[0]?.message?.content ?? '') as Record<string, unknown>;
        return Object.fromEntries(
          Object.entries(parsed).map(([key, value]) => [key, typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '']),
        );
      } catch (error) {
        this.logger.warn('Leitura do endereço pelo comprovante falhou', {
          model,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return undefined;
  }

  private async request(
    input: CustomerRegistrationExtractionInput,
    budget: ImageBudget,
    model: string = this.config.model,
  ): Promise<CustomerRegistrationData | undefined> {
    const chat = createOpenRouterFetch({ feature: input.otherPersonOf ? 'cadastro-conjuge' : 'cadastro', logger: this.logger });
    const response = await chat(`${this.config.baseUrl}/chat/completions`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        response_format: {
          type: 'json_object',
        },
        messages: [
          {
            role: 'system',
            content: this.buildSystemPrompt(),
          },
          {
            role: 'user',
            content: this.buildUserContent(input, budget),
          },
        ],
      }),
    });

    if (!response.ok) {
      const errorBody = await response.text();
      throw new Error(`IA recusou (${describeOpenRouterError(response.status, errorBody)})`);
    }

    const payload = (await response.json()) as OpenRouterChatResponse;
    const content = payload.choices?.[0]?.message?.content;

    if (!content) {
      throw new Error('IA devolveu resposta vazia');
    }

    return this.normalizeOutput(this.parseJson(content));
  }

  private buildSystemPrompt(): string {
    return [
      'Você extrai dados cadastrais de documentos brasileiros para preencher um formulário.',
      'Analise tanto o texto OCR quanto as imagens anexadas.',
      'Identifique o tipo de cada documento: CNH/RG/CPF, certidão de casamento, comprovante de residência, contrato de trabalho/CTPS, holerite/demonstrativo de pagamento e outros.',
      'Use certidão de casamento para nome completo, estado civil, nome do cônjuge se aparecer, naturalidade, nacionalidade e nomes de filiação.',
      'Em certidão de casamento, quando houver quadros CPF à direita de cada nome, capture o CPF que está na mesma linha do nome da pessoa cliente. Não confunda com CPF do cônjuge.',
      'Use contrato de trabalho/CTPS para ocupação, empregador/fonte pagadora, CNPJ, data de admissão, remuneração e município/UF do vínculo.',
      'Use holerite para renda bruta, renda líquida, cargo/ocupação, empregador, CNPJ e data de admissão.',
      ...INCOME_RULES_PROMPT,
      'Documento de estrangeiro (RNE, CRNM/RNM, carteira de registro nacional migratório): preencha Tipo de Documento de Identificação com CARTEIRA DE IDENTIDADE ESTRANGEIRA e Órgão Emissor com POLÍCIA FEDERAL.',
      'Use comprovante de residência para CEP, logradouro, endereço, número, complemento, bairro, município, UF e mês/ano do comprovante.',
      'Conta de luz, água, gás, telefone, celular, internet ou TV (Claro, Vivo, TIM, Oi, Enel, Cagece etc.) é comprovante de residência: o endereço do cliente fica no bloco do destinatário, perto do nome dele (não use o endereço da empresa emissora); número SN = sem número (só quando está escrito S/N ou SN; na Enel rural "Setor SAO JOSE 00167 00167" o número é 167, e a linha seguinte é "BAIRRO CIDADE UF"); mês/ano do comprovante = o do vencimento; se o vencimento for num mês depois do atual, use o mês/ano da emissão da conta.',
      `Mês atual: ${currentProofMonth()}.`,
      'Se o documento for RG, o número principal de identidade geralmente aparece no topo, e órgão/UF podem aparecer como SSP/SP ou IIRGD/SSP.SP.',
      'Filiação no RG: são dois nomes em linhas seguidas abaixo de FILIAÇÃO, sem escrever "pai" e "mãe" — o primeiro é o Nome do Pai e o segundo é o Nome da Mãe (com um nome só, é a mãe). Preencha os dois. A foto do documento pode estar deitada: leia do mesmo jeito.',
      'Datas da CNH: Data de Emissão é o campo DATA EMISSÃO impresso na CNH; Data Fim Validade é o campo VALIDADE; Data da 1ª Habilitação é o campo 1ª HABILITAÇÃO. Nunca use a data em que a CNH digital foi exportada, impressa ou fotografada, nem datas de QR code, assinatura digital ou do nome do arquivo. Na CNH a validade é sempre posterior à emissão; se não conseguir ler uma data com segurança, deixe vazia.',
      'O número do RG (ou da CNH) vai no campo Número da Carteira Nacional de Habilitação. Na CNH é o Nº REGISTRO, sempre com 11 dígitos: confira dígito por dígito, sem repetir nem pular nenhum. No RG novo (Carteira de Identidade Nacional, CIN) o número do documento é o próprio CPF: use o CPF nesse campo.',
      `Hoje é ${new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Fortaleza' })}. Se a pessoa tiver mais de um documento de identidade, use um só para tipo, número, órgão, UF e datas, sem misturar: a CNH dentro da validade; com a CNH vencida, o RG dela; só CNH vencida, a mais recente, com a validade impressa.`,
      'Preencha CPF do Cônjuge somente com o CPF do cônjuge (certidão de casamento ou documento do cônjuge); nunca repita o CPF da pessoa cliente.',
      'Renda informal (cliente sem comprovante de renda, autônomo, sem vínculo): a função do cliente costuma vir nas mensagens adicionais do corretor (ex.: "faz unha em casa", "vende lanche na rua", "diarista"). Escolha em Atividade da Renda Informal a opção da lista informal da Caixa mais parecida com essa função. "Corretor" nas mensagens (ex.: "Resposta do corretor:") é quem enviou a proposta, não a função do cliente: só use CORRETOR se estiver escrito que o próprio cliente trabalha como corretor; sem função escrita, deixe a atividade vazia. Renda Informal Líquida Mensal e Data de Início da Renda Informal só com o que o corretor ou um documento informar; se não houver, deixe vazio (nunca estime nem invente valor ou data). Na renda informal há um valor só (Renda Informal Líquida Mensal): deixe Renda Bruta, Renda Líquida e os demais campos de renda formal vazios se não houver comprovante formal.',
      'Ocupação: use o cargo do contracheque/holerite e escolha na lista da Caixa a ocupação que melhor o descreve; se a renda for informal, use a atividade informada nas mensagens adicionais/comentários da proposta.',
      'Característica da Renda SEM RENDA só quando o corretor escrever que o cliente não tem renda; autônomo ou sem comprovante não é SEM RENDA. Quem mandou Pix, reembolso ou transferência no extrato não é fonte pagadora.',
      'Boleto, fatura e cobrança não são comprovante de renda: nunca use o cedente/beneficiário de um boleto como fonte pagadora ou empregador.',
      'Prefira dados da pessoa cliente, não dados de dependentes, cônjuge, cartório, empregador, banco ou operador.',
      'Não use o nome informado no gatilho como verdade se os documentos indicarem outro nome completo.',
      'Para campos de seleção, use estes valores quando aplicáveis: Estado Civil CASADO (A) COM COMUNHÃO PARCIAL DE BENS / CASADO (A) COM COMUNHÃO UNIVERSAL DE BENS / CASADO (A) COM SEPARAÇÃO DE BENS (sempre com o regime quando a certidão informar), SOLTEIRO (A), DIVORCIADO (A), VIÚVO (A); Nacionalidade BRASILEIRA; Característica da Renda COMPROVADA ou SEM RENDA; Tipo de Fonte FÍSICA ou JURÍDICA; Tipo de Ocupação FORMAL (ou INFORMAL quando o cliente só tem renda informal; aí a Ocupação é a mesma Atividade da Renda Informal).',
      'Responda apenas JSON válido.',
      'Use exatamente as chaves solicitadas.',
      'Se um campo não estiver nos documentos, use string vazia.',
      'Não invente dados.',
      'Normalize datas como DD/MM/AAAA quando possível.',
      'PIS/NIS: na frente da carteira de trabalho (CTPS) é o número do quadro PIS/PASEP, no formato 000.00000.00-0 (11 dígitos), logo abaixo de CARTEIRA DE TRABALHO E PREVIDÊNCIA SOCIAL. Nunca use o número da CTPS, a série nem o CPF como PIS. Também vale o PIS/PASEP/NIT/NIS de holerite, extrato do FGTS ou cartão cidadão.',
      'Para CPF, CNPJ, CEP, telefone, PIS/NIS e CNH, retorne somente dígitos.',
      'Para valores monetários, use formato brasileiro com vírgula decimal, sem R$.',
      'Não deixe CPF do Cliente vazio se houver CPF visível em RG, CPF, CNH ou certidão de casamento da pessoa cliente.',
    ].join(' ');
  }

  private buildUserContent(
    input: CustomerRegistrationExtractionInput,
    budget: ImageBudget = IMAGE_BUDGET,
  ): OpenRouterMessageContent {
    const content: OpenRouterContentPart[] = [
      {
        type: 'text',
        text: this.buildUserPrompt(input),
      },
    ];

    for (const { document, image } of selectImages(input.documentTexts, budget)) {
      content.push({
        type: 'text',
        text: `Imagem/página do documento ${document.filename}: ${image.filename}`,
      });
      content.push({
        type: 'image_url',
        image_url: {
          url: image.dataUrl,
        },
      });
    }

    return content;
  }

  private buildUserPrompt(input: CustomerRegistrationExtractionInput): string {
    const other = input.otherPersonOf;

    return [
      'Preencha estes campos com base em todos os textos dos documentos e mensagens:',
      JSON.stringify([
        ...CUSTOMER_REGISTRATION_FIELDS.filter((field) => field !== 'Alertas do Cadastro'),
        EXTRA_INCOMES_READING_KEY,
      ]),
      '',
      ...(other
        ? [
            'ATENÇÃO: desta vez a "pessoa cliente" é a OUTRA pessoa da proposta: o cônjuge ou o segundo proponente.',
            `NÃO use os dados de ${other.name} (CPF ${other.cpf || 'não informado'}), que já foi cadastrado como proponente principal.`,
            'Só preencha se houver documento de identificação próprio dessa outra pessoa (RG, CNH, CPF ou documento de estrangeiro) entre os documentos.',
            'Use a renda (contracheque, extrato, declaração) e o comprovante de residência somente se estiverem no nome dessa outra pessoa.',
            'Não use dados de dependentes, filhos, pais, vendedores do imóvel, testemunhas ou cartório.',
            'Se não houver essa outra pessoa nos documentos, retorne todos os campos vazios.',
            '',
          ]
        : []),
      `Cliente informado no gatilho: ${input.clientName}`,
      `Corretor informado no gatilho: ${input.brokerName}`,
      '',
      'Mensagens adicionais:',
      input.additionalMessages.length > 0
        ? input.additionalMessages.join('\n---\n')
        : 'Nenhuma',
      '',
      'Documentos lidos:',
      input.documentTexts
        .map((document, index) =>
          [
            `Documento ${index + 1}`,
            `Arquivo: ${document.filename}`,
            `Nome original: ${document.originalName}`,
            'Texto:',
            document.text.length > MAX_DOCUMENT_TEXT_CHARS
              ? `${document.text.slice(0, MAX_DOCUMENT_TEXT_CHARS)}\n(texto cortado: documento longo)`
              : document.text || '(sem texto OCR útil; use a imagem anexada, se houver)',
          ].join('\n'),
        )
        .join('\n\n---\n\n'),
      '',
      'Retorne um objeto JSON único em que cada chave é um dos campos e cada valor é uma string'
        + ` (só "${EXTRA_INCOMES_READING_KEY}" é uma lista de objetos).`,
    ].join('\n');
  }

  private parseJson(content: string): Record<string, unknown> {
    const fencedMatch = content.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    const jsonText = fencedMatch?.[1] ?? content;

    return JSON.parse(jsonText) as Record<string, unknown>;
  }

  private normalizeOutput(output: Record<string, unknown>): CustomerRegistrationData {
    const data = emptyCustomerRegistrationData();

    for (const field of CUSTOMER_REGISTRATION_FIELDS) {
      // Alertas do Cadastro são da Effectus, nunca da leitura.
      const value = field === 'Alertas do Cadastro' ? '' : output[field];
      data[field] =
        typeof value === 'string' || typeof value === 'number'
          ? String(value).trim()
          : '';
    }

    return writeExtraIncomes(data, parseExtraIncomes(output[EXTRA_INCOMES_READING_KEY], data));
  }
}
