import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { CallerIdentityService } from '../../src/app/infra/http/caller-identity.js';
import { PushHttpRoutes } from '../../src/app/infra/http/push-http.routes.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;
const DEVICE = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/x',
  p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
};

async function call(method: string, path: string, body: unknown, token: string | null = 'token') {
  const service = { publicKey: vi.fn(async () => 'pub'), subscribe: vi.fn(async () => undefined), unsubscribe: vi.fn(async () => undefined) };
  const request = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
    method, url: path, headers: token ? { 'x-user-token': token } : {},
  }) as never;
  const url = new URL(path, 'http://localhost');
  await new CallerIdentityService(async () => 'corretor', logger).check(request, url);
  let status = 0;
  let text = '';
  await new PushHttpRoutes(service, logger).handle(request, url, { writeHead: (code: number) => { status = code; }, end: (value: string) => { text = value; } } as never);
  return { service, status, body: JSON.parse(text) };
}

describe('rotas do aviso no celular', () => {
  it('sem login não entra', async () => {
    expect((await call('GET', '/api/push/key', undefined, null)).status).toBe(401);
  });

  it('entrega só a chave pública', async () => {
    expect((await call('GET', '/api/push/key', undefined)).body).toEqual({ ok: true, publicKey: 'pub' });
  });

  it('o aparelho fica sempre com quem está no token', async () => {
    const { service, status } = await call('POST', '/api/push/subscribe', { ...DEVICE, confirm: true });
    expect(status).toBe(200);
    expect(service.subscribe).toHaveBeenCalledWith({ ...DEVICE, userId: 'corretor' }, true);
    const off = await call('POST', '/api/push/unsubscribe', DEVICE);
    expect(off.service.unsubscribe).toHaveBeenCalledWith(DEVICE.endpoint, 'corretor');
  });

  it('recusa endereço que não é de serviço de avisos, chave inválida e corpo quebrado', async () => {
    for (const body of [{ ...DEVICE, endpoint: 'https://localhost/x' }, { ...DEVICE, auth: 'x' }, { ...DEVICE, extra: 'x'.repeat(9000) }, []]) {
      const { service, status } = await call('POST', '/api/push/subscribe', body);
      expect(status).toBe(400);
      expect(service.subscribe).not.toHaveBeenCalled();
    }
  });
});
