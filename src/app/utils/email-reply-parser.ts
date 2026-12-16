import { simpleParser } from 'mailparser';

const MAX_REPLY_LENGTH = 20_000;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
// Imagem pequena costuma ser logo ou assinatura, não documento.
const MIN_IMAGE_BYTES = 30 * 1024;
const IGNORED_ATTACHMENT = /\.(ics|p7s|vcf)$|^winmail\.dat$/i;

const ATTRIBUTION = /^\s*(Em|On)\b.*\b(escreveu|wrote)\s*:?\s*$/i;
const ATTRIBUTION_START = /^\s*(Em|On)\b/i;
const ORIGINAL_MESSAGE = /^\s*-{2,}\s*(Mensagem original|Original Message|Forwarded message|Mensagem encaminhada)\b/i;
const OUTLOOK_FROM = /^\s*(De|From)\s*:\s*\S/i;
const OUTLOOK_META = /^\s*(Enviado|Enviada|Sent|Data|Date)\s*:/i;

export interface ParsedEmailReply {
  from?: string;
  subject?: string;
  receivedAt?: Date;
  text: string;
  /** Arquivos anexados pela agência (sem logos, assinaturas e imagens do corpo). */
  attachments: EmailReplyAttachment[];
}

export interface EmailReplyAttachment {
  filename: string;
  contentType: string;
  content: Buffer;
}

export async function parseEmailReply(source: Buffer | string): Promise<ParsedEmailReply> {
  const mail = await simpleParser(source);

  return {
    from: mail.from?.value[0]?.address,
    subject: mail.subject?.trim() || undefined,
    receivedAt: mail.date ?? undefined,
    text: stripQuotedHistory(mail.text ?? ''),
    attachments: (mail.attachments ?? [])
      .filter((attachment) => isDocumentAttachment(attachment))
      .map((attachment, index) => ({
        filename: attachment.filename?.trim() || `anexo-${index + 1}${extensionFor(attachment.contentType)}`,
        contentType: attachment.contentType || 'application/octet-stream',
        content: attachment.content,
      })),
  };
}

function isDocumentAttachment(attachment: { filename?: string; contentType?: string; contentDisposition?: string; related?: boolean; size?: number; content?: Buffer }): boolean {
  const size = attachment.content?.length ?? attachment.size ?? 0;
  const type = (attachment.contentType ?? '').toLowerCase();
  if (!attachment.content || size === 0 || size > MAX_ATTACHMENT_BYTES) return false;
  if (attachment.related || attachment.contentDisposition === 'inline' && type.startsWith('image/')) return false;
  if (attachment.filename && IGNORED_ATTACHMENT.test(attachment.filename)) return false;
  if (type === 'application/pkcs7-signature' || type === 'text/calendar') return false;
  if (type.startsWith('image/') && size < MIN_IMAGE_BYTES) return false;
  return true;
}

function extensionFor(contentType?: string): string {
  const type = (contentType ?? '').toLowerCase();
  if (type === 'application/pdf') return '.pdf';
  if (type === 'image/jpeg') return '.jpg';
  if (type === 'image/png') return '.png';
  return '';
}

export function stripQuotedHistory(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const kept = lines
    .slice(0, findQuoteStart(lines))
    .filter((line) => !/^\s*>/.test(line));

  return kept
    .join('\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_REPLY_LENGTH);
}

function findQuoteStart(lines: string[]): number {
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const next = lines[index + 1];

    if (ATTRIBUTION.test(line)) return index;
    if (next !== undefined && ATTRIBUTION_START.test(line) && ATTRIBUTION.test(`${line} ${next}`)) return index;
    if (ORIGINAL_MESSAGE.test(line)) return index;
    if (OUTLOOK_FROM.test(line) && lines.slice(index + 1, index + 5).some((candidate) => OUTLOOK_META.test(candidate))) return index;
  }

  return lines.length;
}
