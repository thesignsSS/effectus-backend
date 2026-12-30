import { afterEach, expect, it, vi } from 'vitest';
import { SupabaseProposalStore } from '../../src/app/infra/supabase/supabase-proposal.store.js';

const ANA = '11111111-1111-4111-8111-111111111111';
const row = (id: string, status: string, pending_reason: string | null) => ({
  id, proposal_number: 1, broker_user_id: ANA, status, broker_name: 'ANA TESTE', client_name: 'MARIA TESTE',
  property_type: 'Novo', created_at: '2026-12-01T00:00:00Z', pending_reason,
});

afterEach(() => vi.unstubAllGlobals());

it('a lista traz o motivo só das propostas pendentes', async () => {
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const rows = url.pathname.endsWith('/proposals')
      ? [row('a', 'pendente', 'Falta o RG'), row('b', 'em_analise', 'motivo antigo'), row('c', 'pendente', null)]
      : [];
    const body = url.pathname.endsWith('/profiles') && url.searchParams.get('select')?.includes('role')
      ? { role: 'broker', full_name: 'ANA TESTE' }
      : rows;
    return new Response(JSON.stringify(body), {
      headers: { 'content-type': 'application/json', 'content-range': `0-${rows.length}/${rows.length}` },
    });
  });
  const store = new SupabaseProposalStore({ url: 'http://supabase.test', serviceRoleKey: 'teste' } as never);
  const { items } = await store.listByBroker({ brokerUserId: ANA, page: 1, pageSize: 10 });
  expect(items.map((item) => item.pendingReason)).toEqual(['Falta o RG', '', '']);
});
