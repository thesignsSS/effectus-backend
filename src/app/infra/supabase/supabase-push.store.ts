import { createClient, SupabaseClient } from '@supabase/supabase-js';
import type { PushServerKey, PushStore, PushSubscriptionRecord } from '../../domain/interfaces/push-store.interface.js';

type SubscriptionRow = { endpoint: string; user_id: string; p256dh: string; auth: string };

export class SupabasePushStore implements PushStore {
  private readonly client: SupabaseClient;

  constructor(config: { url?: string; serviceRoleKey?: string }) {
    if (!config.url || !config.serviceRoleKey) {
      throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for push notices');
    }
    this.client = createClient(config.url, config.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async loadOrCreateKey(create: () => PushServerKey): Promise<PushServerKey> {
    const existing = await this.readKey();
    if (existing) return existing;
    const key = create();
    // Dois pedidos ao mesmo tempo: vale a primeira gravada, por isso lê de novo.
    const { error } = await this.client
      .from('push_server_key')
      .upsert({ id: 1, public_key: key.publicKey, private_key: key.privateKey }, { onConflict: 'id', ignoreDuplicates: true });
    if (error) throw new Error(`Supabase push key create failed: ${error.message}`);
    const saved = await this.readKey();
    if (!saved) throw new Error('Supabase push key was not saved');
    return saved;
  }

  async save(subscription: PushSubscriptionRecord): Promise<void> {
    const { error } = await this.client.from('push_subscriptions').upsert(
      {
        endpoint: subscription.endpoint,
        user_id: subscription.userId,
        p256dh: subscription.p256dh,
        auth: subscription.auth,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'endpoint' },
    );
    if (error) throw new Error(`Supabase push subscription save failed: ${error.message}`);
  }

  async listByUsers(userIds: string[]): Promise<PushSubscriptionRecord[]> {
    if (userIds.length === 0) return [];
    const { data, error } = await this.client
      .from('push_subscriptions')
      .select('endpoint, user_id, p256dh, auth')
      .in('user_id', userIds);
    if (error) throw new Error(`Supabase push subscriptions list failed: ${error.message}`);
    return ((data as SubscriptionRow[] | null) ?? []).map((row) => ({
      endpoint: row.endpoint,
      userId: row.user_id,
      p256dh: row.p256dh,
      auth: row.auth,
    }));
  }

  async remove(endpoint: string, userId?: string): Promise<void> {
    const query = this.client.from('push_subscriptions').delete().eq('endpoint', endpoint);
    const { error } = await (userId ? query.eq('user_id', userId) : query);
    if (error) throw new Error(`Supabase push subscription delete failed: ${error.message}`);
  }

  private async readKey(): Promise<PushServerKey | null> {
    const { data, error } = await this.client
      .from('push_server_key')
      .select('public_key, private_key')
      .eq('id', 1)
      .maybeSingle<{ public_key: string; private_key: string }>();
    if (error) throw new Error(`Supabase push key read failed: ${error.message}`);
    return data ? { publicKey: data.public_key, privateKey: data.private_key } : null;
  }
}
