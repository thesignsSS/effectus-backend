import { createClient, SupabaseClient } from '@supabase/supabase-js';
import type { IncidentReflex, IncidentReflexStore } from '../../domain/interfaces/incident-reflex-store.interface.js';

const TABLE = 'incident_reflexes';
const JOBS = 'system_jobs';

type Row = {
  id: string;
  signature: string;
  kind: IncidentReflex['kind'];
  sample_title: string;
  sample_message: string;
  action: 'ignorar';
  active: boolean;
  created_by: string;
  created_at: string;
  disabled_at: string | null;
};

const map = (row: Row): IncidentReflex => ({
  id: row.id,
  signature: row.signature,
  kind: row.kind,
  sampleTitle: row.sample_title,
  sampleMessage: row.sample_message,
  action: row.action,
  active: row.active,
  createdBy: row.created_by,
  createdAt: row.created_at,
  disabledAt: row.disabled_at,
});

export class SupabaseIncidentReflexStore implements IncidentReflexStore {
  private readonly client: SupabaseClient;

  constructor(config: { url?: string; serviceRoleKey?: string }) {
    if (!config.url || !config.serviceRoleKey) {
      throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for incident reflexes');
    }
    this.client = createClient(config.url, config.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async list(): Promise<IncidentReflex[]> {
    const { data, error } = await this.client.from(TABLE).select('*').order('created_at', { ascending: false });
    if (error) throw new Error(`Supabase incident_reflexes select failed: ${error.message}`);
    return ((data as Row[] | null) ?? []).map(map);
  }

  async create(
    input: Pick<IncidentReflex, 'signature' | 'kind' | 'sampleTitle' | 'sampleMessage' | 'createdBy'>,
  ): Promise<IncidentReflex> {
    const { data, error } = await this.client
      .from(TABLE)
      .upsert(
        {
          signature: input.signature,
          kind: input.kind,
          sample_title: input.sampleTitle,
          sample_message: input.sampleMessage,
          created_by: input.createdBy,
        },
        { onConflict: 'signature', ignoreDuplicates: false },
      )
      .select('*')
      .single();
    if (error) throw new Error(`Supabase incident_reflexes insert failed: ${error.message}`);
    return map(data as Row);
  }

  async setActive(id: string, active: boolean): Promise<IncidentReflex> {
    const { data, error } = await this.client
      .from(TABLE)
      .update({ active, disabled_at: active ? null : new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) throw new Error(`Supabase incident_reflexes update failed: ${error.message}`);
    if (!data) throw new Error('Reflexo não encontrado');
    return map(data as Row);
  }

  async getLastRun(key: string): Promise<string | null> {
    const { data, error } = await this.client.from(JOBS).select('last_run_at').eq('key', key).maybeSingle();
    if (error) throw new Error(`Supabase system_jobs select failed: ${error.message}`);
    return (data as { last_run_at: string } | null)?.last_run_at ?? null;
  }

  async setLastRun(key: string, at: string): Promise<void> {
    const { error } = await this.client.from(JOBS).upsert({ key, last_run_at: at }, { onConflict: 'key' });
    if (error) throw new Error(`Supabase system_jobs upsert failed: ${error.message}`);
  }
}
