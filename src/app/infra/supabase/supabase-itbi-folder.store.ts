import { createClient, SupabaseClient } from '@supabase/supabase-js';
import type { ItbiCity, ItbiFolderState, ItbiFolderStore } from '../../domain/interfaces/itbi-folder-store.interface.js';

export class SupabaseItbiFolderStore implements ItbiFolderStore {
  private readonly client: SupabaseClient;

  constructor(config: { url?: string; serviceRoleKey?: string }) {
    if (!config.url || !config.serviceRoleKey) {
      throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for ITBI folders');
    }

    this.client = createClient(config.url, config.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async get(proposalId: string): Promise<ItbiFolderState> {
    const { data, error } = await this.client
      .from('proposal_itbi_folders')
      .select('data')
      .eq('proposal_id', proposalId)
      .maybeSingle();
    check(error);
    const state = (data?.data ?? {}) as Partial<ItbiFolderState>;
    return { readings: state.readings ?? {}, items: state.items ?? {} };
  }

  async save(proposalId: string, state: ItbiFolderState): Promise<void> {
    const { error } = await this.client
      .from('proposal_itbi_folders')
      .upsert({ proposal_id: proposalId, data: state, updated_at: new Date().toISOString() }, { onConflict: 'proposal_id' });
    check(error);
  }

  async getCity(city: string): Promise<ItbiCity | null> {
    const { data, error } = await this.client.from('itbi_cities').select('link, notes').eq('city', city).maybeSingle();
    check(error);
    return data ? { link: data.link ?? '', notes: data.notes ?? '' } : null;
  }

  async saveCity(city: string, value: ItbiCity, author: string): Promise<void> {
    const { error } = await this.client.from('itbi_cities').upsert(
      { city, link: value.link, notes: value.notes, updated_by_name: author, updated_at: new Date().toISOString() },
      { onConflict: 'city' },
    );
    check(error);
  }
}

function check(error: { message: string } | null): void {
  if (error) throw new Error(`Supabase (pasta do ITBI): ${error.message}`);
}
