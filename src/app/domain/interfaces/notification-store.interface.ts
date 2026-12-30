export type NotificationType =
  | 'proposal_submitted'
  | 'proposal_status_changed'
  | 'proposal_comment_added'
  | 'proposal_resubmitted'
  | 'proposal_collaborator_added'
  | 'proposal_invitation_received'
  | 'proposal_email_reply_received'
  | 'caixa_registration_completed'
  | 'caixa_registration_attention'
  | 'caixa_robot_session_lost'
  | 'engineering_request_submitted'
  | 'engineering_request_status_changed'
  | 'engineering_request_comment_added'
  | 'chat_message';

export interface NotificationItem {
  id: string;
  userId: string;
  proposalId: string | null;
  conversationId: string | null;
  engineeringRequestId: string | null;
  type: NotificationType;
  title: string;
  message: string;
  createdAt: string;
  readAt: string | null;
}

export interface CreateNotificationInput {
  userId: string;
  proposalId?: string;
  conversationId?: string;
  engineeringRequestId?: string;
  type: NotificationType;
  title: string;
  message: string;
  /**
   * Título na tela do celular. Aparece com o aparelho bloqueado: só o número da proposta,
   * nunca nome ou dado do cliente. Sem isto, o aviso fica só no sino.
   */
  pushTitle?: string;
}

export interface NotificationStore {
  createMany(input: CreateNotificationInput[]): Promise<NotificationItem[]>;
  listByUser(userId: string): Promise<NotificationItem[]>;
  markAsRead(userId: string, notificationId: string): Promise<void>;
  markAllAsRead(userId: string): Promise<void>;
  listUserIdsByRole(role: 'admin' | 'broker'): Promise<string[]>;
}
