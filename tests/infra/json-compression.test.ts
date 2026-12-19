import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { compressJsonResponses } from '../../src/app/infra/http/json-compression.js';

let server: http.Server | null = null;

async function serve(handler: (response: http.ServerResponse) => void) {
  server = http.createServer((request, response) => {
    compressJsonResponses(request, response);
    response.setHeader('X-Frame-Options', 'DENY');
    handler(response);
  });
  await new Promise<void>((resolve) => server!.listen(0, resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function get(url: string, gzip: boolean) {
  return new Promise<{ headers: http.IncomingHttpHeaders; body: Buffer; status: number }>((resolve, reject) => {
    http
      .get(url, { headers: gzip ? { 'Accept-Encoding': 'gzip, deflate' } : {} }, (response) => {
        const parts: Buffer[] = [];
        response.on('data', (part: Buffer) => parts.push(part));
        response.on('end', () => resolve({ headers: response.headers, body: Buffer.concat(parts), status: response.statusCode ?? 0 }));
      })
      .on('error', reject);
  });
}

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = null;
});

const big = { items: Array.from({ length: 200 }, (_, index) => ({ id: index, client: 'MARIA TESTE', status: 'Em análise' })) };

describe('compressão das respostas JSON', () => {
  it('JSON grande vai em gzip, com os cabeçalhos de antes', async () => {
    const url = await serve((response) => {
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(big));
    });
    const result = await get(url, true);
    expect(result.status).toBe(200);
    expect(result.headers['content-encoding']).toBe('gzip');
    expect(result.headers['x-frame-options']).toBe('DENY');
    expect(JSON.parse(gunzipSync(result.body).toString())).toEqual(big);
    expect(result.body.length).toBeLessThan(JSON.stringify(big).length / 3);
  });

  it('sem Accept-Encoding, JSON pequeno ou arquivo: vai como está', async () => {
    const url = await serve((response) => {
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(big));
    });
    const plain = await get(url, false);
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(JSON.parse(plain.body.toString())).toEqual(big);
    await new Promise<void>((resolve) => server!.close(() => resolve()));

    const small = await serve((response) => {
      response.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ ok: false }));
    });
    const smallResult = await get(small, true);
    expect(smallResult.status).toBe(401);
    expect(smallResult.headers['content-encoding']).toBeUndefined();
    await new Promise<void>((resolve) => server!.close(() => resolve()));

    const file = await serve((response) => {
      response.writeHead(200, { 'Content-Type': 'application/pdf' });
      response.write(Buffer.alloc(3000, 1));
      response.end(Buffer.alloc(3000, 2));
    });
    const fileResult = await get(file, true);
    expect(fileResult.headers['content-encoding']).toBeUndefined();
    expect(fileResult.body.length).toBe(6000);
  });
});
