import { CAIXA_INFORMAL_ACTIVITIES } from './caixa-option-lists.js';
import type {
  CustomerRegistrationData,
  CustomerRegistrationField,
} from './customer-registration-fields.constants.js';

import { readExtraIncomes } from './caixa-extra-incomes.js';

/**
 * Renda informal (cliente sem comprovante de renda), regra do escritório:
 * - a atividade é a da lista do CAIXA Aqui mais parecida com a função que o
 *   corretor escreveu (nas informações adicionais ou no que a leitura achou);
 * - renda mensal e início da atividade são os que o cliente declarou ao
 *   corretor (campos da Nova Proposta). Sem isso, ficam vazios e o cadastro
 *   para em "Faltam dados" pedindo os dois: nunca inventamos valor nem data;
 * - cliente só com renda informal: Tipo de Ocupação INFORMAL e a Ocupação é a
 *   própria atividade (o CAIXA Aqui mostra a lista informal nesse caso).
 */

/** Campos da Nova Proposta (form_data) com o que o cliente declarou. */
export const DECLARED_INFORMAL_INCOME_KEY = 'Renda Mensal Informal Declarada';
export const DECLARED_INFORMAL_START_KEY = 'Início da Atividade Informal';

export interface DeclaredInformalIncome {
  /** Renda mensal declarada pelo cliente (ex.: "2.500,00"). */
  income?: string;
  /** Desde quando trabalha nisso (DD/MM/AAAA ou MM/AAAA). */
  startDate?: string;
  /** Texto livre do corretor, onde costuma vir a função do cliente. */
  additionalInfo?: string;
  /** Há contracheque nos anexos (mesmo pela metade): a fonte pagadora lida é de verdade. */
  payslipAttached?: boolean;
}

const plain = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const filled = (value: string | undefined) => Boolean(value && value.trim());

const ACTIVITY_BY_PLAIN = new Map(CAIXA_INFORMAL_ACTIVITIES.map((activity) => [plain(activity), activity]));

/** Jeitos comuns de o corretor descrever a função → atividade da lista da Caixa. */
export const ACTIVITY_SYNONYMS: Array<[RegExp, string]> = [
  [/\bUNHAS?\b|\bMANICURE|\bPEDICURE|\bNAIL/, 'MANICURE, PEDICURE'],
  [/\bSOBRANCELHA|\bCILIOS|\bDEPILA|\bLIMPEZA DE PELE|\bESTETICA/, 'ESTETICISTA'],
  [/\bMAQUIAG/, 'MAQUIADOR'],
  [/\bCABEL|\bSALAO|\bTRANCA|\bESCOVA\b/, 'CABELEIREIRO(A)'],
  [/\bBARBE/, 'BARBEIRO'],
  [/\bDIARISTA|\bFAXIN|\bLIMPEZA\b/, 'FAXINEIRO(A)'],
  [/\bDOMESTICA|\bEMPREGADA\b/, 'TRABALHADOR DOMÉSTICO'],
  [/\bBABA\b|\bCUIDA DE CRIANCA/, 'BABA'],
  [/\bIDOSOS?\b|\bCUIDADOR/, 'CUIDADOR DE IDOSOS'],
  [/\bUBER\b|\b99\b|\bAPLICATIVO DE TRANSPORTE|\bMOTORISTA/, 'MOTORISTA'],
  [/\bTAXI/, 'TAXISTA'],
  [/\bENTREGA|\bENTREGADOR|\bIFOOD|\bMOTOBOY|\bMOTOTAXI/, 'MOTOBOY'],
  [/\bCAMINHAO|\bCAMINHONEIRO|\bFRETE/, 'CAMINHONEIRO AUTONOMO'],
  [/\bAJUDANTE DE PEDREIRO|\bSERVENTE/, 'SERVENTE DE OBRAS'],
  [/\bPEDREIRO|\bCONSTRUCAO CIVIL|\bOBRAS?\b/, 'PEDREIRO'],
  [/\bPINTOR|\bPINTURA/, 'PINTOR'],
  [/\bELETRICISTA|\bELETRICA\b/, 'ELETRICISTA'],
  [/\bENCANADOR|\bHIDRAULIC|\bBOMBEIRO HIDRAULICO/, 'ENCANADOR'],
  [/\bMECANIC|\bOFICINA/, 'MECÂNICO'],
  [/\bLAVA ?JATO|\bLAVA CARROS?|\bLAVAGEM DE (CARRO|VEICULO)/, 'LAVADOR DE VEÍCULOS'],
  [/\bLAVA ROUPA|\bPASSA ROUPA|\bLAVANDERIA/, 'LAVADOR E PASSADOR DE ROUPAS'],
  [/\bCOSTUR/, 'COSTUREIRO(A)'],
  [/\bBOLOS?\b|\bDOCES?\b|\bCONFEIT|\bSALGADOS?\b/, 'CONFEITEIRO(A)'],
  [/\bMARMITA|\bQUENTINHA|\bCOMIDA|\bCOZINH|\bLANCHES?\b|\bLANCHONETE/, 'COZINHEIRO(A)'],
  [/\bPAO\b|\bPADARIA|\bPADEIR/, 'PADEIRO'],
  [/\bFEIRA\b|\bFEIRANTE/, 'FEIRANTE'],
  [/\bSACOLEIR|\bREVENDE (ROUPA|CONFEC)/, 'SACOLEIRA'],
  [/\bVEND|\bREVEND|\bAMBULANTE|\bCOMERCIO\b|\bLOJINHA|\bBANCA\b/, 'VENDEDOR (DOMICÍLIO, AMBULANTES, BANCAS)'],
  [/\bRECICL|\bCATADOR|\bLATINHA/, 'CATADORES DE MATERIAL RECICLAVEL'],
  [/\bJARDIN|\bROCAGEM|\bPODA/, 'JARDINEIRO'],
  [/\bROCA\b|\bAGRICULT|\bLAVOURA|\bPLANTA/, 'AGRICULTOR'],
  [/\bPESCA/, 'PESCADOR.'],
  [/\bVIGIA\b|\bPORTEIRO/, 'PORTEIRO, VIGIA'],
  [/\bSEGURANCA\b|\bVIGILANTE/, 'VIGILANTE E GUARDA DE SEGURANÇA'],
  [/\bAULAS?\b|\bPROFESSOR|\bREFORCO ESCOLAR/, 'PROFESSOR'],
  [/\bFOTOGRAF/, 'FOTOGRAFO(A)'],
  [/\bMUSICO/, 'MUSICO'],
  [/\bCANTOR/, 'CANTOR(A)'],
  [/\bMARCENEIR|\bMOVEIS PLANEJADOS/, 'MARCENEIRO'],
  [/\bMONTA(DOR|GEM) DE MOVEIS/, 'MONTADOR DE MÓVEIS'],
  [/\bSERRALHE/, 'SERRALHEIRO'],
  [/\bSOLDA/, 'SOLDADOR'],
  [/\bGESSO|\bDRYWALL/, 'GESSEIRO'],
  [/\bAZULEJ|\bPISO\b|\bCERAMICA\b|\bLADRILH/, 'LADRILHEIRO'],
  [/\bCONSERTO DE (CELULAR|TV|ELETRO)|\bTECNICO DE (CELULAR|ELETRO)/, 'CONSERTADOR DE APARELHO ELETRONICO ELETRODOMESTICO'],
  [/\bMASSAG/, 'MASSAGISTA'],
  [/\bGARCO/, 'GARCOM GARCONETE'],
  [/\bFLANELINHA|\bGUARDA ?CARROS?/, 'GUARDADOR DE VEÍCULOS (FLANELINHA)'],
  [/\bBICOS?\b|\bSERVICOS GERAIS|\bFAZ DE TUDO|\bMANUTENCAO/, 'SERVIÇOS GERAIS'],
];

const STOPWORDS = new Set(['DE', 'DA', 'DO', 'DAS', 'DOS', 'E', 'EM', 'A', 'O', 'AS', 'OS', 'COM', 'PARA', 'POR']);

/**
 * Palavras que o corretor escreve em qualquer recado e não dizem a função: "renda informal"
 * virava PENSÃO INFORMAL, "autônoma" CAMINHONEIRO AUTONOMO, "extrato" EXTRATIVISTA (PROP-626).
 */
const GENERIC_WORD =
  /^(INFORMA(L|IS)|AUTONOM[AO]S?|TRABALH(A|O|OU|AM|AR|ANDO|ADORA?)|CONTAS?|EXTRATOS?|ATIVIDADES?|SERVICOS?|EMPRESAS?|MATERIA(L|IS)|SEGUROS?|VEICULOS?|COMERCIA(L|IS)|DOMICILIO)$/;

const stems = (text: string) =>
  new Set(
    plain(text)
      .split(' ')
      .filter((word) => word.length >= 3 && !STOPWORDS.has(word))
      .map((word) => word.slice(0, 5)),
  );

/**
 * Atividade da lista informal da Caixa mais parecida com o texto (função
 * escrita pelo corretor). Vazio quando nada se parece.
 */
export function closestInformalActivity(text: string | undefined): string {
  const value = plain(text ?? '');

  if (!value) return '';

  const exact = ACTIVITY_BY_PLAIN.get(value);
  if (exact) return exact;

  for (const [pattern, activity] of ACTIVITY_SYNONYMS) {
    if (pattern.test(value)) return activity;
  }

  const wanted = stems(value.split(' ').filter((word) => !GENERIC_WORD.test(word)).join(' '));
  let best = '';
  let bestScore = 0;

  for (const activity of CAIXA_INFORMAL_ACTIVITIES) {
    const words = [...stems(activity)];
    if (words.length === 0) continue;
    const hits = words.filter((word) => wanted.has(word)).length;
    const score = hits / words.length;
    if (hits > 0 && score > bestScore) {
      best = activity;
      bestScore = score;
    }
  }

  return best;
}

/** O corretor dizendo que o CLIENTE é corretor: "ela é corretora", "profissão: corretor", "corretor de imóveis". */
const CLIENT_IS_BROKER =
  /(?:^|[\s,;:.-])(?:é|eh|como|de|(?:atividade|profiss[ãa]o|fun[çc][ãa]o|ocupa[çc][ãa]o)(?:\s+d[aeo]\s+cliente)?\s*[:=-]?)\s*(?:um\s+|uma\s+)?corretora?(?![\p{L}])|corretora?\s+(?:de\s|aut[ôo]nom|imobili[áa]ri)|^\s*corretora?\s*[.!]?\s*$/iu;

/**
 * Texto do corretor sem a palavra "corretor" quando ela fala dele mesmo. O rótulo
 * "Resposta do corretor:" virava a atividade CORRETOR para o cliente (PROP-626).
 */
function withoutBrokerWord(text: string | undefined): string {
  return (text ?? '')
    .split('\n')
    .map((line) => line.replace(/^\s*resposta do corretor:\s*/i, ''))
    .map((line) => (CLIENT_IS_BROKER.test(line) ? line : line.replace(/corretor\p{L}*/giu, ' ')))
    .join('\n');
}

/** "2500", "2.500", "2.500,00", "R$ 2500,5" → "2500,00" (vazio se não for número). */
export function formatDeclaredIncome(value: string | undefined): string {
  const text = (value ?? '').replace(/R\$|\s/gi, '');
  if (!text) return '';
  const normalized = /,\d{1,2}$/.test(text)
    ? text.replace(/\./g, '').replace(',', '.')
    : /\.\d{1,2}$/.test(text) && !/\.\d{3}$/.test(text)
      ? text.replace(/,/g, '')
      : text.replace(/[.,]/g, '');
  const amount = Number(normalized);
  if (!Number.isFinite(amount) || amount <= 0) return '';
  return amount.toFixed(2).replace('.', ',');
}

/** "15/03/2022", "2022-03-15", "03/2022" → "15/03/2022" / "01/03/2022" (vazio se não for data). */
export function formatDeclaredStartDate(value: string | undefined): string {
  const text = (value ?? '').trim();
  let match = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (match) return `${match[1].padStart(2, '0')}/${match[2].padStart(2, '0')}/${match[3]}`;
  match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) return `${match[3]}/${match[2]}/${match[1]}`;
  match = text.match(/^(\d{1,2})\/(\d{4})$/);
  if (match) return `01/${match[1].padStart(2, '0')}/${match[2]}`;
  return '';
}

const FORMAL_FIELDS: CustomerRegistrationField[] = [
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
];

/** Aplica a regra da renda informal. Não mexe em quem tem renda formal comprovada além de acertar a atividade. */
export function applyInformalIncomeRules(
  data: Partial<CustomerRegistrationData>,
  declared: DeclaredInformalIncome = {},
): Partial<CustomerRegistrationData> {
  const result = { ...data };
  const income = formatDeclaredIncome(declared.income);
  const startDate = formatDeclaredStartDate(declared.startDate);
  // Renda formal: veio de um comprovante (contracheque, extrato...) ou tem fonte pagadora.
  // Só a fonte, sem comprovante nem valor, é quem mandou um Pix no extrato (PROP-618).
  const hasFormal =
    filled(result['Documento de Comprovante de Renda']) ||
    (filled(result['CPF/CNPJ da Fonte Pagadora']) &&
      (Boolean(declared.payslipAttached) ||
        filled(result['Renda Bruta']) ||
        filled(result['Renda Líquida']) ||
        filled(result['Data de Admissão']))) ||
    readExtraIncomes(result).length > 0;
  const isInformal =
    filled(result['Atividade da Renda Informal']) ||
    filled(result['Renda Informal Líquida Mensal']) ||
    Boolean(income) ||
    Boolean(startDate);

  if (!isInformal) {
    return result;
  }

  if (!hasFormal) {
    // Renda sem fonte pagadora é a renda informal declarada: um valor só (bruta = líquida).
    if (!filled(result['Renda Informal Líquida Mensal'])) {
      result['Renda Informal Líquida Mensal'] = result['Renda Líquida'] || result['Renda Bruta'] || '';
    }
    for (const field of FORMAL_FIELDS) {
      result[field] = '';
    }
  }

  if (income) result['Renda Informal Líquida Mensal'] = income;
  if (startDate) result['Data de Início da Renda Informal'] = startDate;

  const activity = result['Atividade da Renda Informal'] ?? '';
  if (!ACTIVITY_BY_PLAIN.has(plain(activity))) {
    result['Atividade da Renda Informal'] =
      closestInformalActivity(activity) || closestInformalActivity(withoutBrokerWord(declared.additionalInfo)) || activity;
  }

  if (!hasFormal && ACTIVITY_BY_PLAIN.has(plain(result['Atividade da Renda Informal'] ?? ''))) {
    result['Tipo de Ocupação'] = 'INFORMAL';
    result['Ocupação'] = result['Atividade da Renda Informal'] ?? '';
  }

  return result;
}
