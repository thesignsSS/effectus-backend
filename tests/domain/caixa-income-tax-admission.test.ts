import { describe, expect, it, vi } from 'vitest';
import {
  fillIncomeTaxAdmission,
  incomeTaxAdmissionIssues,
  incomeTaxDocumentIssues,
} from '../../src/app/domain/constants/caixa-income-tax-admission.js';
import { findCompanyOpening } from '../../src/app/infra/http/company-opening.client.js';

const partner = {
  'CPF do Cliente': '52998224725',
  'CPF/CNPJ da Fonte Pagadora': '11222333000181',
  'Nome da Fonte Pagadora': 'EMPRESA TESTE LTDA',
  'Ocupação da Renda Formal': 'PROPRIETARIO DE ESTABELECIMENTO INDUSTRIAL',
  'Renda Bruta': '5000,00',
  'Documento de Comprovante de Renda': 'DECLARAÇÃO DE IMPOSTO DE RENDA',
};
const selfEmployed = {
  'CPF/CNPJ da Fonte Pagadora (2ª renda)': '52998224725',
  'Ocupação da Renda Formal (2ª renda)': 'TRABALHADOR DE FABRICACAO DE ROUPAS',
  'Renda Bruta (2ª renda)': '2000,00',
  'Documento de Comprovante de Renda (2ª renda)': 'DECLARAÇÃO DE IMPOSTO DE RENDA',
};
const both = { ...partner, ...selfEmployed };
const companyOpening = vi.fn(async () => '10/02/2015' as string | undefined);

describe('Data de Admissão da renda do imposto de renda (PROP-621)', () => {
  it('sócio: abertura da empresa; autônomo: início informado, sem virar renda informal a mais', async () => {
    const result = await fillIncomeTaxAdmission({ ...both, 'Atividade da Renda Informal': 'COSTUREIRA' }, { declaredStart: '03/2018', companyOpening });
    expect(companyOpening).toHaveBeenCalledWith('11222333000181');
    expect(result['Data de Admissão' as never]).toBe('10/02/2015');
    expect(result['Data de Admissão (2ª renda)' as never]).toBe('01/03/2018');
    expect(result['Atividade da Renda Informal']).toBe('');
    expect(incomeTaxAdmissionIssues(result)).toEqual([]);
  });

  it('sem as datas: não inventa e pergunta ao corretor', async () => {
    const result = await fillIncomeTaxAdmission(both, { companyOpening: async () => { throw new Error('fora do ar'); } });
    expect(incomeTaxAdmissionIssues(result, 'de JOAO TESTE')).toEqual([
      'Cartão CNPJ da empresa EMPRESA TESTE LTDA: mande para conferir a data de abertura.',
      'Renda de autônomo de JOAO TESTE no imposto de renda: falta informar desde quando trabalha nisso (mês e ano).',
    ]);
  });

  it('não mexe em data lida, contracheque, empregado nem aluguel', async () => {
    for (const change of [
      { 'Data de Admissão': '05/05/2020' },
      { 'Documento de Comprovante de Renda': 'CONTRACHEQUE/HOLLERITH' },
      { 'Ocupação da Renda Formal': 'BANCARIO E ECONOMIARIO' },
      { 'CPF/CNPJ da Fonte Pagadora': '52998224725', 'Ocupação da Renda Formal': 'PROPRIETARIO DE IMOVEL, RECEBENDO RENDIMENTO DE ALUGUEL' },
    ]) {
      const data = { ...partner, ...change };
      expect(await fillIncomeTaxAdmission(data, { declaredStart: '03/2018', companyOpening })).toEqual(data);
      expect(incomeTaxAdmissionIssues(data)).toEqual([]);
    }
  });

  it('abertura na Receita em DD/MM/AAAA; sem resposta, nada', async () => {
    expect(await findCompanyOpening('11.222.333/0001-81', async () => ({ data_inicio_atividade: '2015-02-10' }))).toBe('10/02/2015');
    expect(await findCompanyOpening('11222333000181', async () => undefined)).toBeUndefined();
    expect(await findCompanyOpening('123', async () => ({ data_inicio_atividade: '2015-02-10' }))).toBeUndefined();
  });

  it('a consulta do CNPJ se identifica: sem User-Agent a BrasilAPI responde 403 (PROP-621)', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: { headers?: Record<string, string> }) =>
      init?.headers?.['User-Agent']
        ? new Response(JSON.stringify({ data_inicio_atividade: '2015-02-10' }))
        : new Response('', { status: 403 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    try {
      expect(await findCompanyOpening('11.222.333/0001-81')).toBe('10/02/2015');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('só a retificadora, ou sem o recibo: pede ao corretor; outros alertas não (PROP-621)', () => {
    const ask = (alert: string) => incomeTaxDocumentIssues({ 'Alertas da Renda': alert }, 'de MARIA TESTE');
    for (const alert of [
      'falta a declaração original para comparar com a retificadora',
      'veio retificadora sem a original',
      'renda de MEI em desacordo com a Receita; Falta a declaração original; falta o recibo de entrega',
    ]) {
      expect(ask(alert), alert).toEqual([
        expect.stringMatching(/^Declaração de imposto de renda original de MARIA TESTE, com o recibo de entrega: só veio a retificadora/),
      ]);
    }
    expect(ask('falta o recibo de entrega')).toEqual([expect.stringMatching(/^Recibo de entrega .* de MARIA TESTE: não veio/)]);
    for (const alert of ['', 'declaração original entregue fora do prazo não é aceita', 'contrato de aluguel sem recibos', 'falta a sentença judicial']) {
      expect(ask(alert), alert).toEqual([]);
    }
  });
});
