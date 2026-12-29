import { readExtraIncomes, writeExtraIncomes } from './caixa-extra-incomes.js';
import { isIncomeTaxProof } from './caixa-income-rules.js';
import { formatDeclaredStartDate } from './caixa-informal-income.js';
import type { CustomerRegistrationData } from './customer-registration-fields.constants.js';

/**
 * Data de Admissão da renda que vem da declaração de imposto de renda, que não traz
 * essa data (regra do escritório, PROP-621):
 * - sócio: abertura da empresa no CNPJ;
 * - autônomo: início da atividade informado pelo cliente.
 * Sem a data, pergunta ao corretor; nunca inventa.
 */
type Data = Partial<CustomerRegistrationData>;

/** Data de abertura (DD/MM/AAAA) do CNPJ na Receita; undefined quando não achou. */
export type CompanyOpeningLookup = (cnpj: string) => Promise<string | undefined>;

const digits = (value: string | undefined) => (value ?? '').replace(/\D/g, '');
const filled = (value: string | undefined) => Boolean(value?.trim());

function admissionSource(income: Data, clientCpf: string): 'company' | 'activity' | undefined {
  if (!isIncomeTaxProof(income) || filled(income['Data de Admissão'])) return undefined;

  const source = digits(income['CPF/CNPJ da Fonte Pagadora']);
  const occupation = (income['Ocupação da Renda Formal'] ?? '').toUpperCase();
  if (source.length === 14) return /PROPRIETARIO DE ESTABELECIMENTO/.test(occupation) ? 'company' : undefined;
  // Aluguel, aplicação e pensão também usam o CPF do cliente, mas não são trabalho autônomo.
  return source.length === 11 && source === clientCpf && !/IMOVEL|CAPITALISTA|PENSIONISTA|APOSENTADO/.test(occupation)
    ? 'activity'
    : undefined;
}

export async function fillIncomeTaxAdmission<T extends Data>(
  data: T,
  context: { declaredStart?: string; companyOpening?: CompanyOpeningLookup } = {},
): Promise<T> {
  const cpf = digits(data['CPF do Cliente']);
  const extras = readExtraIncomes(data).map(({ income }) => income);
  const sources = [data as Data, ...extras].map((income) => admissionSource(income, cpf));
  if (!sources.some(Boolean)) return data;

  const start =
    formatDeclaredStartDate(context.declaredStart) || formatDeclaredStartDate(data['Data de Início da Renda Informal']);
  const fill = async <I extends Data>(income: I, source: (typeof sources)[number]): Promise<I> => {
    const date =
      source === 'activity'
        ? start
        : source === 'company'
          ? await context.companyOpening?.(digits(income['CPF/CNPJ da Fonte Pagadora'])).catch(() => undefined)
          : undefined;
    return date ? { ...income, 'Data de Admissão': date } : income;
  };

  const principal = await fill(data, sources[0]);
  const others = await Promise.all(extras.map((income, index) => fill(income, sources[index + 1])));
  const result = writeExtraIncomes(principal, others) as T;

  // A renda do autônomo já é a da declaração: só a atividade ou o início não vira uma renda informal a mais.
  if (sources.includes('activity') && !filled(result['Renda Informal Líquida Mensal'])) {
    result['Atividade da Renda Informal'] = '';
    result['Data de Início da Renda Informal'] = '';
  }
  return result;
}

/** O que perguntar ao corretor quando a Data de Admissão da renda do imposto de renda não foi achada. */
export function incomeTaxAdmissionIssues(data: Data, who = 'do cliente'): string[] {
  const cpf = digits(data['CPF do Cliente']);
  const issues = [data, ...readExtraIncomes(data).map(({ income }) => income as Data)].flatMap((income) => {
    const source = admissionSource(income, cpf);
    if (source === 'activity') {
      return [`Renda de autônomo ${who} no imposto de renda: falta informar desde quando trabalha nisso (mês e ano).`];
    }
    return source === 'company'
      ? [`Cartão CNPJ da empresa ${income['Nome da Fonte Pagadora'] || digits(income['CPF/CNPJ da Fonte Pagadora'])}: mande para conferir a data de abertura.`]
      : [];
  });
  return [...new Set(issues)];
}
