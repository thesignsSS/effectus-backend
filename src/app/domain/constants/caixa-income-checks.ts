import { readExtraIncomes, type FormalIncome } from './caixa-extra-incomes.js';
import type { CustomerRegistrationData } from './customer-registration-fields.constants.js';
import { findIncomeIssues } from './caixa-income-rules.js';

/**
 * Etapa 4 dos normativos: o que conferir na validação de renda, pelo tipo de
 * comprovante lido. Regras com palavras nossas e a referência do item no
 * normativo (MO43062 e anexos). Só aviso: não bloqueia nem muda valor.
 */
export interface IncomeCheck {
  text: string;
  /** Onde está a regra no normativo (documento e item). */
  reference: string;
  /** true: o dado lido já fere a regra (vem da conferência do cadastro). */
  problem?: boolean;
}

export interface PersonIncomeChecks {
  /** "Proponente principal", "Cônjuge"... */
  person: string;
  name: string;
  items: IncomeCheck[];
}

const RULES_BY_DOCUMENT: Array<{ match: RegExp; checks: IncomeCheck[] }> = [
  {
    match: /^CONTRACHEQUE/,
    checks: [
      {
        text: 'Contracheque de até 2 meses antes do mês atual, com fonte pagadora, dados do empregado, mês de referência, vencimentos e descontos.',
        reference: 'MO43062, item 3.5.4.1',
      },
      {
        text: 'Contracheque só com auxílios ou incentivos (alimentação, PLR, bônus) não vale; somados ao salário, vale o total bruto.',
        reference: 'Anexo II, pergunta 1',
      },
      {
        text: 'Com dois totais no contracheque, usar o total de proventos da remuneração habitual, sem os benefícios.',
        reference: 'Anexo II, pergunta 3',
      },
    ],
  },
  {
    match: /^HISTORICO DE CONTRACHEQUE/,
    checks: [
      {
        text: '4 comprovantes mensais seguidos. Assalariado: usar o mês de menor renda bruta (empate: o mais recente). Aplicativo: média dos 4 meses, com o CNPJ da plataforma como fonte pagadora.',
        reference: 'MO43062, item 3.5.4.2',
      },
    ],
  },
  {
    match: /FGTS/,
    checks: [
      { text: 'Extrato do FGTS de até 2 meses antes do mês atual; renda = depósito mensal × 12,5.', reference: 'MO43062, item 3.5.4.3' },
    ],
  },
  {
    match: /APLICA/,
    checks: [
      {
        text: 'Extrato do mês da avaliação ou do anterior. Em outro banco, a aplicação precisa ter pelo menos 30 dias.',
        reference: 'MO43062, item 3.5.4.4',
      },
    ],
  },
  {
    match: /BENEFICIO PREVIDENCIARIO/,
    checks: [
      {
        text: 'Extrato do benefício de até 2 meses antes do mês atual, mostrando a espécie do benefício; renda = valor do benefício, sem somar 13º.',
        reference: 'MO43062, item 3.5.4.5',
      },
      { text: 'Conferir na tabela de espécies se o benefício é aceito como renda.', reference: 'Anexo IV' },
    ],
  },
  {
    match: /CONTA SALARIO/,
    checks: [
      {
        text: '6 meses seguidos de crédito de salário: descartar o maior e o menor e usar a média dos 4 restantes.',
        reference: 'MO43062, item 3.5.4.6',
      },
    ],
  },
  {
    match: /DECLARACAO EMPREGADOR/,
    checks: [
      {
        text: 'Declaração do empregador só para eleito recém-empossado (avaliação comercial), até 60 dias da posse, com o termo ou ata de posse.',
        reference: 'MO43062, item 3.5.4.7',
      },
    ],
  },
  {
    match: /ALUGUEL/,
    checks: [
      {
        text: 'Contrato com um só locador, mesmo se os locadores forem casados. Renda = menor valor entre o contrato e a média dos 4 últimos recibos.',
        reference: 'MO43062, item 3.5.4.8; Anexo II, pergunta 9',
      },
    ],
  },
  {
    match: /ATIVIDADE RURAL/,
    checks: [
      {
        text: 'Notas dos últimos 12 meses; renda = 30% da média mensal das vendas; fonte pagadora = CPF do titular da nota.',
        reference: 'MO43062, item 3.5.4.9',
      },
    ],
  },
  {
    match: /IMPOSTO DE RENDA/,
    checks: [
      {
        text: 'Declaração original entregue até 30 dias depois do prazo da Receita. Com retificadora, juntar a original, todas as retificadoras e os recibos.',
        reference: 'MO43062, item 3.5.4.10; Anexo II, pergunta 11',
      },
    ],
  },
];

const plain = (text: string | undefined) =>
  (text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();

/** O que conferir na renda de uma pessoa (problemas do dado lido primeiro). */
export function incomeChecksFor(data: Partial<CustomerRegistrationData>, today = new Date()): IncomeCheck[] {
  const problems: IncomeCheck[] = findIncomeIssues(data, today).map((text) => ({ text, reference: '', problem: true }));
  const extraIncomes = readExtraIncomes(data);
  const checks: IncomeCheck[] = [data, ...extraIncomes.map(({ income }) => income)].flatMap(formalIncomeChecks);

  if (extraIncomes.length > 0) {
    checks.push({
      text: `${extraIncomes.length + 1} rendas formais: cada fonte pagadora é cadastrada em separado, sem somar.`,
      reference: 'MO43062, item 3.5.4.1',
    });
  }

  if (data['Atividade da Renda Informal']?.trim()) {
    checks.push({
      text: 'Renda informal: atividade da lista da Caixa, data de início e a renda líquida mensal informada pelo cliente.',
      reference: 'MO43062, item 3.5.5; Anexo VI',
    });
  }

  // Dois contracheques pedem a mesma conferência: mostra uma vez só.
  const unique = checks.filter((check, index) => checks.findIndex((other) => other.text === check.text) === index);
  return [...problems, ...unique];
}

/** O que conferir no comprovante de uma renda formal. */
function formalIncomeChecks(data: FormalIncome): IncomeCheck[] {
  const document = plain(data['Documento de Comprovante de Renda']);
  const occupation = plain(data['Ocupação da Renda Formal']);
  const checks: IncomeCheck[] = [];

  if (document) {
    for (const rule of RULES_BY_DOCUMENT) {
      if (rule.match.test(document)) checks.push(...rule.checks);
    }
  }

  if (/^CONTRACHEQUE/.test(document) && occupation.includes('EMPREGADO DOMESTICO')) {
    checks.push({ text: 'Empregado doméstico: só vale o contracheque emitido pelo eSocial.', reference: 'MO43062, item 3.5.4.1' });
  }

  if (/^CONTRACHEQUE/.test(document) && occupation.startsWith('PROPRIETARIO DE ESTABELECIMENTO')) {
    checks.push({
      text: 'Pró-labore: não vale de MEI nem com distribuição de lucros; acima de 8,5 salários mínimos, juntar o DARF do imposto retido.',
      reference: 'MO43062, item 3.5.4.1',
    });
  }

  return checks;
}

/** Por pessoa do cadastro (principal e cônjuge / 2º proponente); quem não tem nada fica de fora. */
export function incomeChecksForPeople(
  people: Array<{ person: string; data: Partial<CustomerRegistrationData> }>,
  today = new Date(),
): PersonIncomeChecks[] {
  return people
    .map(({ person, data }) => ({
      person,
      name: data['Nome do Cliente Completo']?.trim() ?? '',
      items: incomeChecksFor(data, today),
    }))
    .filter((entry) => entry.items.length > 0);
}
