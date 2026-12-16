import { inflateSync } from 'node:zlib';
import { clip, endPath, PDFDocument, popGraphicsState, pushGraphicsState, rectangle } from 'pdf-lib';

/** A4 em pontos. */
const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 18;
/** Folga em px em volta do conteúdo quando corta as margens brancas. */
const CROP_PADDING = 12;

/**
 * Faixa de colunas com conteúdo (pixel não branco) num PNG de 8 bits RGB/RGBA
 * sem entrelaçamento, que é o print do navegador. O CAIXA Aqui centraliza a
 * página e deixa as laterais brancas: sem cortar, a letra fica miúda na folha.
 * Null quando não sabe ler o PNG (aí vai a imagem inteira).
 */
export function pngContentColumns(png: Buffer): { left: number; right: number } | null {
  try {
    if (png.toString('ascii', 12, 16) !== 'IHDR') return null;
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    const bitDepth = png[24];
    const colorType = png[25];
    const interlace = png[28];

    if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6) || interlace !== 0) return null;

    const chunks: Buffer[] = [];
    for (let offset = 8; offset + 8 <= png.length; ) {
      const length = png.readUInt32BE(offset);
      if (png.toString('ascii', offset + 4, offset + 8) === 'IDAT') {
        chunks.push(png.subarray(offset + 8, offset + 8 + length));
      }
      offset += 12 + length;
    }

    const raw = inflateSync(Buffer.concat(chunks));
    const bpp = colorType === 6 ? 4 : 3;
    const stride = width * bpp;
    const ink = new Uint32Array(width);
    let previous = Buffer.alloc(stride);
    let current = Buffer.alloc(stride);

    for (let y = 0; y < height; y += 1) {
      const start = y * (stride + 1);
      const filter = raw[start];

      for (let x = 0; x < stride; x += 1) {
        const left = x >= bpp ? current[x - bpp]! : 0;
        const up = previous[x]!;
        const upLeft = x >= bpp ? previous[x - bpp]! : 0;
        let value = raw[start + 1 + x]!;

        if (filter === 1) value += left;
        else if (filter === 2) value += up;
        else if (filter === 3) value += (left + up) >> 1;
        else if (filter === 4) {
          const estimate = left + up - upLeft;
          const toLeft = Math.abs(estimate - left);
          const toUp = Math.abs(estimate - up);
          const toUpLeft = Math.abs(estimate - upLeft);
          value += toLeft <= toUp && toLeft <= toUpLeft ? left : toUp <= toUpLeft ? up : upLeft;
        }

        current[x] = value & 255;
      }

      for (let x = 0; x < width; x += 1) {
        const index = x * bpp;
        if (current[index]! + current[index + 1]! + current[index + 2]! < 600) ink[x] += 1;
      }

      [previous, current] = [current, previous];
    }

    // Coluna com conteúdo: alguns pixels escuros (ignora sujeira de 1 ou 2 px).
    const minimum = Math.max(3, Math.floor(height * 0.002));
    let leftmost = -1;
    let rightmost = -1;
    for (let x = 0; x < width; x += 1) {
      if (ink[x]! >= minimum) {
        if (leftmost < 0) leftmost = x;
        rightmost = x;
      }
    }

    if (leftmost < 0) return null;

    return {
      left: Math.max(0, leftmost - CROP_PADDING),
      right: Math.min(width, rightmost + 1 + CROP_PADDING),
    };
  } catch {
    return null;
  }
}

/**
 * Print de página inteira (PNG) em PDF A4: corta as laterais brancas, a
 * imagem ocupa a largura da folha e segue em quantas folhas precisar, na
 * ordem, para imprimir e mandar por e-mail como um documento comum.
 */
export async function pngToA4Pdf(png: Buffer, title?: string): Promise<Buffer> {
  const pdf = await PDFDocument.create();

  if (title) {
    pdf.setTitle(title);
  }

  const image = await pdf.embedPng(png);
  const columns = pngContentColumns(png) ?? { left: 0, right: image.width };
  const usableWidth = PAGE_WIDTH - MARGIN * 2;
  const usableHeight = PAGE_HEIGHT - MARGIN * 2;
  const scale = usableWidth / (columns.right - columns.left);
  const drawnWidth = image.width * scale;
  const drawnHeight = image.height * scale;
  const pages = Math.max(1, Math.ceil(drawnHeight / usableHeight));

  for (let index = 0; index < pages; index += 1) {
    const page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    // Cada folha mostra a faixa seguinte da imagem (o resto fica fora da folha).
    const top = PAGE_HEIGHT - MARGIN + index * usableHeight;
    // Recorta a área útil: sem isso a faixa invade as margens e repete entre folhas.
    page.pushOperators(pushGraphicsState(), rectangle(MARGIN, MARGIN, usableWidth, usableHeight), clip(), endPath());
    page.drawImage(image, {
      x: MARGIN - columns.left * scale,
      y: top - drawnHeight,
      width: drawnWidth,
      height: drawnHeight,
    });
    page.pushOperators(popGraphicsState());
  }

  return Buffer.from(await pdf.save());
}
