import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CallerIdentityService } from '../../src/app/infra/http/caller-identity.js';
import { ShortcutInboxHttpRoutes } from '../../src/app/infra/http/shortcut-inbox-http.routes.js';
import { ShortcutInboxService } from '../../src/app/services/shortcut-inbox.service.js';

const ANA = '11111111-1111-4111-8111-111111111111';
const BIA = '22222222-2222-4222-8222-222222222222';
const MINUTE = 60 * 1000;
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const pdf = { name: 'rg.pdf', type: 'application/pdf', content: Buffer.from('%PDF-1.4 teste') };

describe('caixa de entrada do atalho', () => {
  it('a chave vale só para o dono e não pode ser adivinhada', () => {
    const service = new ShortcutInboxService('segredo');
    const key = service.keyFor(ANA);
    expect(service.ownerOf(key)).toBe(ANA);
    expect(service.ownerOf(` ${key}\n`)).toBe(ANA);
    expect(service.ownerOf(key.replace(ANA, BIA))).toBeNull();
    expect(service.ownerOf(`${ANA}.`)).toBeNull();
    expect(service.ownerOf(null)).toBeNull();
    expect(new ShortcutInboxService('outro').ownerOf(key)).toBeNull();
  });

  it('some em 30 minutos e o que chegou depois da confirmação continua', () => {
    let now = 0;
    const service = new ShortcutInboxService('segredo', () => now);
    service.add(ANA, pdf);
    const first = service.list(ANA).map((file) => file.id);
    now = 10 * MINUTE;
    service.add(ANA, { ...pdf, name: 'renda.pdf' });
    service.remove(ANA, first);
    expect(service.list(ANA).map((file) => file.name)).toEqual(['renda.pdf']);
    expect(service.list(BIA)).toEqual([]);
    now = 41 * MINUTE;
    expect(service.list(ANA)).toEqual([]);
  });

  it('tem limite de quantidade e de tamanho', () => {
    const service = new ShortcutInboxService('segredo');
    for (let index = 0; index < 40; index += 1) service.add(ANA, pdf);
    expect(() => service.add(ANA, pdf)).toThrow('Muitos documentos');
    expect(() => service.add(BIA, { ...pdf, content: Buffer.alloc(26 * 1024 * 1024) })).toThrow('25 MB');
  });
});

describe('rotas do atalho', () => {
  let server: http.Server;
  let base = '';
  const inbox = new ShortcutInboxService('segredo');
  const onBadKey = vi.fn();
  const active = new Set([ANA, BIA]);

  beforeEach(async () => {
    vi.clearAllMocks();
    active.add(ANA);
    const identity = new CallerIdentityService(async (token) => (token === 'ana' ? ANA : token === 'bia' ? BIA : null), logger as never);
    const routes = new ShortcutInboxHttpRoutes(inbox, { getById: async (id: string) => ({ isActive: active.has(id) }) } as never, logger as never);
    server = http.createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      void identity.check(request, url).then(() =>
        routes.handle(request, url, response, () => request.headers.authorization === 'Bearer site', onBadKey));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/atalho`;
  });
  afterEach(() => new Promise((resolve) => server.close(resolve)));

  const send = (key: string, file: File) => {
    const form = new FormData();
    form.append('documento', file);
    return fetch(`${base}/documentos`, { method: 'POST', headers: { 'x-chave-atalho': key }, body: form });
  };
  const site = (token: string, path: string, method = 'GET') =>
    fetch(`${base}${path}`, { method, headers: { authorization: 'Bearer site', 'x-user-token': token } });

  it('entrega, busca com a sessão do dono e confirma', async () => {
    const { key } = (await (await site('ana', '/chave')).json()) as { key: string };
    // O tipo certo sai do conteúdo, mesmo quando o iPhone não informa.
    expect((await send(key, new File(['%PDF-1.4 teste'], 'Extrato João.pdf'))).status).toBe(201);

    expect(((await (await site('bia', '/documentos')).json()) as { files: unknown[] }).files).toEqual([]);
    const { files } = (await (await site('ana', '/documentos')).json()) as { files: Array<Record<string, string>> };
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ name: 'Extrato João.pdf', type: 'application/pdf' });
    expect(Buffer.from(files[0]!.contentBase64!, 'base64').toString()).toBe('%PDF-1.4 teste');

    await site('bia', `/documentos?ids=${files[0]!.id}`, 'DELETE');
    expect(inbox.list(ANA)).toHaveLength(1);
    await site('ana', `/documentos?ids=${files[0]!.id}`, 'DELETE');
    expect(inbox.list(ANA)).toHaveLength(0);
  });

  it('recusa chave errada, perfil inativo, envio sem arquivo e leitura sem sessão', async () => {
    const file = new File(['x'], 'a.txt');
    expect((await send('errada', file)).status).toBe(401);
    expect(onBadKey).toHaveBeenCalledTimes(1);

    active.delete(ANA);
    expect((await send(inbox.keyFor(ANA), file)).status).toBe(403);
    active.add(ANA);

    const empty = await fetch(`${base}/documentos`, { method: 'POST', headers: { 'x-chave-atalho': inbox.keyFor(ANA) }, body: 'texto' });
    expect(empty.status).toBe(400);
    expect((await fetch(`${base}/documentos`, { headers: { 'x-chave-atalho': inbox.keyFor(ANA) } })).status).toBe(401);
    expect((await fetch(`${base}/chave`, { headers: { authorization: 'Bearer site' } })).status).toBe(401);
    expect(inbox.list(ANA)).toEqual([]);
  });
});
