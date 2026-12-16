import { describe, expect, it } from 'vitest';
import {
  isIncomeValidationFilling,
  planIncomeValidationPrefill,
} from '../../src/app/domain/constants/income-validation-prefill.js';

const docs = [
  { documentId: 'cnh', kind: 'identidade' as const },
  { documentId: 'cc1', kind: 'contracheque' as const },
  { documentId: 'cc2', kind: 'contracheque' as const },
  { documentId: 'ext', kind: 'extrato_bancario' as const },
  { documentId: 'mat', kind: 'imovel' as const },
  { documentId: 'sim', kind: 'simulacao' as const },
];

describe('preenchimento da validação de renda pelo servidor', () => {
  it('validação nova: padrões, tipo, valores, descrição e todos os espaços', () => {
    const plan = planIncomeValidationPrefill({
      saved: {},
      incomeType: 'Renda formal',
      values: { propertyValue: 120000, financingInstallmentValue: 369.93, activityDescription: 'AUXILIAR na EMPRESA X' },
      documents: docs,
      hasRegistrationForm: false,
    });

    expect(plan.patch).toMatchObject({
      products: ['Conta', 'Cartão', 'Seguridade', 'Cadastramento de chave Pix'],
      seguridadeDetails: 'RD 720,00',
      incomeType: 'Renda formal',
      activityDescription: 'AUXILIAR na EMPRESA X',
      autoFilled: true,
    });
    expect(plan.patch.propertyValue?.replace(/\s/g, ' ')).toBe('R$ 120.000,00');
    expect(plan.patch.financingInstallmentValue?.replace(/\s/g, ' ')).toBe('R$ 369,93');
    expect(plan.patch).not.toHaveProperty('downPaymentValue');
    expect(plan.copies).toEqual([
      { fieldId: 'identity_document', documentId: 'cnh' },
      { fieldId: 'formal_income_document', documentId: 'cc1' },
      { fieldId: 'formal_income_document', documentId: 'cc2' },
      { fieldId: 'formal_income_proof_document', documentId: 'ext' },
      { fieldId: 'simulation_document', documentId: 'sim' },
    ]);
    expect(plan.notes.join(' ')).toContain('ficha cadastro do CAIXA Aqui não está na proposta');
  });

  it('não troca o que já está preenchido; depois da 1ª vez, opcional vazio fica vazio', () => {
    const plan = planIncomeValidationPrefill({
      saved: {
        autoFilled: true,
        products: ['Conta'],
        seguridadeDetails: '',
        incomeType: 'Renda formal',
        propertyValue: 'R$ 1,00',
        documentsByField: { identity_document: [{ name: 'rg.pdf', sourceProposalDocumentId: 'outro' }] },
      },
      incomeType: 'Renda informal',
      values: { propertyValue: 120000 },
      documents: docs,
      hasRegistrationForm: true,
    });

    expect(plan.patch).toEqual({});
    expect(plan.copies).toEqual([
      { fieldId: 'formal_income_document', documentId: 'cc1' },
      { fieldId: 'formal_income_document', documentId: 'cc2' },
      { fieldId: 'simulation_document', documentId: 'sim' },
    ]);
  });

  it('marca de preenchimento vale por 5 minutos', () => {
    const now = Date.parse('2026-12-16T12:00:00Z');
    expect(isIncomeValidationFilling({ _preenchendoValidacaoRenda: '2026-12-16T11:58:00Z' }, now)).toBe(true);
    expect(isIncomeValidationFilling({ _preenchendoValidacaoRenda: '2026-12-16T11:50:00Z' }, now)).toBe(false);
    expect(isIncomeValidationFilling({}, now)).toBe(false);
  });
});
