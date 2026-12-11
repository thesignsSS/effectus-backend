import { describe, expect, it, vi } from 'vitest';
import { NotificationService } from '../../src/app/services/notification.service.js';
import {
  CreateNotificationInput,
  NotificationStore,
} from '../../src/app/domain/interfaces/notification-store.interface.js';

function build() {
  const created: CreateNotificationInput[] = [];
  const store: NotificationStore = {
    async createMany(input) {
      created.push(...input);
      return [];
    },
    listByUser: vi.fn(),
    markAsRead: vi.fn(),
    markAllAsRead: vi.fn(),
    listUserIdsByRole: vi.fn(async () => ['admin-1']),
  };
  return { service: new NotificationService(store), created };
}

const base = {
  ownerUserId: 'broker-1',
  actorUserId: 'admin-1',
  actorName: 'Rafael Ribeiro',
  requestId: 'req-1',
  requestCode: 'ENG-013',
};

describe('aviso ao corretor da solicitação de engenharia', () => {
  it('avisa o corretor quando a etapa muda', async () => {
    const { service, created } = build();
    await service.notifyBrokerAboutEngineeringRequestUpdate({ ...base, newStatusLabel: 'Boleto Enviado' });

    expect(created).toEqual([
      expect.objectContaining({
        userId: 'broker-1',
        engineeringRequestId: 'req-1',
        type: 'engineering_request_status_changed',
        message: 'A solicitação ENG-013 mudou para Boleto Enviado.',
      }),
    ]);
  });

  it('avisa o corretor quando alguém comenta', async () => {
    const { service, created } = build();
    await service.notifyBrokerAboutEngineeringRequestUpdate({ ...base, commented: true });

    expect(created).toEqual([
      expect.objectContaining({
        userId: 'broker-1',
        type: 'engineering_request_comment_added',
        message: 'Rafael Ribeiro comentou na solicitação ENG-013.',
      }),
    ]);
  });

  it('etapa e comentário juntos geram os dois avisos', async () => {
    const { service, created } = build();
    await service.notifyBrokerAboutEngineeringRequestUpdate({
      ...base,
      newStatusLabel: 'Pendência',
      commented: true,
    });

    expect(created.map((item) => item.type)).toEqual([
      'engineering_request_status_changed',
      'engineering_request_comment_added',
    ]);
  });

  it('não avisa o próprio corretor quando foi ele que mexeu', async () => {
    const { service, created } = build();
    await service.notifyBrokerAboutEngineeringRequestUpdate({
      ...base,
      actorUserId: 'broker-1',
      commented: true,
    });

    expect(created).toEqual([]);
  });
});

describe('aviso aos ADMs quando o corretor comenta na engenharia', () => {
  it('avisa os ADMs com o link para a solicitação', async () => {
    const { service, created } = build();
    await service.notifyAdminsAboutEngineeringComment({
      requestId: 'req-1',
      requestCode: 'ENG-013',
      authorName: 'Ana Corretora',
      excludeUserId: 'broker-1',
    });

    expect(created).toEqual([
      expect.objectContaining({
        userId: 'admin-1',
        engineeringRequestId: 'req-1',
        type: 'engineering_request_comment_added',
        message: 'Ana Corretora comentou na solicitação ENG-013.',
      }),
    ]);
  });

  it('não avisa quem comentou', async () => {
    const { service, created } = build();
    await service.notifyAdminsAboutEngineeringComment({
      requestId: 'req-1',
      requestCode: 'ENG-013',
      authorName: 'Admin',
      excludeUserId: 'admin-1',
    });

    expect(created).toEqual([]);
  });
});
