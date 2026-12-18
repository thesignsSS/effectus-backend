import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const imapState = vi.hoisted(() => ({
  instances: [] as unknown[],
  inbox: [] as { uid: number; inReplyTo?: string; references?: string; from: string; source: string; messageId?: string; bodyStructure?: unknown }[],
  mailboxes: [] as { path: string; specialUse?: string }[],
  lockedMailbox: '',
}));

const dbState = vi.hoisted(() => ({
  pending: [] as { message_id: string; proposal_id: string; broker_user_id: string; subject: string; sent_at: string; replied_at?: string | null }[],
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
        yield { uid: message.uid, bodyStructure: message.bodyStructure, envelope: { messageId: message.messageId, inReplyTo: message.inReplyTo, from: [{ address: message.from }] }, headers: message.references ? Buffer.from(`References: ${message.references}\r\n`) : undefined };
      }
    });
    fetchOne = vi.fn(async (uid: string) => ({ source: Buffer.from(imapState.inbox.find((message) => String(message.uid) === uid)?.source ?? '') }));
    messageFlagsAdd = vi.fn(async () => true);
    connect = vi.fn(async () => undefined);
    getMailboxLock = vi.fn(async (path: string) => { imapState.lockedMailbox = path; return { release: vi.fn() }; });
    list = vi.fn(async () => imapState.mailboxes);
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
            return resolve({ data: [{ message_id: 'x' }], error: null });
          }
          return resolve({ data: dbState.pending, error: null });
        },
      };
      return builder;
    },
  }),
}));

import { emailAttachmentPrefix, isEmailAttachmentFilename, ProposalEmailReplySyncService } from '../../src/app/services/proposal-email-reply-sync.service.js';

const DAY_MS = 24 * 60 * 60 * 1000;

function mime(from: string, subject: string, body: string) {
  return [`From: ${from}`, `Subject: ${subject}`, 'Date: Tue, 02 Dec 2026 15:40:00 +0000', 'MIME-Version: 1.0', 'Content-Type: text/plain; charset="UTF-8"', '', body].join('\r\n');
}

function mimeWithPdf(from: string, subject: string, body: string, filename: string) {
  const pdf = Buffer.from('%PDF-1.4 extrato ficticio').toString('base64');
  return [
    `From: ${from}`, `Subject: ${subject}`, 'Date: Tue, 02 Dec 2026 15:40:00 +0000', 'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="b1"', '',
    '--b1', 'Content-Type: text/plain; charset="UTF-8"', '', body,
    '--b1', `Content-Type: application/pdf; name="${filename}"`, `Content-Disposition: attachment; filename="${filename}"`, 'Content-Transfer-Encoding: base64', '', pdf,
    '--b1', 'Content-Type: image/png; name="logo.png"', 'Content-Disposition: inline; filename="logo.png"', 'Content-ID: <logo>', 'Content-Transfer-Encoding: base64', '', Buffer.from('png').toString('base64'),
    '--b1--',
  ].join('\r\n');
}

const PDF_STRUCTURE = { type: 'multipart/mixed', childNodes: [{ type: 'text/plain' }, { type: 'application/pdf', disposition: 'attachment' }] };

function createService(notifier = { notifyAdminsAboutEmailReply: vi.fn(async () => []) }, withStorage = false, existingDocuments: { filename: string }[] = []) {
  const proposalStore = {
    appendAuditComment: vi.fn(async () => undefined),
    getById: vi.fn(async () => ({ documents: existingDocuments, incomeValidationDocuments: [], emailDocuments: [] })),
    getProposalContext: vi.fn(async () => ({ clientName: 'Cliente Ficticio' })),
    addDocuments: vi.fn(async () => undefined),
  };
  const storage = { upload: vi.fn(async (_file: Buffer, filename: string) => `supabase://docs/${filename}`) };
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const service = new ProposalEmailReplySyncService(
    { user: 'integracao@example.com', appPassword: 'x', supabaseUrl: 'http://supabase.test', serviceRoleKey: 'k' },
    proposalStore as never,
    logger,
    notifier,
    withStorage ? storage : undefined,
  );
  return { service, proposalStore, storage, logger, notifier, run: () => (service as unknown as { sync(): Promise<void> }).sync() };
}

describe('ProposalEmailReplySyncService.sync', () => {
  beforeEach(() => {
    imapState.instances.length = 0;
    imapState.inbox = [];
    imapState.mailboxes = [];
    imapState.lockedMailbox = '';
    dbState.pending = [];
    dbState.gteArgs = [];
    dbState.updates = [];
  });

  it('não abre conexão IMAP quando não há e-mail pendente na janela', async () => {
    const { run } = createService();
    await run();
    expect(imapState.instances).toHaveLength(0);
  });

  it('consulta pendentes dos últimos 15 dias', async () => {
    const { run } = createService();
    const before = Date.now();
    await run();
    const [column, iso] = dbState.gteArgs[0] as [string, string];
    expect(column).toBe('sent_at');
    expect(before - new Date(iso).getTime()).toBeGreaterThanOrEqual(15 * DAY_MS - 5000);
    expect(before - new Date(iso).getTime()).toBeLessThanOrEqual(15 * DAY_MS + 5000);
  });

  it('baixa o corpo só das respostas que casam, grava o texto limpo na linha e deixa só uma auditoria curta', async () => {
    const sentAt = new Date(Date.now() - 2 * DAY_MS).toISOString();
    dbState.pending = [{ message_id: '<enviado@x>', proposal_id: 'p1', broker_user_id: 'u1', subject: 'Autorizar QV', sent_at: sentAt }];
    imapState.inbox = [
      { uid: 1, inReplyTo: '<outra-coisa@x>', from: 'spam@x.com', source: mime('spam@x.com', 'Re: outro', 'não é nosso') },
      { uid: 2, inReplyTo: '<enviado@x>', from: 'caixa@x.com', source: mime('caixa@x.com', 'Re: Autorizar QV', 'Autorizado.\r\n\r\nEm ter., 2 de dez. de 2026 às 12:07, Elias <e@x.com> escreveu:\r\n> citado') },
      { uid: 3, from: 'sem-reply@x.com', source: mime('sem-reply@x.com', 'novo assunto', 'novo assunto') },
    ];
    const { run, proposalStore } = createService();
    await run();

    const imap = imapState.instances[0] as { search: ReturnType<typeof vi.fn>; fetchOne: ReturnType<typeof vi.fn>; messageFlagsAdd: ReturnType<typeof vi.fn> };
    expect(imap.search).toHaveBeenCalledWith({ since: new Date(sentAt) }, { uid: true });
    expect(imap.fetchOne).toHaveBeenCalledTimes(1);
    expect(imap.fetchOne.mock.calls[0]?.[0]).toBe('2');

    expect(dbState.updates).toHaveLength(1);
    expect(dbState.updates[0]?.values).toMatchObject({ reply_from: 'caixa@x.com', reply_subject: 'Re: Autorizar QV', reply_text: 'Autorizado.' });
    expect(dbState.updates[0]?.filters).toContainEqual(['message_id', '<enviado@x>']);
    expect(dbState.updates[0]?.filters).toContainEqual(['replied_at', null]);

    expect(proposalStore.appendAuditComment).toHaveBeenCalledTimes(1);
    const { message } = proposalStore.appendAuditComment.mock.calls[0]![0] as { message: string };
    expect(message).toBe('Resposta recebida de caixa@x.com ao e-mail "Autorizar QV".');
    expect(imap.messageFlagsAdd).toHaveBeenCalledWith(2, ['\\Seen'], { uid: true });
  });

  it('avisa os admins no sino quando registra a resposta', async () => {
    dbState.pending = [{ message_id: '<enviado@x>', proposal_id: 'p1', broker_user_id: 'u1', subject: 'Autorizar QV', sent_at: new Date().toISOString() }];
    imapState.inbox = [{ uid: 4, inReplyTo: '<enviado@x>', from: 'caixa@x.com', source: mime('caixa@x.com', 'Re: Autorizar QV', 'Ok.') }];
    const { run, notifier } = createService();
    await run();
    expect(notifier.notifyAdminsAboutEmailReply).toHaveBeenCalledTimes(1);
    expect(notifier.notifyAdminsAboutEmailReply).toHaveBeenCalledWith({ proposalId: 'p1', sender: 'caixa@x.com', subject: 'Autorizar QV' });
  });

  it('falha no aviso aos admins não impede marcar a resposta como lida', async () => {
    dbState.pending = [{ message_id: '<enviado@x>', proposal_id: 'p1', broker_user_id: 'u1', subject: 'Autorizar QV', sent_at: new Date().toISOString() }];
    imapState.inbox = [{ uid: 5, inReplyTo: '<enviado@x>', from: 'caixa@x.com', source: mime('caixa@x.com', 'Re: Autorizar QV', 'Ok.') }];
    const { run, logger } = createService({ notifyAdminsAboutEmailReply: vi.fn(async () => { throw new Error('check constraint'); }) });
    await run();
    const imap = imapState.instances[0] as { messageFlagsAdd: ReturnType<typeof vi.fn> };
    expect(imap.messageFlagsAdd).toHaveBeenCalledWith(5, ['\\Seen'], { uid: true });
    expect(logger.error).toHaveBeenCalledWith('Falha ao notificar admins sobre resposta de e-mail', expect.objectContaining({ proposalId: 'p1' }));
  });

  it('resposta em multipart/quoted-printable vira texto legível, sem cabeçalho MIME', async () => {
    dbState.pending = [{ message_id: '<enviado@x>', proposal_id: 'p1', broker_user_id: 'u1', subject: 'Autorizar QV', sent_at: new Date().toISOString() }];
    const source = [
      'From: Caixa <caixa@x.com>', 'Subject: Re: Autorizar QV', 'MIME-Version: 1.0',
      'Content-Type: multipart/alternative; boundary="b1"', '', '--b1',
      'Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: quoted-printable', '',
      'Autoriza=C3=A7=C3=A3o conclu=C3=ADda.', '', '--b1',
      'Content-Type: text/html; charset="UTF-8"', '', '<div>html</div>', '--b1--', '',
    ].join('\r\n');
    imapState.inbox = [{ uid: 9, inReplyTo: '<enviado@x>', from: 'caixa@x.com', source }];
    const { run } = createService();
    await run();
    expect(dbState.updates[0]?.values).toMatchObject({ reply_text: 'Autorização concluída.' });
  });

  it('resposta sem texto (só anexo) também é registrada, com texto vazio', async () => {
    dbState.pending = [{ message_id: '<enviado@x>', proposal_id: 'p1', broker_user_id: 'u1', subject: 'Autorizar QV', sent_at: new Date().toISOString() }];
    imapState.inbox = [{ uid: 4, inReplyTo: '<enviado@x>', from: 'caixa@x.com', source: mime('caixa@x.com', 'Re: Autorizar QV', '') }];
    const { run, proposalStore } = createService();
    await run();
    expect(dbState.updates[0]?.values).toMatchObject({ reply_text: null });
    expect(proposalStore.appendAuditComment).toHaveBeenCalledTimes(1);
  });

  it('procura em "Todos os e-mails" (resposta já lida e arquivada também conta)', async () => {
    dbState.pending = [{ message_id: '<enviado@x>', proposal_id: 'p1', broker_user_id: 'u1', subject: 'Desbloquear cadastro', sent_at: new Date().toISOString() }];
    imapState.mailboxes = [{ path: 'INBOX', specialUse: '\\Inbox' }, { path: '[Gmail]/Todos os e-mails', specialUse: '\\All' }];
    imapState.inbox = [{ uid: 7, inReplyTo: '<enviado@x>', from: 'ag4551@caixa.gov.br', source: mime('ag4551@caixa.gov.br', 'RES: Desbloquear cadastro', 'Desbloqueado.') }];
    const { run, proposalStore } = createService();
    await run();
    expect(imapState.lockedMailbox).toBe('[Gmail]/Todos os e-mails');
    expect(proposalStore.appendAuditComment).toHaveBeenCalledTimes(1);
  });

  it('sem pasta "Todos os e-mails", usa a Caixa de entrada', async () => {
    dbState.pending = [{ message_id: '<enviado@x>', proposal_id: 'p1', broker_user_id: 'u1', subject: 'x', sent_at: new Date().toISOString() }];
    imapState.inbox = [{ uid: 1, inReplyTo: '<enviado@x>', from: 'a@x.com', source: mime('a@x.com', 'Re: x', 'ok') }];
    const { run } = createService();
    await run();
    expect(imapState.lockedMailbox).toBe('INBOX');
  });

  it('resposta a outra mensagem da conversa casa pelo References', async () => {
    dbState.pending = [{ message_id: '<enviado@x>', proposal_id: 'p1', broker_user_id: 'u1', subject: 'Desbloquear cadastro', sent_at: new Date().toISOString() }];
    imapState.inbox = [{ uid: 8, inReplyTo: '<outra-da-conversa@caixa>', references: '<enviado@x>\r\n <outra-da-conversa@caixa>', from: 'ag4551@caixa.gov.br', source: mime('ag4551@caixa.gov.br', 'RES: Desbloquear cadastro', 'Cadastro desbloqueado.') }];
    const { run, proposalStore } = createService();
    await run();
    expect(dbState.updates[0]?.filters).toContainEqual(['message_id', '<enviado@x>']);
    expect(proposalStore.appendAuditComment).toHaveBeenCalledTimes(1);
  });

  it('mensagem enviada por nós na mesma conversa não conta como resposta', async () => {
    dbState.pending = [{ message_id: '<enviado@x>', proposal_id: 'p1', broker_user_id: 'u1', subject: 'x', sent_at: new Date().toISOString() }];
    imapState.inbox = [{ uid: 9, inReplyTo: '<enviado@x>', from: 'Integracao@Example.com', source: mime('integracao@example.com', 'Re: x', 'reforçando') }];
    const { run, proposalStore } = createService();
    await run();
    expect(proposalStore.appendAuditComment).not.toHaveBeenCalled();
  });

  it('segunda resposta ao mesmo envio não gera comentário duplicado', async () => {
    dbState.pending = [{ message_id: '<enviado@x>', proposal_id: 'p1', broker_user_id: 'u1', subject: 'Autorizar QV', sent_at: new Date().toISOString() }];
    imapState.inbox = [
      { uid: 5, inReplyTo: '<enviado@x>', from: 'a@x.com', source: mime('a@x.com', 'Re: x', 'primeira') },
      { uid: 6, inReplyTo: '<enviado@x>', from: 'a@x.com', source: mime('a@x.com', 'Re: x', 'segunda') },
    ];
    const { run, proposalStore } = createService();
    await run();
    expect(proposalStore.appendAuditComment).toHaveBeenCalledTimes(1);
  });
});

describe('ProposalEmailReplySyncService: anexos da agência', () => {
  beforeEach(() => {
    imapState.instances.length = 0;
    imapState.inbox = [];
    imapState.mailboxes = [];
    dbState.pending = [];
    dbState.updates = [];
  });

  it('guarda o PDF anexado na primeira resposta nos documentos da proposta (sem o logo do corpo)', async () => {
    dbState.pending = [{ message_id: '<enviado@x>', proposal_id: 'p1', broker_user_id: 'u1', subject: 'Extrato FGTS', sent_at: new Date().toISOString(), replied_at: null }];
    imapState.inbox = [{ uid: 7, messageId: '<resp1@caixa>', inReplyTo: '<enviado@x>', from: 'ag@x.com', bodyStructure: PDF_STRUCTURE, source: mimeWithPdf('ag@x.com', 'Re: Extrato FGTS', 'Segue extrato.', 'extrato fgts.pdf') }];
    const { run, proposalStore, storage } = createService(undefined, true);
    await run();

    expect(storage.upload).toHaveBeenCalledTimes(1);
    const [content, filename] = storage.upload.mock.calls[0]!;
    expect(content.toString()).toContain('%PDF-1.4');
    expect(filename).toMatch(/^email_[0-9a-f]{12}_1_extrato_fgts\.pdf$/);
    expect(proposalStore.addDocuments).toHaveBeenCalledWith(expect.objectContaining({ proposalId: 'p1', brokerUserId: 'u1', documentScope: 'proposal', skipAudit: true, documents: [expect.objectContaining({ originalFilename: 'extrato fgts.pdf', contentType: 'application/pdf' })] }));
    const { message } = proposalStore.appendAuditComment.mock.calls[0]![0] as { message: string };
    expect(message).toBe('Resposta recebida de ag@x.com ao e-mail "Extrato FGTS". Anexo guardado nos documentos da proposta: extrato fgts.pdf.');
  });

  it('extrato numa resposta seguinte (envio já respondido) também é guardado, uma vez só', async () => {
    dbState.pending = [{ message_id: '<enviado@x>', proposal_id: 'p1', broker_user_id: 'u1', subject: 'Extrato FGTS', sent_at: new Date().toISOString(), replied_at: new Date().toISOString() }];
    imapState.inbox = [
      { uid: 8, messageId: '<resp1@caixa>', inReplyTo: '<enviado@x>', from: 'ag@x.com', bodyStructure: { type: 'text/plain' }, source: mime('ag@x.com', 'Re: Extrato FGTS', 'Recebido, vou solicitar.') },
      { uid: 9, messageId: '<resp2@caixa>', inReplyTo: '<resp1@caixa>', references: '<enviado@x> <resp1@caixa>', from: 'ag@x.com', bodyStructure: PDF_STRUCTURE, source: mimeWithPdf('ag@x.com', 'Re: Extrato FGTS', 'Segue.', 'extrato.pdf') },
    ];
    const first = createService(undefined, true);
    await first.run();

    const imap = imapState.instances[0] as { fetchOne: ReturnType<typeof vi.fn> };
    expect(imap.fetchOne).toHaveBeenCalledTimes(1);
    expect(imap.fetchOne.mock.calls[0]?.[0]).toBe('9');
    expect(dbState.updates).toHaveLength(0);
    expect(first.proposalStore.addDocuments).toHaveBeenCalledTimes(1);
    const { message } = first.proposalStore.appendAuditComment.mock.calls[0]![0] as { message: string };
    expect(message).toBe('Anexo recebido de ag@x.com em resposta ao e-mail "Extrato FGTS". Anexo guardado nos documentos da proposta: extrato.pdf.');
    expect(first.notifier.notifyAdminsAboutEmailReply).toHaveBeenCalledTimes(1);

    // Próxima rodada: o arquivo já está na proposta, nada é baixado de novo.
    const savedName = (first.storage.upload.mock.calls[0]![1]) as string;
    const second = createService(undefined, true, [{ filename: savedName }]);
    await second.run();
    expect(second.storage.upload).not.toHaveBeenCalled();
    expect(second.proposalStore.appendAuditComment).not.toHaveBeenCalled();
  });

  it('sem armazenamento configurado, envios já respondidos nem abrem a caixa de e-mail', async () => {
    dbState.pending = [{ message_id: '<enviado@x>', proposal_id: 'p1', broker_user_id: 'u1', subject: 'Extrato FGTS', sent_at: new Date().toISOString(), replied_at: new Date().toISOString() }];
    const { run } = createService();
    await run();
    expect(imapState.instances).toHaveLength(0);
  });

  it('falha ao guardar o anexo não impede registrar a resposta', async () => {
    dbState.pending = [{ message_id: '<enviado@x>', proposal_id: 'p1', broker_user_id: 'u1', subject: 'Extrato FGTS', sent_at: new Date().toISOString(), replied_at: null }];
    imapState.inbox = [{ uid: 10, messageId: '<resp1@caixa>', inReplyTo: '<enviado@x>', from: 'ag@x.com', bodyStructure: PDF_STRUCTURE, source: mimeWithPdf('ag@x.com', 'Re: Extrato FGTS', 'Segue.', 'extrato.pdf') }];
    const { run, storage, proposalStore, logger } = createService(undefined, true);
    storage.upload.mockRejectedValueOnce(new Error('storage fora'));
    await run();
    expect(dbState.updates).toHaveLength(1);
    expect(proposalStore.appendAuditComment).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith('Falha ao guardar anexos de resposta por e-mail', expect.anything());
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

  it('roda a cada 3 minutos, uma vez por faixa (14:03 SP = 17:03Z)', async () => {
    const { internals, sync, at } = setup('2026-12-02T17:03:00Z');
    await internals.runIfScheduled();
    at('2026-12-02T17:04:00Z');
    await internals.runIfScheduled();
    expect(sync).toHaveBeenCalledTimes(1);
    at('2026-12-02T17:06:00Z');
    await internals.runIfScheduled();
    expect(sync).toHaveBeenCalledTimes(2);
  });

  it('só roda das 07:00 às 20:59 (horário de São Paulo)', async () => {
    const { internals, sync, at } = setup('2026-12-02T09:30:00Z');
    await internals.runIfScheduled();
    at('2026-12-03T00:00:00Z');
    await internals.runIfScheduled();
    expect(sync).not.toHaveBeenCalled();
    at('2026-12-02T10:00:00Z');
    await internals.runIfScheduled();
    at('2026-12-02T23:59:00Z');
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

describe('isEmailAttachmentFilename', () => {
  it('reconhece só os documentos guardados de anexo de resposta por e-mail', () => {
    expect(isEmailAttachmentFilename(`${emailAttachmentPrefix('<abc@caixa.gov.br>')}1_extrato.pdf`)).toBe(true);
    expect(isEmailAttachmentFilename('extrato fgts.pdf')).toBe(false);
    expect(isEmailAttachmentFilename('email_marketing.pdf')).toBe(false);
    expect(isEmailAttachmentFilename(null)).toBe(false);
  });
});
