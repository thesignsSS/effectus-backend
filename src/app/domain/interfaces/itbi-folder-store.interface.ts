import type { ItbiItemKey, ItbiReading } from '../constants/itbi-folder.js';

export interface ItbiItemState {
  /** Escolha feita à mão; sem isso vale a sugestão do sistema. */
  documents?: string[];
  /** Conferido por alguém, para exatamente estes arquivos. */
  checked?: { by: string; at: string; documents: string[] };
  /** "Não precisa" marcado por alguém. */
  skipped?: { by: string; at: string };
}

export interface ItbiFolderState {
  readings: Record<string, ItbiReading>;
  items: Partial<Record<ItbiItemKey, ItbiItemState>>;
}

export interface ItbiCity {
  link: string;
  notes: string;
}

export interface ItbiFolderStore {
  get(proposalId: string): Promise<ItbiFolderState>;
  save(proposalId: string, state: ItbiFolderState): Promise<void>;
  /** `null` quando ninguém ajustou o município. */
  getCity(city: string): Promise<ItbiCity | null>;
  saveCity(city: string, value: ItbiCity, author: string): Promise<void>;
}
