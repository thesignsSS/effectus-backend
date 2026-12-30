import { createClient, SupabaseClient } from '@supabase/supabase-js';
import type { ControlData, ControlKind, ControlProposal } from '../../domain/constants/proposal-control.js';
import type { MatriculaDocument } from '../../domain/constants/matricula-emission.js';
import type {
  ControlRecord,
  ControlRecordInput,
  ProposalControlStore,
} from '../../domain/interfaces/proposal-control-store.interface.js';
import type { ProposalStatus } from '../../domain/interfaces/proposal-store.interface.js';
import { unpackRegistrationData } from './supabase-caixa-registration.store.js';

const TABLE = 'proposal_controls';
const PROPOSAL_COLUMNS =
  'id, proposal_number, status, broker_user_id, broker_name, client_name, client_cpf, property_type, property_city, created_at, proposal_comments, incomeValidation:form_data->validacao_renda';
/** Lista de ids na URL: em partes, para não passar do tamanho aceito. */
const CHUNK = 80;

type Row = Record<string, unknown>;

const text = (value: unknown) => (typeof value === 'string' ? value : '');

export class SupabaseProposalControlStore implements ProposalControlStore {
  private readonly client: SupabaseClient;

  constructor(config: { url?: string; serviceRoleKey?: string }) {
    if (!config.url || !config.serviceRoleKey) {
      throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for proposal controls');
    }

    this.client = createClient(config.url, config.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  listByProposals(proposalIds: string[]): Promise<ControlRecord[]> {
    return this.inChunks(proposalIds, async (ids) =>
      rows(await this.client.from(TABLE).select('*').in('proposal_id', ids)).map(mapRecord),
    );
  }

  async listByMonth(month: string): Promise<ControlRecord[]> {
    return rows(await this.client.from(TABLE).select('*').eq('month', month)).map(mapRecord);
  }

  async listUsed(): Promise<ControlRecord[]> {
    return rows(await this.client.from(TABLE).select('*').or('kind.eq.used,data->>usados.eq.true')).map(mapRecord);
  }

  async getById(id: string): Promise<ControlRecord | null> {
    return rows(await this.client.from(TABLE).select('*').eq('id', id)).map(mapRecord)[0] ?? null;
  }

  async save(record: ControlRecordInput, author: { id: string; name: string } | null): Promise<ControlRecord> {
    const payload = {
      proposal_id: record.proposalId,
      kind: record.kind,
      month: record.month,
      data: record.data,
      updated_at: new Date().toISOString(),
      ...(author ? { updated_by: author.id, updated_by_name: author.name } : {}),
    };
    const query = record.id
      ? this.client.from(TABLE).update(payload).eq('id', record.id)
      : record.proposalId
        ? this.client.from(TABLE).upsert(payload, { onConflict: 'proposal_id' })
        : this.client.from(TABLE).insert(payload);
    const [saved] = rows(await query.select('*'));
    if (!saved) throw new Error('Linha não encontrada');
    return mapRecord(saved);
  }

  async remove(id: string): Promise<void> {
    rows(await this.client.from(TABLE).delete().eq('id', id).select('id'));
  }

  async proposalsById(ids: string[]): Promise<ControlProposal[]> {
    return this.complete(
      await this.inChunks(ids, async (part) =>
        rows(await this.client.from('proposals').select(PROPOSAL_COLUMNS).in('id', part)),
      ),
    );
  }

  async proposalsCreatedBetween(from: string, to: string): Promise<ControlProposal[]> {
    return this.complete(
      rows(
        await this.client
          .from('proposals')
          .select(PROPOSAL_COLUMNS)
          .gte('created_at', from)
          .lt('created_at', to)
          .order('created_at', { ascending: true })
          .limit(1000),
      ),
    );
  }

  async usedProposals(statuses: ProposalStatus[]): Promise<ControlProposal[]> {
    return this.complete(
      rows(
        await this.client
          .from('proposals')
          .select(PROPOSAL_COLUMNS)
          .in('status', statuses)
          .ilike('property_type', '%usado%')
          .limit(1000),
      ),
    );
  }

  async proposalsByCpf(cpfs: string[]): Promise<ControlProposal[]> {
    // O CPF pode estar guardado com ou sem pontuação.
    const forms = cpfs.flatMap((cpf) => [cpf, cpf.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4')]);
    return this.complete(
      await this.inChunks(forms, async (part) =>
        rows(await this.client.from('proposals').select(PROPOSAL_COLUMNS).in('client_cpf', part)),
      ),
    );
  }

  async documentsOf(proposalIds: string[]): Promise<MatriculaDocument[]> {
    const found = await this.inChunks(proposalIds, async (ids) =>
      rows(
        await this.client
          .from('proposal_documents')
          .select('id, proposal_id, filename, original_filename, document_scope, storage_location, uploaded_at')
          .in('proposal_id', ids)
          .or('document_scope.eq.property,original_filename.ilike.*matr*cula*,filename.ilike.*matr*cula*,original_filename.ilike.*inteiro*teor*,original_filename.ilike.mat*,original_filename.ilike.certid*')
          .order('uploaded_at', { ascending: true })
          .limit(1000),
      ),
    );
    return found.map((row) => ({
      id: String(row.id),
      proposalId: String(row.proposal_id),
      filename: text(row.original_filename) || text(row.filename),
      scope: text(row.document_scope) || 'proposal',
      storageLocation: text(row.storage_location),
      uploadedAt: text(row.uploaded_at),
    }));
  }

  /** Junta o Cadastro CAIXA, o e-mail "Autorizar QV" e o laudo de cada proposta. */
  private async complete(proposals: Row[]): Promise<ControlProposal[]> {
    const ids = proposals.map((row) => String(row.id));
    const [jobs, emails, laudos] = await Promise.all([
      this.inChunks(ids, async (part) =>
        rows(
          await this.client
            .from('caixa_registration_jobs')
            .select('proposal_id, status, registration_data')
            .in('proposal_id', part),
        ),
      ),
      this.inChunks(ids, async (part) =>
        rows(
          await this.client
            .from('proposal_email_messages')
            .select('proposal_id, replied_at')
            .in('proposal_id', part)
            .ilike('subject', '%autorizar qv%')
            .order('sent_at', { ascending: true }),
        ),
      ),
      ids.length === 0
        ? Promise.resolve([] as Row[])
        : this.client
            .from('laudo_consultations')
            .select('referencia, validade:result->>dataValidade')
            .eq('status', 'completed')
            .ilike('referencia', '%PROP%')
            .order('created_at', { ascending: true })
            .limit(1000)
            .then(rows),
    ]);

    const jobOf = new Map(jobs.map((row) => [row.proposal_id, row]));
    // O último envio decide: respondido, não está mais esperando.
    const qvOf = new Map(emails.map((row) => [row.proposal_id, !row.replied_at]));
    const laudoOf = new Map(
      laudos.flatMap((row) => {
        const number = text(row.referencia).match(/PROP\D{0,3}0*(\d+)/i)?.[1];
        return number ? [[Number(number), text(row.validade)] as const] : [];
      }),
    );

    return proposals.map((row) => {
      const job = jobOf.get(row.id);
      const packed = job ? unpackRegistrationData(job.registration_data as Record<string, unknown> | null) : null;
      const validation = row.incomeValidation;

      return {
        id: String(row.id),
        code: `PROP-${String(row.proposal_number).padStart(3, '0')}`,
        status: (text(row.status) || 'em_analise') as ProposalStatus,
        brokerUserId: text(row.broker_user_id),
        brokerName: text(row.broker_name),
        clientName: text(row.client_name),
        clientCpf: text(row.client_cpf),
        propertyType: text(row.property_type),
        propertyCity: text(row.property_city),
        createdAt: text(row.created_at),
        incomeValidation:
          validation && typeof validation === 'object' && !Array.isArray(validation)
            ? (validation as Record<string, unknown>)
            : null,
        comments: Array.isArray(row.proposal_comments)
          ? row.proposal_comments.filter(
              (item): item is { type?: string; message?: string } =>
                Boolean(item) && typeof item === 'object' && typeof (item as Row).message === 'string',
            )
          : [],
        registration:
          job && packed
            ? {
                status: text(job.status),
                people: [packed.registrationData, ...packed.people.map((person) => person.registrationData ?? {})],
              }
            : null,
        waitingQv: qvOf.get(row.id) ?? false,
        laudoValidity: laudoOf.get(Number(row.proposal_number)) || null,
      };
    });
  }

  private async inChunks<T>(values: string[], load: (part: string[]) => Promise<T[]>): Promise<T[]> {
    const unique = [...new Set(values)];
    const parts: Array<Promise<T[]>> = [];
    for (let index = 0; index < unique.length; index += CHUNK) parts.push(load(unique.slice(index, index + CHUNK)));
    return (await Promise.all(parts)).flat();
  }
}

function rows(result: { data: unknown; error: { message: string } | null }): Row[] {
  if (result.error) throw new Error(`Supabase proposal_controls failed: ${result.error.message}`);
  return (result.data as Row[] | null) ?? [];
}

function mapRecord(row: Row): ControlRecord {
  return {
    id: String(row.id),
    proposalId: (row.proposal_id as string | null) ?? null,
    kind: (row.kind as ControlKind | null) ?? null,
    month: (row.month as string | null) ?? null,
    data: (row.data as ControlData | null) ?? {},
  };
}
