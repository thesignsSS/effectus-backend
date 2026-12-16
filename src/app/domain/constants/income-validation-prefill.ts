import type { IncomeDocumentKind, IncomeValidationType } from './income-validation-documents.js';
import type { SimulationValues } from './simulation-values.js';

/**
 * Preenchimento da validação de renda pelo servidor (mesmas regras do site,
 * em ProposalIncomeValidationForm): o que entra em cada campo e espaço de
 * documento, sempre só no que estiver vazio.
 */

/** Chave da validação no form_data da proposta. */
export const INCOME_VALIDATION_KEY = 'validacao_renda';
/**
 * Marca "o sistema está preenchendo" (fora de validacao_renda, para não virar
 * comentário de auditoria). O site trava a tela enquanto ela existe.
 */
export const INCOME_VALIDATION_FILLING_KEY = '_preenchendoValidacaoRenda';
/** Marca mais velha que isso é de um preenchimento que caiu: a tela destrava. */
export const INCOME_VALIDATION_FILLING_MAX_MS = 5 * 60 * 1000;

export const DEFAULT_PRODUCTS = ['Conta', 'Cartão', 'Seguridade', 'Cadastramento de chave Pix'];
export const DEFAULT_SEGURIDADE_DETAILS = 'RD 720,00';

type FieldConfig = { id: string; optional?: boolean };

const COMMON_FIELDS: FieldConfig[] = [
  { id: 'registration_form' },
  { id: 'simulation_document' },
  { id: 'identity_document' },
];
const FORMAL_FIELDS: FieldConfig[] = [
  { id: 'formal_income_document' },
  { id: 'formal_income_proof_document', optional: true },
];
const INFORMAL_FIELDS: FieldConfig[] = [{ id: 'informal_income_document' }];
const PJ_FIELDS: FieldConfig[] = [{ id: 'pj_income_document', optional: true }];
const PROFESSIONAL_FIELDS: FieldConfig[] = [{ id: 'professional_registry_document', optional: true }];

export function documentFieldsFor(incomeType: IncomeValidationType): FieldConfig[] {
  const specific =
    incomeType === 'Renda formal'
      ? FORMAL_FIELDS
      : incomeType === 'Renda informal'
        ? [...INFORMAL_FIELDS, ...PJ_FIELDS, ...PROFESSIONAL_FIELDS]
        : [...FORMAL_FIELDS, ...INFORMAL_FIELDS, ...PJ_FIELDS, ...PROFESSIONAL_FIELDS];
  return [...COMMON_FIELDS, ...specific];
}

/** Espaço de cada tipo de documento; null: não entra sozinho. */
export function incomeValidationFieldFor(kind: IncomeDocumentKind, incomeType: IncomeValidationType): string | null {
  switch (kind) {
    case 'ficha_cadastro':
      return 'registration_form';
    case 'simulacao':
      return 'simulation_document';
    case 'identidade':
      return 'identity_document';
    case 'contracheque':
    case 'imposto_renda':
    case 'darf':
    case 'beneficio_inss':
      return incomeType === 'Renda informal' ? 'informal_income_document' : 'formal_income_document';
    case 'extrato_bancario':
      return incomeType === 'Renda formal' ? 'formal_income_proof_document' : 'informal_income_document';
    case 'pj':
      return incomeType === 'Renda formal' ? 'formal_income_proof_document' : 'pj_income_document';
    case 'conselho_classe':
      return incomeType === 'Renda formal' ? null : 'professional_registry_document';
    default:
      return null;
  }
}

export type SavedIncomeValidationDocument = {
  id?: string;
  name: string;
  sizeBytes?: number;
  source?: string;
  sourceProposalDocumentId?: string;
};

export type SavedIncomeValidation = {
  products?: string[];
  seguridadeDetails?: string;
  propertyValue?: string;
  downPaymentValue?: string;
  financedAmountValue?: string;
  financingInstallmentValue?: string;
  activityDescription?: string;
  incomeType?: IncomeValidationType;
  documentsByField?: Record<string, SavedIncomeValidationDocument[]>;
  finalized?: boolean;
  autoFilled?: boolean;
  /** Resumo do último preenchimento automático, mostrado no site. */
  autoFillNote?: string;
  [key: string]: unknown;
};

/** "R$ 120.000,00", no mesmo formato do campo do site. */
export function formatMoney(amount: number | undefined): string {
  return amount
    ? new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(amount)
    : '';
}

export type PrefillPlan = {
  /** Campos que mudam (só os vazios), já no formato salvo. */
  patch: Partial<SavedIncomeValidation>;
  /** Documentos da proposta a copiar e o espaço de cada um. */
  copies: Array<{ fieldId: string; documentId: string }>;
  /** O que foi feito, em frases curtas (vira o aviso no site). */
  notes: string[];
};

/**
 * O que preencher: produtos/seguridade padrão e tipo de renda (se nada foi
 * escolhido), valores da simulação/espelho, descrição da atividade e os
 * espaços de documento vazios. Na primeira vez entram também os opcionais;
 * depois só os obrigatórios (o opcional que alguém esvaziou fica vazio).
 */
export function planIncomeValidationPrefill(input: {
  saved: SavedIncomeValidation;
  incomeType: IncomeValidationType | null;
  values: SimulationValues & { activityDescription?: string };
  documents: Array<{ documentId: string; kind: IncomeDocumentKind }>;
  hasRegistrationForm: boolean;
}): PrefillPlan {
  const { saved } = input;
  const patch: Partial<SavedIncomeValidation> = {};
  const notes: string[] = [];
  const firstTime = saved.autoFilled !== true;

  if (!Array.isArray(saved.products) || saved.products.length === 0) {
    patch.products = [...DEFAULT_PRODUCTS];
  }
  if (saved.seguridadeDetails === undefined) {
    patch.seguridadeDetails = DEFAULT_SEGURIDADE_DETAILS;
  }

  const incomeType: IncomeValidationType = saved.incomeType ?? input.incomeType ?? 'Renda formal';
  if (!saved.incomeType) {
    patch.incomeType = incomeType;
    if (input.incomeType) notes.push(`Tipo de renda identificado pelo cadastro: ${input.incomeType}.`);
  }

  const filled: string[] = [];
  const fill = (key: keyof SavedIncomeValidation, value: string, label: string) => {
    const current = saved[key];
    if ((typeof current !== 'string' || !current.trim()) && value) {
      patch[key] = value;
      filled.push(label);
    }
  };
  fill('propertyValue', formatMoney(input.values.propertyValue), 'valor do imóvel');
  fill('downPaymentValue', formatMoney(input.values.downPaymentValue), 'entrada');
  fill('financedAmountValue', formatMoney(input.values.financedAmountValue), 'valor financiado');
  fill('financingInstallmentValue', formatMoney(input.values.financingInstallmentValue), 'prestação');
  fill('activityDescription', input.values.activityDescription ?? '', 'descrição da atividade');
  if (filled.length > 0) {
    notes.push(`Preenchido pela simulação/espelho e pelo cadastro: ${filled.join(', ')}.`);
  }

  const byField = saved.documentsByField ?? {};
  const used = new Set(
    Object.values(byField)
      .flat()
      .flatMap((file) => [file.sourceProposalDocumentId, file.id].filter((id): id is string => Boolean(id))),
  );
  const fields = documentFieldsFor(incomeType);
  const fieldIds = new Set(fields.map((field) => field.id));
  const optional = new Set(fields.filter((field) => field.optional).map((field) => field.id));
  const copies: PrefillPlan['copies'] = [];

  for (const document of input.documents) {
    const fieldId = incomeValidationFieldFor(document.kind, incomeType);
    if (
      !fieldId ||
      !fieldIds.has(fieldId) ||
      (!firstTime && optional.has(fieldId)) ||
      (byField[fieldId] ?? []).length > 0 ||
      used.has(document.documentId)
    ) {
      continue;
    }
    copies.push({ fieldId, documentId: document.documentId });
    used.add(document.documentId);
  }

  if (copies.length > 0) {
    notes.push(
      copies.length === 1
        ? '1 documento da proposta foi colocado no espaço certo.'
        : `${copies.length} documentos da proposta foram colocados nos espaços certos.`,
    );
  }

  if ((byField.registration_form ?? []).length === 0 && !input.hasRegistrationForm) {
    notes.push('A ficha cadastro do CAIXA Aqui não está na proposta: anexe no espaço "Ficha cadastro".');
  }

  if (firstTime) {
    patch.autoFilled = true;
  }

  return { patch, copies, notes };
}

/** Onde ficam guardadas as validações de rodadas anteriores (fora de validacao_renda). */
export const PREVIOUS_INCOME_VALIDATIONS_KEY = 'validacao_renda_anteriores';

/**
 * A proposta voltou para "Validação de Renda" e a validação anterior já foi
 * finalizada: abre uma nova rodada, em branco (o servidor preenche com os
 * documentos atuais), e guarda a anterior. Null: não há o que reabrir.
 */
export function reopenFinalizedIncomeValidation(
  formData: Record<string, unknown> | null | undefined,
  now = new Date(),
): Record<string, unknown> | null {
  const current = formData?.[INCOME_VALIDATION_KEY];
  if (!current || typeof current !== 'object' || (current as SavedIncomeValidation).finalized !== true) {
    return null;
  }
  const previous = Array.isArray(formData?.[PREVIOUS_INCOME_VALIDATIONS_KEY])
    ? (formData?.[PREVIOUS_INCOME_VALIDATIONS_KEY] as unknown[])
    : [];
  return {
    ...formData,
    [INCOME_VALIDATION_KEY]: {},
    [PREVIOUS_INCOME_VALIDATIONS_KEY]: [...previous, { ...(current as SavedIncomeValidation), reabertaEm: now.toISOString() }],
  };
}

/** Marca de preenchimento em andamento e ainda válida (não caiu). */
export function isIncomeValidationFilling(formData: Record<string, unknown> | null | undefined, now = Date.now()): boolean {
  const mark = formData?.[INCOME_VALIDATION_FILLING_KEY];
  const since = typeof mark === 'string' ? Date.parse(mark) : NaN;
  return Number.isFinite(since) && now - since < INCOME_VALIDATION_FILLING_MAX_MS;
}
