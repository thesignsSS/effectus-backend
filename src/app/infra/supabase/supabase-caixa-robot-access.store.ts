import { createClient, SupabaseClient } from '@supabase/supabase-js';
import type {
  CaixaRobotAccessRecord,
  CaixaRobotAccessStore,
} from '../../domain/interfaces/caixa-robot-access-store.interface.js';

const TABLE = 'caixa_robot_access';
const COLUMNS = 'id, name, key_hash, revoked_at';
type Row = { id: string; name: string; key_hash: string | null; revoked_at: string | null };

const toRecord = (row: Row): CaixaRobotAccessRecord => ({
  id: row.id,
  name: row.name,
  keyHash: row.key_hash,
  revoked: row.revoked_at !== null,
});

export class SupabaseCaixaRobotAccessStore implements CaixaRobotAccessStore {
  private readonly client: SupabaseClient;

  constructor(config: { url?: string; serviceRoleKey?: string }) {
    if (!config.url || !config.serviceRoleKey) {
      throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for the robot access');
    }
    this.client = createClient(config.url, config.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async list(): Promise<CaixaRobotAccessRecord[]> {
    const { data, error } = await this.client.from(TABLE).select(COLUMNS).not('key_hash', 'is', null);
    if (error) throw new Error(`Supabase ${TABLE} list failed: ${error.message}`);
    return ((data as Row[] | null) ?? []).map(toRecord);
  }

  async create(input: { name: string; codeHash: string; codeExpiresAt: string; createdBy: string }): Promise<void> {
    const { error } = await this.client.from(TABLE).insert({
      name: input.name,
      code_hash: input.codeHash,
      code_expires_at: input.codeExpiresAt,
      created_by: input.createdBy,
    });
    if (error) throw new Error(`Supabase ${TABLE} create failed: ${error.message}`);
  }

  async redeem(input: { codeHash: string; keyHash: string; now: string }): Promise<CaixaRobotAccessRecord | null> {
    // As condições vão no próprio update: dois pedidos juntos não usam o mesmo código.
    const { data, error } = await this.client
      .from(TABLE)
      .update({ key_hash: input.keyHash, installed_at: input.now })
      .eq('code_hash', input.codeHash)
      .is('key_hash', null)
      .is('revoked_at', null)
      .gt('code_expires_at', input.now)
      .select(COLUMNS)
      .maybeSingle();
    if (error) throw new Error(`Supabase ${TABLE} redeem failed: ${error.message}`);
    return data ? toRecord(data as Row) : null;
  }

  async revoke(id: string, now: string): Promise<void> {
    const { error } = await this.client.from(TABLE).update({ revoked_at: now }).eq('id', id);
    if (error) throw new Error(`Supabase ${TABLE} revoke failed: ${error.message}`);
  }

  async revokePending(name: string, now: string): Promise<void> {
    const { error } = await this.client
      .from(TABLE)
      .update({ revoked_at: now })
      .eq('name', name)
      .is('key_hash', null)
      .is('revoked_at', null);
    if (error) throw new Error(`Supabase ${TABLE} revoke pending failed: ${error.message}`);
  }
}
