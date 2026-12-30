import { classifyItbiDocument, plain } from './itbi-folder.js';

/** Anexo que ainda não foi conferido pelo Controle. */
export interface MatriculaDocument {
  id: string;
  proposalId: string;
  filename: string;
  scope: string;
  storageLocation: string;
  uploadedAt: string;
}

export type MatriculaReading =
  /** Não é a certidão da matrícula. */
  | { kind: 'other' }
  /** É a matrícula, mas a data não saiu com certeza: alguém preenche à mão. */
  | { kind: 'unsure' }
  | { kind: 'issued'; date: string };

// "Laudo Matricula 123", "Boleto Matricula 123" e "OS Matricula 123" falam da matrícula, mas não são ela.
const NOT_MATRICULA = /\b(laudo|ldo|boleto|os|ordem|recibo|protocolo|comprovante|orcamento|pedido|custas|avaliacao|formulario|ficha|proposta|foto|fotos|planta|habite|procuracao|nascimento|casamento|obito|divorcio)\b/;

const nameOf = (filename: string) => plain(filename.replace(/\.[a-z0-9]{2,5}$/i, ''));

/** "MAT 123 INTEIRO TEOR - PEDIDO 456" e o nome que o registro de imóveis dá ao baixar: "certidao-ABCDE-12345-FGHIJ-67890". */
const CERTIFICATE_NAME = /\binteiro teor\b|^mat \d|^certidao(?: [a-z0-9]{5}){4}$/;

export function isNamedMatricula(filename: string): boolean {
  const name = nameOf(filename);
  return CERTIFICATE_NAME.test(name) ? !/\b(laudo|boleto|os|nascimento|casamento|obito)\b/.test(name) : /\bmatriculas?\b/.test(name) && !NOT_MATRICULA.test(name);
}

/** Vale a pena abrir: tem matrícula no nome ou está na aba Imóvel com um nome que não diz o que é. */
export function mayBeMatricula(document: Pick<MatriculaDocument, 'filename' | 'scope'>): boolean {
  if (!/\.(pdf|jpe?g|png)$/i.test(document.filename)) return false;
  if (isNamedMatricula(document.filename)) return true;
  const kind = classifyItbiDocument(document.filename);
  if (NOT_MATRICULA.test(nameOf(document.filename)) || !['matricula', 'outro'].includes(kind)) return false;
  return kind === 'matricula' || document.scope === 'property';
}

const MONTHS = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

/** Fecho da certidão. Os atos registrados também terminam com cidade e data, por isso a data só vale depois dele. */
const CLOSING =
  /certidao (?:de |em )?(?:inteiro teor|valida|possui validade)|validade (?:de |por )?(?:30|trinta)|reproducao (?:fiel|autentica)|copia (?:fiel|autentica|reproduzida)|presente copia contem|extraida nos termos|art(?:igo)? ?19/g;
const LABEL = /(?:emitid[ao]|expedid[ao]|data d[ae] (?:emissao|expedicao)|emissao)(?: (?:em|no dia|as|do dia))? ?:? ?$/;
/** "Lei 6.015, de 31 de dezembro de 1973": data da norma citada, não da certidão. */
const NORM = /\b(?:lei|provimento|decreto|resolucao|portaria|medida provisoria)\b[^a-z;]*(?:(?:federal|estadual|complementar|no?|cnj|cgj|ce|da|do|de)\b[^a-z;]*)*$/;
/** O fecho e a data ficam no mesmo bloco de texto. */
const CLOSING_REACH = 1500;
const VALIDITY = /(?:valid[ao] ate|validade|vencimento|vence em)(?: (?:ate|em|o dia))? ?:? ?$/;

interface FoundDate {
  date: string;
  at: number;
  before: string;
  written: boolean;
}

function datesIn(text: string): FoundDate[] {
  const found: FoundDate[] = [];
  const add = (at: number, day: string, month: number, year: string, written: boolean) => {
    const date = `${year}-${String(month).padStart(2, '0')}-${day.padStart(2, '0')}`;
    const parsed = new Date(`${date}T12:00:00Z`);
    if (Number.isNaN(parsed.getTime()) || !parsed.toISOString().startsWith(date)) return;
    found.push({ date, at, before: text.slice(Math.max(0, at - 60), at), written });
  };
  for (const item of text.matchAll(/\b(\d{1,2})[oº°]? ?(?:dias? )?de ([a-z]+) de ((?:19|20)\d{2})\b/g)) {
    add(item.index, item[1]!, MONTHS.indexOf(item[2]!) + 1, item[3]!, true);
  }
  for (const item of text.matchAll(/\b(\d{1,2})[/ ](\d{1,2})[/ ]((?:19|20)\d{2})\b/g)) {
    // "Cidade, 05/02/2026 08:15:00" é o fecho de alguns cartórios: vale como a data por extenso.
    const signed = /[a-z)], ?$/.test(text.slice(0, item.index)) && /^ (?:as )?\d{1,2}:\d{2}/.test(text.slice(item.index + item[0].length));
    add(item.index, item[1]!, Number(item[2]), item[3]!, signed);
  }
  return found.sort((a, b) => a.at - b.at);
}

/**
 * Data de emissão da certidão da matrícula. Na dúvida não chuta: uma data errada
 * faria o escritório confiar em uma matrícula vencida.
 */
export function readMatriculaEmission(input: { filename: string; text: string; uploadedOn: string }): MatriculaReading {
  const text = plain(input.text);
  const named = isNamedMatricula(input.filename);
  const closings = [...text.matchAll(CLOSING)];
  const isCertificate = /\bmatricula\b/.test(text) && /registro (?:geral )?de imoveis|oficio de registro|cartorio|serventia/.test(text) && closings.length > 0;
  if (!isCertificate) return { kind: named ? 'unsure' : 'other' };
  if (/nao (?:vale|serve|tem valor|possui valor|tem validade|possui validade) (?:como|de) certidao|simples (?:consulta|visualizacao)/.test(text)) return { kind: 'unsure' };

  const dates = datesIn(text).filter((item) => !VALIDITY.test(item.before) && !NORM.test(item.before));
  // A última data por extenso, logo depois do fecho e sem outra data no meio.
  const written = dates.filter((item) => item.written);
  const last = written.at(-1);
  const signed = last && closings.some(({ index }) =>
    index < last.at && last.at - index <= CLOSING_REACH && !written.some((item) => item.at > index && item.at < last.at && item.date !== last.date));
  const labelled = [...new Set(dates.filter((item) => LABEL.test(item.before)).map((item) => item.date))];
  if (!signed && labelled.length !== 1) return { kind: 'unsure' };

  const date = signed ? last.date : labelled[0]!;
  // Emitida depois de anexada, ou antes de um ato que está nela: a leitura saiu errada.
  if (date > input.uploadedOn || written.some((item) => item.date > date && item.date <= input.uploadedOn)) return { kind: 'unsure' };
  return { kind: 'issued', date };
}
