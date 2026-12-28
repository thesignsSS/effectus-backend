import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  extraIncomeKey,
  parseExtraIncomes,
  readExtraIncomes,
  repeatedIncomeIssues,
  writeExtraIncomes,
} from '../../src/app/domain/constants/caixa-extra-incomes.js';
import { incomeChecksFor } from '../../src/app/domain/constants/caixa-income-checks.js';
import { findIncomeIssues } from '../../src/app/domain/constants/caixa-income-rules.js';
import {
  applyCaixaDefaults,
  applyCaixaExtractionRules,
  findMissingCaixaFields,
  monthlyIncome,
  sanitizeRegistrationData,
} from '../../src/app/domain/constants/caixa-registration-rules.js';
import { buildActivityDescription } from '../../src/app/domain/constants/simulation-values.js';
import { OpenRouterCustomerRegistrationClient } from '../../src/app/infra/llm/openrouter-customer-registration.client.js';

const today = new Date(2026, 11, 28);
const OCCUPATION = 'ELETRICISTA E ASSEMELHADOS';
const first = {
  'Nome do Cliente Completo': 'MARIA TESTE',
  'Característica da Renda': 'COMPROVADA',
  'Tipo de Fonte': 'JURÍDICA',
  'CPF/CNPJ da Fonte Pagadora': '11222333000181',
  'Nome da Fonte Pagadora': 'EMPRESA UM',
  'Ocupação da Renda Formal': OCCUPATION,
  'Data de Admissão': '06/10/2025',
  'Renda Bruta': '3.000,00',
  'Renda Líquida': '2.500,00',
  'Documento de Comprovante de Renda': 'CONTRACHEQUE/HOLLERITH',
  'Data do Comprovante de Renda': '11/2026',
};
const other = {
  'Tipo de Fonte': 'JURÍDICA',
  'CPF/CNPJ da Fonte Pagadora': '99888777000166',
  'Nome da Fonte Pagadora': 'EMPRESA DOIS',
  'Ocupação da Renda Formal': OCCUPATION,
  'Data de Admissão': '01/02/2024',
  'Renda Bruta': '1.200,00',
  'Renda Líquida': '1.100,00',
  'Documento de Comprovante de Renda': 'CONTRACHEQUE/HOLLERITH',
  'Data do Comprovante de Renda': '11/2026',
};
const two = writeExtraIncomes(first, [other]);
const missingIncome = (data: object) => findMissingCaixaFields(data).filter((item) => /renda|fonte/i.test(item));

afterEach(() => vi.unstubAllGlobals());

describe('mais de uma renda formal por pessoa', () => {
  it('guarda cada fonte pagadora em separado, sem somar', () => {
    expect(two['Renda Bruta']).toBe('3.000,00');
    expect(two['Renda Bruta (2ª renda)']).toBe('1.200,00');
    expect(readExtraIncomes(two)).toEqual([{ number: 2, income: other }]);
    expect(readExtraIncomes(first)).toEqual([]);
  });

  it('lê da IA a lista de rendas; ignora item vazio e repetição da principal', () => {
    expect(parseExtraIncomes([other, first, {}, null, { 'Nome da Fonte Pagadora': 'SEM VALOR' }], first)).toEqual([other]);
    expect(parseExtraIncomes('texto', first)).toEqual([]);
  });

  it('acerta CNPJ, tipo de fonte e ocupação como na renda principal', () => {
    const read = writeExtraIncomes(first, [
      { ...other, 'CPF/CNPJ da Fonte Pagadora': '99.888.777/0001-66', 'Tipo de Fonte': 'Pessoa Jurídica', 'Ocupação da Renda Formal': 'servicos gerais' },
    ]);
    expect(readExtraIncomes(applyCaixaExtractionRules(read, { hasCivilCertificate: false, today }))[0]?.income).toMatchObject({
      'CPF/CNPJ da Fonte Pagadora': '99888777000166',
      'Tipo de Fonte': 'JURÍDICA',
      'Ocupação da Renda Formal': 'PORTEIRO DE EDIFICIO ASCENSORISTA GARAGISTA E FAXINEIRO',
    });
  });

  it('pede o que falta em cada renda e confere cada comprovante', () => {
    const data = writeExtraIncomes(first, [{ ...other, 'Data de Admissão': '', 'Data do Comprovante de Renda': '01/2020' }]);
    expect(missingIncome(data).concat(findMissingCaixaFields(data))).toContain('Data de Admissão (2ª renda)');
    expect(findIncomeIssues(data, today)).toEqual([expect.stringMatching(/^2ª renda: Comprovante de renda de 01\/2020/)]);
    expect(findIncomeIssues(two, today)).toEqual([]);
  });

  it('outra renda sem a principal pede os dados da principal', () => {
    expect(missingIncome(writeExtraIncomes({}, [other]))).toEqual(expect.arrayContaining(['Renda Bruta', 'CPF/CNPJ da Fonte Pagadora']));
  });

  it('mesma fonte e ocupação: avisa para somar; ocupação diferente pode ir separada', () => {
    const cnpj = first['CPF/CNPJ da Fonte Pagadora'];
    expect(repeatedIncomeIssues(writeExtraIncomes(first, [{ ...other, 'CPF/CNPJ da Fonte Pagadora': cnpj }]))).toEqual([
      expect.stringContaining('2ª renda: mesma fonte pagadora e ocupação da 1ª renda'),
    ]);
    expect(
      repeatedIncomeIssues(writeExtraIncomes(first, [{ ...other, 'CPF/CNPJ da Fonte Pagadora': cnpj, 'Ocupação da Renda Formal': 'VENDEDOR' }])),
    ).toEqual([]);
  });

  it('a edição do site passa, e renda apagada não deixa buraco', () => {
    const edited = sanitizeRegistrationData({ 'Renda Bruta (2ª renda)': ' 900,00 ', 'Renda Bruta (9ª renda)': '1' });
    expect(edited).toEqual({ 'Renda Bruta (2ª renda)': '900,00' });

    const three = writeExtraIncomes(first, [other, { ...other, 'Nome da Fonte Pagadora': 'EMPRESA TRES' }]);
    const cleared = Object.fromEntries(Object.keys(other).map((field) => [extraIncomeKey(field as keyof typeof other, 2), '']));
    const saved = readExtraIncomes(applyCaixaDefaults({ ...three, ...cleared }, {}));
    expect(saved.map(({ number, income }) => [number, income['Nome da Fonte Pagadora']])).toEqual([[2, 'EMPRESA TRES']]);
  });

  it('"sem renda" apaga também as outras rendas', () => {
    const data = applyCaixaExtractionRules(two, { additionalInfo: 'cliente sem renda', hasCivilCertificate: false, today });
    expect(data['Característica da Renda']).toBe('SEM RENDA');
    expect(readExtraIncomes(data)).toEqual([]);
  });

  it('escolhe o principal pelo total e descreve todas as atividades', () => {
    expect(monthlyIncome(two)).toBe(4200);
    expect(buildActivityDescription([two])).toBe(
      `${OCCUPATION} na EMPRESA UM, desde 06/10/2025; ${OCCUPATION} na EMPRESA DOIS, desde 01/02/2024`,
    );
  });

  it('na conferência, avisa que são rendas separadas e não repete a mesma regra', () => {
    const texts = incomeChecksFor(two, today).map((check) => check.text);
    expect(texts).toContain('2 rendas formais: cada fonte pagadora é cadastrada em separado, sem somar.');
    expect(new Set(texts).size).toBe(texts.length);
  });

  it('a resposta da IA vira a renda principal e a 2ª renda', async () => {
    const send = vi.fn(async (_url: unknown, _init?: RequestInit) =>
      new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ ...first, 'Outras Rendas Formais': [other] }) } }] })),
    );
    vi.stubGlobal('fetch', send);
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const client = new OpenRouterCustomerRegistrationClient({ apiKey: 'teste', model: 'm', baseUrl: 'https://ia.exemplo' }, logger as never);
    const data = await client.extract({ clientName: 'MARIA TESTE', brokerName: 'X', documentTexts: [], additionalMessages: [] } as never);

    expect(data?.['Renda Bruta']).toBe('3.000,00');
    expect(readExtraIncomes(data!)).toEqual([{ number: 2, income: other }]);
    expect(String(send.mock.calls[0]?.[1]?.body)).toContain('Outras Rendas Formais');
  });
});
