import { createClient, SupabaseClient } from '@supabase/supabase-js';

/**
 * Movimento do escritório, para o papo dos agentes na copa (sala dos agentes).
 * Só números e primeiros nomes; guardado por um minuto para não pesar no banco.
 */
export interface OfficeStats {
  proposalsByStatus: Record<string, number>;
  proposalsToday: number;
  proposalsThisMonth: number;
  engineeringByStatus: Record<string, number>;
  engineeringToday: number;
  topBrokersThisMonth: Array<{ name: string; count: number }>;
  latestClients: string[];
  latestCities: string[];
}

const CACHE_MS = 60_000;

export class SupabaseOfficeStatsStore {
  private readonly client: SupabaseClient;
  private cache: { at: number; value: OfficeStats } | null = null;

  constructor(config: { url?: string; serviceRoleKey?: string }) {
    if (!config.url || !config.serviceRoleKey) {
      throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for office stats');
    }

    this.client = createClient(config.url, config.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async get(now = new Date()): Promise<OfficeStats> {
    if (this.cache && now.getTime() - this.cache.at < CACHE_MS) {
      return this.cache.value;
    }

    const [proposals, engineering] = await Promise.all([
      this.client
        .from('proposals')
        .select('status, created_at, broker_name, client_name, property_city')
        .order('created_at', { ascending: false })
        .limit(2000),
      this.client
        .from('engineering_requests')
        .select('status, created_at')
        .order('created_at', { ascending: false })
        .limit(1000),
    ]);

    if (proposals.error) {
      throw new Error(`Supabase office stats (proposals) failed: ${proposals.error.message}`);
    }
    if (engineering.error) {
      throw new Error(`Supabase office stats (engineering) failed: ${engineering.error.message}`);
    }

    const value = summarizeOffice(
      (proposals.data ?? []) as ProposalRow[],
      (engineering.data ?? []) as EngineeringRow[],
      now,
    );
    this.cache = { at: now.getTime(), value };
    return value;
  }
}

type ProposalRow = {
  status: string | null;
  created_at: string;
  broker_name: string | null;
  client_name: string | null;
  property_city: string | null;
};

type EngineeringRow = { status: string | null; created_at: string };

function firstName(name: string | null | undefined): string | null {
  const first = name?.trim().split(/\s+/)[0];
  if (!first) return null;
  return first[0].toUpperCase() + first.slice(1).toLowerCase();
}

function titleCase(text: string): string {
  return text
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(' ');
}

/** Dia no fuso de Fortaleza (UTC-3), para "hoje" bater com o escritório. */
function localDay(date: Date): string {
  return new Date(date.getTime() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function summarizeOffice(
  proposals: ProposalRow[],
  engineering: EngineeringRow[],
  now: Date,
): OfficeStats {
  const today = localDay(now);
  const month = today.slice(0, 7);
  const proposalsByStatus: Record<string, number> = {};
  const brokers = new Map<string, number>();
  let proposalsToday = 0;
  let proposalsThisMonth = 0;

  for (const row of proposals) {
    const status = row.status ?? 'em_analise';
    proposalsByStatus[status] = (proposalsByStatus[status] ?? 0) + 1;
    const day = localDay(new Date(row.created_at));
    if (day === today) proposalsToday += 1;
    if (day.startsWith(month)) {
      proposalsThisMonth += 1;
      const broker = firstName(row.broker_name);
      if (broker) brokers.set(broker, (brokers.get(broker) ?? 0) + 1);
    }
  }

  const engineeringByStatus: Record<string, number> = {};
  let engineeringToday = 0;
  for (const row of engineering) {
    const status = row.status ?? 'solicitar_engenharia';
    engineeringByStatus[status] = (engineeringByStatus[status] ?? 0) + 1;
    if (localDay(new Date(row.created_at)) === today) engineeringToday += 1;
  }

  const unique = (items: Array<string | null>, limit: number) =>
    [...new Set(items.filter((item): item is string => Boolean(item)))].slice(0, limit);

  return {
    proposalsByStatus,
    proposalsToday,
    proposalsThisMonth,
    engineeringByStatus,
    engineeringToday,
    topBrokersThisMonth: [...brokers.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name, count]) => ({ name, count })),
    latestClients: unique(proposals.slice(0, 30).map((row) => firstName(row.client_name)), 8),
    latestCities: unique(
      proposals.slice(0, 60).map((row) => (row.property_city?.trim() ? titleCase(row.property_city) : null)),
      6,
    ),
  };
}
