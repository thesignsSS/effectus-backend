import { describe, expect, it, vi } from 'vitest';
import {
  CaixaRegistrationJob,
  CaixaRegistrationJobPatch,
  CaixaRegistrationStore,
  CaixaRobotState,
  CaixaRobotStatus,
} from '../../src/app/domain/interfaces/caixa-registration-store.interface.js';
import { CaixaRegistrationService } from '../../src/app/services/caixa-registration.service.js';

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
  async claimNextQueued() {
    const job = this.jobs.find((item) => item.status === 'queued');
    if (!job) return null;
    return this.update(job.id, { status: 'running', claimedAt: new Date().toISOString(), attempts: job.attempts + 1 });
  }
  async listStaleRunning(olderThan: Date) {
    return this.jobs.filter((job) => job.status === 'running' && job.claimedAt && new Date(job.claimedAt) < olderThan);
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

function buildService(store: MemoryStore) {
  const notificationService = {
    notifyAdminsAboutCaixaRegistration: vi.fn().mockResolvedValue([]),
    notifyAdminsAboutCaixaRobotSessionLost: vi.fn().mockResolvedValue([]),
  };
  const storage = { upload: vi.fn().mockResolvedValue('robo/print.png'), download: vi.fn() };
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const service = new CaixaRegistrationService(
    { enabled: true, defaults: {}, robotOfflineAfterMs: 60_000, runningTimeoutMs: 60_000 },
    store,
    {} as never,
    storage as never,
    {} as never,
    {} as never,
    notificationService as never,
    logger as never,
  );
  return { service, notificationService, storage };
}

async function queuedJob(store: MemoryStore) {
  const job = await store.createForProposal({ proposalId: 'p1', clientCpf: '52998224725', clientName: 'MARIA' });
  return store.update(job.id, { status: 'queued' });
}

describe('CaixaRegistrationService', () => {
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
});
