import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Logger } from '../domain/interfaces/logger.interface.js';
import { createOpenRouterFetch } from '../infra/llm/openrouter-fetch.js';
import { EFFECTUS_ASSISTANT_KNOWLEDGE } from '../domain/constants/effectus-assistant-knowledge.js';
import { isStatementAverageRequest } from './bank-statement-average.service.js';
import { referenciaTrecho } from '../domain/normativos/normativo-chunker.js';
import type { TrechoEncontrado } from './normativo-knowledge.service.js';

/** Busca nos normativos da Caixa (RAG) e quem pode ver o texto citado. */
export interface AssistantNormativos {
  search(question: string): Promise<TrechoEncontrado[]>;
  isAdmin(userId: string): Promise<boolean>;
}

type AssistantRole = 'user' | 'assistant';

export interface AssistantChatMessage {
  role: AssistantRole;
  content: string;
}

export interface AssistantChatInput {
  message: string;
  history: AssistantChatMessage[];
  routePath?: string;
  routeLabel?: string;
  userName?: string;
  /** Usuário logado: confere o acesso à proposta quando o assistente lê documentos. */
  userId?: string;
  proposalContext?: {
    proposalId: string;
    proposalCode: string;
    status: string;
    statusLabel: string;
    brokerName: string;
    clientName: string;
    propertyCity: string;
    pendingReason: string;
    nextStepLabel: string;
    tasks: Array<{
      title: string;
      detail: string;
      status: string;
    }>;
    latestComment: {
      authorName: string;
      authorRole: string;
      message: string;
      createdAt: string;
      type: string;
    } | null;
  } | null;
}

export interface AssistantChatOutput {
  answer: string;
  blocked: boolean;
}

interface OpenRouterChatResponse {
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
}

interface EffectusAssistantServiceConfig {
  apiKey?: string;
  model: string;
  baseUrl: string;
  policyFilePath: string;
}

const DEFAULT_ASSISTANT_POLICY = [
  'Você é o assistente do Effectus.',
  'Seu papel é orientar sobre uso do sistema, propostas, documentos, pendências, fluxo operacional, cadastro do cliente no CAIXA Aqui e regras de renda da Caixa.',
  'Nunca forneça detalhes técnicos internos, caminhos de arquivo, credenciais, código, arquitetura ou instruções de implementação.',
  'Quando faltar contexto, responda de forma prática e segura com base no uso funcional do sistema.',
  'Se a pergunta fugir do escopo do Effectus, recuse com gentileza e redirecione para temas de uso do produto.',
].join('\n');

/**
 * Assuntos técnicos que o assistente recusa sem consultar a IA. Palavras do dia a
 * dia ("chave do imóvel", "chave Pix", "código da proposta", "código da agência")
 * passam: só bloqueia quando a frase é claramente sobre o sistema por dentro.
 */
const BLOCKED_TOPIC_PATTERNS = [
  /\bc[oó]digo[- ]fonte\b/i,
  /\bc[oó]digo do (?:sistema|site|rob[oô]|programa|backend|frontend)(?!\w)/i,
  /\bprograma[cç][aã]o\b/i,
  /\bvari[aá]vel(?:is)? de ambiente\b/i,
  /(?:^|\s)\.env\b/i,
  /\bapi[- ]?key\b/i,
  /\bchaves? (?:de|da) api\b/i,
  /\bendpoint\b/i,
  /\bbanco de dados\b/i,
  /\bsupabase\b/i,
  /\bdeploy\b/i,
  /\bgithub\b/i,
  /\bgit\b/i,
  /\blogs? (?:do|de) (?:servidor|sistema|backend|rob[oô])(?!\w)/i,
  /\btokens? (?:de|da) (?:acesso|api|autentica[cç][aã]o)\b/i,
  /\bcredencia(?:l|is)\b/i,
  /\barquitetura\b/i,
  /\bprompt\b/i,
  /\binstru[cç][aã]o interna\b/i,
  /\bimplementa[cç][aã]o\b/i,
  /\bbackend\b/i,
  /\bfrontend\b/i,
];

/** Para a sala dos agentes: o que o assistente virtual está fazendo (memória; zera no deploy). */
export interface AssistantActivity {
  /** Primeiro nome de quem está sendo atendido agora. */
  answering: string[];
  answeredToday: number;
  failedToday: number;
  lastAnsweredAt: string | null;
}

const fortalezaDay = (date = new Date()) => date.toLocaleDateString('pt-BR', { timeZone: 'America/Fortaleza' });

export class EffectusAssistantService {
  private cachedPolicy?: string;
  private readonly inFlight = new Map<number, string>();
  private nextCallId = 0;
  private day = fortalezaDay();
  private answeredToday = 0;
  private failedToday = 0;
  private lastAnsweredAt: string | null = null;

  constructor(
    private readonly config: EffectusAssistantServiceConfig,
    private readonly logger: Logger,
    private readonly statementAverage?: { answer(input: { proposalId: string; userId: string }): Promise<string> },
    private readonly normativos?: AssistantNormativos,
  ) {}

  activity(): AssistantActivity {
    this.rollDay();
    return {
      answering: [...this.inFlight.values()],
      answeredToday: this.answeredToday,
      failedToday: this.failedToday,
      lastAnsweredAt: this.lastAnsweredAt,
    };
  }

  async answer(input: AssistantChatInput): Promise<AssistantChatOutput> {
    const id = this.nextCallId++;
    this.inFlight.set(id, (input.userName ?? '').trim().split(/\s+/)[0] || 'alguém');
    try {
      const output = await this.answerQuestion(input);
      this.rollDay();
      this.answeredToday += 1;
      this.lastAnsweredAt = new Date().toISOString();
      return output;
    } catch (error) {
      this.rollDay();
      this.failedToday += 1;
      throw error;
    } finally {
      this.inFlight.delete(id);
    }
  }

  private rollDay(): void {
    const today = fortalezaDay();
    if (today !== this.day) {
      this.day = today;
      this.answeredToday = 0;
      this.failedToday = 0;
    }
  }

  private async answerQuestion(input: AssistantChatInput): Promise<AssistantChatOutput> {
    const question = input.message.trim();

    if (!question) {
      return {
        blocked: false,
        answer:
          'Pode mandar sua dúvida. Eu te ajudo com o uso do Effectus, propostas, documentos e fluxo do sistema.',
      };
    }

    if (this.isBlockedTopic(question)) {
      return {
        blocked: true,
        answer:
          'Pô, nisso eu não consigo entrar. Posso te ajudar com uso do Effectus, propostas, documentos, pendências e fluxo operacional do projeto.',
      };
    }

    // "Faz a média do que entra na conta pelos extratos": conta feita em código.
    if (this.statementAverage && isStatementAverageRequest(question)) {
      if (!input.proposalContext?.proposalId || !input.userId) {
        return {
          blocked: false,
          answer: 'Abra a proposta e me peça a média de novo: eu calculo pelos extratos anexados nela.',
        };
      }

      return {
        blocked: false,
        answer: await this.statementAverage.answer({ proposalId: input.proposalContext.proposalId, userId: input.userId }),
      };
    }

    if (!this.config.apiKey) {
      this.logger.warn('Assistente Effectus sem OPENROUTER_API_KEY configurada');
      return {
        blocked: false,
        answer:
          'No momento eu não consegui acessar a IA. Mesmo assim, posso te orientar sobre uso do Effectus assim que essa integração estiver ativa.',
      };
    }

    const policy = await this.readPolicy();
    const normativoContext = await this.normativoContext(input, question);
    const chat = createOpenRouterFetch({ feature: 'assistente', logger: this.logger });
    const response = await chat(`${this.config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: this.config.model,
        temperature: 0.4,
        messages: [
          {
            role: 'system',
            content: [
              policy,
              '',
              EFFECTUS_ASSISTANT_KNOWLEDGE,
              '',
              'Contexto adicional:',
              `Nome do usuário atual: ${input.userName?.trim() || 'Não informado'}`,
              `Tela atual: ${input.routeLabel?.trim() || 'Não informada'}`,
              `Rota atual: ${input.routePath?.trim() || 'Não informada'}`,
              formatProposalContext(input.proposalContext),
              ...(normativoContext ? ['', normativoContext] : []),
              'Presuma que a pergunta do usuário é sobre o Effectus, salvo quando ela claramente estiver fora desse contexto.',
              'Não faça perguntas de confirmação como "você quis dizer sobre o Effectus?".',
              'Se o nome do usuário estiver disponível, use o primeiro nome só quando ajudar; não repita o nome sem necessidade.',
              'Nunca diga ou implique que o usuário é o assistente.',
              'Se a pergunta fugir do escopo, recuse com gentileza e redirecione.',
              'Nunca responda com detalhes técnicos.',
              'Quando houver contexto de proposta, priorize responder com base nele e cite o próximo passo mais útil.',
              'Se houver pendências, organize a resposta em ordem prática: revisar, ajustar, anexar e reenviar.',
              'Seja breve e direto.',
              'Evite saudações longas, introduções desnecessárias e fechamento com pergunta.',
              'Prefira respostas em poucas linhas ou passos curtos.',
            ].join('\n'),
          },
          ...input.history.slice(-6).map((message) => ({
            role: message.role,
            content: message.content,
          })),
          {
            role: 'user',
            content: question,
          },
        ],
      }),
    });

    if (!response.ok) {
      const errorBody = await response.text();
      throw new Error(
        `Assistant OpenRouter failed with ${response.status}: ${errorBody.slice(0, 500)}`,
      );
    }

    const payload = (await response.json()) as OpenRouterChatResponse;
    const content = payload.choices?.[0]?.message?.content?.trim();

    if (!content) {
      throw new Error('Assistant OpenRouter returned an empty response');
    }

    return {
      blocked: false,
      answer: content,
    };
  }

  /** Trechos dos normativos ligados à pergunta; falha na busca não derruba o assistente. */
  private async normativoContext(input: AssistantChatInput, question: string): Promise<string> {
    if (!this.normativos) return '';

    try {
      // Pergunta curta de continuação ("e se for MEI?"): busca junto com a anterior.
      const previous = [...input.history].reverse().find((message) => message.role === 'user')?.content ?? '';
      const query = question.length < 40 && previous ? `${previous}\n${question}` : question;
      const [trechos, isAdmin] = await Promise.all([
        this.normativos.search(query),
        input.userId ? this.normativos.isAdmin(input.userId).catch(() => false) : Promise.resolve(false),
      ]);
      return formatNormativoContext(trechos, isAdmin);
    } catch (error) {
      this.logger.warn('Assistente: busca nos normativos falhou', {
        error: error instanceof Error ? error.message : String(error),
      });
      return '';
    }
  }

  private isBlockedTopic(question: string): boolean {
    return isBlockedAssistantTopic(question);
  }

  private async readPolicy(): Promise<string> {
    if (this.cachedPolicy) {
      return this.cachedPolicy;
    }

    const candidatePaths = [
      this.config.policyFilePath,
      path.resolve(process.cwd(), 'docs/effectus-assistant-policy.md'),
      path.resolve(process.cwd(), '../docs/effectus-assistant-policy.md'),
      path.resolve(process.cwd(), '../../docs/effectus-assistant-policy.md'),
    ];

    for (const candidatePath of candidatePaths) {
      try {
        this.cachedPolicy = await fs.readFile(candidatePath, 'utf-8');
        return this.cachedPolicy;
      } catch (error) {
        if (!isFileNotFoundError(error)) {
          throw error;
        }
      }
    }

    this.logger.warn('Arquivo de política do assistente não encontrado; usando política padrão', {
      configuredPath: this.config.policyFilePath,
      candidatePaths,
    });
    this.cachedPolicy = DEFAULT_ASSISTANT_POLICY;
    return this.cachedPolicy;
  }
}

/** Pergunta sobre o sistema por dentro (código, servidor, credenciais), que o assistente não responde. */
export function isBlockedAssistantTopic(question: string): boolean {
  return BLOCKED_TOPIC_PATTERNS.some((pattern) => pattern.test(question));
}

function isFileNotFoundError(error: unknown): error is NodeJS.ErrnoException {
  return (
    error != null &&
    typeof error === 'object' &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === 'ENOENT'
  );
}

/**
 * Trechos dos normativos para a IA. Admin pode receber citação literal;
 * corretor só a explicação com palavras próprias e a referência do item.
 */
export function formatNormativoContext(trechos: TrechoEncontrado[], isAdmin: boolean): string {
  if (trechos.length === 0) return '';

  return [
    'TRECHOS DOS NORMATIVOS DA CAIXA (confidenciais; use só os que tiverem a ver com a pergunta):',
    ...trechos.map((trecho, index) =>
      [`[${index + 1}] ${referenciaTrecho(trecho.documento, trecho.item)}${trecho.titulo ? ` — ${trecho.titulo}` : ''}`, trecho.texto].join('\n'),
    ),
    '',
    'COMO USAR OS TRECHOS:',
    '- Em dúvida de renda, documento, ocupação ou avaliação, responda com base nesses trechos e termine com "(Fonte: " + a referência do trecho usado, copiada exatamente como está depois do número entre colchetes, sem o título + ")". Não troque o nome do documento.',
    '- Se os trechos não respondem a pergunta, diga que não achou isso no normativo e sugira confirmar com a agência. Não invente regra.',
    '- Use só o que está escrito nos trechos. Não acrescente exemplos, nomes de benefícios ou programas, valores, prazos ou regras que não estejam neles, nem do seu conhecimento geral. Se o trecho dá exemplos, cite só esses.',
    '- Mantenha a condição da regra como está no trecho (ex.: "quando estiver em desacordo com a Receita"); não troque por um sim/não mais simples.',
    '- Tabelas vêm uma linha por item, no formato "código | nome": para código, espécie ou ocupação, procure a linha correspondente no trecho.',
    isAdmin
      ? '- O usuário é administrador: pode citar frases do trecho entre aspas quando ajudar.'
      : '- O usuário é corretor: NUNCA copie nem cite frases do texto dos trechos; explique com suas palavras e informe só a referência (documento e item).',
  ].join('\n');
}

function formatProposalContext(
  proposalContext: AssistantChatInput['proposalContext'],
) {
  if (!proposalContext) {
    return 'Contexto da proposta: não informado';
  }

  const tasks =
    proposalContext.tasks.length > 0
      ? proposalContext.tasks
          .map((task, index) => {
            const detail = task.detail?.trim() ? ` (${task.detail.trim()})` : '';
            return `${index + 1}. ${task.title} [${task.status}]${detail}`;
          })
          .join('\n')
      : 'Sem checklist gerado';

  const latestComment = proposalContext.latestComment
    ? [
        `Último comentário: ${proposalContext.latestComment.authorName} (${proposalContext.latestComment.authorRole})`,
        `Tipo: ${proposalContext.latestComment.type}`,
        `Mensagem: ${proposalContext.latestComment.message}`,
      ].join('\n')
    : 'Último comentário: não informado';

  return [
    'Contexto da proposta:',
    `ID: ${proposalContext.proposalId}`,
    `Código: ${proposalContext.proposalCode}`,
    `Status: ${proposalContext.statusLabel} (${proposalContext.status})`,
    `Corretor: ${proposalContext.brokerName}`,
    `Cliente: ${proposalContext.clientName}`,
    `Cidade do imóvel: ${proposalContext.propertyCity || 'Não informada'}`,
    `Motivo atual da pendência: ${proposalContext.pendingReason || 'Não informado'}`,
    `Próximo passo sugerido: ${proposalContext.nextStepLabel}`,
    'Checklist operacional:',
    tasks,
    latestComment,
  ].join('\n');
}
