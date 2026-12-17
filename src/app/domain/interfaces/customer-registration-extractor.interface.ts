import { CustomerRegistrationData } from '../constants/customer-registration-fields.constants.js';

export interface CustomerRegistrationExtractionInput {
  clientName: string;
  brokerName: string;
  documentTexts: Array<{
    filename: string;
    originalName: string;
    text: string;
    visionInputs: Array<{
      filename: string;
      mimeType: string;
      dataUrl: string;
    }>;
  }>;
  additionalMessages: string[];
  /**
   * Lê a OUTRA pessoa da proposta (cônjuge ou segundo proponente), não esta.
   * Sem documento de identificação dessa outra pessoa, o resultado vem vazio.
   */
  otherPersonOf?: { name: string; cpf: string };
}

export interface CustomerRegistrationExtractor {
  extract(
    input: CustomerRegistrationExtractionInput,
  ): Promise<CustomerRegistrationData | undefined>;
  /** Segunda leitura só do comprovante de residência (endereço vazio na principal). */
  extractAddress?(input: {
    clientName: string;
    document: CustomerRegistrationExtractionInput['documentTexts'][number];
  }): Promise<Partial<Record<string, string>> | undefined>;
  /** Segunda leitura só da identidade: filiação (Nome da Mãe vazio na principal). */
  extractParents?(input: {
    clientName: string;
    document: CustomerRegistrationExtractionInput['documentTexts'][number];
  }): Promise<Partial<Record<string, string>> | undefined>;
}
