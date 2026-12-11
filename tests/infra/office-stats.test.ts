import { describe, expect, it } from 'vitest';
import { summarizeOffice } from '../../src/app/infra/supabase/supabase-office-stats.store.js';

describe('movimento do escritório para o papo da copa', () => {
  const now = new Date('2026-12-11T18:00:00Z'); // 15h em Fortaleza

  it('conta propostas por etapa, de hoje, do mês e o ranking dos corretores', () => {
    const stats = summarizeOffice(
      [
        { status: 'em_analise', created_at: '2026-12-11T13:00:00Z', broker_name: 'FLAVIO SOUZA', client_name: 'carla maria', property_city: 'FORTALEZA' },
        { status: 'em_analise', created_at: '2026-12-10T13:00:00Z', broker_name: 'Flavio Souza', client_name: 'Jeanny Alves', property_city: 'caucaia' },
        { status: 'pendente', created_at: '2026-12-02T13:00:00Z', broker_name: 'Ana Caroline', client_name: 'Italo', property_city: null },
        { status: 'aprovado', created_at: '2026-11-20T13:00:00Z', broker_name: 'Ana Caroline', client_name: 'Carla', property_city: 'Fortaleza' },
        // 01h do dia 11 em UTC ainda é dia 10 em Fortaleza
        { status: null, created_at: '2026-12-11T01:00:00Z', broker_name: null, client_name: null, property_city: null },
      ],
      [
        { status: 'boleto_enviado', created_at: '2026-12-11T12:00:00Z' },
        { status: 'boleto_enviado', created_at: '2026-12-01T12:00:00Z' },
        { status: 'pendencia', created_at: '2026-11-01T12:00:00Z' },
      ],
      now,
    );

    expect(stats.proposalsByStatus).toEqual({ em_analise: 3, pendente: 1, aprovado: 1 });
    expect(stats.proposalsToday).toBe(1);
    expect(stats.proposalsThisMonth).toBe(4);
    expect(stats.topBrokersThisMonth).toEqual([
      { name: 'Flavio', count: 2 },
      { name: 'Ana', count: 1 },
    ]);
    expect(stats.engineeringByStatus).toEqual({ boleto_enviado: 2, pendencia: 1 });
    expect(stats.engineeringToday).toBe(1);
    expect(stats.latestClients).toEqual(['Carla', 'Jeanny', 'Italo']);
    expect(stats.latestCities).toEqual(['Fortaleza', 'Caucaia']);
  });
});
