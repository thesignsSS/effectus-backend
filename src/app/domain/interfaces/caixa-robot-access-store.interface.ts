/** Acesso de um computador ao robô CAIXA. O código e a chave ficam só em resumo (SHA-256). */
export interface CaixaRobotAccessRecord {
  id: string;
  name: string;
  /** Vazio enquanto o instalador não foi usado. */
  keyHash: string | null;
  revoked: boolean;
}

export interface CaixaRobotAccessStore {
  list(): Promise<CaixaRobotAccessRecord[]>;
  create(input: { name: string; codeHash: string; codeExpiresAt: string; createdBy: string }): Promise<void>;
  /** Troca o código pela chave, uma vez só. Devolve null se já foi usado, venceu ou foi cancelado. */
  redeem(input: { codeHash: string; keyHash: string; now: string }): Promise<CaixaRobotAccessRecord | null>;
  revoke(id: string, now: string): Promise<void>;
  /** Cancela os instaladores ainda não usados com este nome. */
  revokePending(name: string, now: string): Promise<void>;
}
