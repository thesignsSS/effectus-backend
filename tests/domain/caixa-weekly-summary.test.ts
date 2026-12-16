import { describe, expect, it } from 'vitest';
import { buildCaixaWeeklySummary, normalizeReason, reasonsOf } from '../../src/app/domain/constants/caixa-weekly-summary.js';
import type { CaixaRegistrationJob } from '../../src/app/domain/interfaces/caixa-registration-store.interface.js';

const NOW = new Date('2026-12-16T12:00:00Z');
const SINCE = new Date('2026-12-09T12:00:00Z');

function job(partial: Partial<CaixaRegistrationJob>): CaixaRegistrationJob {
  return {
    id: Math.random().toString(36),
    proposalId: 'p',
    clientCpf: '',
    clientName: '',
    registrationData: {},
    missingFields: [],
    people: [],
    currentPerson: 0,
    principalResultMessage: null,
    status: 'needs_review',
    resultMessage: null,
    updatedAt: NOW.toISOString(),
    ...partial,
  } as CaixaRegistrationJob;
}

describe('resumo da semana do cadastro CAIXA', () => {
  it('junta casos iguais tirando números e valores entre aspas', () => {
    expect(normalizeReason('o CEP 60873-640 não existe "RUA B" 12.')).toBe('o CEP # não existe "…" #');
  });

  it('cada problema do robô e cada campo que falta é um motivo', () => {
    expect(
      reasonsOf({
        status: 'needs_review',
        missingFields: [],
        resultMessage: 'Não concluí o cadastro porque: a Caixa não aceitou o CEP 60000-000; Ocupação "X" fora da lista.',
      }),
    ).toEqual(['a Caixa não aceitou o CEP #', 'Ocupação "…" fora da lista']);
    expect(reasonsOf({ status: 'missing_data', missingFields: ['CEP', 'Nome da Mãe'], resultMessage: null })).toEqual([
      'Faltam dados: CEP',
      'Faltam dados: Nome da Mãe',
    ]);
    expect(reasonsOf({ status: 'failed', missingFields: [], resultMessage: 'A sessão do CAIXA Aqui caiu durante o cadastro. Tente de novo.' })).toEqual([
      'A sessão do CAIXA Aqui caiu durante o cadastro',
    ]);
  });

  it('conta por status e ordena os motivos mais comuns', () => {
    const summary = buildCaixaWeeklySummary(
      [
        job({ proposalId: 'a', resultMessage: 'Não concluí o cadastro porque: CEP 1 recusado; CEP 2 recusado.' }),
        job({ proposalId: 'b', resultMessage: 'Não concluí o cadastro porque: CEP 3 recusado.' }),
        job({ proposalId: 'c', status: 'missing_data', missingFields: ['Nome da Mãe'] }),
        job({ proposalId: 'd', status: 'completed', resultMessage: 'Cadastro concluído.' }),
        job({ proposalId: 'e', updatedAt: '2026-12-01T00:00:00Z', resultMessage: 'antigo' }),
        job({
          proposalId: 'f',
          status: 'completed',
          caixaConsult: { status: 'done', snapshot: { stoppedReason: 'a Caixa não deixou avançar' } } as never,
        }),
      ],
      SINCE,
    );

    expect(summary.total).toBe(5);
    expect(summary.byStatus).toEqual([
      { status: 'needs_review', count: 2 },
      { status: 'completed', count: 2 },
      { status: 'missing_data', count: 1 },
    ]);
    expect(summary.reasons[0]).toEqual({ reason: 'CEP # recusado', count: 2, proposalIds: ['a', 'b'] });
    expect(summary.reasons[1]).toEqual({ reason: 'Faltam dados: Nome da Mãe', count: 1, proposalIds: ['c'] });
    expect(summary.consults).toEqual({ total: 1, stoppedEarly: 1 });
  });
});
