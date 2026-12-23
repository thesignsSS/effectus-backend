import { describe, expect, it, vi } from 'vitest';
import {
  AGENCY_EMAIL,
  buildPendingReason,
  CaixaAgreementLetterService,
  isAgreementLetter,
  isOtherAgreementBlock,
  looksLikeAgreementLetter,
  MISSING_LETTER_PENDING_REASON,
  REPEATED_PENDING_PREFIX,
  RESOLVED_PENDING_COMMENT,
} from '../../src/app/services/caixa-agreement-letter.service.js';

const doc = (id: string, originalFilename: string) => ({
  id,
  filename: originalFilename,
  originalFilename,
  displayName: originalFilename,
  contentType: 'application/pdf',
  sizeBytes: 10,
  uploadedAt: '2026-12-08T10:00:00Z',
  uploadedByUserId: null,
  uploadedByName: 'Corretor',
  isUploadedByProposalOwner: true,
  storageLocation: `pasta/${originalFilename}`,
  documentScope: 'proposal' as const,
});

function setup(
  options: {
    documents?: ReturnType<typeof doc>[];
    comments?: unknown[];
    admins?: string[];
    status?: string;
    pendingReason?: string;
    /** Texto lido do documento anexado (null = não deu para ler). */
    readText?: string | null;
    /** Resposta da IA ao olhar o documento (undefined = IA indisponível). */
    aiSays?: boolean;
  } = {},
) {
  const proposal = {
    status: options.status ?? 'em_analise',
    pendingReason: options.pendingReason ?? '',
    client: { name: 'Celimara da Silva Farias', cpf: '07648924366', phone: '', email: '' },
    comments: options.comments ?? [],
    documents: options.documents ?? [doc('d1', 'RG.pdf'), doc('d2', 'Carta de cancelamento.pdf')],
    emailDocuments: [doc('e1', 'carta resposta agencia.pdf')],
  };
  const proposalStore = {
    getById: vi.fn(async () => proposal),
    appendAuditComment: vi.fn(async () => undefined),
    update: vi.fn(async () => ({ effects: { proposalCode: 'PROP-581', brokerUserId: 'broker-1', statusChangedTo: 'pendente' } })),
  };
  const storage = { download: vi.fn(async () => Buffer.from('pdf')) };
  const email = { send: vi.fn(async () => ['<id@x>']) };
  const replySync = { trackSent: vi.fn(async () => undefined) };
  const notifications = {
    listAdminUserIds: vi.fn(async () => options.admins ?? ['admin-1']),
    notifyBrokerAboutStatusChanged: vi.fn(async () => []),
  };
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const reader = {
    execute: vi.fn(async () =>
      options.readText === null || options.readText === undefined
        ? undefined
        : { text: options.readText, visionInputs: [] },
    ),
  };
  const classifier = { isAgreementLetter: vi.fn(async () => options.aiSays) };
  const service = new CaixaAgreementLetterService(
    proposalStore as never,
    storage as never,
    email as never,
    replySync as never,
    notifications as never,
    logger as never,
    reader as never,
    classifier as never,
  );
  return { service, proposalStore, storage, email, replySync, notifications, reader, classifier };
}

describe('carta de cancelamento (cliente com outro convênio)', () => {
  it('reconhece o bloqueio e o arquivo da carta', () => {
    expect(isOtherAgreementBlock('Cliente já está sendo atendido por outro convênio no CAIXA Aqui.')).toBe(true);
    expect(isOtherAgreementBlock('Cliente com restrição: CADASTRO BLOQUEADO.')).toBe(false);
    expect(isAgreementLetter(doc('1', 'Carta Cancelamento Celimara.PDF'))).toBe(true);
    expect(isAgreementLetter(doc('1', 'cancelamento.jpg'))).toBe(true);
    expect(isAgreementLetter(doc('1', 'RG frente.pdf'))).toBe(false);
  });

  it('envia a carta para a agência, acompanha a resposta e registra no histórico', async () => {
    const { service, email, replySync, proposalStore } = setup();
    const info = await service.sendForProposal('p1');

    expect(email.send).toHaveBeenCalledTimes(1);
    const sent = email.send.mock.calls[0][0];
    expect(sent.to).toEqual([AGENCY_EMAIL]);
    expect(sent.subject).toBe('Desbloquear cadastro');
    // Mesmo texto do modelo "Desbloquear Cadastro" do site.
    expect(sent.text).toBe('Bom Dia,\n\nCelimara da Silva Farias\n07648924366\n\nAt,\nRafael Ribeiro');
    expect(sent.attachments.map((a: { filename: string }) => a.filename)).toEqual(['Carta de cancelamento.pdf']);
    expect(replySync.trackSent).toHaveBeenCalledWith(expect.objectContaining({ proposalId: 'p1', subject: 'Desbloquear cadastro' }));
    expect(proposalStore.appendAuditComment).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'email', actorName: 'Robô CAIXA', attachments: [{ id: 'd2', filename: 'Carta de cancelamento.pdf' }] }),
    );
    expect(info).toContain('Carta de cancelamento enviada');
  });

  it('sem carta nos documentos: não envia, põe em Pendente pedindo a carta e avisa o corretor', async () => {
    const { service, email, proposalStore, notifications } = setup({ documents: [doc('d1', 'RG.pdf')] });
    const info = await service.sendForProposal('p1');

    expect(email.send).not.toHaveBeenCalled();
    expect(proposalStore.update).toHaveBeenCalledWith({
      proposalId: 'p1',
      brokerUserId: 'admin-1',
      status: 'pendente',
      pendingReason: MISSING_LETTER_PENDING_REASON,
      actorName: 'Robô CAIXA',
    });
    expect(notifications.notifyBrokerAboutStatusChanged).toHaveBeenCalledWith(
      expect.objectContaining({ brokerUserId: 'broker-1', nextStatus: 'pendente' }),
    );
    expect(info).toContain('a proposta foi para Pendente');
  });

  it('sem carta e já pendente: troca o motivo da pendência pelo pedido da carta', async () => {
    const { service, proposalStore } = setup({ documents: [], status: 'pendente', pendingReason: 'Outro motivo' });
    await service.sendForProposal('p1');

    expect(proposalStore.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'pendente', pendingReason: MISSING_LETTER_PENDING_REASON, actorName: 'Robô CAIXA' }),
    );
    expect(proposalStore.appendAuditComment).not.toHaveBeenCalled();
  });

  it('não manda de novo se já foi enviada', async () => {
    const { service, email } = setup({
      comments: [
        {
          scope: 'email',
          createdAt: '2026-12-08T15:00:00Z',
          message: 'E-mail "Desbloquear cadastro" enviado para "x". Anexos: "CARTA CANCELAMENTO CELIMARA.pdf".',
        },
      ],
    });
    const info = await service.sendForProposal('p1');

    expect(email.send).not.toHaveBeenCalled();
    expect(info).toContain('já foi enviada');
  });

  it('"Desbloquear cadastro" mandado antes sem carta (outro motivo) não impede o envio', async () => {
    const { service, email } = setup({
      comments: [{ scope: 'email', createdAt: '2026-12-01T15:00:00Z', message: 'E-mail "Desbloquear cadastro" enviado para "x".' }],
    });
    await service.sendForProposal('p1');

    expect(email.send).toHaveBeenCalledTimes(1);
  });

  it('falha no envio vira aviso, sem derrubar o resultado do robô', async () => {
    const { service, email } = setup();
    email.send.mockRejectedValueOnce(new Error('SMTP fora do ar'));
    const info = await service.sendForProposal('p1');

    expect(info).toContain('Não consegui enviar a carta de cancelamento (SMTP fora do ar)');
  });
});

describe('documentos que faltam: pendência para o corretor', () => {
  const issues = ['Comprovante de endereço de 09/2026: tem mais de 60 dias, mande um mais recente.'];
  const awaitingLetter = [{ message: MISSING_LETTER_PENDING_REASON, createdAt: '2026-12-10T10:00:00Z' }];

  it('leitura achou falta: comenta a lista e põe em Pendente', async () => {
    const { service, proposalStore, notifications } = setup({ documents: [doc('d1', 'RG.pdf')] });
    await service.requestDocuments('p1', issues);

    expect(proposalStore.update).toHaveBeenCalledWith({
      proposalId: 'p1',
      brokerUserId: 'admin-1',
      status: 'pendente',
      pendingReason: buildPendingReason(issues, false),
      actorName: 'Robô CAIXA',
    });
    const reason = buildPendingReason(issues, false);
    expect(reason).toContain(`- ${issues[0]}`);
    expect(reason).not.toContain('carta de cancelamento');
    expect(notifications.notifyBrokerAboutStatusChanged).toHaveBeenCalled();
  });

  it('já bloqueado esperando a carta: pede a carta junto com os documentos', async () => {
    const { service, proposalStore } = setup({ documents: [doc('d1', 'RG.pdf')], status: 'pendente', comments: awaitingLetter });
    await service.requestDocuments('p1', issues);

    const message = proposalStore.update.mock.calls[0][0].pendingReason as string;
    expect(message).toContain(issues[0]);
    expect(message).toContain('Anexe na proposta a carta de cancelamento');
  });

  it('mesmo pedido já feito ou etapa adiantada: não mexe', async () => {
    const repeated = setup({
      documents: [doc('d1', 'RG.pdf')],
      status: 'pendente',
      pendingReason: buildPendingReason(issues, false),
    });
    await repeated.service.requestDocuments('p1', issues);
    expect(repeated.proposalStore.update).not.toHaveBeenCalled();
    expect(repeated.proposalStore.appendAuditComment).not.toHaveBeenCalled();

    const approved = setup({ status: 'aprovado' });
    await approved.service.requestDocuments('p1', issues);
    expect(approved.proposalStore.update).not.toHaveBeenCalled();
  });

  it('reenviado sem resolver: aviso curto apontando o pedido anterior, sem repetir a lista', async () => {
    const full = buildPendingReason(issues, false);
    const { service, proposalStore } = setup({
      documents: [doc('d1', 'RG.pdf')],
      status: 'em_analise',
      comments: [
        { type: 'pending_reason', authorName: 'Robô CAIXA', createdAt: '2026-12-22T19:46:00Z', message: full },
        { type: 'resubmission', authorName: 'Corretor', createdAt: '2026-12-23T11:00:00Z', message: 'Reenviada' },
      ],
    });
    await service.requestDocuments('p1', issues);

    const reason = proposalStore.update.mock.calls[0][0].pendingReason as string;
    expect(reason.startsWith(REPEATED_PENDING_PREFIX)).toBe(true);
    expect(reason).toContain('(22/12, 16:46)');
    expect(reason).toContain(issues[0].split(':')[0]);
    expect(reason).not.toContain(issues[0]);
  });

  it('pedido diferente do anterior: manda a lista completa', async () => {
    const { service, proposalStore } = setup({
      documents: [doc('d1', 'RG.pdf')],
      comments: [{ type: 'pending_reason', authorName: 'Robô CAIXA', createdAt: '2026-12-22T19:46:00Z', message: 'Outro pedido' }],
    });
    await service.requestDocuments('p1', issues);
    expect(proposalStore.update.mock.calls[0][0].pendingReason).toBe(buildPendingReason(issues, false));
  });

  it('aviso curto já dado e reenviado de novo: compara com o pedido completo e não volta a lista', async () => {
    const full = buildPendingReason(issues, true);
    const { service, proposalStore } = setup({
      documents: [doc('d1', 'RG.pdf')],
      comments: [
        { type: 'pending_reason', authorName: 'Robô CAIXA', createdAt: '2026-12-22T19:46:00Z', message: full },
        { type: 'pending_reason', authorName: 'Robô CAIXA', createdAt: '2026-12-23T11:00:00Z', message: REPEATED_PENDING_PREFIX + ': x.' },
      ],
    });
    await service.requestDocuments('p1', issues);
    const reason = proposalStore.update.mock.calls[0][0].pendingReason as string;
    expect(reason.startsWith(REPEATED_PENDING_PREFIX)).toBe(true);
    // A proposta continua esperando a carta: o texto que o sistema acompanha fica.
    expect(reason).toContain('Anexe na proposta a carta de cancelamento');
  });

  it('documento que não está nos anexos: explica como mandar de novo', () => {
    const reason = buildPendingReason(['Documento de identidade com foto (RG ou CNH): não está nos anexos.'], false);
    expect(reason).toContain('mande de novo com o nome do documento no arquivo');
    expect(buildPendingReason(issues, false)).not.toContain('mande de novo com o nome');
  });

  it('bloqueado sem carta: pede a carta e os documentos num pedido só', async () => {
    const { service, email, proposalStore } = setup({ documents: [doc('d1', 'RG.pdf')] });
    await service.sendForProposal('p1', [], issues);

    expect(email.send).not.toHaveBeenCalled();
    const reason = proposalStore.update.mock.calls[0][0].pendingReason as string;
    expect(reason).toBe(buildPendingReason(issues, true));
    expect(reason).toContain(issues[0]);
    expect(reason).toContain('Anexe na proposta a carta de cancelamento');
  });

  it('bloqueado com a carta: manda a carta para a agência e põe em Pendente com os documentos', async () => {
    const { service, email, proposalStore } = setup();
    const info = await service.sendForProposal('p1', [], issues);

    expect(email.send).toHaveBeenCalledTimes(1);
    expect(proposalStore.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'pendente', pendingReason: buildPendingReason(issues, false) }),
    );
    expect(info).toContain('Carta de cancelamento enviada');
    expect(info).toContain('Pendente');
  });
});

describe('carta sem "carta" no nome: reconhece pelo texto de sempre', () => {
  // Texto fictício no modelo que os clientes escrevem à mão.
  const handwritten =
    'EU, MARIA FICTICIA DA SILVA, CPF: 000.000.000-00 AUTORIZO O CANCCLAMENTO DA MINHA AUALIACAO ATIUA PARA QUE POSSA FAZER UMA NOUA. DATA: 01.01.2026 ASS.: Maria';

  it('reconhece o modelo, mesmo com erros do OCR', () => {
    expect(looksLikeAgreementLetter(handwritten)).toBe(true);
    expect(looksLikeAgreementLetter('Eu autorizo o cancelamento da minha avaliação ativa para que possa fazer uma nova.')).toBe(true);
    // OCR ruim de letra de mão (texto fictício no mesmo estilo).
    expect(looksLikeAgreementLetter('TO MARIA FICTICIA, CPF é 000 -00 PAITORIZO E CAMMELAMENTO pa mona avaliação ANVA PARA QUE possfh FAZER (QUA poUA')).toBe(true);
    expect(looksLikeAgreementLetter('CONTRACHEQUE Total de vencimentos 3.000,00')).toBe(false);
    expect(looksLikeAgreementLetter('Laudo de avaliação do imóvel: fazer vistoria')).toBe(false);
  });

  it('bloqueado: acha a carta numa foto sem nome e manda para a agência com os documentos pendentes', async () => {
    const { service, email, proposalStore, reader } = setup({
      documents: [doc('d1', 'RG.pdf'), doc('d2', 'WhatsApp Image 2026-01-01.jpeg')],
      readText: handwritten,
    });
    const info = await service.sendForProposal('p1', [], ['Comprovante de endereço: não está nos anexos.']);

    // Só a foto sem tipo pelo nome é lida; o RG não.
    expect(reader.execute).toHaveBeenCalledTimes(1);
    expect(email.send).toHaveBeenCalledTimes(1);
    expect(email.send.mock.calls[0][0].attachments.map((a: { filename: string }) => a.filename)).toEqual([
      'WhatsApp Image 2026-01-01.jpeg',
    ]);
    expect(proposalStore.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'pendente', pendingReason: expect.not.stringContaining('Carta de cancelamento:') }),
    );
    expect(info).toContain('Carta de cancelamento enviada');
  });

  it('a foto não é a carta: pede a carta junto com os documentos', async () => {
    const { service, email, proposalStore } = setup({
      documents: [doc('d2', 'WhatsApp Image 2026-01-01.jpeg')],
      readText: 'CONTA DE ENERGIA consumo 150 kWh unidade consumidora',
      aiSays: false,
    });
    await service.sendForProposal('p1', [], ['Comprovante de endereço: não está nos anexos.']);

    expect(email.send).not.toHaveBeenCalled();
    expect(proposalStore.update.mock.calls[0][0].pendingReason).toContain('Anexe na proposta a carta de cancelamento');
  });
});

describe('carta anexada pelo corretor', () => {
  const waiting = { scope: null, createdAt: '2026-12-09T10:00:00Z', message: MISSING_LETTER_PENDING_REASON };
  const added = (name: string) => [{ storageLocation: `pasta/${name}`, originalFilename: name, buffer: Buffer.from('x') }];

  it('arquivo com "carta" no nome: manda para a agência com o modelo Desbloquear cadastro', async () => {
    const { service, email, proposalStore } = setup({
      comments: [waiting],
      documents: [doc('d1', 'RG.pdf'), doc('d3', 'CARTA.pdf')],
    });
    await service.onDocumentsAdded('p1', added('CARTA.pdf'));

    expect(email.send).toHaveBeenCalledTimes(1);
    expect(email.send.mock.calls[0][0]).toMatchObject({ to: [AGENCY_EMAIL], subject: 'Desbloquear cadastro' });
    expect(email.send.mock.calls[0][0].attachments.map((a: { filename: string }) => a.filename)).toEqual(['CARTA.pdf']);
    expect(proposalStore.appendAuditComment).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'email', message: expect.stringContaining('(carta de cancelamento)') }),
    );
  });

  it('nome qualquer, mas o texto é da carta: manda só esse arquivo', async () => {
    const { service, email } = setup({
      comments: [waiting],
      documents: [doc('d1', 'RG.pdf'), doc('d3', 'scan001.pdf')],
      readText: 'Eu, Fulano, solicito o cancelamento do atendimento pelo correspondente Caixa Aqui (outro convênio).',
    });
    await service.onDocumentsAdded('p1', added('scan001.pdf'));

    expect(email.send).toHaveBeenCalledTimes(1);
    expect(email.send.mock.calls[0][0].attachments.map((a: { filename: string }) => a.filename)).toEqual(['scan001.pdf']);
  });

  it('documento que não é a carta: não manda nada', async () => {
    const { service, email, proposalStore } = setup({
      comments: [waiting],
      documents: [doc('d1', 'RG.pdf'), doc('d3', 'comprovante.pdf')],
      readText: 'Comprovante de residência - conta de energia - endereço do cliente, valor da fatura.',
    });
    await service.onDocumentsAdded('p1', added('comprovante.pdf'));

    expect(email.send).not.toHaveBeenCalled();
    expect(proposalStore.appendAuditComment).not.toHaveBeenCalled();
  });

  it('não deu para ler: avisa o admin nos comentários e não manda', async () => {
    const { service, email, proposalStore } = setup({
      comments: [waiting],
      documents: [doc('d1', 'RG.pdf'), doc('d3', 'foto.jpg')],
      readText: null,
    });
    await service.onDocumentsAdded('p1', added('foto.jpg'));

    expect(email.send).not.toHaveBeenCalled();
    expect(proposalStore.appendAuditComment).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('não consegui ler') }),
    );
  });

  it('proposta que não está esperando a carta: ignora', async () => {
    const { service, email, reader } = setup({ documents: [doc('d3', 'CARTA.pdf')] });
    await service.onDocumentsAdded('p1', added('CARTA.pdf'));

    expect(email.send).not.toHaveBeenCalled();
    expect(reader.execute).not.toHaveBeenCalled();
  });

  it('carta já enviada: não manda de novo', async () => {
    const { service, email } = setup({
      comments: [
        waiting,
        { scope: 'email', createdAt: '2026-12-09T11:00:00Z', message: 'E-mail "Desbloquear cadastro" enviado para "x". Anexos: "scan.pdf" (carta de cancelamento).' },
      ],
      documents: [doc('d3', 'CARTA 2.pdf')],
    });
    await service.onDocumentsAdded('p1', added('CARTA 2.pdf'));

    expect(email.send).not.toHaveBeenCalled();
  });

  it('reconhece o texto da carta', () => {
    expect(looksLikeAgreementLetter('SOLICITAÇÃO DE CANCELAMENTO - Convênio CAIXA AQUI')).toBe(true);
    expect(looksLikeAgreementLetter('Certidão de nascimento')).toBe(false);
    expect(looksLikeAgreementLetter('Cancelamento de cartão de crédito')).toBe(false);
  });
});

describe('carta: IA olha a foto e renomear também conta', () => {
  const waiting = { scope: null, createdAt: '2026-12-09T10:00:00Z', message: MISSING_LETTER_PENDING_REASON };
  const photo = [{ storageLocation: 'pasta/WhatsApp Image.jpeg', originalFilename: 'WhatsApp Image.jpeg', buffer: Buffer.from('x') }];

  it('foto de carta escrita à mão (OCR não lê): a IA reconhece e a carta vai para a agência', async () => {
    const { service, email, classifier } = setup({
      comments: [waiting],
      documents: [doc('d1', 'RG.pdf'), doc('d3', 'WhatsApp Image.jpeg')],
      readText: null,
      aiSays: true,
    });
    await service.onDocumentsAdded('p1', photo);

    expect(classifier.isAgreementLetter).toHaveBeenCalledTimes(1);
    expect(email.send).toHaveBeenCalledTimes(1);
    expect(email.send.mock.calls[0][0].attachments.map((a: { filename: string }) => a.filename)).toEqual(['WhatsApp Image.jpeg']);
  });

  it('a IA diz que não é a carta: não manda nem comenta', async () => {
    const { service, email, proposalStore } = setup({
      comments: [waiting],
      documents: [doc('d3', 'WhatsApp Image.jpeg')],
      readText: null,
      aiSays: false,
    });
    await service.onDocumentsAdded('p1', photo);

    expect(email.send).not.toHaveBeenCalled();
    expect(proposalStore.appendAuditComment).not.toHaveBeenCalled();
  });

  it('renomeou para "Carta de cancelamento": manda a carta pelo nome novo', async () => {
    const renamed = { ...doc('d3', 'WhatsApp Image.jpeg'), displayName: 'Carta de cancelamento' };
    const { service, email } = setup({ comments: [waiting], documents: [doc('d1', 'RG.pdf'), renamed] });
    await service.onDocumentRenamed('p1', 'Carta de cancelamento');

    expect(email.send).toHaveBeenCalledTimes(1);
    expect(email.send.mock.calls[0][0].attachments.map((a: { filename: string }) => a.filename)).toEqual(['WhatsApp Image.jpeg']);
  });

  it('renomear para outro nome, ou sem a proposta esperar a carta: não faz nada', async () => {
    const waitingSetup = setup({ comments: [waiting] });
    await waitingSetup.service.onDocumentRenamed('p1', 'RG frente');
    expect(waitingSetup.proposalStore.getById).not.toHaveBeenCalled();

    const notWaiting = setup({ documents: [doc('d3', 'Carta.pdf')] });
    await notWaiting.service.onDocumentRenamed('p1', 'Carta');
    expect(notWaiting.email.send).not.toHaveBeenCalled();
  });
});

describe('resposta da agência: desbloqueou?', () => {
  it('reconhece desbloqueio e recusa negativa', async () => {
    const { isUnblockedReply } = await import('../../src/app/services/caixa-agreement-letter.service.js');
    expect(isUnblockedReply('Desbloquear cadastro', 'Cadastro desbloqueado')).toBe(true);
    expect(isUnblockedReply('Desbloquear cadastro', 'Bom dia! Já foi liberado. Att')).toBe(true);
    expect(isUnblockedReply('Desbloquear cadastro', 'Convênio anterior cancelado, pode seguir.')).toBe(true);
    expect(isUnblockedReply('Desbloquear cadastro', 'Não foi desbloqueado: carta sem assinatura.')).toBe(false);
    expect(isUnblockedReply('Desbloquear cadastro', 'Recebido, vamos analisar.')).toBe(false);
    expect(isUnblockedReply('Avaliação com erro', 'Liberado')).toBe(false);
  });
});

describe('clearRobotPending (pendências resolvidas)', () => {
  const robotPending = { type: 'pending_reason', authorName: 'Robô CAIXA', message: 'Renda informal do cliente: falta informar qual a atividade.' };

  it('pendência do robô: volta para Em análise, comenta e avisa o corretor', async () => {
    const { service, proposalStore, notifications } = setup({ status: 'pendente', comments: [robotPending] });
    expect(await service.clearRobotPending('p1')).toBe(true);
    expect(proposalStore.update).toHaveBeenCalledWith(
      expect.objectContaining({ proposalId: 'p1', status: 'em_analise', commentMessage: RESOLVED_PENDING_COMMENT, actorName: 'Robô CAIXA' }),
    );
    expect(notifications.notifyBrokerAboutStatusChanged).toHaveBeenCalled();
  });

  it('pendência posta por uma pessoa: não mexe', async () => {
    const { service, proposalStore } = setup({
      status: 'pendente',
      comments: [robotPending, { type: 'pending_reason', authorName: 'Rafael', message: 'Falta a matrícula.' }],
    });
    expect(await service.clearRobotPending('p1')).toBe(false);
    expect(proposalStore.update).not.toHaveBeenCalled();
  });

  it('ainda esperando a carta de cancelamento: não mexe', async () => {
    const { service, proposalStore } = setup({
      status: 'pendente',
      pendingReason: MISSING_LETTER_PENDING_REASON,
      documents: [doc('d1', 'RG.pdf')],
      comments: [{ ...robotPending, message: MISSING_LETTER_PENDING_REASON }],
    });
    expect(await service.clearRobotPending('p1')).toBe(false);
    expect(proposalStore.update).not.toHaveBeenCalled();
  });

  it('proposta fora de Pendente: não mexe', async () => {
    const { service, proposalStore } = setup({ status: 'em_analise', comments: [robotPending] });
    expect(await service.clearRobotPending('p1')).toBe(false);
    expect(proposalStore.update).not.toHaveBeenCalled();
  });
});
