import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

/**
 * Caixa de entrada do Atalho do iPhone ("Compartilhar → Enviar para Effectus").
 *
 * O Atalho entrega os documentos aqui e abre o site, que os busca com a sessão do
 * próprio corretor e pergunta para qual proposta vão. Ficam só na memória, por pouco
 * tempo: se o servidor reiniciar no meio, o corretor compartilha de novo.
 */
export interface InboxFile {
  id: string;
  name: string;
  type: string;
  content: Buffer;
  receivedAt: number;
}

export class InboxFullError extends Error {}

const MB = 1024 * 1024;
const TTL_MS = 30 * 60 * 1000;
const MAX_FILES_PER_USER = 40;
export const MAX_INBOX_FILE_BYTES = 25 * MB;
const MAX_BYTES_PER_USER = 40 * MB;
const MAX_BYTES_TOTAL = 160 * MB;

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export class ShortcutInboxService {
  private readonly inbox = new Map<string, InboxFile[]>();
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly secret: string,
    private readonly now: () => number = Date.now,
  ) {}

  start(): void {
    this.timer = setInterval(() => this.expire(), 5 * 60 * 1000);
    this.timer.unref();
  }

  /** Chave do corretor: só serve para entregar documento na caixa dele, nunca para ler. */
  keyFor(userId: string): string {
    return `${userId}.${this.sign(userId)}`;
  }

  /** Dono da chave, ou null se ela não vale. */
  ownerOf(key: string | null | undefined): string | null {
    const [userId = '', signature = ''] = (key ?? '').trim().split('.');
    if (!UUID.test(userId)) return null;
    const expected = Buffer.from(this.sign(userId.toLowerCase()));
    const received = Buffer.from(signature);
    return received.length === expected.length && timingSafeEqual(received, expected) ? userId.toLowerCase() : null;
  }

  add(userId: string, file: { name: string; type: string; content: Buffer }): void {
    this.expire();
    const files = this.inbox.get(userId) ?? [];
    const size = file.content.length;
    if (size > MAX_INBOX_FILE_BYTES) throw new InboxFullError('Arquivo muito grande: o limite é 25 MB');
    if (files.length >= MAX_FILES_PER_USER || bytesOf(files) + size > MAX_BYTES_PER_USER) {
      throw new InboxFullError('Muitos documentos de uma vez. Abra o Effectus, envie os que já chegaram e compartilhe o resto');
    }
    if ([...this.inbox.values()].reduce((sum, list) => sum + bytesOf(list), 0) + size > MAX_BYTES_TOTAL) {
      throw new InboxFullError('Servidor ocupado. Tente de novo em alguns minutos');
    }
    const kind = detectType(file.content) ?? file.type;
    this.inbox.set(userId, [
      ...files,
      { id: randomUUID(), name: file.name, type: kind, content: file.content, receivedAt: this.now() },
    ]);
  }

  list(userId: string): InboxFile[] {
    this.expire();
    return this.inbox.get(userId) ?? [];
  }

  /** O celular confirmou que guardou estes: os que chegaram depois continuam na caixa. */
  remove(userId: string, ids: string[]): void {
    const left = (this.inbox.get(userId) ?? []).filter((file) => !ids.includes(file.id));
    if (left.length > 0) this.inbox.set(userId, left);
    else this.inbox.delete(userId);
  }

  private expire(): void {
    const limit = this.now() - TTL_MS;
    for (const [userId, files] of this.inbox) {
      const fresh = files.filter((file) => file.receivedAt > limit);
      if (fresh.length === files.length) continue;
      if (fresh.length > 0) this.inbox.set(userId, fresh);
      else this.inbox.delete(userId);
    }
  }

  private sign(userId: string): string {
    return createHmac('sha256', this.secret).update(`atalho-iphone:${userId}`).digest('hex').slice(0, 40);
  }
}

const bytesOf = (files: InboxFile[]) => files.reduce((sum, file) => sum + file.content.length, 0);

/** Pelo conteúdo: o Atalho às vezes manda sem o tipo certo. */
function detectType(content: Buffer): string | null {
  if (content.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (content.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (content.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'image/png';
  return null;
}
