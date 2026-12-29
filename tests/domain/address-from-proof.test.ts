import { describe, expect, it, vi } from 'vitest';
import {
  fillEmptyAddress,
  isAddressIncomplete,
  isWithoutNumber,
  parseAddressFromText,
  rankAddressProofs,
  withoutFutureProofDate,
} from '../../src/app/domain/constants/address-from-proof.js';
import { emptyCustomerRegistrationData } from '../../src/app/domain/constants/customer-registration-fields.constants.js';
import { GenerateCustomerRegistrationReportUseCase } from '../../src/app/use-cases/generate-customer-registration-report.usecase.js';

// Conta de telefone fictícia: o endereço está no bloco do destinatário.
const BILL = [
  'OPERADORA EXEMPLO S.A. CNPJ 00.000.000/0001-00',
  'AV PAULISTA 1000 BELA VISTA 01310-100 SAO PAULO SP',
  'FULANA TESTE DE SOUSA',
  'R DAS FLORES SN',
  'BLC 2 AP 201',
  'CENTRO',
  '62000-000 HORIZONTE CE',
  'Periodo de uso de 16/10/2026 a 15/11/2026',
  'Vencimento 09/12/2026',
  'Total a pagar R$ 43,77',
].join('\n');

// Conta de luz rural fictícia no formato da Enel (PROP-600): número repetido e "CEP:" sozinho.
const ENEL_RURAL = [
  'Companhia Energetica Exemplo',
  'Rua da Empresa, 100',
  'Fortaleza - CE - CEP: 60000-000',
  'CLASSIFICACAO DA UNIDADE CONSUMIDORA',
  'B2 RURAL-CONV. Rural',
  'FULANA TESTE DE SOUSA',
  'Setor BOA VISTA 00042 00042',
  'SITIO BOA VISTA PALHANO CE',
  'CEP: 62910-000',
  'CPF/CNPJ: 000.***.***-00',
  'VENCIMENTO 16/11/2026',
].join('\n');

describe('endereço pelo comprovante', () => {
  it('conta da Enel rural: número repetido e CEP numa linha só', () => {
    const found = parseAddressFromText(ENEL_RURAL, 'Fulana Teste de Sousa');
    expect(found.CEP).toBe('62910000');
    expect(found['UF do Endereço']).toBe('CE');
    expect(found['Endereço']).toBe('SETOR BOA VISTA');
    expect(found['Número']).toBe('42');
    expect(found['Mês do Comprovante de Residência']).toBe('11');
  });

  it('"SN" lido pela IA não vale como número: o texto do comprovante pode trocar', () => {
    for (const sn of ['SN', 'S/N', 'sem número']) expect(isWithoutNumber(sn)).toBe(true);
    expect(isWithoutNumber('0')).toBe(false);
    const data = { ...emptyCustomerRegistrationData(), CEP: '62910000', 'Endereço': 'SAO JOSE', 'Número': 'SN', Bairro: 'ZONA RURAL', 'Mês do Comprovante de Residência': '10', 'Ano do Comprovante de Residência': '2026' };
    expect(isAddressIncomplete(data)).toBe(true);
    const result = fillEmptyAddress(data, { 'Número': '167', 'Endereço': 'OUTRA' });
    expect(result.data['Número']).toBe('167');
    expect(result.data['Endereço']).toBe('SAO JOSE');
    expect(result.filled).toEqual(['Número']);
    expect(fillEmptyAddress(data, { 'Número': 'SN' }).filled).toEqual([]);
  });

  it('na leitura: IA diz "SN" mas a conta tem número → usa o número da conta', async () => {
    const extractor = {
      extract: vi.fn().mockResolvedValue({
        ...emptyCustomerRegistrationData(),
        'Nome do Cliente Completo': 'FULANA TESTE DE SOUSA',
        CEP: '62910000', 'Endereço': 'BOA VISTA', 'Número': 'SN', Bairro: 'ZONA RURAL',
        'Mês do Comprovante de Residência': '11', 'Ano do Comprovante de Residência': '2026',
      }),
      extractAddress: vi.fn().mockResolvedValue({ 'Número': 'SN' }),
    };
    const useCase = new GenerateCustomerRegistrationReportUseCase(
      {} as never, {} as never, { extract: () => ({}) } as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      extractor as never,
    );
    const { data } = await useCase.extractRegistrationData({
      chatId: 'proposal:p1', clientName: 'Fulana Teste de Sousa', brokerName: 'CORRETOR', additionalMessages: [],
      documentReadings: [{ filename: 'comprovante.jpeg', originalName: 'comprovante de endereço.jpeg', extension: 'jpeg', text: ENEL_RURAL, receivedAt: '', visionInputs: [] }],
    } as never);
    expect(data['Número']).toBe('42');
    expect(data['Endereço']).toBe('BOA VISTA');
  });

  it('vencimento em mês que ainda não chegou: vale o mês da emissão (PROP-625)', () => {
    const today = new Date('2026-12-29T20:00:00Z');
    const bill = (issue: string) =>
      ['NOTA FISCAL FATURA', issue, 'FULANA TESTE DE SOUSA', 'REFERÊNCIA (ANO/MÊS):', 'VENCIMENTO: 10/01/2027', 'TOTAL A PAGAR: 169,97'].join('\n');
    const date = (data: object) => [
      (data as Record<string, string>)['Mês do Comprovante de Residência'],
      (data as Record<string, string>)['Ano do Comprovante de Residência'],
    ];
    const read = { 'Mês do Comprovante de Residência': '01', 'Ano do Comprovante de Residência': '2027' };
    const fix = (text: string, data: object = read, now = today) =>
      date(withoutFutureProofDate(data, [{ filename: 'contrato.pdf', text: 'DATA DE EMISSÃO: 02/11/2026' }, { filename: 'conta.pdf', text }], now));

    const issued = bill('DATA DE EMISSÃO: 23/12/2026');
    expect(fix(issued)).toEqual(['12', '2026']);
    expect(date(parseAddressFromText(issued, '', today))).toEqual(['12', '2026']);
    // Em janeiro o vencimento já chegou: volta a valer o mês do vencimento.
    const january = new Date('2027-01-05T15:00:00Z');
    expect(fix(issued, read, january)).toEqual(['01', '2027']);
    expect(date(parseAddressFromText(issued, '', january))).toEqual(['01', '2027']);
    // Vencimento no mês atual, mesmo em dia que ainda não chegou: não muda.
    const thisMonth = { 'Mês do Comprovante de Residência': '12', 'Ano do Comprovante de Residência': '2026' };
    expect(fix(issued, thisMonth)).toEqual(['12', '2026']);
    // Sem emissão, ou com uma data antiga que não é da conta: não inventa.
    expect(fix(bill(''))).toEqual(['', '']);
    expect(fix(bill('CONTRATO EMITIDO EM 05/03/2020'))).toEqual(['', '']);
  });

  it('lê o bloco do destinatário perto do nome do cliente, não o da empresa', () => {
    expect(parseAddressFromText(BILL, 'Fulana Teste de Sousa')).toEqual({
      CEP: '62000000',
      'Município': 'HORIZONTE',
      'UF do Endereço': 'CE',
      'Endereço': 'R DAS FLORES',
      'Número': 'SN',
      Complemento: 'BLC 2 AP 201',
      Bairro: 'CENTRO',
      'Mês do Comprovante de Residência': '12',
      'Ano do Comprovante de Residência': '2026',
    });
  });

  it('lê rua com número', () => {
    const result = parseAddressFromText('MARIA TESTE SILVA\nRUA EXEMPLO, 123\nJARDIM\n60000-000 FORTALEZA CE', 'Maria Teste Silva');
    expect(result).toMatchObject({ 'Endereço': 'RUA EXEMPLO', 'Número': '123', Bairro: 'JARDIM', CEP: '60000000' });
  });

  it('TR é travessa e fica no endereço (PROP-603)', () => {
    const result = parseAddressFromText('MARIA TESTE SILVA\nTR DAS FLORES, 70\nCENTRO\n62000-000 CIDADE EXEMPLO CE', 'Maria Teste Silva');
    expect(result).toMatchObject({ 'Endereço': 'TR DAS FLORES', 'Número': '70' });
  });

  it('acha o comprovante pelo nome do arquivo e deixa documento de identidade de fora', () => {
    const ranked = rankAddressProofs([
      { filename: 'rg cliente.jpeg', text: '' },
      { filename: 'Comprovante_pix.pdf', text: 'Pix enviado' },
      { filename: 'endereço cliente.pdf', text: BILL },
    ]);
    expect(ranked.map((item) => item.filename)).toEqual(['endereço cliente.pdf']);
  });

  it('só preenche campo vazio', () => {
    const data = { ...emptyCustomerRegistrationData(), 'Endereço': 'RUA JA LIDA' };
    const result = fillEmptyAddress(data, { 'Endereço': 'OUTRA', CEP: '62000000' });
    expect(result.data['Endereço']).toBe('RUA JA LIDA');
    expect(result.filled).toEqual(['CEP']);
    expect(isAddressIncomplete(result.data)).toBe(true);
  });

  it('na leitura: endereço vazio é completado pelo comprovante e pelo CEP', async () => {
    const extractor = {
      extract: vi.fn().mockResolvedValue({ ...emptyCustomerRegistrationData(), 'Nome do Cliente Completo': 'FULANA TESTE DE SOUSA' }),
      // A segunda leitura (IA) também não acha: vale o texto + CEP.
      extractAddress: vi.fn().mockResolvedValue({}),
    };
    const cepLookup = vi.fn().mockResolvedValue({ logradouro: 'Rua das Flores', bairro: 'Centro', localidade: 'Horizonte', uf: 'CE' });
    const useCase = new GenerateCustomerRegistrationReportUseCase(
      {} as never,
      {} as never,
      { extract: () => ({}) } as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      extractor as never,
      undefined,
      cepLookup,
    );

    const { data, extractionEngine } = await useCase.extractRegistrationData({
      chatId: 'proposal:p1',
      clientName: 'Fulana Teste de Sousa',
      brokerName: 'CORRETOR',
      additionalMessages: [],
      documentReadings: [
        { filename: 'rg.jpeg', originalName: 'rg.jpeg', extension: 'jpeg', text: '', receivedAt: '', visionInputs: [] },
        { filename: 'endereco.pdf', originalName: 'endereço cliente.pdf', extension: 'pdf', text: BILL, receivedAt: '', visionInputs: [] },
      ],
    } as never);

    expect(extractor.extractAddress).toHaveBeenCalledTimes(1);
    expect(data.CEP).toBe('62000000');
    expect(data['Número']).toBe('SN');
    expect(data['Bairro']).toBe('CENTRO');
    expect(data['Mês do Comprovante de Residência']).toBe('12');
    expect(extractionEngine).toContain('endereço pelo comprovante');
  });
});
