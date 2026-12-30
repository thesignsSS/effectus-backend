/** Aparelho que ativou os avisos (o endereço é dado pelo navegador dele). */
export interface PushSubscriptionRecord {
  endpoint: string;
  userId: string;
  p256dh: string;
  auth: string;
}

/** Par de chaves com que o servidor assina os avisos (base64url). */
export interface PushServerKey {
  publicKey: string;
  privateKey: string;
}

export interface PushStore {
  /** Guarda a chave só se ainda não houver uma e devolve a que vale. */
  loadOrCreateKey(create: () => PushServerKey): Promise<PushServerKey>;
  /** O mesmo aparelho passa a ser de quem entrou por último. */
  save(subscription: PushSubscriptionRecord): Promise<void>;
  listByUsers(userIds: string[]): Promise<PushSubscriptionRecord[]>;
  /** Com userId, só apaga se o aparelho for dessa pessoa. */
  remove(endpoint: string, userId?: string): Promise<void>;
}
