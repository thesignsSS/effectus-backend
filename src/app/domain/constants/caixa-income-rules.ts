import {
  CAIXA_FORMAL_OCCUPATIONS,
  CAIXA_INCOME_PROOF_DOCUMENTS,
  CAIXA_INFORMAL_ACTIVITIES,
} from './caixa-option-lists.js';
import type { CustomerRegistrationData } from './customer-registration-fields.constants.js';
import { EXTRA_INCOME_FIELDS, EXTRA_INCOME_NUMBERS } from './customer-registration-fields.constants.js';
import { EXTRA_INCOMES_READING_KEY, readExtraIncomes, repeatedIncomeIssues, writeExtraIncomes } from './caixa-extra-incomes.js';

/**
 * Regras de constatação de renda da Caixa para correspondentes CAIXA Aqui
 * (caderno de análise de risco e identificação da renda e seus anexos),
 * escritas com as nossas palavras para a leitura de documentos e para a
 * conferência antes do robô.
 */

/** Declaração de imposto de renda (DIRPF): como achar a renda mensal. */
const IR_RULES_PROMPT: string[] = [
  `- Declaração de imposto de renda: documento DECLARAÇÃO DE IMPOSTO DE RENDA. Vale a declaração do último ano-calendário com o recibo de entrega (enquanto a Receita ainda recebe a do ano, a do ano anterior vale até o fim do prazo). Toda renda anual achada abaixo é dividida por 12 e vai igual em Renda Bruta e Renda Líquida. Só contam rendimentos do próprio ano-calendário e que continuam (renda que parou no ano não entra). Cada fonte pagadora é uma renda separada (some só o que for da mesma fonte e mesma ocupação); a de maior valor vai nos campos principais e as outras aceitas em ${EXTRA_INCOMES_READING_KEY}`,
  '  · Salário/pró-labore: "Rendimentos tributáveis recebidos de pessoa jurídica pelo titular", valor de cada fonte (CNPJ e nome da fonte pagadora).',
  '  · Autônomo/profissional liberal: total de "Rendimentos tributáveis recebidos de pessoa física e do exterior pelo titular" (trabalho não assalariado, aluguéis e exterior; o item "Outros" não conta), tipo de fonte FÍSICA e fonte pagadora = CPF do cliente. Aluguéis dessa aba vão na ocupação PROPRIETARIO DE IMOVEL, RECEBENDO RENDIMENTO DE ALUGUEL.',
  '  · Livro caixa: tire as deduções de livro caixa dos rendimentos de pessoa física. Se o livro caixa for maior, o que sobrar dele sai das fontes pessoa jurídica, começando pela de maior valor e seguindo para a próxima; a renda que sobra fica no CNPJ da primeira fonte usada (as fontes não tocadas continuam com seus valores).',
  '  · Atividade rural: quadro "Apuração do resultado". Renda Bruta = "Limite de 20% sobre a receita bruta total" ÷ 12 e Renda Líquida = "Resultado tributável" ÷ 12 quando o resultado for positivo e menor que o limite; resultado zerado ou igual ao limite: as duas = limite ÷ 12; resultado maior que o limite: as duas = resultado ÷ 12. Fonte pagadora = CPF do cliente, ocupação PROPRIETARIO DE ESTABELECIMENTO AGRICOLA DA PECUARIA FLORESTAL.',
  '  · Lucros e dividendos (rendimentos isentos): ocupação PROPRIETARIO DE ESTABELECIMENTO (conforme a empresa), fonte pagadora = CNPJ da empresa que pagou. Juros sobre capital próprio também valem, no CNPJ da fonte.',
  '  · Pensão alimentícia (rendimentos isentos): só vale com sentença judicial; ocupação PENSIONISTA, fonte pagadora = CPF do cliente. Pensão de alimentado menor de idade ou incapaz não vale sem autorização judicial.',
  '  · Também valem: rendimento isento de sócio de ME/EPP do Simples (fora pró-labore, aluguel e serviços); parcela isenta de aposentadoria de quem tem 65 anos ou mais; aposentadoria/pensão por moléstia grave ou acidente em serviço; até 90% do transporte de carga ou com trator/máquinas; até 40% do transporte de passageiros; bolsas de estudo e pesquisa caracterizadas como doação; 75% do salário em moeda estrangeira de servidor no exterior. Sem CNPJ da fonte, use o CPF do cliente.',
  '  · NÃO contam: 13º, PLR, rendimentos recebidos acumuladamente, rendimentos com exigibilidade suspensa, rendimentos de aplicações financeiras, poupança, LCI/LCA/CRI/CRA, ganhos em bolsa, ouro ou moeda, ganho de capital, doações, heranças, partilhas, indenizações (rescisão, PDV, FGTS, acidente), seguros e pecúlios, restituição de imposto, parcela isenta da atividade rural, bonificações em ações e qualquer item "Outros".',
  '  · Declaração conjunta: renda do cônjuge ou de dependente não é renda do titular (use só a do titular; o cônjuge que for proponente usa a sua).',
  '  · Data do Comprovante de Renda = mês/ano da entrega da declaração ORIGINAL (recibo de entrega ou rodapé).',
  '  · Data de Admissão: a declaração não traz. Sócio: data de abertura da empresa no cartão CNPJ ou contrato social, se anexado. Autônomo: quando o corretor disser que o cliente começou a trabalhar nisso. Sem isso, deixe vazia; nunca use a data da declaração nem o ano-calendário.',
  '  · Escreva em Alertas da Renda quando: a declaração original foi entregue mais de 30 dias depois do prazo da Receita ("declaração entregue fora do prazo não é aceita"); veio retificadora sem a original e as anteriores ("falta a declaração original para comparar com a retificadora"); a declaração não é do último ano-calendário; falta o recibo de entrega; renda de MEI acima do que a Receita permite ou declarada de forma diferente da regra do MEI ("renda de MEI em desacordo com a Receita"); pensão alimentícia sem sentença judicial.',
];

/** Instruções de renda para a leitura de documentos (IA). */
export const INCOME_RULES_PROMPT: string[] = [
  'RENDA: identifique o tipo de comprovante e calcule a renda mensal como a Caixa manda:',
  `- Mais de uma renda formal da MESMA pessoa (ex.: contracheques de empresas diferentes): cada fonte pagadora é uma renda separada, NUNCA some nem misture dados de fontes diferentes. A de maior Renda Bruta vai nos campos principais, todos do mesmo comprovante. As outras vão em "${EXTRA_INCOMES_READING_KEY}": uma lista de até ${EXTRA_INCOME_NUMBERS.length} objetos, cada um com as chaves ${EXTRA_INCOME_FIELDS.join('; ')}, com as mesmas regras dos campos principais. Mesma fonte pagadora com ocupações diferentes também vai separada. Não repita ali a renda principal, nem outro mês do mesmo emprego, nem outro comprovante da mesma renda (ex.: contracheque e declaração de IR da mesma empresa). Só rendas da pessoa cliente: renda do cônjuge ou de outro proponente nunca entra. Com uma renda só, devolva a lista vazia.`,
  '- Contracheque/holerite: Renda Bruta e Renda Líquida do último contracheque mensal. Se o mesmo mês vier em mais de um contracheque da mesma empresa, some. Imposto de 13º, férias e PLR não entram. Contracheque só com auxílios (alimentação, transporte, moradia, PLR, bônus) não vale como renda. Empregado doméstico: só vale contracheque do eSocial (ocupação EMPREGADO DOMESTICO).',
  '- Pró-labore de sócio/dirigente: documento CONTRACHEQUE/HOLLERITH e ocupação PROPRIETARIO DE ESTABELECIMENTO (COMERCIAL, INDUSTRIAL, DE PRESTACAO DE SERVICOS ou AGRICOLA DA PECUARIA FLORESTAL, conforme a empresa). Pró-labore de MEI ou com distribuição de lucros não vale. Acima de 8,5 salários mínimos precisa do DARF do imposto.',
  '- Quatro contracheques seguidos porque o imposto retido está ausente ou incoerente: documento HISTORICO DE CONTRACHEQUE, use o mês de MENOR renda bruta (empate: o mais recente).',
  '- Motorista/entregador de aplicativo (Uber, 99, iFood etc.): documento HISTORICO DE CONTRACHEQUE, média dos 4 últimos meses seguidos (mês zerado entra na média; corte na 2ª casa decimal, sem arredondar para cima), fonte pagadora = CNPJ da plataforma, ocupação MOTORISTA DE VEICULOS DE TRANSPORTE DE PASSAGEIROS (ou DE CARGA para entregas de carga), data do comprovante = mês mais recente. É SEMPRE renda formal, mesmo que o corretor escreva "informal" ou diga um valor: não preencha a renda informal com ela. Data de Admissão = quando começou no aplicativo, só se o corretor ou o cliente informou; nunca use a data de outro emprego, da carteira de trabalho nem da CNH.',
  '- Extrato do FGTS: documento EXTRATO DE FGTS, renda = valor do depósito mensal × 12,5 (bruta e líquida).',
  '- INSS (aposentadoria, pensão, auxílio-doença, auxílio-acidente): documento EXTRATO DE BENEFÍCIO PREVIDENCIÁRIO, renda = valor do benefício/renda mensal sem somar 13º; fonte pagadora = a do extrato ou o CNPJ do INSS 29979036000140; ocupação APOSENTADO EXCETO FUNCIONARIO PUBLICO ou PENSIONISTA. O extrato precisa mostrar a espécie do benefício.',
  '- Benefícios que NÃO valem como renda: BPC/LOAS (amparo assistencial ao idoso ou à pessoa com deficiência), Bolsa Família/Auxílio Brasil, auxílio emergencial, benefício emergencial (BEm), seguro-desemprego e qualquer renda de menor de idade sem autorização judicial.',
  '- Extrato de conta salário/aposentadoria na Caixa: documento EXTRATO DE CONTA SALÁRIO/APOSENTADORIA, com 6 meses seguidos de crédito de salário: descarte o maior e o menor e use a média dos 4 restantes (bruta = líquida); fonte pagadora = CNPJ do empregador.',
  '- Aluguel recebido: documento CONTRATO DE ALUGUEL, renda = o MENOR valor entre o do contrato e a média dos 4 últimos recibos; tipo de fonte FÍSICA, fonte pagadora = CPF do próprio cliente (locador); ocupação PROPRIETARIO DE IMOVEL, RECEBENDO RENDIMENTO DE ALUGUEL.',
  '- Aplicação financeira/poupança: documento EXTRATO APLICAÇÃO FINANCEIRA / POUPANÇA, renda = rendimento bruto do mês; fonte pagadora = CPF do cliente; ocupação CAPITALISTA RECEBENDO RENDIMENTO DE APLICACAO DE CAPITAL EM ATIVOS FINANCEIROS.',
  ...IR_RULES_PROMPT,
  '- Notas fiscais de produtor rural: documento NOTAS FISCAIS DE VENDAS (ATIVIDADE RURAL), renda = 30% da média mensal das vendas dos últimos 12 meses.',
  '- Data do Comprovante de Renda = mês/ano de referência do documento (MM/AAAA). Nunca troque pela data de hoje nem por outro mês. Prazo da Caixa: até 2 meses antes do mês atual; notas fiscais rurais até 12 meses; declaração de IR = mês da entrega da declaração do último ano-calendário. Aluguel: mês do recibo mais recente.',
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

/**
 * Por que a data do comprovante não vale pela norma da Caixa (null = vale).
 * - Declaração de IR: a data é o mês de entrega da original. Vale a do último
 *   ano-calendário (entregue neste ano) e, até o fim do prazo da Receita (maio),
 *   a entregue no ano anterior. Entregue depois de junho (prazo + 30 dias) não vale.
 * - Notas fiscais rurais: até 12 meses antes do mês atual.
 * - Demais comprovantes: do mês atual até 2 meses antes.
 */
export function proofDateProblem(
  value: string | undefined,
  document: string | undefined,
  today = new Date(),
): string | null {
  const parsed = parseProofMonth(value);
  const shown = (value ?? '').trim();
  const kind = proofKind(document);

  if (!parsed) {
    return `Data do Comprovante de Renda "${shown}" não é um mês/ano (MM/AAAA)`;
  }

  const year = today.getFullYear();
  const month = today.getMonth() + 1;
  const monthsAgo = (year - parsed.year) * 12 + (month - parsed.month);

  if (monthsAgo < 0) {
    return `Data do Comprovante de Renda ${shown} está no futuro`;
  }

  if (kind === 'ir') {
    if (parsed.month > 6) {
      return `Declaração de imposto de renda entregue em ${shown}: entregue mais de 30 dias depois do prazo da Receita não é aceita`;
    }
    const current = parsed.year === year || (parsed.year === year - 1 && month <= 5);
    return current
      ? null
      : `Declaração de imposto de renda entregue em ${shown}: a Caixa só aceita a do último ano-calendário (peça a declaração mais recente)`;
  }

  if (kind === 'rural') {
    return monthsAgo <= 12
      ? null
      : `Notas fiscais rurais de ${shown}: a Caixa só aceita notas dos últimos 12 meses`;
  }

  return monthsAgo <= 2
    ? null
    : `Comprovante de renda de ${shown}: a Caixa só aceita até 2 meses antes do mês atual (peça um comprovante atual)`;
}

/** A data do comprovante vale pela norma da Caixa para esse documento? */
export function proofMonthIsValid(
  value: string | undefined,
  today = new Date(),
  document?: string,
): boolean {
  return proofDateProblem(value, document, today) === null;
}

function proofKind(document: string | undefined): 'ir' | 'rural' | 'other' {
  const doc = plain(document ?? '');
  if (doc.includes('IMPOSTO DE RENDA')) return 'ir';
  if (doc.includes('ATIVIDADE RURAL')) return 'rural';
  return 'other';
}

const plain = (text: string) =>
  text.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();

export function isIncomeTaxProof(data: Partial<CustomerRegistrationData>): boolean {
  return proofKind(data['Documento de Comprovante de Renda']) === 'ir';
}

/**
 * Regra do escritório (PROP-621): com declaração de IR, a Data do Comprovante de
 * Renda é sempre o mês do cadastro. A leitura traz o mês da entrega: confere o prazo
 * com ele (o problema vai para os Alertas da Renda) e troca pelo mês atual.
 */
export function applyIncomeTaxProofDate(
  data: Partial<CustomerRegistrationData>,
  today = new Date(),
): Partial<CustomerRegistrationData> {
  const alerts = (data['Alertas da Renda'] ?? '').trim();
  const problems: string[] = [];
  const month = today
    .toLocaleDateString('pt-BR', { month: '2-digit', year: 'numeric', timeZone: 'America/Fortaleza' })
    .replace(/\D/, '/');

  const fix = <T extends Partial<CustomerRegistrationData>>(income: T): T => {
    if (!isIncomeTaxProof(income)) return income;
    const delivered = income['Data do Comprovante de Renda'];
    // Retificadora sem a original: a data lida é a da retificadora, não diz se a original atrasou.
    if (filled(delivered) && !/RETIFICADORA/.test(plain(alerts))) {
      const problem = proofDateProblem(delivered, income['Documento de Comprovante de Renda'], today);
      if (problem && !problems.includes(problem)) problems.push(problem);
    }
    return { ...income, 'Data do Comprovante de Renda': month };
  };

  const result = writeExtraIncomes(fix(data), readExtraIncomes(data).map(({ income }) => fix(income)));
  if (problems.length > 0) {
    result['Alertas da Renda'] = [alerts, ...problems].filter(Boolean).join('; ');
  }
  return result;
}

const FORMAL_SET = new Set(CAIXA_FORMAL_OCCUPATIONS.map(plain));
const INFORMAL_SET = new Set(CAIXA_INFORMAL_ACTIVITIES.map(plain));

const filled = (value: string | undefined) => Boolean(value && value.trim());

/** Problemas de uma renda formal (comprovante vencido ou sem data, ocupação fora da lista). */
function findFormalIncomeIssues(data: Partial<CustomerRegistrationData>, today: Date): string[] {
  const issues: string[] = [];
  const hasFormal = filled(data['Renda Bruta']) || filled(data['Renda Líquida']);

  if (hasFormal) {
    const proofDate = data['Data do Comprovante de Renda'];

    if (isIncomeTaxProof(data)) {
      // Data = mês do cadastro (o robô põe o atual); a entrega já foi conferida na leitura.
    } else if (!filled(proofDate)) {
      issues.push('Data do Comprovante de Renda (mês/ano do documento)');
    } else {
      const problem = proofDateProblem(proofDate, data['Documento de Comprovante de Renda'], today);
      if (problem) issues.push(problem);
    }

    const occupation = data['Ocupação da Renda Formal'];
    if (filled(occupation) && !FORMAL_SET.has(plain(occupation ?? ''))) {
      issues.push(`Ocupação da Renda Formal "${occupation?.trim()}" não está na lista da Caixa`);
    }
  }

  return issues;
}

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

  issues.push(...findFormalIncomeIssues(data, today));

  for (const { number, income } of readExtraIncomes(data)) {
    issues.push(...findFormalIncomeIssues(income, today).map((issue) => `${number}ª renda: ${issue}`));
  }
  issues.push(...repeatedIncomeIssues(data));

  const activity = data['Atividade da Renda Informal'];
  if (filled(activity) && !INFORMAL_SET.has(plain(activity ?? ''))) {
    issues.push(`Atividade da Renda Informal "${activity?.trim()}" não está na lista da Caixa`);
  }

  return issues;
}

/** Cargos comuns na carteira/contracheque → opção mais próxima da lista da Caixa. */
const OCCUPATION_SYNONYMS: Array<[RegExp, string]> = [
  [/SERVENTE DE (OBRA|PEDREIRO)|PEDREIRO|CARPINTEIRO|ARMADOR|MESTRE DE OBRAS?|PINTOR (DE OBRA|PREDIAL)|AJUDANTE DE OBRA|ENCANADOR|GESSEIRO|AZULEJISTA/, 'TRABALHADOR DE CONSTRUCAO CIVIL'],
  [/SERVICOS? GERAIS|SERVENTE|FAXINEIR|AUX(ILIAR)?\.? (DE )?LIMPEZA|AGENTE DE (LIMPEZA|HIGIENIZACAO)|ZELADOR|PORTEIR|GARAGISTA|ASCENSORISTA|CONSERVACAO|LIMPEZA/, 'PORTEIRO DE EDIFICIO ASCENSORISTA GARAGISTA E FAXINEIRO'],
  [/VIGILANTE|VIGIA|SEGURANCA(?! DO TRABALHO)|CONTROLADOR DE ACESSO|BOMBEIRO CIVIL|BRIGADISTA/, 'TRABALHADORES DOS SERVICOS DE PROTECAO E SEGURANCA EXCETO MILITAR'],
  [/MOTORISTA.*(ONIBUS|PASSAGEIRO|VAN|TRANSPORTE ESCOLAR|APLICATIVO|TAXI)|COBRADOR/, 'MOTORISTA DE VEICULOS DE TRANSPORTE DE PASSAGEIROS'],
  [/MOTORISTA|ENTREGADOR|MOTOBOY|CAMINHONEIRO/, 'MOTORISTA DE VEICULOS DE TRANSPORTE DE CARGA'],
  [/OPERADOR DE CAIXA|CAIXA DE (LOJA|SUPERMERCADO)|^CAIXA$|TESOUREIR/, 'TRABALHADOR DOS SERVICOS DE CONTABILIDADE DE CAIXA E TRABALHADORES ASSEMELHADOS'],
  [/RECEPCIONISTA|TELEFONISTA|SECRETARI|TELEATENDENTE|OPERADOR DE TELEMARKETING|CALL ?CENTER/, 'SECRETARIO ESTENOGRAFO DATILOGRAFO RECEPCIONISTA TELEFONISTA E ASSEMELHADOS'],
  [/VENDEDOR|BALCONISTA|ATENDENTE|REPOSITOR|PROMOTOR DE VENDAS|FRENTISTA|CONSULTOR DE VENDAS|OPERADOR DE LOJA/, 'VENDEDOR DE COMERCIO VAREJISTA E ATACADISTA'],
  [/AUX(ILIAR)?\.? ADMINISTRATIV|ASSISTENTE ADMINISTRATIV|ESCRITURARI|AUXILIAR DE ESCRITORIO|DIGITADOR|ARQUIVISTA|AUXILIAR DE (RH|DEPARTAMENTO PESSOAL|FATURAMENTO)|ASSISTENTE DE (RH|DEPARTAMENTO PESSOAL)/, 'AUXILIAR DE ESCRITORIO E ASSEMELHADOS'],
  [/COZINH|GARCO|GARCONETE|CAMAREIR|COPEIR|CHAPEIRO|PIZZAIOLO|SALGADEIR|AUX(ILIAR)?\.? DE COZINHA|GOVERNANTA|MERENDEIR/, 'GOVERNANTA DE HOTEL CAMAREIRO PORTEIRO COZINHEIRO E GARCOM'],
  [/DOMESTIC|DIARISTA|BABA|CUIDADOR|ACOMPANHANTE DE IDOSO|CASEIRO/, 'EMPREGADO DOMESTICO'],
  [/MECANICO|BORRACHEIRO|AUTO ?ELETRICISTA/, 'MECANICO DE MANUTENCAO DE VEICULOS AUTOMOTORES E MAQUINAS'],
  [/ELETRICISTA/, 'ELETRICISTA E ASSEMELHADOS'],
  [/OPERADOR DE (MAQUINA|PRODUCAO|EMPILHADEIRA)|AUX(ILIAR)?\.? DE PRODUCAO|AJUDANTE DE PRODUCAO|MONTADOR|PREPARADOR|OPERADOR INDUSTRIAL/, 'MECANICO MANUTENCAO MONTADOR PREPARADOR OPERADOR DE MAQ E APARELHOS PROD INDUST'],
  [/ESTOQUISTA|ALMOXARIF|CARREGADOR|EMBALADOR|CONFERENTE|AJUDANTE (GERAL|DE CARGA|DE MOTORISTA|DE DEPOSITO)|AUX(ILIAR)?\.? DE (LOGISTICA|ESTOQUE|ALMOXARIFADO|EXPEDICAO)|EXPEDIDOR|ESTIVADOR/, 'ESTIVADOR CARREGADOR EMBALADOR E ASSEMELHADOS'],
  [/ENFERM|NUTRICIONISTA/, 'ENFERMEIRO E NUTRICIONISTA'],
  [/PROFESSOR.*(SUPERIOR|UNIVERSIT)/, 'PROFESSORES DE ENSINO SUPERIOR'],
  [/PROFESSOR|MONITOR ESCOLAR|AUXILIAR DE (SALA|CLASSE)/, 'PROFESSORES DE ENSINO DE PRIMEIRO E SEGUNDO GRAUS'],
  [/CABELEIREIR|BARBEIR|MANICURE|PEDICURE|ESTETICISTA|MAQUIADOR|MASSAGISTA|DESIGNER DE SOBRANCELHA/, 'CABELEIREIRO BARBEIRO MANICURE PEDICURE MAQUILADOR ESTETICISTA E MASSAGISTA'],
  [/COSTUREIR|ALFAIAT|MODELISTA|CORTADOR DE TECIDO/, 'TRABALHADOR DE FABRICACAO DE ROUPAS'],
  [/PADEIR|CONFEITEIR|ACOUGUEIR|MAGAREFE|AUX(ILIAR)?\.? DE PADARIA/, 'TRABALHADOR DE FABRICACAO E PREPARACAO DE ALIMENTOS E BEBIDA'],
  [/SOLDADOR|TORNEIRO|SERRALHEIR|CALDEIREIR|FRESADOR/, 'TRABALHADOR DE USINAGEM DE METAIS'],
  [/AGRICULTOR|LAVRADOR|TRABALHADOR RURAL|RURICOLA|TRATORISTA/, 'TRABALHADOR AGRICOLA'],
  [/VAQUEIRO|PEAO|TRATADOR DE ANIMAIS/, 'TRABALHADOR DA PECUARIA'],
  [/PESCADOR/, 'TRABALHADOR DA PESCA'],
  [/GERENTE/, 'GERENTE'],
  [/SUPERVISOR|COORDENADOR|ENCARREGADO|CHEFE|LIDER DE/, 'CHEFE INTERMEDIARIO'],
  [/ESTAGIARI|APRENDIZ|BOLSISTA/, 'BOLSISTA ESTAGIARIO E ASSEMELHADOS'],
  [/BANCARIO|ECONOMIARIO/, 'BANCARIO E ECONOMIARIO'],
  [/TECNICO DE (RAIO|RADIOLOGIA|LABORATORIO)|TECNICO EM (RADIOLOGIA|ANALISES)/, 'TECNICO DE LABORATORIO E RAIO X'],
  [/AUX(ILIAR)?\.? DE LABORATORIO/, 'AUXILIAR DE LABORATORIO'],
  [/ANALISTA DE SISTEMAS|PROGRAMADOR|DESENVOLVEDOR|SUPORTE (TECNICO|DE TI)|TECNICO DE INFORMATICA/, 'ANALISTA DE SISTEMAS'],
];

const OCCUPATION_STOPWORDS = new Set(['DE', 'DA', 'DO', 'DAS', 'DOS', 'E', 'EM', 'A', 'O', 'AUXILIAR', 'AUX', 'AJUDANTE', 'ASSISTENTE', 'GERAL', 'GERAIS', 'II', 'III', 'I']);

/**
 * Ocupação lida → opção mais próxima da lista da Caixa (renda formal).
 * Na lista: igual. Cargo comum: pela tabela acima. Senão: a opção com mais
 * palavras em comum. Sem nada parecido: undefined.
 * `strict`: só lista e tabela (sem aproximação por palavras).
 */
export function closestFormalOccupation(value: string | undefined, strict = false): string | undefined {
  const text = plain(value ?? '').replace(/\((A|O|AS|OS)\)/g, '').replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

  if (!text) return undefined;

  const exact = CAIXA_FORMAL_OCCUPATIONS.find((option) => plain(option) === text);
  if (exact) return exact;

  for (const [pattern, option] of OCCUPATION_SYNONYMS) {
    if (pattern.test(text)) return option;
  }

  if (strict) return undefined;

  const stems = text
    .split(' ')
    .filter((word) => word.length > 2 && !OCCUPATION_STOPWORDS.has(word))
    .map((word) => word.slice(0, 5));

  let best: { option: string; score: number } | undefined;

  for (const option of CAIXA_FORMAL_OCCUPATIONS) {
    const words = plain(option).replace(/[^A-Z ]/g, ' ').split(' ').filter(Boolean).map((word) => word.slice(0, 5));
    const score = stems.filter((stem) => words.includes(stem)).length;

    if (score > 0 && (!best || score > best.score)) {
      best = { option, score };
    }
  }

  return best?.option;
}
