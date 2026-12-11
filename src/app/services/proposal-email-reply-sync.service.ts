import { ImapFlow } from 'imapflow';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { ProposalStore } from '../domain/interfaces/proposal-store.interface.js';
import { Logger } from '../domain/interfaces/logger.interface.js';
import type { NotificationService } from './notification.service.js';
import { parseEmailReply } from '../utils/email-reply-parser.js';
import { ProposalEmailRow } from '../utils/proposal-email-history.js';

type Config = { user?: string; appPassword?: string; supabaseUrl?: string; serviceRoleKey?: string };
type EmailReplyNotifier = Pick<NotificationService, 'notifyAdminsAboutEmailReply'>;
/** Quem quer saber de cada resposta recebida (ex.: agência desbloqueou o cadastro CAIXA). */
export type EmailReplyListener = (reply: { proposalId: string; subject: string; text: string }) => Promise<void>;

const SYNC_INTERVAL_MINUTES = 3;
// Das 07:00 às 20:59 (São Paulo), todos os dias: agência às vezes responde cedo, tarde ou no sábado.
const SYNC_HOURS = ['07', '08', '09', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20'];
// Resposta de agência pode levar mais de uma semana; o status "sem resposta" do site continua em 5 dias.
const SYNC_LOOKBACK_DAYS = 15;

/** Message-IDs citados no cabeçalho References (a conversa inteira até a resposta). */
export function parseReferences(headers: string): string[] {
  const unfolded = headers.replace(/\r?\n[ \t]+/g, ' ');
  const value = unfolded.match(/^References:\s*(.+)$/im)?.[1] ?? '';
  return value.match(/<[^<>\s]+>/g) ?? [];
}

/** Liga a mensagem recebida a um e-mail enviado: primeiro pelo In-Reply-To, depois pela conversa (References). */
export function findRepliedMessageId(inReplyTo: string | undefined, references: string[], pending: { has(id: string): boolean }): string | undefined {
  if (inReplyTo && pending.has(inReplyTo)) return inReplyTo;
  return [...references].reverse().find((id) => pending.has(id));
}

export interface EmailSyncActivity {
  configured: boolean;
  running: boolean;
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  /** Respostas registradas na última busca. */
  lastRecorded: number | null;
  lastError: string | null;
}

export class ProposalEmailReplySyncService {
  private readonly client: SupabaseClient | null;
  private lastRun = '';
  private running = false;
  private lastStartedAt: string | null = null;
  private lastFinishedAt: string | null = null;
  private lastRecorded: number | null = null;
  private lastError: string | null = null;
  private replyListener?: EmailReplyListener;
  constructor(private readonly config: Config, private readonly proposalStore: ProposalStore, private readonly logger: Logger, private readonly notifier?: EmailReplyNotifier) {
    this.client = config.supabaseUrl && config.serviceRoleKey ? createClient(config.supabaseUrl, config.serviceRoleKey) : null;
  }

  setReplyListener(listener: EmailReplyListener): void {
    this.replyListener = listener;
  }

  /** O que o leitor de e-mails está fazendo (sala dos agentes no site). */
  activity(): EmailSyncActivity {
    return {
      configured: this.isConfigured(),
      running: this.running,
      lastStartedAt: this.lastStartedAt,
      lastFinishedAt: this.lastFinishedAt,
      lastRecorded: this.lastRecorded,
      lastError: this.lastError,
    };
  }

  start(): void {
    if (!this.isConfigured()) return;
    setInterval(() => void this.runIfScheduled(), 60_000).unref();
    void this.runIfScheduled();
  }

  async trackSent(input: { proposalId: string; brokerUserId: string; recipients: string[]; subject: string; messageIds: string[] }): Promise<void> {
    if (!this.client) return;
    await this.client.from('proposal_email_messages').upsert(
      input.messageIds.map((messageId, index) => ({ proposal_id: input.proposalId, broker_user_id: input.brokerUserId, message_id: messageId, recipient: input.recipients[index] ?? input.recipients[0], subject: input.subject })),
      { onConflict: 'message_id' },
    );
  }

  async listForProposal(proposalId: string): Promise<ProposalEmailRow[]> {
    if (!this.client) return [];
    const withReply = await this.client.from('proposal_email_messages')
      .select('id, recipient, subject, sent_at, replied_at, reply_from, reply_subject, reply_text, reply_received_at')
      .eq('proposal_id', proposalId)
      .order('sent_at', { ascending: true });
    if (!withReply.error) return (withReply.data ?? []) as ProposalEmailRow[];

    this.logger.warn('Colunas de resposta indisponíveis, listando e-mails sem o conteúdo das respostas', { error: withReply.error.message });
    const basic = await this.client.from('proposal_email_messages')
      .select('id, recipient, subject, sent_at, replied_at')
      .eq('proposal_id', proposalId)
      .order('sent_at', { ascending: true });
    if (basic.error) throw new Error(basic.error.message);
    return (basic.data ?? []).map((row) => ({ ...row, reply_from: null, reply_subject: null, reply_text: null, reply_received_at: null })) as ProposalEmailRow[];
  }

  // Falha ao avisar os admins não pode desfazer o registro da resposta nem travar a sincronização.
  private async notifyAdmins(input: { proposalId: string; sender: string | null; subject: string }): Promise<void> {
    if (!this.notifier) return;
    try { await this.notifier.notifyAdminsAboutEmailReply(input); } catch (error) {
      this.logger.error('Falha ao notificar admins sobre resposta de e-mail', { proposalId: input.proposalId, error: error instanceof Error ? error.message : String(error) });
    }
  }

  private async findAllMailbox(imap: ImapFlow): Promise<string> {
    try {
      const boxes = await imap.list();
      return boxes.find((box) => box.specialUse === '\\All')?.path ?? 'INBOX';
    } catch {
      return 'INBOX';
    }
  }

  private isConfigured() { return Boolean(this.config.user && this.config.appPassword && this.client); }
  private async runIfScheduled(): Promise<void> {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts();
    const hour = parts.find((part) => part.type === 'hour')?.value;
    const minute = parts.find((part) => part.type === 'minute')?.value;
    const slot = Math.floor(Number(minute) / SYNC_INTERVAL_MINUTES);
    const key = `${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date())}-${hour}-${slot}`;
    if (!hour || !SYNC_HOURS.includes(hour) || this.lastRun === key || this.running) return;
    this.lastRun = key;
    this.running = true;
    this.lastStartedAt = new Date().toISOString();
    try { await this.sync(); } finally { this.running = false; this.lastFinishedAt = new Date().toISOString(); }
  }

  private async sync(): Promise<void> {
    if (!this.client || !this.config.user || !this.config.appPassword) return;
    const startedAt = Date.now();
    const windowStart = new Date(startedAt - SYNC_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
    const { data: pendingRows, error: pendingError } = await this.client.from('proposal_email_messages')
      .select('message_id, proposal_id, broker_user_id, subject, sent_at')
      .is('replied_at', null)
      .gte('sent_at', windowStart.toISOString());
    if (pendingError) {
      this.logger.error('Falha ao listar e-mails pendentes de resposta', { error: pendingError.message });
      return;
    }
    if (!pendingRows || pendingRows.length === 0) return;

    const pending = new Map(pendingRows.map((row) => [row.message_id as string, row]));
    const since = new Date(Math.min(...pendingRows.map((row) => new Date(row.sent_at as string).getTime())));
    const imap = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user: this.config.user, pass: this.config.appPassword } });
    try {
      await imap.connect();
      // "Todos os e-mails" do Gmail: acha a resposta mesmo se alguém já leu e arquivou ou ela caiu em outra pasta.
      const mailbox = await this.findAllMailbox(imap);
      const lock = await imap.getMailboxLock(mailbox);
      try {
        const uids = await imap.search({ since }, { uid: true });
        if (!uids || uids.length === 0) return;

        const ownAddress = this.config.user.toLowerCase();
        const matches: { uid: number; replyTo: string; from?: string }[] = [];
        for await (const message of imap.fetch(uids, { uid: true, envelope: true, headers: ['in-reply-to', 'references'] }, { uid: true })) {
          const from = message.envelope?.from?.[0]?.address;
          // Em "Todos os e-mails" também estão os nossos envios: mensagem nossa na conversa não é resposta.
          if (from && from.toLowerCase() === ownAddress) continue;
          const headers = message.headers?.toString('utf8') ?? '';
          const inReplyTo = message.envelope?.inReplyTo ?? headers.match(/^In-Reply-To:\s*(.+)$/im)?.[1]?.trim();
          const replyTo = findRepliedMessageId(inReplyTo, parseReferences(headers), pending);
          if (replyTo) matches.push({ uid: message.uid, replyTo, from });
        }

        let recorded = 0;
        for (const match of matches) {
          const row = pending.get(match.replyTo);
          if (!row) continue;
          try {
            const message = await imap.fetchOne(String(match.uid), { source: true }, { uid: true });
            if (!message || !message.source) continue;
            const reply = await parseEmailReply(message.source);
            const sender = reply.from ?? match.from ?? null;
            const { data: updated, error: updateError } = await this.client.from('proposal_email_messages')
              .update({ replied_at: new Date().toISOString(), reply_from: sender, reply_subject: reply.subject ?? null, reply_text: reply.text || null, reply_received_at: reply.receivedAt?.toISOString() ?? null })
              .eq('message_id', match.replyTo)
              .is('replied_at', null)
              .select('message_id');
            if (updateError) throw new Error(updateError.message);
            pending.delete(match.replyTo);
            if (updated && updated.length > 0) {
              await this.proposalStore.appendAuditComment({ proposalId: row.proposal_id, actorUserId: row.broker_user_id, actorRole: 'admin', actorName: 'Resposta por e-mail', scope: 'proposal', message: `Resposta recebida de ${sender ?? 'destinatário'} ao e-mail "${row.subject}".` });
              recorded += 1;
              await this.notifyAdmins({ proposalId: row.proposal_id, sender, subject: row.subject });
              await this.replyListener?.({ proposalId: row.proposal_id, subject: row.subject, text: reply.text ?? '' }).catch((error: unknown) =>
                this.logger.error('Falha ao tratar resposta de e-mail', { proposalId: row.proposal_id, error: error instanceof Error ? error.message : String(error) }),
              );
            }
            await imap.messageFlagsAdd(match.uid, ['\\Seen'], { uid: true });
          } catch (error) {
            this.logger.error('Falha ao registrar resposta de e-mail', { messageId: match.replyTo, error: error instanceof Error ? error.message : String(error) });
          }
        }
        this.lastRecorded = recorded;
        this.lastError = null;
        this.logger.info('Sincronização de respostas de e-mail concluída', { pendentes: pendingRows.length, candidatos: uids.length, casadas: matches.length, registradas: recorded, duracaoMs: Date.now() - startedAt });
      } finally { lock.release(); }
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      this.logger.error('Falha ao sincronizar respostas de e-mail', { error: this.lastError });
    }
    finally { await imap.logout().catch(() => undefined); }
  }
}
