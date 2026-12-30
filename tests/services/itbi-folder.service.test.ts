import { PDFDocument } from 'pdf-lib';
import { describe, expect, it, vi } from 'vitest';
import { EMPTY_ITBI_PARTY, emptyItbiData, type ItbiData } from '../../src/app/domain/constants/itbi-espelho.js';
import {
  classifyItbiDocument,
  itbiFindings,
  itbiItems,
  normalizeItbiCity,
  readItbiDocument,
} from '../../src/app/domain/constants/itbi-folder.js';
import type { ItbiFolderState } from '../../src/app/domain/interfaces/itbi-folder-store.interface.js';
import { ItbiFolderService } from '../../src/app/services/itbi-folder.service.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const ADMIN = { id: 'adm', name: 'Admin Teste' };
const TODAY = '2026-12-30';

function data(change: { city?: string; buyer?: string; seller?: string; sellerDoc?: string } = {}): ItbiData {
  const base = emptyItbiData();
  base.adquirentes = [{ ...EMPTY_ITBI_PARTY, nome: 'MARIA TESTE DA SILVA', cpfCnpj: '111.222.333-44', estadoCivil: change.buyer ?? 'Solteiro(a)' }];
  base.transmitentes = [{ ...EMPTY_ITBI_PARTY, nome: 'JOAO EXEMPLO DE SOUZA', cpfCnpj: change.sellerDoc ?? '555.666.777-88', estadoCivil: change.seller ?? 'Solteiro(a)' }];
  base.imovel.matricula = '12.345';
  base.imovel.cidade = change.city ?? 'FORTALEZA';
  return base;
}

const keys = (value: ItbiData, required = true) =>
  itbiItems(value, value.imovel.cidade).filter((item) => !required || item.required).map((item) => item.key);
const read = (filename: string, text: string, value = data()) =>
  readItbiDocument({ filename, text, digitalSignature: false, data: value, version: 'v', today: TODAY });

describe('Pasta do ITBI: o que cada prefeitura pede', () => {
  it('pede a certidão de casamento só de quem é casado, e o comprovante de endereço sempre', () => {
    expect(keys(data())).not.toContain('comprador_certidao');
    expect(keys(data({ buyer: 'Casado(a)' }))).toContain('comprador_certidao');
    expect(keys(data({ buyer: 'Casado(a)' }))).not.toContain('vendedor_certidao');
    expect(keys(data({ seller: 'União Estável' }))).toContain('vendedor_certidao');
    expect(keys(data())).toEqual(expect.arrayContaining(['comprador_residencia', 'vendedor_residencia', 'matricula', 'laudo']));
  });

  it('sem o estado civil, pede para confirmar em vez de deixar passar', () => {
    const item = itbiItems(data({ buyer: '' }), 'FORTALEZA').find((entry) => entry.key === 'comprador_certidao');
    expect(item).toMatchObject({ required: true, hint: expect.stringContaining('Não precisa') });
  });

  it('declaração, ofício, contrato, IPTU e CND conforme o município', () => {
    for (const city of ['ITAITINGA', 'EUSÉBIO', 'Maracanaú', 'Caucaia - CE']) expect(keys(data({ city }))).toContain('declaracao');
    expect(keys(data({ city: 'PACAJUS' }))).toEqual(expect.arrayContaining(['oficio', 'contrato']));
    expect(keys(data({ city: 'ITAITINGA' }))).toContain('iptu');
    expect(keys(data({ city: 'PACATUBA' }))).toContain('cnd');
    expect(keys(data({ city: 'PACATUBA' }))).not.toContain('vendedor_residencia');
    expect(keys(data({ city: 'FORTALEZA' }))).not.toContain('declaracao');
    expect(normalizeItbiCity('Maracanaú/CE')).toBe('MARACANAU');
  });

  it('empresa vendedora: contrato social e documento do representante, sem certidão', () => {
    const value = data({ sellerDoc: '11.222.333/0001-44', seller: '' });
    expect(keys(value)).toContain('vendedor_empresa');
    expect(keys(value)).not.toContain('vendedor_certidao');
  });
});

describe('Pasta do ITBI: qual documento é qual', () => {
  it.each([
    ['ITBI FORTALEZA - MARIA TESTE.pdf', '', 'requerimento'],
    ['Declaracao ITBI CAIXA - MARIA.pdf', '', 'declaracao'],
    ['Oficio ITBI Pacajus - MARIA.pdf', '', 'oficio'],
    ['LAUDO.pdf', '', 'laudo'],
    ['certidao de casamento.jpg', '', 'casamento'],
    ['matricula atualizada.pdf', '', 'matricula'],
    ['CNH maria.pdf', '', 'identidade'],
    ['conta enel.pdf', '', 'residencia'],
    ['DANFCOM.pdf', '', 'residencia'],
    ['scan003.pdf', 'DOCUMENTO AUXILIAR DA NOTA FISCAL FATURA DE SERVIÇOS DE COMUNICAÇÃO ELETRÔNICA', 'residencia'],
    ['espelho da proposta.pdf', 'Matrícula do imóvel 12345', 'outro'],
    ['scan001.pdf', 'REGISTRO DE IMÓVEIS\nMATRÍCULA 12.345\nIMÓVEL: um terreno, inscrito no IPTU sob 99\ncertidão de casamento', 'matricula'],
    ['scan002.pdf', 'CERTIDÃO DE CASAMENTO\nMATRÍCULA: 0192 0155', 'casamento'],
  ])('%s → %s', (filename, text, kind) => expect(classifyItbiDocument(filename, text)).toBe(kind));
});

describe('Pasta do ITBI: conferência', () => {
  const rule = (key: string, value = data()) => itbiItems(value, value.imovel.cidade).find((item) => item.key === key)!;
  const warns = (key: string, reading: ReturnType<typeof read>) =>
    itbiFindings(rule(key), [reading], data(), TODAY).filter((item) => item.level === 'warn').map((item) => item.text);

  it('confere nome ou CPF e avisa quando é de outra pessoa', () => {
    expect(warns('comprador_identidade', read('rg.pdf', 'REPUBLICA FEDERATIVA Nome MARIA TESTE DA SILVA nascimento 01/01/1990'))).toEqual([]);
    expect(warns('comprador_identidade', read('rg.pdf', 'REPUBLICA FEDERATIVA DO BRASIL carteira CPF 111.222.333-44 registro geral'))).toEqual([]);
    expect(warns('comprador_identidade', read('rg.pdf', 'REPUBLICA FEDERATIVA Nome PEDRO OUTRO NOME QUALQUER carteira de identidade'))[0]).toContain('Não achei MARIA');
  });

  it('confere número e validade da matrícula', () => {
    expect(warns('matricula', read('m.pdf', 'REGISTRO DE IMÓVEIS MATRÍCULA Nº 12.345 emitida em 10 de dezembro de 2026'))).toEqual([]);
    expect(warns('matricula', read('m.pdf', 'REGISTRO DE IMÓVEIS MATRÍCULA Nº 99.999 emitida em 01/08/2026'))).toEqual([
      expect.stringContaining('Não achei o número'),
      expect.stringContaining('Passou dos 90 dias'),
    ]);
  });

  it('laudo vencido e arquivo ilegível viram aviso', () => {
    expect(warns('laudo', read('laudo.pdf', 'LAUDO matrícula 12345 data de validade: 01/11/2026 avaliação'))).toEqual(['Venceu em 01/11/2026.']);
    expect(warns('comprador_identidade', read('foto.jpg', ''))).toEqual(['Um arquivo não deu para ler: confira abrindo.']);
  });

  it('assinatura à mão é sempre conferida por uma pessoa', () => {
    expect(warns('requerimento', read('itbi.pdf', 'Requerimento de ITBI adquirente MARIA TESTE DA SILVA dados')).join()).toContain('Confira a assinatura');
  });
});

function setup(files: Array<{ name: string; scope?: string; text?: string; bytes?: Uint8Array }>, value = data()) {
  let state: ItbiFolderState = { readings: {}, items: {} };
  const cities = new Map<string, { link: string; notes: string }>();
  const document = (file: (typeof files)[number]) => ({
    id: file.name, displayName: file.name, originalFilename: file.name, filename: file.name,
    contentType: 'application/pdf', storageLocation: file.name, documentScope: file.scope ?? 'proposal',
  });
  const of = (scope: string) => files.filter((file) => (file.scope ?? 'proposal') === scope).map(document);
  const readText = vi.fn(async (_buffer: Buffer, filename: string) => files.find((file) => file.name === filename)?.text ?? '');
  const service = new ItbiFolderService(
    { getForProposal: async () => ({ espelho: null, warnings: [], data: value }) },
    { getById: async () => ({ id: 'p1', documents: of('proposal'), sellerDocuments: of('seller'), propertyDocuments: of('property'), emailDocuments: [], incomeValidationDocuments: [] }) } as never,
    {
      get: async () => structuredClone(state),
      save: async (_id, next) => { state = structuredClone(next); },
      getCity: async (city) => cities.get(city) ?? null,
      saveCity: async (city, next) => { cities.set(city, next); },
    },
    { download: async (location) => Buffer.from(files.find((file) => file.name === location)?.bytes ?? '%PDF') },
    readText,
    logger as never,
    () => new Date(`${TODAY}T15:00:00Z`),
  );
  const docsOf = (folder: { items: Array<{ key: string; documents: string[] }> }, key: string) => folder.items.find((item) => item.key === key)?.documents;
  return { service, files, readText, docsOf };
}

describe('Pasta do ITBI: serviço', () => {
  it('separa os documentos do comprador e do vendedor pela aba e depois pelo nome lido', async () => {
    const { service, docsOf, readText } = setup([
      { name: 'cnh.pdf' },
      { name: 'rg.pdf', scope: 'seller' },
      { name: 'rg 2.pdf', text: 'REPUBLICA FEDERATIVA DO BRASIL Nome JOAO EXEMPLO DE SOUZA identidade' },
    ]);
    const before = await service.get('p1', ADMIN);
    expect(docsOf(before, 'comprador_identidade')).toEqual(['cnh.pdf', 'rg 2.pdf']);
    expect(before.unread).toBe(3);

    const after = await service.read('p1', ADMIN);
    expect(docsOf(after, 'comprador_identidade')).toEqual(['cnh.pdf']);
    expect(docsOf(after, 'vendedor_identidade')?.sort()).toEqual(['rg 2.pdf', 'rg.pdf']);
    expect(after.unread).toBe(0);

    await service.read('p1', ADMIN);
    expect(readText).toHaveBeenCalledTimes(3);
  });

  it('lê os campos preenchidos do requerimento da prefeitura', async () => {
    const pdf = await PDFDocument.create();
    const field = pdf.getForm().createTextField('nome');
    field.setText('MARIA TESTE DA SILVA');
    field.addToPage(pdf.addPage());
    const { service } = setup([{ name: 'ITBI FORTALEZA.pdf', text: 'REQUERIMENTO DE ITBI prefeitura de Fortaleza dados do adquirente', bytes: await pdf.save() }]);
    const folder = await service.read('p1', ADMIN);
    expect(folder.items.find((item) => item.key === 'requerimento')?.findings).toContainEqual({ level: 'ok', text: 'Achei MARIA TESTE DA SILVA.' });
  });

  it('conferido vale só para aqueles arquivos', async () => {
    const { service, files } = setup([{ name: 'laudo.pdf' }]);
    const laudo = (folder: Awaited<ReturnType<typeof service.get>>) => folder.items.find((item) => item.key === 'laudo')!;
    expect(laudo(await service.setItem('p1', 'laudo', { checked: true }, ADMIN)).checked?.by).toBe('Admin Teste');
    files.push({ name: 'laudo novo.pdf' });
    const folder = await service.get('p1', ADMIN);
    expect(laudo(folder).documents).toHaveLength(2);
    expect(laudo(folder).checked).toBeNull();
  });

  it('escolher um arquivo tira ele do outro item, e não confere item vazio', async () => {
    const { service, docsOf } = setup([{ name: 'laudo.pdf' }, { name: 'foto.pdf' }]);
    const folder = await service.setItem('p1', 'matricula', { documents: ['laudo.pdf', 'nao-existe'] }, ADMIN);
    expect(docsOf(folder, 'matricula')).toEqual(['laudo.pdf']);
    expect(docsOf(folder, 'laudo')).toEqual([]);
    expect(folder.documents.find((item) => item.id === 'foto.pdf')?.item).toBeNull();
    await expect(service.setItem('p1', 'laudo', { checked: true }, ADMIN)).rejects.toThrow('Escolha o documento');
  });

  it('link da prefeitura: padrão, ajustado e inválido', async () => {
    const { service } = setup([]);
    expect((await service.get('p1', ADMIN)).link).toContain('sefin.fortaleza');
    expect((await service.setCity('p1', { link: 'exemplo.ce.gov.br/itbi', notes: ' anexar separado ' }, ADMIN))).toMatchObject({
      link: 'https://exemplo.ce.gov.br/itbi',
      notes: 'anexar separado',
    });
    await expect(service.setCity('p1', { link: 'javascript:alert(1)', notes: '' }, ADMIN)).rejects.toThrow('Link inválido');
  });

  it('marcar enquanto lê não se perde', async () => {
    const { service } = setup([{ name: 'laudo.pdf' }, { name: 'cnh.pdf' }]);
    await Promise.all([service.read('p1', ADMIN), service.setItem('p1', 'laudo', { checked: true }, ADMIN)]);
    const folder = await service.get('p1', ADMIN);
    expect(folder.unread).toBe(0);
    expect(folder.items.find((item) => item.key === 'laudo')?.checked).not.toBeNull();
  });
});
