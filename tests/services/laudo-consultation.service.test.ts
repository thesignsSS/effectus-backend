import { describe, expect, it } from 'vitest';
import {
  LaudoConsultation,
  LaudoConsultationPatch,
  LaudoConsultationStore,
} from '../../src/app/domain/interfaces/laudo-consultation-store.interface.js';
import {
  LaudoConsultationService,
  laudoResultComment,
  normalizeCartorio,
  normalizeMatricula,
} from '../../src/app/services/laudo-consultation.service.js';

class MemoryStore implements LaudoConsultationStore {
  items: LaudoConsultation[] = [];

  async create(input: {
    matricula: string;
    cartorio: string;
    referencia: string | null;
    requestedBy: string;
    requestedByName: string;
  }): Promise<LaudoConsultation> {
    const now = new Date().toISOString();
    const item: LaudoConsultation = {
      id: `id-${this.items.length + 1}`,
      matricula: input.matricula,
      cartorio: input.cartorio,
      referencia: input.referencia,
      status: 'queued',
      resultMessage: null,
      result: null,
      comments: [],
      attachments: [],
      attempts: 0,
      requestedBy: input.requestedBy,
      requestedByName: input.requestedByName,
      claimedAt: null,
      finishedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.items.push(item);
    return item;
  }

  async getById(id: string) {
    return this.items.find((item) => item.id === id) ?? null;
  }

  async list() {
    return [...this.items].reverse();
  }

  async update(id: string, patch: LaudoConsultationPatch) {
    const index = this.items.findIndex((item) => item.id === id);
    const cleaned = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
    this.items[index] = { ...this.items[index], ...cleaned };
    return this.items[index];
  }

  async claimNext() {
    const next = this.items.find((item) => item.status === 'queued');

    if (!next) {
      return null;
    }

    return this.update(next.id, {
      status: 'running',
      attempts: next.attempts + 1,
      claimedAt: new Date().toISOString(),
    });
  }

  async requeueStale(before: Date) {
    let count = 0;

    for (const item of this.items) {
      if (item.status === 'running' && item.claimedAt && new Date(item.claimedAt) < before) {
        item.status = 'queued';
        count += 1;
      }
    }

    return count;
  }
}

const logger = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined };

function setup() {
  const store = new MemoryStore();
  const uploads: string[] = [];
  const storage = {
    upload: async (_file: Buffer, filename: string) => {
      uploads.push(filename);
      return `storage/${filename}`;
    },
    download: async () => Buffer.from('png'),
  };
  const service = new LaudoConsultationService(
    { runningTimeoutMs: 10 * 60 * 1000, robotOfflineAfterMs: 3 * 60 * 1000, maxAttempts: 3 },
    store,
    storage,
    logger as never,
  );
  return { store, service, uploads };
}

const RESULT = {
  ordemServico: '0000.0000.000000000/2026.01.01',
  situacaoLaudo: 'Válido',
  dataPecaTecnica: '18/08/2026',
  dataValidade: '13/02/2027',
  prazoValidade: '180 dias',
  valorAtribuido: 'R$ 150.000,00',
  valorCompraVenda: 'R$ 160.000,00',
  cidadeUf: 'FORTALEZA/CE',
};

describe('consulta de laudo', () => {
  it('normaliza matrícula e cartório no formato do SIOPI', () => {
    expect(normalizeMatricula('12.345')).toBe('12345');
    expect(normalizeCartorio('019307')).toBe('01930-7');
    expect(normalizeCartorio('1930-7')).toBe('01930-7');
    expect(() => normalizeMatricula('abc')).toThrow(/Matrícula inválida/);
    expect(() => normalizeCartorio('1')).toThrow(/Cartório inválido/);
  });

  it('só entrega pedido ao robô com o SIOPI logado', async () => {
    const { service } = setup();
    await service.create({ matricula: '12345', cartorio: '01930-7', userId: 'u1', userName: 'Admin' });

    expect(await service.claimForRobot('logged_out', null)).toBeNull();
    expect(service.siopiStatus().state).toBe('logged_out');

    const job = await service.claimForRobot('ready', null);
    expect(job?.status).toBe('running');
    expect(job?.attempts).toBe(1);
    expect(service.siopiStatus().state).toBe('ready');
  });

  it('ao concluir, guarda o resultado, anexa o print e comenta valor e validade', async () => {
    const { service, uploads } = setup();
    const created = await service.create({ matricula: '12345', cartorio: '01930-7', userId: 'u1', userName: 'Admin' });
    await service.claimForRobot('ready', null);

    const done = await service.reportRobotResult({
      id: created.id,
      status: 'completed',
      message: 'Laudo lido.',
      result: RESULT,
      screenshotBase64: Buffer.from('png').toString('base64'),
    });

    expect(done.status).toBe('completed');
    expect(done.result?.valorAtribuido).toBe('R$ 150.000,00');
    expect(done.attachments).toHaveLength(1);
    expect(done.attachments[0]).toMatchObject({ source: 'robot', contentType: 'image/png' });
    expect(uploads[0]).toMatch(/^laudo_12345_/);
    expect(done.comments).toHaveLength(1);
    expect(done.comments[0].authorRole).toBe('robot');
    expect(done.comments[0].message).toBe(laudoResultComment(RESULT));
    expect(done.comments[0].message).toContain('Valor atribuído: R$ 150.000,00');
    expect(done.comments[0].message).toContain('Data de validade: 13/02/2027');
  });

  it('sessão caída volta para a fila e desiste depois do limite', async () => {
    const { service, store } = setup();
    const created = await service.create({ matricula: '12345', cartorio: '01930-7', userId: 'u1', userName: 'Admin' });

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await service.claimForRobot('ready', null);
      await service.reportRobotResult({ id: created.id, status: 'session_lost', message: 'Sessão caiu.' });
    }

    expect(store.items[0].status).toBe('failed');
  });

  it('não encontrado vira comentário e permite tentar de novo', async () => {
    const { service } = setup();
    const created = await service.create({ matricula: '12345', cartorio: '01930-7', userId: 'u1', userName: 'Admin' });
    await service.claimForRobot('ready', null);
    const missing = await service.reportRobotResult({
      id: created.id,
      status: 'not_found',
      message: 'Nenhum imóvel com essa matrícula e cartório.',
    });

    expect(missing.comments[0].message).toContain('Nenhum imóvel');
    expect((await service.retry(created.id)).status).toBe('queued');
  });

  it('sem laudo válido: guarda o que leu e pede conferência', async () => {
    const { service } = setup();
    const created = await service.create({ matricula: '12345', cartorio: '01930-7', userId: 'u1', userName: 'Admin' });
    await service.claimForRobot('ready', null);
    const review = await service.reportRobotResult({
      id: created.id,
      status: 'needs_review',
      message: 'Nenhum laudo válido.',
      result: { ...RESULT, situacaoLaudo: 'Inválido' },
    });

    expect(review.status).toBe('needs_review');
    expect(review.result?.situacaoLaudo).toBe('Inválido');
    expect(review.comments[0].message).toContain('Valor atribuído: R$ 150.000,00');
    expect(review.comments[0].message).toContain('Nenhum laudo válido.');
  });

  it('comentários e anexos do usuário', async () => {
    const { service } = setup();
    const created = await service.create({ matricula: '12345', cartorio: '01930-7', userId: 'u1', userName: 'Admin' });
    await service.addComment(created.id, { id: 'u1', name: 'Admin', role: 'admin' }, '  conferido  ');
    const withFile = await service.addAttachment(created.id, {
      filename: 'laudo é.pdf',
      contentType: 'application/pdf',
      file: Buffer.from('pdf'),
      uploadedBy: 'Admin',
      source: 'user',
    });

    expect(withFile.comments[0].message).toBe('conferido');
    expect(withFile.attachments[0].filename).toBe('laudo e.pdf');
    await expect(service.addComment(created.id, { id: 'u1', name: 'Admin', role: 'admin' }, '   ')).rejects.toThrow();
  });
});
