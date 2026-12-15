import {
  StatementReading,
  computeStatementAverage,
  formatStatementAverage,
} from '../domain/constants/bank-statement-average.js';
import { Document } from '../domain/entities/document.entity.js';
import { Logger } from '../domain/interfaces/logger.interface.js';
import { ProposalStore } from '../domain/interfaces/proposal-store.interface.js';
import { ExtractDocumentInfoUseCase } from '../use-cases/extract-document-info.usecase.js';
import { getFileExtension } from '../utils/file-validator.js';

const STATEMENT_NAME = /extrato|statement|movimenta/i;
const STATEMENT_TEXT = /extrato|saldo anterior|saldo do dia|lan[çc]amentos/i;
const MAX_DOCUMENTS = 12;
const CONCURRENCY = 3;

/** Pergunta do assistente que pede a média dos extratos. */
export function isStatementAverageRequest(message: string): boolean {
  return /m[ée]dia/i.test(message) && /extrato|entra(?:da)?s?|cr[ée]dito|renda|movimenta|conta/i.test(message);
}

interface StatementReader {
  enabled: boolean;
  read(input: { filename: string; text: string; clientName: string }): Promise<StatementReading>;
}

/** Média do que entra na conta, pelos extratos anexados na proposta. */
export class BankStatementAverageService {
  constructor(
    private readonly proposalStore: Pick<ProposalStore, 'getById'>,
    private readonly storage: { download(location: string): Promise<Buffer> },
    private readonly extractDocumentInfo: Pick<ExtractDocumentInfoUseCase, 'execute'>,
    private readonly reader: StatementReader,
    private readonly logger: Logger,
  ) {}

  async answer(input: { proposalId: string; userId: string }): Promise<string> {
    if (!this.reader.enabled) {
      return 'A leitura de extratos está indisponível no momento.';
    }

    // getById só devolve a proposta se o usuário tem acesso a ela.
    const proposal = await this.proposalStore.getById({ brokerUserId: input.userId, proposalId: input.proposalId });

    if (!proposal) {
      return 'Não encontrei essa proposta (ou você não tem acesso a ela).';
    }

    const all = [...proposal.documents, ...proposal.incomeValidationDocuments].filter((document) =>
      /\.(pdf|jpe?g|png)$/i.test(document.originalFilename || document.displayName),
    );
    const named = all.filter((document) => STATEMENT_NAME.test(`${document.displayName} ${document.originalFilename}`));
    // Sem "extrato" no nome: olha os PDFs e fica com os que parecem extrato.
    const candidates = (named.length > 0 ? named : all.filter((document) => /\.pdf$/i.test(document.originalFilename))).slice(
      0,
      MAX_DOCUMENTS,
    );
    const readings: StatementReading[] = [];
    const files: string[] = [];
    const unreadable: string[] = [];

    const work = candidates.map((document) => async () => {
      const filename = document.displayName || document.originalFilename;

      try {
        const buffer = await this.storage.download(document.storageLocation);
        const reading = await this.extractDocumentInfo.execute({
          document: new Document(filename, getFileExtension(filename), buffer, 'effectus-site', new Date()),
          filename,
        });
        const text = reading?.text ?? '';

        if (named.length === 0 && !STATEMENT_TEXT.test(text)) {
          return; // não é extrato
        }

        if (text.replace(/\s/g, '').length < 80) {
          unreadable.push(filename);
          return;
        }

        readings.push(await this.reader.read({ filename, text, clientName: proposal.client.name }));
        files.push(filename);
      } catch (error) {
        this.logger.warn('Média dos extratos: arquivo não lido', {
          proposalId: input.proposalId,
          error: error instanceof Error ? error.message : String(error),
        });
        unreadable.push(filename);
      }
    });

    for (let index = 0; index < work.length; index += CONCURRENCY) {
      await Promise.all(work.slice(index, index + CONCURRENCY).map((run) => run()));
    }

    if (readings.length === 0) {
      return unreadable.length > 0
        ? `Não consegui ler os extratos da ${proposal.proposalCode} (${unreadable.join(', ')}). Se forem fotos ou PDFs escaneados, anexe o PDF do banco.`
        : `Não achei extratos bancários anexados na ${proposal.proposalCode}.`;
    }

    return formatStatementAverage(computeStatementAverage(readings, proposal.client.name), {
      proposalCode: proposal.proposalCode,
      files: files.sort(),
      unreadable,
    });
  }
}
