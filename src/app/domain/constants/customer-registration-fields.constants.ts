export const CUSTOMER_REGISTRATION_FIELDS = [
  'CPF do Cliente',
  'Nome do Cliente Completo',
  'Declaração de Propósitos',
  'Movimentação de Conta de Depósito/Poupança',
  'Empréstimos/Financiamentos',
  'Financiamento Habitacional',
  'Investimentos',
  'Cartão de Crédito',
  'Seguros/Previdência Privada/Capitalização/Consórcios',
  'Operações Internacionais/Câmbio',
  'Nome do Cliente Reduzido',
  'Data de Nascimento',
  'Sexo',
  'Nacionalidade',
  'Naturalidade UF',
  'Naturalidade Município',
  'Nome do Pai',
  'Nome da Mãe',
  'Grau de Instrução',
  'PIS/NIS',
  'Tipo de Documento de Identificação',
  'Número da Carteira Nacional de Habilitação',
  'Órgão Emissor',
  'UF do Documento',
  'Data da 1ª Habilitação',
  'Data de Emissão',
  'Data Fim Validade',
  'Estado Civil',
  'Tipo de Ocupação',
  'Ocupação',
  'CPF do Cônjuge',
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
  'Característica da Renda',
  'Tipo de Fonte',
  'CPF/CNPJ da Fonte Pagadora',
  'Nome da Fonte Pagadora',
  'Ocupação da Renda Formal',
  'Data de Admissão',
  'Renda Bruta',
  'Renda Líquida',
  'Documento de Comprovante de Renda',
  'Data do Comprovante de Renda',
  'Alertas da Renda',
  'Atividade da Renda Informal',
  'Data de Início da Renda Informal',
  'Renda Informal Líquida Mensal',
  'Número de Dependentes',
  'Despesa Mensal com Aluguel',
  'Despesa Mensal com Condomínio',
  'Despesa Mensal com Pensão Alimentícia',
  'Agência de Relacionamento UF',
  'Agência de Relacionamento Município',
  'Código e Nome da Agência',
  // Escrito pela Effectus (não pela leitura): o que conferir antes de mandar ao robô.
  'Alertas do Cadastro',
] as const;

/** Campos de cada renda formal além da principal (ver caixa-extra-incomes.ts). */
export const EXTRA_INCOME_FIELDS = [
  'Tipo de Fonte',
  'CPF/CNPJ da Fonte Pagadora',
  'Nome da Fonte Pagadora',
  'Ocupação da Renda Formal',
  'Data de Admissão',
  'Renda Bruta',
  'Renda Líquida',
  'Documento de Comprovante de Renda',
  'Data do Comprovante de Renda',
] as const;

/** Até 5 rendas formais por pessoa: a principal e estas. */
export const EXTRA_INCOME_NUMBERS = [2, 3, 4, 5] as const;

export type ExtraIncomeField = (typeof EXTRA_INCOME_FIELDS)[number];
export type ExtraIncomeNumber = (typeof EXTRA_INCOME_NUMBERS)[number];

export type CustomerRegistrationField =
  (typeof CUSTOMER_REGISTRATION_FIELDS)[number];

export type CustomerRegistrationData = Record<CustomerRegistrationField, string> &
  Partial<Record<`${ExtraIncomeField} (${ExtraIncomeNumber}ª renda)`, string>>;

export function emptyCustomerRegistrationData(): CustomerRegistrationData {
  return CUSTOMER_REGISTRATION_FIELDS.reduce((data, field) => {
    data[field] = '';
    return data;
  }, {} as CustomerRegistrationData);
}

/**
 * PIS/PASEP/NIS/NIT válido (11 dígitos com dígito verificador). Evita mandar
 * para a Caixa o número ou a série da carteira de trabalho no lugar do PIS.
 */
export function isValidPis(value: string | undefined): boolean {
  const digits = (value ?? '').replace(/\D/g, '');

  if (digits.length !== 11 || /^(\d)\1{10}$/.test(digits)) {
    return false;
  }

  const weights = [3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const sum = weights.reduce((total, weight, index) => total + weight * Number(digits[index]), 0);
  const rest = 11 - (sum % 11);
  return (rest >= 10 ? 0 : rest) === Number(digits[10]);
}
