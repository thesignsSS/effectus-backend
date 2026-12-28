import type { IncidentReflex, IncidentReflexStore } from '../domain/interfaces/incident-reflex-store.interface.js';
import type {
  IncidentKind,
  IncidentOccurrence,
  IncidentStore,
  SystemIncident,
} from '../domain/interfaces/incident-store.interface.js';
import type { Logger } from '../domain/interfaces/logger.interface.js';

/** Mensagem sem números, para a mesma falha com datas/CPFs diferentes cair no mesmo grupo. */
export const messageKey = (message: string | null | undefined) =>
  (message ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);

/** Assinatura de um reflexo: o tipo e o começo da mensagem, sem números. */
export const incidentSignature = (kind: IncidentKind, message: string | null | undefined) =>
  `${kind}:${messageKey(message)}`;

/**
 * Avisos que não são falha (o próprio escritório pediu ou é o passo normal do
 * fluxo). Primeiros reflexos, vistos na 1ª rodada do agente de triagem.
 */
const NOT_FAILURES: Array<{ kind: IncidentKind; pattern: RegExp; reason: string }> = [
  {
    kind: 'robo',
    pattern: /^Tirado da fila a pedido do escritório/i,
    reason: 'o escritório tirou o cadastro da fila',
  },
  {
    kind: 'robo',
    pattern: /^Documentos lidos de novo/i,
    reason: 'aviso normal depois de "Ler documentos de novo"',
  },
];

export function builtInNotFailure(occurrence: Pick<IncidentOccurrence, 'kind' | 'message'>): string | null {
  const rule = NOT_FAILURES.find((item) => item.kind === occurrence.kind && item.pattern.test(occurrence.message.trim()));
  return rule ? rule.reason : null;
}

export interface ReflexNotifier {
  notifyAdminsAboutFailures(input: { title: string; message: string }): Promise<unknown>;
}

/**
 * Reflexos do agente de triagem (fase 4): quando o escritório ignora 3 falhas
 * com a mesma assinatura, as próximas iguais o monitor ignora sozinho. O
 * escritório vê e desliga cada reflexo na tela "Falhas do sistema".
 */
export class IncidentReflexService {
  private active = new Set<string>();

  constructor(
    private readonly store: IncidentReflexStore,
    private readonly incidents: Pick<IncidentStore, 'list'>,
    private readonly notifier: ReflexNotifier,
    private readonly logger: Logger,
    private readonly learnAt = 3,
  ) {}

  /** Recarrega os reflexos ligados (o monitor chama antes de cada passada). */
  async refresh(): Promise<void> {
    try {
      const reflexes = await this.store.list();
      this.active = new Set(reflexes.filter((reflex) => reflex.active).map((reflex) => reflex.signature));
    } catch (error) {
      // Sem a tabela ou sem conexão: segue sem reflexos aprendidos (os fixos continuam).
      this.logger.warn('Falhas: não consegui carregar os reflexos', { error: String(error) });
    }
  }

  /** O monitor não registra: aviso que não é falha ou reflexo ligado. */
  shouldSkip(occurrence: Pick<IncidentOccurrence, 'kind' | 'message'>): boolean {
    return (
      builtInNotFailure(occurrence) !== null || this.active.has(incidentSignature(occurrence.kind, occurrence.message))
    );
  }

  list(): Promise<IncidentReflex[]> {
    return this.store.list();
  }

  async setActive(id: string, active: boolean): Promise<IncidentReflex> {
    const reflex = await this.store.setActive(id, active);
    await this.refresh();
    return reflex;
  }

  /** O escritório ignorou uma falha: com 3 iguais ignoradas, vira reflexo. */
  async learnFrom(incident: SystemIncident): Promise<IncidentReflex | null> {
    if (incident.status !== 'ignorada') return null;
    // Alerta de segurança nunca vira reflexo: cada um precisa ser olhado.
    if (incident.kind === 'seguranca' || incident.kind === 'banco') return null;
    const signature = incidentSignature(incident.kind, incident.message);
    const existing = (await this.store.list()).find((reflex) => reflex.signature === signature);
    if (existing) return null;

    const ignored = await this.incidents.list({ statuses: ['ignorada'], limit: 500 });
    const same = ignored.filter((item) => incidentSignature(item.kind, item.message) === signature);
    if (same.length < this.learnAt) return null;

    const reflex = await this.store.create({
      signature,
      kind: incident.kind,
      sampleTitle: incident.title.slice(0, 300),
      sampleMessage: incident.message.slice(0, 1000),
      createdBy: 'automatico',
    });
    await this.refresh();
    await this.notifier
      .notifyAdminsAboutFailures({
        title: `Falhas: reflexo novo — ${incident.title}`.slice(0, 160),
        message: `Ignoraram ${same.length} iguais; as próximas eu ignoro sozinho. Dá para desligar.`,
      })
      .catch((error: unknown) => this.logger.warn('Falhas: aviso do reflexo novo não foi enviado', { error: String(error) }));
    return reflex;
  }
}
