import { createClient, SupabaseClient } from '@supabase/supabase-js';
import {
  IncidentOccurrence,
  IncidentSuggestion,
  IncidentPatch,
  IncidentRecordOutcome,
  IncidentStatus,
  IncidentStore,
  SystemIncident,
} from '../../domain/interfaces/incident-store.interface.js';

const TABLE = 'system_incidents';

type Row = {
  id: string;
  fingerprint: string;
  last_event_key: string | null;
  kind: SystemIncident['kind'];
  proposal_id: string | null;
  title: string;
  message: string;
  evidence: Record<string, unknown> | null;
  status: IncidentStatus;
  occurrences: number;
  first_seen_at: string;
  last_seen_at: string;
  diagnosis: string | null;
  pr_url: string | null;
  suggestion?: IncidentSuggestion | null;
  resolved_at: string | null;
  resolved_by: string | null;
};

const map = (row: Row): SystemIncident => ({
  id: row.id,
  fingerprint: row.fingerprint,
  kind: row.kind,
  proposalId: row.proposal_id,
  title: row.title,
  message: row.message,
  evidence: row.evidence ?? {},
  status: row.status,
  occurrences: row.occurrences,
  firstSeenAt: row.first_seen_at,
  lastSeenAt: row.last_seen_at,
  diagnosis: row.diagnosis,
  prUrl: row.pr_url,
  suggestion: row.suggestion ?? null,
  resolvedAt: row.resolved_at,
  resolvedBy: row.resolved_by,
});

export class SupabaseIncidentStore implements IncidentStore {
  private readonly client: SupabaseClient;

  constructor(config: { url?: string; serviceRoleKey?: string }) {
    if (!config.url || !config.serviceRoleKey) {
      throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for system incidents');
    }

    this.client = createClient(config.url, config.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async record(occurrence: IncidentOccurrence): Promise<{ incident: SystemIncident; outcome: IncidentRecordOutcome }> {
    const existing = await this.getByFingerprint(occurrence.fingerprint);
    const now = new Date().toISOString();

    if (!existing) {
      const { data, error } = await this.client
        .from(TABLE)
        .insert({
          fingerprint: occurrence.fingerprint,
          last_event_key: occurrence.eventKey,
          kind: occurrence.kind,
          proposal_id: occurrence.proposalId,
          title: occurrence.title,
          message: occurrence.message,
          evidence: occurrence.evidence,
        })
        .select('*')
        .single();

      if (error) {
        // Outra instância registrou ao mesmo tempo (fingerprint único): trata como já registrada.
        const raced = await this.getByFingerprint(occurrence.fingerprint);
        if (raced) return { incident: map(raced), outcome: 'unchanged' };
        throw new Error(`Supabase system_incidents insert failed: ${error.message}`);
      }

      return { incident: map(data as Row), outcome: 'created' };
    }

    if (existing.last_event_key === occurrence.eventKey) {
      return { incident: map(existing), outcome: 'unchanged' };
    }

    // Resolvida e voltou: reabre. Ignorada continua ignorada (só soma).
    const reopen = existing.status === 'resolvida';
    const { data, error } = await this.client
      .from(TABLE)
      .update({
        last_event_key: occurrence.eventKey,
        title: occurrence.title,
        message: occurrence.message,
        evidence: occurrence.evidence,
        occurrences: existing.occurrences + 1,
        last_seen_at: now,
        updated_at: now,
        ...(reopen ? { status: 'nova', resolved_at: null, resolved_by: null } : {}),
      })
      .eq('id', existing.id)
      .select('*')
      .single();

    if (error) {
      throw new Error(`Supabase system_incidents update failed: ${error.message}`);
    }

    return { incident: map(data as Row), outcome: reopen ? 'reopened' : 'counted' };
  }

  async list(filter: { statuses?: IncidentStatus[]; limit: number }): Promise<SystemIncident[]> {
    let query = this.client.from(TABLE).select('*').order('last_seen_at', { ascending: false }).limit(filter.limit);

    if (filter.statuses?.length) {
      query = query.in('status', filter.statuses);
    }

    const { data, error } = await query;

    if (error) {
      throw new Error(`Supabase system_incidents select failed: ${error.message}`);
    }

    return ((data as Row[] | null) ?? []).map(map);
  }

  async update(id: string, patch: IncidentPatch): Promise<SystemIncident> {
    const now = new Date().toISOString();
    const row: Record<string, unknown> = { updated_at: now };

    if (patch.status !== undefined) {
      row.status = patch.status;
      const closed = patch.status === 'resolvida' || patch.status === 'ignorada';
      row.resolved_at = closed ? now : null;
      row.resolved_by = closed ? (patch.resolvedBy ?? null) : null;
    }
    if (patch.diagnosis !== undefined) row.diagnosis = patch.diagnosis;
    if (patch.prUrl !== undefined) row.pr_url = patch.prUrl;
    if (patch.suggestion !== undefined) row.suggestion = patch.suggestion;

    const { data, error } = await this.client.from(TABLE).update(row).eq('id', id).select('*').maybeSingle();

    if (error) {
      throw new Error(`Supabase system_incidents update failed: ${error.message}`);
    }
    if (!data) {
      throw new Error('Falha não encontrada');
    }

    return map(data as Row);
  }

  async getById(id: string): Promise<SystemIncident | null> {
    const { data, error } = await this.client.from(TABLE).select('*').eq('id', id).maybeSingle();

    if (error) {
      throw new Error(`Supabase system_incidents select failed: ${error.message}`);
    }

    return data ? map(data as Row) : null;
  }

  private async getByFingerprint(fingerprint: string): Promise<Row | null> {
    const { data, error } = await this.client.from(TABLE).select('*').eq('fingerprint', fingerprint).maybeSingle();

    if (error) {
      throw new Error(`Supabase system_incidents select failed: ${error.message}`);
    }

    return (data as Row | null) ?? null;
  }
}
