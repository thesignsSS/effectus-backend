import { CAIXA_FORMAL_OCCUPATIONS, CAIXA_INCOME_PROOF_DOCUMENTS, CAIXA_INFORMAL_ACTIVITIES } from './caixa-option-lists.js';
import { closestInformalActivity } from './caixa-informal-income.js';
import type { CustomerRegistrationData } from './customer-registration-fields.constants.js';

/**
 * Conferência do Cadastro CAIXA antes de mandar ao robô: o que dá para pegar na
 * Effectus não deve ser descoberto só no CAIXA Aqui (PROP-598: ocupação da lista
 * errada, CEP que não existe nos Correios).
 */

/** Campo onde a Effectus escreve o que o operador precisa conferir. Enquanto tiver texto, não vai ao robô. */
export const REGISTRATION_ALERT_FIELD = 'Alertas do Cadastro';

/**
 * Trecho do alerta de CEP sem nenhum CEP válido para a rua do comprovante
 * (PROP-602: CEP geral da cidade, loteamento sem a rua). Com ele, o comprovante
 * de endereço vira pendência para o corretor.
 */
export const CEP_WITHOUT_VALID_STREET = 'não achei outro para esse endereço';

/**
 * Fim do aviso de CEP trocado com segurança (um só CEP dos Correios para a rua
 * no mesmo bairro e cidade, PROP-599): fica registrado, mas não trava o robô.
 */
export const CEP_SAFE_SWAP = 'único CEP dessa rua no bairro, não trava o robô';

/** Opções das listas do CAIXA Aqui, para o site sugerir em vez de texto livre. */
export const CAIXA_FIELD_OPTIONS: Partial<Record<keyof CustomerRegistrationData, readonly string[]>> = {
  'Tipo de Ocupação': ['FORMAL', 'INFORMAL'],
  'Ocupação da Renda Formal': CAIXA_FORMAL_OCCUPATIONS,
  'Atividade da Renda Informal': CAIXA_INFORMAL_ACTIVITIES,
  'Documento de Comprovante de Renda': CAIXA_INCOME_PROOF_DOCUMENTS,
};

/** "Ocupação" segue o Tipo de Ocupação: INFORMAL usa a lista informal, FORMAL a de cargos. */
export const CAIXA_OCCUPATION_OPTIONS = {
  FORMAL: CAIXA_FORMAL_OCCUPATIONS,
  INFORMAL: CAIXA_INFORMAL_ACTIVITIES,
} as const;

const plain = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();

const INFORMAL_BY_PLAIN = new Map(CAIXA_INFORMAL_ACTIVITIES.map((activity) => [plain(activity), activity]));
const isInformalType = (data: Partial<CustomerRegistrationData>) => plain(data['Tipo de Ocupação'] ?? '') === 'INFORMAL';

/**
 * Tipo de Ocupação INFORMAL com "Ocupação" de fora da lista informal (ex.: cargo
 * "TRABALHADOR DE FABRICACAO E PREPARACAO DE ALIMENTOS E BEBIDA" para uma confeiteira):
 * no CAIXA Aqui só aparece a lista informal e o robô escolheria qualquer uma.
 * Usa a atividade informal da proposta ou a mais parecida com a ocupação lida.
 */
export function fixOccupationByType(data: Partial<CustomerRegistrationData>): Partial<CustomerRegistrationData> {
  const occupation = data['Ocupação']?.trim() ?? '';

  if (!isInformalType(data) || !occupation || INFORMAL_BY_PLAIN.has(plain(occupation))) {
    return data;
  }

  const activity = INFORMAL_BY_PLAIN.get(plain(data['Atividade da Renda Informal'] ?? ''));
  const closest = activity || closestInformalActivity(occupation);
  return closest ? { ...data, 'Ocupação': closest } : data;
}

/** O que impede mandar ao robô e o operador precisa conferir (entra em "Faltam dados"). */
export function findConsistencyIssues(data: Partial<CustomerRegistrationData>): string[] {
  const issues: string[] = [];
  // Aviso de troca segura de CEP só informa: o resto dos alertas trava o envio.
  const alert = (data[REGISTRATION_ALERT_FIELD] ?? '')
    .split(/\s*;\s*/)
    .map((item) => item.trim())
    .filter((item) => item && !item.includes(CEP_SAFE_SWAP))
    .join('; ');

  if (alert) {
    issues.push(`Conferir: ${alert}`);
  }

  const occupation = data['Ocupação']?.trim() ?? '';

  if (isInformalType(data) && occupation && !INFORMAL_BY_PLAIN.has(plain(occupation))) {
    issues.push(`Ocupação "${occupation}" não está na lista INFORMAL da Caixa (Tipo de Ocupação INFORMAL)`);
  }

  return issues;
}

/** Junta um alerta novo aos que já existem, sem repetir. */
export function appendRegistrationAlert(current: string | undefined, alert: string): string {
  const alerts = (current ?? '')
    .split(/\s*;\s*/)
    .map((item) => item.trim())
    .filter(Boolean);

  if (!alerts.includes(alert)) {
    alerts.push(alert);
  }

  return alerts.join('; ').slice(0, 500);
}
