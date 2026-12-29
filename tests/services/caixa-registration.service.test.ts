import { describe, expect, it, vi } from 'vitest';
import { isNameMismatchWithReceita } from '../../src/app/services/caixa-agreement-letter.service.js';
import { grayPng } from '../helpers-png.js';
import {
  CaixaRegistrationJob,
  CaixaRegistrationJobPatch,
  CaixaRegistrationStore,
  CaixaRobotState,
  CaixaRobotStatus,
} from '../../src/app/domain/interfaces/caixa-registration-store.interface.js';
import {
  CaixaRegistrationService,
  caixaRobotView,
  extractionTimeoutMs,
} from '../../src/app/services/caixa-registration.service.js';

class MemoryStore implements CaixaRegistrationStore {
  jobs: CaixaRegistrationJob[] = [];
  robot: CaixaRobotStatus | null = null;

  async createForProposal(input: { proposalId: string; clientCpf: string; clientName: string }) {
    const existing = this.jobs.find((job) => job.proposalId === input.proposalId);
    if (existing) return existing;
    const now = new Date().toISOString();
    const job: CaixaRegistrationJob = {
      id: `job-${this.jobs.length + 1}`,
      proposalId: input.proposalId,
      clientCpf: input.clientCpf,
      clientName: input.clientName,
      status: 'extracting',
      registrationData: {},
      missingFields: [],
      extractionEngine: null,
      resultMessage: null,
      screenshotPath: null,
      attempts: 0,
      reviewedAt: null,
      reviewedBy: null,
      claimedAt: null,
      finishedAt: null,
      createdAt: now,
      updatedAt: now,
      people: [],
      currentPerson: 0,
      principalResultMessage: null,
    };
    this.jobs.push(job);
    return job;
  }
  async getByProposalId(proposalId: string) {
    return this.jobs.find((job) => job.proposalId === proposalId) ?? null;
  }
  async getById(id: string) {
    return this.jobs.find((job) => job.id === id) ?? null;
  }
  async listStatusesByProposalIds(ids: string[]) {
    return this.jobs.filter((job) => ids.includes(job.proposalId)).map((job) => ({ proposalId: job.proposalId, status: job.status }));
  }
  async update(id: string, patch: CaixaRegistrationJobPatch) {
    const job = this.jobs.find((item) => item.id === id)!;
    Object.assign(job, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
    return job;
  }
  async claimNextConsult() {
    const job = [...this.jobs.values()].find((item) => item.caixaConsult?.status === 'queued');
    return job?.caixaConsult
      ? this.update(job.id, { caixaConsult: { ...job.caixaConsult, status: 'running', startedAt: new Date().toISOString() } })
      : null;
  }

  async claimNextQueued(canRun?: (job: CaixaRegistrationJob) => Promise<boolean>) {
    for (const job of this.jobs.filter((item) => item.status === 'queued')) {
      if (canRun && !(await canRun(job))) continue;
      return this.update(job.id, { status: 'running', claimedAt: new Date().toISOString(), attempts: job.attempts + 1 });
    }
    return null;
  }
  async listStaleRunning(olderThan: Date) {
    return this.jobs.filter((job) => job.status === 'running' && job.claimedAt && new Date(job.claimedAt) < olderThan);
  }
  async listForActivity(since: Date, limit: number) {
    return this.jobs
      .filter((job) => new Date(job.updatedAt) >= since || ['extracting', 'queued', 'running'].includes(job.status))
      .slice(0, limit);
  }
  async listStaleExtracting(olderThan: Date) {
    return this.jobs.filter((job) => job.status === 'extracting' && new Date(job.updatedAt) < olderThan);
  }
  async getRobotStatus() {
    return this.robot;
  }
  async saveRobotStatus(input: { state: CaixaRobotState; message: string | null; robotVersion: string | null }) {
    const now = new Date().toISOString();
    this.robot = { ...input, lastSeenAt: now, stateChangedAt: now };
    return this.robot;
  }
}

const COMPLETE_DATA = {
  'CPF do Cliente': '52998224725',
  'Nome do Cliente Completo': 'MARIA EXEMPLO DA SILVA',
  'Nome do Cliente Reduzido': 'MARIA E DA SILVA',
  'Data de Nascimento': '10/04/1985',
  Sexo: 'FEMININO',
  Nacionalidade: 'BRASILEIRA',
  'Naturalidade UF': 'CE',
  'Naturalidade Município': 'FORTALEZA',
  'Nome da Mãe': 'ANA EXEMPLO',
  'Grau de Instrução': 'ENSINO MEDIO COMPLETO',
  'Tipo de Documento de Identificação': 'DOCUMENTO DE IDENTIFICAÇÃO',
  'Número da Carteira Nacional de Habilitação': '2001234567',
  'Órgão Emissor': 'SSP',
  'UF do Documento': 'CE',
  'Data de Emissão': '01/01/2023',
  'Estado Civil': 'CASADO (A) COM COMUNHÃO PARCIAL DE BENS',
  'CPF do Cônjuge': '11144477735',
  'Tipo de Ocupação': 'FORMAL',
  Ocupação: 'ELETRICISTA E ASSEMELHADOS',
  CEP: '60000000',
  Endereço: 'RUA EXEMPLO',
  Número: '100',
  Bairro: 'CENTRO',
  'Tipo de Imóvel': 'CASA',
  'Ocupação do Imóvel': 'OUTROS',
  'Mês do Comprovante de Residência': '11',
  'Ano do Comprovante de Residência': '2026',
  'Telefone Celular DDD': '85',
  'Telefone Celular Número': '999999999',
  'E-mail': 'MARIA@EXEMPLO.COM',
  'Característica da Renda': 'COMPROVADA',
  'Renda Bruta': '2969,39',
  'Data do Comprovante de Renda': `${String(new Date().getMonth() + 1).padStart(2, '0')}/${new Date().getFullYear()}`,
  'Agência de Relacionamento UF': 'CE',
  'Agência de Relacionamento Município': 'FORTALEZA',
  'Código e Nome da Agência': '0001',
};

/** Etapa de cada proposta (padrão: Em análise). */
function buildService(
  store: MemoryStore,
  proposalStatuses: Record<string, string> = {},
  cepChecker?: (address: { cep: string }) => Promise<{ cep?: string; alert?: string }>,
) {
  const notificationService = {
    notifyAdminsAboutCaixaRegistration: vi.fn().mockResolvedValue([]),
    notifyAdminsAboutCaixaRobotSessionLost: vi.fn().mockResolvedValue([]),
    listAdminUserIds: vi.fn().mockResolvedValue(['admin-1']),
  };
  const proposalStore = {
    getById: vi.fn(async ({ proposalId }: { proposalId: string }) => ({
      status: proposalStatuses[proposalId] ?? 'em_analise',
    })),
    addDocuments: vi.fn().mockResolvedValue(undefined),
  };
  const storage = { upload: vi.fn().mockResolvedValue('robo/print.png'), download: vi.fn() };
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const service = new CaixaRegistrationService(
    { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
    store,
    proposalStore as never,
    storage as never,
    {} as never,
    {} as never,
    notificationService as never,
    logger as never,
    undefined,
    cepChecker as never,
  );
  return { service, notificationService, storage, proposalStore };
}

async function queuedJob(store: MemoryStore) {
  const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '52998224725', clientName: 'MARIA' });
  return store.update(job.id, { status: 'queued' });
}

describe('CaixaRegistrationService', () => {
  it.each(['em_analise', 'pendente'])('entrega ao robô com a proposta em "%s"', async (status) => {
    const store = new MemoryStore();
    const { service } = buildService(store, { p1: status });
    const job = await queuedJob(store);

    expect((await service.claimNextForRobot())?.id).toBe(job.id);
  });

  it.each(['aprovado', 'condicionado', 'reprovado', 'finalizado'])(
    'não mexe no CAIXA Aqui com a proposta em "%s": o pedido fica na fila',
    async (status) => {
      const store = new MemoryStore();
      const { service } = buildService(store, { p1: status });
      const job = await queuedJob(store);

      expect(await service.claimNextForRobot()).toBeNull();
      expect((await store.getById(job.id))?.status).toBe('queued');
    },
  );

  it('pula o pedido de proposta fora de Em análise/Pendente e pega o próximo da fila', async () => {
    const store = new MemoryStore();
    const { service } = buildService(store, { p1: 'aprovado', p2: 'pendente' });
    const first = await queuedJob(store);
    const other = await store.createForProposal({ proposalId: 'p2', clientCpf: '11144477735', clientName: 'JOAO' });
    await store.update(other.id, { status: 'queued' });

    expect((await service.claimNextForRobot())?.id).toBe(other.id);
    expect((await store.getById(first.id))?.status).toBe('queued');
  });

  it('devolve o pedido para a fila quando a sessão cai no meio, sem contar tentativa', async () => {
    const store = new MemoryStore();
    const { service, notificationService } = buildService(store);
    await queuedJob(store);

    const claimed = await service.claimNextForRobot();
    expect(claimed?.attempts).toBe(1);

    const result = await service.reportRobotResult({ jobId: claimed!.id, status: 'session_lost', message: 'login' });
    expect(result.status).toBe('queued');
    expect(result.attempts).toBe(0);
    expect(notificationService.notifyAdminsAboutCaixaRegistration).not.toHaveBeenCalled();
  });

  it('validação de renda: documento lido antes, com nome sem pista, é lido na hora e classificado pelo texto', async () => {
    const store = new MemoryStore();
    const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '52998224725', clientName: 'MARIA' });
    await store.update(job.id, { simulationValues: { propertyValue: 1 } });
    const proposal = {
      id: 'p1',
      client: { name: 'MARIA' },
      brokerName: 'CORRETOR',
      documents: [
        { id: 'd1', displayName: 'IMG_9.jpg', originalFilename: 'IMG_9.jpg', filename: 'x1', storageLocation: 'a' },
        { id: 'd2', displayName: 'rg.jpg', originalFilename: 'rg.jpg', filename: 'x2', storageLocation: 'b' },
      ],
      incomeValidationDocuments: [],
    };
    const storage = { download: vi.fn().mockResolvedValue(Buffer.from('img')) };
    const extract = {
      execute: vi.fn().mockResolvedValue({ text: 'EMPRESA FICTICIA Total de vencimentos 3.000,00 Líquido a receber 2.500,00', confidence: 1, visionInputs: [] }),
    };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      { getById: vi.fn().mockResolvedValue(proposal) } as never,
      storage as never,
      extract as never,
      {} as never,
      {} as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    );

    const suggestion = await service.getIncomeValidationSuggestion({ proposalId: 'p1', userId: 'corretor-1' });
    expect(suggestion.documents.map((document) => document.kind)).toEqual(['contracheque', 'identidade']);
    // Só o de nome sem pista foi lido.
    expect(storage.download).toHaveBeenCalledExactlyOnceWith('a');
    expect((await store.getById(job.id))!.documentKinds).toEqual({ 'IMG_9.jpg': 'contracheque', 'rg.jpg': 'identidade', __versao: '5' });

    // Na próxima vez usa o tipo guardado.
    await service.getIncomeValidationSuggestion({ proposalId: 'p1', userId: 'corretor-1' });
    expect(storage.download).toHaveBeenCalledOnce();
  });

  it('entrou em Validação de Renda: trava, copia os documentos, preenche e destrava', async () => {
    const store = new MemoryStore();
    const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '52998224725', clientName: 'MARIA' });
    await store.update(job.id, {
      registrationData: { 'Tipo de Fonte': 'JURÍDICA', 'Renda Bruta': '3000,00', 'Nome da Fonte Pagadora': 'EMPRESA X' } as never,
      documentKinds: { 'cnh.pdf': 'identidade', 'holerite.pdf': 'contracheque', __versao: '5' },
      simulationValues: { propertyValue: 120000 },
    });
    let formData: Record<string, unknown> = { outro: 'mantém' };
    const incomeValidationDocuments: Array<{ id: string; filename: string; displayName: string }> = [];
    const formDataHistory: Array<Record<string, unknown>> = [];
    const proposalStore = {
      getById: vi.fn(async () => ({
        id: 'p1',
        client: { name: 'MARIA' },
        brokerName: 'CORRETOR',
        formData,
        documents: [
          { id: 'd1', displayName: 'cnh.pdf', originalFilename: 'cnh.pdf', filename: 'x1', storageLocation: 'a' },
          { id: 'd2', displayName: 'holerite.pdf', originalFilename: 'holerite.pdf', filename: 'x2', storageLocation: 'b' },
        ],
        incomeValidationDocuments: [...incomeValidationDocuments],
      })),
      update: vi.fn(async ({ formData: next }: { formData: Record<string, unknown> }) => {
        formData = next;
        formDataHistory.push(next);
        return undefined;
      }),
      addDocuments: vi.fn(async ({ documents }: { documents: Array<{ filename: string; originalFilename: string }> }) => {
        documents.forEach((document, index) =>
          incomeValidationDocuments.push({ id: `vr-${index}`, filename: document.filename, displayName: document.originalFilename }),
        );
      }),
    };
    const storage = {
      download: vi.fn().mockResolvedValue(Buffer.from('pdf')),
      upload: vi.fn(async (_buffer: Buffer, filename: string) => `loc/${filename}`),
    };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      proposalStore as never,
      storage as never,
      {} as never,
      {} as never,
      {} as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    );

    await service.prefillIncomeValidation({ proposalId: 'p1', userId: 'admin-1' });

    // 1ª gravação: só a marca (tela travada); 2ª: validação preenchida e marca removida.
    expect(formDataHistory[0]).toMatchObject({ outro: 'mantém', _preenchendoValidacaoRenda: expect.any(String) });
    expect(formData).not.toHaveProperty('_preenchendoValidacaoRenda');
    expect(formData.outro).toBe('mantém');
    const saved = formData.validacao_renda as Record<string, unknown>;
    expect(saved).toMatchObject({
      incomeType: 'Renda formal',
      seguridadeDetails: 'RD 720,00',
      autoFilled: true,
      documentsByField: {
        identity_document: [{ id: 'vr-0', name: 'cnh.pdf', source: 'proposal_copy', sourceProposalDocumentId: 'd1' }],
        formal_income_document: [{ id: 'vr-1', name: 'holerite.pdf', source: 'proposal_copy', sourceProposalDocumentId: 'd2' }],
      },
    });
    expect(String(saved.propertyValue).replace(/\s/g, ' ')).toBe('R$ 120.000,00');
    expect(saved.autoFillNote).toContain('2 documentos da proposta foram colocados');
    expect(proposalStore.addDocuments).toHaveBeenCalledWith(expect.objectContaining({ documentScope: 'income_validation' }));

    // Sala dos agentes: o validador de renda conta o que fez hoje.
    const { validation } = await service.getAgentActivity();
    expect(validation).toMatchObject({ filling: [], doneToday: 1, failedToday: 0 });
    expect(validation.recent[0]).toMatchObject({ proposalId: 'p1', documents: 2, failed: false });
  });

  it('abrir a validação já preenchida: tira a marca sem mexer na validação; pedido em dobro não preenche duas vezes', async () => {
    const store = new MemoryStore();
    const validation = {
      autoFilled: true,
      products: ['Conta'],
      seguridadeDetails: '',
      incomeType: 'Renda formal',
      propertyValue: 'R$ 1,00',
      downPaymentValue: 'R$ 1,00',
      financedAmountValue: 'R$ 1,00',
      financingInstallmentValue: 'R$ 1,00',
      activityDescription: 'x',
      autoFillNote: 'aviso antigo',
    };
    let formData: Record<string, unknown> = { validacao_renda: validation };
    const writes: Array<Record<string, unknown>> = [];
    let releaseSuggestion: () => void = () => undefined;
    const proposalStore = {
      getById: vi.fn(async () => ({ id: 'p1', client: { name: 'MARIA' }, brokerName: 'C', formData, documents: [], incomeValidationDocuments: [] })),
      update: vi.fn(async ({ formData: next }: { formData: Record<string, unknown> }) => {
        formData = next;
        writes.push(next);
        return undefined;
      }),
    };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      proposalStore as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    );
    const suggestion = vi.spyOn(service, 'getIncomeValidationSuggestion').mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseSuggestion = () => resolve({ incomeType: 'Renda formal', values: {}, documents: [{ documentId: 'f', name: 'ficha', kind: 'ficha_cadastro' }] });
        }),
    );

    // O site recebe a resposta logo que a marca está gravada, sem esperar o resto.
    expect(await service.startIncomeValidationPrefill({ proposalId: 'p1', userId: 'corretor-1' })).toBe(true);
    expect(formData).toHaveProperty('_preenchendoValidacaoRenda');
    // Segundo pedido com o primeiro em andamento: não começa outro.
    expect(await service.startIncomeValidationPrefill({ proposalId: 'p1', userId: 'admin-1' })).toBe(true);
    expect(suggestion).toHaveBeenCalledOnce();

    releaseSuggestion();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(writes).toHaveLength(2);
    expect(formData).toEqual({ validacao_renda: validation });
  });

  it('validação finalizada não é preenchida', async () => {
    const proposalStore = {
      getById: vi.fn(async () => ({ id: 'p1', formData: { validacao_renda: { finalized: true } }, documents: [], incomeValidationDocuments: [] })),
      update: vi.fn(),
    };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      new MemoryStore(),
      proposalStore as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    );

    expect(await service.startIncomeValidationPrefill({ proposalId: 'p1', userId: 'admin-1' })).toBe(false);
    expect(proposalStore.update).not.toHaveBeenCalled();
  });

  it('preenchimento da validação que falha no meio tira a marca (a tela não fica travada)', async () => {
    const store = new MemoryStore();
    let formData: Record<string, unknown> = {};
    const proposalStore = {
      getById: vi.fn(async () => ({ id: 'p1', client: { name: 'MARIA' }, brokerName: 'C', formData, documents: [], incomeValidationDocuments: [] })),
      update: vi.fn(async ({ formData: next }: { formData: Record<string, unknown> }) => {
        formData = next;
        return undefined;
      }),
    };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      proposalStore as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    );
    vi.spyOn(service, 'getIncomeValidationSuggestion').mockRejectedValueOnce(new Error('caiu'));

    await service.prefillIncomeValidation({ proposalId: 'p1', userId: 'admin-1' });

    expect(proposalStore.update).toHaveBeenCalledTimes(2);
    expect(formData).not.toHaveProperty('_preenchendoValidacaoRenda');
    expect((await service.getAgentActivity()).validation).toMatchObject({ filling: [], doneToday: 0, failedToday: 1 });
  });

  it('validação de renda sem valores guardados: lê o espelho na hora e guarda', async () => {
    const store = new MemoryStore();
    const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '52998224725', clientName: 'MARIA' });
    const proposal = {
      id: 'p1',
      client: { name: 'MARIA' },
      brokerName: 'CORRETOR',
      documents: [
        { id: 'd1', displayName: 'rg.jpg', originalFilename: 'rg.jpg', filename: 'x1', storageLocation: 'a' },
        { id: 'd2', displayName: 'Espelho proposta.pdf', originalFilename: 'espelho.pdf', filename: 'x2', storageLocation: 'b' },
      ],
      incomeValidationDocuments: [],
    };
    const storage = { download: vi.fn().mockResolvedValue(Buffer.from('pdf')) };
    const extract = { execute: vi.fn().mockResolvedValue({ text: 'Valor de compra e venda R$ 200.000,00', confidence: 1, visionInputs: [] }) };
    const reader = { read: vi.fn().mockResolvedValue({ financedAmountValue: 160000 }) };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      { getById: vi.fn().mockResolvedValue(proposal) } as never,
      storage as never,
      extract as never,
      {} as never,
      {} as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      undefined,
      undefined,
      reader,
    );

    const suggestion = await service.getIncomeValidationSuggestion({ proposalId: 'p1', userId: 'corretor-1' });
    expect(storage.download).toHaveBeenCalledExactlyOnceWith('b');
    expect(suggestion.values).toEqual({ propertyValue: 200000, financedAmountValue: 160000 });
    expect(suggestion.documents.map((document) => document.kind)).toEqual(['identidade', 'simulacao']);
    expect((await store.getById(job.id))!.simulationValues).toEqual({ propertyValue: 200000, financedAmountValue: 160000 });

    // Na próxima vez usa o que guardou, sem ler de novo.
    await service.getIncomeValidationSuggestion({ proposalId: 'p1', userId: 'corretor-1' });
    expect(storage.download).toHaveBeenCalledOnce();
  });

  it('cadastro concluído: guarda a ficha cadastro (PDF da tela final) na proposta', async () => {
    const store = new MemoryStore();
    const { service, storage, proposalStore } = buildService(store);
    await queuedJob(store);
    const claimed = await service.claimNextForRobot();

    const result = await service.reportRobotResult({
      jobId: claimed!.id,
      status: 'completed',
      message: 'Cadastro concluído no CAIXA Aqui. Protocolo 123456.',
      screenshotBase64: grayPng(800, 2000).toString('base64'),
    });

    expect(result.status).toBe('completed');
    // print da tela + PDF da ficha
    expect(storage.upload).toHaveBeenCalledTimes(2);
    const [pdf, filename] = storage.upload.mock.calls[1]!;
    expect((pdf as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    expect(filename).toMatch(/^ficha_cadastro_caixa_52998224725_\d+\.pdf$/);
    expect(proposalStore.addDocuments).toHaveBeenCalledWith(
      expect.objectContaining({
        proposalId: 'p1',
        brokerUserId: 'admin-1',
        documentScope: 'proposal',
        documents: [expect.objectContaining({ originalFilename: 'Ficha cadastro CAIXA - MARIA.pdf', contentType: 'application/pdf' })],
      }),
    );
  });

  it('cadastro que não concluiu não gera ficha', async () => {
    const store = new MemoryStore();
    const { service, proposalStore } = buildService(store);
    await queuedJob(store);
    const claimed = await service.claimNextForRobot();

    await service.reportRobotResult({
      jobId: claimed!.id,
      status: 'needs_review',
      message: 'Parou na renda.',
      screenshotBase64: grayPng(10, 10).toString('base64'),
    });

    expect(proposalStore.addDocuments).not.toHaveBeenCalled();
  });

  it('salva o print e avisa os admins quando conclui', async () => {
    const store = new MemoryStore();
    const { service, notificationService, storage } = buildService(store);
    await queuedJob(store);
    const claimed = await service.claimNextForRobot();

    const result = await service.reportRobotResult({
      jobId: claimed!.id,
      status: 'completed',
      message: 'Cadastro concluído',
      screenshotBase64: Buffer.from('png').toString('base64'),
    });

    expect(result.status).toBe('completed');
    expect(result.screenshotPath).toBe('robo/print.png');
    expect(storage.upload).toHaveBeenCalledOnce();
    expect(notificationService.notifyAdminsAboutCaixaRegistration).toHaveBeenCalledWith(
      expect.objectContaining({ proposalId: 'p1', type: 'caixa_registration_completed' }),
    );
  });

  it('não entrega pedido enquanto a sessão está caída', async () => {
    const store = new MemoryStore();
    const { service } = buildService(store);
    await queuedJob(store);
    await service.robotHeartbeat({ state: 'logged_out', message: null, robotVersion: null });

    expect(await service.claimNextForRobot()).toBeNull();
  });

  it('avisa sessão caída só na troca de estado', async () => {
    const store = new MemoryStore();
    const { service, notificationService } = buildService(store);

    await service.robotHeartbeat({ state: 'ready', message: null, robotVersion: '1' });
    await service.robotHeartbeat({ state: 'logged_out', message: null, robotVersion: '1' });
    await service.robotHeartbeat({ state: 'logged_out', message: null, robotVersion: '1' });

    expect(notificationService.notifyAdminsAboutCaixaRobotSessionLost).toHaveBeenCalledOnce();
  });

  it('marca para conferência um pedido preso em execução', async () => {
    const store = new MemoryStore();
    const { service, notificationService } = buildService(store);
    const job = await queuedJob(store);
    await store.update(job.id, { status: 'running', claimedAt: new Date(Date.now() - 120_000).toISOString() });

    await service.claimNextForRobot();

    expect(job.status).toBe('needs_review');
    expect(notificationService.notifyAdminsAboutCaixaRegistration).toHaveBeenCalledOnce();
  });

  it('sala dos agentes: mostra quem o robô cadastra, quem está sendo lido e a fila', async () => {
    const store = new MemoryStore();
    const { service } = buildService(store);
    const lendo = await store.createForProposal({ proposalId: 'p1', clientName: 'ANA', clientCpf: '' });
    await store.update(lendo.id, { status: 'extracting' });
    const cadastrando = await store.createForProposal({ proposalId: 'p2', clientName: 'BRUNO', clientCpf: '' });
    await store.update(cadastrando.id, { status: 'running', registrationData: { 'Nome do Cliente Completo': 'BRUNO SILVA' } });
    const fila = await store.createForProposal({ proposalId: 'p3', clientName: 'CARLA', clientCpf: '' });
    await store.update(fila.id, { status: 'queued' });
    const feito = await store.createForProposal({ proposalId: 'p4', clientName: 'DANI', clientCpf: '' });
    await store.update(feito.id, { status: 'completed', finishedAt: new Date().toISOString() });

    const activity = await service.getAgentActivity();

    expect(activity.reading.map((item) => item.clientName)).toEqual(['ANA']);
    expect(activity.running).toMatchObject({ clientName: 'BRUNO SILVA', person: 'Proponente principal' });
    expect(activity.counts).toMatchObject({ queued: 1, doneToday: 1 });
    expect(activity.recent).toHaveLength(4);
    expect(activity.validation).toEqual({ filling: [], doneToday: 0, failedToday: 0, recent: [] });
  });

  it('pedido preso em "Lendo documentos" (servidor reiniciou) vira falha com aviso', async () => {
    const store = new MemoryStore();
    const { service, notificationService } = buildService(store);
    const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '', clientName: 'MARIA' });
    await store.update(job.id, { status: 'extracting' });
    job.updatedAt = new Date(Date.now() - 11 * 60_000).toISOString();

    const shown = await service.getForProposal('p1');

    expect(shown?.status).toBe('failed');
    expect(shown?.resultMessage).toContain('Ler documentos de novo');
    expect(notificationService.notifyAdminsAboutCaixaRegistration).toHaveBeenCalledOnce();
  });

  it('proposta esperando a vez na fila de leitura não vira falha (PROP-594)', async () => {
    const store = new MemoryStore();
    let release: () => void = () => undefined;
    const firstReading = new Promise<void>((resolve) => {
      release = resolve;
    });
    const extractor = {
      extractRegistrationData: vi.fn(async (session: { chatId: string }) => {
        if (session.chatId === 'proposal:p1') {
          await firstReading;
        }
        return { data: {}, extractionEngine: 'teste' };
      }),
      extractOtherPersonData: vi.fn().mockResolvedValue(undefined),
    };
    const notificationService = {
      notifyAdminsAboutCaixaRegistration: vi.fn().mockResolvedValue([]),
      listAdminUserIds: vi.fn().mockResolvedValue([]),
    };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      {} as never,
      {} as never,
      {} as never,
      extractor as never,
      notificationService as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    );
    const start = (proposalId: string) =>
      service.startForProposal({
        proposalId,
        proposalCode: proposalId,
        clientName: 'MARIA',
        brokerName: 'CORRETOR',
        form: {} as never,
        documents: [],
      });

    await start('p1');
    await start('p2');
    await new Promise((resolve) => setTimeout(resolve, 10));
    // p2 espera há mais de 10 min enquanto p1 é lida.
    const waiting = (await store.getByProposalId('p2'))!;
    waiting.updatedAt = new Date(Date.now() - 11 * 60_000).toISOString();

    expect((await service.getForProposal('p2'))?.status).toBe('extracting');

    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await store.getByProposalId('p2'))?.status).not.toBe('failed');
  });

  it('documento novo: relê sozinho quando havia pendência, sem mexer no que o admin editou', async () => {
    const store = new MemoryStore();
    const { service, notificationService } = buildService(store);
    const reextract = vi.spyOn(service, 'reextract').mockResolvedValue({} as never);
    const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '52998224725', clientName: 'MARIA' });

    // Sem pendência e sem faltar dado: nada a fazer.
    await store.update(job.id, { status: 'needs_review', documentIssues: [] });
    expect(await service.rereadAfterNewDocuments({ proposalId: 'p1', userId: 'corretor-1' })).toBe('skipped');

    // Na fila do robô: não mexe.
    await store.update(job.id, { status: 'queued', documentIssues: ['Comprovante de endereço: não encontrei.'] });
    expect(await service.rereadAfterNewDocuments({ proposalId: 'p1', userId: 'corretor-1' })).toBe('skipped');

    await store.update(job.id, { status: 'needs_review' });
    expect(await service.rereadAfterNewDocuments({ proposalId: 'p1', userId: 'corretor-1' })).toBe('reread');
    expect(reextract).toHaveBeenCalledWith({ proposalId: 'p1', adminUserId: 'corretor-1' });

    // Admin editou os dados: só avisa os admins.
    reextract.mockClear();
    await store.update(job.id, { status: 'missing_data' });
    await service.updateData({ proposalId: 'p1', data: { 'Nome do Pai': 'JOSE' }, sendToRobot: false });
    expect((await store.getByProposalId('p1'))?.editedByAdmin).toBe(true);
    expect(await service.rereadAfterNewDocuments({ proposalId: 'p1', userId: 'corretor-1' })).toBe('admin_notified');
    expect(reextract).not.toHaveBeenCalled();
    expect(notificationService.notifyAdminsAboutCaixaRegistration).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Cadastro CAIXA: documento novo na proposta' }),
    );
  });

  it('documento novo: junta anexos seguidos numa releitura só', async () => {
    vi.useFakeTimers();
    try {
      const store = new MemoryStore();
      const { service } = buildService(store);
      const reread = vi.spyOn(service, 'rereadAfterNewDocuments').mockResolvedValue('reread');
      service.onDocumentsAdded({ proposalId: 'p1', userId: 'c' });
      await vi.advanceTimersByTimeAsync(60_000);
      service.onDocumentsAdded({ proposalId: 'p1', userId: 'c' });
      await vi.advanceTimersByTimeAsync(119_000);
      expect(reread).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(reread).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('validação de renda: diz se é formal/informal e o tipo de cada documento da proposta', async () => {
    const store = new MemoryStore();
    const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '52998224725', clientName: 'MARIA' });
    await store.update(job.id, {
      registrationData: { 'Atividade da Renda Informal': 'CONFEITEIRO(A)' } as never,
      documentKinds: { 'IMG_1.jpg': 'identidade', __versao: '5' },
      simulationValues: { propertyValue: 220000, financedAmountValue: 176000 },
    });
    const proposalStore = {
      getById: vi.fn(async () => ({
        id: 'p1',
        client: { name: 'MARIA' },
        documents: [
          { id: 'd1', displayName: 'IMG_1.jpg', originalFilename: 'IMG_1.jpg', filename: 'x1' },
          { id: 'd2', displayName: 'extrato 6 meses.pdf', originalFilename: 'extrato.pdf', filename: 'x2' },
          { id: 'd3', displayName: 'foto.jpg', originalFilename: 'foto.jpg', filename: 'x3' },
        ],
      })),
    };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      proposalStore as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    );

    const suggestion = await service.getIncomeValidationSuggestion({ proposalId: 'p1', userId: 'corretor-1' });
    expect(proposalStore.getById).toHaveBeenCalledWith({ brokerUserId: 'corretor-1', proposalId: 'p1' });
    expect(suggestion).toEqual({
      incomeType: 'Renda informal',
      values: {
        propertyValue: 220000,
        financedAmountValue: 176000,
        activityDescription: 'CONFEITEIRO(A) (renda informal)',
      },
      documents: [
        { documentId: 'd1', name: 'IMG_1.jpg', kind: 'identidade' },
        { documentId: 'd2', name: 'extrato 6 meses.pdf', kind: 'extrato_bancario' },
        { documentId: 'd3', name: 'foto.jpg', kind: 'outro' },
      ],
    });
  });

  it('guarda os documentos que faltam e avisa o corretor no sino', async () => {
    const store = new MemoryStore();
    const extractor = {
      extractRegistrationData: vi.fn(async () => ({ data: {}, extractionEngine: 'teste' })),
      extractOtherPersonData: vi.fn().mockResolvedValue(undefined),
    };
    const notificationService = {
      notifyAdminsAboutCaixaRegistration: vi.fn().mockResolvedValue([]),
      notifyBrokerAboutDocumentIssues: vi.fn().mockResolvedValue([]),
      listAdminUserIds: vi.fn().mockResolvedValue([]),
    };
    const agreementLetter = { sendForProposal: vi.fn(), requestDocuments: vi.fn().mockResolvedValue(undefined) };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      {} as never,
      {} as never,
      {} as never,
      extractor as never,
      notificationService as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      agreementLetter,
    );

    await service.startForProposal({
      proposalId: 'p1',
      proposalCode: 'PROP-1',
      brokerUserId: 'corretor-1',
      clientName: 'MARIA',
      brokerName: 'CORRETOR',
      form: {} as never,
      documents: [],
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    const job = (await store.getByProposalId('p1'))!;
    expect(job.documentIssues).toEqual([expect.stringMatching(/^Nenhum documento pôde ser lido/)]);
    expect(notificationService.notifyBrokerAboutDocumentIssues).toHaveBeenCalledWith(
      expect.objectContaining({ brokerUserId: 'corretor-1', proposalCode: 'PROP-1', issues: job.documentIssues }),
    );
    // Também vira pendência para o corretor nos comentários.
    expect(agreementLetter.requestDocuments).toHaveBeenCalledWith('p1', job.documentIssues);
  });

  it('PDF com senha que não abre: pula o arquivo, lê os outros e pede ao corretor sem senha (PROP-607)', async () => {
    const { ProtectedPdfError } = await import('../../src/app/use-cases/extract-document-info.usecase.js');
    const store = new MemoryStore();
    const extractor = {
      extractRegistrationData: vi.fn(async () => ({ data: {}, extractionEngine: 'teste' })),
      extractOtherPersonData: vi.fn().mockResolvedValue(undefined),
    };
    const extract = {
      execute: vi.fn(async ({ filename, pdfPasswords }: { filename: string; pdfPasswords?: string[] }) => {
        expect(pdfPasswords).toContain('52998');
        if (filename === 'extrato.pdf') throw new ProtectedPdfError(filename);
        return { text: 'RG', confidence: 1, visionInputs: [] };
      }),
    };
    const agreementLetter = { sendForProposal: vi.fn(), requestDocuments: vi.fn().mockResolvedValue(undefined) };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      {} as never,
      {} as never,
      extract as never,
      extractor as never,
      {
        notifyAdminsAboutCaixaRegistration: vi.fn().mockResolvedValue([]),
        notifyBrokerAboutDocumentIssues: vi.fn().mockResolvedValue([]),
        listAdminUserIds: vi.fn().mockResolvedValue([]),
      } as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      agreementLetter,
    );

    await service.startForProposal({
      proposalId: 'p1',
      proposalCode: 'PROP-1',
      brokerUserId: 'corretor-1',
      clientName: 'MARIA TESTE',
      brokerName: 'CORRETOR',
      form: { cpf: '529.982.247-25' } as never,
      documents: [
        { filename: 'rg.jpg', buffer: Buffer.from('x') },
        { filename: 'extrato.pdf', buffer: Buffer.from('x') },
      ] as never,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    const job = (await store.getByProposalId('p1'))!;
    expect(job.status).toBe('missing_data');
    expect(job.documentIssues?.[0]).toBe(
      'Arquivo "extrato.pdf": está com senha e não abriu com o CPF dos participantes. Informe a senha deste anexo nos comentários (ex.: "senha do extrato.pdf: 12345") ou mande o mesmo documento sem senha.',
    );
    expect(job.resultMessage ?? '').not.toContain('Falha ao ler');
    expect(agreementLetter.requestDocuments).toHaveBeenCalledWith('p1', job.documentIssues);
  });

  it('PDF com senha do cônjuge: abre na segunda tentativa com o CPF achado em outro documento (PROP-613)', async () => {
    const { ProtectedPdfError } = await import('../../src/app/use-cases/extract-document-info.usecase.js');
    const store = new MemoryStore();
    const extractor = {
      extractRegistrationData: vi.fn(async () => ({ data: {}, extractionEngine: 'teste' })),
      extractOtherPersonData: vi.fn().mockResolvedValue(undefined),
    };
    const extract = {
      execute: vi.fn(async ({ filename, pdfPasswords }: { filename: string; pdfPasswords?: string[] }) => {
        if (filename === 'extrato.pdf') {
          if (!pdfPasswords?.includes('11144')) throw new ProtectedPdfError(filename);
          return { text: 'EXTRATO DO CONJUGE', confidence: 1, visionInputs: [] };
        }
        return { text: 'CERTIDÃO DE CASAMENTO CÔNJUGE CPF 111.444.777-35', confidence: 1, visionInputs: [] };
      }),
    };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      {} as never,
      {} as never,
      extract as never,
      extractor as never,
      {
        notifyAdminsAboutCaixaRegistration: vi.fn().mockResolvedValue([]),
        notifyBrokerAboutDocumentIssues: vi.fn().mockResolvedValue([]),
        listAdminUserIds: vi.fn().mockResolvedValue([]),
      } as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      { sendForProposal: vi.fn(), requestDocuments: vi.fn().mockResolvedValue(undefined), clearRobotPending: vi.fn() },
    );

    await service.startForProposal({
      proposalId: 'p1',
      proposalCode: 'PROP-1',
      clientName: 'MARIA TESTE',
      brokerName: 'CORRETOR',
      form: { cpf: '529.982.247-25' } as never,
      documents: [
        { filename: 'extrato.pdf', buffer: Buffer.from('x') },
        { filename: 'certidao.pdf', buffer: Buffer.from('x') },
      ] as never,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    const job = (await store.getByProposalId('p1'))!;
    expect(extract.execute).toHaveBeenCalledTimes(3);
    expect(job.documentIssues?.some((issue) => issue.includes('está com senha'))).toBe(false);
    const session = (extractor.extractRegistrationData.mock.calls[0] as unknown as [{ documentReadings: Array<{ filename: string }> }])[0];
    expect(session.documentReadings.map((reading) => reading.filename)).toContain('extrato.pdf');
  });

  it('PDF com a senha do CPF do cônjuge que só a IA leu (foto): abre e lê tudo de novo (PROP-613)', async () => {
    const { ProtectedPdfError } = await import('../../src/app/use-cases/extract-document-info.usecase.js');
    const store = new MemoryStore();
    const extractor = {
      extractRegistrationData: vi.fn(async () => ({
        data: { 'CPF do Cliente': '52998224725' },
        extractionEngine: 'OpenRouter + Local',
      })),
      // Cônjuge lido pela IA na foto da CNH dele.
      extractOtherPersonData: vi.fn().mockResolvedValue({ 'Nome do Cliente Completo': 'JOAO EXEMPLO DA SILVA', 'CPF do Cliente': '111.444.777-35' }),
    };
    const extract = {
      execute: vi.fn(async ({ filename, pdfPasswords }: { filename: string; pdfPasswords?: string[] }) => {
        if (filename === 'conta de luz.pdf') {
          if (!pdfPasswords?.includes('11144')) throw new ProtectedPdfError(filename);
          return { text: 'ENEL CONTA DE ENERGIA', confidence: 1, visionInputs: [] };
        }
        // Foto da CNH do cônjuge: o CPF está na imagem, não no texto.
        return { text: 'CNH', confidence: 1, visionInputs: [] };
      }),
    };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      {} as never,
      {} as never,
      extract as never,
      extractor as never,
      {
        notifyAdminsAboutCaixaRegistration: vi.fn().mockResolvedValue([]),
        notifyBrokerAboutDocumentIssues: vi.fn().mockResolvedValue([]),
        listAdminUserIds: vi.fn().mockResolvedValue([]),
      } as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      { sendForProposal: vi.fn(), requestDocuments: vi.fn().mockResolvedValue(undefined), clearRobotPending: vi.fn() },
    );

    await service.startForProposal({
      proposalId: 'p1',
      proposalCode: 'PROP-1',
      clientName: 'MARIA TESTE',
      brokerName: 'CORRETOR',
      form: { cpf: '529.982.247-25' } as never,
      documents: [
        { filename: 'conta de luz.pdf', buffer: Buffer.from('x') },
        { filename: 'cnh conjuge.jpg', buffer: Buffer.from('x') },
      ] as never,
    });
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(extractor.extractRegistrationData).toHaveBeenCalledTimes(2);
    const second = (extractor.extractRegistrationData.mock.calls[1] as unknown as [{ documentReadings: Array<{ filename: string }> }])[0];
    expect(second.documentReadings.map((reading) => reading.filename)).toContain('conta de luz.pdf');
    const job = (await store.getByProposalId('p1'))!;
    expect(job.documentIssues?.some((issue) => issue.includes('está com senha'))).toBe(false);
  });

  it('renda informal sem a atividade: vira pendência para o corretor junto com as outras', async () => {
    const store = new MemoryStore();
    const extractor = {
      extractRegistrationData: vi.fn(async () => ({
        data: { 'Data de Início da Renda Informal': '01/12/2025', 'Renda Informal Líquida Mensal': '900,00' },
        extractionEngine: 'teste',
      })),
      extractOtherPersonData: vi.fn().mockResolvedValue(undefined),
    };
    const agreementLetter = { sendForProposal: vi.fn(), requestDocuments: vi.fn().mockResolvedValue(undefined) };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      {} as never,
      {} as never,
      { execute: vi.fn().mockResolvedValue({ text: 'RG', confidence: 1, visionInputs: [] }) } as never,
      extractor as never,
      {
        notifyAdminsAboutCaixaRegistration: vi.fn().mockResolvedValue([]),
        notifyBrokerAboutDocumentIssues: vi.fn().mockResolvedValue([]),
        listAdminUserIds: vi.fn().mockResolvedValue([]),
      } as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      agreementLetter,
    );

    await service.startForProposal({
      proposalId: 'p1',
      proposalCode: 'PROP-1',
      brokerUserId: 'corretor-1',
      clientName: 'MARIA TESTE',
      brokerName: 'CORRETOR',
      form: {} as never,
      documents: [{ filename: 'rg.jpg', buffer: Buffer.from('x') }] as never,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    const job = (await store.getByProposalId('p1'))!;
    expect(job.missingFields).toContain('Atividade da Renda Informal');
    expect(job.documentIssues).toContain(
      'Renda informal do cliente: falta informar qual a atividade (o que faz para ganhar essa renda).',
    );
    expect(agreementLetter.requestDocuments).toHaveBeenCalledWith('p1', job.documentIssues);
  });

  it('motorista de aplicativo com 3 extratos: pede o mês que falta e o início, e não a renda informal (PROP-622)', async () => {
    const label = (back: number) => {
      const day = new Date(new Date().getFullYear(), new Date().getMonth() - back, 15);
      return `${day.toLocaleDateString('pt-BR', { month: 'long' })} ${day.getFullYear()}`;
    };
    const months = [1, 2, 3].map(label);
    let read = 0;
    const store = new MemoryStore();
    const extractor = {
      extractRegistrationData: vi.fn(async () => ({
        data: { 'CPF/CNPJ da Fonte Pagadora': '17895646000187', 'Nome da Fonte Pagadora': 'UBER DO BRASIL TECNOLOGIA', 'Renda Bruta': '900,00', 'Renda Líquida': '800,00', 'Data de Admissão': '25/07/2020' },
        extractionEngine: 'teste',
      })),
      extractOtherPersonData: vi.fn().mockResolvedValue(undefined),
    };
    const agreementLetter = { sendForProposal: vi.fn(), requestDocuments: vi.fn().mockResolvedValue(undefined) };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      {} as never,
      {} as never,
      {
        execute: vi.fn(async () => ({
          text: `Uber do Brasil Tecnologia Resumo fiscal ${months[read++]} Ganhos Brutos R$ 900,00`,
          confidence: 1,
          visionInputs: [],
        })),
      } as never,
      extractor as never,
      {
        notifyAdminsAboutCaixaRegistration: vi.fn().mockResolvedValue([]),
        notifyBrokerAboutDocumentIssues: vi.fn().mockResolvedValue([]),
        listAdminUserIds: vi.fn().mockResolvedValue([]),
      } as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      agreementLetter,
    );

    await service.startForProposal({
      proposalId: 'p1',
      proposalCode: 'PROP-1',
      brokerUserId: 'corretor-1',
      clientName: 'MARIA TESTE',
      brokerName: 'CORRETOR',
      form: { additionalInfo: 'ele é uber, renda informal de 2800', informalIncome: '2800' } as never,
      documents: months.map((_, index) => ({ filename: `uber ${index}.jpg`, buffer: Buffer.from(String(index)) })) as never,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    const job = (await store.getByProposalId('p1'))!;
    expect(job.documentIssues).toEqual(
      expect.arrayContaining([
        expect.stringContaining(`Extrato Uber de ${label(4).replace(' ', '/')} do cliente: falta esse mês`),
        expect.stringContaining('falta informar desde quando trabalha nele'),
      ]),
    );
    expect(job.documentIssues!.join('\n')).not.toMatch(/Renda informal|Contracheque|Comprovante de renda/);
    expect(job.registrationData['Renda Bruta']).toBe('');
    expect(agreementLetter.requestDocuments).toHaveBeenCalledWith('p1', job.documentIssues);
  });

  it('leitura sem IA (limite da chave): não pede nada ao corretor nem põe em Pendente (PROP-608)', async () => {
    const store = new MemoryStore();
    const extractor = {
      extractRegistrationData: vi.fn(async () => ({
        data: {},
        extractionEngine: 'Local (a leitura por IA falhou: modelo-x, 3 imagens: IA recusou (403: Key limit exceeded (total limit)))',
      })),
      extractOtherPersonData: vi.fn().mockResolvedValue(undefined),
    };
    const notificationService = {
      notifyAdminsAboutCaixaRegistration: vi.fn().mockResolvedValue([]),
      notifyBrokerAboutDocumentIssues: vi.fn().mockResolvedValue([]),
      listAdminUserIds: vi.fn().mockResolvedValue([]),
    };
    const agreementLetter = { sendForProposal: vi.fn(), requestDocuments: vi.fn().mockResolvedValue(undefined) };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      {} as never,
      {} as never,
      { execute: vi.fn().mockResolvedValue({ text: 'RG', confidence: 1, visionInputs: [] }) } as never,
      extractor as never,
      notificationService as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      agreementLetter,
    );

    await service.startForProposal({
      proposalId: 'p1',
      proposalCode: 'PROP-1',
      brokerUserId: 'corretor-1',
      clientName: 'MARIA TESTE',
      brokerName: 'CORRETOR',
      form: {} as never,
      documents: [{ filename: 'rg.jpg', buffer: Buffer.from('x') }] as never,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    const job = (await store.getByProposalId('p1'))!;
    expect(job.status).toBe('missing_data');
    expect(job.resultMessage).toContain('o limite de gasto da chave do OpenRouter acabou');
    expect(job.resultMessage).toContain('Nada foi pedido ao corretor');
    expect(notificationService.notifyBrokerAboutDocumentIssues).not.toHaveBeenCalled();
    expect(agreementLetter.requestDocuments).not.toHaveBeenCalled();
    // Os admins continuam avisados no sino.
    expect(notificationService.notifyAdminsAboutCaixaRegistration).toHaveBeenCalled();
  });

  describe('faltam documentos: consulta o CAIXA Aqui antes da pendência', () => {
    const issues = ['Documento de identidade com foto (RG ou CNH): não está nos anexos.'];

    function setupConsult() {
      const store = new MemoryStore();
      const agreementLetter = {
        sendForProposal: vi.fn().mockResolvedValue(' Não achei a carta.'),
        requestDocuments: vi.fn().mockResolvedValue(undefined),
      };
      const extractor = {
        extractRegistrationData: vi.fn(async () => ({ data: { 'CPF do Cliente': '52998224725' }, extractionEngine: 'teste' })),
        extractOtherPersonData: vi.fn().mockResolvedValue(undefined),
      };
      const service = new CaixaRegistrationService(
        { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
        store,
        {} as never,
        {} as never,
        {} as never,
        extractor as never,
        {
          notifyAdminsAboutCaixaRegistration: vi.fn().mockResolvedValue([]),
          notifyBrokerAboutDocumentIssues: vi.fn().mockResolvedValue([]),
          listAdminUserIds: vi.fn().mockResolvedValue(['admin-1']),
        } as never,
        { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
        agreementLetter,
      );
      return { store, service, agreementLetter };
    }

    async function consultJob(store: MemoryStore, requestedAt = new Date().toISOString()) {
      const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '52998224725', clientName: 'MARIA' });
      return store.update(job.id, {
        status: 'missing_data',
        documentIssues: issues,
        caixaConsult: {
          status: 'running',
          requestedAt,
          requestedBy: 'pendencia-documentos',
          startedAt: requestedAt,
          finishedAt: null,
          result: null,
          message: null,
          snapshot: null,
          screenshotPath: null,
          forPending: true,
        },
      });
    }

    it('robô online e CPF: pede a consulta e espera, sem pendência ainda', async () => {
      const { store, service, agreementLetter } = setupConsult();
      await store.saveRobotStatus({ state: 'ready', message: null, robotVersion: null });

      await service.startForProposal({
        proposalId: 'p1',
        proposalCode: 'PROP-1',
        clientName: 'MARIA',
        brokerName: 'CORRETOR',
        form: { cpf: '52998224725' } as never,
        documents: [],
      });
      await new Promise((resolve) => setTimeout(resolve, 20));

      const job = (await store.getByProposalId('p1'))!;
      expect(job.caixaConsult).toMatchObject({ status: 'queued', forPending: true });
      expect(agreementLetter.requestDocuments).not.toHaveBeenCalled();
    });

    it('robô fora do ar: pede só os documentos na hora', async () => {
      const { store, service, agreementLetter } = setupConsult();

      await service.startForProposal({
        proposalId: 'p1',
        proposalCode: 'PROP-1',
        clientName: 'MARIA',
        brokerName: 'CORRETOR',
        form: { cpf: '52998224725' } as never,
        documents: [],
      });
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect((await store.getByProposalId('p1'))!.caixaConsult ?? null).toBeNull();
      expect(agreementLetter.requestDocuments).toHaveBeenCalledWith('p1', expect.any(Array));
    });

    it('consulta achou outro convênio: carta e documentos num pedido só', async () => {
      const { store, service, agreementLetter } = setupConsult();
      const job = await consultJob(store);

      await service.reportConsultResult({
        jobId: job.id,
        status: 'blocked',
        message: 'Cliente já está sendo atendido por outro convênio no CAIXA Aqui.',
      });

      expect(agreementLetter.sendForProposal).toHaveBeenCalledWith('p1', [], issues);
      expect(agreementLetter.requestDocuments).not.toHaveBeenCalled();
      expect((await store.getById(job.id))!.caixaConsult?.forPending).toBe(false);
    });

    it('consulta sem bloqueio: pede só os documentos', async () => {
      const { store, service, agreementLetter } = setupConsult();
      const job = await consultJob(store);

      await service.reportConsultResult({ jobId: job.id, status: 'completed', message: 'O CPF já tem cadastro.' });

      expect(agreementLetter.requestDocuments).toHaveBeenCalledWith('p1', issues);
      expect(agreementLetter.sendForProposal).not.toHaveBeenCalled();
    });

    it('robô não consultou em 15 min: pede só os documentos ao abrir a proposta', async () => {
      const { store, service, agreementLetter } = setupConsult();
      await consultJob(store, new Date(Date.now() - 16 * 60_000).toISOString());

      await service.getForProposal('p1');

      expect(agreementLetter.requestDocuments).toHaveBeenCalledWith('p1', issues);
      expect((await store.getByProposalId('p1'))!.caixaConsult?.forPending).toBe(false);
    });
  });

  it('leitura perdida num reinício: lê de novo uma vez; perdida de novo, falha', async () => {
    const store = new MemoryStore();
    const proposalStore = {
      getById: vi.fn(async () => ({
        id: 'p1',
        proposalCode: 'PROP-1',
        client: { cpf: '52998224725', name: 'MARIA', email: '', phone: '' },
        brokerName: 'CORRETOR',
        additionalInfo: '',
        formData: {},
        documents: [],
        incomeValidationDocuments: [],
      })),
    };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      proposalStore as never,
      {} as never,
      {} as never,
      // Leitura que não termina: o pedido fica em "Lendo documentos".
      { extractRegistrationData: () => new Promise(() => undefined) } as never,
      {
        notifyAdminsAboutCaixaRegistration: vi.fn().mockResolvedValue([]),
        listAdminUserIds: vi.fn().mockResolvedValue(['admin-1']),
      } as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    );
    const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '52998224725', clientName: 'MARIA' });
    await store.update(job.id, { status: 'extracting', updatedAt: '2026-01-01T00:00:00Z' } as never);

    await service.resumeInterruptedExtractions();
    expect((await store.getById(job.id))!.status).toBe('extracting');
    expect((await store.getById(job.id))!.resultMessage).toMatch(/reiniciou/);

    // Outro reinício: o pedido já retomado não fica repetindo, falha.
    const fresh = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      proposalStore as never,
      {} as never,
      {} as never,
      {} as never,
      {
        notifyAdminsAboutCaixaRegistration: vi.fn().mockResolvedValue([]),
        listAdminUserIds: vi.fn().mockResolvedValue(['admin-1']),
      } as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    );
    await store.update(job.id, { updatedAt: '2026-01-01T00:00:00Z' } as never);
    await fresh.resumeInterruptedExtractions();
    expect((await store.getById(job.id))!.status).toBe('failed');
  });

  it('bloqueado por outro convênio: a carta é pedida junto com os documentos que faltam', async () => {
    const store = new MemoryStore();
    const agreementLetter = {
      sendForProposal: vi.fn().mockResolvedValue(' Não achei a carta.'),
      requestDocuments: vi.fn(),
    };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      { getById: vi.fn(async () => ({ status: 'em_analise' })) } as never,
      {} as never,
      {} as never,
      {} as never,
      {
        notifyAdminsAboutCaixaRegistration: vi.fn().mockResolvedValue([]),
        listAdminUserIds: vi.fn().mockResolvedValue(['admin-1']),
      } as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      agreementLetter,
    );
    const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '52998224725', clientName: 'MARIA' });
    const issues = ['Comprovante de endereço: não encontrei.'];
    await store.update(job.id, { status: 'queued', documentIssues: issues });
    const claimed = await service.claimNextForRobot();

    await service.reportRobotResult({
      jobId: claimed!.id,
      status: 'blocked',
      message: 'Cliente já está sendo atendido por outro convênio no CAIXA Aqui.',
    });

    expect(agreementLetter.sendForProposal).toHaveBeenCalledWith('p1', [], issues);
  });

  it('releitura com a resposta do corretor: lê o comentário e, sem pendência, tira de Pendente', async () => {
    const store = new MemoryStore();
    const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '52998224725', clientName: 'MARIA' });
    await store.update(job.id, { status: 'missing_data', documentIssues: ['Renda informal do cliente: falta informar qual a atividade.'] });
    const proposal = {
      id: 'p1',
      proposalCode: 'PROP-1',
      client: { name: 'MARIA', cpf: '529.982.247-25', email: 'maria@exemplo.com', phone: '85999999999' },
      brokerName: 'CORRETOR',
      additionalInfo: 'Cliente confeiteira',
      formData: {},
      comments: [
        { authorRole: 'admin', type: 'pending_reason', message: 'Falta a atividade.' },
        { authorRole: 'broker', type: 'comment', scope: 'proposal', message: 'A atividade é confeiteira, desde 2020.' },
        { authorRole: 'broker', type: 'comment', scope: 'email', message: 'e-mail da agência' },
      ],
      documents: ['rg.pdf', 'conta de luz.pdf', 'contracheque.pdf', 'certidao de casamento.pdf'].map((name) => ({
        displayName: name,
        originalFilename: name,
        storageLocation: name,
      })),
      incomeValidationDocuments: [],
    };
    const extractor = {
      extractRegistrationData: vi.fn(async () => ({ data: { ...COMPLETE_DATA, 'Tipo de Fonte': 'JURÍDICA', 'CPF/CNPJ da Fonte Pagadora': '11222333000181', 'Nome da Fonte Pagadora': 'EMPRESA EXEMPLO', 'Data de Admissão': '01/01/2020', 'Renda Líquida': '2500,00', 'Mês do Comprovante de Residência': String(new Date().getMonth() + 1), 'Ano do Comprovante de Residência': String(new Date().getFullYear()) }, extractionEngine: 'OpenRouter + Local' })),
      extractOtherPersonData: vi.fn().mockResolvedValue(undefined),
    };
    const agreementLetter = {
      sendForProposal: vi.fn(),
      requestDocuments: vi.fn().mockResolvedValue(undefined),
      clearRobotPending: vi.fn().mockResolvedValue(true),
    };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      { getById: vi.fn().mockResolvedValue(proposal) } as never,
      { download: vi.fn().mockResolvedValue(Buffer.from('x')) } as never,
      {
        execute: vi.fn(async ({ filename }: { filename: string }) => ({
          text: filename.includes('certidao') ? 'CERTIDÃO DE CASAMENTO' : filename.toUpperCase(),
          confidence: 1,
          visionInputs: [],
        })),
      } as never,
      extractor as never,
      { notifyAdminsAboutCaixaRegistration: vi.fn().mockResolvedValue([]), notifyBrokerAboutDocumentIssues: vi.fn().mockResolvedValue([]), listAdminUserIds: vi.fn().mockResolvedValue([]) } as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      agreementLetter,
    );

    await service.reextract({ proposalId: 'p1', adminUserId: 'corretor-1' });
    await new Promise((resolve) => setTimeout(resolve, 30));

    const session = (extractor.extractRegistrationData.mock.calls[0] as unknown as [{ additionalMessages: string[] }])[0];
    expect(session.additionalMessages).toEqual([
      'Cliente confeiteira\nResposta do corretor: A atividade é confeiteira, desde 2020.',
    ]);
    const after = (await store.getByProposalId('p1'))!;
    expect(after.documentIssues).toEqual([]);
    expect(agreementLetter.clearRobotPending).toHaveBeenCalledWith('p1');
    expect(agreementLetter.requestDocuments).not.toHaveBeenCalled();
  });

  it('releitura que ainda acha pendência: não tira de Pendente', async () => {
    const store = new MemoryStore();
    const extractor = {
      extractRegistrationData: vi.fn(async () => ({ data: {}, extractionEngine: 'OpenRouter + Local' })),
      extractOtherPersonData: vi.fn().mockResolvedValue(undefined),
    };
    const agreementLetter = {
      sendForProposal: vi.fn(),
      requestDocuments: vi.fn().mockResolvedValue(undefined),
      clearRobotPending: vi.fn().mockResolvedValue(true),
    };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      {} as never,
      {} as never,
      { execute: vi.fn().mockResolvedValue({ text: 'RG', confidence: 1, visionInputs: [] }) } as never,
      extractor as never,
      { notifyAdminsAboutCaixaRegistration: vi.fn().mockResolvedValue([]), notifyBrokerAboutDocumentIssues: vi.fn().mockResolvedValue([]), listAdminUserIds: vi.fn().mockResolvedValue([]) } as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      agreementLetter,
    );

    await service.startForProposal({
      proposalId: 'p1',
      proposalCode: 'PROP-1',
      clientName: 'MARIA TESTE',
      brokerName: 'CORRETOR',
      form: {} as never,
      documents: [{ filename: 'rg.jpg', buffer: Buffer.from('x') }] as never,
      reread: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect((await store.getByProposalId('p1'))!.documentIssues?.length).toBeGreaterThan(0);
    expect(agreementLetter.clearRobotPending).not.toHaveBeenCalled();
    expect(agreementLetter.requestDocuments).toHaveBeenCalled();
  });

  it.each([undefined, 'Cadastro concluído.'])('CNH pela metade e renda sem valor (PROP-618), cadastro anterior: %s', async (previous) => {
    const store = new MemoryStore();
    const { 'Característica da Renda': _c, 'Renda Bruta': _r, 'Data do Comprovante de Renda': _d, ...base } = COMPLETE_DATA;
    const extractor = {
      extractRegistrationData: vi.fn(async () => ({
        data: {
          ...base,
          'Tipo de Documento de Identificação': 'CNH - CARTEIRA NACIONAL DE HABILITAÇÃO',
          'Número da Carteira Nacional de Habilitação': '123456788900',
          'Data da 1ª Habilitação': '10/06/2002',
          'Data Fim Validade': '29/07/2030',
          'Data de Emissão': '',
          'Característica da Renda': 'SEM RENDA',
          'Atividade da Renda Informal': 'CUIDADOR DE IDOSOS',
        },
        extractionEngine: 'OpenRouter + Local',
      })),
      extractOtherPersonData: vi.fn().mockResolvedValue(undefined),
    };
    const agreementLetter = { sendForProposal: vi.fn(), requestDocuments: vi.fn().mockResolvedValue(undefined), clearRobotPending: vi.fn() };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      {} as never,
      {} as never,
      { execute: vi.fn().mockResolvedValue({ text: '', confidence: 1, visionInputs: [] }) } as never,
      extractor as never,
      { notifyAdminsAboutCaixaRegistration: vi.fn().mockResolvedValue([]), notifyBrokerAboutDocumentIssues: vi.fn().mockResolvedValue([]), listAdminUserIds: vi.fn().mockResolvedValue([]) } as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      agreementLetter,
    );

    await service.startForProposal({
      proposalId: 'p1',
      proposalCode: 'PROP-1',
      brokerUserId: 'corretor-1',
      clientName: 'MARIA TESTE',
      brokerName: 'CORRETOR',
      form: { additionalInfo: 'autonoma cuidadora' } as never,
      documents: [{ filename: 'WhatsApp Image.jpeg', buffer: Buffer.from('x') }, { filename: 'conta de luz.jpeg', buffer: Buffer.from('x') }] as never,
      reread: true,
      previousResult: previous,
    } as never);
    await new Promise((resolve) => setTimeout(resolve, 20));

    const job = (await store.getByProposalId('p1'))!;
    const issues = job.documentIssues!.join('\n');
    expect(issues).not.toContain('não está nos anexos');
    expect(issues).toContain('desde quando tem essa renda (mês e ano) e quanto ganha por mês com ela');
    expect(job.status).toBe('missing_data');
    if (previous) {
      expect(issues).not.toContain('pela metade');
      return;
    }
    expect(issues).toContain('Falta: número do documento, data de emissão.');
    expect(job.resultMessage).toContain('ainda faltam dados: o pedido não foi para o robô');
    expect(job.resultMessage).not.toContain('sem pendências');
    expect(agreementLetter.requestDocuments).toHaveBeenCalledWith('p1', job.documentIssues);
  });

  it('ler de novo depois de cadastrado: lê e para em "Conferir", sem voltar sozinho ao robô', async () => {
    const store = new MemoryStore();
    const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '52998224725', clientName: 'MARIA' });
    await store.update(job.id, { status: 'completed', resultMessage: 'Cadastro concluído. Protocolo 123.' });
    const proposal = {
      id: 'p1',
      proposalCode: 'PROP-1',
      client: { name: 'MARIA', cpf: '529.982.247-25', email: 'maria@exemplo.com', phone: '85999999999' },
      brokerName: 'CORRETOR',
      additionalInfo: '',
      formData: {},
      documents: [{ displayName: 'rg.pdf', originalFilename: 'rg.pdf', storageLocation: 'x' }],
      incomeValidationDocuments: [],
    };
    const extractor = {
      extractRegistrationData: vi.fn(async () => ({ data: { ...COMPLETE_DATA, 'Tipo de Fonte': 'JURÍDICA', 'CPF/CNPJ da Fonte Pagadora': '11222333000181', 'Nome da Fonte Pagadora': 'EMPRESA EXEMPLO', 'Data de Admissão': '01/01/2020', 'Renda Líquida': '2500,00' }, extractionEngine: 'teste' })),
      extractOtherPersonData: vi.fn().mockResolvedValue(undefined),
    };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      { getById: vi.fn().mockResolvedValue(proposal) } as never,
      { download: vi.fn().mockResolvedValue(Buffer.from('x')) } as never,
      { execute: vi.fn().mockResolvedValue({ text: 'RG', confidence: 1, visionInputs: [] }) } as never,
      extractor as never,
      { notifyAdminsAboutCaixaRegistration: vi.fn().mockResolvedValue([]), listAdminUserIds: vi.fn() } as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    );

    expect((await service.reextract({ proposalId: 'p1', adminUserId: 'admin-1' })).status).toBe('extracting');
    await new Promise((resolve) => setTimeout(resolve, 30));

    const after = (await store.getByProposalId('p1'))!;
    expect(after.missingFields).toEqual([]);
    expect(after.status).toBe('needs_review');
    expect(after.resultMessage).toContain('Cadastro anterior: Cadastro concluído. Protocolo 123.');
  });

  it('leitura com simulação anexada: guarda os valores (IA primeiro, texto completa)', async () => {
    const store = new MemoryStore();
    const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '52998224725', clientName: 'MARIA' });
    await store.update(job.id, { status: 'missing_data', resultMessage: null });
    const proposal = {
      id: 'p1',
      proposalCode: 'PROP-1',
      client: { name: 'MARIA', cpf: '529.982.247-25', email: 'maria@exemplo.com', phone: '85999999999' },
      brokerName: 'CORRETOR',
      additionalInfo: '',
      formData: {},
      documents: [
        { displayName: 'rg.pdf', originalFilename: 'rg.pdf', storageLocation: 'x' },
        { displayName: 'simulacao.pdf', originalFilename: 'simulacao.pdf', storageLocation: 'y' },
      ],
      incomeValidationDocuments: [],
    };
    const simulationText = 'SIMULADOR HABITACIONAL Valor do imóvel R$ 220.000,00 Primeira prestação R$ 1.650,32';
    const reader = { read: vi.fn().mockResolvedValue({ propertyValue: 221000, financedAmountValue: 176000 }) };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      { getById: vi.fn().mockResolvedValue(proposal) } as never,
      { download: vi.fn().mockResolvedValue(Buffer.from('x')) } as never,
      {
        execute: vi.fn(async ({ filename }: { filename: string }) => ({
          text: filename.startsWith('simulacao') ? simulationText : 'RG',
          confidence: 1,
          visionInputs: [],
        })),
      } as never,
      {
        extractRegistrationData: vi.fn(async () => ({ data: { ...COMPLETE_DATA }, extractionEngine: 'teste' })),
        extractOtherPersonData: vi.fn().mockResolvedValue(undefined),
      } as never,
      { notifyAdminsAboutCaixaRegistration: vi.fn().mockResolvedValue([]), listAdminUserIds: vi.fn() } as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      undefined,
      undefined,
      reader,
    );

    await service.reextract({ proposalId: 'p1', adminUserId: 'admin-1' });
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(reader.read).toHaveBeenCalledOnce();
    expect(reader.read).toHaveBeenCalledWith(expect.objectContaining({ text: simulationText }));
    expect((await store.getByProposalId('p1'))!.simulationValues).toEqual({
      propertyValue: 221000,
      financedAmountValue: 176000,
      financingInstallmentValue: 1650.32,
    });
  });

  it('ler de novo com "Faltam dados" e ficar completo: vai sozinho para a fila do robô', async () => {
    const store = new MemoryStore();
    const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '52998224725', clientName: 'MARIA' });
    await store.update(job.id, { status: 'missing_data', resultMessage: null });
    const proposal = {
      id: 'p1',
      proposalCode: 'PROP-1',
      client: { name: 'MARIA', cpf: '529.982.247-25', email: 'maria@exemplo.com', phone: '85999999999' },
      brokerName: 'CORRETOR',
      additionalInfo: '',
      formData: {},
      // Com todos os documentos anexados (regra: sem documento o robô não cadastra).
      documents: ['rg.pdf', 'conta de luz.pdf', 'contracheque.pdf', 'certidao de casamento.pdf'].map((name) => ({
        displayName: name,
        originalFilename: name,
        storageLocation: name,
      })),
      incomeValidationDocuments: [],
    };
    const extractor = {
      extractRegistrationData: vi.fn(async () => ({ data: { ...COMPLETE_DATA, 'Tipo de Fonte': 'JURÍDICA', 'CPF/CNPJ da Fonte Pagadora': '11222333000181', 'Nome da Fonte Pagadora': 'EMPRESA EXEMPLO', 'Data de Admissão': '01/01/2020', 'Renda Líquida': '2500,00' }, extractionEngine: 'teste' })),
      extractOtherPersonData: vi.fn().mockResolvedValue(undefined),
    };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      { getById: vi.fn().mockResolvedValue(proposal) } as never,
      { download: vi.fn().mockResolvedValue(Buffer.from('x')) } as never,
      { execute: vi.fn().mockResolvedValue({ text: 'RG', confidence: 1, visionInputs: [] }) } as never,
      extractor as never,
      { notifyAdminsAboutCaixaRegistration: vi.fn().mockResolvedValue([]), listAdminUserIds: vi.fn() } as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    );

    expect((await service.reextract({ proposalId: 'p1', adminUserId: 'admin-1' })).status).toBe('extracting');
    await new Promise((resolve) => setTimeout(resolve, 30));

    const after = (await store.getByProposalId('p1'))!;
    expect(after.documentIssues).toEqual([]);
    expect(after.missingFields).toEqual([]);
    // Sem pendência nem dado faltando: vai sozinho para a fila do robô.
    expect(after.status).toBe('queued');
    expect(after.resultMessage).toContain('enviado sozinho para o robô');
  });

  it('limite da leitura cresce com o número de documentos', () => {
    expect(extractionTimeoutMs(3)).toBe(6 * 60_000);
    expect(extractionTimeoutMs(20)).toBe(12 * 60_000);
    expect(extractionTimeoutMs(100)).toBe(20 * 60_000);
  });

  it('"Lendo documentos" recente continua lendo', async () => {
    const store = new MemoryStore();
    const { service } = buildService(store);
    const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '', clientName: 'MARIA' });
    await store.update(job.id, { status: 'extracting' });
    job.updatedAt = new Date(Date.now() - 2 * 60_000).toISOString();

    expect((await service.getForProposal('p1'))?.status).toBe('extracting');
  });

  it('confere nos Correios o CEP editado e deixa alerta para o operador (PROP-598)', async () => {
    const store = new MemoryStore();
    const checker = vi.fn(async ({ cep }: { cep: string }) =>
      cep === '60873640' ? { cep: '60873565', alert: 'o CEP 60873-640 do comprovante não existe nos Correios: troquei pelo 60873-565' } : {},
    );
    const { service } = buildService(store, {}, checker);
    const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '', clientName: 'MARIA' });
    await store.update(job.id, { status: 'missing_data', missingFields: ['CEP'] });

    const saved = await service.updateData({ proposalId: 'p1', data: { CEP: '60873-640' }, sendToRobot: true });
    expect(saved.registrationData.CEP).toBe('60873565');
    expect(saved.registrationData['Alertas do Cadastro']).toMatch(/troquei pelo 60873-565/);
    expect(saved.status).toBe('missing_data');
    expect(saved.missingFields.some((item) => item.startsWith('Conferir:'))).toBe(true);

    // Operador conferiu e apagou o alerta: o mesmo CEP não é conferido de novo.
    checker.mockClear();
    const cleared = await service.updateData({ proposalId: 'p1', data: { 'Alertas do Cadastro': '' }, sendToRobot: false });
    expect(checker).not.toHaveBeenCalled();
    expect(cleared.missingFields.some((item) => item.startsWith('Conferir:'))).toBe(false);
  });

  it('consulta no CAIXA Aqui: pede, o robô pega, devolve o que leu (sem mexer no cadastro)', async () => {
    const store = new MemoryStore();
    const { service } = buildService(store);
    const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '52998224725', clientName: 'MARIA' });
    await store.update(job.id, { status: 'needs_review' });

    const requested = await service.requestConsult({ proposalId: 'p1', adminUserId: 'admin-1' });
    expect(requested.caixaConsult?.status).toBe('queued');
    expect(requested.status).toBe('needs_review');
    // Pedir de novo enquanto está na fila não cria outra consulta.
    expect((await service.requestConsult({ proposalId: 'p1', adminUserId: 'admin-1' })).caixaConsult?.requestedAt).toBe(requested.caixaConsult?.requestedAt);

    const claimed = await service.claimConsultForRobot();
    expect(claimed?.clientCpf).toBe('52998224725');
    expect(await service.claimConsultForRobot()).toBeNull();

    const lost = await service.reportConsultResult({ jobId: job.id, status: 'session_lost', message: '' });
    expect(lost.caixaConsult?.status).toBe('queued');
    await service.claimConsultForRobot();

    const done = await service.reportConsultResult({
      jobId: job.id,
      status: 'completed',
      message: 'O CPF já tem cadastro no CAIXA Aqui. Nada foi alterado.',
      snapshot: { prefilled: true, informalIncomes: 'CONFEITEIRO(A)' },
    });
    expect(done.caixaConsult).toMatchObject({ status: 'done', result: 'completed' });
    expect(done.status).toBe('needs_review');
  });

  it('não consulta sem CPF nem com o robô no meio do cadastro', async () => {
    const store = new MemoryStore();
    const { service } = buildService(store);
    const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '', clientName: 'MARIA' });
    await store.update(job.id, { status: 'missing_data' });
    await expect(service.requestConsult({ proposalId: 'p1', adminUserId: 'a' })).rejects.toThrow(/CPF/);
    await store.update(job.id, { status: 'running', clientCpf: '52998224725' });
    await expect(service.requestConsult({ proposalId: 'p1', adminUserId: 'a' })).rejects.toThrow(/Espere/);
  });

  it('volta para a fila quando o admin completa os dados que faltavam', async () => {
    const store = new MemoryStore();
    const { service } = buildService(store);
    const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '', clientName: 'MARIA' });
    await store.update(job.id, { status: 'missing_data', missingFields: ['CEP'] });

    const partial = await service.updateData({ proposalId: 'p1', data: { CEP: '60000000' }, sendToRobot: false });
    expect(partial.status).toBe('missing_data');
    expect(partial.missingFields).toContain('Nome da Mãe');
    expect(partial.missingFields).not.toContain('CEP');
  });

  const completeData = {
    'CPF do Cliente': '52998224725',
    'Nome do Cliente Completo': 'MARIA EXEMPLO DA SILVA',
    'Nome do Cliente Reduzido': 'MARIA E DA SILVA',
    'Data de Nascimento': '10/04/1985',
    Sexo: 'FEMININO',
    Nacionalidade: 'BRASILEIRA',
    'Naturalidade UF': 'CE',
    'Naturalidade Município': 'FORTALEZA',
    'Nome da Mãe': 'ANA EXEMPLO',
    'Grau de Instrução': 'ENSINO MEDIO COMPLETO',
    'Tipo de Documento de Identificação': 'CNH - CARTEIRA NACIONAL DE HABILITAÇÃO',
    'Número da Carteira Nacional de Habilitação': '12345678900',
    'Órgão Emissor': 'ÓRGÃO DE TRÂNSITO',
    'UF do Documento': 'CE',
    'Data da 1ª Habilitação': '01/01/2010',
    'Data de Emissão': '01/01/2023',
    'Data Fim Validade': '01/01/2033',
    'Estado Civil': 'SOLTEIRO (A)',
    'Tipo de Ocupação': 'FORMAL',
    Ocupação: 'ELETRICISTA E ASSEMELHADOS',
    CEP: '60000000',
    Endereço: 'RUA EXEMPLO',
    Número: '100',
    Bairro: 'CENTRO',
    'Tipo de Imóvel': 'CASA',
    'Ocupação do Imóvel': 'OUTROS',
    'Mês do Comprovante de Residência': '11',
    'Ano do Comprovante de Residência': '2026',
    'Telefone Celular DDD': '85',
    'Telefone Celular Número': '999999999',
    'E-mail': 'MARIA@EXEMPLO.COM',
    'Característica da Renda': 'COMPROVADA',
    'Tipo de Fonte': 'JURÍDICA',
    'CPF/CNPJ da Fonte Pagadora': '11222333000181',
    'Data de Admissão': '06/10/2025',
    'Renda Bruta': '2969,39',
    'Data do Comprovante de Renda': `${String(new Date().getMonth() + 1).padStart(2, '0')}/${new Date().getFullYear()}`,
    'Renda Líquida': '2025,37',
  };

  it.each(['completed', 'already_registered', 'needs_review', 'failed', 'blocked'] as const)(
    'tentar de novo põe o pedido "%s" de volta na fila',
    async (previous) => {
      const store = new MemoryStore();
      const { service } = buildService(store);
      const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '52998224725', clientName: 'MARIA' });
      await store.update(job.id, {
        status: previous,
        registrationData: completeData,
        resultMessage: 'resultado anterior',
        finishedAt: new Date().toISOString(),
        reviewedAt: new Date().toISOString(),
        reviewedBy: 'admin',
      });

      const retried = await service.retry({ proposalId: 'p1', adminUserId: 'admin' });

      expect(retried.status).toBe('queued');
      expect(retried.resultMessage).toBeNull();
      expect(retried.finishedAt).toBeNull();
      expect(retried.reviewedAt).toBeNull();
      expect((await service.claimNextForRobot())?.id).toBe(job.id);
    },
  );

  it('tentar de novo com campo faltando fica em "faltam dados"', async () => {
    const store = new MemoryStore();
    const { service } = buildService(store);
    const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '52998224725', clientName: 'MARIA' });
    await store.update(job.id, { status: 'needs_review', registrationData: { ...completeData, CEP: '' } });

    const retried = await service.retry({ proposalId: 'p1', adminUserId: 'admin' });

    expect(retried.status).toBe('missing_data');
    expect(retried.missingFields).toEqual(['CEP']);
  });

  it.each(['running', 'extracting'] as const)('não tenta de novo com o pedido em "%s"', async (current) => {
    const store = new MemoryStore();
    const { service } = buildService(store);
    const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '52998224725', clientName: 'MARIA' });
    await store.update(job.id, { status: current, registrationData: completeData });

    await expect(service.retry({ proposalId: 'p1', adminUserId: 'admin' })).rejects.toThrow(/situação atual/);
  });
});

describe('agência respondeu que desbloqueou (PROP-585)', () => {
  function setupReply(options: { proposalStatus?: string; jobStatus?: CaixaRegistrationJob['status']; resultMessage?: string } = {}) {
    const store = new MemoryStore();
    const notificationService = {
      listAdminUserIds: vi.fn().mockResolvedValue(['admin-1']),
      notifyBrokerAboutStatusChanged: vi.fn().mockResolvedValue([]),
    };
    const proposalStore = {
      getById: vi.fn().mockResolvedValue({ status: options.proposalStatus ?? 'pendente' }),
      update: vi.fn().mockResolvedValue({
        effects: { proposalCode: 'PROP-585', brokerUserId: 'broker-1', statusChangedTo: 'em_analise' },
      }),
      appendAuditComment: vi.fn().mockResolvedValue(undefined),
    };
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      proposalStore as never,
      {} as never,
      {} as never,
      {} as never,
      notificationService as never,
      logger as never,
    );
    return { store, service, proposalStore, notificationService, options };
  }

  async function blockedJob(store: MemoryStore, status: CaixaRegistrationJob['status'] = 'blocked', message?: string) {
    const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '52998224725', clientName: 'MARIA' });
    return store.update(job.id, {
      status,
      resultMessage: message ?? 'Cliente já está sendo atendido por outro convênio no CAIXA Aqui. Carta de cancelamento enviada para a agência.',
    });
  }

  it('"desbloqueado": proposta volta para Em análise e o cadastro volta para o robô', async () => {
    const { store, service, proposalStore, notificationService } = setupReply();
    await blockedJob(store);

    await service.handleAgencyReply({ proposalId: 'p1', subject: 'Desbloquear cadastro', text: 'Bom dia, cadastro desbloqueado.\n\nAtt, Agência 4551' });

    expect(proposalStore.update).toHaveBeenCalledWith(expect.objectContaining({ proposalId: 'p1', status: 'em_analise' }));
    expect(notificationService.notifyBrokerAboutStatusChanged).toHaveBeenCalled();
    expect(['queued', 'missing_data']).toContain(store.jobs[0].status);
    expect(proposalStore.appendAuditComment).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('desbloqueado') }),
    );
  });

  it('já em Em análise: não mexe no status, só manda para o robô', async () => {
    const { store, service, proposalStore } = setupReply({ proposalStatus: 'em_analise' });
    await blockedJob(store);

    await service.handleAgencyReply({ proposalId: 'p1', subject: 'Re: Desbloquear cadastro', text: 'Liberado.' });

    expect(proposalStore.update).not.toHaveBeenCalled();
    expect(store.jobs[0].status).not.toBe('blocked');
  });

  it('"não foi liberado", outro assunto ou cadastro não bloqueado: não faz nada', async () => {
    const negative = setupReply();
    await blockedJob(negative.store);
    await negative.service.handleAgencyReply({ proposalId: 'p1', subject: 'Desbloquear cadastro', text: 'Ainda não foi liberado, falta assinatura.' });
    expect(negative.store.jobs[0].status).toBe('blocked');

    const otherSubject = setupReply();
    await blockedJob(otherSubject.store);
    await otherSubject.service.handleAgencyReply({ proposalId: 'p1', subject: 'Avaliação com erro', text: 'Liberado.' });
    expect(otherSubject.store.jobs[0].status).toBe('blocked');

    const notBlocked = setupReply();
    await blockedJob(notBlocked.store, 'failed', 'Erro inesperado');
    await notBlocked.service.handleAgencyReply({ proposalId: 'p1', subject: 'Desbloquear cadastro', text: 'Desbloqueado.' });
    expect(notBlocked.store.jobs[0].status).toBe('failed');
    expect(notBlocked.proposalStore.update).not.toHaveBeenCalled();
  });
});

describe('cônjuge / segundo proponente', () => {
  const principal = {
    'CPF do Cliente': '52998224725',
    'Nome do Cliente Completo': 'MARIA EXEMPLO DA SILVA',
    'Nome do Cliente Reduzido': 'MARIA E DA SILVA',
    'Data de Nascimento': '10/04/1985',
    Sexo: 'FEMININO',
    Nacionalidade: 'BRASILEIRA',
    'Naturalidade UF': 'CE',
    'Naturalidade Município': 'FORTALEZA',
    'Nome da Mãe': 'ANA EXEMPLO',
    'Grau de Instrução': 'ENSINO MEDIO COMPLETO',
    'Tipo de Documento de Identificação': 'DOCUMENTO DE IDENTIFICAÇÃO',
    'Número da Carteira Nacional de Habilitação': '2001234567',
    'Órgão Emissor': 'SSP',
    'UF do Documento': 'CE',
    'Data de Emissão': '01/01/2023',
    'Estado Civil': 'CASADO (A) COM COMUNHÃO PARCIAL DE BENS',
    'CPF do Cônjuge': '11144477735',
    'Tipo de Ocupação': 'FORMAL',
    Ocupação: 'ELETRICISTA E ASSEMELHADOS',
    CEP: '60000000',
    Endereço: 'RUA EXEMPLO',
    Número: '100',
    Bairro: 'CENTRO',
    'Tipo de Imóvel': 'CASA',
    'Ocupação do Imóvel': 'OUTROS',
    'Mês do Comprovante de Residência': '11',
    'Ano do Comprovante de Residência': '2026',
    'Telefone Celular DDD': '85',
    'Telefone Celular Número': '999999999',
    'E-mail': 'MARIA@EXEMPLO.COM',
    'Característica da Renda': 'COMPROVADA',
    'Renda Bruta': '2969,39',
    'Data do Comprovante de Renda': `${String(new Date().getMonth() + 1).padStart(2, '0')}/${new Date().getFullYear()}`,
    'Agência de Relacionamento UF': 'CE',
    'Agência de Relacionamento Município': 'FORTALEZA',
    'Código e Nome da Agência': '0001',
  };
  const spouse = {
    ...principal,
    'CPF do Cliente': '11144477735',
    'Nome do Cliente Completo': 'JOAO EXEMPLO DA SILVA',
    'Nome do Cliente Reduzido': 'JOAO E DA SILVA',
    Sexo: 'MASCULINO',
    'CPF do Cônjuge': '52998224725',
    'Característica da Renda': 'SEM RENDA',
    'Renda Bruta': '',
  };

  async function jobWithSpouse(store: MemoryStore, spouseData: Record<string, string> = spouse) {
    const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '52998224725', clientName: 'MARIA' });
    return store.update(job.id, {
      status: 'queued',
      registrationData: principal,
      people: [
        {
          role: 'conjuge',
          registrationData: spouseData,
          missingFields: spouseData === spouse ? [] : ['Nome da Mãe'],
          resultMessage: null,
          completed: false,
        },
      ],
      currentPerson: 0,
    });
  }

  it('cadastra o principal, passa para o cônjuge e só avisa no fim', async () => {
    const store = new MemoryStore();
    const { service, notificationService } = buildService(store);
    await jobWithSpouse(store);

    const first = await service.claimNextForRobot();
    expect(caixaRobotView(first!).clientName).toBe('MARIA EXEMPLO DA SILVA');

    const afterPrincipal = await service.reportRobotResult({ jobId: first!.id, status: 'completed', message: 'Protocolo 111.' });
    expect(afterPrincipal.status).toBe('queued');
    expect(afterPrincipal.currentPerson).toBe(1);
    expect(afterPrincipal.attempts).toBe(0);
    expect(afterPrincipal.resultMessage).toContain('Proponente principal: Protocolo 111.');
    expect(afterPrincipal.resultMessage).toContain('Agora o robô cadastra: Cônjuge');
    expect(notificationService.notifyAdminsAboutCaixaRegistration).not.toHaveBeenCalled();

    const second = await service.claimNextForRobot();
    const view = caixaRobotView(second!);
    expect(view.clientCpf).toBe('11144477735');
    expect(view.data['Nome do Cliente Completo']).toBe('JOAO EXEMPLO DA SILVA');

    const done = await service.reportRobotResult({ jobId: second!.id, status: 'completed', message: 'Protocolo 222.' });
    expect(done.status).toBe('completed');
    expect(done.people[0]?.completed).toBe(true);
    expect(done.resultMessage).toBe('Proponente principal: Protocolo 111.\n\nCônjuge: Protocolo 222.');
    expect(notificationService.notifyAdminsAboutCaixaRegistration).toHaveBeenCalledOnce();
    expect(notificationService.notifyAdminsAboutCaixaRegistration).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'caixa_registration_completed', message: expect.stringContaining('todas as pessoas') }),
    );
  });

  it('cônjuge com dado faltando: para em "faltam dados" e avisa', async () => {
    const store = new MemoryStore();
    const { service, notificationService } = buildService(store);
    await jobWithSpouse(store, { ...spouse, 'Nome da Mãe': '' });

    const first = await service.claimNextForRobot();
    const result = await service.reportRobotResult({ jobId: first!.id, status: 'completed', message: 'ok' });
    expect(result.status).toBe('missing_data');
    expect(result.currentPerson).toBe(1);
    expect(notificationService.notifyAdminsAboutCaixaRegistration).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('Nome da Mãe') }),
    );

    const fixed = await service.updateData({ proposalId: 'p1', data: { 'Nome da Mãe': 'ROSA' }, sendToRobot: true, person: 1 });
    expect(fixed.status).toBe('queued');
    expect(fixed.people[0]?.registrationData['Nome da Mãe']).toBe('ROSA');
    expect(fixed.registrationData['Nome da Mãe']).toBe('ANA EXEMPLO');
  });

  it('cônjuge com nome divergente da Receita: pendência pedindo documento atualizado', async () => {
    const store = new MemoryStore();
    const agreementLetter = { sendForProposal: vi.fn(), requestDocuments: vi.fn().mockResolvedValue(undefined) };
    const service = new CaixaRegistrationService(
      { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
      store,
      { getById: vi.fn(async () => ({ status: 'em_analise' })), addDocuments: vi.fn() } as never,
      { upload: vi.fn().mockResolvedValue('robo/print.png'), download: vi.fn() } as never,
      {} as never,
      {} as never,
      {
        notifyAdminsAboutCaixaRegistration: vi.fn().mockResolvedValue([]),
        listAdminUserIds: vi.fn().mockResolvedValue(['admin-1']),
      } as never,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      agreementLetter,
    );
    await jobWithSpouse(store);

    const first = await service.claimNextForRobot();
    await service.reportRobotResult({ jobId: first!.id, status: 'completed', message: 'Protocolo 111.' });
    expect(agreementLetter.requestDocuments).not.toHaveBeenCalled();

    const second = await service.claimNextForRobot();
    const failed = await service.reportRobotResult({
      jobId: second!.id,
      status: 'needs_review',
      message: 'O CAIXA Aqui recusou: NOME DO CLIENTE DIVERGENTE DA RECEITA FEDERAL',
    });
    expect(failed.status).toBe('needs_review');
    expect(agreementLetter.requestDocuments).toHaveBeenCalledWith('p1', [
      expect.stringMatching(/^Documento de identificação de JOAO EXEMPLO DA SILVA \(cônjuge\) atualizado: .*Receita Federal/),
    ]);
  });

  it('reconhece a recusa de nome divergente da Receita', () => {
    expect(isNameMismatchWithReceita('NOME DO CLIENTE DIVERGENTE DA RECEITA FEDERAL')).toBe(true);
    expect(isNameMismatchWithReceita('Nome da mãe divergente da Receita')).toBe(true);
    expect(
      isNameMismatchWithReceita(
        '[Manutencao com erro de critica: NOME_CLIENTE - NOME DO CLIENTE DIVERGENTE DA RECEITA FEDERAL(BASE SICPF)]',
      ),
    ).toBe(true);
    expect(isNameMismatchWithReceita('Cliente já está sendo atendido por outro convênio no CAIXA Aqui.')).toBe(false);
    expect(isNameMismatchWithReceita('Parou na renda.')).toBe(false);
  });

  it('erro no cônjuge mantém o resultado do principal na mensagem; tentar de novo continua do cônjuge', async () => {
    const store = new MemoryStore();
    const { service } = buildService(store);
    await jobWithSpouse(store);

    const first = await service.claimNextForRobot();
    await service.reportRobotResult({ jobId: first!.id, status: 'completed', message: 'Protocolo 111.' });
    const second = await service.claimNextForRobot();
    const failed = await service.reportRobotResult({ jobId: second!.id, status: 'needs_review', message: 'Parou na renda.' });

    expect(failed.status).toBe('needs_review');
    expect(failed.resultMessage).toBe('Proponente principal: Protocolo 111.\n\nCônjuge: Parou na renda.');

    const retried = await service.retry({ proposalId: 'p1', adminUserId: 'admin' });
    expect(retried.status).toBe('queued');
    expect(retried.currentPerson).toBe(1);
  });

  it('tentar de novo depois de tudo concluído recomeça pelo principal', async () => {
    const store = new MemoryStore();
    const { service } = buildService(store);
    await jobWithSpouse(store);

    for (const message of ['p', 'c']) {
      const claimed = await service.claimNextForRobot();
      await service.reportRobotResult({ jobId: claimed!.id, status: 'completed', message });
    }

    const retried = await service.retry({ proposalId: 'p1', adminUserId: 'admin' });
    expect(retried.currentPerson).toBe(0);
    expect(retried.people[0]?.completed).toBe(false);
    expect(retried.principalResultMessage).toBeNull();
  });

  it('tirar o cônjuge deixa só o principal', async () => {
    const store = new MemoryStore();
    const { service } = buildService(store);
    const job = await jobWithSpouse(store);
    await store.update(job.id, { status: 'needs_review' });

    const result = await service.removePerson({ proposalId: 'p1', person: 1 });
    expect(result.people).toHaveLength(0);
    expect(result.currentPerson).toBe(0);
    await expect(service.removePerson({ proposalId: 'p1', person: 1 })).rejects.toThrow('não encontrada');
  });
});
