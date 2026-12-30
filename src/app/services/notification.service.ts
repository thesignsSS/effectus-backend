import {
  CreateNotificationInput,
  NotificationItem,
  NotificationStore,
} from '../domain/interfaces/notification-store.interface.js';
import { ProposalStatus } from '../domain/interfaces/proposal-store.interface.js';

const STATUS_LABELS: Record<ProposalStatus, string> = {
  em_analise: 'Em análise',
  pendente: 'Pendente',
  condicionado: 'Condicionado',
  reprovado: 'Reprovado',
  aprovado: 'Aprovado',
  validacao_renda: 'Validação de Renda',
  renda_validada: 'Renda Validada',
  renda_nao_validada: 'Renda Não Validada',
  engenharia: 'Engenharia',
  formularios: 'Formulários',
  aguardando_reserva: 'Aguardando Reserva',
  conformidade: 'Conformidade',
  agendamento_agencia: 'Agendamento na Agência',
  itbi: 'ITBI',
  assinatura_contrato: 'Assinatura de Contrato',
  registro: 'Registro',
  finalizado: 'Finalizado',
};

export class NotificationService {
  constructor(private readonly store: NotificationStore) {}

  async notifyAdminsAboutSubmittedProposal(input: {
    proposalId: string;
    proposalCode: string;
    brokerName: string;
  }): Promise<NotificationItem[]> {
    const adminIds = await this.store.listUserIdsByRole('admin');

    return this.store.createMany(
      adminIds.map((userId) => ({
        userId,
        proposalId: input.proposalId,
        type: 'proposal_submitted',
        title: 'Nova proposta para análise',
        message: `A proposta ${input.proposalCode} foi enviada por ${input.brokerName} e está em análise.`,
      })),
    );
  }

  async notifyBrokerAboutStatusChanged(input: {
    proposalId: string;
    proposalCode: string;
    brokerUserId: string;
    nextStatus: ProposalStatus;
  }): Promise<NotificationItem[]> {
    return this.store.createMany([
      {
        userId: input.brokerUserId,
        proposalId: input.proposalId,
        type: 'proposal_status_changed',
        title: 'Status da proposta atualizado',
        message: `A proposta ${input.proposalCode} mudou para ${STATUS_LABELS[input.nextStatus]}.`,
        pushTitle: `${input.proposalCode}: ${STATUS_LABELS[input.nextStatus]}`,
      },
    ]);
  }

  async notifyAdminsAboutComment(input: {
    proposalId: string;
    proposalCode: string;
    authorName: string;
    excludeUserId?: string;
  }): Promise<NotificationItem[]> {
    return this.notifyAdmins({
      proposalId: input.proposalId,
      proposalCode: input.proposalCode,
      title: 'Novo comentário em proposta',
      message: `${input.authorName} registrou um comentário na proposta ${input.proposalCode}.`,
      type: 'proposal_comment_added',
      excludeUserId: input.excludeUserId,
      pushTitle: `${input.proposalCode}: novo comentário`,
    });
  }

  /** Comentário do escritório: avisa o corretor dono da proposta. */
  async notifyBrokerAboutComment(input: {
    proposalId: string;
    proposalCode: string;
    brokerUserId: string;
    authorName: string;
  }): Promise<NotificationItem[]> {
    return this.store.createMany([
      {
        userId: input.brokerUserId,
        proposalId: input.proposalId,
        type: 'proposal_comment_added',
        title: 'Novo comentário em proposta',
        message: `${input.authorName} registrou um comentário na proposta ${input.proposalCode}.`,
        pushTitle: `${input.proposalCode}: novo comentário`,
      },
    ]);
  }

  async notifyAdminsAboutResubmission(input: {
    proposalId: string;
    proposalCode: string;
    brokerName: string;
    excludeUserId?: string;
  }): Promise<NotificationItem[]> {
    return this.notifyAdmins({
      proposalId: input.proposalId,
      proposalCode: input.proposalCode,
      title: 'Proposta reenviada para análise',
      message: `${input.brokerName} reenviou a proposta ${input.proposalCode} para análise.`,
      type: 'proposal_resubmitted',
      excludeUserId: input.excludeUserId,
    });
  }

  async notifyAdminsAboutEmailReply(input: {
    proposalId: string;
    sender: string | null;
    subject: string;
  }): Promise<NotificationItem[]> {
    const adminIds = await this.store.listUserIdsByRole('admin');

    return this.store.createMany(
      adminIds.map((userId) => ({
        userId,
        proposalId: input.proposalId,
        type: 'proposal_email_reply_received',
        title: 'Resposta de e-mail recebida',
        message: `${input.sender ?? 'O destinatário'} respondeu ao e-mail "${input.subject}".`,
      })),
    );
  }

  async notifyAdminsAboutEngineeringRequest(input: {
    requestId: string;
    requestCode: string;
    brokerName: string;
    propertyKind: string;
    excludeUserId?: string;
  }): Promise<NotificationItem[]> {
    const adminIds = await this.store.listUserIdsByRole('admin');
    const recipients = adminIds.filter((userId) => userId !== input.excludeUserId);

    return this.store.createMany(
      recipients.map((userId) => ({
        userId,
        engineeringRequestId: input.requestId,
        type: 'engineering_request_submitted' as const,
        title: 'Nova solicitação de engenharia',
        message: `${input.brokerName} enviou a solicitação ${input.requestCode} (imóvel ${input.propertyKind.toLowerCase()}).`,
      })),
    );
  }

  /**
   * Avisa o corretor dono da solicitação de engenharia quando outra pessoa
   * muda a etapa ou comenta nela. Quem fez a mudança não recebe aviso.
   */
  async notifyBrokerAboutEngineeringRequestUpdate(input: {
    ownerUserId: string;
    actorUserId: string;
    actorName: string;
    requestId: string;
    requestCode: string;
    newStatusLabel?: string;
    commented?: boolean;
  }): Promise<NotificationItem[]> {
    if (input.ownerUserId === input.actorUserId) {
      return [];
    }

    const items: CreateNotificationInput[] = [];

    if (input.newStatusLabel) {
      items.push({
        userId: input.ownerUserId,
        engineeringRequestId: input.requestId,
        type: 'engineering_request_status_changed',
        title: 'Etapa da engenharia atualizada',
        message: `A solicitação ${input.requestCode} mudou para ${input.newStatusLabel}.`,
      });
    }

    if (input.commented) {
      items.push({
        userId: input.ownerUserId,
        engineeringRequestId: input.requestId,
        type: 'engineering_request_comment_added',
        title: 'Novo comentário na engenharia',
        message: `${input.actorName} comentou na solicitação ${input.requestCode}.`,
      });
    }

    return this.store.createMany(items);
  }

  /** Avisa os ADMs quando um corretor comenta numa solicitação de engenharia. */
  async notifyAdminsAboutEngineeringComment(input: {
    requestId: string;
    requestCode: string;
    authorName: string;
    excludeUserId?: string;
  }): Promise<NotificationItem[]> {
    const adminIds = await this.store.listUserIdsByRole('admin');
    const recipients = adminIds.filter((userId) => userId !== input.excludeUserId);

    return this.store.createMany(
      recipients.map((userId) => ({
        userId,
        engineeringRequestId: input.requestId,
        type: 'engineering_request_comment_added' as const,
        title: 'Novo comentário na engenharia',
        message: `${input.authorName} comentou na solicitação ${input.requestCode}.`,
      })),
    );
  }

  async listAdminUserIds(): Promise<string[]> {
    return this.store.listUserIdsByRole('admin');
  }

  /** Documentos que faltam ou estão vencidos, vistos na leitura da proposta. */
  async notifyBrokerAboutDocumentIssues(input: {
    proposalId: string;
    proposalCode: string;
    brokerUserId: string;
    issues: string[];
  }): Promise<NotificationItem[]> {
    const first = input.issues.slice(0, 3).map((issue) => issue.split(':')[0]).join(', ');
    const more = input.issues.length > 3 ? ' e outros' : '';

    return this.store.createMany([
      {
        userId: input.brokerUserId,
        proposalId: input.proposalId,
        // Tipo já aceito pela tabela de avisos (sem migration).
        type: 'caixa_registration_attention',
        title: `Documentos pendentes na proposta ${input.proposalCode}`,
        message: `Confira na proposta o que falta mandar: ${first}${more}.`,
        pushTitle: `${input.proposalCode}: falta documento`,
      },
    ]);
  }

  async notifyBrokerAboutMatricula(input: {
    proposalId: string;
    proposalCode: string;
    brokerUserId: string;
    message: string;
  }): Promise<NotificationItem[]> {
    return this.store.createMany([
      {
        userId: input.brokerUserId,
        proposalId: input.proposalId,
        // Tipo já aceito pela tabela de avisos (sem migration).
        type: 'caixa_registration_attention',
        title: `Atualize a matrícula da proposta ${input.proposalCode}`,
        message: input.message,
        pushTitle: `${input.proposalCode}: atualize a matrícula`,
      },
    ]);
  }

  async notifyAdminsAboutCaixaRegistration(input: {
    proposalId: string;
    type: 'caixa_registration_completed' | 'caixa_registration_attention';
    title: string;
    message: string;
  }): Promise<NotificationItem[]> {
    const adminIds = await this.store.listUserIdsByRole('admin');

    return this.store.createMany(
      adminIds.map((userId) => ({
        userId,
        proposalId: input.proposalId,
        type: input.type,
        title: input.title,
        message: input.message,
      })),
    );
  }

  async notifyAdminsAboutCaixaRobotSessionLost(
    message: string,
  ): Promise<NotificationItem[]> {
    const adminIds = await this.store.listUserIdsByRole('admin');

    return this.store.createMany(
      adminIds.map((userId) => ({
        userId,
        type: 'caixa_robot_session_lost' as const,
        title: 'Sessão do CAIXA Aqui caiu',
        message,
      })),
    );
  }

  /** Falha registrada pelo monitor (fase 1 do agente de triagem): todos os admins. */
  /** Aviso no sino de todos os administradores (relatório e reflexos das falhas). */
  async notifyAdminsAboutFailures(input: { title: string; message: string }): Promise<NotificationItem[]> {
    const adminIds = await this.store.listUserIdsByRole('admin');
    return this.store.createMany(
      adminIds.map((userId) => ({
        userId,
        type: 'caixa_registration_attention' as const,
        title: input.title.slice(0, 160),
        message: truncateMessage(input.message),
      })),
    );
  }

  async notifyAdminsAboutIncident(incident: {
    title: string;
    message: string;
    proposalId: string | null;
    occurrences: number;
  }): Promise<NotificationItem[]> {
    const adminIds = await this.store.listUserIdsByRole('admin');
    const repeated = incident.occurrences > 1 ? ` (aconteceu ${incident.occurrences} vezes)` : '';

    return this.store.createMany(
      adminIds.map((userId) => ({
        userId,
        ...(incident.proposalId ? { proposalId: incident.proposalId } : {}),
        type: 'caixa_registration_attention' as const,
        title: `Falha: ${incident.title}`.slice(0, 160),
        message: truncateMessage(`${incident.message}${repeated}`),
      })),
    );
  }

  async notifyUserAboutChatMessage(input: {
    userId: string;
    conversationId: string;
    senderName: string;
    messagePreview: string;
  }): Promise<NotificationItem | null> {
    const notifications = await this.store.createMany([
      {
        userId: input.userId,
        conversationId: input.conversationId,
        type: 'chat_message',
        title: 'Nova mensagem no chat',
        message: `${input.senderName}: ${truncateMessage(input.messagePreview)}`,
      },
    ]);

    return notifications[0] ?? null;
  }

  async notifyProposalOwnerAboutNewCollaborator(input: {
    ownerUserId: string;
    proposalId: string;
    proposalCode: string;
    guestName: string;
  }): Promise<NotificationItem | null> {
    const notifications = await this.store.createMany([
      {
        userId: input.ownerUserId,
        proposalId: input.proposalId,
        type: 'proposal_collaborator_added',
        title: 'Novo convidado na proposta',
        message: `${input.guestName} agora está vinculado à proposta ${input.proposalCode}.`,
      },
    ]);

    return notifications[0] ?? null;
  }

  async notifyUserAboutProposalInvitation(input: {
    userId: string;
    proposalId: string;
    proposalCode: string;
    inviterName: string;
  }): Promise<NotificationItem | null> {
    const notifications = await this.store.createMany([
      {
        userId: input.userId,
        proposalId: input.proposalId,
        type: 'proposal_invitation_received',
        title: 'Novo convite de proposta',
        message: `${input.inviterName} convidou você para a proposta ${input.proposalCode}.`,
      },
    ]);

    return notifications[0] ?? null;
  }

  async listByUser(userId: string) {
    return this.store.listByUser(userId);
  }

  async markAsRead(userId: string, notificationId: string) {
    await this.store.markAsRead(userId, notificationId);
  }

  async markAllAsRead(userId: string) {
    await this.store.markAllAsRead(userId);
  }

  private async notifyAdmins(input: {
    proposalId: string;
    proposalCode: string;
    title: string;
    message: string;
    type: CreateNotificationInput['type'];
    excludeUserId?: string;
    pushTitle?: string;
  }): Promise<NotificationItem[]> {
    const adminIds = await this.store.listUserIdsByRole('admin');
    const recipients = adminIds.filter((userId) => userId !== input.excludeUserId);

    return this.store.createMany(
      recipients.map((userId) => ({
        userId,
        proposalId: input.proposalId,
        type: input.type,
        title: input.title,
        message: input.message,
        ...(input.pushTitle ? { pushTitle: input.pushTitle } : {}),
      })),
    );
  }
}

function truncateMessage(message: string) {
  const normalized = message.trim();

  if (normalized.length <= 80) {
    return normalized;
  }

  return `${normalized.slice(0, 77)}...`;
}
