import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import { gzipSync } from 'node:zlib';

/** Abaixo disso comprimir não compensa. */
const MIN_BYTES = 1024;

type HeadArgs = [statusCode: number, statusMessage?: string, headers?: OutgoingHttpHeaders];

/**
 * Respostas JSON vão comprimidas (gzip) para quem aceita — o navegador
 * descomprime sozinho. Downloads, imagens e respostas em partes ficam como
 * estão. Ligar uma vez por pedido, antes de responder.
 */
export function compressJsonResponses(request: IncomingMessage, response: ServerResponse): void {
  const accept = request.headers['accept-encoding'];
  const acceptsGzip = /\bgzip\b/i.test(Array.isArray(accept) ? accept.join(',') : (accept ?? ''));
  if (!acceptsGzip) return;

  const originalWriteHead = response.writeHead.bind(response) as (...args: HeadArgs) => ServerResponse;
  const originalWrite = response.write.bind(response) as (...args: unknown[]) => boolean;
  const originalEnd = response.end.bind(response) as (...args: unknown[]) => ServerResponse;
  let pending: HeadArgs | null = null;

  const flush = () => {
    if (pending) {
      const head = pending;
      pending = null;
      originalWriteHead(...head);
    }
  };

  (response as { writeHead: unknown }).writeHead = (statusCode: number, ...rest: unknown[]) => {
    const statusMessage = typeof rest[0] === 'string' ? rest[0] : undefined;
    const headers = (typeof rest[0] === 'string' ? rest[1] : rest[0]) as OutgoingHttpHeaders | undefined;
    pending = [statusCode, statusMessage, headers];
    return response;
  };

  (response as { write: unknown }).write = (...args: unknown[]) => {
    flush();
    return originalWrite(...args);
  };

  (response as { end: unknown }).end = (...args: unknown[]) => {
    const [chunk] = args;
    const head = pending;
    const headers = head?.[2] ?? {};
    const contentType = String(headers['Content-Type'] ?? headers['content-type'] ?? response.getHeader('content-type') ?? '');
    const body = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.isBuffer(chunk) ? chunk : null;

    if (head && body && body.length >= MIN_BYTES && contentType.includes('application/json')) {
      pending = null;
      const compressed = gzipSync(body);
      originalWriteHead(head[0], head[1] ?? '', {
        ...headers,
        'Content-Encoding': 'gzip',
        'Content-Length': compressed.length,
        Vary: 'Accept-Encoding',
      });
      return originalEnd(compressed);
    }

    flush();
    return originalEnd(...args);
  };
}
