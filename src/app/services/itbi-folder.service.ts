import { createHash } from 'node:crypto';
import { PDFDocument, PDFTextField } from 'pdf-lib';
import {
  ITBI_ITEM_KEYS,
  itbiCityRule,
  itbiFindings,
  itbiItems,
  normalizeItbiCity,
  readItbiDocument,
  suggestItbiItem,
  type ItbiFinding,
  type ItbiItemKey,
  type ItbiItemRule,
  type ItbiReading,
  type ItbiScope,
} from '../domain/constants/itbi-folder.js';
import type { ItbiData } from '../domain/constants/itbi-espelho.js';
import type { ItbiFolderState, ItbiFolderStore } from '../domain/interfaces/itbi-folder-store.interface.js';
import type { Logger } from '../domain/interfaces/logger.interface.js';
import type { ProposalDetail, ProposalDocument, ProposalStore } from '../domain/interfaces/proposal-store.interface.js';
import type { ItbiService } from './itbi.service.js';

export interface ItbiFolderItem extends ItbiItemRule {
  documents: string[];
  checked: { by: string; at: string } | null;
  skipped: { by: string; at: string } | null;
  findings: ItbiFinding[];
}

export interface ItbiFolder {
  city: string;
  /** A prefeitura tem lista própria; sem ela vale a lista básica. */
  knownCity: boolean;
  link: string;
  notes: string;
  espelho: string | null;
  items: ItbiFolderItem[];
  documents: Array<{ id: string; name: string; contentType: string; item: ItbiItemKey | null; read: boolean }>;
  /** Anexos que o sistema ainda não leu. */
  unread: number;
}

type Admin = { id: string; name: string };
type ReadText = (buffer: Buffer, filename: string) => Promise<string>;

interface Context {
  proposal: ProposalDetail;
  documents: ProposalDocument[];
  data: ItbiData;
  espelho: string | null;
  version: string;
}

/** Tempo de leitura por pedido: o site pede de novo até terminar. */
const READ_BUDGET_MS = 20_000;

const nameOf = (document: ProposalDocument) => document.displayName || document.originalFilename || document.filename;

/** Pasta do ITBI: junta e confere os documentos que vão para a prefeitura. Nada é enviado daqui. */
export class ItbiFolderService {
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly itbi: Pick<ItbiService, 'getForProposal'>,
    private readonly proposalStore: Pick<ProposalStore, 'getById'>,
    private readonly store: ItbiFolderStore,
    private readonly storage: { download(location: string): Promise<Buffer> },
    private readonly readText: ReadText,
    private readonly logger: Logger,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async get(proposalId: string, admin: Admin): Promise<ItbiFolder> {
    const context = await this.load(proposalId, admin);
    return this.build(context, await this.store.get(proposalId));
  }

  /** Lê os anexos que faltam, um por vez, até o tempo do pedido acabar. */
  async read(proposalId: string, admin: Admin): Promise<ItbiFolder> {
    const context = await this.load(proposalId, admin);
    const before = await this.store.get(proposalId);
    const started = Date.now();
    const readings: Record<string, ItbiReading> = {};

    for (const document of context.documents) {
      if (before.readings[document.id]?.version === context.version) continue;
      readings[document.id] = await this.readOne(document, context);
      if (Date.now() - started > READ_BUDGET_MS) break;
    }

    if (!Object.keys(readings).length) return this.build(context, before);

    const state = await this.change(proposalId, (current) => {
      const ids = new Set(context.documents.map((document) => document.id));
      const kept = Object.entries(current.readings).filter(([id]) => ids.has(id));
      return { ...current, readings: { ...Object.fromEntries(kept), ...readings } };
    });
    return this.build(context, state);
  }

  async setItem(
    proposalId: string,
    key: ItbiItemKey,
    change: { documents?: string[]; checked?: boolean; skipped?: boolean },
    admin: Admin,
  ): Promise<ItbiFolder> {
    const context = await this.load(proposalId, admin);
    const state = await this.change(proposalId, (current) => {
      const view = this.assign(context, current);
      const item = { ...current.items[key] };
      const items = { ...current.items };
      const stamp = { by: admin.name, at: this.now().toISOString() };

      if (change.documents) {
        const known = new Set(context.documents.map((document) => document.id));
        const chosen = [...new Set(change.documents)].filter((id) => known.has(id));
        // Um arquivo fica em um item só: sai do que estava (inclusive da sugestão).
        for (const other of ITBI_ITEM_KEYS) {
          const has = view[other] ?? [];
          if (other !== key && has.some((id) => chosen.includes(id))) {
            items[other] = { ...items[other], documents: has.filter((id) => !chosen.includes(id)) };
          }
        }
        item.documents = chosen;
        if (chosen.length) delete item.skipped;
      }

      if (change.checked !== undefined) {
        const documents = item.documents ?? view[key] ?? [];
        if (change.checked && !documents.length) throw new Error('Escolha o documento antes de marcar como conferido');
        if (change.checked) {
          item.checked = { ...stamp, documents };
          delete item.skipped;
        } else delete item.checked;
      }

      if (change.skipped !== undefined) {
        if (change.skipped) {
          item.skipped = stamp;
          delete item.checked;
        } else delete item.skipped;
      }

      return { ...current, items: { ...items, [key]: item } };
    });
    return this.build(context, state);
  }

  /** Link e observações valem para todas as propostas do município. */
  async setCity(proposalId: string, value: { link: string; notes: string }, admin: Admin): Promise<ItbiFolder> {
    const context = await this.load(proposalId, admin);
    const city = normalizeItbiCity(context.data.imovel.cidade);
    if (!city) throw new Error('A proposta não tem o município do imóvel');
    await this.store.saveCity(city, { link: siteLink(value.link), notes: value.notes.trim().slice(0, 1000) }, admin.name);
    return this.build(context, await this.store.get(proposalId));
  }

  private async load(proposalId: string, admin: Admin): Promise<Context> {
    const proposal = await this.proposalStore.getById({ brokerUserId: admin.id, proposalId });
    if (!proposal) throw new Error('Proposta não encontrada');
    const source = await this.itbi.getForProposal({ proposalId, adminUserId: admin.id });
    const documents = [
      ...proposal.documents,
      ...proposal.sellerDocuments,
      ...proposal.propertyDocuments,
      ...proposal.emailDocuments,
      ...proposal.incomeValidationDocuments,
    ];
    const people = [...source.data.adquirentes, ...source.data.transmitentes].map((party) => [party.nome, party.cpfCnpj]);
    const version = createHash('sha256')
      .update(JSON.stringify([people, source.data.imovel.matricula]))
      .digest('hex')
      .slice(0, 12);
    return { proposal, documents, data: source.data, espelho: source.espelho?.filename ?? null, version };
  }

  private async readOne(document: ProposalDocument, context: Context): Promise<ItbiReading> {
    let text = '';
    let digitalSignature = false;
    try {
      const buffer = await this.storage.download(document.storageLocation);
      digitalSignature = buffer.includes('/ByteRange');
      text = `${await this.readText(buffer, nameOf(document))}\n${await formFieldTexts(buffer)}`;
    } catch (error) {
      this.logger.warn('Pasta do ITBI: não consegui ler um documento', {
        proposalId: context.proposal.id,
        documentId: document.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return readItbiDocument({ filename: nameOf(document), text, digitalSignature, data: context.data, version: context.version, today: this.today() });
  }

  /** Arquivos de cada item: o que foi escolhido à mão e, no resto, a sugestão. */
  private assign(context: Context, state: ItbiFolderState): Partial<Record<ItbiItemKey, string[]>> {
    const known = new Set(context.documents.map((document) => document.id));
    const result: Partial<Record<ItbiItemKey, string[]>> = {};
    const taken = new Set<string>();

    for (const key of ITBI_ITEM_KEYS) {
      const manual = state.items[key]?.documents?.filter((id) => known.has(id));
      if (!manual) continue;
      result[key] = manual;
      manual.forEach((id) => taken.add(id));
    }

    for (const document of context.documents) {
      if (taken.has(document.id)) continue;
      const reading = state.readings[document.id];
      const key = suggestItbiItem({ filename: nameOf(document), scope: document.documentScope as ItbiScope, reading });
      if (key && !state.items[key]?.documents) result[key] = [...(result[key] ?? []), document.id];
    }

    return result;
  }

  private async build(context: Context, state: ItbiFolderState): Promise<ItbiFolder> {
    const city = normalizeItbiCity(context.data.imovel.cidade);
    const rule = itbiCityRule(city);
    const custom = city ? await this.store.getCity(city) : null;
    const assigned = this.assign(context, state);
    const rules = itbiItems(context.data, city);
    const shown = new Set(rules.map((item) => item.key));
    const current = (id: string) => (state.readings[id]?.version === context.version ? state.readings[id] : undefined);

    const items = rules.map((item): ItbiFolderItem => {
      const documents = assigned[item.key] ?? [];
      const saved = state.items[item.key];
      const sameFiles = saved?.checked && [...saved.checked.documents].sort().join() === [...documents].sort().join();
      return {
        ...item,
        documents,
        // Trocou ou entrou arquivo novo: precisa conferir de novo.
        checked: saved?.checked && sameFiles ? { by: saved.checked.by, at: saved.checked.at } : null,
        skipped: saved?.skipped ?? null,
        findings: itbiFindings(item, documents.map(current), context.data, this.today()),
      };
    });

    const itemOf = new Map(items.flatMap((item) => item.documents.map((id) => [id, item.key] as const)));
    return {
      city,
      knownCity: rule.known,
      link: custom?.link || rule.link || '',
      notes: custom ? custom.notes : rule.notes ?? '',
      espelho: context.espelho,
      items: items.filter((item) => shown.has(item.key)),
      documents: context.documents.map((document) => ({
        id: document.id,
        name: nameOf(document),
        contentType: document.contentType,
        item: itemOf.get(document.id) ?? null,
        read: Boolean(current(document.id)),
      })),
      unread: context.documents.filter((document) => !current(document.id)).length,
    };
  }

  /** Uma mudança por vez em cada proposta: a leitura não apaga o que alguém acabou de marcar. */
  private async change(proposalId: string, edit: (state: ItbiFolderState) => ItbiFolderState): Promise<ItbiFolderState> {
    const previous = this.queues.get(proposalId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(async () => {
      const next = edit(await this.store.get(proposalId));
      await this.store.save(proposalId, next);
      return next;
    });
    this.queues.set(proposalId, run);
    try {
      return await run;
    } finally {
      if (this.queues.get(proposalId) === run) this.queues.delete(proposalId);
    }
  }

  private today(): string {
    return this.now().toLocaleDateString('en-CA', { timeZone: 'America/Fortaleza' });
  }
}

/** Requerimento preenchido na tela guarda os dados em campos, que a leitura de texto não vê. */
async function formFieldTexts(buffer: Buffer): Promise<string> {
  if (!buffer.includes('%PDF-')) return '';
  try {
    const document = await PDFDocument.load(buffer, { updateMetadata: false });
    return document
      .getForm()
      .getFields()
      .flatMap((field) => (field instanceof PDFTextField ? [field.getText() ?? ''] : []))
      .filter(Boolean)
      .join('\n');
  } catch {
    return '';
  }
}

function siteLink(value: string): string {
  const link = value.trim();
  if (!link) return '';
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(link) ? link : `https://${link}`);
    if (/^https?:$/.test(url.protocol) && url.hostname.includes('.')) return url.toString();
  } catch {
    // cai no erro abaixo
  }
  throw new Error('Link inválido: copie o endereço do site da prefeitura');
}
