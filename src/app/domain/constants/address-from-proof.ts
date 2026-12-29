/**
 * Endereço pelo comprovante de residência quando a leitura principal o deixa
 * vazio (ex.: conta de telefone longa, com o endereço miúdo no cabeçalho).
 */
import { CustomerRegistrationData } from './customer-registration-fields.constants.js';

export const ADDRESS_FIELDS = [
  'CEP',
  'Endereço',
  'Número',
  'Complemento',
  'Bairro',
  'Município',
  'UF do Endereço',
  'Mês do Comprovante de Residência',
  'Ano do Comprovante de Residência',
] as const;

export type AddressField = (typeof ADDRESS_FIELDS)[number];
export type AddressData = Partial<Record<AddressField, string>>;

const UFS = new Set([
  'AC', 'AL', 'AM', 'AP', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MG', 'MS', 'MT', 'PA',
  'PB', 'PE', 'PI', 'PR', 'RJ', 'RN', 'RO', 'RR', 'RS', 'SC', 'SE', 'SP', 'TO',
]);

const filled = (value: string | undefined) => Boolean(value && value.trim());

/** "SN", "S/N", "SEM NUMERO": a leitura não achou número (ou o endereço não tem). */
export function isWithoutNumber(value: string | undefined): boolean {
  return /^(S\.?\s*\/?\s*N\.?|SEM\s*N(UMERO|º|O)?)$/i.test((value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim());
}

/**
 * Campo de endereço preenchido. "SN" no Número conta como vazio: a IA às vezes devolve
 * "SN" quando o número está no comprovante (PROP-600, conta da Enel rural), então o
 * texto do comprovante ainda é conferido; se ele também não tiver número, fica "SN".
 */
const filledAddress = (field: AddressField, value: string | undefined) =>
  filled(value) && !(field === 'Número' && isWithoutNumber(value));

/** Falta algum dado de endereço que o cadastro exige. */
export function isAddressIncomplete(data: Partial<CustomerRegistrationData>): boolean {
  return (['CEP', 'Endereço', 'Número', 'Bairro', 'Mês do Comprovante de Residência', 'Ano do Comprovante de Residência'] as const).some(
    (field) => !filledAddress(field, data[field]),
  );
}

const plain = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();

const PROOF_NAME = /ENDERE|RESID|COMPROV.*(LUZ|AGUA|ENERGIA|ENDER)|CONTA|FATURA|BOLETO|ENEL|CAGECE|COELCE|SABESP|CEMIG|CLARO|VIVO|\bTIM\b|\bOI\b|NET\b|INTERNET|TELEFON|AGUA|ENERGIA|LUZ/;
const PROOF_TEXT = /VENCIMENTO|FATURA|CONTA DE (ENERGIA|AGUA|LUZ)|CONSUMO|LEITURA ATUAL|TOTAL A PAGAR|SEGUNDA VIA|2A VIA|NOTA FISCAL/;
const ID_NAME = /\b(RG|CNH|CPF|IDENTIDADE|HABILITA|CTPS|CARTEIRA DE TRABALHO|CERTID|HOLERITE|CONTRACHEQUE|EXTRATO)\b/;

/** Documentos com cara de comprovante de residência, do mais provável ao menos. */
export function rankAddressProofs<T extends { filename: string; originalName?: string; text: string }>(documents: T[]): T[] {
  return documents
    .map((document) => {
      const name = plain(`${document.originalName ?? ''} ${document.filename}`);
      const text = plain(document.text.slice(0, 20_000));
      let score = 0;
      if (/ENDERE|RESID/.test(name)) score += 5;
      else if (PROOF_NAME.test(name)) score += 2;
      if (PROOF_TEXT.test(text)) score += 2;
      if (/\b\d{5}-?\d{3}\b/.test(text)) score += 1;
      if (ID_NAME.test(name)) score -= 4;
      return { document, score };
    })
    .filter(({ score }) => score >= 2)
    .sort((a, b) => b.score - a.score)
    .map(({ document }) => document);
}

const STREET = /^(R|RUA|AV|AVENIDA|TV|TR|TRAVESSA|AL|ALAMEDA|ROD|RODOVIA|EST|ESTRADA|PC|PRACA|PCA|VL|VILA|LOT|LOTEAMENTO|CONJ|CONJUNTO|QD|QUADRA|SITIO|SIT|BR|CE|RAMAL|BECO|LADEIRA|LD|SETOR|ST|LOCALIDADE|POVOADO|FAZENDA|FAZ|CHACARA|DISTRITO|ASSENTAMENTO)\b\.?\s+\S/;
/** Conta da Enel: "CEP: 62910-000" numa linha só, depois de "BAIRRO CIDADE UF". */
const CEP_ALONE = /^CEP:?\s*(\d{5})-?(\d{3})\b/;

/** Rua e número de uma linha: "SETOR SAO JOSE 00167 00167" → SETOR SAO JOSE + 167 (a Enel repete o número). */
function splitStreetNumber(street: string): { street: string; number?: string } {
  const number = street.match(/[, ]\s*(?:N[ºO°.]?\s*)?(\d{1,6}[A-Z]?|S\/?N)(?:\s+\1)?\s*(?:,.*)?$/);
  if (!number) return { street };
  return {
    street: street.slice(0, number.index).replace(/[,\s]+$/, ''),
    number: /S\/?N/.test(number[1]) ? 'SN' : number[1].replace(/^0+(?=\d)/, ''),
  };
}
const CEP_LINE = /\b(\d{5})-?(\d{3})\b\s*[-–]?\s*([A-Z][A-Z .'-]{1,40}?)\s*[-/]?\s*\b([A-Z]{2})\b/;

const MONTH_FIELD = 'Mês do Comprovante de Residência';
const YEAR_FIELD = 'Ano do Comprovante de Residência';
type ProofMonth = { month: string; year: string };
const order = ({ month, year }: ProofMonth) => Number(year) * 12 + Number(month);

/** Mês atual no horário do escritório ("12/2026"). */
export function currentProofMonth(today = new Date()): string {
  return today
    .toLocaleDateString('pt-BR', { month: '2-digit', year: 'numeric', timeZone: 'America/Fortaleza' })
    .replace(/\D/, '/');
}

const isFuture = (proof: ProofMonth, today: Date) => {
  const [month, year] = currentProofMonth(today).split('/') as [string, string];
  return order(proof) > order({ month, year });
};

const dueMonth = (text: string): ProofMonth | undefined => {
  const due = plain(text).match(/VENCIMENTO[^\d]{0,40}(\d{2})\/(\d{2})\/(\d{4})/);
  return due ? { month: due[2], year: due[3] } : undefined;
};
const referenceMonth = (text: string): ProofMonth | undefined => {
  const reference = plain(text).match(/(?:REFERENCIA|MES REF|PERIODO)[^\d]{0,30}(\d{2})\/(\d{4})/);
  return reference ? { month: reference[1], year: reference[2] } : undefined;
};

/** Mês de emissão (ou, sem ele, de referência) de uma conta que vence num mês que ainda não chegou. */
function issuedMonth(text: string, due: ProofMonth, today: Date): ProofMonth | undefined {
  const issued = [...plain(text).matchAll(/(?:EMISSAO|EMITID[AO])[^\d]{0,40}\d{2}\/(\d{2})\/(\d{4})/g)].map(
    ([, month, year]) => ({ month: month!, year: year! }),
  );
  const reference = referenceMonth(text);
  // A conta sai até 2 meses antes do vencimento: outra data (ex.: de um contrato) não serve.
  return [...issued, ...(reference ? [reference] : [])].find(
    (proof) => Number(proof.month) >= 1 && Number(proof.month) <= 12 && !isFuture(proof, today) && order(due) - order(proof) <= 2,
  );
}

/**
 * Regra do escritório (PROP-625): o mês do comprovante é o do vencimento, mas a Caixa
 * recusa mês que ainda não chegou; aí vale o da emissão. Sem achar a emissão no texto,
 * fica vazio (a leitura só do comprovante tenta de novo e, sem ela, o corretor é avisado).
 */
export function withoutFutureProofDate<T extends Partial<CustomerRegistrationData>>(
  data: T,
  documents: Array<{ filename: string; originalName?: string; text: string }>,
  today = new Date(),
): T {
  const due = { month: (data[MONTH_FIELD] ?? '').trim(), year: (data[YEAR_FIELD] ?? '').trim() };
  if (!/^\d{1,2}$/.test(due.month) || !/^\d{4}$/.test(due.year) || !isFuture(due, today)) return data;

  const proofs = rankAddressProofs(documents);
  const sameDue = proofs.filter(({ text }) => {
    const found = dueMonth(text);
    return found && order(found) === order(due);
  });
  const issued = (sameDue.length > 0 ? sameDue : proofs).map(({ text }) => issuedMonth(text, due, today)).find(Boolean);
  return { ...data, [MONTH_FIELD]: issued?.month ?? '', [YEAR_FIELD]: issued?.year ?? '' };
}

/**
 * Endereço pelo texto do comprovante: o bloco do destinatário ("NOME / RUA ... /
 * COMPLEMENTO / BAIRRO / 00000-000 CIDADE UF"). Prefere o bloco perto do nome
 * do cliente. Devolve só o que achou.
 */
export function parseAddressFromText(text: string, clientName = '', today = new Date()): AddressData {
  const lines = plain(text)
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const nameWords = plain(clientName).split(' ').filter((word) => word.length > 2);
  const nearName = (index: number) =>
    nameWords.length >= 2 &&
    lines
      .slice(Math.max(0, index - 6), index)
      .some((line) => line.includes(nameWords[0]) && line.includes(nameWords[nameWords.length - 1]));

  const candidates: Array<{ index: number; match: RegExpMatchArray }> = [];
  lines.forEach((line, index) => {
    const match = line.match(CEP_LINE);
    if (match && UFS.has(match[4])) candidates.push({ index, match });
  });

  const chosen = candidates.find(({ index }) => nearName(index)) ?? candidates[0];
  const result: AddressData = {};

  if (chosen) {
    const { index, match } = chosen;
    result.CEP = `${match[1]}${match[2]}`;
    result['Município'] = match[3].trim();
    result['UF do Endereço'] = match[4];

    // Linhas entre a rua e o CEP: rua (com número), complemento, bairro.
    // Só o que vem depois da linha do nome (o bloco do destinatário) e a rua mais perto do CEP.
    let block = lines.slice(Math.max(0, index - 5), index);
    const nameLine = nameWords.length >= 2
      ? block.map((line) => line.includes(nameWords[0]) && line.includes(nameWords[nameWords.length - 1])).lastIndexOf(true)
      : -1;
    if (nameLine >= 0) block = block.slice(nameLine + 1);
    const streetIndex = block.map((line) => STREET.test(line) && !CEP_LINE.test(line)).lastIndexOf(true);

    if (streetIndex >= 0) {
      const { street, number } = splitStreetNumber(block[streetIndex]);
      result['Endereço'] = street;
      if (number) result['Número'] = number;

      const after = block.slice(streetIndex + 1);
      if (after.length > 0) result['Bairro'] = after[after.length - 1];
      if (after.length > 1) result['Complemento'] = after.slice(0, -1).join(' ');
    }
  }

  // Conta da Enel: NOME / RUA NÚMERO NÚMERO / BAIRRO CIDADE UF / CEP: 00000-000.
  // Bairro e cidade vêm juntos na mesma linha: ficam para a IA e para o CEP.
  if (!chosen) {
    const cepIndex = lines.findIndex((line) => CEP_ALONE.test(line));
    const nameIndex = cepIndex > 0
      ? lines.slice(Math.max(0, cepIndex - 5), cepIndex).findIndex((line) => nameWords.length >= 2 && line.includes(nameWords[0]) && line.includes(nameWords[nameWords.length - 1]))
      : -1;

    if (cepIndex > 0 && nameIndex >= 0) {
      const match = lines[cepIndex].match(CEP_ALONE)!;
      result.CEP = `${match[1]}${match[2]}`;
      const uf = lines[cepIndex - 1].match(/\b([A-Z]{2})$/)?.[1];
      if (uf && UFS.has(uf)) result['UF do Endereço'] = uf;
      const start = Math.max(0, cepIndex - 5) + nameIndex + 1;
      const streetLine = lines.slice(start, cepIndex - 1)[0];
      if (streetLine) {
        const { street, number } = splitStreetNumber(streetLine);
        result['Endereço'] = street;
        if (number) result['Número'] = number;
      }
    }
  }

  const due = dueMonth(text);
  const proof = due && isFuture(due, today) ? issuedMonth(text, due, today) : (due ?? referenceMonth(text));

  if (proof) {
    result[MONTH_FIELD] = proof.month;
    result[YEAR_FIELD] = proof.year;
  }

  return result;
}

/** Preenche só os campos de endereço vazios. */
export function fillEmptyAddress(
  data: CustomerRegistrationData,
  found: AddressData,
  /** Campos que podem ser trocados mesmo preenchidos (vieram só da leitura local). */
  replaceable: ReadonlySet<AddressField> = new Set(),
): { data: CustomerRegistrationData; filled: AddressField[] } {
  const next = { ...data };
  const changed: AddressField[] = [];

  for (const field of ADDRESS_FIELDS) {
    const value = found[field]?.trim();
    if (value && next[field] !== value && (!filledAddress(field, next[field]) || replaceable.has(field))) {
      next[field] = value;
      changed.push(field);
    }
  }

  return { data: next, filled: changed };
}
