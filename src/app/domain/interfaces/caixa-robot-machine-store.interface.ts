/** Computador com o robô CAIXA instalado. */
export interface CaixaRobotMachineRecord {
  id: string;
  name: string;
  selected: boolean;
  lastSeenAt: string;
}

export interface CaixaRobotMachineStore {
  list(): Promise<CaixaRobotMachineRecord[]>;
  /** Cria ou atualiza nome e último sinal; não mexe em qual está escolhido. */
  save(machine: { id: string; name: string; lastSeenAt: string }): Promise<void>;
  /** Escolhe este computador e tira a escolha dos outros. */
  select(id: string): Promise<void>;
  /** Tira da lista (acesso cancelado). */
  remove(id: string): Promise<void>;
}
