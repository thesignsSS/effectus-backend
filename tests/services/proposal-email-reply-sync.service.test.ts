import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const imapState = vi.hoisted(() => ({
  instances: [] as unknown[],
  inbox: [] as { uid: number; inReplyTo?: string; from: string; source: string }[],
}));

const dbState = vi.hoisted(() => ({
  pending: [] as { message_id: string; proposal_id: string; broker_user_id: string; sent_at: string }[],
  gteArgs: [] as unknown[][],
  updates: [] as { values: unknown; filters: [string, unknown][] }[],
}));

vi.mock('imapflow', () => ({
  ImapFlow: class {
    search = vi.fn(async () => imapState.inbox.map((message) => message.uid));
    fetch = vi.fn(async function* (_range: unknown, _query: unknown, options?: { uid?: boolean }) {
      // Sem { uid: true } o imapflow trata a lista como posição na caixa, e UIDs recentes não existem.
      if (!options?.uid) return;
      for (const message of imapState.inbox) {
        yield { uid: message.uid, envelope: { inReplyTo: message.inReplyTo, from: [{ address: message.from }] }, headers: undefined };
      }
    });
    fetchOne = vi.fn(async (uid: string) => ({ source: Buffer.from(imapState.inbox.find((message) => String(message.uid) === uid)?.source ?? '') }));
    messageFlagsAdd = vi.fn(async () => true);
    connect = vi.fn(async () => undefined);
    getMailboxLock = vi.fn(async () => ({ release: vi.fn() }));
    logout = vi.fn(async () => undefined);
    constructor() { imapState.instances.push(this); }
  },
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      const filters: [string, unknown][] = [];
      let updateValues: unknown;
      const builder: Record<string, unknown> = {
        select: () => builder,
        is: (column: string, value: unknown) => { filters.push([column, value]); return builder; },
        gte: (...args: unknown[]) => { dbState.gteArgs.push(args); return builder; },
        eq: (column: string, value: unknown) => { filters.push([column, value]); return builder; },
        update: (values: unknown) => { updateValues = values; return builder; },
        then: (resolve: (value: unknown) => void) => {
          if (updateValues) {
            dbState.updates.push({ values: updateValues, filters });
            return resolve({ error: null });
          }
          return resolve({ data: dbState.pending, error: null });
        },
      };
      return builder;
    },
  }),
}));

import { ProposalEmailReplySyncService } from '../../src/app/services/proposal-email-reply-sync.service.js';

const DAY_MS = 24 * 60 * 60 * 1000;

function createService() {
  const proposalStore = { appendAuditComment: vi.fn(async () => undefined) };
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const service = new ProposalEmailReplySyncService(
    { user: 'integracao@example.com', appPassword: 'x', supabaseUrl: 'http://supabase.test', serviceRoleKey: 'k' },
    proposalStore as never,
    logger,
  );
  return { service, proposalStore, logger, run: () => (service as unknown as { sync(): Promise<void> }).sync() };
}

describe('ProposalEmailReplySyncService.sync', () => {
  beforeEach(() => {
    imapState.instances.length = 0;
    imapState.inbox = [];
    dbState.pending = [];
    dbState.gteArgs = [];
    dbState.updates = [];
  });

  it('não abre conexão IMAP quando não há e-mail pendente na janela', async () => {
    const { run } = createService();
    await run();
    expect(imapState.instances).toHaveLength(0);
  });

  it('consulta só pendentes dos últimos 5 dias', async () => {
    const { run } = createService();
    const before = Date.now();
    await run();
    const [column, iso] = dbState.gteArgs[0] as [string, string];
    expect(column).toBe('sent_at');
    expect(before - new Date(iso).getTime()).toBeGreaterThanOrEqual(5 * DAY_MS - 5000);
    expect(before - new Date(iso).getTime()).toBeLessThanOrEqual(5 * DAY_MS + 5000);
  });

  it('baixa o corpo só das respostas que casam e registra uma vez', async () => {
    const sentAt = new Date(Date.now() - 2 * DAY_MS).toISOString();
    dbState.pending = [{ message_id: '<enviado@x>', proposal_id: 'p1', broker_user_id: 'u1', sent_at: sentAt }];
    imapState.inbox = [
      { uid: 1, inReplyTo: '<outra-coisa@x>', from: 'spam@x.com', source: 'h\r\n\r\nnão é nosso' },
      { uid: 2, inReplyTo: '<enviado@x>', from: 'caixa@x.com', source: 'h\r\n\r\nAutorizado.\r\nOn Mon wrote:\r\n> citado' },
      { uid: 3, from: 'sem-reply@x.com', source: 'h\r\n\r\nnovo assunto' },
    ];
    const { run, proposalStore } = createService();
    await run();

    const imap = imapState.instances[0] as { search: ReturnType<typeof vi.fn>; fetchOne: ReturnType<typeof vi.fn>; messageFlagsAdd: ReturnType<typeof vi.fn> };
    expect(imap.search).toHaveBeenCalledWith({ since: new Date(sentAt) }, { uid: true });
    expect(imap.fetchOne).toHaveBeenCalledTimes(1);
    expect(imap.fetchOne.mock.calls[0]?.[0]).toBe('2');
    expect(proposalStore.appendAuditComment).toHaveBeenCalledTimes(1);
    expect(proposalStore.appendAuditComment).toHaveBeenCalledWith(expect.objectContaining({ proposalId: 'p1', actorUserId: 'u1', message: expect.stringContaining('Autorizado.') }));
    expect(proposalStore.appendAuditComment).not.toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('citado') }));
    expect(dbState.updates).toHaveLength(1);
    expect(dbState.updates[0]?.filters).toContainEqual(['message_id', '<enviado@x>']);
    expect(dbState.updates[0]?.filters).toContainEqual(['replied_at', null]);
    expect(imap.messageFlagsAdd).toHaveBeenCalledWith(2, ['\\Seen'], { uid: true });
  });

  it('segunda resposta ao mesmo envio não gera comentário duplicado', async () => {
    dbState.pending = [{ message_id: '<enviado@x>', proposal_id: 'p1', broker_user_id: 'u1', sent_at: new Date().toISOString() }];
    imapState.inbox = [
      { uid: 5, inReplyTo: '<enviado@x>', from: 'a@x.com', source: 'h\r\n\r\nprimeira' },
      { uid: 6, inReplyTo: '<enviado@x>', from: 'a@x.com', source: 'h\r\n\r\nsegunda' },
    ];
    const { run, proposalStore } = createService();
    await run();
    expect(proposalStore.appendAuditComment).toHaveBeenCalledTimes(1);
  });
});

describe('ProposalEmailReplySyncService.runIfScheduled', () => {
  afterEach(() => { vi.useRealTimers(); });

  function setup(utcIso: string) {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(utcIso));
    const { service } = createService();
    const internals = service as unknown as { runIfScheduled(): Promise<void>; sync(): Promise<void> };
    const sync = vi.spyOn(internals, 'sync').mockResolvedValue(undefined);
    return { internals, sync, at: (iso: string) => vi.setSystemTime(new Date(iso)) };
  }

  it('roda a cada 5 minutos, uma vez por faixa (14:03 SP = 17:03Z)', async () => {
    const { internals, sync, at } = setup('2026-12-02T17:03:00Z');
    await internals.runIfScheduled();
    at('2026-12-02T17:04:00Z');
    await internals.runIfScheduled();
    expect(sync).toHaveBeenCalledTimes(1);
    at('2026-12-02T17:05:00Z');
    await internals.runIfScheduled();
    expect(sync).toHaveBeenCalledTimes(2);
  });

  it('só roda das 10:00 às 17:59 (horário de São Paulo)', async () => {
    const { internals, sync, at } = setup('2026-12-02T12:30:00Z');
    await internals.runIfScheduled();
    at('2026-12-02T21:00:00Z');
    await internals.runIfScheduled();
    expect(sync).not.toHaveBeenCalled();
    at('2026-12-02T13:00:00Z');
    await internals.runIfScheduled();
    at('2026-12-02T20:59:00Z');
    await internals.runIfScheduled();
    expect(sync).toHaveBeenCalledTimes(2);
  });

  it('não começa uma rodada enquanto a anterior ainda está rodando', async () => {
    const { internals, sync, at } = setup('2026-12-02T17:00:00Z');
    let finish: () => void = () => undefined;
    sync.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    const first = internals.runIfScheduled();
    at('2026-12-02T17:05:00Z');
    await internals.runIfScheduled();
    expect(sync).toHaveBeenCalledTimes(1);
    finish();
    await first;
    at('2026-12-02T17:10:00Z');
    await internals.runIfScheduled();
    expect(sync).toHaveBeenCalledTimes(2);
  });
});
