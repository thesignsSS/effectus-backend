import {
  applyControlEdit,
  belongsToUsed,
  buildControlRow,
  CONTROL_FIRST_MONTH,
  type ControlKind,
  type ControlProposal,
  type ControlRow,
  MATRICULA_MISSING,
  matriculaDue,
  matriculaRequestMessage,
  matriculaToRequest,
  mergeImported,
  officeDate,
  parseControlSheet,
  toIsoDate,
  USED_STATUSES,
} from '../domain/constants/proposal-control.js';
import { type MatriculaDocument, type MatriculaReading, mayBeMatricula, readMatriculaEmission } from '../domain/constants/matricula-emission.js';
import type { Logger } from '../domain/interfaces/logger.interface.js';
import type { ControlRecord, ProposalControlStore } from '../domain/interfaces/proposal-control-store.interface.js';
import type { ProposalStore } from '../domain/interfaces/proposal-store.interface.js';
import type { NotificationService } from './notification.service.js';

type Author = { id: string; name: string };
type Target = { proposalId?: string; controlId?: string };

export interface ControlImportResult {
  kind: ControlKind;
  total: number;
  /** Linhas ligadas a uma proposta pelo CPF. */
  matched: number;
  /** Sem proposta no sistema: entram só com os dados da planilha. */
  withoutProposal: string[];
  ignored: number;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const READ_EVERY_MS = 5 * 60 * 1000;
/** Matrículas abertas em cada rodada: a leitura de escaneado é pesada para o servidor. */
const READS_PER_ROUND = 3;
/** Leitura duvidosa: os administradores só são avisados do que chegou há pouco, não dos anexos antigos. */
const NEWS_DAYS = 3;
const MAX_ATTEMPTS = 3;

const monthOf = (iso: string) => officeDate(new Date(iso)).slice(0, 7);
const nextMonth = (month: string) => {
  const [year, number] = month.split('-').map(Number) as [number, number];
  return number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, '0')}`;
};
/** Início do mês no horário do escritório (UTC-3). */
const monthStart = (month: string) => `${month}-01T03:00:00.000Z`;

export class ProposalControlService {
  private timer?: ReturnType<typeof setInterval>;
  private readTimer?: ReturnType<typeof setInterval>;
  private checking = false;
  private reading = false;
  private readonly attempts = new Map<string, number>();

  constructor(
    private readonly store: ProposalControlStore,
    private readonly proposals: Pick<ProposalStore, 'appendAuditComment'>,
    private readonly notifications: Pick<NotificationService, 'notifyBrokerAboutMatricula' | 'notifyAdminsAboutCaixaRegistration'>,
    private readonly logger: Logger,
    /** Texto da primeira e das últimas páginas do anexo. */
    private readonly readDocument: (document: MatriculaDocument) => Promise<string>,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** De hora em hora, das 8h às 18h: matrícula que falta, vencida ou perto de vencer é pedida ao corretor. */
  start(): void {
    this.timer = setInterval(() => void this.requestDueMatriculas(), HOUR_MS);
    this.timer.unref();
    this.readTimer = setInterval(() => void this.readNewMatriculas(), READ_EVERY_MS);
    this.readTimer.unref();
  }

  async list(kind: ControlKind, month: string): Promise<ControlRow[]> {
    return kind === 'used' ? this.listUsed() : this.listClients(month);
  }

  private async listClients(month: string): Promise<ControlRow[]> {
    if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month) || month < CONTROL_FIRST_MONTH) {
      throw new Error('Mês inválido');
    }

    const [created, ofMonth] = await Promise.all([
      this.store.proposalsCreatedBetween(monthStart(month), monthStart(nextMonth(month))),
      this.store.listByMonth(month),
    ]);
    const known = new Set(created.map((proposal) => proposal.id));
    const [moved, records] = await Promise.all([
      this.store.proposalsById(ofMonth.flatMap(({ proposalId }) => (proposalId && !known.has(proposalId) ? [proposalId] : []))),
      this.store.listByProposals([...known]),
    ]);
    const recordOf = new Map([...records, ...ofMonth].flatMap((record) => (record.proposalId ? [[record.proposalId, record] as const] : [])));

    return [
      ...[...created, ...moved]
        .filter((proposal) => (recordOf.get(proposal.id)?.month ?? month) === month)
        .map((proposal) => this.row('clients', recordOf.get(proposal.id) ?? null, proposal)),
      ...ofMonth.filter((record) => !record.proposalId && record.kind === 'clients').map((record) => this.row('clients', record, null)),
    ];
  }

  private async usedEntries(): Promise<Array<{ record: ControlRecord | null; proposal: ControlProposal | null }>> {
    const [automatic, marked] = await Promise.all([this.store.usedProposals(USED_STATUSES), this.store.listUsed()]);
    const known = new Set(automatic.map((proposal) => proposal.id));
    const [others, records] = await Promise.all([
      this.store.proposalsById(marked.flatMap(({ proposalId }) => (proposalId && !known.has(proposalId) ? [proposalId] : []))),
      this.store.listByProposals([...known]),
    ]);
    const recordOf = new Map([...records, ...marked].flatMap((record) => (record.proposalId ? [[record.proposalId, record] as const] : [])));

    return [
      ...[...automatic, ...others]
        .map((proposal) => ({ record: recordOf.get(proposal.id) ?? null, proposal }))
        .filter(({ record, proposal }) => belongsToUsed(proposal, record?.data ?? {})),
      ...marked.filter((record) => !record.proposalId).map((record) => ({ record, proposal: null })),
    ];
  }

  private async listUsed(): Promise<ControlRow[]> {
    const entries = await this.usedEntries();
    return entries
      .map(({ record, proposal }) => this.row('used', record, proposal))
      .sort((a, b) => String(a.values.data ?? '').localeCompare(String(b.values.data ?? '')));
  }

  async edit(kind: ControlKind, target: Target, key: string, value: unknown, author: Author): Promise<ControlRow> {
    const { record, proposal } = await this.find(target);
    const data = applyControlEdit(record?.data ?? {}, key, value, proposal?.status);
    // Alguém conferiu a data à mão: a dúvida da leitura acabou.
    if (key === 'matriculaEmissao' || key === 'matriculaVencimento') delete data.matriculaDuvida;
    const saved = await this.store.save(
      {
        id: record?.id,
        proposalId: proposal?.id ?? null,
        kind: record?.kind ?? null,
        month: record?.month ?? null,
        data,
      },
      author,
    );
    return this.row(kind, saved, proposal);
  }

  /** Tira da lista uma linha importada que não tem proposta. */
  async removeImported(controlId: string): Promise<void> {
    const record = await this.store.getById(controlId);
    if (!record) throw new Error('Linha não encontrada');
    if (record.proposalId) throw new Error('Esta linha é de uma proposta e não pode ser excluída aqui');
    await this.store.remove(controlId);
  }

  async import(text: string, month: string, confirm: boolean, author: Author): Promise<ControlImportResult> {
    const { kind, rows, ignored } = parseControlSheet(text);
    if (rows.length === 0) throw new Error('Não achei nenhum cliente na planilha colada');
    if (rows.length > 500) throw new Error('A planilha colada tem mais de 500 clientes: cole um mês de cada vez');
    if (kind === 'clients' && (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month) || month < CONTROL_FIRST_MONTH)) {
      throw new Error('Mês inválido');
    }

    const [proposals, standalone] = await Promise.all([
      this.store.proposalsByCpf(rows.map((row) => row.cpf)),
      kind === 'used' ? this.store.listUsed() : this.store.listByMonth(month),
    ]);
    const records = new Map((await this.store.listByProposals(proposals.map(({ id }) => id))).map((record) => [record.proposalId, record]));
    const withoutProposal: string[] = [];
    const done = new Set<string>();
    let matched = 0;

    for (const imported of rows) {
      const proposal = pickProposal(proposals, imported.cpf, kind === 'clients' ? month : null);

      if (proposal) {
        matched += 1;
        if (!confirm || done.has(proposal.id)) continue;
        done.add(proposal.id);
        const record = records.get(proposal.id) ?? null;
        const data = mergeImported(kind, record?.data ?? {}, imported, this.row(kind, record, proposal));
        const otherMonth = kind === 'clients' && monthOf(proposal.createdAt) !== month;
        await this.store.save(
          {
            id: record?.id,
            proposalId: proposal.id,
            kind: record?.kind ?? null,
            month: otherMonth ? month : (record?.month ?? null),
            data,
          },
          author,
        );
        continue;
      }

      withoutProposal.push(imported.name);
      if (!confirm || done.has(imported.cpf)) continue;
      done.add(imported.cpf);
      const record = standalone.find((item) => !item.proposalId && item.kind === kind && item.data.cpf === imported.cpf);
      await this.store.save(
        {
          id: record?.id,
          proposalId: null,
          kind,
          month: kind === 'clients' ? month : null,
          data: mergeImported(kind, record?.data ?? {}, imported, null),
        },
        author,
      );
    }

    return { kind, total: rows.length, matched, withoutProposal, ignored };
  }

  /** Botão "Pedir matrícula": pede agora ao corretor, mesmo já vencida. */
  async requestMatricula(target: Target, author: Author): Promise<ControlRow> {
    const { record, proposal } = await this.find(target);
    if (!proposal) throw new Error('Esta linha não tem proposta no sistema: peça ao corretor por fora');
    const row = this.row('used', record, proposal);
    const due = toIsoDate(row.values.matriculaVencimento);
    return this.row('used', await this.sendRequest(record, proposal, due ?? MATRICULA_MISSING, author), proposal);
  }

  async requestDueMatriculas(): Promise<number> {
    const hour = Number(this.now().toLocaleString('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: 'America/Fortaleza' }));
    if (this.checking || hour < 8 || hour >= 18) return 0;
    this.checking = true;
    let sent = 0;

    try {
      const today = officeDate(this.now());
      const entries = (await this.usedEntries()).flatMap(({ proposal }) => (proposal ? [proposal] : []));
      const documents = (await this.store.documentsOf(entries.map(({ id }) => id))).filter(mayBeMatricula);
      for (const { id } of entries) {
        try {
          // A leitura dos anexos pode ter acabado de mudar esta linha.
          const { record, proposal } = await this.find({ proposalId: id });
          if (!proposal) continue;
          const data = record?.data ?? {};
          const due = matriculaToRequest(this.row('used', record, proposal), data, proposal.status, today);
          if (!due) continue;
          // Não pede ao corretor o que ele já mandou: falta ler, ou foi lida e alguém precisa conferir a data.
          const own = documents.filter((document) => document.proposalId === id);
          const seen = seenDocuments(record);
          if (own.some((document) => !seen.includes(document.id) || document.id === data.matriculaDuvida)) continue;
          await this.sendRequest(record, proposal, due, null);
          sent += 1;
        } catch (error) {
          this.logger.error('Controle: falha ao pedir a matrícula', { proposalId: id, error: messageOf(error) });
        }
      }
    } catch (error) {
      this.logger.warn('Controle: não consegui conferir as matrículas', { error: messageOf(error) });
    } finally {
      this.checking = false;
    }

    return sent;
  }

  /** Matrícula anexada na proposta: a data de emissão vai sozinha para a linha de usados. */
  async readNewMatriculas(): Promise<number> {
    if (this.reading) return 0;
    this.reading = true;
    let read = 0;

    try {
      const entries = (await this.usedEntries()).flatMap(({ record, proposal }) => (proposal ? [{ record, proposal }] : []));
      const documents = (await this.store.documentsOf(entries.map(({ proposal }) => proposal.id))).filter(mayBeMatricula);
      const seen = new Set(entries.flatMap(({ record }) => seenDocuments(record)));
      // A mais nova de todas primeiro: a que acabou de chegar não espera as antigas de outras propostas.
      const waiting = documents
        .filter(({ id }) => !seen.has(id))
        .sort((a, b) => Date.parse(b.uploadedAt) - Date.parse(a.uploadedAt));

      for (const document of waiting.slice(0, READS_PER_ROUND)) {
        read += 1;
        const reading = await this.readMatricula(document);
        const own = documents.filter(({ proposalId }) => proposalId === document.proposalId);
        if (reading) await this.applyMatricula(document, reading, own.map(({ id }) => id));
      }
    } catch (error) {
      this.logger.warn('Controle: não consegui ler as matrículas anexadas', { error: messageOf(error) });
    } finally {
      this.reading = false;
    }

    return read;
  }

  /** null: falhou agora e será tentada de novo na próxima rodada. */
  private async readMatricula(document: MatriculaDocument): Promise<MatriculaReading | null> {
    try {
      const text = await this.readDocument(document);
      this.attempts.delete(document.id);
      return readMatriculaEmission({ filename: document.filename, text, uploadedOn: officeDate(new Date(document.uploadedAt)) });
    } catch (error) {
      const attempts = (this.attempts.get(document.id) ?? 0) + 1;
      this.attempts.set(document.id, attempts);
      this.logger.warn('Controle: falha ao abrir a matrícula', { proposalId: document.proposalId, documentId: document.id, attempts, error: messageOf(error) });
      if (attempts < MAX_ATTEMPTS) return null;
      this.attempts.delete(document.id);
      return readMatriculaEmission({ filename: document.filename, text: '', uploadedOn: '' });
    }
  }

  private async applyMatricula(document: MatriculaDocument, reading: MatriculaReading, existing: string[]): Promise<void> {
    // Lê a linha de novo: alguém pode ter mexido nela enquanto o arquivo era lido.
    const { record, proposal } = await this.find({ proposalId: document.proposalId });
    if (!proposal) return;
    const { values } = this.row('used', record, proposal);
    const issued = toIsoDate(values.matriculaEmissao);
    const due = toIsoDate(values.matriculaVencimento);
    let data = { ...record?.data };
    let updated = false;
    // Duvidosa que pode ser mais nova que a do Controle: segura o pedido ao corretor até alguém conferir.
    const doubt = reading.kind === 'unsure' && (!due || document.uploadedAt.slice(0, 10) >= due || recentDays(document.uploadedAt, this.now()) <= NEWS_DAYS);
    if (doubt) data.matriculaDuvida = document.id;

    if (reading.kind === 'issued') {
      // Só anda para a frente: matrícula antiga anexada depois não derruba a data que já vale.
      // Sem emissão, o vencimento digitado costuma ser "mesmo dia do outro mês": até 3 dias de diferença é a mesma matrícula.
      updated = issued ? reading.date > issued : !due || Date.parse(matriculaDue(reading.date)) >= Date.parse(due) - 3 * DAY_MS;
      if (updated) data = applyControlEdit(data, 'matriculaEmissao', reading.date, proposal.status);
      if (updated) delete data.matriculaDuvida;
    }

    const seen = [...seenDocuments(record), document.id].filter((id) => existing.includes(id));
    await this.store.save(
      {
        id: record?.id,
        proposalId: proposal.id,
        kind: record?.kind ?? null,
        month: record?.month ?? null,
        data: { ...data, matriculasVistas: seen.join(' ') },
      },
      null,
    );

    // Mudou a data: avisa sempre, porque a proposta pode ter a matrícula de mais de um imóvel.
    if (reading.kind === 'other' || (reading.kind === 'issued' ? !updated : !doubt)) return;
    await this.notifications.notifyAdminsAboutCaixaRegistration({
      proposalId: proposal.id,
      type: 'caixa_registration_attention',
      ...(reading.kind === 'issued'
        ? {
            title: `${proposal.code}: matrícula atualizada no Controle`,
            message: `Emissão ${brDate(reading.date)}, vence em ${brDate(matriculaDue(reading.date))}. A data foi lida do arquivo "${document.filename}": confira.`,
          }
        : {
            title: `${proposal.code}: preencha a data da matrícula`,
            message: `Não consegui ler com certeza a emissão no arquivo "${document.filename}". Abra e preencha "Emissão da matrícula" no Controle de usados.`,
          }),
    });
  }

  private async sendRequest(record: ControlRecord | null, proposal: ControlProposal, due: string, author: Author | null): Promise<ControlRecord> {
    const message = matriculaRequestMessage(due, officeDate(this.now()));
    // Marca antes de avisar: se algo falhar no meio, não repete o aviso a cada hora.
    const saved = await this.store.save(
      {
        id: record?.id,
        proposalId: proposal.id,
        kind: record?.kind ?? null,
        month: record?.month ?? null,
        data: { ...record?.data, matriculaPedida: due },
      },
      author,
    );
    await this.notifications.notifyBrokerAboutMatricula({
      proposalId: proposal.id,
      proposalCode: proposal.code,
      brokerUserId: proposal.brokerUserId,
      message,
    });
    await this.proposals.appendAuditComment({
      proposalId: proposal.id,
      actorUserId: author?.id ?? proposal.brokerUserId,
      actorRole: 'admin',
      actorName: author?.name ?? 'Effectus',
      message,
    });
    await this.notifications.notifyAdminsAboutCaixaRegistration({
      proposalId: proposal.id,
      type: 'caixa_registration_attention',
      title: `${proposal.code}: matrícula pedida ao corretor`,
      message: `${proposal.brokerName || 'O corretor'} foi avisado${author ? ` por ${author.name}` : ''}: ${message}`,
    });
    return saved;
  }

  private async find(target: Target): Promise<{ record: ControlRecord | null; proposal: ControlProposal | null }> {
    const record = target.controlId
      ? await this.store.getById(target.controlId)
      : target.proposalId
        ? ((await this.store.listByProposals([target.proposalId]))[0] ?? null)
        : null;
    if (target.controlId && !record) throw new Error('Linha não encontrada');
    const proposalId = record?.proposalId ?? target.proposalId;
    const proposal = proposalId ? ((await this.store.proposalsById([proposalId]))[0] ?? null) : null;
    if (!record && !proposal) throw new Error('Proposta não encontrada');
    return { record, proposal };
  }

  private row(kind: ControlKind, record: ControlRecord | null, proposal: ControlProposal | null): ControlRow {
    return buildControlRow(kind, record, proposal, officeDate(this.now()));
  }
}

/** A proposta do CPF: a do mês da planilha; sem ela, a mais recente. */
function pickProposal(proposals: ControlProposal[], cpf: string, month: string | null): ControlProposal | null {
  const own = proposals
    .filter((proposal) => proposal.clientCpf.replace(/\D/g, '') === cpf)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return own.find((proposal) => month && monthOf(proposal.createdAt) === month) ?? own[0] ?? null;
}

const seenDocuments = (record: ControlRecord | null) => String(record?.data.matriculasVistas ?? '').split(' ').filter(Boolean);
const recentDays = (uploadedAt: string, now: Date) => (now.getTime() - Date.parse(uploadedAt)) / DAY_MS;
const brDate = (iso: string) => iso.split('-').reverse().join('/');

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
