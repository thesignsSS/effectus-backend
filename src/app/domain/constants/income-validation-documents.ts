import type { CustomerRegistrationData } from './customer-registration-fields.constants.js';
import {
  CAIXA_FORMAL_INCOME_FIELDS,
  CAIXA_INFORMAL_INCOME_FIELDS,
  isFilled,
  isWithoutIncome,
} from './caixa-registration-rules.js';

/** Tipo de cada documento da proposta, para a validação de renda pôr no lugar certo. */
export type IncomeDocumentKind =
  | 'ficha_cadastro'
  | 'simulacao'
  | 'identidade'
  | 'contracheque'
  | 'imposto_renda'
  | 'darf'
  | 'beneficio_inss'
  | 'extrato_bancario'
  | 'pj'
  | 'conselho_classe'
  | 'comprovante_residencia'
  | 'certidao'
  | 'outro';

export type IncomeValidationType = 'Renda formal' | 'Renda informal' | 'Renda mista';

/** Nome que o robô dá à ficha cadastro que ele guarda na proposta. */
export const CAIXA_REGISTRATION_FORM_FILENAME_PREFIX = 'Ficha cadastro CAIXA';

function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[_\-.]+/g, ' ')
    .replace(/\s+/g, ' ');
}

/**
 * Regras na ordem: as mais específicas primeiro (a declaração de IR fala de
 * "rendimentos" e "pessoa física"; o extrato fala de "saldo").
 */
const RULES: Array<{ kind: IncomeDocumentKind; pattern: RegExp }> = [
  { kind: 'ficha_cadastro', pattern: /ficha (de )?cadastr|imprimir formulario|assinatura do correspondente/ },
  // Espelho da proposta: traz os mesmos valores da simulação (imóvel, entrada, financiado, prestação).
  { kind: 'simulacao', pattern: /simulacao|simulador|sistema de amortizacao|prestacao inicial|espelho/ },
  {
    kind: 'imposto_renda',
    pattern: /declaracao de ajuste anual|imposto sobre a renda (da )?pessoa fisica|\birpf\b|recibo de entrega da declaracao|declaracao (de )?(imposto de renda|ir)\b/,
  },
  { kind: 'darf', pattern: /\bdarf\b|documento de arrecadacao de receitas federais/ },
  {
    kind: 'contracheque',
    pattern:
      /contracheque|contra cheque|holerite|demonstrativo de pagamento|recibo de pagamento( de salario)?|folha de pagamento|demonstrativo de rendimentos|total de vencimentos|total de proventos|liquido a receber|vencimentos e descontos|salario base/,
  },
  {
    kind: 'beneficio_inss',
    pattern: /extrato de pagamento de beneficio|historico de creditos?|\binss\b|meu inss|aposentadoria|pensao por morte/,
  },
  {
    kind: 'pj',
    pattern: /contrato social|alteracao contratual|\bpgdas\b|simples nacional|\becf\b|\birpj\b|requerimento de empresario|certificado da condicao de microempreendedor|\bccmei\b/,
  },
  { kind: 'conselho_classe', pattern: /\b(crea|crm|oab|crc|coren|cro|crp|cau)\b|conselho regional|conselho federal/ },
  { kind: 'certidao', pattern: /certidao de (nascimento|casamento)/ },
  {
    kind: 'identidade',
    pattern: /carteira nacional de habilitacao|\bcnh\b|carteira de identidade|registro geral|\brg\b|documento de identidade|identidade civil/,
  },
  {
    kind: 'comprovante_residencia',
    pattern: /comprovante de (residencia|endereco)|conta de (energia|luz|agua)|\benel\b|\bcagece\b|\bcoelce\b|fatura de energia/,
  },
  { kind: 'extrato_bancario', pattern: /extrato|saldo anterior|saldo do dia|saldo disponivel|lancamentos/ },
];

/**
 * Tipo do documento pelo nome do arquivo e pelo texto lido. O nome manda
 * (o corretor costuma nomear "RG", "extrato"...); sem pista no nome, vale o
 * texto. Sem pista nenhuma: "outro" (fica para o usuário escolher).
 */
export function classifyIncomeDocument(filename: string, text = ''): IncomeDocumentKind {
  const name = normalize(filename);

  if (name.startsWith(normalize(CAIXA_REGISTRATION_FORM_FILENAME_PREFIX))) {
    return 'ficha_cadastro';
  }

  const byName = RULES.find((rule) => rule.pattern.test(name));

  if (byName) {
    return byName.kind;
  }

  // Só o começo do texto: é onde ficam os títulos do documento.
  const head = normalize(text.slice(0, 3000));
  return RULES.find((rule) => rule.pattern.test(head))?.kind ?? 'outro';
}

/**
 * Formal, informal ou mista, pelo que a leitura achou no cadastro de cada
 * pessoa da proposta. Null quando ninguém tem renda lida (ou é "sem renda").
 */
export function incomeValidationTypeOf(people: Array<Partial<CustomerRegistrationData>>): IncomeValidationType | null {
  let formal = false;
  let informal = false;

  for (const data of people) {
    if (isWithoutIncome(data)) {
      continue;
    }

    formal ||= CAIXA_FORMAL_INCOME_FIELDS.some((field) => field !== 'Característica da Renda' && isFilled(data[field]));
    informal ||= CAIXA_INFORMAL_INCOME_FIELDS.some((field) => isFilled(data[field]));
  }

  if (formal && informal) return 'Renda mista';
  if (formal) return 'Renda formal';
  if (informal) return 'Renda informal';
  return null;
}
