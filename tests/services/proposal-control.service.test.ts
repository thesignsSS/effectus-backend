import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ControlProposal } from '../../src/app/domain/constants/proposal-control.js';
import type { MatriculaDocument } from '../../src/app/domain/constants/matricula-emission.js';
import type { ControlRecord, ProposalControlStore } from '../../src/app/domain/interfaces/proposal-control-store.interface.js';
import { ProposalControlHttpRoutes } from '../../src/app/infra/http/proposal-control-http.routes.js';
import { ProposalControlService } from '../../src/app/services/proposal-control.service.js';

const ADMIN = { id: 'a1', name: 'Admin Teste' };
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

const proposal = (id: string, cpf: string, changes: Partial<ControlProposal> = {}): ControlProposal => ({
  id, code: `PROP-${id}`, status: 'conformidade', brokerUserId: 'b1', brokerName: 'CORRETOR TESTE', clientName: `CLIENTE ${id}`,
  clientCpf: cpf, propertyType: 'Usado', propertyCity: 'Fortaleza', createdAt: '2026-12-10T12:00:00Z', comments: [], registration: null, ...changes,
});

const matricula = (id: string, uploadedAt: string, filename = `Matricula ${id}.pdf`): MatriculaDocument => ({
  id, proposalId: '1', filename, scope: 'property', storageLocation: id, uploadedAt,
});
const certificate = (date: string) => `Registro de Imóveis. Matrícula 123. Certidão de inteiro teor, válida por 30 dias. Fortaleza, ${date}`;

function memoryStore(proposals: ControlProposal[], documents: MatriculaDocument[]) {
  const records: ControlRecord[] = [];
  const store: ProposalControlStore = {
    listByProposals: async (ids) => records.filter((item) => item.proposalId && ids.includes(item.proposalId)),
    listByMonth: async (month) => records.filter((item) => item.month === month),
    listUsed: async () => records.filter((item) => item.kind === 'used' || item.data.usados === true),
    getById: async (id) => records.find((item) => item.id === id) ?? null,
    save: async (input) => {
      const record = { ...input, id: input.id ?? `c${records.length + 1}` } as ControlRecord;
      const index = records.findIndex((item) => item.id === record.id);
      if (index >= 0) records[index] = record;
      else records.push(record);
      return record;
    },
    remove: async (id) => void records.splice(records.findIndex((item) => item.id === id), 1),
    proposalsById: async (ids) => proposals.filter((item) => ids.includes(item.id)),
    proposalsCreatedBetween: async (from, to) => proposals.filter((item) => item.createdAt >= from && item.createdAt < to),
    usedProposals: async (statuses) => proposals.filter((item) => /usado/i.test(item.propertyType) && statuses.includes(item.status)),
    documentsOf: async (ids) => documents.filter((item) => ids.includes(item.proposalId)),
    proposalsByCpf: async (cpfs) => proposals.filter((item) => cpfs.includes(item.clientCpf)),
  };
  return { store, records };
}

const SHEET = [
  'CORRETOR\tNOME\tCPF\tRESTRIÇÃO\tDOCUMENTAÇÃO\t3 ANOS\tFORMAL 1 (R$)\tSTATUS\tVL DE FINAN.  AP.\tCONTINUIDADE',
  'Corretor\tMaria Teste\t11144477735\trenda\tusado 225mil\tSim\tR$ 2.000,00\tREPROVADO\tR$ 180.000,00\tNão',
  'Corretor\tJoao Exemplo\t52998224725\t\tnovo\tNão\tR$ 1.500,00\tAPROVADO\tR$ 168.000,00\tNão',
].join('\n');

describe('controle de clientes e de usados', () => {
  const audit = vi.fn(async () => undefined);
  const notify = vi.fn(async () => []);
  let now = new Date('2026-12-29T14:00:00Z');
  const notifyAdmins = vi.fn(async () => []);
  const readText = vi.fn(async (_document: MatriculaDocument) => '');
  const build = (proposals: ControlProposal[], documents: MatriculaDocument[] = []) => {
    const memory = memoryStore(proposals, documents);
    const service = new ProposalControlService(memory.store, { appendAuditComment: audit }, { notifyBrokerAboutMatricula: notify, notifyAdminsAboutCaixaRegistration: notifyAdmins }, logger as never, readText, () => now);
    return { ...memory, service };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    now = new Date('2026-12-29T14:00:00Z');
  });

  it('importa: mostra antes, liga pelo CPF, traz a de outro mês e não duplica ao repetir', async () => {
    const { service, records } = build([proposal('1', '11144477735', { createdAt: '2026-11-20T12:00:00Z', status: 'condicionado' })]);
    const preview = await service.import(SHEET, '2026-12', false, ADMIN);
    expect(preview).toEqual({ kind: 'clients', total: 2, matched: 1, withoutProposal: ['Joao Exemplo'], ignored: 0 });
    expect(records).toHaveLength(0);

    await service.import(SHEET, '2026-12', true, ADMIN);
    await service.import(SHEET, '2026-12', true, ADMIN);
    expect(records).toHaveLength(2);

    const rows = await service.list('clients', '2026-12');
    // A da proposta segue a situação do sistema; a sem proposta fica com a da planilha.
    expect(rows.map((row) => [row.proposalCode, row.values.nome, row.values.status, row.values.restricao, row.values.formal1])).toEqual([
      ['PROP-1', 'CLIENTE 1', 'CONDICIONADO', 'renda', 2000],
      [null, 'Joao Exemplo', 'APROVADO', null, 1500],
    ]);
  });

  it('importar não troca o que já foi digitado', async () => {
    const { service } = build([proposal('1', '11144477735')]);
    await service.edit('clients', { proposalId: '1' }, 'restricao', 'profissão', ADMIN);
    await service.import(SHEET, '2026-12', true, ADMIN);
    expect((await service.list('clients', '2026-12'))[0]!.values.restricao).toBe('profissão');
  });

  it('pede a matrícula ao corretor uma vez só, no horário do escritório', async () => {
    const { service } = build([proposal('1', '11144477735')]);
    await service.edit('used', { proposalId: '1' }, 'matriculaEmissao', '2026-12-04', ADMIN);

    now = new Date('2026-12-29T02:00:00Z');
    expect(await service.requestDueMatriculas()).toBe(0);
    now = new Date('2026-12-29T14:00:00Z');
    expect(await service.requestDueMatriculas()).toBe(1);
    expect(await service.requestDueMatriculas()).toBe(0);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ brokerUserId: 'b1', message: expect.stringContaining('03/01/2027') }));
    expect(audit).toHaveBeenCalledTimes(1);
  });

  it('matrícula anexada: atualiza a emissão, troca o vencimento digitado e lê uma vez só', async () => {
    const { service } = build([proposal('1', '11144477735')], [matricula('a', '2026-12-29T12:00:00Z')]);
    await service.edit('used', { proposalId: '1' }, 'matriculaEmissao', '27/10/2026', ADMIN);
    await service.edit('used', { proposalId: '1' }, 'matriculaVencimento', '27/11/2026', ADMIN);
    readText.mockResolvedValue(certificate('21 de dezembro de 2026'));
    expect(await service.readNewMatriculas()).toBe(1);
    const [row] = await service.list('used', '');
    expect([row!.values.matriculaEmissao, row!.values.matriculaVencimento]).toEqual(['2026-12-21', '2027-01-20']);
    expect(notifyAdmins).toHaveBeenCalledWith(expect.objectContaining({ proposalId: '1', message: expect.stringContaining('Emissão 21/12/2026, vence em 20/01/2027') }));
    expect(await service.readNewMatriculas()).toBe(0);
    expect(notifyAdmins).toHaveBeenCalledTimes(1);
  });

  it('matrícula mais velha ou de leitura duvidosa não mexe na data; só a duvidosa avisa', async () => {
    const { service } = build([proposal('1', '11144477735')], [matricula('velha', '2026-12-29T12:00:00Z'), matricula('ruim', '2026-12-29T13:00:00Z')]);
    await service.edit('used', { proposalId: '1' }, 'matriculaEmissao', '20/12/2026', ADMIN);
    readText.mockImplementation(async ({ id }) => (id === 'velha' ? certificate('1 de outubro de 2026') : 'ilegível'));
    expect(await service.readNewMatriculas()).toBe(2);
    expect((await service.list('used', ''))[0]!.values.matriculaEmissao).toBe('2026-12-20');
    expect(notifyAdmins).toHaveBeenCalledTimes(1);
    expect(notifyAdmins).toHaveBeenCalledWith(expect.objectContaining({ title: 'PROP-1: preencha a data da matrícula' }));
  });

  it('vencimento digitado da mesma matrícula: preenche a emissão', async () => {
    const { service } = build([proposal('1', '11144477735')], [matricula('a', '2026-11-05T12:00:00Z', 'MAT 123 INTEIRO TEOR - PEDIDO 456.pdf')]);
    await service.edit('used', { proposalId: '1' }, 'matriculaVencimento', '27/11/2026', ADMIN);
    readText.mockResolvedValue(certificate('27 de outubro de 2026'));
    await service.readNewMatriculas();
    const [row] = await service.list('used', '');
    expect([row!.values.matriculaEmissao, row!.values.matriculaVencimento]).toEqual(['2026-10-27', '2026-11-26']);
  });

  it('anexo antigo completa a data e avisa; falha ao abrir é tentada 3 vezes', async () => {
    const { service } = build([proposal('1', '11144477735')], [matricula('a', '2026-12-05T12:00:00Z'), matricula('b', '2026-12-29T12:00:00Z', 'certidao-ABCDE.pdf')]);
    readText.mockImplementation(async ({ id }) => {
      if (id === 'b') throw new Error('fora do ar');
      return certificate('3 de dezembro de 2026');
    });
    expect([await service.readNewMatriculas(), await service.readNewMatriculas(), await service.readNewMatriculas(), await service.readNewMatriculas()]).toEqual([2, 1, 1, 0]);
    expect((await service.list('used', ''))[0]!.values.matriculaEmissao).toBe('2026-12-03');
    expect(notifyAdmins).toHaveBeenCalledTimes(1);
  });

  it('usado que sai das etapas some da lista e volta com os dados guardados', async () => {
    const item = proposal('1', '11144477735');
    const { service } = build([item]);
    await service.edit('used', { proposalId: '1' }, 'observacao', 'falta o laudo', ADMIN);
    item.status = 'renda_validada';
    expect(await service.list('used', '')).toHaveLength(0);
    item.status = 'validacao_renda';
    expect((await service.list('used', ''))[0]!.values.observacao).toBe('falta o laudo');
  });

  it('a matrícula que acabou de chegar passa na frente das antigas de outras propostas', async () => {
    const old = ['a', 'b', 'c', 'd'].map((id, day) => matricula(id, `2026-11-0${day + 1}T12:00:00Z`));
    const { service } = build([proposal('1', '11144477735'), proposal('2', '52998224725')], [...old, { ...matricula('nova', '2026-12-28T12:00:00Z'), proposalId: '2' }]);
    readText.mockResolvedValue('ilegível');
    expect(await service.readNewMatriculas()).toBe(3);
    expect(readText.mock.calls.map(([document]) => document.id)).toEqual(['nova', 'd', 'c']);
    expect(await service.readNewMatriculas()).toBe(2);
  });

  it('vencida ou sem matrícula: pede uma vez; o botão pede de novo', async () => {
    const { service } = build([proposal('1', '11144477735'), proposal('2', '52998224725'), proposal('3', '39053344705', { status: 'assinatura_contrato' })]);
    await service.edit('used', { proposalId: '1' }, 'matriculaVencimento', '2026-10-02', ADMIN);
    expect(await service.requestDueMatriculas()).toBe(2);
    expect(await service.requestDueMatriculas()).toBe(0);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ proposalId: '1', message: expect.stringContaining('venceu em 02/10/2026') }));
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ proposalId: '2', message: expect.stringContaining('Não encontramos a matrícula') }));
    expect(notifyAdmins).toHaveBeenCalledTimes(2);
    expect(notifyAdmins).toHaveBeenCalledWith(
      expect.objectContaining({ proposalId: '1', title: expect.stringContaining('matrícula pedida ao corretor'), message: expect.stringContaining('foi avisado: ') }),
    );
    await service.requestMatricula({ proposalId: '2' }, ADMIN);
    expect(notify).toHaveBeenCalledTimes(3);
  });

  it('não pede o que o corretor já mandou: espera a leitura e, na dúvida, alguém conferir', async () => {
    const { service } = build([proposal('1', '11144477735')], [matricula('a', '2026-12-20T12:00:00Z')]);
    expect(await service.requestDueMatriculas()).toBe(0);
    readText.mockResolvedValue('ilegível');
    await service.readNewMatriculas();
    expect(notifyAdmins).toHaveBeenCalledTimes(1);
    expect(await service.requestDueMatriculas()).toBe(0);
    await service.edit('used', { proposalId: '1' }, 'matriculaEmissao', '01/11/2026', ADMIN);
    expect(await service.requestDueMatriculas()).toBe(1);
  });

  it('sem a tabela no banco, só registra no log', async () => {
    const { service, store } = build([]);
    store.listUsed = async () => { throw new Error('relation does not exist'); };
    expect(await service.requestDueMatriculas()).toBe(0);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('só exclui linha importada, nunca a de uma proposta; mês antigo é recusado', async () => {
    const { service, records } = build([proposal('1', '11144477735')]);
    await service.import(SHEET, '2026-12', true, ADMIN);
    await expect(service.removeImported(records.find((item) => item.proposalId)!.id)).rejects.toThrow('não pode ser excluída');
    await service.removeImported(records.find((item) => !item.proposalId)!.id);
    expect(records).toHaveLength(1);
    await expect(service.list('clients', '2026-11')).rejects.toThrow('Mês inválido');
  });

  it('corretor não vê nem altera, mesmo chamando o servidor direto', async () => {
    const { service } = build([proposal('1', '11144477735')]);
    const profiles = { getById: async (id: string) => ({ isAdmin: id === 'a1', isActive: true, fullName: 'X' }) };
    const routes = new ProposalControlHttpRoutes(service, profiles as never, logger as never, 1000);
    const call = async (method: string, path: string, body?: object) => {
      const out = { status: 0, body: '' };
      const request = { method, headers: {}, async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(JSON.stringify(body)); } };
      const response = { writeHead: (status: number) => { out.status = status; }, end: (text: string) => { out.body = text; } };
      await routes.handle(request as never, new URL(`http://x${path}`), response as never);
      return out;
    };
    expect((await call('GET', '/api/proposal-control?userId=b1&kind=clients&month=2026-12')).status).toBe(403);
    expect((await call('GET', '/api/proposal-control?kind=clients&month=2026-12')).status).toBe(400);
    for (const action of ['cell', 'delete', 'import', 'matricula']) {
      expect((await call('POST', `/api/proposal-control/${action}`, { userId: 'b1' })).status).toBe(403);
    }
    const allowed = await call('GET', '/api/proposal-control?userId=a1&kind=clients&month=2026-12');
    expect(allowed.status).toBe(200);
    expect(JSON.parse(allowed.body).rows).toHaveLength(1);
  });
});
