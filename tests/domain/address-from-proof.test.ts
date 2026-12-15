import { describe, expect, it, vi } from 'vitest';
import {
  fillEmptyAddress,
  isAddressIncomplete,
  parseAddressFromText,
  rankAddressProofs,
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

describe('endereço pelo comprovante', () => {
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
