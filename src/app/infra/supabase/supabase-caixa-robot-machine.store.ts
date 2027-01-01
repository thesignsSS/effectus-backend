import { createClient, SupabaseClient } from '@supabase/supabase-js';
import type {
  CaixaRobotMachineRecord,
  CaixaRobotMachineStore,
} from '../../domain/interfaces/caixa-robot-machine-store.interface.js';

const TABLE = 'caixa_robot_machines';
type Row = { id: string; name: string; selected: boolean; last_seen_at: string };

export class SupabaseCaixaRobotMachineStore implements CaixaRobotMachineStore {
  private readonly client: SupabaseClient;

  constructor(config: { url?: string; serviceRoleKey?: string }) {
    if (!config.url || !config.serviceRoleKey) {
      throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for the robot machines');
    }
    this.client = createClient(config.url, config.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async list(): Promise<CaixaRobotMachineRecord[]> {
    const { data, error } = await this.client.from(TABLE).select('id, name, selected, last_seen_at');
    if (error) throw new Error(`Supabase ${TABLE} list failed: ${error.message}`);
    return ((data as Row[] | null) ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      selected: row.selected,
      lastSeenAt: row.last_seen_at,
    }));
  }

  async save(machine: { id: string; name: string; lastSeenAt: string }): Promise<void> {
    const { error } = await this.client
      .from(TABLE)
      .upsert({ id: machine.id, name: machine.name, last_seen_at: machine.lastSeenAt }, { onConflict: 'id' });
    if (error) throw new Error(`Supabase ${TABLE} save failed: ${error.message}`);
  }

  async select(id: string): Promise<void> {
    // Primeiro tira a escolha dos outros: o banco só aceita um escolhido.
    const cleared = await this.client.from(TABLE).update({ selected: false }).eq('selected', true).neq('id', id);
    if (cleared.error) throw new Error(`Supabase ${TABLE} unselect failed: ${cleared.error.message}`);
    const { error } = await this.client.from(TABLE).update({ selected: true }).eq('id', id);
    if (error) throw new Error(`Supabase ${TABLE} select failed: ${error.message}`);
  }

  async remove(id: string): Promise<void> {
    const { error } = await this.client.from(TABLE).delete().eq('id', id);
    if (error) throw new Error(`Supabase ${TABLE} remove failed: ${error.message}`);
  }
}
