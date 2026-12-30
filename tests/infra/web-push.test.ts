import { createPublicKey, verify } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { areDeviceKeysValid, createServerKey, encryptForDevice, isPushEndpoint, sendWebPush, serverAuthorization } from '../../src/app/infra/push/web-push.js';

// Exemplo publicado no próprio padrão (RFC 8291, apêndice A).
const DEVICE = {
  p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
};
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/aparelho-de-teste';

describe('aviso no celular: cifra e assinatura', () => {
  it('cifra igual ao exemplo do padrão', () => {
    const body = encryptForDevice('When I grow up, I want to be a watermelon', DEVICE, {
      salt: Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'),
      privateKey: Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url'),
    });
    expect(body.toString('base64url')).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    );
  });

  it('a assinatura confere com a chave pública e vale por 12 horas', () => {
    const key = createServerKey();
    const now = Date.UTC(2026, 11, 30);
    const [, token, k] = serverAuthorization(ENDPOINT, key, 'https://exemplo.com', now).match(/^vapid t=(\S+), k=(\S+)$/)!;
    expect(k).toBe(key.publicKey);
    const [head, body, signature] = token!.split('.');
    expect(JSON.parse(Buffer.from(body!, 'base64url').toString())).toEqual({
      aud: 'https://fcm.googleapis.com', exp: now / 1000 + 43200, sub: 'https://exemplo.com',
    });
    const point = Buffer.from(key.publicKey, 'base64url');
    const publicKey = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') } });
    expect(verify('sha256', Buffer.from(`${head}.${body}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature!, 'base64url'))).toBe(true);
  });

  it('só aceita os serviços de aviso dos navegadores', () => {
    for (const good of [ENDPOINT, 'https://web.push.apple.com/abc', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-by3p.notify.windows.com/w/?token=x']) {
      expect(isPushEndpoint(good)).toBe(true);
    }
    for (const bad of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.exemplo.com/x', 'https://localhost/x', 'https://10.0.0.1/x', 'https://fcm.googleapis.com:8443/x', 'https://a@fcm.googleapis.com/x', 'https://evilpush.apple.com/x', '', 'x']) {
      expect(isPushEndpoint(bad)).toBe(false);
    }
  });

  it('recusa chave de aparelho inválida', () => {
    expect(areDeviceKeysValid(DEVICE.p256dh, DEVICE.auth)).toBe(true);
    expect(areDeviceKeysValid(Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url'), DEVICE.auth)).toBe(false);
    expect(areDeviceKeysValid(DEVICE.p256dh, 'curta')).toBe(false);
  });

  it('aparelho que desinstalou é "gone"; erro do serviço é erro', async () => {
    const device = { endpoint: ENDPOINT, userId: 'u', ...DEVICE };
    const reply = (status: number) => vi.fn(async () => new Response(null, { status })) as unknown as typeof fetch;
    const send = (status: number) => sendWebPush(device, 'oi', createServerKey(), 'https://exemplo.com', reply(status));
    expect(await send(201)).toBe('sent');
    expect(await send(410)).toBe('gone');
    await expect(send(500)).rejects.toThrow('500');
  });
});
