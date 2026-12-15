import { describe, expect, it } from 'vitest';
import { closestFormalOccupation, findIncomeIssues } from '../../src/app/domain/constants/caixa-income-rules.js';
import { CAIXA_FORMAL_OCCUPATIONS } from '../../src/app/domain/constants/caixa-option-lists.js';
import { applyCaixaExtractionRules } from '../../src/app/domain/constants/caixa-registration-rules.js';

describe('ocupação mais próxima da lista da Caixa', () => {
  it.each([
    ['SERVICOS GERAIS', 'PORTEIRO DE EDIFICIO ASCENSORISTA GARAGISTA E FAXINEIRO'],
    ['Serviços Gerais', 'PORTEIRO DE EDIFICIO ASCENSORISTA GARAGISTA E FAXINEIRO'],
    ['SERVENTE', 'PORTEIRO DE EDIFICIO ASCENSORISTA GARAGISTA E FAXINEIRO'],
    ['SERVENTE DE OBRA', 'TRABALHADOR DE CONSTRUCAO CIVIL'],
    ['PEDREIRO', 'TRABALHADOR DE CONSTRUCAO CIVIL'],
    ['AUXILIAR ADMINISTRATIVO', 'AUXILIAR DE ESCRITORIO E ASSEMELHADOS'],
    ['OPERADOR(A) DE CAIXA', 'TRABALHADOR DOS SERVICOS DE CONTABILIDADE DE CAIXA E TRABALHADORES ASSEMELHADOS'],
    ['TELEATENDENTE', 'SECRETARIO ESTENOGRAFO DATILOGRAFO RECEPCIONISTA TELEFONISTA E ASSEMELHADOS'],
    ['VENDEDORA', 'VENDEDOR DE COMERCIO VAREJISTA E ATACADISTA'],
    ['MOTORISTA DE ONIBUS', 'MOTORISTA DE VEICULOS DE TRANSPORTE DE PASSAGEIROS'],
    ['TECNICO DE ENFERMAGEM', 'ENFERMEIRO E NUTRICIONISTA'],
    ['VIGILANTE', 'TRABALHADORES DOS SERVICOS DE PROTECAO E SEGURANCA EXCETO MILITAR'],
    ['ADVOGADO', 'ADVOGADO'],
  ])('%s → %s', (value, expected) => {
    expect(closestFormalOccupation(value)).toBe(expected);
  });

  it('toda opção da tabela existe na lista da Caixa', () => {
    for (const value of ['SERVICOS GERAIS', 'PEDREIRO', 'COZINHEIRA', 'DIARISTA', 'ESTOQUISTA', 'PROFESSORA', 'SOLDADOR', 'GERENTE']) {
      expect(CAIXA_FORMAL_OCCUPATIONS).toContain(closestFormalOccupation(value));
    }
  });

  it('modo estrito não aproxima por palavra e sem nada parecido devolve vazio', () => {
    expect(closestFormalOccupation('DO LAR', true)).toBeUndefined();
    expect(closestFormalOccupation('XYZW')).toBeUndefined();
  });

  it('a leitura troca e a pendência "não está na lista" some', () => {
    const result = applyCaixaExtractionRules(
      { 'Ocupação da Renda Formal': 'SERVICOS GERAIS', Ocupação: 'SERVENTE', 'Renda Bruta': '2000' },
      { hasCivilCertificate: false },
    );

    expect(result['Ocupação da Renda Formal']).toBe('PORTEIRO DE EDIFICIO ASCENSORISTA GARAGISTA E FAXINEIRO');
    expect(result['Ocupação']).toBe('PORTEIRO DE EDIFICIO ASCENSORISTA GARAGISTA E FAXINEIRO');
    expect(findIncomeIssues(result).join(' ')).not.toContain('não está na lista');
  });
});
