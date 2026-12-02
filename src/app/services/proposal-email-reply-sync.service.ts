import { ImapFlow } from 'imapflow';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { ProposalStore } from '../domain/interfaces/proposal-store.interface.js';
import { Logger } from '../domain/interfaces/logger.interface.js';

type Config = { user?: string; appPassword?: string; supabaseUrl?: string; serviceRoleKey?: string };

const REPLY_WINDOW_DAYS = 5;
const SYNC_INTERVAL_MINUTES = 5;
const SYNC_HOURS = ['10', '11', '12', '13', '14', '15', '16', '17'];

export class ProposalEmailReplySyncService {
  private readonly client: SupabaseClient | null;
  private lastRun = '';
  private running = false;
  constructor(private readonly config: Config, private readonly proposalStore: ProposalStore, private readonly logger: Logger) {
    this.client = config.supabaseUrl && config.serviceRoleKey ? createClient(config.supabaseUrl, config.serviceRoleKey) : null;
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
    try { await this.sync(); } finally { this.running = false; }
  }

  private async sync(): Promise<void> {
    if (!this.client || !this.config.user || !this.config.appPassword) return;
    const startedAt = Date.now();
    const windowStart = new Date(startedAt - REPLY_WINDOW_DAYS * 24 * 60 * 60 * 1000);
    const { data: pendingRows, error: pendingError } = await this.client.from('proposal_email_messages')
      .select('message_id, proposal_id, broker_user_id, sent_at')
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
      const lock = await imap.getMailboxLock('INBOX');
      try {
        const uids = await imap.search({ since }, { uid: true });
        if (!uids || uids.length === 0) return;

        const matches: { uid: number; replyTo: string; from?: string }[] = [];
        for await (const message of imap.fetch(uids, { uid: true, envelope: true, headers: ['in-reply-to'] }, { uid: true })) {
          const replyTo = message.envelope?.inReplyTo ?? message.headers?.toString('utf8').match(/^In-Reply-To:\s*(.+)$/im)?.[1]?.trim();
          if (replyTo && pending.has(replyTo)) matches.push({ uid: message.uid, replyTo, from: message.envelope?.from?.[0]?.address });
        }

        let recorded = 0;
        for (const match of matches) {
          const row = pending.get(match.replyTo);
          if (!row) continue;
          try {
            const message = await imap.fetchOne(String(match.uid), { source: true }, { uid: true });
            const raw = message && message.source ? message.source.toString('utf8') : '';
            const body = raw.split(/\r?\n\r?\n/, 2)[1]?.replace(/\r/g, '').split(/^On .+wrote:$/m)[0]?.trim() ?? '';
            if (!body) continue;
            await this.proposalStore.appendAuditComment({ proposalId: row.proposal_id, actorUserId: row.broker_user_id, actorRole: 'admin', actorName: 'Resposta por e-mail', scope: 'proposal', message: `Resposta recebida de ${match.from ?? 'destinatário'} em ${new Date().toLocaleString('pt-BR')}:\n\n${body}` });
            await this.client.from('proposal_email_messages').update({ replied_at: new Date().toISOString() }).eq('message_id', match.replyTo).is('replied_at', null);
            await imap.messageFlagsAdd(match.uid, ['\\Seen'], { uid: true });
            pending.delete(match.replyTo);
            recorded += 1;
          } catch (error) {
            this.logger.error('Falha ao registrar resposta de e-mail', { messageId: match.replyTo, error: error instanceof Error ? error.message : String(error) });
          }
        }
        this.logger.info('Sincronização de respostas de e-mail concluída', { pendentes: pendingRows.length, candidatos: uids.length, casadas: matches.length, registradas: recorded, duracaoMs: Date.now() - startedAt });
      } finally { lock.release(); }
    } catch (error) { this.logger.error('Falha ao sincronizar respostas de e-mail', { error: error instanceof Error ? error.message : String(error) }); }
    finally { await imap.logout().catch(() => undefined); }
  }
}
