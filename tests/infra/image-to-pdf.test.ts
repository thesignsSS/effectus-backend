import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { pngContentColumns, pngToA4Pdf } from '../../src/app/infra/pdf/image-to-pdf.js';
import { grayPng, whitePngWithBlock } from '../helpers-png.js';

describe('print da ficha em PDF A4', () => {
  it('tela comprida vira várias folhas A4', { timeout: 30_000 }, async () => {
    // 1000 px de largura x 4000 de altura: ~2,3 folhas de área útil.
    const pdf = await PDFDocument.load(await pngToA4Pdf(grayPng(1000, 4000), 'Ficha cadastro CAIXA - TESTE'));
    expect(pdf.getPageCount()).toBe(3);
    expect(pdf.getTitle()).toBe('Ficha cadastro CAIXA - TESTE');
    const { width, height } = pdf.getPage(0).getSize();
    expect(Math.round(width)).toBe(595);
    expect(Math.round(height)).toBe(842);
  });

  it('tela curta: uma folha', async () => {
    const pdf = await PDFDocument.load(await pngToA4Pdf(grayPng(800, 300)));
    expect(pdf.getPageCount()).toBe(1);
  });

  it('acha o conteúdo no meio da página para cortar as laterais brancas', () => {
    expect(pngContentColumns(whitePngWithBlock(1900, 400, 460, 1324))).toEqual({ left: 448, right: 1336 });
    // Cinza (formato que não lê) ou só branco: usa a imagem inteira.
    expect(pngContentColumns(grayPng(100, 100))).toBeNull();
    expect(pngContentColumns(whitePngWithBlock(100, 100, 0, 0))).toBeNull();
  });

  it('com as laterais cortadas a tela ocupa mais folhas (letra maior)', async () => {
    const pdf = await PDFDocument.load(await pngToA4Pdf(whitePngWithBlock(1900, 3100, 460, 1324)));
    // 888 px úteis em vez de 1900: 3 folhas (sem cortar seriam 2, com a letra pela metade).
    expect(pdf.getPageCount()).toBe(3);
  }, 30_000);
});
