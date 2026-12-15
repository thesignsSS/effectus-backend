/**
 * Média do que entra na conta pelos extratos de uma proposta (assistente).
 * A IA só lê as linhas de crédito do extrato; a conta é feita aqui.
 */

export const STATEMENT_MIN_MONTHS = 3;

export type CreditKind =
  | 'renda'
  | 'transferencia_propria'
  | 'estorno'
  | 'resgate_aplicacao'
  | 'emprestimo'
  | 'outro_nao_renda';

export interface StatementCredit {
  /** DD/MM/AAAA */
  date: string;
  description: string;
  amount: number;
  kind: CreditKind;
}

export interface StatementReading {
  filename: string;
  /** DD/MM/AAAA; null quando o extrato não mostra o período. */
  periodStart: string | null;
  periodEnd: string | null;
  credits: StatementCredit[];
}

export const EXCLUDED_LABEL: Record<Exclude<CreditKind, 'renda'>, string> = {
  transferencia_propria: 'transferências do próprio cliente',
  estorno: 'estornos e devoluções',
  resgate_aplicacao: 'resgates de aplicação',
  emprestimo: 'empréstimos',
  outro_nao_renda: 'outros que não são renda',
};

const KEYWORD_RULES: Array<[RegExp, Exclude<CreditKind, 'renda'>]> = [
  [/ESTORN|DEVOLU/, 'estorno'],
  [/RESGATE|RESG\b|APLICA[CÇ]|POUPAN[CÇ]A|CDB|INVEST/, 'resgate_aplicacao'],
  [/EMPREST|CR[EÉ]D(?:ITO)?\.?\s*PESSOAL|CONSIGNADO|FINANCIAMENTO|ANTECIPA/, 'emprestimo'],
  [/MESMA TITULARIDADE|ENTRE CONTAS|TRANSF(?:\.|ERENCIA)? (?:ENTRE|P\/ PROPRIA|PROPRIA)/, 'transferencia_propria'],
];

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Classe final do crédito: a leitura da IA, corrigida por palavras-chave e pelo nome do cliente. */
export function classifyCredit(credit: StatementCredit, clientName: string): CreditKind {
  const description = normalize(credit.description);

  for (const [pattern, kind] of KEYWORD_RULES) {
    if (pattern.test(description)) {
      return kind;
    }
  }

  // Pix/TED vindo do próprio cliente (outra conta dele): nome e sobrenome na descrição.
  const parts = normalize(clientName).split(' ').filter((part) => part.length > 2);

  if (parts.length >= 2 && description.includes(parts[0]) && description.includes(parts[parts.length - 1])) {
    return 'transferencia_propria';
  }

  return credit.kind;
}

function parseDate(value: string | null): Date | null {
  const match = (value ?? '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);

  if (!match) {
    return null;
  }

  const date = new Date(Number(match[3]), Number(match[2]) - 1, Number(match[1]));
  return date.getDate() === Number(match[1]) ? date : null;
}

const monthKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
const monthLabel = (key: string) => `${key.slice(5, 7)}/${key.slice(0, 4)}`;

/** Meses que algum extrato cobre do dia 1 ao último dia. */
function completeMonths(readings: StatementReading[]): Set<string> | null {
  const months = new Set<string>();
  let anyPeriod = false;

  for (const reading of readings) {
    const start = parseDate(reading.periodStart);
    const end = parseDate(reading.periodEnd);

    if (!start || !end || end < start) {
      continue;
    }

    anyPeriod = true;
    const cursor = new Date(start.getFullYear(), start.getMonth(), 1);

    while (cursor <= end) {
      const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
      const last = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0);

      if (start <= first && end >= last) {
        months.add(monthKey(cursor));
      }

      cursor.setMonth(cursor.getMonth() + 1);
    }
  }

  return anyPeriod ? months : null;
}

export interface StatementAverage {
  /** Meses completos usados na média, do mais antigo ao mais novo. */
  months: Array<{ key: string; label: string; total: number; count: number }>;
  average: number | null;
  /** Meses com lançamento mas sem o mês inteiro no extrato. */
  partialMonths: string[];
  excluded: Array<{ kind: Exclude<CreditKind, 'renda'>; label: string; total: number; count: number }>;
  enoughMonths: boolean;
}

export function computeStatementAverage(readings: StatementReading[], clientName: string): StatementAverage {
  const seen = new Set<string>();
  const credits: Array<StatementCredit & { month: string; finalKind: CreditKind }> = [];

  for (const reading of readings) {
    for (const credit of reading.credits) {
      const date = parseDate(credit.date);

      if (!date || !Number.isFinite(credit.amount) || credit.amount <= 0) {
        continue;
      }

      // Extratos que se sobrepõem: o mesmo lançamento conta uma vez.
      const key = `${credit.date}|${credit.amount.toFixed(2)}|${normalize(credit.description)}`;

      if (seen.has(key)) {
        continue;
      }

      seen.add(key);
      credits.push({ ...credit, month: monthKey(date), finalKind: classifyCredit(credit, clientName) });
    }
  }

  const complete = completeMonths(readings);
  const creditMonths = new Set(credits.map((credit) => credit.month));
  const usable = [...(complete ?? creditMonths)].sort();
  const partialMonths = complete ? [...creditMonths].filter((month) => !complete.has(month)).sort().map(monthLabel) : [];

  const months = usable.map((key) => {
    const income = credits.filter((credit) => credit.month === key && credit.finalKind === 'renda');
    return {
      key,
      label: monthLabel(key),
      total: Math.round(income.reduce((sum, credit) => sum + credit.amount, 0) * 100) / 100,
      count: income.length,
    };
  });
  const excludedMap = new Map<Exclude<CreditKind, 'renda'>, { total: number; count: number }>();

  for (const credit of credits) {
    if (credit.finalKind !== 'renda' && usable.includes(credit.month)) {
      const entry = excludedMap.get(credit.finalKind) ?? { total: 0, count: 0 };
      entry.total = Math.round((entry.total + credit.amount) * 100) / 100;
      entry.count += 1;
      excludedMap.set(credit.finalKind, entry);
    }
  }

  const enoughMonths = months.length >= STATEMENT_MIN_MONTHS;
  const average = enoughMonths
    ? Math.round((months.reduce((sum, month) => sum + month.total, 0) / months.length) * 100) / 100
    : null;

  return {
    months,
    average,
    partialMonths,
    excluded: [...excludedMap.entries()].map(([kind, value]) => ({ kind, label: EXCLUDED_LABEL[kind], ...value })),
    enoughMonths,
  };
}

const money = (value: number) => value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export function formatStatementAverage(
  result: StatementAverage,
  context: { proposalCode: string; files: string[]; unreadable: string[] },
): string {
  const lines: string[] = [];

  if (result.enoughMonths && result.average !== null) {
    const first = result.months[0].label;
    const last = result.months[result.months.length - 1].label;
    lines.push(
      `Média do que entra na conta (${context.proposalCode}): ${money(result.average)} por mês, em ${result.months.length} meses completos (${first} a ${last}).`,
    );
  } else {
    lines.push(
      `Não dá para fazer a média: os extratos da ${context.proposalCode} têm ${result.months.length} ${
        result.months.length === 1 ? 'mês completo' : 'meses completos'
      }, e são necessários no mínimo ${STATEMENT_MIN_MONTHS}.`,
    );
  }

  if (result.months.length > 0) {
    lines.push('', 'Mês a mês:');

    for (const month of result.months) {
      lines.push(`- ${month.label}: ${money(month.total)} (${month.count} ${month.count === 1 ? 'entrada' : 'entradas'})`);
    }
  }

  if (result.excluded.length > 0) {
    lines.push('', 'Fora da conta (não é renda):');

    for (const item of result.excluded) {
      lines.push(`- ${item.label}: ${money(item.total)} (${item.count})`);
    }
  }

  if (result.partialMonths.length > 0) {
    lines.push('', `Mês incompleto no extrato, não entrou na média: ${result.partialMonths.join(', ')}.`);
  }

  if (context.unreadable.length > 0) {
    lines.push('', `Não consegui ler: ${context.unreadable.join(', ')}.`);
  }

  lines.push('', `Extratos usados: ${context.files.join(', ') || 'nenhum'}. Confira nos extratos antes de usar o valor.`);
  return lines.join('\n');
}
