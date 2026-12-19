import type { IncidentOccurrence, IncidentStore, SystemIncident } from '../domain/interfaces/incident-store.interface.js';
import type { Logger } from '../domain/interfaces/logger.interface.js';

/**
 * Vigia de segurança (agente de segurança, fase 1): o servidor anota o que
 * parece estranho como falha do tipo "seguranca" (tela Falhas do sistema) e
 * avisa os admins no sino. Só observa e avisa; nunca bloqueia nem muda dados
 * (quem bloqueia é a conferência do token, em caller-identity.ts).
 *
 * Vigia:
 * - tentativa de agir como outro usuário (token de um, pedido em nome de outro);
 * - muitos tokens falsos/vencidos em pouco tempo;
 * - muitos pedidos com a chave do site errada vindos do mesmo endereço;
 * - novo administrador (ou admin reativado);
 * - download em massa de documentos por um mesmo usuário.
 */

export const SECURITY_LIMITS = {
  windowMs: 10 * 60 * 1000,
  invalidTokens: 10,
  badKeyPerIp: 20,
  documentsPerUser: 30,
  /** Baixar a proposta inteira (.zip) conta como vários documentos. */
  zipWeight: 5,
} as const;

export type SecurityProfiles = {
  getById(id: string): Promise<{ fullName?: string | null; name?: string | null; email?: string | null } | null>;
};

type Notifier = { notifyAdminsAboutIncident(incident: SystemIncident): Promise<unknown> };

/** Contador por chave numa janela de tempo (avisa uma vez por janela). */
class WindowCounter {
  private readonly hits = new Map<string, number[]>();
  private readonly alerted = new Map<string, number>();

  constructor(private readonly windowMs: number) {}

  /** Soma e diz se passou do limite agora (só na primeira vez da janela). */
  add(key: string, now: number, limit: number, weight = 1): number | null {
    const since = now - this.windowMs;
    const list = (this.hits.get(key) ?? []).filter((at) => at > since);
    for (let index = 0; index < weight; index += 1) list.push(now);
    this.hits.set(key, list);
    if (list.length < limit) return null;
    const last = this.alerted.get(key);
    if (last !== undefined && last > since) return null;
    this.alerted.set(key, now);
    return list.length;
  }

  prune(now: number) {
    const since = now - this.windowMs;
    for (const [key, list] of this.hits) {
      const kept = list.filter((at) => at > since);
      if (kept.length) this.hits.set(key, kept);
      else this.hits.delete(key);
    }
    for (const [key, at] of this.alerted) if (at <= since) this.alerted.delete(key);
  }
}

export class SecurityWatchService {
  private readonly invalidTokens = new WindowCounter(SECURITY_LIMITS.windowMs);
  private readonly badKeys = new WindowCounter(SECURITY_LIMITS.windowMs);
  private readonly documents = new WindowCounter(SECURITY_LIMITS.windowMs);
  private knownAdmins: Set<string> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private lastRaisedAt: string | null = null;
  private raised = 0;

  constructor(
    private readonly incidents: Pick<IncidentStore, 'record'>,
    private readonly notifier: Notifier,
    private readonly profiles: SecurityProfiles,
    private readonly listAdminIds: () => Promise<string[]>,
    private readonly logger: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  /** Confere os administradores a cada 10 min. */
  start(intervalMs = 10 * 60 * 1000) {
    if (this.timer) return;
    void this.checkAdmins();
    this.timer = setInterval(() => {
      void this.checkAdmins();
      const now = this.now();
      this.invalidTokens.prune(now);
      this.badKeys.prune(now);
      this.documents.prune(now);
    }, intervalMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Para a sala dos agentes. */
  activity() {
    return { raised: this.raised, lastRaisedAt: this.lastRaisedAt, watching: Boolean(this.timer) };
  }

  /** Token de uma pessoa pedindo em nome de outra (já recusado com 403). */
  async onImpersonation(input: { tokenUserId: string; claimedUserId?: string; route: string; field: string }) {
    const who = await this.name(input.tokenUserId);
    const as = input.claimedUserId ? await this.name(input.claimedUserId) : 'outro usuário';
    await this.raise({
      fingerprint: `seguranca:impersonacao:${input.tokenUserId}`,
      title: 'Segurança — tentativa de agir como outro usuário',
      message: `${who} pediu dados em nome de ${as} (${input.route}). O pedido foi recusado.`,
      evidence: { tokenUserId: input.tokenUserId, claimedUserId: input.claimedUserId ?? null, route: input.route, field: input.field },
    });
  }

  /** Token falso ou vencido (já recusado com 401). Avisa só quando são muitos. */
  async onInvalidToken(input: { ip: string; route: string }) {
    const count = this.invalidTokens.add('all', this.now(), SECURITY_LIMITS.invalidTokens);
    if (count === null) return;
    await this.raise({
      fingerprint: 'seguranca:token-invalido',
      title: 'Segurança — muitos acessos com sessão falsa ou vencida',
      message: `${count} pedidos com sessão inválida em 10 minutos (último de ${input.ip}, ${input.route}).`,
      evidence: { count, ip: input.ip, route: input.route },
    });
  }

  /** Pedido com a chave do site errada. Avisa quando o mesmo endereço insiste. */
  async onBadKey(input: { ip: string; route: string }) {
    const count = this.badKeys.add(input.ip, this.now(), SECURITY_LIMITS.badKeyPerIp);
    if (count === null) return;
    await this.raise({
      fingerprint: `seguranca:chave-errada:${input.ip}`,
      title: 'Segurança — tentativas com chave errada',
      message: `${count} pedidos com a chave errada vindos de ${input.ip} em 10 minutos (último: ${input.route}).`,
      evidence: { count, ip: input.ip, route: input.route },
    });
  }

  /** Endereço posto para esperar pelo limite de chamadas (fase D). */
  async onRateBlocked(input: { ip: string; reason: 'excesso' | 'falhas' }) {
    await this.raise({
      fingerprint: `seguranca:bloqueio:${input.ip}`,
      title: 'Segurança — endereço bloqueado por alguns minutos',
      message:
        input.reason === 'falhas'
          ? `${input.ip} errou a chave ou a sessão muitas vezes seguidas e ficou 10 minutos esperando.`
          : `${input.ip} fez chamadas demais em 5 minutos e ficou 10 minutos esperando.`,
      evidence: { ip: input.ip, reason: input.reason },
    });
  }

  /** Download/visualização de documento. Avisa quando um usuário baixa demais. */
  async onDocumentAccess(input: { userId: string | null; route: string; zip?: boolean }) {
    if (!input.userId) return;
    const count = this.documents.add(
      input.userId,
      this.now(),
      SECURITY_LIMITS.documentsPerUser,
      input.zip ? SECURITY_LIMITS.zipWeight : 1,
    );
    if (count === null) return;
    const who = await this.name(input.userId);
    await this.raise({
      fingerprint: `seguranca:download:${input.userId}`,
      title: 'Segurança — download em massa de documentos',
      message: `${who} abriu/baixou ${count} documentos em 10 minutos (proposta inteira conta ${SECURITY_LIMITS.zipWeight}). Confira se é trabalho normal.`,
      evidence: { userId: input.userId, count, route: input.route },
    });
  }

  /**
   * Achado do agente de segurança (fase 2, roda no PC do escritório): biblioteca
   * com falha, chave vazada no GitHub, proteção faltando no site... Vira alerta
   * como os do vigia. O fingerprint fica estável para o mesmo problema somar.
   */
  async raiseFinding(input: { fingerprint: string; title: string; message: string; evidence?: Record<string, unknown> }) {
    const fingerprint = `seguranca:agente:${input.fingerprint.replace(/^seguranca:agente:/, '').slice(0, 200)}`;
    return this.raise({
      fingerprint,
      title: `Segurança — ${input.title.replace(/^Segurança\s*[—-]\s*/i, '').slice(0, 140)}`,
      message: input.message.slice(0, 2000),
      evidence: input.evidence ?? {},
    });
  }

  /** Administradores com nome, para o agente comparar com o dia anterior. */
  async listAdmins(): Promise<Array<{ id: string; name: string }>> {
    const ids = await this.listAdminIds();
    return Promise.all(ids.map(async (id) => ({ id, name: await this.name(id) })));
  }

  /** Novo administrador desde a última conferência (a primeira só guarda a lista). */
  async checkAdmins() {
    let ids: string[];
    try {
      ids = await this.listAdminIds();
    } catch (error) {
      this.logger.warn('Segurança: não consegui listar os administradores', { error: String(error) });
      return;
    }
    const current = new Set(ids);
    const known = this.knownAdmins;
    this.knownAdmins = current;
    if (!known) return;
    for (const id of current) {
      if (known.has(id)) continue;
      const who = await this.name(id);
      await this.raise({
        fingerprint: `seguranca:novo-admin:${id}`,
        title: 'Segurança — novo administrador',
        message: `${who} passou a ser administrador. Se não foi o escritório que deu esse acesso, tire na hora.`,
        evidence: { userId: id },
      });
    }
  }

  private async raise(input: Omit<IncidentOccurrence, 'kind' | 'proposalId' | 'eventKey'>): Promise<{ recorded: boolean; fresh: boolean }> {
    try {
      const nowIso = new Date(this.now()).toISOString();
      const { incident, outcome } = await this.incidents.record({
        ...input,
        kind: 'seguranca',
        proposalId: null,
        eventKey: `${input.fingerprint}:${nowIso}`,
      });
      this.raised += 1;
      this.lastRaisedAt = nowIso;
      this.logger.warn('Segurança: alerta registrado', { titulo: input.title });
      const fresh = outcome === 'created' || outcome === 'reopened';
      if (fresh) {
        await this.notifier.notifyAdminsAboutIncident(incident).catch((error: unknown) =>
          this.logger.warn('Segurança: aviso no sino não foi enviado', { error: String(error) }),
        );
      }
      return { recorded: true, fresh };
    } catch (error) {
      this.logger.error('Segurança: não consegui registrar o alerta', {
        titulo: input.title,
        error: error instanceof Error ? error.message : String(error),
      });
      return { recorded: false, fresh: false };
    }
  }

  private async name(userId: string): Promise<string> {
    try {
      const profile = await this.profiles.getById(userId);
      return profile?.fullName?.trim() || profile?.name?.trim() || profile?.email?.trim() || `usuário ${userId.slice(0, 8)}`;
    } catch {
      return `usuário ${userId.slice(0, 8)}`;
    }
  }
}
