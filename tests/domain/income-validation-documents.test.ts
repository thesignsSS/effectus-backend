import { describe, expect, it } from 'vitest';
import {
  classifyIncomeDocument,
  incomeValidationTypeOf,
} from '../../src/app/domain/constants/income-validation-documents.js';

describe('tipo de cada documento para a validação de renda', () => {
  it('pelo nome do arquivo', () => {
    expect(classifyIncomeDocument('RG frente.jpg')).toBe('identidade');
    expect(classifyIncomeDocument('cnh-digital.pdf')).toBe('identidade');
    expect(classifyIncomeDocument('Contracheque outubro.pdf')).toBe('contracheque');
    expect(classifyIncomeDocument('holerite_09.pdf')).toBe('contracheque');
    expect(classifyIncomeDocument('Extrato Nubank 6 meses.pdf')).toBe('extrato_bancario');
    expect(classifyIncomeDocument('IRPF 2026.pdf')).toBe('imposto_renda');
    expect(classifyIncomeDocument('DARF.pdf')).toBe('darf');
    expect(classifyIncomeDocument('simulação caixa.pdf')).toBe('simulacao');
    expect(classifyIncomeDocument('Ficha cadastro CAIXA - MARIA.pdf')).toBe('ficha_cadastro');
    expect(classifyIncomeDocument('contrato social.pdf')).toBe('pj');
    expect(classifyIncomeDocument('carteira CREA.jpg')).toBe('conselho_classe');
    expect(classifyIncomeDocument('conta de luz.jpg')).toBe('comprovante_residencia');
    expect(classifyIncomeDocument('certidão de casamento.pdf')).toBe('certidao');
    expect(classifyIncomeDocument('extrato de pagamento de beneficio.pdf')).toBe('beneficio_inss');
  });

  it('sem pista no nome, pelo texto lido', () => {
    expect(classifyIncomeDocument('IMG_2031.jpg', 'REPÚBLICA FEDERATIVA DO BRASIL CARTEIRA NACIONAL DE HABILITAÇÃO')).toBe('identidade');
    expect(classifyIncomeDocument('doc1.pdf', 'DEMONSTRATIVO DE PAGAMENTO DE SALÁRIO Empresa X')).toBe('contracheque');
    expect(classifyIncomeDocument('doc2.pdf', 'Extrato de conta corrente Saldo anterior 1.000,00')).toBe('extrato_bancario');
    expect(classifyIncomeDocument('doc3.pdf', 'DECLARAÇÃO DE AJUSTE ANUAL IMPOSTO SOBRE A RENDA - PESSOA FÍSICA')).toBe('imposto_renda');
    expect(classifyIncomeDocument('IMG_2032.jpg', 'foto sem título')).toBe('outro');
  });
});

describe('formal, informal ou mista pelo cadastro lido', () => {
  it('olha todas as pessoas da proposta', () => {
    const formal = { 'Tipo de Fonte': 'JURÍDICA', 'Renda Bruta': '3000,00' };
    const informal = { 'Atividade da Renda Informal': 'CONFEITEIRO(A)' };
    expect(incomeValidationTypeOf([formal])).toBe('Renda formal');
    expect(incomeValidationTypeOf([informal])).toBe('Renda informal');
    expect(incomeValidationTypeOf([formal, informal])).toBe('Renda mista');
    expect(incomeValidationTypeOf([{ 'Característica da Renda': 'SEM RENDA' }])).toBeNull();
    expect(incomeValidationTypeOf([{}])).toBeNull();
  });
});
