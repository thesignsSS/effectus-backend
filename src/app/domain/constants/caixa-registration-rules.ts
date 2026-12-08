import {
  CUSTOMER_REGISTRATION_FIELDS,
  CustomerRegistrationData,
  CustomerRegistrationField,
  emptyCustomerRegistrationData,
} from './customer-registration-fields.constants.js';

/**
 * Regras do cadastro de cliente no CAIXA Aqui
 * (Serviços ao Cliente → Negócios → Cadastro de Clientes).
 *
 * O robô só recebe um pedido quando `findMissingCaixaFields` volta vazio.
 * A lista segue as telas do formulário; se a Caixa recusar algum campo que
 * não está aqui, o robô devolve `needs_review` com o print da tela.
 */
const ALWAYS_REQUIRED: CustomerRegistrationField[] = [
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

const CNH_REQUIRED: CustomerRegistrationField[] = [
  'Data da 1ª Habilitação',
  'Data Fim Validade',
];

const FORMAL_INCOME_FIELDS: CustomerRegistrationField[] = [
  'Característica da Renda',
  'Tipo de Fonte',
  'CPF/CNPJ da Fonte Pagadora',
  'Data de Admissão',
  'Renda Bruta',
  'Renda Líquida',
];

const INFORMAL_INCOME_FIELDS: CustomerRegistrationField[] = [
  'Atividade da Renda Informal',
  'Data de Início da Renda Informal',
  'Renda Informal Líquida Mensal',
];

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
  const missing: string[] = ALWAYS_REQUIRED.filter((field) => !isFilled(data[field]));

  if (isCnh(data)) {
    missing.push(...CNH_REQUIRED.filter((field) => !isFilled(data[field])));
  }

  if (isMarried(data) && !isFilled(data['CPF do Cônjuge'])) {
    missing.push('CPF do Cônjuge');
  }

  if (/CASAD/i.test(data['Estado Civil'] ?? '') && !/COMUNH|SEPARA|PARTICIPA/i.test(data['Estado Civil'] ?? '')) {
    missing.push(MISSING_MARITAL_REGIME_LABEL);
  }

  const hasFormal = FORMAL_INCOME_FIELDS.some((field) => isFilled(data[field]));
  const hasInformal = INFORMAL_INCOME_FIELDS.some((field) => isFilled(data[field]));

  if (!hasFormal && !hasInformal) {
    missing.push(MISSING_INCOME_LABEL);
  }

  if (hasFormal) {
    missing.push(...FORMAL_INCOME_FIELDS.filter((field) => !isFilled(data[field])));
  }

  if (hasInformal) {
    missing.push(...INFORMAL_INCOME_FIELDS.filter((field) => !isFilled(data[field])));
  }

  return missing;
}

export interface CaixaRegistrationDefaults {
  agencyUf?: string;
  agencyCity?: string;
  agencyCode?: string;
}

/**
 * Completa o que a Caixa pede mas que não vem dos documentos.
 * Só preenche campos vazios: o que foi lido ou editado pelo admin prevalece.
 */
export function applyCaixaDefaults(
  data: Partial<CustomerRegistrationData>,
  defaults: CaixaRegistrationDefaults,
): CustomerRegistrationData {
  const result = { ...emptyCustomerRegistrationData(), ...data };
  const setIfEmpty = (field: CustomerRegistrationField, value: string | undefined) => {
    if (!isFilled(result[field]) && value) {
      result[field] = value;
    }
  };

  // Declaração de propósitos de quem vai financiar imóvel.
  setIfEmpty('Movimentação de Conta de Depósito/Poupança', 'SIM');
  setIfEmpty('Empréstimos/Financiamentos', 'SIM');
  setIfEmpty('Financiamento Habitacional', 'SIM');
  setIfEmpty('Investimentos', 'NÃO');
  setIfEmpty('Cartão de Crédito', 'NÃO');
  setIfEmpty('Seguros/Previdência Privada/Capitalização/Consórcios', 'NÃO');
  setIfEmpty('Operações Internacionais/Câmbio', 'NÃO');

  setIfEmpty('Número de Dependentes', '0');
  setIfEmpty('Despesa Mensal com Aluguel', '0,00');
  setIfEmpty('Despesa Mensal com Condomínio', '0,00');
  setIfEmpty('Despesa Mensal com Pensão Alimentícia', '0,00');

  setIfEmpty('Agência de Relacionamento UF', defaults.agencyUf?.toUpperCase());
  setIfEmpty('Agência de Relacionamento Município', defaults.agencyCity?.toUpperCase());
  setIfEmpty('Código e Nome da Agência', defaults.agencyCode?.toUpperCase());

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
