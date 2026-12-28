import type {
  CustomerRegistrationData,
  ExtraIncomeField,
  ExtraIncomeNumber,
} from './customer-registration-fields.constants.js';
import { EXTRA_INCOME_FIELDS, EXTRA_INCOME_NUMBERS } from './customer-registration-fields.constants.js';

/**
 * Pessoa com mais de uma renda formal (ex.: contracheques de empresas diferentes):
 * a Caixa cadastra cada fonte pagadora em separado, sem somar. A 1ª renda fica nos
 * campos de sempre; as outras, nos mesmos campos com "(2ª renda)", "(3ª renda)"...
 */

type Data = Partial<CustomerRegistrationData>;

/** Chave da resposta da IA com a lista das outras rendas. */
export const EXTRA_INCOMES_READING_KEY = 'Outras Rendas Formais';

export const extraIncomeKey = (field: ExtraIncomeField, number: ExtraIncomeNumber) =>
  `${field} (${number}ª renda)` as const;

const text = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value).trim().slice(0, 500) : '';

/** Uma renda com os nomes de campo da renda principal. */
export type FormalIncome = Partial<Record<ExtraIncomeField, string>>;

/** As outras rendas formais da pessoa (sem a principal), só as que têm algum dado. */
export function readExtraIncomes(data: Data): Array<{ number: ExtraIncomeNumber; income: FormalIncome }> {
  return EXTRA_INCOME_NUMBERS.map((number) => ({
    number,
    income: Object.fromEntries(
      EXTRA_INCOME_FIELDS.map((field) => [field, text(data[extraIncomeKey(field, number)])]),
    ) as FormalIncome,
  })).filter(({ income }) => Object.values(income).some(Boolean));
}

/** Troca as outras rendas pela lista dada, numeradas em ordem (sem buracos nem campos vazios sobrando). */
export function writeExtraIncomes<T extends Data>(data: T, incomes: FormalIncome[]): T {
  const result = { ...data };

  for (const number of EXTRA_INCOME_NUMBERS) {
    for (const field of EXTRA_INCOME_FIELDS) {
      delete result[extraIncomeKey(field, number)];
    }
  }

  incomes
    .filter((income) => Object.values(income).some((value) => text(value)))
    .slice(0, EXTRA_INCOME_NUMBERS.length)
    .forEach((income, index) => {
      for (const field of EXTRA_INCOME_FIELDS) {
        (result as Data)[extraIncomeKey(field, EXTRA_INCOME_NUMBERS[index]!)] = text(income[field]);
      }
    });

  return result;
}

const digits = (value: string | undefined) => (value ?? '').replace(/\D/g, '');
const same = (a: string | undefined, b: string | undefined) => (a ?? '').trim().toUpperCase() === (b ?? '').trim().toUpperCase();

/** Lista da resposta da IA → rendas, sem a repetição exata da principal ou de outra da lista. */
export function parseExtraIncomes(value: unknown, principal: Data): FormalIncome[] {
  const found: FormalIncome[] = [];

  for (const item of Array.isArray(value) ? value : []) {
    if (typeof item !== 'object' || item === null) continue;
    const raw = item as Record<string, unknown>;
    const income = Object.fromEntries(EXTRA_INCOME_FIELDS.map((field) => [field, text(raw[field])])) as FormalIncome;

    // Renda sem valor não é renda (ex.: a IA devolveu um item vazio).
    if (!income['Renda Bruta'] && !income['Renda Líquida']) continue;

    const repeated = [principal, ...found].some(
      (other) =>
        digits(other['CPF/CNPJ da Fonte Pagadora']) === digits(income['CPF/CNPJ da Fonte Pagadora']) &&
        same(other['Ocupação da Renda Formal'], income['Ocupação da Renda Formal']) &&
        digits(other['Renda Bruta']) === digits(income['Renda Bruta']) &&
        same(other['Data do Comprovante de Renda'], income['Data do Comprovante de Renda']),
    );
    if (!repeated) found.push(income);
  }

  return found;
}

/**
 * Rendas que não podem ir separadas: mesma fonte pagadora E mesma ocupação de outra
 * renda da pessoa. A Caixa manda somar numa só (ou são meses diferentes do mesmo emprego).
 */
export function repeatedIncomeIssues(data: Data): string[] {
  const seen: Array<{ label: string; income: FormalIncome }> = [{ label: '1ª', income: data }];
  const issues: string[] = [];

  for (const { number, income } of readExtraIncomes(data)) {
    const source = digits(income['CPF/CNPJ da Fonte Pagadora']);
    const twin = seen.find(
      (other) =>
        source !== '' &&
        digits(other.income['CPF/CNPJ da Fonte Pagadora']) === source &&
        same(other.income['Ocupação da Renda Formal'], income['Ocupação da Renda Formal']),
    );

    if (twin) {
      issues.push(
        `${number}ª renda: mesma fonte pagadora e ocupação da ${twin.label} renda. Se for o mesmo mês, some as duas numa só; se forem meses diferentes, deixe só a mais recente`,
      );
    }
    seen.push({ label: `${number}ª`, income });
  }

  return issues;
}
