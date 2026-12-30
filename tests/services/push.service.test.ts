import { describe, expect, it, vi } from 'vitest';
import type { CreateNotificationInput } from '../../src/app/domain/interfaces/notification-store.interface.js';
import type { PushSubscriptionRecord } from '../../src/app/domain/interfaces/push-store.interface.js';
import { NotificationService } from '../../src/app/services/notification.service.js';
import { PushService, withPush, type PushSender } from '../../src/app/services/push.service.js';

const KEY = { publicKey: 'pub', privateKey: 'priv' };
const device = (userId: string, endpoint = `e-${userId}`): PushSubscriptionRecord => ({ endpoint, userId, p256dh: 'p', auth: 'a' });

function setup(devices: PushSubscriptionRecord[], profile: object | null = { isActive: true, preferencesSnapshot: null }, result: 'sent' | 'gone' = 'sent') {
  const store = {
    loadOrCreateKey: vi.fn(async () => KEY),
    save: vi.fn(async () => undefined),
    listByUsers: vi.fn(async (ids: string[]) => devices.filter((item) => ids.includes(item.userId))),
    remove: vi.fn(async () => undefined),
  };
  const send = vi.fn<PushSender>(async () => result);
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const push = new PushService(store, { getById: vi.fn(async () => profile) } as never, send, () => KEY, logger as never);
  const saved: CreateNotificationInput[] = [];
  const bell = { createMany: vi.fn(async (input: CreateNotificationInput[]) => { saved.push(...input); return []; }), listUserIdsByRole: vi.fn(async () => ['adm']) };
  const notifications = new NotificationService(withPush(bell as never, push));
  const texts = () => send.mock.calls.map(([, text]) => JSON.parse(text));
  return { store, send, logger, push, notifications, saved, texts };
}

const PROPOSAL = { proposalId: 'p1', proposalCode: 'PROP-1', brokerUserId: 'corretor' };
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('aviso no celular', () => {
  it('mudança de situação chega em todos os aparelhos do corretor e abre a proposta', async () => {
    const { notifications, texts } = setup([device('corretor'), device('corretor', 'tablet'), device('outro')]);
    await notifications.notifyBrokerAboutStatusChanged({ ...PROPOSAL, nextStatus: 'pendente' });
    await settle();
    expect(texts()).toHaveLength(2);
    expect(texts()[0]).toMatchObject({ title: 'PROP-1: Pendente', url: '/propostas/p1' });
  });

  it('comentário e documento faltando avisam sem nome de pessoa nem detalhe', async () => {
    const { notifications, texts, saved } = setup([device('corretor')]);
    await notifications.notifyBrokerAboutComment({ ...PROPOSAL, authorName: 'JOAO EXEMPLO' });
    await notifications.notifyBrokerAboutDocumentIssues({ ...PROPOSAL, issues: ['RG de MARIA TESTE: vencido'] });
    await settle();
    expect(texts().map((text) => text.title)).toEqual(['PROP-1: novo comentário', 'PROP-1: falta documento']);
    expect(JSON.stringify(texts())).not.toMatch(/JOAO|MARIA/);
    expect(saved).toHaveLength(2);
  });

  it('aviso que é só do sino não vai para o celular', async () => {
    const { notifications, send } = setup([device('adm')]);
    await notifications.notifyAdminsAboutFailures({ title: 'Falhas: resumo', message: 'x' });
    await settle();
    expect(send).not.toHaveBeenCalled();
  });

  it('respeita quem desligou nas preferências e quem está inativo', async () => {
    for (const profile of [
      { isActive: true, preferencesSnapshot: { notifications: { types: { status_changes: false } } } },
      { isActive: false, preferencesSnapshot: null },
      null,
    ]) {
      const { notifications, send } = setup([device('corretor')], profile);
      await notifications.notifyBrokerAboutStatusChanged({ ...PROPOSAL, nextStatus: 'aprovado' });
      await settle();
      expect(send).not.toHaveBeenCalled();
    }
  });

  it('esquece o aparelho que desinstalou', async () => {
    const { notifications, store } = setup([device('corretor')], undefined, 'gone');
    await notifications.notifyBrokerAboutStatusChanged({ ...PROPOSAL, nextStatus: 'aprovado' });
    await settle();
    expect(store.remove).toHaveBeenCalledWith('e-corretor');
  });

  it('falha no envio ou SQL não rodado não atrapalha o sino', async () => {
    const { notifications, store, logger, saved } = setup([device('corretor')]);
    store.listByUsers.mockRejectedValue(new Error('relation does not exist'));
    await notifications.notifyBrokerAboutStatusChanged({ ...PROPOSAL, nextStatus: 'aprovado' });
    await settle();
    expect(saved).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('ao ativar manda um aviso na hora; ao só atualizar o aparelho, não', async () => {
    const { push, send, store } = setup([]);
    await push.subscribe(device('corretor'), false);
    expect(send).not.toHaveBeenCalled();
    await push.subscribe(device('corretor'), true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(store.save).toHaveBeenCalledTimes(2);
  });
});
