import { readExtraIncomes, writeExtraIncomes, type FormalIncome } from './caixa-extra-incomes.js';
import { closestInformalActivity, formatDeclaredStartDate } from './caixa-informal-income.js';
import type { CustomerRegistrationData } from './customer-registration-fields.constants.js';
import { EXTRA_INCOME_NUMBERS } from './customer-registration-fields.constants.js';

/**
 * Motorista/entregador de aplicativo (Uber, 99, iFood...): para a Caixa a renda é
 * FORMAL, mesmo que o corretor escreva "informal" (PROP-622). O sistema confere os
 * 4 últimos extratos mensais seguidos do aplicativo, faz a média e pergunta ao
 * corretor o mês que falta e desde quando o cliente trabalha no aplicativo.
 */
type Data = Partial<CustomerRegistrationData>;

export interface AppStatementDocument {
  originalName: string;
  text: string;
}

const PASSENGERS = 'MOTORISTA DE VEICULOS DE TRANSPORTE DE PASSAGEIROS';
const CARGO = 'MOTORISTA DE VEICULOS DE TRANSPORTE DE CARGA';
const PROOF = 'HISTORICO DE CONTRACHEQUE';
const STATEMENTS_NEEDED = 4;
/** O extrato mais novo pode ser de até 2 meses antes do cadastro. */
const NEWEST_MAX_AGE = 2;

/** `name`: no nome do arquivo e na fonte pagadora; `said`: como o corretor escreve. */
const PLATFORMS: Array<{ label: string; name: RegExp; said: RegExp; cargo?: boolean }> = [
  { label: 'Uber', name: /\bUBER\b/, said: /\bUBER\b/ },
  { label: '99', name: /\b99 ?(APP|POP|TAXI|TAXIS|TECNOLOGIA|FOOD|MOTO)\b/, said: /\b99 ?(APP|POP|TAXI|MOTO)\b|\b(NA|DA|PELA|MOTORISTA|APP|APLICATIVO) 99\b/ },
  { label: 'inDrive', name: /\bIN ?DRIVER?\b/, said: /\bIN ?DRIVER?\b/ },
  { label: 'iFood', name: /\bIFOOD\b/, said: /\b(ENTREGA\w*|MOTOBOY)\b.*\bIFOOD\b|\bIFOOD\b.*\b(ENTREGA\w*|MOTOBOY)\b/, cargo: true },
  { label: 'Rappi', name: /\bRAPPI\b/, said: /\b(ENTREGA\w*|MOTOBOY)\b.*\bRAPPI\b/, cargo: true },
  { label: 'Lalamove', name: /\bLALAMOVE\b/, said: /\bLALAMOVE\b/, cargo: true },
  { label: 'Loggi', name: /\bLOGGI\b/, said: /\b(ENTREGA\w*|MOTOBOY)\b.*\bLOGGI\b/, cargo: true },
];
const SAID_ANY_APP = /\b(MOTORISTA|ENTREGADOR|MOTOBOY)\b.{0,20}\b(APLICATIVOS?|APPS?)\b/;
const NOT_NOW = /\b(NAO (E|FAZ|TRABALHA|DIRIGE)|EX|DEIXOU|PAROU)\b.{0,25}\b(UBER|99|APLICATIVO|APP|IFOOD)\b/;
/** O que só aparece no extrato de ganhos (extrato de banco só cita o aplicativo). */
const EARNINGS_TITLE = /GANHOSBRUTOS|REPASSEDEGANHOS|DEMONSTRATIVO(MENSAL)?DEGANHOS|RESUMODEGANHOS|RESUMOFISCAL/;

const MONTHS = ['JANEIRO', 'FEVEREIRO', 'MARCO', 'ABRIL', 'MAIO', 'JUNHO', 'JULHO', 'AGOSTO', 'SETEMBRO', 'OUTUBRO', 'NOVEMBRO', 'DEZEMBRO'];
const MONTHS_EN = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
const DRIVER_ACTIVITIES = ['MOTORISTA', 'MOTOBOY', 'TAXISTA', 'CAMINHONEIRO AUTONOMO'];

const plain = (text: string | undefined) =>
  (text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
/** Sem espaço nem acento: o PDF às vezes separa as letras ou quebra a frase em linhas. */
const squeeze = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f\s]/g, '').toUpperCase();
const digits = (value: string | undefined) => (value ?? '').replace(/\D/g, '');
const filled = (value: string | undefined) => Boolean(value?.trim());
const money = (cents: number) => (cents / 100).toFixed(2).replace('.', ',');

export interface AppStatement {
  file: string;
  platform: string;
  cargo: boolean;
  cnpj: string;
  /** CPF do motorista no extrato. */
  cpf: string;
  /** ano × 12 + mês (0 a 11); undefined quando não deu para ler o mês. */
  month?: number;
  grossCents?: number;
  netCents?: number;
  text: string;
}

function statementMonth(squeezed: string, filename: string): number | undefined {
  const inText = squeezed.match(new RegExp(`(${MONTHS.join('|')})(?:DE|/|-)?(20\\d{2})`));
  if (inText) return Number(inText[2]) * 12 + MONTHS.indexOf(inText[1]!);

  const period = squeezed.match(/(?:0?1)\/(\d{2})\/(20\d{2})(?:A|ATE|-)+\d{2}\/\1\/\2/);
  if (period && Number(period[1]) >= 1 && Number(period[1]) <= 12) return Number(period[2]) * 12 + Number(period[1]) - 1;

  const name = plain(filename.replace(/_/g, ' '));
  const year = name.match(/\b(20\d{2})\b/)?.[1];
  const index = name.split(' ').map((word) => Math.max(MONTHS.indexOf(word), MONTHS_EN.indexOf(word))).find((found) => found >= 0);
  return year && index !== undefined ? Number(year) * 12 + index : undefined;
}

function centsAfter(squeezed: string, label: string): number | undefined {
  const value = squeezed.match(new RegExp(`${label}:?R\\$(\\d{1,3}(?:\\.\\d{3})*,\\d{2}|\\d+,\\d{2})`))?.[1];
  return value === undefined ? undefined : Number(value.replace(/\D/g, ''));
}

/** Extrato mensal de ganhos de aplicativo; undefined para qualquer outro documento. */
export function readAppStatement(document: AppStatementDocument): AppStatement | undefined {
  const squeezed = squeeze(document.text);
  if (!EARNINGS_TITLE.test(squeezed)) return undefined;

  const words = plain(`${document.originalName.replace(/_/g, ' ')} ${document.text}`);
  const platform = PLATFORMS.find(({ name, label }) => name.test(words) || (label !== '99' && squeezed.includes(plain(label))));
  if (!platform) return undefined;

  return {
    file: document.originalName,
    platform: platform.label,
    cargo: Boolean(platform.cargo),
    cnpj: digits(squeezed.match(/\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/)?.[0]),
    cpf: digits(squeezed.match(/CPF:?(\d{3}\.?\d{3}\.?\d{3}-?\d{2})/)?.[1]),
    month: statementMonth(squeezed, document.originalName),
    grossCents: centsAfter(squeezed, 'GANHOSBRUTOS(?:TOTAIS)?'),
    netCents: centsAfter(squeezed, 'VALORLIQUIDODOREPASSE(?:DEGANHOS)?'),
    text: squeezed,
  };
}

const platformOfIncome = (income: Data | FormalIncome) =>
  PLATFORMS.find(({ name }) => name.test(plain(income['Nome da Fonte Pagadora'])));

/** Renda de aplicativo: fonte pagadora é a plataforma, ou ainda sem fonte porque os extratos não vieram. */
export function isAppDriverIncome(income: Data | FormalIncome): boolean {
  return (
    Boolean(platformOfIncome(income)) ||
    (income['Documento de Comprovante de Renda'] === PROOF &&
      [PASSENGERS, CARGO].includes(income['Ocupação da Renda Formal'] ?? '') &&
      !filled(income['CPF/CNPJ da Fonte Pagadora']))
  );
}

/** Campos que faltam sem os da renda de aplicativo: ela tem pedido próprio, não é "contracheque pela metade". */
export function withoutAppDriverFields(data: Data, missingFields: string[]): string[] {
  const fields = ['CPF/CNPJ da Fonte Pagadora', 'Data de Admissão', 'Renda Bruta', 'Renda Líquida'];
  const own = new Set<string>(isAppDriverIncome(data) ? fields : []);
  for (const { number, income } of readExtraIncomes(data)) {
    if (EXTRA_INCOME_NUMBERS.includes(number) && isAppDriverIncome(income)) {
      fields.forEach((field) => own.add(`${field} (${number}ª renda)`));
    }
  }
  return missingFields.filter((field) => !own.has(field));
}

const monthLabel = (month: number) => `${MONTHS[month % 12]!.toLowerCase().replace('marco', 'março')}/${Math.floor(month / 12)}`;

/** Os 4 meses seguidos que valem hoje: os mais completos; no empate, os mais novos. */
function neededMonths(found: Set<number>, today: Date): number[] {
  const [year, month] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Fortaleza', year: 'numeric', month: '2-digit' })
    .format(today)
    .split('-')
    .map(Number) as [number, number];
  const current = year * 12 + month - 1;
  const windows = Array.from({ length: NEWEST_MAX_AGE }, (_, age) =>
    Array.from({ length: STATEMENTS_NEEDED }, (__, index) => current - 1 - age - (STATEMENTS_NEEDED - 1) + index),
  );
  const missing = (window: number[]) => window.filter((item) => !found.has(item)).length;
  return windows.reduce((best, window) => (missing(window) < missing(best) ? window : best));
}

const upper = (text: string | undefined) => (text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();

/** Datas escritas num texto: "03/2022", "10-03-2022", "03/22", "março de 2022", "mar/22". */
function monthsIn(text: string | undefined): Array<{ index: number; end: number; date: string; key: string }> {
  const names = MONTHS.map((name) => `${name}|${name.slice(0, 3)}`).join('|');
  const pattern = new RegExp(
    `(?<![\\d./-])(?:(\\d{1,2})[./-])?(\\d{1,2})[./-](\\d{4}|\\d{2})(?![./-]?\\d)|\\b(${names})\\.?(?: DE | ?[/-] ?| )(\\d{4}|\\d{2})(?!\\d)`,
    'g',
  );
  return [...upper(text).matchAll(pattern)].flatMap((match) => {
    const month = match[4] ? MONTHS.findIndex((name) => name.startsWith(match[4]!.slice(0, 3))) + 1 : Number(match[2]);
    const written = match[3] ?? match[5]!;
    // "10/02" sozinho é dia e mês, não mês e ano.
    if (!match[4] && !match[1] && written.length === 2 && Number(written) <= 12) return [];
    const date = formatDeclaredStartDate(`${match[1] ? `${match[1]}/` : ''}${month}/${written.length === 2 ? `20${written}` : written}`);
    return date && month >= 1 && month <= 12
      ? [{ index: match.index, end: match.index + match[0].length, date, key: date.slice(3) }]
      : [];
  });
}

/** Data que é de outra coisa, não do começo do trabalho. */
const OTHER_DATE = /NASC|VALID|VENC|EMISS|EMITID|ADMISS|ADMITID|CARTEIRA|CLT|RESIDEN|ENDERECO|CONTA|EXTRATO|CONTRACHEQUE|CASAD|CASAMENTO/;

const APP_WORDS = /\b(UBER|99|IN ?DRIVER?|IFOOD|RAPPI|LALAMOVE|LOGGI|APLICATIVOS?|APPS?|INFORMAL)\b/g;
/** Emprego de carteira: a data perto dele é a admissão, não o início no aplicativo. */
const JOB_WORDS = /\b(CARTEIRA|CLT|ASSINAD[AO]|ASSINATURA|EMPRESA|LTDA|REGISTRAD[AO]|CONTRATAD[AO]|ADMITID[AO]|ADMISSAO|EMPREGO)\b/g;
const lastMention = (text: string, words: RegExp) => [...text.matchAll(words)].at(-1)?.index ?? -1;

/**
 * Início do trabalho que o corretor escreveu, mesmo chamando a renda de "informal"
 * (regra do escritório): "desde 03/2022", "começou em março de 2022", "uber, renda
 * informal, 03/2022" ou a resposta que é só a data. Outras datas do texto não contam.
 * Com mais de um "desde" (PROP-623: carteira e Uber), vale o que fala do aplicativo;
 * `otherJobs`: admissões dos outros empregos da pessoa.
 */
function startInText(text: string | undefined, today: Date, otherJobs: Set<string>): string | undefined {
  const value = upper(text);
  // Aplicativo não existia antes de 2009, e o início não pode ser no futuro.
  const found = monthsIn(text).filter(({ date }) => {
    const [, month, year] = date.split('/').map(Number) as [number, number, number];
    return year >= 2009 && new Date(year, month - 1, 1) <= today;
  });
  const lineOf = (index: number) => value.slice(value.lastIndexOf('\n', index - 1) + 1, index);

  // Do que fala cada data: o que foi escrito desde a data anterior, valendo o mais perto dela.
  const all = monthsIn(text);
  const subject = (index: number): 'app' | 'job' | undefined => {
    const from = Math.max(0, ...all.filter((item) => item.end <= index).map((item) => item.end));
    const before = value.slice(from, index);
    const app = lastMention(before, APP_WORDS);
    const job = lastMention(before, JOB_WORDS);
    return app < 0 && job < 0 ? undefined : app > job ? 'app' : 'job';
  };

  const starts = found.filter(({ index }) => /\b(DESDE|INICI\w*|COMECOU|COMECO|A PARTIR)\b[^\d\n]{0,30}$/.test(lineOf(index)) && !OTHER_DATE.test(lineOf(index).slice(-30)));
  const said =
    starts.find(({ index }) => subject(index) === 'app') ??
    starts.find(({ index, date }) => subject(index) === undefined && !otherJobs.has(date));
  if (said) return said.date;

  return found.find(({ index, end, date }) => {
    if (subject(index) === 'job' || otherJobs.has(date)) return false;
    const before = lineOf(index);
    const rest = value.slice(end).split('\n')[0]!;
    const alone = !rest.replace(/[\s.,;!]/g, '') && (!before.trim() || /^RESPOSTA DO CORRETOR:\s*$/.test(before));
    const only = monthsIn(before + value.slice(index, end) + rest).length === 1;
    return alone || (only && /\b(INFORMAL|UBER|99|IFOOD|APLICATIVO|APP|MOTORISTA)\b/.test(before) && !OTHER_DATE.test(before));
  })?.date;
}

export interface AppDriverContext {
  documents: AppStatementDocument[];
  /** O que o corretor escreveu; só para o cliente principal da proposta. */
  additionalInfo?: string;
  declaredStart?: string;
  /** "do cliente", "de FULANO". */
  who?: string;
  today?: Date;
}

export function applyAppDriverIncome<T extends Data>(data: T, context: AppDriverContext): { data: T; issues: string[] } {
  const info = plain(context.additionalInfo);
  // O corretor escreveu "sem renda": ele manda.
  if (/\bSEM RENDA\b/.test(info)) return { data, issues: [] };

  const cpf = digits(data['CPF do Cliente']);
  const name = squeeze(data['Nome do Cliente Completo'] ?? '');
  const statements = context.documents.map(readAppStatement).filter((item): item is AppStatement => Boolean(item));
  const own = statements.filter((item) => !item.cpf || item.cpf === cpf || (name.length > 8 && item.text.includes(name)));
  const incomes: Array<Data | FormalIncome> = [data, ...readExtraIncomes(data).map(({ income }) => income)];
  const said = NOT_NOW.test(info) ? undefined : PLATFORMS.find((platform) => platform.said.test(info));
  // O extrato é de outra pessoa da proposta: o "uber" do texto é ela.
  const saidDriver = (Boolean(said) || (!NOT_NOW.test(info) && SAID_ANY_APP.test(info))) && (own.length > 0 || statements.length === 0);
  const labels = [
    ...new Set([
      ...own.map((item) => item.platform),
      ...incomes.flatMap((income) => platformOfIncome(income)?.label ?? []),
      ...(own.length === 0 && saidDriver ? [said?.label ?? ''] : []),
    ]),
  ].filter((label, _, all) => label || all.length === 1);
  if (labels.length === 0) return { data, issues: [] };

  // Sem o nome do aplicativo, a renda informal de motorista é essa mesma renda, não outra a mais.
  const activity = plain(data['Atividade da Renda Informal']);
  const otherWork = plain(
    closestInformalActivity(PLATFORMS.reduce((text, { name: pattern }) => text.replace(new RegExp(pattern, 'g'), ' '), info)),
  );
  const isDriverActivity = !activity || DRIVER_ACTIVITIES.includes(activity);
  const keepsInformal = !isDriverActivity && (!saidDriver || otherWork === activity);
  // Data igual à admissão de outro emprego veio dele, não do aplicativo.
  const otherJobs = new Set(
    incomes
      .filter((income) => !platformOfIncome(income))
      .map((income) => formatDeclaredStartDate(income['Data de Admissão']))
      .filter(Boolean),
  );
  const readInformalStart = formatDeclaredStartDate(data['Data de Início da Renda Informal']);
  const start =
    (keepsInformal ? '' : formatDeclaredStartDate(context.declaredStart) || (otherJobs.has(readInformalStart) ? '' : readInformalStart)) ||
    startInText(context.additionalInfo, context.today ?? new Date(), otherJobs);
  const tracedDates = new Set(monthsIn(context.additionalInfo).map(({ key }) => key));

  const who = context.who ?? 'do cliente';
  const issues: string[] = [];
  const alerts: string[] = [];

  const appIncomes = labels.map((label): FormalIncome => {
    const platform = PLATFORMS.find((item) => item.label === label);
    const read = incomes.find((income) => platform && platformOfIncome(income) === platform) as FormalIncome | undefined;
    const mine = own.filter((item) => item.platform === label);
    const byMonth = new Map(mine.flatMap((item) => (item.month === undefined ? [] : [[item.month, item] as const])));
    const window = neededMonths(new Set(byMonth.keys()), context.today ?? new Date());
    const missing = window.filter((month) => !byMonth.has(month));
    const app = label || 'aplicativo';
    const range = `${monthLabel(window[0]!)} a ${monthLabel(window.at(-1)!)}`;
    const unreadable = mine.filter((item) => item.month === undefined).map((item) => `"${item.file}"`);
    // Anexado, mas a foto não deixou conferir pelo texto (a IA pode ter lido a imagem).
    const maybeAttached =
      mine.length === 0 &&
      filled(read?.['Renda Bruta']) &&
      context.documents.some(
        ({ originalName, text }) => platform?.name.test(plain(`${originalName.replace(/_/g, ' ')} ${text}`)) && !/EXTRATO (DE |DA )?CONTA|SALDO/.test(plain(`${originalName} ${text}`)),
      );

    const income: FormalIncome = {
      ...read,
      'Tipo de Fonte': 'JURÍDICA',
      'CPF/CNPJ da Fonte Pagadora': mine.find((item) => item.cnpj)?.cnpj || read?.['CPF/CNPJ da Fonte Pagadora'] || '',
      'Nome da Fonte Pagadora': read?.['Nome da Fonte Pagadora'] || (label ? label.toUpperCase() : ''),
      'Ocupação da Renda Formal':
        [PASSENGERS, CARGO].find((option) => option === read?.['Ocupação da Renda Formal']) ??
        (platform?.cargo || /\bENTREGADOR|\bMOTOBOY/.test(info) ? CARGO : PASSENGERS),
      'Documento de Comprovante de Renda': PROOF,
    };

    if (maybeAttached) {
      alerts.push(`confira se os 4 últimos extratos mensais ${app} estão anexados (não consegui ler os meses)`);
    } else if (missing.length > 0) {
      const months = missing.map(monthLabel);
      issues.push(
        missing.length === STATEMENTS_NEEDED
          ? `Extratos mensais do aplicativo${label ? ` (${label})` : ''} ${who}: mande os 4 últimos meses seguidos (${range}).`
          : `Extrato ${app} de ${months.join(' e ').replace(/ e (?=.* e )/g, ', ')} ${who}: ${
              months.length === 1 ? 'falta esse mês' : 'faltam esses meses'
            }. Precisa dos 4 últimos meses seguidos (${range}).`,
      );
      if (unreadable.length > 0) issues.push(`Extrato ${app} ${unreadable.join(', ')}: não deu para ler o mês. Mande o arquivo inteiro e legível.`);
      // Média de menos de 4 meses não vale.
      income['Renda Bruta'] = '';
      income['Renda Líquida'] = '';
      income['Data do Comprovante de Renda'] = '';
    } else {
      const four = window.map((month) => byMonth.get(month)!);
      // Corta na 2ª casa: a renda nunca vai maior que a média de verdade (4798,615 → 4798,61).
      const average = (pick: (item: AppStatement) => number | undefined) =>
        four.every((item) => pick(item) !== undefined)
          ? money(Math.floor(four.reduce((sum, item) => sum + pick(item)!, 0) / STATEMENTS_NEEDED))
          : undefined;
      const newest = window.at(-1)!;
      income['Renda Bruta'] = average((item) => item.grossCents) ?? read?.['Renda Bruta'] ?? '';
      income['Renda Líquida'] = average((item) => item.netCents) ?? read?.['Renda Líquida'] ?? '';
      income['Data do Comprovante de Renda'] = `${String((newest % 12) + 1).padStart(2, '0')}/${Math.floor(newest / 12)}`;
    }

    // O extrato não traz o início: data lida que ninguém informou veio de outro lugar (ex.: carteira de trabalho).
    const readStart = formatDeclaredStartDate(read?.['Data de Admissão']);
    income['Data de Admissão'] = start || (readStart && !otherJobs.has(readStart) && tracedDates.has(readStart.slice(3)) ? readStart : '');
    if (!income['Data de Admissão']) {
      issues.push(`Início no aplicativo${label ? ` (${label})` : ''} ${who}: falta informar desde quando trabalha nele (mês e ano).`);
    }
    return income;
  });

  const isApp = (income: Data | FormalIncome) => Boolean(platformOfIncome(income));
  const hasFormal = (income: Data) => filled(income['CPF/CNPJ da Fonte Pagadora']) || filled(income['Renda Bruta']);
  const others = incomes.slice(1).filter((income) => !isApp(income)) as FormalIncome[];
  const appIsMain = isApp(data) || !hasFormal(data);
  const [first, ...rest] = appIncomes;
  const result = writeExtraIncomes(
    (appIsMain ? { ...data, ...first } : { ...data }) as T,
    [...(appIsMain ? rest : appIncomes), ...others],
  );

  result['Tipo de Ocupação'] = 'FORMAL';
  if (appIsMain) {
    result['Característica da Renda'] = 'COMPROVADA';
    result['Ocupação'] = first!['Ocupação da Renda Formal'] ?? '';
  }
  if (!keepsInformal) {
    result['Atividade da Renda Informal'] = '';
    result['Data de Início da Renda Informal'] = '';
    result['Renda Informal Líquida Mensal'] = '';
  }
  if (alerts.length > 0) {
    result['Alertas da Renda'] = [result['Alertas da Renda'], ...alerts].filter((item) => item?.trim()).join('; ');
  }
  return { data: result, issues };
}
