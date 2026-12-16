import { describe, expect, it } from 'vitest';
import {
  buildActivityDescription,
  mergeSimulationValues,
  parseMoney,
  parseSimulationText,
} from '../../src/app/domain/constants/simulation-values.js';
import { parseSimulationJson } from '../../src/app/infra/llm/openrouter-simulation.reader.js';

describe('valores em reais', () => {
  it('lê os formatos comuns', () => {
    expect(parseMoney('R$ 250.000,00')).toBe(250000);
    expect(parseMoney('1.234,56')).toBe(1234.56);
    expect(parseMoney('250000.00')).toBe(250000);
    expect(parseMoney('250.000')).toBe(250000);
    expect(parseMoney(1500.5)).toBe(1500.5);
    expect(parseMoney(null)).toBeUndefined();
    expect(parseMoney('não informado')).toBeUndefined();
    expect(parseMoney(0)).toBeUndefined();
  });
});

describe('simulação pelo texto', () => {
  it('pega o valor logo depois de cada rótulo', () => {
    const text = [
      'SIMULADOR HABITACIONAL',
      'Valor do imóvel: R$ 220.000,00',
      'Valor de entrada R$ 44.000,00',
      'Valor do financiamento R$ 176.000,00',
      'Prazo 420 meses',
      'Primeira prestação R$ 1.650,32',
    ].join('\n');
    expect(parseSimulationText(text)).toEqual({
      propertyValue: 220000,
      downPaymentValue: 44000,
      financedAmountValue: 176000,
      financingInstallmentValue: 1650.32,
    });
  });

  it('não inventa o que não está escrito', () => {
    expect(parseSimulationText('Valor do imóvel R$ 300.000,00')).toEqual({ propertyValue: 300000 });
    expect(parseSimulationText('texto sem valores')).toEqual({});
  });

  it('a primeira leitura manda e a segunda completa', () => {
    expect(mergeSimulationValues({ propertyValue: 1 }, { propertyValue: 2, downPaymentValue: 3 })).toEqual({
      propertyValue: 1,
      downPaymentValue: 3,
    });
  });
});

describe('resposta da IA', () => {
  it('converte o JSON e ignora null', () => {
    expect(
      parseSimulationJson('{"valorImovel":"R$ 220.000,00","valorEntrada":null,"valorFinanciado":176000,"prestacao":"1.650,32"}'),
    ).toEqual({ propertyValue: 220000, financedAmountValue: 176000, financingInstallmentValue: 1650.32 });
    expect(parseSimulationJson('sem json')).toBeUndefined();
  });
});

describe('descrição da atividade', () => {
  it('formal, informal e duas pessoas', () => {
    const formal = {
      'Nome do Cliente Completo': 'MARIA TESTE',
      'Ocupação da Renda Formal': 'AUXILIAR ADMINISTRATIVO',
      'Nome da Fonte Pagadora': 'EMPRESA FICTICIA LTDA',
      'Data de Admissão': '01/03/2021',
      'Renda Bruta': '2500,00',
    };
    const informal = {
      'Nome do Cliente Completo': 'JOSE TESTE',
      'Atividade da Renda Informal': 'CONFEITEIRO(A)',
      'Data de Início da Renda Informal': '01/2020',
    };
    expect(buildActivityDescription([formal])).toBe('AUXILIAR ADMINISTRATIVO na EMPRESA FICTICIA LTDA, desde 01/03/2021');
    expect(buildActivityDescription([informal])).toBe('CONFEITEIRO(A) (renda informal, desde 01/2020)');
    expect(buildActivityDescription([formal, informal])).toBe(
      'MARIA: AUXILIAR ADMINISTRATIVO na EMPRESA FICTICIA LTDA, desde 01/03/2021 | JOSE: CONFEITEIRO(A) (renda informal, desde 01/2020)',
    );
    expect(buildActivityDescription([{ 'Característica da Renda': 'SEM RENDA' }, {}])).toBe('');
  });
});
