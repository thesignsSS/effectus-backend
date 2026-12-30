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
// PDF que já tem texto: só a 1ª página vai como imagem (eram 3); o texto vai inteiro.
const MAX_PDF_VISION_PAGES = 1;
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

/**
 * Senhas a partir dos dados que a leitura achou de cada pessoa da proposta
 * (cliente, cônjuge, 2º proponente): CPF e data de nascimento (PROP-613: o CPF
 * do cônjuge estava só na foto do documento, não no texto).
 */
export function pdfPasswordCandidatesFromPeople(
  people: Array<Record<string, string | undefined> | undefined>,
): string[] {
  const cpfs: string[] = [];
  const dates: string[] = [];
  for (const data of people) {
    if (!data) continue;
    cpfs.push(data['CPF do Cliente'] ?? '', data['CPF do Cônjuge'] ?? '');
    const birth = (data['Data de Nascimento'] ?? '').match(/(\d{2})\D?(\d{2})\D?(\d{4})/);
    if (birth) dates.push(`${birth[1]}${birth[2]}${birth[3]}`, `${birth[1]}${birth[2]}${birth[3]!.slice(2)}`);
  }
  return [...new Set([...pdfPasswordCandidates(...cpfs), ...dates])];
}

/**
 * Senha que o corretor escreveu nos comentários ou nas informações da proposta:
 * "senha: 12345", "senha do comprovante é 12345", "a senha 12345".
 */
export function pdfPasswordsWrittenIn(text: string | undefined): string[] {
  const found: string[] = [];
  for (const match of (text ?? '').matchAll(/senha\b[^:=\n]{0,60}?(?:[:=]|\s(?:é|e)\s)\s*["']?([^\s"',;]{3,30})/gi)) {
    found.push(match[1]!.replace(/[.)]$/, ''));
  }
  for (const match of (text ?? '').matchAll(/senha\s+(\d{3,20})\b/gi)) found.push(match[1]!);
  return [...new Set(found)];
}

/** Máximo de senhas tiradas dos outros documentos (cada uma é uma tentativa de abrir). */
const MAX_TEXT_PASSWORDS = 40;

function isValidCpf(digits: string): boolean {
  if (!/^\d{11}$/.test(digits) || /^(\d)\1{10}$/.test(digits)) return false;
  const check = (length: number) => {
    const sum = [...digits.slice(0, length)].reduce((total, digit, index) => total + Number(digit) * (length + 1 - index), 0);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  return check(9) === Number(digits[9]) && check(10) === Number(digits[10]);
}

/**
 * Senhas tiradas do texto dos outros documentos da proposta (PROP-613): o PDF
 * com senha pode ser do cônjuge (outro CPF) ou usar a data de nascimento.
 * - todo CPF válido que aparece (mesmas variações de pdfPasswordCandidates);
 * - data de nascimento (perto de "nasc"): DDMMAAAA e DDMMAA.
 */
export function pdfPasswordCandidatesFromText(texts: string[]): string[] {
  const cpfs: string[] = [];
  const dates: string[] = [];
  for (const text of texts) {
    // Aceita "123.456.789-01", "12345678901" e o que a leitura de foto separa com espaço.
    for (const match of text.matchAll(/(?<!\d)(\d{3})[.\s]?(\d{3})[.\s]?(\d{3})[-\s]?(\d{2})(?!\d)/g)) {
      const digits = match.slice(1, 5).join('');
      if (isValidCpf(digits)) cpfs.push(digits);
    }
    for (const match of text.matchAll(/nasc\D{0,40}?(\d{2})[/.-](\d{2})[/.-](\d{4})/gi)) {
      const [, day, month, year] = match;
      dates.push(`${day}${month}${year}`, `${day}${month}${year!.slice(2)}`);
    }
  }
  return [...new Set([...pdfPasswordCandidates(...cpfs), ...dates])].slice(0, MAX_TEXT_PASSWORDS);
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

  /**
   * Primeira e últimas páginas, para achar o fecho de uma certidão: a leitura
   * comum de um PDF escaneado para na 4ª página. Só passa pelo OCR a página
   * que não tem texto. Foto é lida inteira.
   */
  async readEnds(document: Document, filename: string): Promise<string> {
    if (document.extension.toLowerCase() !== FileExtension.PDF) {
      return (await this.extractText(document, filename, []))?.text ?? '';
    }

    const { parser, result } = await this.openPdf(document, filename, []);
    try {
      const total = Math.max(result.total, 1);
      const wanted = [...new Set([1, total - 2, total - 1, total])].filter((page) => page >= 1);
      const texts: string[] = [];

      for (const number of wanted) {
        const native = this.normalizeExtractedText(result.pages.find((page) => page.num === number)?.text ?? '');
        if (this.hasUsefulPdfText(native, 1)) {
          texts.push(native);
          continue;
        }
        const [page] = (
          await parser.getScreenshot({ partial: [number], desiredWidth: PDF_RENDER_WIDTH, imageBuffer: true, imageDataUrl: false })
        ).pages;
        const scanned = page
          ? await this.ocrProvider.extractText({
              buffer: Buffer.from(page.data),
              filename: `${filename}_pagina_${number}.png`,
              extension: FileExtension.PNG,
            })
          : null;
        texts.push(native, this.normalizeExtractedText(scanned?.text ?? ''));
      }

      return texts.filter(Boolean).join('\n\n');
    } finally {
      await parser.destroy();
    }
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
