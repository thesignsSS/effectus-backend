import { describe, expect, it } from 'vitest';
import type { CaixaRegistrationJob, CaixaRobotStatus } from '../../src/app/domain/interfaces/caixa-registration-store.interface.js';
import type {
  IncidentOccurrence,
  IncidentPatch,
  IncidentStore,
  SystemIncident,
} from '../../src/app/domain/interfaces/incident-store.interface.js';
import { IncidentMonitorService, isBusinessHours } from '../../src/app/services/incident-monitor.service.js';
import { IncidentReflexService } from '../../src/app/services/incident-reflex.service.js';
import type { EmailSyncActivity } from '../../src/app/services/proposal-email-reply-sync.service.js';

// Quarta-feira, 10h em Fortaleza (13h UTC).
const NOW = new Date('2026-12-16T13:00:00Z');
const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

class MemoryIncidentStore implements IncidentStore {
  items = new Map<string, SystemIncident & { lastEventKey: string }>();

  async record(occurrence: IncidentOccurrence) {
    const existing = this.items.get(occurrence.fingerprint);
    if (!existing) {
      const incident = {
        id: `inc-${this.items.size + 1}`,
        fingerprint: occurrence.fingerprint,
        kind: occurrence.kind,
        proposalId: occurrence.proposalId,
        title: occurrence.title,
        message: occurrence.message,
        evidence: occurrence.evidence,
        status: 'nova' as const,
        occurrences: 1,
        firstSeenAt: NOW.toISOString(),
        lastSeenAt: NOW.toISOString(),
        diagnosis: null,
        prUrl: null,
        resolvedAt: null,
        resolvedBy: null,
        lastEventKey: occurrence.eventKey,
      };
      this.items.set(occurrence.fingerprint, incident);
      return { incident, outcome: 'created' as const };
    }
    if (existing.lastEventKey === occurrence.eventKey) return { incident: existing, outcome: 'unchanged' as const };
    const reopen = existing.status === 'resolvida';
    Object.assign(existing, { lastEventKey: occurrence.eventKey, occurrences: existing.occurrences + 1, ...(reopen ? { status: 'nova' } : {}) });
    return { incident: existing, outcome: reopen ? ('reopened' as const) : ('counted' as const) };
  }

  async list() {
    return [...this.items.values()];
  }

  async update(id: string, patch: IncidentPatch) {
    const item = [...this.items.values()].find((incident) => incident.id === id)!;
    Object.assign(item, patch);
    return item;
  }
}

const job = (patch: Partial<CaixaRegistrationJob>): CaixaRegistrationJob =>
  ({
    id: 'job-1',
    proposalId: 'prop-1',
    clientCpf: '00000000000',
    clientName: 'FULANO DE TAL',
    status: 'completed',
    registrationData: {},
    missingFields: [],
    extractionEngine: 'OpenRouter + Local',
    resultMessage: null,
    screenshotPath: null,
    attempts: 0,
    reviewedAt: null,
    reviewedBy: null,
    claimedAt: null,
    finishedAt: null,
    createdAt: '2026-12-16T10:00:00Z',
    updatedAt: '2026-12-16T12:50:00Z',
    people: [],
    currentPerson: 0,
    principalResultMessage: null,
    ...patch,
  }) as CaixaRegistrationJob;

const robotOk: CaixaRobotStatus = { state: 'ready', message: null, robotVersion: 'v1', lastSeenAt: '2026-12-16T12:59:00Z', stateChangedAt: '2026-12-16T08:00:00Z' };

function setup(jobs: CaixaRegistrationJob[], robot: CaixaRobotStatus | null = robotOk, email?: EmailSyncActivity) {
  const store = new MemoryIncidentStore();
  const notified: SystemIncident[] = [];
  const source = {
    jobs,
    robot,
    listForActivity: async () => source.jobs,
    getRobotStatus: async () => source.robot,
  };
  const monitor = new IncidentMonitorService(
    store,
    source,
    { notifyAdminsAboutIncident: async (incident) => notified.push({ ...incident }) },
    logger,
    email ? () => email : undefined,
    undefined,
    () => NOW,
  );
  return { store, notified, source, monitor };
}

describe('monitor de falhas (fase 1 do agente de triagem)', () => {
  it('pedido parado na fila há mais de 2 h vira falha e avisa os admins (PROP-598)', async () => {
    const { store, notified, monitor } = setup([job({ status: 'queued', updatedAt: '2026-12-16T09:00:00Z', attempts: 8 })]);
    expect((await monitor.scan()).fresh).toBe(1);
    const [incident] = await store.list();
    expect(incident.kind).toBe('fila');
    expect(incident.title).toBe('Na fila do robô há 4 h — FULANO DE TAL');
    expect(notified).toHaveLength(1);

    // A mesma situação vista de novo não conta outra vez nem avisa de novo.
    expect((await monitor.scan()).fresh).toBe(0);
    expect((await store.list())[0].occurrences).toBe(1);
    expect(notified).toHaveLength(1);
  });

  it('fila com menos de 2 h, concluídos e bloqueio por outro convênio não são falha', async () => {
    const { store, monitor } = setup([
      job({ status: 'queued', updatedAt: '2026-12-16T12:00:00Z' }),
      job({ id: 'j2', proposalId: 'p2', status: 'completed' }),
      job({ id: 'j3', proposalId: 'p3', status: 'blocked', resultMessage: 'Cliente já está sendo atendido por outro convênio' }),
    ]);
    await monitor.scan();
    expect(await store.list()).toEqual([]);
  });

  it('robô pediu conferência: registra sem avisar (o resultado já avisa); avisa quando repete 3 vezes', async () => {
    const { store, notified, source, monitor } = setup([
      job({ status: 'needs_review', resultMessage: 'Tela inesperada na parte 2', finishedAt: '2026-12-16T11:00:00Z' }),
    ]);
    await monitor.scan();
    expect((await store.list())[0]).toMatchObject({ kind: 'robo', title: 'Robô CAIXA pediu conferência da tela — FULANO DE TAL' });
    expect(notified).toHaveLength(0);

    source.jobs = [job({ status: 'needs_review', resultMessage: 'Tela inesperada na parte 2', finishedAt: '2026-12-16T11:30:00Z' })];
    await monitor.scan();
    source.jobs = [job({ status: 'needs_review', resultMessage: 'Tela inesperada na parte 2', finishedAt: '2026-12-16T12:00:00Z' })];
    await monitor.scan();
    expect((await store.list())[0].occurrences).toBe(3);
    expect(notified).toHaveLength(1);
  });

  it('leitura que falhou e leitura por IA que caiu para a local', async () => {
    const { store, monitor } = setup([
      job({ status: 'failed', resultMessage: 'Falha ao ler os documentos: timeout' }),
      job({ id: 'j2', proposalId: 'p2', status: 'missing_data', extractionEngine: 'Local (a leitura por IA falhou: 404)' }),
    ]);
    await monitor.scan();
    const kinds = (await store.list()).map((incident) => `${incident.kind}:${incident.fingerprint.split(':')[0]}`);
    expect(kinds.sort()).toEqual(['leitura:leitura', 'leitura:leitura_ia']);
  });

  it('robô sem sinal de vida só conta em horário de expediente', async () => {
    const silent = { ...robotOk, lastSeenAt: '2026-12-16T12:00:00Z' };
    const { store, monitor } = setup([], silent);
    await monitor.scan();
    expect((await store.list()).map((incident) => incident.kind)).toEqual(['robo_offline']);

    expect(isBusinessHours(new Date('2026-12-16T22:00:00Z'))).toBe(false); // 19h
    expect(isBusinessHours(new Date('2026-12-19T13:00:00Z'))).toBe(false); // sábado
  });

  it('erro do leitor de e-mails', async () => {
    const email: EmailSyncActivity = { configured: true, running: false, lastStartedAt: null, lastFinishedAt: '2026-12-16T12:55:00Z', lastRecorded: 0, lastError: 'IMAP: login falhou' };
    const { store, monitor } = setup([], robotOk, email);
    await monitor.scan();
    expect((await store.list()).map((incident) => incident.kind)).toEqual(['email']);
  });

  it('falha resolvida que volta é reaberta', async () => {
    const { store, source, monitor } = setup([job({ status: 'queued', updatedAt: '2026-12-16T09:00:00Z' })]);
    await monitor.scan();
    const [incident] = await store.list();
    await store.update(incident.id, { status: 'resolvida' });
    source.jobs = [job({ status: 'queued', updatedAt: '2026-12-16T10:00:00Z' })];
    expect((await monitor.scan()).fresh).toBe(1);
    expect((await store.list())[0].status).toBe('nova');
  });

  it('fase 4: avisos que não são falha e reflexos ligados não viram falha', async () => {
    const { store, monitor } = setup([
      job({ id: 'j1', proposalId: 'p1', status: 'needs_review', resultMessage: 'Tirado da fila a pedido do escritório: o robô não mexe neste cadastro.' }),
      job({ id: 'j2', proposalId: 'p2', status: 'needs_review', resultMessage: 'Documentos lidos de novo. Confira os dados.' }),
      job({ id: 'j3', proposalId: 'p3', status: 'needs_review', resultMessage: 'Mensagem que o escritório sempre ignora 123' }),
      job({ id: 'j4', proposalId: 'p4', status: 'failed', resultMessage: 'Falha de verdade' }),
    ]);
    const reflexes = new IncidentReflexService(
      {
        list: async () => [
          { id: 'r1', signature: 'robo:mensagem que o escritorio sempre ignora #', kind: 'robo', sampleTitle: 't', sampleMessage: 'm', action: 'ignorar', active: true, createdBy: 'automatico', createdAt: NOW.toISOString(), disabledAt: null },
        ],
        create: async () => { throw new Error('não deveria criar'); },
        setActive: async () => { throw new Error('x'); },
        getLastRun: async () => null,
        setLastRun: async () => undefined,
      },
      store,
      { notifyAdminsAboutFailures: async () => undefined },
      logger,
    );
    let weekly = 0;
    monitor.setHooks({ reflexes, weeklyReport: { maybeSend: async () => { weekly += 1; return false; } } });

    expect((await monitor.scan()).fresh).toBe(1);
    expect([...store.items.values()].map((item) => item.message)).toEqual(['Falha de verdade']);
    expect(weekly).toBe(1);
  });
});
