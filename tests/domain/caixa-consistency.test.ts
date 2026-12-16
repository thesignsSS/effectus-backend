import { describe, expect, it } from 'vitest';
import {
  appendRegistrationAlert,
  findConsistencyIssues,
  fixOccupationByType,
} from '../../src/app/domain/constants/caixa-consistency.js';
import { applyCaixaExtractionRules, findMissingCaixaFields } from '../../src/app/domain/constants/caixa-registration-rules.js';

describe('conferência do Cadastro CAIXA', () => {
  it('Tipo INFORMAL usa "Ocupação" da lista informal (PROP-598: confeiteira não vira AÇOUGUEIRO)', () => {
    const fixed = fixOccupationByType({
      'Tipo de Ocupação': 'INFORMAL',
      'Ocupação': 'TRABALHADOR DE FABRICACAO E PREPARACAO DE ALIMENTOS E BEBIDA',
      'Atividade da Renda Informal': 'CONFEITEIRO(A)',
    });
    expect(fixed['Ocupação']).toBe('CONFEITEIRO(A)');
  });

  it('sem atividade informal, procura a mais parecida com a ocupação lida', () => {
    expect(fixOccupationByType({ 'Tipo de Ocupação': 'INFORMAL', 'Ocupação': 'confeiteira' })['Ocupação']).toBe('CONFEITEIRO(A)');
  });

  it('Tipo FORMAL não é mexido', () => {
    const data = { 'Tipo de Ocupação': 'FORMAL', 'Ocupação': 'VENDEDOR DE COMERCIO VAREJISTA E ATACADISTA' };
    expect(fixOccupationByType(data)).toEqual(data);
  });

  it('a leitura já sai com a ocupação da lista certa', () => {
    const data = applyCaixaExtractionRules(
      {
        'Tipo de Ocupação': 'INFORMAL',
        'Ocupação': 'TRABALHADOR DE FABRICACAO E PREPARACAO DE ALIMENTOS E BEBIDA',
        'Atividade da Renda Informal': 'CONFEITEIRO(A)',
      },
      { hasCivilCertificate: false },
    );
    expect(data['Ocupação']).toBe('CONFEITEIRO(A)');
  });

  it('ocupação fora da lista informal e alertas da Effectus seguram o robô', () => {
    const issues = findConsistencyIssues({
      'Tipo de Ocupação': 'INFORMAL',
      'Ocupação': 'ASTRONAUTA',
      'Alertas do Cadastro': 'o CEP 60873-640 não existe nos Correios',
    });
    expect(issues).toEqual([
      'Conferir: o CEP 60873-640 não existe nos Correios',
      'Ocupação "ASTRONAUTA" não está na lista INFORMAL da Caixa (Tipo de Ocupação INFORMAL)',
    ]);
    expect(findMissingCaixaFields({ 'Característica da Renda': 'SEM RENDA', 'Alertas do Cadastro': 'x' })).toContain('Conferir: x');
  });

  it('junta alertas sem repetir', () => {
    expect(appendRegistrationAlert('a', 'b')).toBe('a; b');
    expect(appendRegistrationAlert('a; b', 'a')).toBe('a; b');
    expect(appendRegistrationAlert('', 'a')).toBe('a');
  });
});
