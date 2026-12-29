import type { CustomerRegistrationData } from './customer-registration-fields.constants.js';
import { readAppStatement } from './caixa-app-driver-income.js';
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
  | 'imovel'
  | 'fgts'
  | 'fatura_cartao'
  | 'comprovante_transferencia'
  | 'outro';

/**
 * Versão das regras abaixo. Mudou a regra: os tipos guardados com versão
 * antiga são refeitos uma vez (ex.: a matrícula que virou "identidade").
 */
export const DOCUMENT_KINDS_VERSION = '5';
export const DOCUMENT_KINDS_VERSION_KEY = '__versao';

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
    pattern: /declaracao de ajuste anual|imposto sobre a renda (da )?pessoa fisica|\birpf\b|recibo de entrega da declaracao|comprovante de rendimentos|informe de rendimentos|declaracao (de )?(imposto de renda|ir)\b/,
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
    kind: 'comprovante_residencia',
    pattern:
      /comprovante de (residencia|endereco)|conta de (energia|luz|agua|telefone|internet|gas|consumo)|energia eletrica|\benel\b|\bcagece\b|\bcoelce\b|neoenergia|equatorial|energisa|\bcemig\b|\bcopel\b|\bcpfl\b|\bcelpe\b|\bcoelba\b|\bcosern\b|\bcompesa\b|\bembasa\b|\bsabesp\b|\bcaern\b|\bcagepa\b|\bcasal\b|\bdeso\b|\bsaae\b|fatura de energia|\bkwh\b|unidade consumidora|codigo de instalacao|consumo faturado|leitura (atual|anterior)|fornecimento de (energia|agua)|taxa de condominio|boleto de condominio/,
  },
  // Documentos do imóvel: a matrícula fala em "Registro Geral (de Imóveis)", que parecia RG.
  {
    kind: 'imovel',
    pattern: /^matricula|matricula atualizada|matricula do imovel|registro (geral )?de imoveis|onus reais|inteiro teor/,
  },
  { kind: 'fgts', pattern: /extrato (do |de )?fgts|^fgts|fundo de garantia do tempo de servico/ },
  { kind: 'fatura_cartao', pattern: /^fatura|pagamento minimo|total desta fatura|vencimento da fatura/ },
  {
    kind: 'comprovante_transferencia',
    pattern: /comprovante (de )?(pix|transferencia)|^comprovante ?\d|pix (enviado|recebido)|transferencia (realizada|enviada)/,
  },
  {
    kind: 'identidade',
    pattern:
      /carteira nacional de habilitacao|\bcnh\b|habilitacao|carteira de identidade|registro geral|\brg\b|documento de identidade|identidade civil|\bcin\b|instituto de identificacao|secretaria (da )?seguranca publica|permissao para dirigir/,
  },
  { kind: 'extrato_bancario', pattern: /extrato|saldo anterior|saldo do dia|saldo disponivel|lancamentos/ },
];

/** Palavras de nome de arquivo que só aparecem em comprovante de endereço. */
const RESIDENCE_NAME = /endereco|residencia\b|\bluz\b|\bagua\b|\benergia\b|condominio|\b(vivo|claro|tim|oi)\b(?! ?\d)/;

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

  // Extrato de ganhos de aplicativo: o rodapé fala em "declaração de imposto de renda" (PROP-622).
  if (readAppStatement({ originalName: filename, text })) {
    return 'contracheque';
  }

  // Nome que só pode ser conta de endereço ("endereco.jpg", "luz.pdf", "conta agua").
  if (RESIDENCE_NAME.test(name)) {
    return 'comprovante_residencia';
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
