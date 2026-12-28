import { createClient, SupabaseClient } from '@supabase/supabase-js';

/** Lê a estrutura do banco (nomes, nunca dados) pela função conferir_banco(). */
export class SupabaseDatabaseStructureReader {
  private readonly client: SupabaseClient;

  constructor(config: { url?: string; serviceRoleKey?: string }) {
    if (!config.url || !config.serviceRoleKey) {
      throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for the database check');
    }

    this.client = createClient(config.url, config.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async read(): Promise<string[]> {
    const { data, error } = await this.client.rpc('conferir_banco');
    if (error) throw new Error(error.message);
    if (!Array.isArray(data) || data.length === 0) throw new Error('a conferência do banco voltou vazia');
    return data.map(String);
  }
}
