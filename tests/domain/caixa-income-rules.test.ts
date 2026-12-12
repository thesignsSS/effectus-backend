import { describe, expect, it } from 'vitest';
import {
  findIncomeIssues,
  INCOME_RULES_PROMPT,
  proofMonthIsValid,
} from '../../src/app/domain/constants/caixa-income-rules.js';

const today = new Date(2026, 11, 12); // 12/12/2026

describe('regras de renda da Caixa', () => {
  it('aceita comprovante do mês atual até 2 meses antes', () => {
    expect(proofMonthIsValid('12/2026', today)).toBe(true);
    expect(proofMonthIsValid('10/2026', today)).toBe(true);
    expect(proofMonthIsValid('15/11/2026', today)).toBe(true);
    expect(proofMonthIsValid('11/26', today)).toBe(true);
    expect(proofMonthIsValid('09/2026', today)).toBe(false);
    expect(proofMonthIsValid('01/2027', today)).toBe(false);
    expect(proofMonthIsValid('', today)).toBe(false);
  });

  it('pede comprovante atual quando o de renda está vencido', () => {
    const issues = findIncomeIssues(
      { 'Renda Bruta': '3000,00', 'Renda Líquida': '2500,00', 'Data do Comprovante de Renda': '08/2026' },
      today,
    );
    expect(issues).toEqual([
      'Comprovante de renda de 08/2026: a Caixa só aceita até 2 meses antes do mês atual (peça um comprovante atual)',
    ]);
  });

  it('pede a data do comprovante quando falta', () => {
    expect(findIncomeIssues({ 'Renda Bruta': '3000,00' }, today)).toEqual([
      'Data do Comprovante de Renda (mês/ano do documento)',
    ]);
  });

  it('confere ocupação e atividade nas listas da Caixa (sem ligar para acento)', () => {
    expect(
      findIncomeIssues(
        {
          'Renda Bruta': '3000,00',
          'Data do Comprovante de Renda': '11/2026',
          'Ocupação da Renda Formal': 'Professores de ensino superior',
          'Atividade da Renda Informal': 'VENDEDOR (DOMICILIO, AMBULANTES, BANCAS)',
        },
        today,
      ),
    ).toEqual([]);

    expect(
      findIncomeIssues(
        { 'Renda Bruta': '3000,00', 'Data do Comprovante de Renda': '11/2026', 'Ocupação da Renda Formal': 'CAIXA DE SUPERMERCADO' },
        today,
      ),
    ).toEqual(['Ocupação da Renda Formal "CAIXA DE SUPERMERCADO" não está na lista da Caixa']);
  });

  it('o alerta da leitura vira item a conferir', () => {
    expect(findIncomeIssues({ 'Alertas da Renda': 'benefício BPC/LOAS não é aceito como renda' }, today)).toEqual([
      'Renda: benefício BPC/LOAS não é aceito como renda',
    ]);
  });

  it('o prompt traz as listas e as contas da Caixa', () => {
    const prompt = INCOME_RULES_PROMPT.join(' ');
    expect(prompt).toContain('× 12,5');
    expect(prompt).toContain('EXTRATO DE FGTS');
    expect(prompt).toContain('PROPRIETARIO DE IMOVEL, RECEBENDO RENDIMENTO DE ALUGUEL');
    expect(prompt).toContain('CABELEIREIRO(A)');
  });
});
