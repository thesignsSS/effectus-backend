import {
  CUSTOMER_REGISTRATION_FIELDS,
  CustomerRegistrationData,
  CustomerRegistrationField,
  EXTRA_INCOME_FIELDS,
  EXTRA_INCOME_NUMBERS,
  emptyCustomerRegistrationData,
} from './customer-registration-fields.constants.js';

import { applyIncomeTaxProofDate, closestFormalOccupation, findIncomeIssues } from './caixa-income-rules.js';
import { applyInformalIncomeRules } from './caixa-informal-income.js';
import { findConsistencyIssues, fixOccupationByType } from './caixa-consistency.js';
import { extraIncomeKey, readExtraIncomes, writeExtraIncomes, type FormalIncome } from './caixa-extra-incomes.js';
/**
 * Regras do cadastro de cliente no CAIXA Aqui
 * (Serviços ao Cliente → Negócios → Cadastro de Clientes).
 *
 * O robô só recebe um pedido quando `findMissingCaixaFields` volta vazio.
 * A lista segue as telas do formulário; se a Caixa recusar algum campo que
 * não está aqui, o robô devolve `needs_review` com o print da tela.
 */
export const CAIXA_ALWAYS_REQUIRED_FIELDS: CustomerRegistrationField[] = [
  'CPF do Cliente',
  'Nome do Cliente Completo',
  'Nome do Cliente Reduzido',
  'Data de Nascimento',
  'Sexo',
  'Nacionalidade',
  'Naturalidade UF',
  'Naturalidade Município',
  'Nome da Mãe',
  'Grau de Instrução',
  'Tipo de Documento de Identificação',
  'Número da Carteira Nacional de Habilitação',
  'Órgão Emissor',
  'UF do Documento',
  'Data de Emissão',
  'Estado Civil',
  'Tipo de Ocupação',
  'Ocupação',
  'CEP',
  'Endereço',
  'Número',
  'Bairro',
  'Tipo de Imóvel',
  'Ocupação do Imóvel',
  'Mês do Comprovante de Residência',
  'Ano do Comprovante de Residência',
  'Telefone Celular DDD',
  'Telefone Celular Número',
  'E-mail',
  'Agência de Relacionamento UF',
  'Agência de Relacionamento Município',
  'Código e Nome da Agência',
];

export const CAIXA_CNH_REQUIRED_FIELDS: CustomerRegistrationField[] = [
  'Data da 1ª Habilitação',
  'Data Fim Validade',
];

export const CAIXA_FORMAL_INCOME_FIELDS: CustomerRegistrationField[] = [
  'Característica da Renda',
  'Tipo de Fonte',
  'CPF/CNPJ da Fonte Pagadora',
  'Data de Admissão',
  'Renda Bruta',
  'Renda Líquida',
];

export const CAIXA_INFORMAL_INCOME_FIELDS: CustomerRegistrationField[] = [
  'Atividade da Renda Informal',
  'Data de Início da Renda Informal',
  'Renda Informal Líquida Mensal',
];

/** O que a Caixa pede em cada renda formal além da principal. */
const EXTRA_INCOME_REQUIRED_FIELDS = [
  'Tipo de Fonte',
  'CPF/CNPJ da Fonte Pagadora',
  'Ocupação da Renda Formal',
  'Data de Admissão',
  'Renda Bruta',
  'Renda Líquida',
] as const;

/** Casado sem regime de bens: o CAIXA Aqui tem uma opção por regime. */
export const MISSING_MARITAL_REGIME_LABEL = 'Estado Civil (regime de bens)';

/** Nome mostrado no site quando falta renda de qualquer tipo. */
export const MISSING_INCOME_LABEL = 'Renda (formal ou informal)';

export function isFilled(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isCnh(data: Partial<CustomerRegistrationData>): boolean {
  return /CNH|HABILITA/i.test(data['Tipo de Documento de Identificação'] ?? '');
}

export function isMarried(data: Partial<CustomerRegistrationData>): boolean {
  return /CASAD|UNI[AÃ]O EST/i.test(data['Estado Civil'] ?? '');
}

export function findMissingCaixaFields(
  data: Partial<CustomerRegistrationData>,
): string[] {
  const missing: string[] = CAIXA_ALWAYS_REQUIRED_FIELDS.filter((field) => !isFilled(data[field]));

  if (isCnh(data)) {
    missing.push(...CAIXA_CNH_REQUIRED_FIELDS.filter((field) => !isFilled(data[field])));
  }

  // Alertas da Effectus (CEP, ocupação fora da lista do tipo): conferir antes do robô.
  missing.push(...findConsistencyIssues(data));

  if (isMarried(data) && !isFilled(data['CPF do Cônjuge'])) {
    missing.push('CPF do Cônjuge');
  }

  if (/CASAD/i.test(data['Estado Civil'] ?? '') && !/COMUNH|SEPARA|PARTICIPA/i.test(data['Estado Civil'] ?? '')) {
    missing.push(MISSING_MARITAL_REGIME_LABEL);
  }

  if (isWithoutIncome(data)) {
    return missing;
  }

  // Regras de renda da Caixa (comprovante vencido, ocupação fora da lista, alertas da leitura).
  missing.push(...findIncomeIssues(data));

  const extraIncomes = readExtraIncomes(data);
  // Outra renda sem a principal: pede os dados da principal (o robô começa por ela).
  const hasFormal = extraIncomes.length > 0 || CAIXA_FORMAL_INCOME_FIELDS.some((field) => isFilled(data[field]));
  const hasInformal = CAIXA_INFORMAL_INCOME_FIELDS.some((field) => isFilled(data[field]));

  if (!hasFormal && !hasInformal) {
    missing.push(MISSING_INCOME_LABEL);
  }

  if (hasFormal) {
    missing.push(...CAIXA_FORMAL_INCOME_FIELDS.filter((field) => !isFilled(data[field])));
  }

  for (const { number, income } of extraIncomes) {
    missing.push(
      ...EXTRA_INCOME_REQUIRED_FIELDS.filter((field) => !isFilled(income[field])).map((field) => extraIncomeKey(field, number)),
    );
  }

  if (hasInformal) {
    missing.push(...CAIXA_INFORMAL_INCOME_FIELDS.filter((field) => !isFilled(data[field])));
  }

  return missing;
}

export interface CaixaRegistrationDefaults {
  agencyUf?: string;
  agencyCity?: string;
  agencyCode?: string;
}

/** Agência usada quando o servidor não define CAIXA_DEFAULT_AGENCY_*. */
export const DEFAULT_AGENCY = {
  uf: 'CE',
  city: 'FORTALEZA',
  code: '4551',
} as const;

/** Valores como aparecem nas listas do CAIXA Aqui. */
export const CAIXA_OPTION = {
  education: 'ENSINO MEDIO COMPLETO',
  single: 'SOLTEIRO (A)',
  house: 'CASA',
  apartment: 'APARTAMENTO',
  propertyOccupancyOther: 'OUTROS',
  withoutIncome: 'SEM RENDA',
  withoutIncomeOccupation: 'DO LAR',
} as const;

const WITHOUT_INCOME_PATTERN = /\bSEM\s+RENDA\b/i;
const APARTMENT_PATTERN = /\b(APARTAMENTO|APTO?|BLOCO|BL)\b/i;
const CIVIL_CERTIFICATE_PATTERN = /CERTID[AÃ]O\s+DE\s+(NASCIMENTO|CASAMENTO)/i;

export function isWithoutIncome(data: Partial<CustomerRegistrationData>): boolean {
  return WITHOUT_INCOME_PATTERN.test(data['Característica da Renda'] ?? '');
}

/** Algum documento da proposta é certidão de nascimento ou de casamento. */
export function hasCivilCertificate(documents: Array<{ filename?: string; text?: string }>): boolean {
  return documents.some((document) =>
    CIVIL_CERTIFICATE_PATTERN.test(`${document.filename ?? ''}\n${document.text ?? ''}`),
  );
}

/**
 * Regras do escritório aplicadas a cada leitura dos documentos (não às edições
 * do admin, que prevalecem):
 * - nome reduzido sempre gerado do nome completo;
 * - grau de instrução sempre ENSINO MEDIO COMPLETO;
 * - sem certidão de nascimento/casamento, estado civil SOLTEIRO (A);
 * - ocupação do imóvel sempre OUTROS;
 * - "sem renda" nas informações da proposta: cadastra como SEM RENDA, ocupação DO LAR.
 */
function parseBrDate(value: string | undefined): Date | null {
  const match = (value ?? '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);

  if (!match) {
    return null;
  }

  const date = new Date(Number(match[3]), Number(match[2]) - 1, Number(match[1]));
  return date.getDate() === Number(match[1]) ? date : null;
}

/**
 * Datas do documento de identificação que não podem estar certas viram campo
 * vazio (o site pede para o admin conferir no documento), em vez de irem para
 * a Caixa e voltarem recusadas ("Data de emissão não pode ser maior ou igual
 * que data de validade"). A leitura às vezes troca as datas da CNH ou pega a
 * data em que a CNH digital foi exportada/fotografada.
 */
export function clearImpossibleDocumentDates(
  data: Partial<CustomerRegistrationData>,
  today: Date,
): Partial<CustomerRegistrationData> {
  const result = { ...data };
  const endOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const issue = parseBrDate(result['Data de Emissão']);
  const validity = parseBrDate(result['Data Fim Validade']);
  const firstLicense = parseBrDate(result['Data da 1ª Habilitação']);
  const birth = parseBrDate(result['Data de Nascimento']);

  // Emissão no futuro ou antes do nascimento: impossível.
  if (issue && (issue >= endOfToday || (birth && issue < birth))) {
    result['Data de Emissão'] = '';
  }

  // Validade igual ou anterior à emissão: uma das duas está errada; não dá para saber qual.
  if (issue && validity && validity <= issue && result['Data de Emissão']) {
    result['Data de Emissão'] = '';
    result['Data Fim Validade'] = '';
  }

  // 1ª habilitação no futuro ou depois da emissão da CNH.
  const issueNow = parseBrDate(result['Data de Emissão']);

  if (firstLicense && (firstLicense >= endOfToday || (issueNow && firstLicense > issueNow))) {
    result['Data da 1ª Habilitação'] = '';
  }

  return result;
}

/** Validade da CNH, se já passou (vale até o fim do dia impresso); undefined quando está em dia ou é outro documento. */
export function expiredCnhDate(data: Partial<CustomerRegistrationData>, now = new Date()): string | undefined {
  const validity = isCnh(data) ? parseBrDate(data['Data Fim Validade']) : null;
  if (!validity) return undefined;

  validity.setDate(validity.getDate() + 1);
  return now >= validity ? data['Data Fim Validade']?.trim() : undefined;
}

/** Nº de registro da CNH: 11 números com dígitos verificadores. */
export function isValidCnhNumber(value: string | undefined): boolean {
  const digits = onlyDigits(value);
  if (digits.length !== 11 || /^(\d)\1+$/.test(digits)) return false;

  const sum = (weight: (index: number) => number) =>
    [...digits.slice(0, 9)].reduce((total, digit, index) => total + Number(digit) * weight(index), 0) % 11;
  const first = sum((index) => 9 - index);
  const second = sum((index) => index + 1);
  // 1º dígito 10 vira 0 e desconta 2 do 2º (que dá a volta se ficar negativo).
  const discounted = (second - (first >= 10 ? 2 : 0) + 11) % 11;
  const firstDigit = first >= 10 ? 0 : first;

  return (
    digits.slice(9) === `${firstDigit}${discounted >= 10 ? 0 : discounted}` ||
    // Há cálculo que zera o 2º antes do desconto: na dúvida, aceita.
    (second >= 10 && digits.slice(9) === `${firstDigit}0`)
  );
}

/**
 * A leitura marcou SEM RENDA, mas ninguém escreveu isso na proposta: não vale
 * (só o corretor diz que o cliente não tem renda). Com comprovante lido, a renda
 * é COMPROVADA; sem comprovante, limpa a fonte pagadora que a leitura pegou por
 * engano (ex.: quem mandou um Pix) e o que falta da renda é pedido ao corretor.
 */
function dropGuessedWithoutIncome(data: Partial<CustomerRegistrationData>): Partial<CustomerRegistrationData> {
  if (!isWithoutIncome(data)) return data;

  const proven =
    readExtraIncomes(data).length > 0 ||
    (isFilled(data['Documento de Comprovante de Renda']) && (isFilled(data['Renda Bruta']) || isFilled(data['Renda Líquida'])));
  if (proven) return { ...data, 'Característica da Renda': 'COMPROVADA' };

  const result = { ...data };
  for (const field of [
    ...CAIXA_FORMAL_INCOME_FIELDS,
    'Nome da Fonte Pagadora',
    'Ocupação da Renda Formal',
    'Documento de Comprovante de Renda',
    'Data do Comprovante de Renda',
  ] as CustomerRegistrationField[]) {
    result[field] = '';
  }
  return result;
}

export function applyCaixaExtractionRules(
  data: Partial<CustomerRegistrationData>,
  context: {
    additionalInfo?: string;
    hasCivilCertificate: boolean;
    /** Renda mensal e início da atividade informal que o cliente declarou ao corretor. */
    declaredInformalIncome?: string;
    declaredInformalStart?: string;
    /** Cônjuge / 2º proponente: pode ir como SEM RENDA sem o corretor escrever. */
    otherPerson?: boolean;
    /** Há contracheque nos anexos (ver applyInformalIncomeRules). */
    payslipAttached?: boolean;
    /** Data de hoje (testes); padrão: agora. */
    today?: Date;
  },
): Partial<CustomerRegistrationData> {
  let result = clearImpossibleDocumentDates({ ...data }, context.today ?? new Date());

  // Nº da CNH lido errado (dígito a mais, a menos ou trocado): fica vazio para pedir, não vai errado à Caixa.
  if (
    isCnh(result) &&
    isFilled(result['Número da Carteira Nacional de Habilitação']) &&
    !isValidCnhNumber(result['Número da Carteira Nacional de Habilitação'])
  ) {
    result['Número da Carteira Nacional de Habilitação'] = '';
  }

  if (isFilled(result['Nome do Cliente Completo'])) {
    result['Nome do Cliente Reduzido'] = buildReducedName(result['Nome do Cliente Completo'] ?? '');
  }

  result['Grau de Instrução'] = CAIXA_OPTION.education;
  result['Ocupação do Imóvel'] = CAIXA_OPTION.propertyOccupancyOther;

  // A agência é sempre a do escritório (applyCaixaDefaults preenche): a lida de uma ficha
  // anexada pode vir errada (PROP-622: "4581" no lugar de "4551"). Trocar, só à mão na tela.
  result['Agência de Relacionamento UF'] = '';
  result['Agência de Relacionamento Município'] = '';
  result['Código e Nome da Agência'] = '';

  // Cargo fora da lista da Caixa (ex.: "SERVICOS GERAIS"): usa a opção mais próxima.
  // Em "Ocupação" só pela tabela de cargos (a lista dela também tem DO LAR, ESTUDANTE...).
  if (isFilled(result['Ocupação da Renda Formal'])) {
    result['Ocupação da Renda Formal'] =
      closestFormalOccupation(result['Ocupação da Renda Formal']) ?? result['Ocupação da Renda Formal'];
  }

  result = writeExtraIncomes(result, readExtraIncomes(result).map(({ income }) => tidyExtraIncome(income)));

  if (isFilled(result['Ocupação'])) {
    result['Ocupação'] = closestFormalOccupation(result['Ocupação'], true) ?? result['Ocupação'];
  }

  if (!context.hasCivilCertificate) {
    result['Estado Civil'] = CAIXA_OPTION.single;
    result['CPF do Cônjuge'] = '';
  }

  if (WITHOUT_INCOME_PATTERN.test(context.additionalInfo ?? '')) {
    for (const field of [...CAIXA_FORMAL_INCOME_FIELDS, ...CAIXA_INFORMAL_INCOME_FIELDS, 'Nome da Fonte Pagadora', 'Ocupação da Renda Formal'] as CustomerRegistrationField[]) {
      result[field] = '';
    }
    result = writeExtraIncomes(result, []);
    result['Característica da Renda'] = CAIXA_OPTION.withoutIncome;
    result['Ocupação'] = CAIXA_OPTION.withoutIncomeOccupation;
  } else {
    if (!context.otherPerson) result = dropGuessedWithoutIncome(result);
    result = {
      ...result,
      ...applyInformalIncomeRules(result, {
        income: context.declaredInformalIncome,
        startDate: context.declaredInformalStart,
        additionalInfo: context.additionalInfo,
        payslipAttached: context.payslipAttached,
      }),
    };
  }

  result = applyIncomeTaxProofDate(result);

  // RG novo (Carteira de Identidade Nacional, desde 2022, com validade): o
  // número do documento é o CPF. RG antigo tem número próprio e fica como está.
  const documentType = (result['Tipo de Documento de Identificação'] ?? '').toUpperCase();
  const cpf = (result['CPF do Cliente'] ?? '').replace(/\D/g, '');
  const issueYear = Number((result['Data de Emissão'] ?? '').match(/(\d{4})\s*$/)?.[1] ?? 0);
  const newIdCard = issueYear >= 2022 || isFilled(result['Data Fim Validade']);

  if (
    newIdCard &&
    /^RG\b|IDENTIDADE/.test(documentType) &&
    !/ESTRANGEIR/.test(documentType) &&
    !isFilled(result['Número da Carteira Nacional de Habilitação']) &&
    cpf.length === 11
  ) {
    result['Número da Carteira Nacional de Habilitação'] = cpf;
  }

  if (!isFilled(result['Tipo de Imóvel'])) {
    const address = [result['Endereço'], result['Complemento'], context.additionalInfo].join(' ');
    result['Tipo de Imóvel'] = APARTMENT_PATTERN.test(address) ? CAIXA_OPTION.apartment : CAIXA_OPTION.house;
  }

  // Tipo INFORMAL: "Ocupação" tem de ser da lista informal (PROP-598: confeiteira virou AÇOUGUEIRO).
  return fixOccupationByType(result);
}

/** Outra renda como a principal: CNPJ só com números, texto em maiúsculas e ocupação da lista da Caixa. */
function tidyExtraIncome(income: FormalIncome): FormalIncome {
  const occupation = (income['Ocupação da Renda Formal'] ?? '').toUpperCase();
  const source = (income['Tipo de Fonte'] ?? '').toUpperCase();

  return {
    ...income,
    'Tipo de Fonte': /F[IÍ]SIC/.test(source) ? 'FÍSICA' : /JUR[IÍ]DIC/.test(source) ? 'JURÍDICA' : source,
    'CPF/CNPJ da Fonte Pagadora': onlyDigits(income['CPF/CNPJ da Fonte Pagadora']),
    'Nome da Fonte Pagadora': (income['Nome da Fonte Pagadora'] ?? '').toUpperCase(),
    'Ocupação da Renda Formal': closestFormalOccupation(occupation) ?? occupation,
  };
}

/**
 * Completa o que a Caixa pede mas que não vem dos documentos.
 * Só preenche campos vazios: o que foi lido ou editado pelo admin prevalece.
 */
export function applyCaixaDefaults(
  data: Partial<CustomerRegistrationData>,
  defaults: CaixaRegistrationDefaults,
): CustomerRegistrationData {
  // Renda extra apagada no site não deixa buraco: a 3ª vira a 2ª.
  const result = writeExtraIncomes(
    { ...emptyCustomerRegistrationData(), ...data },
    readExtraIncomes(data).map(({ income }) => income),
  );
  const setIfEmpty = (field: CustomerRegistrationField, value: string | undefined) => {
    if (!isFilled(result[field]) && value) {
      result[field] = value;
    }
  };

  setIfEmpty('Grau de Instrução', CAIXA_OPTION.education);
  setIfEmpty('Ocupação do Imóvel', CAIXA_OPTION.propertyOccupancyOther);
  setIfEmpty('Tipo de Imóvel', CAIXA_OPTION.house);

  // Declaração de propósitos: regra fixa do escritório (o robô marca sempre assim).
  result['Movimentação de Conta de Depósito/Poupança'] = 'SIM';
  result['Empréstimos/Financiamentos'] = 'SIM';
  result['Financiamento Habitacional'] = 'SIM';
  result['Investimentos'] = 'NÃO';
  result['Cartão de Crédito'] = 'SIM';
  result['Seguros/Previdência Privada/Capitalização/Consórcios'] = 'NÃO';
  result['Operações Internacionais/Câmbio'] = 'NÃO';

  setIfEmpty('Número de Dependentes', '0');
  setIfEmpty('Despesa Mensal com Aluguel', '0,00');
  setIfEmpty('Despesa Mensal com Condomínio', '0,00');
  setIfEmpty('Despesa Mensal com Pensão Alimentícia', '0,00');

  setIfEmpty('Agência de Relacionamento UF', (defaults.agencyUf?.trim() || DEFAULT_AGENCY.uf).toUpperCase());
  setIfEmpty('Agência de Relacionamento Município', (defaults.agencyCity?.trim() || DEFAULT_AGENCY.city).toUpperCase());
  setIfEmpty('Código e Nome da Agência', (defaults.agencyCode?.trim() || DEFAULT_AGENCY.code).toUpperCase());

  if (!isFilled(result['Nome do Cliente Reduzido']) && isFilled(result['Nome do Cliente Completo'])) {
    result['Nome do Cliente Reduzido'] = buildReducedName(result['Nome do Cliente Completo']);
  }

  return result;
}

/**
 * O que o corretor digitou no site vale mais que a leitura dos documentos para
 * CPF, e-mail e telefone (foram conferidos no formulário). O nome só entra se a
 * leitura não achou nenhum.
 */
export function applyProposalFormOverrides(
  data: Partial<CustomerRegistrationData>,
  form: { cpf?: string; name?: string; email?: string; phone?: string },
): Partial<CustomerRegistrationData> {
  const result = { ...data };
  const cpf = onlyDigits(form.cpf);

  if (cpf.length === 11) {
    result['CPF do Cliente'] = cpf;
  }

  if (form.email?.trim()) {
    result['E-mail'] = form.email.trim().toUpperCase();
  }

  const phone = splitBrazilianPhone(form.phone);

  if (phone) {
    result['Telefone Celular DDD'] = phone.ddd;
    result['Telefone Celular Número'] = phone.number;
  }

  if (!isFilled(result['Nome do Cliente Completo']) && form.name?.trim()) {
    result['Nome do Cliente Completo'] = form.name.trim().toUpperCase();
  }

  return result;
}

/** Mantém só as chaves conhecidas e valores texto (entrada vinda do site). */
export function sanitizeRegistrationData(
  input: Record<string, unknown>,
): Partial<CustomerRegistrationData> {
  const result: Partial<CustomerRegistrationData> = {};

  for (const field of CUSTOMER_REGISTRATION_FIELDS) {
    const value = input[field];

    if (typeof value === 'string') {
      result[field] = value.trim().slice(0, 500);
    }
  }

  for (const number of EXTRA_INCOME_NUMBERS) {
    for (const field of EXTRA_INCOME_FIELDS) {
      const key = extraIncomeKey(field, number);
      const value = input[key];

      if (typeof value === 'string') {
        result[key] = value.trim().slice(0, 500);
      }
    }
  }

  return result;
}

export function splitBrazilianPhone(
  value: string | undefined,
): { ddd: string; number: string } | undefined {
  let digits = onlyDigits(value);

  if (digits.length === 13 && digits.startsWith('55')) {
    digits = digits.slice(2);
  }

  if (digits.length !== 10 && digits.length !== 11) {
    return undefined;
  }

  return { ddd: digits.slice(0, 2), number: digits.slice(2) };
}

export function buildReducedName(name: string): string {
  const parts = name.trim().toUpperCase().split(/\s+/).filter(Boolean);

  if (parts.length <= 2) {
    return parts.join(' ');
  }

  const connectors = new Set(['DA', 'DE', 'DO', 'DAS', 'DOS', 'E']);
  const last = parts[parts.length - 1];
  const beforeLast = parts[parts.length - 2];
  const tail = connectors.has(beforeLast) ? `${beforeLast} ${last}` : last;
  const middleEnd = connectors.has(beforeLast) ? parts.length - 2 : parts.length - 1;
  const initials = parts
    .slice(1, middleEnd)
    .filter((part) => !connectors.has(part))
    .map((part) => part[0]);

  return [parts[0], ...initials, tail].join(' ');
}

function onlyDigits(value: string | undefined): string {
  return (value ?? '').replace(/\D/g, '');
}

/** Endereço, contato e agência: a segunda pessoa mora/atende junto, se a leitura não trouxe os dela. */
const SHARED_WITH_SECOND_PERSON: CustomerRegistrationField[] = [
  'CEP',
  'Tipo de Logradouro',
  'Endereço',
  'Número',
  'Complemento',
  'Bairro',
  'UF do Endereço',
  'Município',
  'Tipo de Imóvel',
  'Ocupação do Imóvel',
  'Mês do Comprovante de Residência',
  'Ano do Comprovante de Residência',
  'Telefone Celular DDD',
  'Telefone Celular Número',
  'E-mail',
  'Agência de Relacionamento UF',
  'Agência de Relacionamento Município',
  'Código e Nome da Agência',
];

function moneyValue(value: string | undefined): number {
  const text = (value ?? '').replace(/[^\d,.-]/g, '');
  const normalized = text.includes(',') ? text.replace(/\./g, '').replace(',', '.') : text;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Renda mensal usada para escolher o proponente principal: todas as formais (bruta ou líquida) + informal. */
export function monthlyIncome(data: Partial<CustomerRegistrationData>): number {
  const formal = [data as FormalIncome, ...readExtraIncomes(data).map(({ income }) => income)].reduce(
    (total, income) => total + (moneyValue(income['Renda Bruta']) || moneyValue(income['Renda Líquida'])),
    0,
  );
  return formal + moneyValue(data['Renda Informal Líquida Mensal']);
}

function hasIncome(data: Partial<CustomerRegistrationData>): boolean {
  return (
    readExtraIncomes(data).length > 0 ||
    [...CAIXA_FORMAL_INCOME_FIELDS, ...CAIXA_INFORMAL_INCOME_FIELDS].some((field) => isFilled(data[field]))
  );
}

/**
 * Proposta com cônjuge ou segundo proponente: o principal é quem tem a renda (ou a
 * maior renda); o outro é cadastrado depois. Cônjuges ficam ligados pelo CPF, e a
 * segunda pessoa herda endereço, contato e agência quando a leitura não trouxe os dela.
 */
export function arrangeRegistrationPeople(
  client: Partial<CustomerRegistrationData>,
  other: Partial<CustomerRegistrationData> | undefined,
): {
  principal: Partial<CustomerRegistrationData>;
  second?: { role: 'conjuge' | 'segundo_proponente'; data: Partial<CustomerRegistrationData> };
} {
  const clientCpf = onlyDigits(client['CPF do Cliente']);
  const otherCpf = onlyDigits(other?.['CPF do Cliente']);

  if (!other || !otherCpf || otherCpf === clientCpf || !isFilled(other['Nome do Cliente Completo'])) {
    return { principal: client };
  }

  const spouses =
    onlyDigits(client['CPF do Cônjuge']) === otherCpf ||
    (clientCpf !== '' && onlyDigits(other['CPF do Cônjuge']) === clientCpf) ||
    (isMarried(client) && isMarried(other));
  const swap = monthlyIncome(other) > monthlyIncome(client);
  const principal = { ...(swap ? other : client) };
  const second = { ...(swap ? client : other) };

  for (const field of SHARED_WITH_SECOND_PERSON) {
    if (!isFilled(second[field]) && isFilled(principal[field])) {
      second[field] = principal[field];
    }
  }

  // Mesmo endereço, mesmo imóvel: a leitura sem complemento chuta CASA (PROP-619).
  const home = (person: Partial<CustomerRegistrationData>) =>
    [onlyDigits(person.CEP), person['Número'], person['Complemento']].map((part) => (part ?? '').trim().toUpperCase()).join('|');
  if (isFilled(second.CEP) && home(second) === home(principal)) {
    const types = [principal['Tipo de Imóvel'], second['Tipo de Imóvel']];
    const type = types.includes(CAIXA_OPTION.apartment) ? CAIXA_OPTION.apartment : types.find(isFilled);
    if (type) {
      principal['Tipo de Imóvel'] = type;
      second['Tipo de Imóvel'] = type;
    }
  }

  if (spouses) {
    principal['CPF do Cônjuge'] = onlyDigits(second['CPF do Cliente']);
    second['CPF do Cônjuge'] = onlyDigits(principal['CPF do Cliente']);

    if (!isFilled(second['Estado Civil'])) {
      second['Estado Civil'] = principal['Estado Civil'] ?? '';
    }
  }

  if (!hasIncome(second)) {
    second['Característica da Renda'] = 'SEM RENDA';
  }

  // Cônjuge sem renda e sem profissão lida: DO LAR, que está na lista FORMAL da Caixa (PROP-619).
  if (spouses && isWithoutIncome(second) && /^(DO LAR|DONA DE CASA)?$/i.test((second['Ocupação'] ?? '').trim())) {
    second['Tipo de Ocupação'] = 'FORMAL';
    second['Ocupação'] = CAIXA_OPTION.withoutIncomeOccupation;
  }

  return { principal, second: { role: spouses ? 'conjuge' : 'segundo_proponente', data: second } };
}

export function registrationPersonLabel(role: 'conjuge' | 'segundo_proponente'): string {
  return role === 'conjuge' ? 'Cônjuge' : 'Segundo proponente';
}
