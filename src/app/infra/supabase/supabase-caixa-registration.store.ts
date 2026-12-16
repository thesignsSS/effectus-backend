import type { SimulationValues } from '../../domain/constants/simulation-values.js';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import {
  CaixaConsult,
  CaixaRegistrationJob,
  CaixaRegistrationJobPatch,
  CaixaRegistrationStore,
  CaixaRobotState,
  CaixaRobotStatus,
} from '../../domain/interfaces/caixa-registration-store.interface.js';

export interface SupabaseCaixaRegistrationStoreConfig {
  url?: string;
  serviceRoleKey?: string;
}

type JobRow = {
  id: string;
  proposal_id: string;
  client_cpf: string;
  client_name: string;
  status: CaixaRegistrationJob['status'];
  /** Dados do proponente principal + "_pessoas"/"_pessoaAtual" (cônjuge / 2º proponente). */
  registration_data: Record<string, unknown> | null;
  missing_fields: string[] | null;
  extraction_engine: string | null;
  result_message: string | null;
  screenshot_path: string | null;
  attempts: number;
  reviewed_at: string | null;
  reviewed_by: string | null;
  claimed_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
};

type RobotStatusRow = {
  state: CaixaRobotState;
  message: string | null;
  robot_version: string | null;
  last_seen_at: string;
  state_changed_at: string;
};

const JOBS_TABLE = 'caixa_registration_jobs';
const ROBOT_TABLE = 'caixa_robot_status';
const ROBOT_ROW_ID = 'default';

export class SupabaseCaixaRegistrationStore implements CaixaRegistrationStore {
  private readonly client: SupabaseClient;

  constructor(config: SupabaseCaixaRegistrationStoreConfig) {
    if (!config.url || !config.serviceRoleKey) {
      throw new Error(
        'SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for the CAIXA robot queue',
      );
    }

    this.client = createClient(config.url, config.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async createForProposal(input: {
    proposalId: string;
    clientCpf: string;
    clientName: string;
  }): Promise<CaixaRegistrationJob> {
    const existing = await this.getByProposalId(input.proposalId);

    if (existing) {
      return existing;
    }

    const { data, error } = await this.client
      .from(JOBS_TABLE)
      .insert({
        proposal_id: input.proposalId,
        client_cpf: input.clientCpf,
        client_name: input.clientName,
        status: 'extracting',
      })
      .select('*')
      .single();

    if (error) {
      throw new Error(`Supabase caixa_registration_jobs insert failed: ${error.message}`);
    }

    return mapJob(data as JobRow);
  }

  async getByProposalId(proposalId: string): Promise<CaixaRegistrationJob | null> {
    const { data, error } = await this.client
      .from(JOBS_TABLE)
      .select('*')
      .eq('proposal_id', proposalId)
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase caixa_registration_jobs select failed: ${error.message}`);
    }

    return data ? mapJob(data as JobRow) : null;
  }

  async getById(id: string): Promise<CaixaRegistrationJob | null> {
    const { data, error } = await this.client
      .from(JOBS_TABLE)
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase caixa_registration_jobs select failed: ${error.message}`);
    }

    return data ? mapJob(data as JobRow) : null;
  }

  async listStatusesByProposalIds(
    proposalIds: string[],
  ): Promise<Array<{ proposalId: string; status: CaixaRegistrationJob['status'] }>> {
    if (proposalIds.length === 0) {
      return [];
    }

    const { data, error } = await this.client
      .from(JOBS_TABLE)
      .select('proposal_id, status')
      .in('proposal_id', proposalIds);

    if (error) {
      throw new Error(`Supabase caixa_registration_jobs select failed: ${error.message}`);
    }

    return ((data as Array<{ proposal_id: string; status: CaixaRegistrationJob['status'] }> | null) ?? []).map(
      (row) => ({ proposalId: row.proposal_id, status: row.status }),
    );
  }

  async update(id: string, patch: CaixaRegistrationJobPatch): Promise<CaixaRegistrationJob> {
    const row = toRow(patch);

    // As pessoas extras moram na mesma coluna dos dados: grava a coluna inteira.
    const packedKeys = [
      'registrationData',
      'people',
      'currentPerson',
      'principalResultMessage',
      'caixaConsult',
      'documentIssues',
      'editedByAdmin',
      'documentKinds',
      'simulationValues',
    ] as const;

    if (packedKeys.some((key) => patch[key] !== undefined)) {
      const current = packedKeys.every((key) => patch[key] !== undefined) ? null : await this.getById(id);
      row.registration_data = packRegistrationData({
        registrationData: patch.registrationData ?? current?.registrationData ?? {},
        people: patch.people ?? current?.people ?? [],
        currentPerson: patch.currentPerson ?? current?.currentPerson ?? 0,
        principalResultMessage:
          patch.principalResultMessage !== undefined
            ? patch.principalResultMessage
            : current?.principalResultMessage ?? null,
        caixaConsult: patch.caixaConsult !== undefined ? patch.caixaConsult : current?.caixaConsult ?? null,
        documentIssues: patch.documentIssues ?? current?.documentIssues,
        editedByAdmin: patch.editedByAdmin ?? current?.editedByAdmin,
        documentKinds: patch.documentKinds ?? current?.documentKinds,
        simulationValues: patch.simulationValues ?? current?.simulationValues,
      });
    }

    const { data, error } = await this.client
      .from(JOBS_TABLE)
      .update({ ...row, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .single();

    if (error) {
      throw new Error(`Supabase caixa_registration_jobs update failed: ${error.message}`);
    }

    return mapJob(data as JobRow);
  }

  async claimNextQueued(
    canRun?: (job: CaixaRegistrationJob) => Promise<boolean>,
  ): Promise<CaixaRegistrationJob | null> {
    const { data: rows, error: selectError } = await this.client
      .from(JOBS_TABLE)
      .select('*')
      .eq('status', 'queued')
      .order('created_at', { ascending: true })
      .limit(20);

    if (selectError) {
      throw new Error(`Supabase caixa_registration_jobs claim failed: ${selectError.message}`);
    }

    // Só existe um robô: se outro processo pegou o pedido entre o select e o update,
    // o update não acha nada e passa para o próximo.
    for (const candidate of (rows ?? []) as JobRow[]) {
      if (canRun && !(await canRun(mapJob(candidate)))) {
        continue; // fica na fila até poder ir para o robô
      }

      const now = new Date().toISOString();
      const { data, error } = await this.client
        .from(JOBS_TABLE)
        .update({
          status: 'running',
          claimed_at: now,
          updated_at: now,
          attempts: (candidate.attempts ?? 0) + 1,
        })
        .eq('id', candidate.id)
        .eq('status', 'queued')
        .select('*')
        .maybeSingle();

      if (error) {
        throw new Error(`Supabase caixa_registration_jobs claim failed: ${error.message}`);
      }

      if (data) {
        return mapJob(data as JobRow);
      }
    }

    return null;
  }

  async claimNextConsult(): Promise<CaixaRegistrationJob | null> {
    const { data, error } = await this.client
      .from(JOBS_TABLE)
      .select('*')
      .eq(`registration_data->${CONSULT_KEY}->>status`, 'queued')
      .order('updated_at', { ascending: true })
      .limit(1);

    if (error) {
      throw new Error(`Supabase caixa_registration_jobs consult claim failed: ${error.message}`);
    }

    const row = ((data as JobRow[] | null) ?? [])[0];
    const job = row ? mapJob(row) : null;

    if (!job?.caixaConsult) {
      return null;
    }

    // Só existe um robô: não precisa de trava além do status.
    return this.update(job.id, {
      caixaConsult: { ...job.caixaConsult, status: 'running', startedAt: new Date().toISOString() },
    });
  }

  async listStaleRunning(olderThan: Date): Promise<CaixaRegistrationJob[]> {
    const { data, error } = await this.client
      .from(JOBS_TABLE)
      .select('*')
      .eq('status', 'running')
      .lt('claimed_at', olderThan.toISOString());

    if (error) {
      throw new Error(`Supabase caixa_registration_jobs select failed: ${error.message}`);
    }

    return ((data as JobRow[] | null) ?? []).map(mapJob);
  }

  async listForActivity(since: Date, limit: number): Promise<CaixaRegistrationJob[]> {
    const { data, error } = await this.client
      .from(JOBS_TABLE)
      .select('*')
      .or(`updated_at.gte.${since.toISOString()},status.in.(extracting,queued,running)`)
      .order('updated_at', { ascending: false })
      .limit(limit);

    if (error) {
      throw new Error(`Supabase caixa_registration_jobs select failed: ${error.message}`);
    }

    return ((data as JobRow[] | null) ?? []).map(mapJob);
  }

  async listStaleExtracting(olderThan: Date): Promise<CaixaRegistrationJob[]> {
    const { data, error } = await this.client
      .from(JOBS_TABLE)
      .select('*')
      .eq('status', 'extracting')
      .lt('updated_at', olderThan.toISOString());

    if (error) {
      throw new Error(`Supabase caixa_registration_jobs select failed: ${error.message}`);
    }

    return ((data as JobRow[] | null) ?? []).map(mapJob);
  }

  async getRobotStatus(): Promise<CaixaRobotStatus | null> {
    const { data, error } = await this.client
      .from(ROBOT_TABLE)
      .select('state, message, robot_version, last_seen_at, state_changed_at')
      .eq('id', ROBOT_ROW_ID)
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase caixa_robot_status select failed: ${error.message}`);
    }

    return data ? mapRobotStatus(data as RobotStatusRow) : null;
  }

  async saveRobotStatus(input: {
    state: CaixaRobotState;
    message: string | null;
    robotVersion: string | null;
    stateChanged: boolean;
  }): Promise<CaixaRobotStatus> {
    const now = new Date().toISOString();
    const row: Record<string, unknown> = {
      id: ROBOT_ROW_ID,
      state: input.state,
      message: input.message,
      robot_version: input.robotVersion,
      last_seen_at: now,
    };

    if (input.stateChanged) {
      row.state_changed_at = now;
    }

    const { data, error } = await this.client
      .from(ROBOT_TABLE)
      .upsert(row, { onConflict: 'id' })
      .select('state, message, robot_version, last_seen_at, state_changed_at')
      .single();

    if (error) {
      throw new Error(`Supabase caixa_robot_status upsert failed: ${error.message}`);
    }

    return mapRobotStatus(data as RobotStatusRow);
  }
}

// Cônjuge / 2º proponente ficam na mesma coluna JSON dos dados (sem migração de tabela).
const PEOPLE_KEY = '_pessoas';
const CURRENT_PERSON_KEY = '_pessoaAtual';
const PRINCIPAL_RESULT_KEY = '_resultadoPrincipal';
const CONSULT_KEY = '_consultaCaixa';
const DOCUMENT_ISSUES_KEY = '_documentosPendentes';
const EDITED_KEY = '_editadoPeloAdmin';
const DOCUMENT_KINDS_KEY = '_tiposDocumentos';
const SIMULATION_VALUES_KEY = '_valoresSimulacao';

type PackedFields = Pick<CaixaRegistrationJob, 'registrationData' | 'people' | 'currentPerson' | 'principalResultMessage'> & {
  caixaConsult?: CaixaConsult | null;
  documentIssues?: string[];
  editedByAdmin?: boolean;
  documentKinds?: Record<string, string>;
  simulationValues?: SimulationValues;
};

export function packRegistrationData(fields: PackedFields): Record<string, unknown> {
  const packed: Record<string, unknown> = { ...fields.registrationData };

  if (fields.people.length > 0 || fields.currentPerson > 0) {
    packed[PEOPLE_KEY] = fields.people;
    packed[CURRENT_PERSON_KEY] = fields.currentPerson;
  }

  if (fields.principalResultMessage) {
    packed[PRINCIPAL_RESULT_KEY] = fields.principalResultMessage;
  }

  if (fields.caixaConsult) {
    packed[CONSULT_KEY] = fields.caixaConsult;
  }

  if (fields.documentIssues) {
    packed[DOCUMENT_ISSUES_KEY] = fields.documentIssues;
  }

  if (fields.editedByAdmin) {
    packed[EDITED_KEY] = true;
  }

  if (fields.documentKinds && Object.keys(fields.documentKinds).length > 0) {
    packed[DOCUMENT_KINDS_KEY] = fields.documentKinds;
  }

  if (fields.simulationValues && Object.keys(fields.simulationValues).length > 0) {
    packed[SIMULATION_VALUES_KEY] = fields.simulationValues;
  }

  return packed;
}

export function unpackRegistrationData(value: Record<string, unknown> | null): PackedFields {
  const {
    [PEOPLE_KEY]: people,
    [CURRENT_PERSON_KEY]: currentPerson,
    [PRINCIPAL_RESULT_KEY]: principalResultMessage,
    [CONSULT_KEY]: caixaConsult,
    [DOCUMENT_ISSUES_KEY]: documentIssues,
    [EDITED_KEY]: editedByAdmin,
    [DOCUMENT_KINDS_KEY]: documentKinds,
    [SIMULATION_VALUES_KEY]: simulationValues,
    ...registrationData
  } = value ?? {};

  return {
    registrationData: registrationData as CaixaRegistrationJob['registrationData'],
    people: Array.isArray(people) ? (people as CaixaRegistrationJob['people']) : [],
    currentPerson: typeof currentPerson === 'number' ? currentPerson : 0,
    principalResultMessage: typeof principalResultMessage === 'string' ? principalResultMessage : null,
    ...(caixaConsult && typeof caixaConsult === 'object' ? { caixaConsult: caixaConsult as CaixaConsult } : {}),
    ...(Array.isArray(documentIssues)
      ? { documentIssues: documentIssues.filter((item): item is string => typeof item === 'string') }
      : {}),
    ...(editedByAdmin === true ? { editedByAdmin: true } : {}),
    ...(documentKinds && typeof documentKinds === 'object' && !Array.isArray(documentKinds)
      ? { documentKinds: documentKinds as Record<string, string> }
      : {}),
    ...(simulationValues && typeof simulationValues === 'object' && !Array.isArray(simulationValues)
      ? { simulationValues: simulationValues as SimulationValues }
      : {}),
  };
}

function mapJob(row: JobRow): CaixaRegistrationJob {
  return {
    ...unpackRegistrationData(row.registration_data),
    id: row.id,
    proposalId: row.proposal_id,
    clientCpf: row.client_cpf,
    clientName: row.client_name,
    status: row.status,
    missingFields: row.missing_fields ?? [],
    extractionEngine: row.extraction_engine,
    resultMessage: row.result_message,
    screenshotPath: row.screenshot_path,
    attempts: row.attempts,
    reviewedAt: row.reviewed_at,
    reviewedBy: row.reviewed_by,
    claimedAt: row.claimed_at,
    finishedAt: row.finished_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRobotStatus(row: RobotStatusRow): CaixaRobotStatus {
  return {
    state: row.state,
    message: row.message,
    robotVersion: row.robot_version,
    lastSeenAt: row.last_seen_at,
    stateChangedAt: row.state_changed_at,
  };
}

function toRow(patch: CaixaRegistrationJobPatch): Record<string, unknown> {
  const mapping: Array<[keyof CaixaRegistrationJobPatch, string]> = [
    ['status', 'status'],
    ['clientCpf', 'client_cpf'],
    ['clientName', 'client_name'],
    ['missingFields', 'missing_fields'],
    ['extractionEngine', 'extraction_engine'],
    ['resultMessage', 'result_message'],
    ['screenshotPath', 'screenshot_path'],
    ['attempts', 'attempts'],
    ['reviewedAt', 'reviewed_at'],
    ['reviewedBy', 'reviewed_by'],
    ['claimedAt', 'claimed_at'],
    ['finishedAt', 'finished_at'],
  ];
  const row: Record<string, unknown> = {};

  for (const [key, column] of mapping) {
    if (patch[key] !== undefined) {
      row[column] = patch[key];
    }
  }

  return row;
}
