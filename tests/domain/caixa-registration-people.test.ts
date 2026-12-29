import { describe, expect, it } from 'vitest';
import { arrangeRegistrationPeople, monthlyIncome } from '../../src/app/domain/constants/caixa-registration-rules.js';
import {
  packRegistrationData,
  unpackRegistrationData,
} from '../../src/app/infra/supabase/supabase-caixa-registration.store.js';

const maria = {
  'CPF do Cliente': '52998224725',
  'Nome do Cliente Completo': 'MARIA EXEMPLO',
  'Estado Civil': 'CASADO (A) COM COMUNHÃO PARCIAL DE BENS',
  CEP: '60000000',
  Endereço: 'RUA EXEMPLO',
  'Telefone Celular DDD': '85',
  'Telefone Celular Número': '999999999',
  'E-mail': 'MARIA@EXEMPLO.COM',
  'Renda Bruta': '1.500,00',
};
const joao = {
  'CPF do Cliente': '11144477735',
  'Nome do Cliente Completo': 'JOAO EXEMPLO',
  'Estado Civil': 'CASADO (A) COM COMUNHÃO PARCIAL DE BENS',
  'Renda Bruta': '3.200,50',
};

describe('arrangeRegistrationPeople', () => {
  it('soma a renda bruta (ou líquida) com a informal', () => {
    expect(monthlyIncome({ 'Renda Bruta': '1.500,00', 'Renda Informal Líquida Mensal': '500' })).toBe(2000);
    expect(monthlyIncome({ 'Renda Líquida': '2025,37' })).toBeCloseTo(2025.37);
    expect(monthlyIncome({})).toBe(0);
  });

  it('principal é quem tem a maior renda; cônjuges ficam ligados pelo CPF', () => {
    const { principal, second } = arrangeRegistrationPeople(maria, joao);
    expect(principal['Nome do Cliente Completo']).toBe('JOAO EXEMPLO');
    expect(second?.role).toBe('conjuge');
    expect(second?.data['Nome do Cliente Completo']).toBe('MARIA EXEMPLO');
    expect(principal['CPF do Cônjuge']).toBe('52998224725');
    expect(second?.data['CPF do Cônjuge']).toBe('11144477735');
  });

  it('segunda pessoa herda endereço e contato que a leitura não trouxe', () => {
    const { principal, second } = arrangeRegistrationPeople(maria, { ...joao, 'Renda Bruta': '' });
    expect(principal['Nome do Cliente Completo']).toBe('MARIA EXEMPLO');
    expect(second?.data.CEP).toBe('60000000');
    expect(second?.data['E-mail']).toBe('MARIA@EXEMPLO.COM');
    expect(second?.data['Característica da Renda']).toBe('SEM RENDA');
  });

  it('cônjuge sem renda: ocupação DO LAR; profissão lida, com renda ou não casado não muda (PROP-619)', () => {
    const occupation = (client: object, other: object) => {
      const { second } = arrangeRegistrationPeople({ ...maria, ...client }, { ...joao, 'Renda Bruta': '', ...other });
      return [second?.data['Tipo de Ocupação'], second?.data['Ocupação']];
    };
    expect(occupation({}, {})).toEqual(['FORMAL', 'DO LAR']);
    expect(occupation({}, { 'Tipo de Ocupação': 'INFORMAL', 'Ocupação': 'dona de casa' })).toEqual(['FORMAL', 'DO LAR']);
    expect(occupation({}, { 'Tipo de Ocupação': 'FORMAL', 'Ocupação': 'PROFESSOR' })).toEqual(['FORMAL', 'PROFESSOR']);
    expect(occupation({}, { 'Renda Bruta': '900,00' })).toEqual([undefined, undefined]);
    const single = { 'Estado Civil': 'SOLTEIRO (A)' };
    expect(occupation(single, single)).toEqual([undefined, undefined]);
  });

  it('mesmo endereço: o mesmo tipo de imóvel para os dois (PROP-619)', () => {
    const types = (client: object, other: object) => {
      const { principal, second } = arrangeRegistrationPeople(
        { ...maria, 'Número': '120', 'Complemento': 'BL F AP 204', 'Tipo de Imóvel': 'APARTAMENTO', ...client },
        { ...joao, 'Renda Bruta': '', 'Tipo de Imóvel': 'CASA', ...other },
      );
      return [principal['Tipo de Imóvel'], second?.data['Tipo de Imóvel']];
    };
    expect(types({}, {})).toEqual(['APARTAMENTO', 'APARTAMENTO']);
    expect(types({ 'Tipo de Imóvel': 'CASA' }, { 'Tipo de Imóvel': 'APARTAMENTO' })).toEqual(['APARTAMENTO', 'APARTAMENTO']);
    expect(types({}, { CEP: '61000000', 'Número': '9' })).toEqual(['APARTAMENTO', 'CASA']);
  });

  it('não casados: segundo proponente', () => {
    const { second } = arrangeRegistrationPeople(
      { ...maria, 'Estado Civil': 'SOLTEIRO (A)' },
      { ...joao, 'Estado Civil': 'SOLTEIRO (A)', 'Renda Bruta': '' },
    );
    expect(second?.role).toBe('segundo_proponente');
    expect(second?.data['CPF do Cônjuge']).toBeUndefined();
  });

  it('sem outra pessoa (ou a mesma pessoa): só o principal', () => {
    expect(arrangeRegistrationPeople(maria, undefined).second).toBeUndefined();
    expect(arrangeRegistrationPeople(maria, { ...joao, 'CPF do Cliente': '52998224725' }).second).toBeUndefined();
    expect(arrangeRegistrationPeople(maria, { ...joao, 'Nome do Cliente Completo': '' }).second).toBeUndefined();
  });
});

describe('pessoas guardadas na coluna dos dados', () => {
  it('ida e volta sem mudar os dados do principal', () => {
    const people = [
      { role: 'conjuge' as const, registrationData: joao, missingFields: [], resultMessage: null, completed: false },
    ];
    const packed = packRegistrationData({
      registrationData: maria,
      people,
      currentPerson: 1,
      principalResultMessage: 'Protocolo 1',
    });
    expect(unpackRegistrationData(packed)).toEqual({
      registrationData: maria,
      people,
      currentPerson: 1,
      principalResultMessage: 'Protocolo 1',
    });
  });

  it('pedido sem cônjuge não ganha chaves novas', () => {
    expect(
      packRegistrationData({ registrationData: maria, people: [], currentPerson: 0, principalResultMessage: null }),
    ).toEqual(maria);
    expect(unpackRegistrationData(null)).toEqual({
      registrationData: {},
      people: [],
      currentPerson: 0,
      principalResultMessage: null,
    });
  });
});
