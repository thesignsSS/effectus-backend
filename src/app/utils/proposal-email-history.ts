import type { ProposalComment } from '../domain/interfaces/proposal-store.interface.js';

export const EMAIL_REPLY_WINDOW_DAYS = 5;

const DAY_MS = 24 * 60 * 60 * 1000;
const MATCH_TOLERANCE_MS = 2 * 60 * 1000;
const SENT_COMMENT = /^E-mail "(.+)" enviado para /;

export interface ProposalEmailRow {
  id: string;
  recipient: string;
  subject: string;
  sent_at: string;
  replied_at: string | null;
  reply_from: string | null;
  reply_subject: string | null;
  reply_text: string | null;
  reply_received_at: string | null;
}

export type EmailReplyStatus = 'replied' | 'waiting' | 'expired';

export interface ProposalEmailHistoryEntry {
  commentId: string;
  subject: string;
  sentAt: string;
  status: EmailReplyStatus;
  messages: {
    id: string;
    recipient: string;
    sentAt: string;
    repliedAt: string | null;
    reply: { from: string | null; subject: string | null; receivedAt: string | null; text: string } | null;
  }[];
}

export function buildProposalEmailHistory(
  comments: ProposalComment[],
  rows: ProposalEmailRow[],
  now: Date = new Date(),
): ProposalEmailHistoryEntry[] {
  const used = new Set<string>();

  return comments
    .filter((comment) => comment.scope === 'email')
    .flatMap((comment) => {
      const subject = SENT_COMMENT.exec(comment.message)?.[1];
      if (!subject) return [];

      const commentTime = new Date(comment.createdAt).getTime();
      const matched = rows.filter((row) =>
        !used.has(row.id)
        && row.subject === subject
        && Math.abs(new Date(row.sent_at).getTime() - commentTime) <= MATCH_TOLERANCE_MS);
      matched.forEach((row) => used.add(row.id));

      return [{
        commentId: comment.id,
        subject,
        sentAt: comment.createdAt,
        status: resolveStatus(matched, commentTime, now),
        messages: matched.map((row) => ({
          id: row.id,
          recipient: row.recipient,
          sentAt: row.sent_at,
          repliedAt: row.replied_at,
          reply: row.replied_at
            ? { from: row.reply_from, subject: row.reply_subject, receivedAt: row.reply_received_at, text: row.reply_text ?? '' }
            : null,
        })),
      }];
    });
}

function resolveStatus(matched: ProposalEmailRow[], commentTime: number, now: Date): EmailReplyStatus {
  if (matched.some((row) => row.replied_at)) return 'replied';

  return now.getTime() - commentTime > EMAIL_REPLY_WINDOW_DAYS * DAY_MS ? 'expired' : 'waiting';
}
