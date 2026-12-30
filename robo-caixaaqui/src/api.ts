import { config, ROBOT_VERSION } from './config.js';
import { machineHeaders } from './maquina.js';

export type RobotState = 'ready' | 'busy' | 'logged_out';
export type JobResultStatus =
  | 'completed'
  | 'already_registered'
  | 'blocked'
  | 'failed'
  | 'needs_review'
  | 'session_lost';

export type RegistrationData = Record<string, string>;

export interface RobotJob {
  id: string;
  proposalId: string;
  clientCpf: string;
  clientName: string;
  attempts: number;
  data: RegistrationData;
}

async function call<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`${config.apiUrl}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-robot-key': config.robotKey,
      ...machineHeaders,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const payload = (await response.json().catch(() => null)) as
    | (T & { ok?: boolean; error?: string })
    | null;

  if (!response.ok || !payload) {
    throw new Error(`Servidor respondeu ${response.status}: ${payload?.error ?? 'sem detalhes'}`);
  }

  return payload;
}

/** Versão instalada (hash da pasta do robô na main), mostrada no site junto da versão. */
let installed = '';

export function setInstalledVersion(hash: string | null): void {
  installed = hash ? hash.slice(0, 7) : '';
}

export async function sendHeartbeat(state: RobotState, message: string | null): Promise<void> {
  await call('/caixa-robot/heartbeat', { state, message, robotVersion: installed ? `${ROBOT_VERSION}+${installed}` : ROBOT_VERSION });
}

export async function claimJob(): Promise<RobotJob | null> {
  const payload = await call<{ job: RobotJob | null }>('/caixa-robot/claim', {});
  return payload.job;
}

export async function reportResult(input: {
  jobId: string;
  status: JobResultStatus;
  message: string;
  screenshotBase64?: string;
}): Promise<void> {
  await call(`/caixa-robot/jobs/${encodeURIComponent(input.jobId)}/result`, {
    status: input.status,
    message: input.message.slice(0, 2000),
    screenshotBase64: input.screenshotBase64,
  });
}

// ---- Consulta no CAIXA Aqui (só leitura) -------------------------------------

/** Próxima consulta pedida no site ("Consultar no CAIXA Aqui"). */
export async function claimConsult(): Promise<RobotJob | null> {
  const payload = await call<{ job: RobotJob | null }>('/caixa-robot/consult/claim', {});
  return payload.job;
}

export async function reportConsult(input: {
  jobId: string;
  status: string;
  message: string;
  snapshot?: unknown;
  screenshotBase64?: string;
}): Promise<void> {
  await call(`/caixa-robot/consult/${encodeURIComponent(input.jobId)}/result`, {
    status: input.status,
    message: input.message.slice(0, 2000),
    snapshot: input.snapshot,
    screenshotBase64: input.screenshotBase64,
  });
}

export type LiveInput =
  | { type: 'click'; x: number; y: number }
  | { type: 'text'; text: string }
  | { type: 'key'; key: string }
  | { type: 'scroll'; deltaY: number }
  | { type: 'reload' };

/** Tela ao vivo no site: manda a imagem (se alguém olha) e recebe cliques/teclas do admin. */
export async function liveSync(input: {
  frame: { image: string; width: number; height: number } | null;
  operator: string | null;
  busy: boolean;
  /** Deixou de ser o computador escolhido e já fechou as sessões da Caixa. */
  released: boolean;
}): Promise<{ viewerActive: boolean; commands: LiveInput[]; active?: boolean }> {
  const payload = await call<{ viewerActive?: boolean; commands?: LiveInput[]; active?: boolean }>('/caixa-robot/live/sync', input);
  return { viewerActive: payload.viewerActive === true, commands: payload.commands ?? [], active: payload.active };
}

// ---- Consulta de laudo no SIOPI ---------------------------------------------

export type LaudoResultStatus = 'completed' | 'not_found' | 'needs_review' | 'failed' | 'session_lost';

export interface LaudoJob {
  /** Localidade do cartório (busca pela lupa do SIOPI); antigas não têm. */
  uf?: string | null;
  municipio?: string | null;
  id: string;
  matricula: string;
  cartorio: string;
  attempts: number;
}

export interface LaudoResult {
  ordemServico: string | null;
  situacaoLaudo: string | null;
  dataPecaTecnica: string | null;
  dataValidade: string | null;
  prazoValidade: string | null;
  valorAtribuido: string | null;
  valorCompraVenda: string | null;
  cidadeUf: string | null;
}

/** Avisa como está o SIOPI e, se logado, recebe a próxima consulta de laudo. */
export async function claimLaudo(state: 'ready' | 'logged_out', message: string | null): Promise<LaudoJob | null> {
  const payload = await call<{ job: LaudoJob | null }>('/caixa-robot/laudo/claim', { state, message });
  return payload.job;
}

export async function reportLaudo(input: {
  id: string;
  status: LaudoResultStatus;
  message: string;
  result?: LaudoResult;
  screenshotBase64?: string;
}): Promise<void> {
  await call(`/caixa-robot/laudo/${encodeURIComponent(input.id)}/result`, {
    status: input.status,
    message: input.message.slice(0, 2000),
    result: input.result,
    screenshotBase64: input.screenshotBase64,
  });
}

// ---- Cartórios do SIOPI (lupa do campo Cartório) ------------------------------

export interface SiopiCartorio {
  codigo: string;
  nome: string;
}

/** Busca de cartórios pedida pelo site (UF + município). */
export async function claimCartorioLookup(): Promise<{ uf: string; municipio: string } | null> {
  const payload = await call<{ lookup: { uf: string; municipio: string } | null }>('/caixa-robot/laudo/cartorios/claim', {});
  return payload.lookup;
}

/** Municípios da UF que já têm lista de cartórios guardada. */
export async function knownCartorioMunicipios(uf: string): Promise<string[]> {
  const payload = await call<{ municipios: string[] }>('/caixa-robot/laudo/cartorios/known', { uf });
  return payload.municipios ?? [];
}

export async function reportCartorioLookup(input: {
  uf: string;
  municipio: string;
  ok: boolean;
  cartorios: SiopiCartorio[];
  message: string | null;
}): Promise<void> {
  await call('/caixa-robot/laudo/cartorios/result', input);
}
