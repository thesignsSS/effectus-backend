import { PDFParse } from 'pdf-parse';
import { FileExtension } from '../domain/constants/file.constants.js';
import { Document } from '../domain/entities/document.entity.js';
import { Logger } from '../domain/interfaces/logger.interface.js';
import { OcrProvider } from '../domain/interfaces/ocr.interface.js';

export interface DocumentTextExtractionResult {
  text: string;
  confidence?: number;
  visionInputs: DocumentVisionInput[];
}

export interface DocumentVisionInput {
  filename: string;
  mimeType: string;
  dataUrl: string;
}

/**
 * Abaixo disto (letras e números por página) o texto do PDF não basta: é o
 * caso da CNH-e e do RG digital, que só trazem títulos como texto e os dados
 * da pessoa como imagem. Aí as páginas também passam pelo OCR.
 */
const MIN_PDF_TEXT_CHARS_PER_PAGE = 300;
/** Páginas de um PDF com texto que vão como imagem para a IA conferir. */
const MAX_PDF_VISION_PAGES = 3;
/**
 * Páginas de um PDF escaneado que passam pelo OCR e vão como imagem. Documento
 * de cartório com dezenas de páginas derrubava o servidor por falta de memória
 * (PROP-587); os dados da pessoa ficam nas primeiras páginas.
 */
const MAX_SCANNED_PDF_PAGES = 4;
const PDF_RENDER_WIDTH = 1400;

/** PDF com senha que nenhuma das senhas tentadas abriu (PROP-607). */
export class ProtectedPdfError extends Error {
  constructor(readonly filename: string) {
    super(`PDF protegido por senha: ${filename}`);
    this.name = 'ProtectedPdfError';
  }
}

/**
 * Senhas que bancos e órgãos costumam pôr em extrato e contracheque: o começo
 * do CPF do titular (3 a 6 números) ou o CPF inteiro.
 */
export function pdfPasswordCandidates(...cpfs: Array<string | undefined>): string[] {
  const candidates: string[] = [];
  for (const cpf of cpfs) {
    const digits = (cpf ?? '').replace(/\D/g, '');
    if (digits.length !== 11) continue;
    candidates.push(digits.slice(0, 5), digits.slice(0, 3), digits.slice(0, 4), digits.slice(0, 6), digits, digits.slice(0, 9));
  }
  return [...new Set(candidates)];
}

function isPasswordError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === 'PasswordException' || /no password given|incorrect password/i.test(error.message);
}

export class ExtractDocumentInfoUseCase {
  private readonly imageExtensions = new Set<string>([
    FileExtension.JPG,
    FileExtension.JPEG,
    FileExtension.PNG,
  ]);

  constructor(
    private readonly ocrProvider: OcrProvider,
    private readonly logger: Logger,
  ) {}

  async execute(input: {
    document: Document;
    filename: string;
    messageId?: string;
    clientName?: string;
    brokerName?: string;
    /** Senhas para tentar se o PDF vier protegido (ver pdfPasswordCandidates). */
    pdfPasswords?: string[];
  }): Promise<DocumentTextExtractionResult | undefined> {
    const textOutput = await this.extractText(input.document, input.filename, input.pdfPasswords ?? []);

    if (!textOutput) {
      return undefined;
    }

    if (!textOutput.text && textOutput.visionInputs.length === 0) {
      this.logger.warn('Leitura do documento não encontrou texto', {
        filename: input.filename,
      });
      return undefined;
    }

    this.logger.info('Leitura do documento concluída', {
      sourceFilename: input.filename,
      confidence: textOutput.confidence,
      textLength: textOutput.text.length,
    });

    return textOutput;
  }

  private async extractText(
    document: Document,
    filename: string,
    pdfPasswords: string[],
  ): Promise<DocumentTextExtractionResult | undefined> {
    const extension = document.extension.toLowerCase();

    if (extension === FileExtension.PDF) {
      return this.extractPdfText(document, filename, pdfPasswords);
    }

    if (!this.imageExtensions.has(extension)) {
      return undefined;
    }

    const ocrOutput = await this.ocrProvider.extractText({
      buffer: document.buffer,
      filename,
      extension: document.extension,
    });

    return {
      ...ocrOutput,
      visionInputs: [
        {
          filename,
          mimeType: this.getImageMimeType(extension),
          dataUrl: this.toDataUrl(document.buffer, this.getImageMimeType(extension)),
        },
      ],
    };
  }

  /**
   * Abre o PDF; se vier com senha, tenta as senhas dadas. Nenhuma abriu:
   * ProtectedPdfError (quem chama pula o arquivo e pede ao corretor).
   */
  private async openPdf(
    document: Document,
    filename: string,
    pdfPasswords: string[],
  ): Promise<{ parser: PDFParse; result: Awaited<ReturnType<PDFParse['getText']>> }> {
    const attempts: Array<string | undefined> = [undefined, ...pdfPasswords];

    for (const [index, password] of attempts.entries()) {
      const parser = new PDFParse({
        data: new Uint8Array(document.buffer),
        ...(password ? { password } : {}),
      });

      try {
        const result = await parser.getText();
        if (password) {
          // A senha não vai para o log.
          this.logger.info('PDF com senha aberto com a senha do CPF do cliente', { filename, tentativa: index });
        }
        return { parser, result };
      } catch (error) {
        await parser.destroy();
        if (!isPasswordError(error)) throw error;
      }
    }

    this.logger.warn('PDF com senha: nenhuma senha tentada abriu', { filename, tentativas: pdfPasswords.length });
    throw new ProtectedPdfError(filename);
  }

  private async extractPdfText(
    document: Document,
    filename: string,
    pdfPasswords: string[] = [],
  ): Promise<DocumentTextExtractionResult> {
    this.logger.info('Leitura de PDF iniciada', {
      filename,
      provider: 'pdf-parse',
    });

    const { parser, result } = await this.openPdf(document, filename, pdfPasswords);

    try {
      const text = this.normalizeExtractedText(result.text);
      const pageCount = Math.max(result.total, 1);

      if (this.hasUsefulPdfText(text, pageCount)) {
        return {
          text,
          visionInputs: await this.renderPdfPagesForVision(parser, filename),
        };
      }

      const scanned = await this.extractScannedPdfText(parser, filename);
      const nativeText = this.stripPageMarkers(text);

      return nativeText
        ? { ...scanned, text: [nativeText, scanned.text].filter(Boolean).join('\n\n') }
        : scanned;
    } finally {
      await parser.destroy();
    }
  }

  /**
   * PDF que já tem texto: as primeiras páginas vão também como imagem, para a
   * IA ver o que está em figura (foto, carimbo, campos desenhados).
   */
  private async renderPdfPagesForVision(
    parser: PDFParse,
    filename: string,
  ): Promise<DocumentVisionInput[]> {
    try {
      const screenshots = await parser.getScreenshot({
        first: MAX_PDF_VISION_PAGES,
        desiredWidth: PDF_RENDER_WIDTH,
        imageBuffer: true,
        imageDataUrl: false,
      });

      return screenshots.pages.map((page) => ({
        filename: `${filename}_pagina_${page.pageNumber}.png`,
        mimeType: 'image/png',
        dataUrl: this.toDataUrl(Buffer.from(page.data), 'image/png'),
      }));
    } catch (error) {
      this.logger.warn('Não foi possível gerar imagens do PDF; seguindo só com o texto', {
        filename,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  private async extractScannedPdfText(
    parser: PDFParse,
    filename: string,
  ): Promise<DocumentTextExtractionResult> {
    this.logger.info('PDF com pouco texto selecionável, iniciando OCR das páginas', {
      filename,
    });

    const screenshots = await parser.getScreenshot({
      first: MAX_SCANNED_PDF_PAGES,
      desiredWidth: PDF_RENDER_WIDTH,
      imageBuffer: true,
      imageDataUrl: false,
    });
    const pageTexts: string[] = [];
    const confidences: number[] = [];
    const visionInputs: DocumentVisionInput[] = [];

    for (const page of screenshots.pages.slice(0, MAX_SCANNED_PDF_PAGES)) {
      const pageBuffer = Buffer.from(page.data);
      const pageFilename = `${filename}_pagina_${page.pageNumber}.png`;

      visionInputs.push({
        filename: pageFilename,
        mimeType: 'image/png',
        dataUrl: this.toDataUrl(pageBuffer, 'image/png'),
      });

      const pageOcr = await this.ocrProvider.extractText({
        buffer: pageBuffer,
        filename: pageFilename,
        extension: FileExtension.PNG,
      });
      const pageText = this.normalizeExtractedText(pageOcr.text);

      if (pageText) {
        pageTexts.push(`--- Página ${page.pageNumber} ---\n${pageText}`);
      }

      if (typeof pageOcr.confidence === 'number') {
        confidences.push(pageOcr.confidence);
      }
    }

    return {
      text: pageTexts.join('\n\n'),
      confidence:
        confidences.length > 0
          ? confidences.reduce((sum, confidence) => sum + confidence, 0) /
            confidences.length
          : undefined,
      visionInputs,
    };
  }

  private hasUsefulPdfText(text: string, pageCount: number): boolean {
    const alphaNumericCount = (
      this.stripPageMarkers(text).match(/[\p{L}\p{N}]/gu) ?? []
    ).length;

    return alphaNumericCount >= MIN_PDF_TEXT_CHARS_PER_PAGE * pageCount;
  }

  private stripPageMarkers(text: string): string {
    return text.replace(/--\s*\d+\s+of\s+\d+\s*--/giu, '').trim();
  }

  private normalizeExtractedText(text: string): string {
    return text
      .replace(/\r/g, '\n')
      .replace(/\u00ad/g, '')
      .replace(/[ \t]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  private getImageMimeType(extension: string): string {
    return extension === FileExtension.PNG ? 'image/png' : 'image/jpeg';
  }

  private toDataUrl(buffer: Buffer, mimeType: string): string {
    return `data:${mimeType};base64,${buffer.toString('base64')}`;
  }
}
