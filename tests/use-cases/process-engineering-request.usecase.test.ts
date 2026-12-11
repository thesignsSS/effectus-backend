import { describe, expect, it, vi } from 'vitest';
import { ProcessEngineeringRequestUseCase } from '../../src/app/use-cases/process-engineering-request.usecase.js';
import { NotificationService } from '../../src/app/services/notification.service.js';
import {
  CreateNotificationInput,
  NotificationStore,
} from '../../src/app/domain/interfaces/notification-store.interface.js';

function buildStore(admins: string[]) {
  const created: CreateNotificationInput[] = [];
  const store: NotificationStore = {
    async createMany(input) {
      created.push(...input);
      return [];
    },
    listByUser: vi.fn(),
    markAsRead: vi.fn(),
    markAllAsRead: vi.fn(),
    listUserIdsByRole: vi.fn(async () => admins),
  };
  return { store, created };
}

function buildUseCase(notificationService: NotificationService) {
  const storage = { upload: vi.fn(async (_b: Buffer, name: string) => `onedrive/${name}`) };
  const requestStore = { create: vi.fn(async () => ({ id: 'req-1', requestNumber: 7 })) };
  const whatsApp = { sendTextToConfiguredChat: vi.fn(async () => undefined) };
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

  const useCase = new ProcessEngineeringRequestUseCase(
    storage as never,
    requestStore as never,
    whatsApp as never,
    logger as never,
    notificationService,
  );
  return { useCase, whatsApp, logger };
}

const input = {
  brokerUserId: 'broker-1',
  brokerName: 'Ana Corretora',
  propertyKind: 'Usado' as const,
  propertyValue: 250000,
  contactPhone: '85999999999',
  accompanyingName: 'João',
  documents: [
    {
      documentKey: 'usado-matricula',
      filename: 'matricula.pdf',
      contentBase64: Buffer.from('pdf').toString('base64'),
    },
  ],
};

describe('ProcessEngineeringRequestUseCase — aviso no sino', () => {
  it('avisa cada ADM com o link para a solicitação', async () => {
    const { store, created } = buildStore(['admin-1', 'admin-2']);
    const { useCase } = buildUseCase(new NotificationService(store));

    await useCase.execute(input);

    expect(created).toHaveLength(2);
    expect(created.map((item) => item.userId)).toEqual(['admin-1', 'admin-2']);
    expect(created[0]).toMatchObject({
      type: 'engineering_request_submitted',
      engineeringRequestId: 'req-1',
      title: 'Nova solicitação de engenharia',
    });
    expect(created[0].message).toContain('ENG-007');
    expect(created[0].message).toContain('Ana Corretora');
  });

  it('não avisa o próprio ADM que enviou', async () => {
    const { store, created } = buildStore(['broker-1', 'admin-2']);
    const { useCase } = buildUseCase(new NotificationService(store));

    await useCase.execute(input);

    expect(created.map((item) => item.userId)).toEqual(['admin-2']);
  });

  it('se o sino falhar a solicitação continua e o WhatsApp sai', async () => {
    const { store } = buildStore(['admin-1']);
    store.createMany = vi.fn(async () => {
      throw new Error('banco fora');
    });
    const { useCase, whatsApp, logger } = buildUseCase(new NotificationService(store));

    const result = await useCase.execute(input);

    expect(result.requestId).toBe('req-1');
    expect(whatsApp.sendTextToConfiguredChat).toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });
});
