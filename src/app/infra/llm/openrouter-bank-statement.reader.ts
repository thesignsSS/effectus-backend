import { CreditKind, StatementCredit, StatementReading } from '../../domain/constants/bank-statement-average.js';
import { Logger } from '../../domain/interfaces/logger.interface.js';
import { createOpenRouterFetch } from './openrouter-fetch.js';

const KINDS: CreditKind[] = ['renda', 'transferencia_propria', 'estorno', 'resgate_aplicacao', 'emprestimo', 'outro_nao_renda'];
const MAX_TEXT = 60_000;
const TIMEOUT_MS = 120_000;

const SYSTEM_PROMPT = [
  'Você lê extratos bancários brasileiros e lista SOMENTE os lançamentos de crédito (entradas de dinheiro na conta).',
  'Ignore débitos, saídas, pagamentos, saldos, totais e linhas de "saldo do dia".',
  'Responda apenas JSON válido no formato:',
  '{"periodoInicio":"DD/MM/AAAA ou vazio","periodoFim":"DD/MM/AAAA ou vazio","creditos":[{"data":"DD/MM/AAAA","descricao":"texto do lançamento","valor":1234.56,"tipo":"renda"}]}',
  'periodoInicio/periodoFim: o período que o extrato cobre (ex.: "Período: 01/10/2026 a 31/10/2026"); vazio se não aparecer.',
  'valor: número positivo com ponto decimal, sem R$ e sem separador de milhar.',
  'tipo: "transferencia_propria" (vinda de outra conta do próprio titular), "estorno" (estorno/devolução),',
  '"resgate_aplicacao" (resgate de poupança/investimento), "emprestimo" (empréstimo, crédito pessoal, antecipação),',
  '"outro_nao_renda" (outro crédito que claramente não é renda) ou "renda" (salário, Pix/TED de terceiros, vendas, depósitos e o resto).',
  'Copie as datas e valores exatamente como estão; não invente lançamentos.',
].join(' ');

/** Lê as entradas de um extrato pela IA (a média é calculada fora). */
export class OpenRouterBankStatementReader {
  constructor(
    private readonly config: { apiKey?: string; model: string; fallbackModel?: string; baseUrl: string },
    private readonly logger: Logger,
  ) {}

  get enabled(): boolean {
    return Boolean(this.config.apiKey);
  }

  async read(input: { filename: string; text: string; clientName: string }): Promise<StatementReading> {
    const chat = createOpenRouterFetch({ feature: 'extrato', logger: this.logger, fallbackModel: this.config.fallbackModel });
    const response = await chat(`${this.config.baseUrl}/chat/completions`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      method: 'POST',
      headers: { Authorization: `Bearer ${this.config.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        temperature: 0,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          {
            role: 'user',
            content: `Titular da conta (cliente): ${input.clientName}\nArquivo: ${input.filename}\n\nTexto do extrato:\n${input.text.slice(0, MAX_TEXT)}`,
          },
        ],
      }),
    });

    if (!response.ok) {
      throw new Error(`Leitura do extrato falhou (${response.status})`);
    }

    const payload = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const content = payload.choices?.[0]?.message?.content ?? '';
    const json = content.match(/\{[\s\S]*\}/)?.[0];

    if (!json) {
      this.logger.warn('Extrato: resposta da IA sem JSON', { filename: input.filename });
      throw new Error('Leitura do extrato sem resultado');
    }

    return parseStatementJson(JSON.parse(json) as Record<string, unknown>, input.filename);
  }
}

export function parseStatementJson(data: Record<string, unknown>, filename: string): StatementReading {
  const date = (value: unknown) =>
    typeof value === 'string' && /^\d{2}\/\d{2}\/\d{4}$/.test(value.trim()) ? value.trim() : null;
  const credits: StatementCredit[] = (Array.isArray(data.creditos) ? data.creditos : []).flatMap((item) => {
    const entry = item as Record<string, unknown>;
    const day = date(entry.data);
    const amount = typeof entry.valor === 'number' ? entry.valor : Number(String(entry.valor ?? '').replace(',', '.'));
    const kind = KINDS.includes(entry.tipo as CreditKind) ? (entry.tipo as CreditKind) : 'renda';

    return day && Number.isFinite(amount) && amount > 0
      ? [{ date: day, description: String(entry.descricao ?? '').slice(0, 200), amount: Math.round(amount * 100) / 100, kind }]
      : [];
  });

  return { filename, periodStart: date(data.periodoInicio), periodEnd: date(data.periodoFim), credits };
}
