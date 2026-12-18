import { describe, expect, it, vi } from 'vitest';
import type { IncidentReflex } from '../../src/app/domain/interfaces/incident-reflex-store.interface.js';
import type { SystemIncident } from '../../src/app/domain/interfaces/incident-store.interface.js';
import {
  IncidentReflexService,
  builtInNotFailure,
  incidentSignature,
} from '../../src/app/services/incident-reflex.service.js';

const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

const incident = (patch: Partial<SystemIncident>): SystemIncident => ({
  id: 'i1',
  fingerprint: 'f',
  kind: 'robo',
  proposalId: 'p1',
  title: 'Robô CAIXA pediu conferência da tela — CLIENTE TESTE',
  message: 'O CAIXA Aqui pediu captcha na tentativa 2',
  evidence: {},
  status: 'ignorada',
  occurrences: 1,
  firstSeenAt: '2026-12-16T10:00:00Z',
  lastSeenAt: '2026-12-16T10:00:00Z',
  diagnosis: null,
  prUrl: null,
  suggestion: null,
  resolvedAt: '2026-12-16T11:00:00Z',
  resolvedBy: 'admin',
  ...patch,
});

function build(ignored: SystemIncident[], existing: IncidentReflex[] = []) {
  const reflexes = [...existing];
  const store = {
    list: vi.fn(async () => reflexes),
    create: vi.fn(async (input: Pick<IncidentReflex, 'signature' | 'kind' | 'sampleTitle' | 'sampleMessage' | 'createdBy'>) => {
      const reflex: IncidentReflex = { id: 'r-new', action: 'ignorar', active: true, createdAt: '2026-12-16T12:00:00Z', disabledAt: null, ...input };
      reflexes.push(reflex);
      return reflex;
    }),
    setActive: vi.fn(),
    getLastRun: vi.fn(),
    setLastRun: vi.fn(),
  };
  const notifier = { notifyAdminsAboutFailures: vi.fn(async () => undefined) };
  const service = new IncidentReflexService(store, { list: async () => ignored }, notifier, logger);
  return { service, store, notifier };
}

describe('reflexos do agente de triagem (fase 4)', () => {
  it('avisos que não são falha', () => {
    expect(builtInNotFailure({ kind: 'robo', message: 'Tirado da fila a pedido do escritório: o robô não mexe.' })).not.toBeNull();
    expect(builtInNotFailure({ kind: 'robo', message: 'Documentos lidos de novo. Confira os dados.' })).not.toBeNull();
    expect(builtInNotFailure({ kind: 'robo', message: 'Não concluí o cadastro porque...' })).toBeNull();
    expect(builtInNotFailure({ kind: 'leitura', message: 'Documentos lidos de novo.' })).toBeNull();
  });

  it('a mesma falha com números diferentes tem a mesma assinatura', () => {
    expect(incidentSignature('robo', 'captcha na tentativa 2')).toBe(incidentSignature('robo', 'Captcha na tentativa 7'));
  });

  it('só com 3 iguais ignoradas vira reflexo, e avisa os admins', async () => {
    const two = [incident({ id: 'a' }), incident({ id: 'b', message: 'O CAIXA Aqui pediu captcha na tentativa 5' })];
    const first = build(two);
    expect(await first.service.learnFrom(two[1])).toBeNull();
    expect(first.store.create).not.toHaveBeenCalled();

    const three = [...two, incident({ id: 'c', message: 'O CAIXA Aqui pediu captcha na tentativa 9' })];
    const second = build(three);
    const reflex = await second.service.learnFrom(three[2]);
    expect(reflex?.signature).toBe(incidentSignature('robo', 'O CAIXA Aqui pediu captcha na tentativa 1'));
    expect(second.notifier.notifyAdminsAboutFailures).toHaveBeenCalledTimes(1);
    expect(second.service.shouldSkip({ kind: 'robo', message: 'O CAIXA Aqui pediu captcha na tentativa 4' })).toBe(true);
    expect(second.service.shouldSkip({ kind: 'robo', message: 'Outra falha' })).toBe(false);
  });

  it('resolvida não ensina reflexo, e reflexo existente não é recriado', async () => {
    const three = [incident({ id: 'a' }), incident({ id: 'b' }), incident({ id: 'c' })];
    const resolved = build(three);
    expect(await resolved.service.learnFrom(incident({ status: 'resolvida' }))).toBeNull();

    const existing = build(three, [
      { id: 'r1', signature: incidentSignature('robo', three[0].message), kind: 'robo', sampleTitle: 't', sampleMessage: 'm', action: 'ignorar', active: false, createdBy: 'automatico', createdAt: '2026-12-10T00:00:00Z', disabledAt: '2026-12-11T00:00:00Z' },
    ]);
    expect(await existing.service.learnFrom(three[0])).toBeNull();
    expect(existing.store.create).not.toHaveBeenCalled();
    await existing.service.refresh();
    // Desligado pelo escritório: volta a registrar.
    expect(existing.service.shouldSkip({ kind: 'robo', message: three[0].message })).toBe(false);
  });
});
