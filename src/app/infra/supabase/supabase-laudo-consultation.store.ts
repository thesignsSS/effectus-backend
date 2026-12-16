import { createClient, SupabaseClient } from '@supabase/supabase-js';
import {
  LaudoAttachment,
  LaudoComment,
  LaudoConsultation,
  LaudoConsultationPatch,
  LaudoConsultationStore,
  LaudoResult,
  SiopiCartorio,
  SiopiCartorioStore,
} from '../../domain/interfaces/laudo-consultation-store.interface.js';

const TABLE = 'laudo_consultations';

type Row = {
  id: string;
  matricula: string;
  cartorio: string;
  uf?: string | null;
  municipio?: string | null;
  cartorio_nome?: string | null;
  referencia: string | null;
  status: LaudoConsultation['status'];
  result_message: string | null;
  result: LaudoResult | null;
  comments: LaudoComment[] | null;
  attachments: LaudoAttachment[] | null;
  attempts: number;
  requested_by: string | null;
  requested_by_name: string | null;
  claimed_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
};

const PATCH_COLUMNS: Array<[keyof LaudoConsultationPatch, keyof Row]> = [
  ['status', 'status'],
  ['resultMessage', 'result_message'],
  ['result', 'result'],
  ['comments', 'comments'],
  ['attachments', 'attachments'],
  ['attempts', 'attempts'],
  ['claimedAt', 'claimed_at'],
  ['finishedAt', 'finished_at'],
];

export class SupabaseLaudoConsultationStore implements LaudoConsultationStore {
  private readonly client: SupabaseClient;

  constructor(config: { url?: string; serviceRoleKey?: string }) {
    if (!config.url || !config.serviceRoleKey) {
      throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for laudo consultations');
    }

    this.client = createClient(config.url, config.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async create(input: {
    matricula: string;
    cartorio: string;
    uf: string | null;
    municipio: string | null;
    cartorioNome: string | null;
    referencia: string | null;
    requestedBy: string;
    requestedByName: string;
  }): Promise<LaudoConsultation> {
    const { data, error } = await this.client
      .from(TABLE)
      .insert({
        matricula: input.matricula,
        cartorio: input.cartorio,
        uf: input.uf,
        municipio: input.municipio,
        cartorio_nome: input.cartorioNome,
        referencia: input.referencia,
        requested_by: input.requestedBy,
        requested_by_name: input.requestedByName,
        status: 'queued',
      })
      .select('*')
      .single();

    if (error) {
      throw new Error(`Supabase laudo_consultations insert failed: ${error.message}`);
    }

    return mapRow(data as Row);
  }

  async getById(id: string): Promise<LaudoConsultation | null> {
    const { data, error } = await this.client.from(TABLE).select('*').eq('id', id).maybeSingle();

    if (error) {
      throw new Error(`Supabase laudo_consultations select failed: ${error.message}`);
    }

    return data ? mapRow(data as Row) : null;
  }

  async list(limit: number, requestedBy?: string): Promise<LaudoConsultation[]> {
    let query = this.client.from(TABLE).select('*');

    if (requestedBy) {
      query = query.eq('requested_by', requestedBy);
    }

    const { data, error } = await query.order('created_at', { ascending: false }).limit(limit);

    if (error) {
      throw new Error(`Supabase laudo_consultations list failed: ${error.message}`);
    }

    return (data as Row[]).map(mapRow);
  }

  async update(id: string, patch: LaudoConsultationPatch): Promise<LaudoConsultation> {
    const row: Record<string, unknown> = { updated_at: new Date().toISOString() };

    for (const [key, column] of PATCH_COLUMNS) {
      if (patch[key] !== undefined) {
        row[column] = patch[key];
      }
    }

    const { data, error } = await this.client.from(TABLE).update(row).eq('id', id).select('*').single();

    if (error) {
      throw new Error(`Supabase laudo_consultations update failed: ${error.message}`);
    }

    return mapRow(data as Row);
  }

  async claimNext(): Promise<LaudoConsultation | null> {
    // Duas tentativas: se outro processo pegar o mesmo pedido entre a leitura e a
    // gravação, o filtro por status faz a gravação não achar a linha.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const { data, error } = await this.client
        .from(TABLE)
        .select('*')
        .eq('status', 'queued')
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();

      if (error) {
        throw new Error(`Supabase laudo_consultations claim select failed: ${error.message}`);
      }

      if (!data) {
        return null;
      }

      const row = data as Row;
      const now = new Date().toISOString();
      const { data: claimed, error: claimError } = await this.client
        .from(TABLE)
        .update({ status: 'running', claimed_at: now, attempts: row.attempts + 1, updated_at: now })
        .eq('id', row.id)
        .eq('status', 'queued')
        .select('*')
        .maybeSingle();

      if (claimError) {
        throw new Error(`Supabase laudo_consultations claim failed: ${claimError.message}`);
      }

      if (claimed) {
        return mapRow(claimed as Row);
      }
    }

    return null;
  }

  async requeueStale(before: Date): Promise<number> {
    const { data, error } = await this.client
      .from(TABLE)
      .update({ status: 'queued', updated_at: new Date().toISOString() })
      .eq('status', 'running')
      .lt('claimed_at', before.toISOString())
      .select('id');

    if (error) {
      throw new Error(`Supabase laudo_consultations requeue failed: ${error.message}`);
    }

    return (data ?? []).length;
  }
}

function mapRow(row: Row): LaudoConsultation {
  return {
    id: row.id,
    matricula: row.matricula,
    cartorio: row.cartorio,
    uf: row.uf ?? null,
    municipio: row.municipio ?? null,
    cartorioNome: row.cartorio_nome ?? null,
    referencia: row.referencia,
    status: row.status,
    resultMessage: row.result_message,
    result: row.result,
    comments: Array.isArray(row.comments) ? row.comments : [],
    attachments: Array.isArray(row.attachments) ? row.attachments : [],
    attempts: row.attempts,
    requestedBy: row.requested_by,
    requestedByName: row.requested_by_name,
    claimedAt: row.claimed_at,
    finishedAt: row.finished_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class SupabaseSiopiCartorioStore implements SiopiCartorioStore {
  private readonly client: SupabaseClient;

  constructor(config: { url?: string; serviceRoleKey?: string }) {
    if (!config.url || !config.serviceRoleKey) {
      throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for SIOPI cartórios');
    }

    this.client = createClient(config.url, config.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async get(uf: string, municipio: string): Promise<{ cartorios: SiopiCartorio[]; updatedAt: string } | null> {
    const { data, error } = await this.client
      .from('siopi_cartorios')
      .select('cartorios, updated_at')
      .eq('uf', uf)
      .eq('municipio', municipio)
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase siopi_cartorios select failed: ${error.message}`);
    }

    return data ? { cartorios: (data.cartorios as SiopiCartorio[]) ?? [], updatedAt: data.updated_at as string } : null;
  }

  async save(uf: string, municipio: string, cartorios: SiopiCartorio[]): Promise<void> {
    const { error } = await this.client
      .from('siopi_cartorios')
      .upsert({ uf, municipio, cartorios, updated_at: new Date().toISOString() }, { onConflict: 'uf,municipio' });

    if (error) {
      throw new Error(`Supabase siopi_cartorios upsert failed: ${error.message}`);
    }
  }

  async listMunicipios(uf: string, since: Date): Promise<string[]> {
    const { data, error } = await this.client
      .from('siopi_cartorios')
      .select('municipio')
      .eq('uf', uf)
      .gte('updated_at', since.toISOString());

    if (error) {
      throw new Error(`Supabase siopi_cartorios list failed: ${error.message}`);
    }

    return (data as Array<{ municipio: string }>).map((row) => row.municipio);
  }
}
