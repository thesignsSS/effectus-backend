import { describe, expect, it, vi } from 'vitest';
import type { SystemIncident } from '../../src/app/domain/interfaces/incident-store.interface.js';
import {
  IncidentWeeklyReportService,
  mondayEight,
  securityLine,
  weeklyLine,
} from '../../src/app/services/incident-weekly-report.service.js';

const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

const incident = (patch: Partial<SystemIncident>): SystemIncident => ({
  id: 'i',
  fingerprint: 'f',
  kind: 'robo',
  proposalId: null,
  title: 'Falha de teste',
  message: 'm',
  evidence: {},
  status: 'nova',
  occurrences: 1,
  firstSeenAt: '2026-12-20T10:00:00Z',
  lastSeenAt: '2026-12-20T10:00:00Z',
  diagnosis: null,
  prUrl: null,
  suggestion: null,
  resolvedAt: null,
  resolvedBy: null,
  ...patch,
});

// Segunda-feira 21/12/2026, 9h em Fortaleza (12h UTC).
const MONDAY_NINE = new Date('2026-12-21T12:00:00Z');

function build(now: Date, lastRun: string | null, items: SystemIncident[]) {
  const reflexes = {
    list: vi.fn(async () => []),
    getLastRun: vi.fn(async () => lastRun),
    setLastRun: vi.fn(async () => undefined),
  };
  const notifier = { notifyAdminsAboutFailures: vi.fn(async () => undefined) };
  const service = new IncidentWeeklyReportService({ list: async () => items }, reflexes, notifier, logger, () => now);
  return { service, reflexes, notifier };
}

describe('relatório semanal das falhas (fase 4)', () => {
  it('segunda 8h de Fortaleza da semana', () => {
    expect(mondayEight(MONDAY_NINE).toISOString()).toBe('2026-12-21T11:00:00.000Z');
    // Domingo à noite em Fortaleza ainda é a semana anterior.
    expect(mondayEight(new Date('2026-12-21T02:00:00Z')).toISOString()).toBe('2026-12-14T11:00:00.000Z');
  });

  it('resume a semana', async () => {
    const { service } = build(MONDAY_NINE, null, [
      incident({ id: 'a', kind: 'robo', occurrences: 4 }),
      incident({ id: 'b', kind: 'fila', status: 'resolvida', resolvedAt: '2026-12-20T12:00:00Z' }),
      incident({ id: 'c', kind: 'robo', status: 'correcao_proposta', prUrl: 'https://github.com/org/repo/pull/9' }),
      incident({ id: 'd', lastSeenAt: '2026-12-01T10:00:00Z', firstSeenAt: '2026-12-01T10:00:00Z' }),
    ]);
    const report = await service.build(7);
    expect(report.seen).toBe(3);
    expect(report.byKind).toEqual({ robo: 2, fila: 1 });
    expect(report.resolved).toBe(1);
    expect(report.openNow).toBe(3);
    expect(report.waitingApproval).toBe(1);
    expect(report.prs).toHaveLength(1);
    expect(report.topRepeated.map((item) => item.id)).toEqual(['a']);
    expect(weeklyLine(report)).toBe('Semana: 3 falha(s), 1 resolvida(s), 3 aberta(s), 1 p/ aprovar.');
    expect(weeklyLine(report).length).toBeLessThanOrEqual(80);
  });

  it('manda uma vez por semana, só depois das 8h de segunda', async () => {
    const before = build(new Date('2026-12-21T10:30:00Z'), null, []);
    expect(await before.service.maybeSend()).toBe(false);

    const due = build(MONDAY_NINE, '2026-12-14T11:05:00Z', []);
    expect(await due.service.maybeSend()).toBe(true);
    expect(due.notifier.notifyAdminsAboutFailures).toHaveBeenCalledWith({
      title: 'Falhas: relatório da semana',
      message: 'Nenhuma falha na semana. Tudo em dia.',
    });
    expect(due.notifier.notifyAdminsAboutFailures).toHaveBeenCalledWith({
      title: 'Segurança: relatório da semana',
      message: 'Segurança: nenhum alerta aberto.',
    });

    const already = build(MONDAY_NINE, '2026-12-21T11:10:00Z', []);
    expect(await already.service.maybeSend()).toBe(false);
  });
});

describe('bloco de segurança do relatório (agente de segurança, fase 3)', () => {
  it('separa os alertas de segurança das falhas e junta os números do servidor', async () => {
    const { service } = build(MONDAY_NINE, null, [
      incident({ id: 'a', kind: 'robo' }),
      incident({ id: 's1', kind: 'seguranca', title: 'Segurança — bibliotecas' }),
      incident({ id: 's2', kind: 'seguranca', status: 'resolvida', resolvedAt: '2026-12-20T12:00:00Z' }),
      incident({
        id: 's3',
        kind: 'seguranca',
        status: 'investigada',
        firstSeenAt: '2026-12-01T10:00:00Z',
        lastSeenAt: '2026-12-01T10:00:00Z',
      }),
    ]);
    service.setSecuritySnapshot(() => ({
      since: '2026-12-18T10:00:00Z',
      logins: { ok: 50, invalid: 2, mismatch: 1, none: 10 },
      blockedTotal: 1,
      blockedNow: 0,
      refusedOrigins: 2,
      lastAgentAt: '2026-12-21T10:00:00Z',
    }));
    const report = await service.build(7);
    expect(report.seen).toBe(1);
    expect(report.byKind).toEqual({ robo: 1 });
    expect(report.openNow).toBe(1);
    expect(report.security.seen).toBe(2);
    expect(report.security.fresh).toBe(2);
    expect(report.security.resolved).toBe(1);
    expect(report.security.openNow).toBe(2);
    expect(report.security.open.map((item) => item.id)).toEqual(['s1', 's3']);
    expect(report.security.server?.blockedTotal).toBe(1);
    expect(securityLine(report.security)).toBe(
      'Segurança: 2 alerta(s) aberto(s), 2 novo(s), 3 login(s) recusado(s), 1 IP(s) bloqueado(s).',
    );
  });

  it('servidor sem números não derruba o relatório', async () => {
    const { service } = build(MONDAY_NINE, null, []);
    service.setSecuritySnapshot(() => {
      throw new Error('sem dados');
    });
    const report = await service.build(7);
    expect(report.security.server).toBeNull();
    expect(securityLine(report.security)).toBe('Segurança: nenhum alerta aberto.');
  });
});
