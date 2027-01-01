import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { requiresUserToken } from '../../src/app/infra/http/caller-identity.js';
import { CaixaRegistrationHttpRoutes } from '../../src/app/infra/http/caixa-registration-http.routes.js';
import { CaixaRobotMachinesService } from '../../src/app/services/caixa-robot-machines.service.js';

const A = 'aaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbb';
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function build() {
  const service = {
    robotHeartbeat: vi.fn(async () => ({})),
    adoptRobotStatus: vi.fn(async () => undefined),
    claimNextForRobot: vi.fn(async () => null),
    claimConsultForRobot: vi.fn(async () => null),
  };
  const profiles = {
    getById: vi.fn(async (id: string) => ({ isActive: true, isAdmin: id === 'admin' })),
  };
  const laudo = {
    isRobotRoute: (_method: string, path: string) => path.startsWith('/api/caixa-robot/laudo/'),
    isSiteRoute: () => false,
    handle: vi.fn(async (_req: unknown, _url: unknown, response: ServerResponse) => {
      response.writeHead(200);
      response.end('{"ok":true,"job":{"id":"laudo"}}');
    }),
  };
  const routes = new CaixaRegistrationHttpRoutes(
    { robotApiKey: 'chave', maxBodyBytes: 100_000 },
    service as never,
    profiles as never,
    {} as never,
    logger as never,
    new CaixaRobotMachinesService(null, logger as never),
  );
  routes.setLaudo(laudo as never);

  const post = async (path: string, body: unknown, headers: Record<string, string> = {}, site = true) => {
    const request = Object.assign(Readable.from([JSON.stringify(body)]), { method: 'POST', headers, url: path });
    let status = 0;
    let text = '';
    const response = {
      writeHead: (code: number) => ((status = code), response),
      end: (chunk?: string) => (text = chunk ?? ''),
    } as unknown as ServerResponse;
    const handled = await routes.handle(request as unknown as IncomingMessage, new URL(`http://x${path}`), response, () => site);
    return { handled, status, json: text ? JSON.parse(text) : null };
  };
  const robot = (id: string, path: string, body: unknown = {}) =>
    post(`/api/caixa-robot/${path}`, body, { 'x-robot-key': 'chave', 'x-robot-machine': id, 'x-robot-name': id[0] });
  return { service, laudo, post, robot, routes };
}

describe('computador instalado pelo site', () => {
  const setup = async () => {
    const base = build();
    const access = {
      load: vi.fn(async () => undefined),
      hasOwnKey: (id: string) => id === B,
      identify: vi.fn(async (key: string) =>
        key === 'robo_b' ? { status: 'ok', machine: { id: B, name: 'PC B', chosenByAdmin: true } } : { status: key === 'robo_cancelada' ? 'revoked' : 'unknown' },
      ),
      createInstaller: vi.fn(async () => ({ content: Buffer.from('arquivo'), expiresAt: '2027-01-02T12:00:00.000Z' })),
      redeem: vi.fn(async (code: string) => (code === 'bom' ? { key: 'robo_b', name: 'PC B' } : null)),
      revoke: vi.fn(async () => undefined),
    };
    const onInstalled = vi.fn(async () => undefined);
    base.routes.setRobotAccess(access as never, onInstalled);
    const own = (path: string, body: unknown = {}, key = 'robo_b', machine = A) =>
      base.post(`/api/caixa-robot/${path}`, body, { 'x-robot-key': key, 'x-robot-machine': machine });
    return { ...base, access, onInstalled, own };
  };

  it('a chave diz qual é o computador, não o cabeçalho; e ele nunca começa escolhido', async () => {
    const { service, own, robot, post } = await setup();
    expect((await own('live/sync')).json.active).toBe(false);
    await own('claim');
    expect(service.claimNextForRobot).not.toHaveBeenCalled();
    expect((await robot(A, 'live/sync')).json.active).toBe(true);
    // Diz ser o A, que está em uso: continua sendo o B, em espera.
    expect((await own('live/sync')).json.active).toBe(false);

    const live = (await post('/api/caixa-machines/select', { userId: 'admin', machine: B })).json.live;
    expect(live).toMatchObject({ canAddMachine: true, machine: { id: B, name: 'PC B' } });
    expect(live.machines.map((item: { id: string; ownKey: boolean }) => [item.id, item.ownKey])).toEqual([[B, true], [A, false]]);
  });

  it('acesso cancelado: fecha a sessão e não faz mais nada; chave desconhecida também não', async () => {
    const { own } = await setup();
    expect((await own('live/sync', {}, 'robo_cancelada')).json).toEqual({ ok: true, active: false, viewerActive: false, commands: [] });
    expect((await own('claim', {}, 'robo_cancelada')).status).toBe(401);
    expect((await own('laudo/claim', {}, 'robo_cancelada')).status).toBe(401);
    expect((await own('live/sync', {}, 'outra')).status).toBe(401);
  });

  it('o instalador troca o código pela chave e os administradores são avisados', async () => {
    const { post, onInstalled } = await setup();
    expect((await post('/api/caixa-robot/install', { code: 'bom' }, {}, false)).json).toEqual({ ok: true, key: 'robo_b' });
    expect(onInstalled).toHaveBeenCalledWith('PC B');
    expect((await post('/api/caixa-robot/install', { code: 'usado' })).status).toBe(410);
    expect((await post('/api/caixa-robot/install', { code: 'x'.repeat(5000) })).status).toBe(413);
    expect(onInstalled).toHaveBeenCalledOnce();
  });

  it('só admin cria instalador e cancela acesso', async () => {
    const { access, own, post } = await setup();
    await own('live/sync');
    expect((await post('/api/caixa-machines/create', { userId: 'corretor', name: 'PC C' })).status).toBe(403);
    expect((await post('/api/caixa-machines/create', { userId: 'admin', name: 'PC C' }, {}, false)).status).toBe(401);
    expect((await post('/api/caixa-machines/create', { userId: 'admin', name: 'pc b' })).status).toBe(409);
    expect(access.createInstaller).not.toHaveBeenCalled();
    const created = await post('/api/caixa-machines/create', { userId: 'admin', name: '  PC   C ' });
    expect(created.json).toEqual({ ok: true, name: 'PC C', expiresAt: '2027-01-02T12:00:00.000Z', file: Buffer.from('arquivo').toString('base64') });

    expect((await post('/api/caixa-machines/revoke', { userId: 'corretor', machine: B })).status).toBe(403);
    const after = await post('/api/caixa-machines/revoke', { userId: 'admin', machine: B });
    expect(access.revoke).toHaveBeenCalledWith(B);
    expect(after.json.live.machines).toEqual([]);
    for (const action of ['create', 'revoke']) expect(requiresUserToken('POST', `/api/caixa-machines/${action}`)).toBe(true);
    expect(requiresUserToken('POST', '/api/caixa-robot/install')).toBe(false);
  });
});

describe('rotas dos computadores do robô', () => {
  it('só o escolhido pega cadastro, consulta e laudo, e só ele muda a situação', async () => {
    const { service, laudo, robot } = build();
    await robot(A, 'live/sync');
    await robot(B, 'live/sync');

    await robot(B, 'heartbeat', { state: 'logged_out' });
    await robot(B, 'claim');
    await robot(B, 'consult/claim');
    expect((await robot(B, 'laudo/claim', { state: 'ready' })).json).toEqual({ ok: true, job: null, lookup: null });
    expect((await robot(B, 'laudo/cartorios/claim')).json.lookup).toBeNull();
    expect(service.robotHeartbeat).not.toHaveBeenCalled();
    expect(service.claimNextForRobot).not.toHaveBeenCalled();
    expect(service.claimConsultForRobot).not.toHaveBeenCalled();
    expect(laudo.handle).not.toHaveBeenCalled();

    await robot(A, 'heartbeat', { state: 'ready' });
    await robot(A, 'claim');
    await robot(A, 'consult/claim');
    expect((await robot(A, 'laudo/claim', { state: 'ready' })).json.job.id).toBe('laudo');
    expect(service.robotHeartbeat).toHaveBeenCalledOnce();
    expect(service.claimNextForRobot).toHaveBeenCalledOnce();
    expect(service.claimConsultForRobot).toHaveBeenCalledOnce();
  });

  it('o resultado do que o anterior terminou ainda é aceito depois da troca', async () => {
    const { laudo, robot, post } = build();
    await robot(A, 'live/sync');
    await robot(B, 'live/sync');
    await post('/api/caixa-machines/select', { userId: 'admin', machine: B });
    await robot(A, 'laudo/123/result', { status: 'completed' });
    expect(laudo.handle).toHaveBeenCalledOnce();
  });

  it('admin escolhe; corretor e pedido sem chave não', async () => {
    const { service, robot, post } = build();
    await robot(A, 'live/sync');
    await robot(B, 'live/sync');
    await robot(B, 'heartbeat', { state: 'logged_out', message: 'Em espera' });

    expect((await post('/api/caixa-machines/select', { userId: 'corretor', machine: B })).status).toBe(403);
    expect((await post('/api/caixa-machines/select', { userId: 'admin', machine: B }, {}, false)).status).toBe(401);
    expect((await robot(A, 'live/sync')).json.active).toBe(true);

    const chosen = await post('/api/caixa-machines/select', { userId: 'admin', machine: B });
    expect(chosen.status).toBe(200);
    expect(chosen.json.live.machine.id).toBe(B);
    expect(service.adoptRobotStatus).toHaveBeenCalledWith({ state: 'logged_out', message: null, robotVersion: null });
    expect((await robot(A, 'live/sync')).json.active).toBe(false);
    expect((await robot(B, 'live/sync')).json.active).toBe(true);
    expect((await post('/api/caixa-machines/select', { userId: 'admin', machine: 'x' })).status).toBe(409);
  });

  it('escolher e renomear exigem o login do usuário', () => {
    expect(requiresUserToken('POST', '/api/caixa-machines/select')).toBe(true);
    expect(requiresUserToken('POST', '/api/caixa-machines/rename')).toBe(true);
  });
});
