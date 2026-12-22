import { beforeEach, describe, expect, it, vi } from 'vitest';

const pdf = vi.hoisted(() => ({
  text: '',
  total: 1,
  screenshotCalls: [] as Array<Record<string, unknown>>,
  screenshotFails: false,
  password: '' as string,
  opened: [] as Array<string | undefined>,
}));

vi.mock('pdf-parse', () => ({
  PDFParse: class {
    constructor(private readonly params: { password?: string } = {}) {}

    async getText() {
      pdf.opened.push(this.params.password);
      if (pdf.password && this.params.password !== pdf.password) {
        const error = new Error(this.params.password ? 'Incorrect Password' : 'No password given');
        error.name = 'PasswordException';
        throw error;
      }
      return { text: pdf.text, total: pdf.total, pages: [] };
    }

    async getScreenshot(params: Record<string, unknown>) {
      pdf.screenshotCalls.push(params);
      if (pdf.screenshotFails) throw new Error('canvas indisponível');
      const count = Math.min(Number(params.first ?? pdf.total), pdf.total);
      return {
        total: pdf.total,
        pages: Array.from({ length: count }, (_, index) => ({
          pageNumber: index + 1,
          data: new Uint8Array([index + 1]),
        })),
      };
    }

    async destroy() {}
  },
}));

const { ExtractDocumentInfoUseCase, ProtectedPdfError, pdfPasswordCandidates, pdfPasswordCandidatesFromPeople, pdfPasswordCandidatesFromText, pdfPasswordsWrittenIn } = await import(
  '../../src/app/use-cases/extract-document-info.usecase.js'
);
const { Document } = await import('../../src/app/domain/entities/document.entity.js');

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

function makeUseCase(ocrText = 'NOME RAFAEL PINTO RIBEIRO DATA NASCIMENTO 01/01/1990') {
  const ocr = { extractText: vi.fn(async () => ({ text: ocrText, confidence: 80 })) };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const useCase = new ExtractDocumentInfoUseCase(ocr, logger as any);
  return { useCase, ocr };
}

function readPdf(useCase: InstanceType<typeof ExtractDocumentInfoUseCase>) {
  return useCase.execute({
    document: new Document('doc', 'pdf', Buffer.from('%PDF'), 'site', new Date()),
    filename: 'doc.pdf',
  });
}

describe('ExtractDocumentInfoUseCase com PDF', () => {
  beforeEach(() => {
    pdf.text = '';
    pdf.total = 1;
    pdf.screenshotCalls = [];
    pdf.screenshotFails = false;
    pdf.password = '';
    pdf.opened = [];
  });

  it('passa pelo OCR o PDF que só tem títulos como texto (CNH-e) e mantém esses títulos', async () => {
    pdf.text = 'REPÚBLICA FEDERATIVA DO BRASIL MINISTÉRIO DOS TRANSPORTES CARTEIRA NACIONAL DE HABILITAÇÃO';
    const { useCase, ocr } = makeUseCase();

    const result = await readPdf(useCase);

    expect(ocr.extractText).toHaveBeenCalledTimes(1);
    expect(result?.text).toContain('CARTEIRA NACIONAL DE HABILITAÇÃO');
    expect(result?.text).toContain('RAFAEL PINTO RIBEIRO');
    expect(result?.visionInputs).toHaveLength(1);
  });

  it('não roda OCR em PDF com bastante texto, mas manda as primeiras páginas como imagem para a IA', async () => {
    pdf.total = 5;
    pdf.text = 'EXTRATO DE CONTA CORRENTE 123456 '.repeat(80);
    const { useCase, ocr } = makeUseCase();

    const result = await readPdf(useCase);

    expect(ocr.extractText).not.toHaveBeenCalled();
    expect(pdf.screenshotCalls[0]).toMatchObject({ first: 3 });
    expect(result?.visionInputs.map((input) => input.filename)).toEqual([
      'doc.pdf_pagina_1.png',
      'doc.pdf_pagina_2.png',
      'doc.pdf_pagina_3.png',
    ]);
    expect(result?.visionInputs[0].dataUrl).toMatch(/^data:image\/png;base64,/);
  });

  it('segue só com o texto quando não consegue gerar as imagens do PDF', async () => {
    pdf.text = 'BOLETO BANCÁRIO PAGADOR RAFAEL PINTO RIBEIRO '.repeat(10);
    pdf.screenshotFails = true;
    const { useCase } = makeUseCase();

    const result = await readPdf(useCase);

    expect(result?.text).toContain('BOLETO BANCÁRIO');
    expect(result?.visionInputs).toEqual([]);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('PDF escaneado sem texto nenhum continua indo para o OCR', async () => {
    pdf.total = 2;
    const { useCase, ocr } = makeUseCase('TEXTO LIDO PELO OCR');

    const result = await readPdf(useCase);

    expect(ocr.extractText).toHaveBeenCalledTimes(2);
    expect(result?.text).toContain('--- Página 2 ---');
    expect(result?.visionInputs).toHaveLength(2);
  });
});

describe('PDF com senha (PROP-607)', () => {
  beforeEach(() => {
    pdf.text = 'EXTRATO '.repeat(100);
    pdf.total = 1;
    pdf.password = '52998';
    pdf.opened = [];
  });

  it('senhas do CPF: começo (3 a 6 números) e o CPF inteiro, sem repetir', () => {
    expect(pdfPasswordCandidates('529.982.247-25', '')).toEqual(['52998', '529', '5299', '529982', '52998224725', '529982247']);
    expect(pdfPasswordCandidates('123')).toEqual([]);
  });

  it('abre com a senha do CPF', async () => {
    const { useCase } = makeUseCase();
    const result = await useCase.execute({
      document: new Document('doc', 'pdf', Buffer.from('%PDF'), 'site', new Date()),
      filename: 'extrato.pdf',
      pdfPasswords: pdfPasswordCandidates('52998224725'),
    });
    expect(result?.text).toContain('EXTRATO');
    expect(pdf.opened).toEqual([undefined, '52998']);
  });

  it('nenhuma senha abre: ProtectedPdfError com o nome do arquivo', async () => {
    const { useCase } = makeUseCase();
    await expect(
      useCase.execute({
        document: new Document('doc', 'pdf', Buffer.from('%PDF'), 'site', new Date()),
        filename: 'extrato.pdf',
        pdfPasswords: ['000'],
      }),
    ).rejects.toBeInstanceOf(ProtectedPdfError);
    expect(pdf.opened).toEqual([undefined, '000']);
  });
});

describe('senhas tiradas dos outros documentos (PROP-613)', () => {
  it('CPFs válidos do texto e data de nascimento perto de "nasc"', () => {
    const candidates = pdfPasswordCandidatesFromText([
      'CÔNJUGE: JOAO EXEMPLO DA SILVA CPF 111.444.777-35 DATA DE NASCIMENTO 05/03/1990',
      'Protocolo 123.456.789-00 (não é CPF válido) emitido em 10/12/2026',
    ]);
    expect(candidates).toEqual(expect.arrayContaining(['11144', '111', '11144477735', '05031990', '050390']));
    expect(candidates).not.toContain('12345');
    expect(candidates).not.toContain('10122026');
  });

  it('sem CPF nem nascimento: nenhuma senha', () => {
    expect(pdfPasswordCandidatesFromText(['RG'])).toEqual([]);
  });
});

describe('senhas a partir dos dados lidos das pessoas (PROP-613)', () => {
  it('CPF do cliente, do cônjuge e data de nascimento', () => {
    const candidates = pdfPasswordCandidatesFromPeople([
      { 'CPF do Cliente': '529.982.247-25', 'CPF do Cônjuge': '111.444.777-35', 'Data de Nascimento': '05/03/1990' },
      undefined,
    ]);
    expect(candidates).toEqual(expect.arrayContaining(['52998', '11144', '11144477735', '05031990', '050390']));
  });

  it('CPF com espaço (leitura de foto) também vale', () => {
    expect(pdfPasswordCandidatesFromText(['CPF 111 444 777 35'])).toContain('11144');
  });
});

describe('senha escrita pelo corretor', () => {
  it('acha a senha nos jeitos comuns de escrever', () => {
    expect(pdfPasswordsWrittenIn('Resposta do corretor: senha do conta de luz.pdf: 12345')).toEqual(['12345']);
    expect(pdfPasswordsWrittenIn('a senha do comprovante é Ab123')).toEqual(['Ab123']);
    expect(pdfPasswordsWrittenIn('senha 98765')).toEqual(['98765']);
    expect(pdfPasswordsWrittenIn('cliente sem renda')).toEqual([]);
  });
});
