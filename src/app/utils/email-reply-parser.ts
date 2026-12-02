import { simpleParser } from 'mailparser';

const MAX_REPLY_LENGTH = 20_000;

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
}

export async function parseEmailReply(source: Buffer | string): Promise<ParsedEmailReply> {
  const mail = await simpleParser(source);

  return {
    from: mail.from?.value[0]?.address,
    subject: mail.subject?.trim() || undefined,
    receivedAt: mail.date ?? undefined,
    text: stripQuotedHistory(mail.text ?? ''),
  };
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
