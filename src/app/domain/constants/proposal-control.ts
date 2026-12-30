import type { ProposalStatus } from '../interfaces/proposal-store.interface.js';
import type { CustomerRegistrationData } from './customer-registration-fields.constants.js';
import { readExtraIncomes } from './caixa-extra-incomes.js';
import { parseMoney } from './simulation-values.js';

/**
 * Página "Controle" (só administradores), no lugar das planilhas de controle de
 * clientes e de usados: cada coluna tem o valor que vem da proposta e, quando o
 * escritório digita outro, vale o digitado (apagar volta para o da proposta).
 */
export type ControlKind = 'clients' | 'used';
export type ControlCellType = 'text' | 'money' | 'date' | 'yesno' | 'status' | 'stage';
export type ControlValue = string | number | boolean | null;

export interface ControlColumn {
  key: string;
  label: string;
  type: ControlCellType;
  editable: boolean;
}

/** As planilhas até novembro/2026 ficaram como arquivo. */
export const CONTROL_FIRST_MONTH = '2026-12';

const column = (key: string, label: string, type: ControlCellType, editable = true): ControlColumn => ({
  key,
  label,
  type,
  editable,
});

/**
 * Etapa da proposta. O site muda pela rota da própria proposta (que avisa o corretor e
 * pede o motivo da pendência), por isso não é uma célula digitada do controle.
 */
const STAGE_COLUMN = column('etapa', 'Etapa', 'stage', false);

export const CONTROL_COLUMNS: Record<ControlKind, ControlColumn[]> = {
  clients: [
    column('data', 'Chegou em', 'date', false),
    column('corretor', 'Corretor', 'text', false),
    column('nome', 'Nome', 'text', false),
    column('cpf', 'CPF', 'text', false),
    STAGE_COLUMN,
    column('restricao', 'Restrição', 'text'),
    column('documentacao', 'Documentação', 'text'),
    column('tresAnos', '3 anos', 'yesno'),
    column('formal1', 'Formal 1', 'money'),
    column('formal2', 'Formal 2', 'money'),
    column('informal', 'Informal', 'money'),
    column('total', 'Formal + informal', 'money', false),
    column('status', 'Status', 'status'),
    column('valorFinanciamento', 'Financiamento aprovado', 'money'),
    column('valorParcela', 'Parcela aprovada', 'money'),
    column('impostoRenda', 'Imposto de renda', 'yesno'),
    column('continuidade', 'Continuidade', 'yesno'),
  ],
  used: [
    column('data', 'Data', 'date', false),
    column('nome', 'Cliente', 'text', false),
    column('corretor', 'Corretor', 'text', false),
    column('cpf', 'CPF', 'text', false),
    STAGE_COLUMN,
    column('detalhe', 'Detalhe', 'text'),
    column('conformidade', 'Conformidade', 'yesno'),
    column('valorFinanciado', 'Valor do financiamento', 'money'),
    column('matriculaEmissao', 'Emissão da matrícula', 'date'),
    column('matriculaVencimento', 'Vencimento da matrícula', 'date'),
    column('subsidio', 'Subsídio', 'yesno'),
    column('laudoValidade', 'Validade do laudo', 'date'),
    column('avaliacaoValidade', 'Validade da avaliação', 'date'),
    column('fichasAssinadas', 'Fichas assinadas', 'yesno'),
    column('dataAssinatura', 'Data da assinatura', 'date'),
    column('docsVendedor', 'Docs do vendedor', 'yesno'),
    column('observacao', 'Observação', 'text'),
  ],
};

export const CONTROL_STATUSES = [
  'EM ANÁLISE',
  'AGUARDANDO DOC',
  'AGUARDANDO QV',
  'BLOQUEADO',
  'CONDICIONADO',
  'APROVADO',
  'REPROVADO',
] as const;

const EDITABLE = new Map(
  Object.values(CONTROL_COLUMNS)
    .flat()
    .filter((item) => item.editable)
    .map((item) => [item.key, item]),
);

export type ControlData = Record<string, ControlValue>;

/** O que o sistema sabe da proposta para montar a linha. */
export interface ControlProposal {
  id: string;
  code: string;
  status: ProposalStatus;
  brokerUserId: string;
  brokerName: string;
  clientName: string;
  clientCpf: string;
  propertyType: string;
  propertyCity: string;
  createdAt: string;
  incomeValidation?: Record<string, unknown> | null;
  comments: Array<{ type?: string; message?: string }>;
  registration?: { status: string; people: Array<Partial<CustomerRegistrationData>> } | null;
  /** E-mail "Autorizar QV" enviado e ainda sem resposta. */
  waitingQv?: boolean;
  laudoValidity?: string | null;
}

export interface ControlRow {
  /** Linha guardada (null enquanto ninguém digitou nada). */
  controlId: string | null;
  proposalId: string | null;
  proposalCode: string | null;
  values: Record<string, ControlValue>;
  /** Colunas em que vale o que o escritório digitou. */
  manual: string[];
}

const plain = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
const DAY_MS = 24 * 60 * 60 * 1000;

export const officeDate = (date: Date) => date.toLocaleDateString('en-CA', { timeZone: 'America/Fortaleza' });

/** "10/12/2026" ou "2026-12-10" → "2026-12-10"; data que não existe vira null. */
export function toIsoDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const br = value.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  const iso = br
    ? `${br[3]}-${br[2]!.padStart(2, '0')}-${br[1]!.padStart(2, '0')}`
    : value.trim().match(/^\d{4}-\d{2}-\d{2}/)?.[0];
  if (!iso) return null;
  const date = new Date(`${iso}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso) ? iso : null;
}

const addDays = (iso: string, days: number) =>
  new Date(new Date(`${iso}T12:00:00Z`).getTime() + days * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) =>
  Math.round((new Date(`${to}T12:00:00Z`).getTime() - new Date(`${from}T12:00:00Z`).getTime()) / DAY_MS);

const cents = (value: number) => Math.round(value * 100) / 100;

/** Status da proposta na linguagem da planilha. Depois de aprovado, continua APROVADO. */
export function controlStatus(proposal: ControlProposal): string {
  const { status } = proposal;
  if (status === 'reprovado') return 'REPROVADO';

  if (status === 'em_analise' || status === 'pendente' || status === 'condicionado') {
    if (proposal.waitingQv) return 'AGUARDANDO QV';
    if (status !== 'condicionado' && proposal.registration?.status === 'blocked') return 'BLOQUEADO';
    return status === 'em_analise' ? 'EM ANÁLISE' : status === 'pendente' ? 'AGUARDANDO DOC' : 'CONDICIONADO';
  }

  return 'APROVADO';
}

const BEFORE_CONTINUITY: ProposalStatus[] = ['em_analise', 'pendente', 'condicionado', 'reprovado', 'aprovado'];

/**
 * Continuidade: o processo já seguiu (validação de renda, formulários...) ou alguém
 * escreveu num comentário que pode dar continuidade. "Não dar continuidade" e
 * pergunta não contam; vale o último comentário que fala nisso.
 */
export function hasContinuity(proposal: Pick<ControlProposal, 'status' | 'comments'>): boolean {
  if (!BEFORE_CONTINUITY.includes(proposal.status)) return true;

  for (const comment of [...proposal.comments].reverse()) {
    if (comment.type === 'audit' || comment.type === 'pending_reason') continue;
    const sentences = plain(comment.message ?? '').split(/(?<=[.!?\n])/).reverse();
    for (const sentence of sentences) {
      if (!/\bCONTINUIDADE\b|\bPODE(?:MOS)? (?:SEGUIR|PROSSEGUIR|CONTINUAR)\b/.test(sentence)) continue;
      if (sentence.includes('?')) continue;
      return !/\b(?:NAO|SEM|AGUARD\w*|ANTES|QUANDO|DEPOIS|SE)\b/.test(sentence);
    }
  }

  return false;
}

const CLT_PROOF = /HOLERITE|CONTRACHEQUE|CONTRA.?CHEQUE|CARTEIRA DE TRABALHO|CTPS/;
const PUBLIC_EMPLOYER = /PREFEITURA|MUNICIP|GOVERNO|ESTADO DO|SECRETARIA|TRIBUNAL|EXERCITO|MARINHA|AERONAUTICA|POLICIA|INSS/;

/**
 * 3 anos de FGTS: só o contrato atual dá para somar pelo Cadastro CAIXA. Com 3 anos
 * ou mais nele, é "sim"; com menos, os contratos anteriores podem completar, então
 * fica para alguém conferir na carteira de trabalho ou no extrato do FGTS.
 */
export function threeYearsOfFgts(data: Partial<CustomerRegistrationData>, today: string): true | null {
  const incomes = [data, ...readExtraIncomes(data).map(({ income }) => income as Partial<CustomerRegistrationData>)];
  const enough = incomes.some((income) => {
    const start = toIsoDate(income['Data de Admissão']);
    return (
      start &&
      CLT_PROOF.test(plain(income['Documento de Comprovante de Renda'] ?? '')) &&
      !PUBLIC_EMPLOYER.test(plain(income['Nome da Fonte Pagadora'] ?? '')) &&
      `${Number(start.slice(0, 4)) + 3}${start.slice(4)}` <= today
    );
  });
  return enough ? true : null;
}

/** Financiamento de 80% do valor do imóvel escrito em Documentação ("usado 225mil" → 180.000). */
export function financingFromPropertyText(text: string): number | null {
  const found = plain(text).match(/\b(\d{2,3})\s*(?:MIL|M)?\b/);
  const thousands = Number(found?.[1]);
  return thousands >= 80 && thousands <= 999 ? thousands * 800 : null;
}

const CONFORMITY_DONE: ProposalStatus[] = [
  'agendamento_agencia',
  'itbi',
  'assinatura_contrato',
  'registro',
  'finalizado',
];

/** Situações em que a proposta de usado entra sozinha no controle de usados. */
export const USED_STATUSES: ProposalStatus[] = [
  'validacao_renda',
  'formularios',
  'aguardando_reserva',
  'conformidade',
  'agendamento_agencia',
  'itbi',
  'assinatura_contrato',
];

export const isUsedProperty = (type: string) => /USADO/.test(plain(type));

export function belongsToUsed(proposal: ControlProposal, data: ControlData): boolean {
  // Fora destas etapas a linha some da lista, também a importada; os dados ficam guardados e ela volta com a etapa.
  if (!USED_STATUSES.includes(proposal.status)) return false;
  return typeof data.usados === 'boolean' ? data.usados : isUsedProperty(proposal.propertyType);
}

function automaticValues(kind: ControlKind, proposal: ControlProposal, data: ControlData, today: string): ControlData {
  const validation = proposal.incomeValidation ?? {};
  const financed = parseMoney(validation.financedAmountValue) ?? null;
  const base: ControlData = {
    data: officeDate(new Date(proposal.createdAt)),
    corretor: proposal.brokerName,
    nome: proposal.clientName,
    cpf: proposal.clientCpf.replace(/\D/g, ''),
    etapa: proposal.status,
  };

  if (kind === 'used') {
    const issued = toIsoDate(data.matriculaEmissao);
    return {
      ...base,
      conformidade: CONFORMITY_DONE.includes(proposal.status) ? true : null,
      valorFinanciado: financed,
      // A matrícula vale 30 dias a partir da emissão.
      matriculaVencimento: issued ? addDays(issued, MATRICULA_VALID_DAYS) : null,
      laudoValidade: toIsoDate(proposal.laudoValidity),
    };
  }

  const people = proposal.registration?.people ?? [];
  const formal = people.flatMap((person) =>
    [person, ...readExtraIncomes(person).map(({ income }) => income as Partial<CustomerRegistrationData>)].flatMap(
      (income) => parseMoney(income['Renda Bruta']) ?? [],
    ),
  );
  const informal = people.flatMap((person) => parseMoney(person['Renda Informal Líquida Mensal']) ?? []);
  const sum = (values: number[]) => (values.length > 0 ? cents(values.reduce((total, value) => total + value, 0)) : null);
  const proofs = people.flatMap((person) => [
    person['Documento de Comprovante de Renda'] ?? '',
    ...readExtraIncomes(person).map(({ income }) => income['Documento de Comprovante de Renda'] ?? ''),
  ]);
  const documentacao = [proposal.propertyType, proposal.propertyCity].filter(Boolean).join(' · ');
  const typed = typeof data.documentacao === 'string' ? data.documentacao : '';

  return {
    ...base,
    documentacao,
    tresAnos: people.some((person) => threeYearsOfFgts(person, today)) ? true : null,
    formal1: formal[0] ?? null,
    // Da 2ª em diante juntas, para a soma bater com três rendas ou mais.
    formal2: sum(formal.slice(1)),
    informal: sum(informal),
    status: controlStatus(proposal),
    valorFinanciamento: financed ?? financingFromPropertyText(typed),
    valorParcela: parseMoney(validation.financingInstallmentValue) ?? null,
    impostoRenda: people.length > 0 ? proofs.some((proof) => /IMPOSTO|IRPF/.test(plain(proof))) : null,
    continuidade: hasContinuity(proposal),
  };
}

const filled = (value: ControlValue | undefined): value is string | number | boolean =>
  value !== undefined && value !== null && value !== '';

export function buildControlRow(
  kind: ControlKind,
  control: { id: string; data: ControlData } | null,
  proposal: ControlProposal | null,
  today = officeDate(new Date()),
): ControlRow {
  const data = control?.data ?? {};
  const automatic = proposal ? automaticValues(kind, proposal, data, today) : {};
  const values: Record<string, ControlValue> = {};
  const manual: string[] = [];

  for (const { key, editable } of CONTROL_COLUMNS[kind]) {
    // Linha sem proposta (importada): nome, CPF, corretor e data também são os guardados.
    let typed = filled(data[key]) && (editable || !proposal);
    // Status marcado à mão só vale enquanto a proposta não muda de situação.
    if (key === 'status' && proposal && data.statusBase !== proposal.status) typed = false;
    values[key] = typed ? data[key]! : (automatic[key] ?? null);
    if (typed && proposal) manual.push(key);
  }

  if (kind === 'clients') {
    values.total = cents(
      ['formal1', 'formal2', 'informal'].reduce((total, key) => total + (Number(values[key]) || 0), 0),
    );
  } else if (!proposal && !values.matriculaVencimento) {
    const issued = toIsoDate(data.matriculaEmissao);
    values.matriculaVencimento = issued ? addDays(issued, MATRICULA_VALID_DAYS) : null;
  }

  return {
    controlId: control?.id ?? null,
    proposalId: proposal?.id ?? null,
    proposalCode: proposal?.code ?? null,
    values,
    manual,
  };
}

/** Confere e aplica o que foi digitado numa célula. Vazio apaga e volta ao valor da proposta. */
export function applyControlEdit(
  data: ControlData,
  key: string,
  value: unknown,
  proposalStatus?: ProposalStatus,
): ControlData {
  const next = { ...data };
  if (key === 'usados') {
    if (typeof value !== 'boolean') throw new Error('Valor inválido para "usados"');
    return { ...next, usados: value };
  }

  const definition = EDITABLE.get(key);
  if (!definition) throw new Error('Coluna inválida');

  if (value === null || value === undefined || value === '') {
    delete next[key];
    if (key === 'status') delete next.statusBase;
    return next;
  }

  const invalid = () => new Error(`Valor inválido em "${definition.label}"`);

  if (definition.type === 'yesno') {
    if (typeof value !== 'boolean') throw invalid();
    next[key] = value;
  } else if (definition.type === 'money') {
    const zero = typeof value === 'number' ? value === 0 : /^\s*(?:R\$\s*)?0+(?:[.,]0+)?\s*$/.test(String(value));
    const amount = zero ? 0 : parseMoney(value);
    if (amount === undefined || /^\s*-/.test(String(value))) throw invalid();
    next[key] = amount;
  } else if (definition.type === 'date') {
    const date = toIsoDate(value);
    if (!date) throw invalid();
    next[key] = date;
    // Matrícula nova: o vencimento digitado para a antiga deixa de valer.
    if (key === 'matriculaEmissao') delete next.matriculaVencimento;
  } else if (definition.type === 'status') {
    if (!(CONTROL_STATUSES as readonly unknown[]).includes(value)) throw invalid();
    next.status = value as string;
    if (proposalStatus) next.statusBase = proposalStatus;
  } else {
    if (typeof value !== 'string') throw invalid();
    next[key] = value.trim().slice(0, 500);
  }

  return next;
}

export const MATRICULA_VALID_DAYS = 30;
export const MATRICULA_WARN_DAYS = 5;
export const matriculaDue = (issued: string) => addDays(issued, MATRICULA_VALID_DAYS);

/** Com o contrato assinado, a matrícula não precisa mais ser renovada. */
const MATRICULA_NOT_NEEDED: ProposalStatus[] = ['reprovado', 'assinatura_contrato', 'registro', 'finalizado'];

export const matriculaStillNeeded = (status: ProposalStatus) => !MATRICULA_NOT_NEEDED.includes(status);

/** Marca de "já pedida" quando a proposta não tem matrícula nenhuma. */
export const MATRICULA_MISSING = 'falta';

/**
 * Matrícula que o corretor precisa mandar: a que falta, a vencida e a que vence em até
 * 5 dias. Devolve o vencimento (ou MATRICULA_MISSING) para pedir uma vez só cada uma.
 */
export function matriculaToRequest(row: ControlRow, data: ControlData, status: ProposalStatus, today: string): string | null {
  const due = toIsoDate(row.values.matriculaVencimento) ?? MATRICULA_MISSING;
  if (data.matriculaPedida === due || !matriculaStillNeeded(status)) return null;
  return due === MATRICULA_MISSING || daysBetween(today, due) <= MATRICULA_WARN_DAYS ? due : null;
}

export function matriculaRequestMessage(due: string, today: string): string {
  if (due === MATRICULA_MISSING) {
    return `Não encontramos a matrícula atualizada do imóvel nesta proposta. Peça no cartório a certidão de inteiro teor (ela vale ${MATRICULA_VALID_DAYS} dias a partir da emissão) e anexe na aba Imóvel.`;
  }
  const [year, month, day] = due.split('-');
  const left = daysBetween(today, due);
  const when = left < 0 ? 'venceu em' : left === 0 ? 'vence hoje,' : 'vence em';
  return `A matrícula do imóvel ${when} ${day}/${month}/${year} (ela vale ${MATRICULA_VALID_DAYS} dias a partir da emissão). Peça uma matrícula atualizada no cartório e anexe na aba Imóvel da proposta.`;
}

// ---------------------------------------------------------------- importação

export interface ImportedRow {
  cpf: string;
  name: string;
  /** Só colunas que o escritório digita. */
  data: ControlData;
  /** Dados da linha quando ela não tem proposta no sistema. */
  base: ControlData;
}

const HEADERS: Record<ControlKind, Array<[RegExp, string]>> = {
  clients: [
    [/^CORRETOR$/, 'corretor'],
    [/^NOME/, 'nome'],
    [/^CPF$/, 'cpf'],
    [/^RESTRICAO$/, 'restricao'],
    [/^DOCUMENTACAO$/, 'documentacao'],
    [/^3 ANOS$/, 'tresAnos'],
    [/^FORMAL 1\b/, 'formal1'],
    [/^FORMAL 2\b/, 'formal2'],
    [/^INFORMAL\b/, 'informal'],
    [/^STATUS$/, 'status'],
    [/^VL DE FINAN/, 'valorFinanciamento'],
    [/^VL DE PARC/, 'valorParcela'],
    [/^IMPOSTO DE RENDA$/, 'impostoRenda'],
    [/^CONTINUIDADE$/, 'continuidade'],
  ],
  used: [
    [/^(?:COLUNA 1|DATA)$/, 'data'],
    [/^NOME/, 'nome'],
    [/^CORRETOR$/, 'corretor'],
    [/^CPF$/, 'cpf'],
    [/^STATUS$/, 'detalhe'],
    [/^CONFOR/, 'conformidade'],
    [/^VALOR DO FIN/, 'valorFinanciado'],
    [/^VENC DA MATRICULA$/, 'matriculaVencimento'],
    [/^SUBSIDIO$/, 'subsidio'],
    [/^VALI LAUDO$/, 'laudoValidade'],
    [/^VALI AVALIACAO$/, 'avaliacaoValidade'],
    [/^FICHAS ASSINADAS$/, 'fichasAssinadas'],
    [/^DATA ASSINATURA$/, 'dataAssinatura'],
    [/^DOCS VENDEDOR$/, 'docsVendedor'],
    [/^OBSERVACAO$/, 'observacao'],
  ],
};

/** Texto copiado da planilha (colunas separadas por TAB; célula com quebra de linha vem entre aspas). */
export function splitPastedTable(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else quoted = false;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === '\t') {
      row.push(cell);
      cell = '';
    } else if (char === '\n') {
      rows.push([...row, cell]);
      row = [];
      cell = '';
    } else if (char !== '\r') cell += char;
  }

  if (cell || row.length > 0) rows.push([...row, cell]);
  return rows.map((cells) => cells.map((item) => item.replace(/\s+/g, ' ').trim()));
}

/** Lê a planilha colada. Reconhece qual das duas é pelos títulos das colunas. */
export function parseControlSheet(text: string): { kind: ControlKind; rows: ImportedRow[]; ignored: number } {
  const table = splitPastedTable(text);
  const headerIndex = table.slice(0, 10).findIndex((cells) => {
    const titles = cells.map(plain);
    return titles.includes('CPF') && titles.some((title) => title.startsWith('NOME'));
  });
  if (headerIndex < 0) {
    throw new Error('Não achei os títulos das colunas. Copie a planilha inteira, com a linha dos títulos (Ctrl+A e Ctrl+C).');
  }

  const titles = table[headerIndex]!.map(plain);
  const kind: ControlKind = titles.some((title) => title.startsWith('VENC DA MATRICULA')) ? 'used' : 'clients';
  const keys = titles.map((title) => HEADERS[kind].find(([pattern]) => pattern.test(title))?.[1]);
  const rows: ImportedRow[] = [];
  let ignored = 0;

  for (const cells of table.slice(headerIndex + 1)) {
    const read = Object.fromEntries(keys.flatMap((key, index) => (key ? [[key, cells[index] ?? '']] : [])));
    const digits = (read.cpf ?? '').replace(/\D/g, '');
    if (!read.nome && !digits) continue;
    if (!read.nome || digits.length < 8 || digits.length > 11) {
      ignored += 1;
      continue;
    }

    const cpf = digits.padStart(11, '0');
    let data: ControlData = {};
    for (const [key, raw] of Object.entries(read)) {
      const definition = EDITABLE.get(key);
      if (!definition || !raw) continue;
      const word = plain(raw);
      const value = definition.type === 'yesno' ? (word === 'SIM' ? true : word === 'NAO' ? false : null) : raw;
      if (value === null || (definition.type === 'money' && !parseMoney(raw))) continue;
      try {
        data = applyControlEdit(data, key, definition.type === 'status' ? raw.toUpperCase() : value);
      } catch {
        // Célula com texto fora do formato da coluna: fica vazia para o escritório conferir.
      }
    }

    const base: ControlData = { nome: read.nome, cpf, corretor: read.corretor ?? '' };
    const date = toIsoDate(read.data);
    if (date) base.data = date;
    rows.push({ cpf, name: read.nome, data, base });
  }

  return { kind, rows, ignored };
}

/** O que a proposta já mostra sozinha não é copiado da planilha, para continuar se atualizando. */
const FROM_PROPOSAL = new Set(['status', 'formal1', 'formal2', 'informal', 'impostoRenda', 'continuidade', 'tresAnos', 'valorParcela', 'valorFinanciado', 'laudoValidade', 'conformidade']);

/** Junta a linha da planilha: nunca troca o que já foi digitado no sistema. */
export function mergeImported(kind: ControlKind, current: ControlData, imported: ImportedRow, row: ControlRow | null): ControlData {
  const next: ControlData = { ...(row ? {} : imported.base), ...current };

  for (const [key, value] of Object.entries(imported.data)) {
    if (filled(current[key])) continue;
    const shown = row?.values[key];
    // Status é sempre o da proposta; nas outras, a planilha só completa o que falta.
    if (row && key === 'status') continue;
    if (row && FROM_PROPOSAL.has(key)) {
      if (typeof value === 'boolean' ? shown === true || shown === value : filled(shown)) continue;
    }
    next[key] = value;
  }

  if (kind === 'used' && row) next.usados = true;
  return next;
}
