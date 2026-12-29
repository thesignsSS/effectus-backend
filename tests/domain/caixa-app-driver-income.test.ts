import { describe, expect, it } from 'vitest';
import {
  applyAppDriverIncome,
  readAppStatement,
  withoutAppDriverFields,
} from '../../src/app/domain/constants/caixa-app-driver-income.js';
import { classifyIncomeDocument } from '../../src/app/domain/constants/income-validation-documents.js';

const CPF = '52998224725';
const today = new Date('2026-12-29T15:00:00Z');
const statement = (month: string, gross: string, net: string, cpf = CPF) => ({
  originalName: `resumo ${month}.pdf`,
  text: `Uber do Brasil Tecnologia\nCNPJ: 17.895.646/0001-87\nCPF: ${cpf}\n01 - 30 ${month} 2026\nResumo fiscal\nGanhos Brutos\nR$ ${gross}\nTaxas e despesas\n(R$ 100,00)\nValor líquido do repasse\nde ganhos\nR$ ${net}\nPara mais informações sobre a declaração de imposto de renda`,
});
const august = statement('Agosto', '1.000,00', '800,00');
const september = statement('Setembro', '0,00', '0,00');
const october = statement('Outubro', '3.000,00', '2.000,00');
const november = statement('Novembro', '4.000,00', '3.000,02');
const four = [november, august, october, september];
const client = { 'CPF do Cliente': CPF, 'Nome do Cliente Completo': 'JOAO EXEMPLO DA SILVA' };
/** Como a leitura entregou a PROP-622: formal certa, informal a mais e admissão de outro emprego. */
const read = {
  ...client,
  'CPF/CNPJ da Fonte Pagadora': '17895646000187',
  'Nome da Fonte Pagadora': 'UBER DO BRASIL TECNOLOGIA',
  'Ocupação da Renda Formal': 'MOTORISTA DE VEICULOS DE TRANSPORTE DE PASSAGEIROS',
  'Renda Bruta': '3500,00',
  'Renda Líquida': '2500,00',
  'Data de Admissão': '25/07/2020',
  'Atividade da Renda Informal': 'MOTORISTA',
  'Renda Informal Líquida Mensal': '2800,00',
};
const uber = 'ele é uber, gostaria na renda de 2800. Renda informal';

describe('motorista de aplicativo (PROP-622)', () => {
  it('lê mês, CNPJ e valores do extrato, mesmo com as letras separadas; extrato de banco não é', () => {
    expect(readAppStatement(october)).toMatchObject({ platform: 'Uber', cnpj: '17895646000187', cpf: CPF, month: 2026 * 12 + 9, grossCents: 300000, netCents: 200000 });
    expect(readAppStatement({ ...october, text: october.text.split('').join(' ') })).toMatchObject({ month: 2026 * 12 + 9, grossCents: 300000 });
    expect(readAppStatement({ originalName: 'extrato.pdf', text: 'Extrato de conta corrente PIX UBER DO BRASIL 50,00 saldo' })).toBeUndefined();
    expect(classifyIncomeDocument(october.originalName, october.text)).toBe('contracheque');
  });

  it('4 extratos e início informado: formal pela média (mês zerado conta), sem renda informal', () => {
    const { data, issues } = applyAppDriverIncome(read, { documents: four, additionalInfo: uber, declaredStart: '03/2022', today });
    expect(issues).toEqual([]);
    expect(data).toMatchObject({
      'Tipo de Ocupação': 'FORMAL',
      'Renda Bruta': '2000,00',
      'Renda Líquida': '1450,00',
      'Data do Comprovante de Renda': '11/2026',
      'Documento de Comprovante de Renda': 'HISTORICO DE CONTRACHEQUE',
      'Data de Admissão': '01/03/2022',
      'Atividade da Renda Informal': '',
      'Renda Informal Líquida Mensal': '',
    });
  });

  it('média com três casas: corta, não arredonda para cima', () => {
    const documents = [statement('Agosto', '1.000,00', '800,00'), statement('Setembro', '1.000,00', '800,00'), statement('Outubro', '1.000,00', '800,00'), statement('Novembro', '1.000,46', '800,47')];
    const { data } = applyAppDriverIncome(read, { documents, declaredStart: '03/2022', today });
    // 4000,46 ÷ 4 = 1000,115 e 3200,47 ÷ 4 = 800,1175
    expect(data).toMatchObject({ 'Renda Bruta': '1000,11', 'Renda Líquida': '800,11' });
  });

  it('falta agosto e o início: pede o mês certo, não usa a média de 3 nem a admissão de outro emprego', () => {
    const { data, issues } = applyAppDriverIncome(read, { documents: [september, october, november], additionalInfo: uber, today });
    expect(issues).toEqual([
      'Extrato Uber de agosto/2026 do cliente: falta esse mês. Precisa dos 4 últimos meses seguidos (agosto/2026 a novembro/2026).',
      'Início no aplicativo (Uber) do cliente: falta informar desde quando trabalha nele (mês e ano).',
    ]);
    expect(data).toMatchObject({ 'Renda Bruta': '', 'Renda Líquida': '', 'Data de Admissão': '', 'Renda Informal Líquida Mensal': '' });
    expect(withoutAppDriverFields(data, ['Renda Bruta', 'Data de Admissão', 'CEP'])).toEqual(['CEP']);
  });

  it('mês do meio ou o mais novo faltando; novembro ainda não saiu: vale até outubro', () => {
    const ask = (documents: typeof four, now = today) => applyAppDriverIncome(read, { documents, declaredStart: '03/2022', today: now }).issues;
    expect(ask([august, september, november])[0]).toContain('de outubro/2026');
    expect(ask([august, september, october])[0]).toContain('de novembro/2026');
    expect(ask([august, november])[0]).toContain('de setembro/2026 e outubro/2026 do cliente: faltam esses meses');
    expect(ask([statement('Julho', '1,00', '1,00'), august, september, october], new Date('2026-12-02T15:00:00Z'))).toEqual([]);
  });

  it('só o corretor disse que é aplicativo: formal, pede os 4 extratos e o início', () => {
    const informal = { ...client, 'Atividade da Renda Informal': 'MOTORISTA', 'Renda Informal Líquida Mensal': '2800,00', 'Tipo de Ocupação': 'INFORMAL' };
    for (const additionalInfo of [uber, 'motorista de aplicativo, renda informal', 'cliente roda na 99']) {
      const { data, issues } = applyAppDriverIncome(informal, { documents: [], additionalInfo, today });
      expect(issues).toHaveLength(2);
      expect(issues[0]).toContain('mande os 4 últimos meses seguidos (agosto/2026 a novembro/2026)');
      expect(data).toMatchObject({ 'Tipo de Ocupação': 'FORMAL', 'Renda Informal Líquida Mensal': '', 'Renda Bruta': '' });
    }
  });

  it('início escrito pelo corretor no texto vale; outra data do texto não', () => {
    const start = (additionalInfo: string) =>
      applyAppDriverIncome({ ...read, 'Data de Admissão': '' }, { documents: four, additionalInfo, today }).data['Data de Admissão'];
    expect(start('uber desde março de 2022')).toBe('01/03/2022');
    expect(start('é uber, começou em 10/03/2022')).toBe('10/03/2022');
    expect(start('uber, nascido em 10/03/1990')).toBe('');
  });

  it('data que o corretor deu para a "renda informal" vale como início no aplicativo', () => {
    const start = (additionalInfo: string, change = {}, declaredStart?: string) => {
      const { data } = applyAppDriverIncome({ ...read, ...change }, { documents: four, additionalInfo, declaredStart, today });
      expect(data).toMatchObject({ 'Tipo de Ocupação': 'FORMAL', 'Data de Início da Renda Informal': '', 'Renda Informal Líquida Mensal': '' });
      return data['Data de Admissão'];
    };
    expect(start(uber, {}, '02/2023')).toBe('01/02/2023');
    expect(start(uber, { 'Data de Início da Renda Informal': '10/02/2023' })).toBe('10/02/2023');
    for (const text of [
      'uber, renda informal desde 02/2023',
      'uber, início da renda informal: 02/2023',
      'uber, renda informal desde fev/23',
      'uber informal desde 02/23',
      'uber informal a partir de fevereiro de 2023',
      'uber, renda informal de 2.800, 02/2023',
      'ele é uber\nResposta do corretor: 02/2023',
    ]) {
      expect(start(text), text).toBe('01/02/2023');
    }
    for (const text of ['uber informal desde 10-02-2023', 'uber informal desde 10.02.2023', 'uber, renda informal 2800 data 10/02/2023']) {
      expect(start(text), text).toBe('10/02/2023');
    }
    for (const text of [
      'uber, extratos de 08/2026 a 11/2026',
      'uber, cnh vence 10/02/2024',
      'uber, admitido na empresa em 10/02/2023',
      'uber informal desde 10/02',
      'uber desde 02/2027',
      'uber, cpf 529.982.247-25',
    ]) {
      expect(start(text), text).toBe('');
    }
  });

  it('emprego com contracheque continua principal e o aplicativo vira 2ª renda', () => {
    const job = { ...client, 'CPF/CNPJ da Fonte Pagadora': '11222333000181', 'Nome da Fonte Pagadora': 'EMPRESA TESTE LTDA', 'Renda Bruta': '2500,00', 'Data de Admissão': '25/07/2020', 'Ocupação': 'GERENTE' };
    const { data } = applyAppDriverIncome(job, { documents: four, additionalInfo: uber, declaredStart: '03/2022', today });
    expect(data).toMatchObject({ 'Renda Bruta': '2500,00', 'Data de Admissão': '25/07/2020', 'Ocupação': 'GERENTE', 'Renda Bruta (2ª renda)': '2000,00', 'Data de Admissão (2ª renda)': '01/03/2022' });
  });

  it('carteira e aplicativo no mesmo texto: cada "desde" no seu lugar (PROP-623)', () => {
    const job = {
      ...client,
      'CPF/CNPJ da Fonte Pagadora': '11222333000181',
      'Nome da Fonte Pagadora': 'EMPRESA TESTE LTDA',
      'Renda Bruta': '2500,00',
      'Data de Admissão': '13/04/2026',
      'Nome da Fonte Pagadora (2ª renda)': 'UBER DO BRASIL TECNOLOGIA',
      'Data de Admissão (2ª renda)': '13/04/2026',
      'Renda Bruta (2ª renda)': '1500,00',
    };
    const run = (additionalInfo: string, change = {}) => {
      const { data, issues } = applyAppDriverIncome({ ...job, ...change }, { documents: four, additionalInfo, today });
      expect(data['Data de Admissão']).toBe('13/04/2026');
      expect(issues.length).toBe(data['Data de Admissão (2ª renda)'] ? 0 : 1);
      return data['Data de Admissão (2ª renda)'];
    };
    for (const text of [
      'tem 2 rendas\ntem a carteira assinada na empresa TESTE LTDA\na ultima assinatura e desde o dia 13/04/2026\ne trabalha na Uber desde 08/2022\nja trabalhou mais de 3 anos com carteira assinada',
      'trabalha na uber desde 08/2022 e tem carteira assinada desde 13/04/2026',
      'carteira assinada desde 13/04/2026 e desde 08/2022 roda na uber',
      'carteira assinada desde 13/04/2026, também é motorista de aplicativo\ndesde agosto de 2022',
    ]) {
      expect(run(text), text).toBe('01/08/2022');
      expect(run(text, { 'Data de Início da Renda Informal': '13/04/2026' }), text).toBe('01/08/2022');
    }
    // Só a data da carteira: pergunta o início no aplicativo.
    expect(run('é uber e tem carteira assinada desde 13/04/2026')).toBe('');

  });

  it('outra atividade informal de verdade fica; extrato de outra pessoa e quem não é motorista não mudam nada', () => {
    const baker = { ...read, 'Atividade da Renda Informal': 'CONFEITEIRO(A)' };
    expect(applyAppDriverIncome(baker, { documents: four, additionalInfo: 'faz uber e vende bolo', today }).data['Atividade da Renda Informal']).toBe('CONFEITEIRO(A)');

    const plainClient = { ...client, 'Renda Bruta': '2500,00' };
    for (const context of [
      { documents: four.map((item) => ({ ...item, text: item.text.replace(CPF, '11144477735') })), additionalInfo: 'esposo é uber' },
      { documents: [], additionalInfo: 'não é uber' },
      { documents: [], additionalInfo: 'vende marmita no ifood' },
      { documents: [], additionalInfo: 'casa 99, sem renda extra' },
      { documents: [], additionalInfo: 'sem renda, já foi uber' },
    ]) {
      expect(applyAppDriverIncome(plainClient, { ...context, today })).toEqual({ data: plainClient, issues: [] });
    }
  });
});
