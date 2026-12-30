import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from 'node:crypto';
import type { PushServerKey, PushSubscriptionRecord } from '../../domain/interfaces/push-store.interface.js';

/**
 * Aviso no celular pelo padrão da web (Web Push): o conteúdo vai cifrado para o aparelho
 * (RFC 8291) e assinado pelo servidor (RFC 8292). O Google/Apple entrega sem conseguir ler.
 */

const CURVE = 'prime256v1';
const RECORD_SIZE = 4096;
const TTL_SECONDS = 24 * 60 * 60;
const TIMEOUT_MS = 10_000;

/** Só os serviços de aviso dos navegadores: o endereço vem do aparelho e o servidor o chama. */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/,
  /^([a-z0-9-]+\.)*push\.apple\.com$/,
  /^([a-z0-9-]+\.)*notify\.windows\.com$/,
];

const fromBase64Url = (value: string) => Buffer.from(value, 'base64url');

export function isPushEndpoint(value: string): boolean {
  if (value.length > 2000) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && PUSH_HOSTS.some((host) => host.test(url.hostname));
  } catch {
    return false;
  }
}

/** Chaves do aparelho: ponto da curva P-256 (65 bytes, começa com 4) e segredo de 16 bytes. */
export function areDeviceKeysValid(p256dh: string, auth: string): boolean {
  const point = fromBase64Url(p256dh);
  if (point.length !== 65 || point[0] !== 4 || fromBase64Url(auth).length !== 16) return false;
  try {
    const probe = createECDH(CURVE);
    probe.generateKeys();
    probe.computeSecret(point);
    return true;
  } catch {
    return false;
  }
}

export function createServerKey(): PushServerKey {
  const pair = createECDH(CURVE);
  pair.generateKeys();
  return {
    publicKey: pair.getPublicKey().toString('base64url'),
    // Completa com zeros: a chave privada às vezes sai com menos de 32 bytes.
    privateKey: Buffer.from(pair.getPrivateKey('hex').padStart(64, '0'), 'hex').toString('base64url'),
  };
}

const derive = (secret: Buffer, salt: Buffer, info: Buffer, length: number) =>
  Buffer.from(hkdfSync('sha256', secret, salt, info, length));

/** Cifra para o aparelho. `fixed` só existe para o teste com o exemplo do padrão. */
export function encryptForDevice(
  text: string,
  device: Pick<PushSubscriptionRecord, 'p256dh' | 'auth'>,
  fixed?: { salt: Buffer; privateKey: Buffer },
): Buffer {
  const devicePublic = fromBase64Url(device.p256dh);
  const pair = createECDH(CURVE);
  if (fixed) pair.setPrivateKey(fixed.privateKey);
  else pair.generateKeys();
  const ownPublic = pair.getPublicKey();
  const salt = fixed?.salt ?? randomBytes(16);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), devicePublic, ownPublic]);
  const material = derive(pair.computeSecret(devicePublic), fromBase64Url(device.auth), keyInfo, 32);
  const contentKey = derive(material, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = derive(material, salt, Buffer.from('Content-Encoding: nonce\0'), 12);

  const cipher = createCipheriv('aes-128-gcm', contentKey, nonce);
  // O byte 2 marca o fim do conteúdo (um bloco só).
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);

  const recordSize = Buffer.alloc(4);
  recordSize.writeUInt32BE(RECORD_SIZE);
  return Buffer.concat([salt, recordSize, Buffer.from([ownPublic.length]), ownPublic, body]);
}

/** Cabeçalho que prova ao serviço de avisos que o pedido é deste servidor. */
export function serverAuthorization(endpoint: string, key: PushServerKey, contactUrl: string, now = Date.now()): string {
  const point = fromBase64Url(key.publicKey);
  const privateKey = createPrivateKey({
    format: 'jwk',
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: point.subarray(1, 33).toString('base64url'),
      y: point.subarray(33).toString('base64url'),
      d: key.privateKey,
    },
  });
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const token = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({
    aud: new URL(endpoint).origin,
    exp: Math.floor(now / 1000) + 12 * 60 * 60,
    sub: contactUrl,
  })}`;
  const signature = sign('sha256', Buffer.from(token), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return `vapid t=${token}.${signature}, k=${key.publicKey}`;
}

export type PushResult = 'sent' | 'gone';

/** Envia a um aparelho. "gone" = o aparelho desativou ou desinstalou: pode ser esquecido. */
export async function sendWebPush(
  device: PushSubscriptionRecord,
  text: string,
  key: PushServerKey,
  contactUrl: string,
  request: typeof fetch = fetch,
): Promise<PushResult> {
  if (!isPushEndpoint(device.endpoint)) return 'gone';
  const response = await request(device.endpoint, {
    method: 'POST',
    headers: {
      Authorization: serverAuthorization(device.endpoint, key, contactUrl),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(TTL_SECONDS),
      Urgency: 'high',
    },
    body: new Uint8Array(encryptForDevice(text, device)),
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status === 404 || response.status === 410) return 'gone';
  if (!response.ok) throw new Error(`Serviço de avisos respondeu ${response.status}`);
  return 'sent';
}
