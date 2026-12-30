/**
 * Dois robôs de verdade ligados ao mesmo servidor: só o escolhido trabalha, e a
 * troca espera o anterior terminar e fechar as sessões (cerca de 1 minuto).
 *   npx tsx simulado/teste-dois-computadores.ts
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CaixaRegistrationHttpRoutes } from '../../src/app/infra/http/caixa-registration-http.routes.js';
import { LaudoConsultationHttpRoutes } from '../../src/app/infra/http/laudo-consultation-http.routes.js';
import { CaixaRobotMachinesService, robotIdentity } from '../../src/app/services/caixa-robot-machines.service.js';

const eventos: string[] = [];
const quem = new Map<string, string>();
const logger = { info() {}, warn() {}, error: console.error, debug() {} } as never;
const machines = new CaixaRobotMachinesService(null, logger);
let trabalho: string | null = null;
let atual = '';

const job = (id: string) => ({
  id, proposalId: 'p', clientCpf: '52998224725', clientName: 'MARIA EXEMPLO DA SILVA', attempts: 1,
  registrationData: { 'CPF do Cliente': '52998224725' }, people: [], currentPerson: 0,
});
const cadastro = {
  robotHeartbeat: async () => ({}),
  adoptRobotStatus: async () => undefined,
  claimConsultForRobot: async () => null,
  claimNextForRobot: async () => {
    if (!trabalho) return null;
    const id = trabalho;
    trabalho = null;
    eventos.push(`${atual} pegou ${id}`);
    return job(id);
  },
  reportRobotResult: async ({ jobId, status }: { jobId: string; status: string }) => {
    eventos.push(`${atual} terminou ${jobId}`);
    return { status };
  },
};
const laudos = {
  claimForRobot: async (state: string) => {
    if (state === 'ready' && eventos.at(-1) !== `${atual} siopi`) eventos.push(`${atual} siopi`);
    return null;
  },
  claimCartorioLookup: () => null,
  knownMunicipios: async () => [],
};
const profiles = { getById: async () => ({ isActive: true, isAdmin: true }) } as never;
const routes = new CaixaRegistrationHttpRoutes({ robotApiKey: 'k', maxBodyBytes: 20_000_000 }, cadastro as never, profiles, {} as never, logger, machines);
routes.setLaudo(new LaudoConsultationHttpRoutes(laudos as never, profiles, logger, 20_000_000));

const server = http.createServer((req, res) => {
  const { id } = robotIdentity(req.headers);
  atual = quem.get(id) ?? atual;
  void routes.handle(req, new URL(req.url ?? '/', 'http://x'), res, () => true);
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;

const aqui = path.dirname(fileURLToPath(import.meta.url));
const filhos: ChildProcess[] = [];
const pastas: string[] = [];
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? 'OK ' : 'FALHOU'} ${msg}`);
  if (!ok) process.exitCode = 1;
};
async function ate(cond: () => boolean | Promise<boolean>, segundos = 25): Promise<boolean> {
  for (let i = 0; i < segundos * 5; i += 1) {
    if (await cond()) return true;
    await wait(200);
  }
  return false;
}
const site = async (rota: string, body?: object) => {
  const response = await fetch(`${base}${rota}`, body ? { method: 'POST', body: JSON.stringify({ userId: 'admin', ...body }) } : undefined);
  return { status: response.status, json: (await response.json()) as { error?: string; live: Awaited<ReturnType<CaixaRobotMachinesService['view']>> } };
};
const ver = async () => (await site('/caixa-robot/live?userId=admin')).json.live;

async function ligar(nome: string): Promise<string> {
  const pasta = await mkdtemp(path.join(os.tmpdir(), `robo-${nome}-`));
  pastas.push(pasta);
  const conhecidos = new Set(quem.keys());
  const tsx = pathToFileURL(path.join(aqui, '..', 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
  const filho = spawn(process.execPath, ['--import', tsx, path.join(aqui, 'robo-em-caixa-falsa.ts')], {
    cwd: pasta,
    env: { ...process.env, EFFECTUS_API_URL: base, CAIXA_ROBOT_API_KEY: 'k', POLL_SECONDS: '5', ROBO_ATUALIZAR_REPO: 'desligado', DRY_RUN: 'true' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  filho.stdout.on('data', (data: Buffer) => process.env.VER && process.stdout.write(`[${nome}] ${data}`));
  filho.stderr.on('data', (data: Buffer) => process.stderr.write(`[${nome}] ${data}`));
  filhos.push(filho);
  let id = '';
  await ate(() => {
    id = machines.list().find((item) => item.online && !conhecidos.has(item.id))?.id ?? '';
    return Boolean(id);
  });
  quem.set(id, nome);
  return id;
}

/** Admin entra no CAIXA Aqui pelo site, na tela do computador escolhido. */
async function entrar(id: string, operador: string): Promise<boolean> {
  await ate(async () => Boolean((await ver()).frame));
  for (const input of [{ type: 'click', x: 60, y: 35 }, { type: 'text', text: operador }, { type: 'key', key: 'Enter' }]) {
    const { status, json } = await site('/caixa-robot/live/input', { machine: id, input });
    if (status !== 200) console.log('   recusado:', json.error);
  }
  return ate(async () => (await ver()).operator === operador.toUpperCase());
}

try {
  const a = await ligar('A');
  const b = await ligar('B');
  check(Boolean(a) && Boolean(b) && a !== b, 'os dois aparecem na lista, cada um com seu código');
  check(machines.isActive(a) && !machines.isActive(b), 'o primeiro fica em uso e o segundo em espera');
  check(await entrar(a, 'ana'), 'admin entra pelo site no A');

  trabalho = 'cadastro-1';
  check(await ate(() => eventos.includes('A pegou cadastro-1')), 'A pega o cadastro');
  check(await ate(async () => (await ver()).busy), 'A aparece cadastrando');

  const troca = await site('/caixa-machines/select', { machine: b });
  trabalho = 'cadastro-2';
  check(troca.status === 200 && troca.json.live.machine?.id === b && Boolean(troca.json.live.waitingFor), 'troca para o B espera o A terminar');
  const cedo = await site('/caixa-robot/live/input', { machine: b, input: { type: 'text', text: 'x' } });
  check(cedo.status === 409, 'enquanto isso não dá para digitar no B');
  const errado = await site('/caixa-robot/live/input', { machine: a, input: { type: 'text', text: 'senha' } });
  check(errado.status === 409, 'quem ainda via o A não digita no B sem querer');

  check(await ate(async () => (await ver()).waitingFor === null, 60), 'A solta e o B é liberado');
  check(eventos.includes('A terminou cadastro-1'), 'A terminou o cadastro antes de soltar');
  const parado = machines.list().find((item) => item.id === a);
  check(parado?.operator === null, 'a sessão do CAIXA Aqui no A foi fechada');

  const marca = eventos.length;
  check(await entrar(b, 'bruno'), 'admin entra pelo site no B');
  check(await ate(() => eventos.includes('B pegou cadastro-2')), 'B pega o próximo cadastro');
  await wait(6_000);
  check(!eventos.slice(marca).some((evento) => evento.startsWith('A ')), 'depois da troca o A não pega mais nada, nem no SIOPI');
} finally {
  filhos.forEach((filho) => filho.kill());
  server.close();
  await wait(1_500);
  await Promise.all(pastas.map((pasta) => rm(pasta, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => undefined)));
  if (process.exitCode) console.log(eventos.join('\n'));
  process.exit();
}
