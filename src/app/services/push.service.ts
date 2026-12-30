import type { Logger } from '../domain/interfaces/logger.interface.js';
import type {
  CreateNotificationInput,
  NotificationItem,
  NotificationStore,
  NotificationType,
} from '../domain/interfaces/notification-store.interface.js';
import type { ProfileStore } from '../domain/interfaces/profile-store.interface.js';
import type { PushServerKey, PushStore, PushSubscriptionRecord } from '../domain/interfaces/push-store.interface.js';
import type { PushResult } from '../infra/push/web-push.js';

export type PushSender = (device: PushSubscriptionRecord, text: string, key: PushServerKey) => Promise<PushResult>;

/** Mesmos nomes das preferências de aviso do perfil: quem desligou lá também não recebe no celular. */
const PREFERENCE: Partial<Record<NotificationType, string>> = {
  proposal_status_changed: 'status_changes',
  proposal_comment_added: 'comments',
  caixa_registration_attention: 'caixa_registration',
};

/** Avisos na tela do celular, para quem ativou no aparelho. */
export class PushService {
  private key: Promise<PushServerKey> | null = null;

  constructor(
    private readonly store: PushStore,
    private readonly profiles: Pick<ProfileStore, 'getById'>,
    private readonly send: PushSender,
    private readonly createKey: () => PushServerKey,
    private readonly logger: Logger,
  ) {}

  async publicKey(): Promise<string> {
    return (await this.loadKey()).publicKey;
  }

  /** Guarda o aparelho. Ao ativar, manda um aviso na hora: a pessoa já vê que funciona. */
  async subscribe(device: PushSubscriptionRecord, confirm: boolean): Promise<void> {
    await this.store.save(device);
    if (confirm) {
      await this.deliver([device], { title: 'Avisos ativados', body: 'Este celular vai avisar sobre as suas propostas.', url: '/propostas', tag: 'ativacao' });
    }
  }

  async unsubscribe(endpoint: string, userId: string): Promise<void> {
    await this.store.remove(endpoint, userId);
  }

  /** Nunca lança erro: o aviso no celular é um extra do aviso do sino. */
  async push(items: CreateNotificationInput[]): Promise<void> {
    const wanted = items.filter((item) => item.pushTitle && item.proposalId);
    if (wanted.length === 0) return;
    try {
      const devices = await this.store.listByUsers([...new Set(wanted.map((item) => item.userId))]);
      for (const item of wanted) {
        const own = devices.filter((device) => device.userId === item.userId);
        if (own.length === 0 || !(await this.wants(item))) continue;
        await this.deliver(own, {
          title: item.pushTitle!,
          body: 'Toque para abrir a proposta.',
          url: `/propostas/${item.proposalId}`,
          tag: `${item.type}-${item.proposalId}`,
        });
      }
    } catch (error) {
      this.warn('Aviso no celular não enviado', error);
    }
  }

  private async wants(item: CreateNotificationInput): Promise<boolean> {
    const profile = await this.profiles.getById(item.userId);
    if (!profile?.isActive) return false;
    const preference = PREFERENCE[item.type];
    return !preference || profile.preferencesSnapshot?.notifications?.types?.[preference] !== false;
  }

  private async deliver(devices: PushSubscriptionRecord[], message: { title: string; body: string; url: string; tag: string }) {
    const key = await this.loadKey();
    await Promise.all(
      devices.map(async (device) => {
        try {
          if ((await this.send(device, JSON.stringify(message), key)) === 'gone') await this.store.remove(device.endpoint);
        } catch (error) {
          this.warn('Um celular não recebeu o aviso', error);
        }
      }),
    );
  }

  private loadKey(): Promise<PushServerKey> {
    this.key ??= this.store.loadOrCreateKey(this.createKey).catch((error: unknown) => {
      this.key = null;
      throw error;
    });
    return this.key;
  }

  private warn(message: string, error: unknown) {
    this.logger.warn(message, { error: error instanceof Error ? error.message : String(error) });
  }
}

/** Todo aviso do sino passa por aqui; os que têm `pushTitle` vão também para o celular. */
export function withPush(store: NotificationStore, push: Pick<PushService, 'push'>): NotificationStore {
  return {
    async createMany(input: CreateNotificationInput[]): Promise<NotificationItem[]> {
      const created = await store.createMany(input);
      // Sem esperar: a entrega depende de serviço de fora e não pode atrasar quem está usando o site.
      void push.push(input);
      return created;
    },
    listByUser: (userId) => store.listByUser(userId),
    markAsRead: (userId, id) => store.markAsRead(userId, id),
    markAllAsRead: (userId) => store.markAllAsRead(userId),
    listUserIdsByRole: (role) => store.listUserIdsByRole(role),
  };
}
