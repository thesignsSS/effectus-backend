import type { CustomerRegistrationData } from './customer-registration-fields.constants.js';
import { readExtraIncomes, type FormalIncome } from './caixa-extra-incomes.js';
import { isFilled, isWithoutIncome } from './caixa-registration-rules.js';

/** Valores da simulação, em reais, para a validação de renda. */
export type SimulationValues = {
  propertyValue?: number;
  downPaymentValue?: number;
  financedAmountValue?: number;
  financingInstallmentValue?: number;
};

export const SIMULATION_VALUE_KEYS = [
  'propertyValue',
  'downPaymentValue',
  'financedAmountValue',
  'financingInstallmentValue',
] as const;

/** "R$ 1.234,56" / "1234,56" / 1234.56 → 1234.56; o que não for valor positivo vira undefined. */
export function parseMoney(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Math.round(value * 100) / 100 : undefined;
  }

  if (typeof value !== 'string') {
    return undefined;
  }

  const raw = value.match(/\d[\d.,]*/)?.[0]?.replace(/[.,]$/, '');

  if (!raw) {
    return undefined;
  }

  let normalized: string;
  if (raw.includes(',')) {
    // Formato brasileiro: 1.234,56
    normalized = raw.replace(/\./g, '').replace(',', '.');
  } else if (/^\d{1,3}(?:\.\d{3})+$/.test(raw)) {
    // Só milhar com ponto: 250.000
    normalized = raw.replace(/\./g, '');
  } else {
    // Número simples: 250000 ou 250000.00
    normalized = raw;
  }

  const amount = Number(normalized);
  return Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) / 100 : undefined;
}

function normalize(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

const MONEY_AFTER = String.raw`[^\d\n]{0,40}?(?:r\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2})`;

const LABELS: Record<keyof SimulationValues, RegExp> = {
  propertyValue: new RegExp(String.raw`valor (?:do |de )?(?:imovel|avaliacao|compra e venda|compra)` + MONEY_AFTER),
  downPaymentValue: new RegExp(String.raw`(?:valor (?:da |de )?entrada|recursos? proprios?)` + MONEY_AFTER),
  financedAmountValue: new RegExp(String.raw`(?:valor (?:do |de )?financiamento|valor financiado)` + MONEY_AFTER),
  financingInstallmentValue: new RegExp(
    String.raw`(?:(?:primeira|1a) prestacao|prestacao inicial|encargo (?:mensal )?inicial|valor da prestacao|prestacao)` + MONEY_AFTER,
  ),
};

/**
 * Leitura sem IA: o valor que vem logo depois do rótulo no texto da simulação.
 * Só o que está escrito; o que não achar fica vazio (não calcula nada).
 */
export function parseSimulationText(text: string): SimulationValues {
  const plain = normalize(text);
  const values: SimulationValues = {};

  for (const key of SIMULATION_VALUE_KEYS) {
    const match = plain.match(LABELS[key]);
    const amount = match ? parseMoney(match[1]) : undefined;

    if (amount !== undefined) {
      values[key] = amount;
    }
  }

  return values;
}

/** Junta duas leituras: a primeira manda, a segunda só completa o que faltou. */
export function mergeSimulationValues(primary: SimulationValues, fallback: SimulationValues): SimulationValues {
  const merged: SimulationValues = {};

  for (const key of SIMULATION_VALUE_KEYS) {
    const value = primary[key] ?? fallback[key];

    if (value !== undefined) {
      merged[key] = value;
    }
  }

  return merged;
}

function firstName(data: Partial<CustomerRegistrationData>): string {
  return (data['Nome do Cliente Completo'] ?? '').trim().split(/\s+/)[0] ?? '';
}

function describeFormalIncome(income: FormalIncome): string {
  const occupation = (income['Ocupação da Renda Formal'] ?? '').trim();
  const employer = (income['Nome da Fonte Pagadora'] ?? '').trim();
  const admission = (income['Data de Admissão'] ?? '').trim();

  if (!isFilled(income['Renda Bruta']) && !employer && !isFilled(income['CPF/CNPJ da Fonte Pagadora'])) {
    return '';
  }

  return [
    occupation || 'Renda formal',
    employer ? ` na ${employer}` : '',
    admission ? `, desde ${admission}` : '',
  ].join('');
}

function describePerson(data: Partial<CustomerRegistrationData>): string[] {
  if (isWithoutIncome(data)) {
    return [];
  }

  const parts = [
    describeFormalIncome({ ...data, 'Ocupação da Renda Formal': data['Ocupação da Renda Formal'] || data['Ocupação'] }),
    ...readExtraIncomes(data).map(({ income }) => describeFormalIncome(income)),
  ].filter(Boolean);

  const informal = (data['Atividade da Renda Informal'] ?? '').trim();

  if (informal) {
    const since = (data['Data de Início da Renda Informal'] ?? '').trim();
    parts.push(`${informal} (renda informal${since ? `, desde ${since}` : ''})`);
  }

  return parts;
}

/**
 * Descrição da atividade de cada pessoa da proposta, só com o que a leitura
 * achou (ocupação, empresa, admissão, atividade informal). Vazio quando não
 * há nada lido.
 */
export function buildActivityDescription(people: Array<Partial<CustomerRegistrationData>>): string {
  const described = people
    .map((data) => ({ name: firstName(data), parts: describePerson(data) }))
    .filter((person) => person.parts.length > 0);

  if (described.length === 1) {
    return described[0]!.parts.join('; ');
  }

  return described
    .map((person) => `${person.name ? `${person.name}: ` : ''}${person.parts.join('; ')}`)
    .join(' | ');
}
