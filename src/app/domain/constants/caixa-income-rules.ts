import {
  CAIXA_FORMAL_OCCUPATIONS,
  CAIXA_INCOME_PROOF_DOCUMENTS,
  CAIXA_INFORMAL_ACTIVITIES,
} from './caixa-option-lists.js';
import type { CustomerRegistrationData } from './customer-registration-fields.constants.js';

/**
 * Regras de constatação de renda da Caixa para correspondentes CAIXA Aqui
 * (caderno de análise de risco e identificação da renda e seus anexos),
 * escritas com as nossas palavras para a leitura de documentos e para a
 * conferência antes do robô.
 */

/** Instruções de renda para a leitura de documentos (IA). */
export const INCOME_RULES_PROMPT: string[] = [
  'RENDA: identifique o tipo de comprovante e calcule a renda mensal como a Caixa manda:',
  '- Contracheque/holerite: Renda Bruta e Renda Líquida do último contracheque mensal. Se o mesmo mês vier em mais de um contracheque da mesma empresa, some. Imposto de 13º, férias e PLR não entram. Contracheque só com auxílios (alimentação, transporte, moradia, PLR, bônus) não vale como renda. Empregado doméstico: só vale contracheque do eSocial (ocupação EMPREGADO DOMESTICO).',
  '- Pró-labore de sócio/dirigente: documento CONTRACHEQUE/HOLLERITH e ocupação PROPRIETARIO DE ESTABELECIMENTO (COMERCIAL, INDUSTRIAL, DE PRESTACAO DE SERVICOS ou AGRICOLA DA PECUARIA FLORESTAL, conforme a empresa). Pró-labore de MEI ou com distribuição de lucros não vale. Acima de 8,5 salários mínimos precisa do DARF do imposto.',
  '- Quatro contracheques seguidos porque o imposto retido está ausente ou incoerente: documento HISTORICO DE CONTRACHEQUE, use o mês de MENOR renda bruta (empate: o mais recente).',
  '- Motorista/entregador de aplicativo (Uber, 99, iFood etc.): documento HISTORICO DE CONTRACHEQUE, média dos 4 últimos meses seguidos (mês zerado entra na média), fonte pagadora = CNPJ da plataforma, ocupação MOTORISTA DE VEICULOS DE TRANSPORTE DE PASSAGEIROS (ou DE CARGA para entregas de carga), data do comprovante = mês mais recente.',
  '- Extrato do FGTS: documento EXTRATO DE FGTS, renda = valor do depósito mensal × 12,5 (bruta e líquida).',
  '- INSS (aposentadoria, pensão, auxílio-doença, auxílio-acidente): documento EXTRATO DE BENEFÍCIO PREVIDENCIÁRIO, renda = valor do benefício/renda mensal sem somar 13º; fonte pagadora = a do extrato ou o CNPJ do INSS 29979036000140; ocupação APOSENTADO EXCETO FUNCIONARIO PUBLICO ou PENSIONISTA. O extrato precisa mostrar a espécie do benefício.',
  '- Benefícios que NÃO valem como renda: BPC/LOAS (amparo assistencial ao idoso ou à pessoa com deficiência), Bolsa Família/Auxílio Brasil, auxílio emergencial, benefício emergencial (BEm), seguro-desemprego e qualquer renda de menor de idade sem autorização judicial.',
  '- Extrato de conta salário/aposentadoria na Caixa: documento EXTRATO DE CONTA SALÁRIO/APOSENTADORIA, com 6 meses seguidos de crédito de salário: descarte o maior e o menor e use a média dos 4 restantes (bruta = líquida); fonte pagadora = CNPJ do empregador.',
  '- Aluguel recebido: documento CONTRATO DE ALUGUEL, renda = o MENOR valor entre o do contrato e a média dos 4 últimos recibos; tipo de fonte FÍSICA, fonte pagadora = CPF do próprio cliente (locador); ocupação PROPRIETARIO DE IMOVEL, RECEBENDO RENDIMENTO DE ALUGUEL.',
  '- Aplicação financeira/poupança: documento EXTRATO APLICAÇÃO FINANCEIRA / POUPANÇA, renda = rendimento bruto do mês; fonte pagadora = CPF do cliente; ocupação CAPITALISTA RECEBENDO RENDIMENTO DE APLICACAO DE CAPITAL EM ATIVOS FINANCEIROS.',
  '- Declaração de imposto de renda: documento DECLARAÇÃO DE IMPOSTO DE RENDA, renda = rendimento anual do último ano-calendário ÷ 12 (cada fonte pagadora separada; use a de maior valor nos campos de renda). Trabalho não assalariado/autônomo: rendimentos de pessoa física menos livro caixa. 13º, PLR, rendimentos acumulados, doações, heranças, indenizações e ganhos de capital não contam. Data do comprovante = mês da entrega (recibo).',
  '- Notas fiscais de produtor rural: documento NOTAS FISCAIS DE VENDAS (ATIVIDADE RURAL), renda = 30% da média mensal das vendas dos últimos 12 meses.',
  '- Data do Comprovante de Renda = mês/ano de referência do documento (MM/AAAA). Nunca troque pela data de hoje nem por outro mês.',
  `- Documento de Comprovante de Renda: use exatamente uma destas opções: ${CAIXA_INCOME_PROOF_DOCUMENTS.join('; ')}.`,
  `- Ocupação e Ocupação da Renda Formal: use exatamente uma destas opções da Caixa (escolha a que melhor descreve o cargo/atividade): ${CAIXA_FORMAL_OCCUPATIONS.join('; ')}.`,
  `- Atividade da Renda Informal (renda sem comprovante, de quem não tem ocupação formal): use exatamente uma destas opções: ${CAIXA_INFORMAL_ACTIVITIES.join('; ')}.`,
  '- Alertas da Renda: escreva aqui, em uma frase curta cada, qualquer problema que impeça usar a renda pela regra da Caixa (ex.: "benefício BPC/LOAS não é aceito como renda", "contracheque só com auxílios", "pró-labore de MEI não é aceito", "falta a espécie do benefício no extrato", "extrato com menos de 6 créditos de salário"). Se estiver tudo certo, deixe vazio.',
];

/** Mês/ano (MM/AAAA) de um texto como "11/2026", "11/26" ou "15/11/2026". */
export function parseProofMonth(value: string | undefined): { month: number; year: number } | null {
  const match = (value ?? '').trim().match(/^(?:\d{1,2}\/)?(\d{1,2})\/(\d{2}|\d{4})$/);
  if (!match) return null;
  const month = Number(match[1]);
  const year = match[2].length === 2 ? 2000 + Number(match[2]) : Number(match[2]);
  if (month < 1 || month > 12) return null;
  return { month, year };
}

/** A Caixa aceita comprovante do mês corrente até 2 meses antes. */
export function proofMonthIsValid(value: string | undefined, today = new Date()): boolean {
  const parsed = parseProofMonth(value);
  if (!parsed) return false;
  const diff = (today.getFullYear() - parsed.year) * 12 + (today.getMonth() + 1 - parsed.month);
  return diff >= 0 && diff <= 2;
}

const plain = (text: string) =>
  text.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();

const FORMAL_SET = new Set(CAIXA_FORMAL_OCCUPATIONS.map(plain));
const INFORMAL_SET = new Set(CAIXA_INFORMAL_ACTIVITIES.map(plain));

const filled = (value: string | undefined) => Boolean(value && value.trim());

/**
 * O que, pela norma da Caixa, impede mandar a renda como está para o robô.
 * Cada item aparece no site como um dado a conferir.
 */
export function findIncomeIssues(
  data: Partial<CustomerRegistrationData>,
  today = new Date(),
): string[] {
  const issues: string[] = [];
  const alert = data['Alertas da Renda']?.trim();

  if (alert) {
    issues.push(`Renda: ${alert}`);
  }

  const hasFormal = filled(data['Renda Bruta']) || filled(data['Renda Líquida']);

  if (hasFormal) {
    const proofDate = data['Data do Comprovante de Renda'];

    if (!filled(proofDate)) {
      issues.push('Data do Comprovante de Renda (mês/ano do documento)');
    } else if (!proofMonthIsValid(proofDate, today)) {
      issues.push(
        `Comprovante de renda de ${proofDate?.trim()}: a Caixa só aceita até 2 meses antes do mês atual (peça um comprovante atual)`,
      );
    }

    const occupation = data['Ocupação da Renda Formal'];
    if (filled(occupation) && !FORMAL_SET.has(plain(occupation ?? ''))) {
      issues.push(`Ocupação da Renda Formal "${occupation?.trim()}" não está na lista da Caixa`);
    }
  }

  const activity = data['Atividade da Renda Informal'];
  if (filled(activity) && !INFORMAL_SET.has(plain(activity ?? ''))) {
    issues.push(`Atividade da Renda Informal "${activity?.trim()}" não está na lista da Caixa`);
  }

  return issues;
}
