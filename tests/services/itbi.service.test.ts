import { describe, expect, it, vi } from 'vitest';
import { EMPTY_ITBI_PARTY } from '../../src/app/domain/constants/itbi-espelho.js';
import { ItbiService, mergeBuyers, partyFromRegistration } from '../../src/app/services/itbi.service.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

function doc(name: string, uploadedAt = '2026-01-01T00:00:00Z') {
  return {
    id: name,
    filename: name,
    originalFilename: name,
    displayName: name,
    contentType: 'application/pdf',
    sizeBytes: 1,
    uploadedAt,
    uploadedByUserId: null,
    uploadedByName: '',
    isUploadedByProposalOwner: true,
    storageLocation: `loc/${name}`,
    documentScope: 'proposal',
  };
}

function proposal(documents: ReturnType<typeof doc>[]) {
  return {
    id: 'p1',
    client: { name: 'Cliente Form', cpf: '111.222.333-44', phone: '(85) 98888-7777', email: 'Cliente@Form.com' },
    property: { type: 'Novo', city: 'Horizonte', state: 'CE' },
    documents,
    propertyDocuments: [],
    sellerDocuments: [],
    emailDocuments: [],
    incomeValidationDocuments: [],
  };
}

const ESPELHO_TEXT = [
  'CONCESSÃO - Espelho da Proposta',
  '1 - IDENTIFICAÇÃO DA PROPOSTA',
  '2 - PARTICIPANTE',
  '2.1 - Dados do Participante - Proponente/Comprador',
  'COCLI: \tCPF: 111.222.333-44',
  'Nome: CLIENTE DO ESPELHO',
  '3 - IMÓVEL',
  '3.2 - Dados do Imóvel',
  'Bairro: CENTRO \tMunicípio: PACAJUS',
  'UF: CE \tInscrição Municipal:',
  '5 - VALORES DA OPERAÇÃO',
  'Valor Compra e Venda ou Orçamento Proposto pelo Cliente: 150.000,00',
].join('\n');

const REGISTRATION = {
  'Nome do Cliente Completo': 'Cliente do Cadastro',
  'CPF do Cliente': '11122233344',
  'Número da Carteira Nacional de Habilitação': '0099',
  'Órgão Emissor': 'DETRAN',
  'Telefone Celular DDD': '85',
  'Telefone Celular Número': '988887777',
  'E-mail': 'Cad@Exemplo.com',
  'Tipo de Logradouro': 'Rua',
  Endereço: 'das Palmeiras',
  Número: '12',
  Bairro: 'Centro',
  Município: 'Fortaleza',
  'UF do Endereço': 'ce',
  CEP: '60000-000',
};

function service(options: { documents: ReturnType<typeof doc>[]; text?: string; job?: unknown }) {
  const download = vi.fn(async (location: string) => Buffer.from(location));
  const extractText = vi.fn(async () => options.text ?? ESPELHO_TEXT);
  const itbi = new ItbiService(
    { getById: vi.fn(async () => proposal(options.documents)) } as never,
    { download },
    { getByProposalId: vi.fn(async () => options.job ?? null) } as never,
    logger as never,
    extractText,
  );
  return { itbi, download, extractText };
}

describe('ItbiService', () => {
  it('lê o espelho mais recente e completa o comprador com o Cadastro CAIXA', async () => {
    const { itbi, download } = service({
      documents: [doc('RG.pdf'), doc('espelho antigo.pdf', '2026-01-01'), doc('Espelho novo.pdf', '2026-02-01')],
      job: { registrationData: REGISTRATION, people: [] },
    });

    const result = await itbi.getForProposal({ proposalId: 'p1', adminUserId: 'admin' });

    expect(download).toHaveBeenCalledTimes(1);
    expect(download).toHaveBeenCalledWith('loc/Espelho novo.pdf');
    expect(result.espelho).toEqual({ filename: 'Espelho novo.pdf' });
    expect(result.data.imovel.cidade).toBe('PACAJUS');
    expect(result.data.valores.compraVenda).toBe('150.000,00');
    expect(result.data.adquirentes[0]).toMatchObject({
      nome: 'CLIENTE DO ESPELHO',
      documentoNumero: '0099',
      telefone: '(85) 98888-7777',
      email: 'cad@exemplo.com',
      logradouro: 'RUA DAS PALMEIRAS',
      uf: 'CE',
    });
    expect(result.warnings.some((warning) => warning.includes('IPTU'))).toBe(true);
  });

  it('sem espelho: avisa e usa o cadastro e o município da proposta', async () => {
    const { itbi, download } = service({
      documents: [doc('RG.pdf')],
      job: { registrationData: REGISTRATION, people: [] },
    });

    const result = await itbi.getForProposal({ proposalId: 'p1', adminUserId: 'admin' });

    expect(download).not.toHaveBeenCalled();
    expect(result.espelho).toBeNull();
    expect(result.warnings[0]).toContain('Espelho da proposta não encontrado');
    expect(result.data.imovel.cidade).toBe('HORIZONTE');
    expect(result.data.adquirentes[0].nome).toBe('CLIENTE DO CADASTRO');
  });

  it('arquivo com "espelho" no nome que não é o espelho do SIOPI vira aviso', async () => {
    const { itbi } = service({ documents: [doc('espelho foto.pdf')], text: 'imagem sem texto' });

    const result = await itbi.getForProposal({ proposalId: 'p1', adminUserId: 'admin' });

    expect(result.espelho).toBeNull();
    expect(result.warnings.some((warning) => warning.includes('não parece o espelho'))).toBe(true);
    expect(result.data.adquirentes[0]).toMatchObject({ nome: 'CLIENTE FORM', email: 'cliente@form.com' });
  });
});

describe('mergeBuyers', () => {
  it('não troca o que veio do espelho e só completa pelo mesmo CPF', () => {
    const buyers = mergeBuyers(
      [
        { ...EMPTY_ITBI_PARTY, nome: 'A', cpfCnpj: '111.222.333-44', email: 'a@espelho.com' },
        { ...EMPTY_ITBI_PARTY, nome: 'B', cpfCnpj: '999.999.999-99' },
      ],
      [REGISTRATION],
      proposal([]),
    );

    expect(buyers[0]).toMatchObject({ nome: 'A', email: 'a@espelho.com', documentoNumero: '0099' });
    expect(buyers[1]).toMatchObject({ nome: 'B', documentoNumero: '' });
  });

  it('monta o comprador a partir do cadastro', () => {
    expect(partyFromRegistration(REGISTRATION)).toMatchObject({
      nome: 'CLIENTE DO CADASTRO',
      cpfCnpj: '111.222.333-44',
      cidade: 'FORTALEZA',
    });
  });
});
