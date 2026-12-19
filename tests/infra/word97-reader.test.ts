import { describe, expect, it } from 'vitest';
import { cleanWordText, word97Text } from '../../src/app/infra/normativos/word97-reader.js';
import { legacyWordFileToText } from '../../src/app/infra/normativos/normativo-text-extractor.js';

const SECTOR = 512;
const FREE = 0xffffffff;
const END = 0xfffffffe;
const FAT_SECTOR = 0xfffffffd;

/**
 * Word 97 mínimo (texto fictício): um pedaço em 16 bits e outro "comprimido"
 * em 8 bits, como nos .dot reais, onde os códigos ficavam no pedaço de 8 bits.
 */
function buildWord97(pieces: Array<{ text: string; compressed: boolean }>): Buffer {
  // WordDocument: FIB (csw=0, cslw=0, cbRgFcLcb=34 pares) + texto dos pedaços.
  const fibSize = 32 + 2 + 2 + 2 + 34 * 8;
  const textParts: Buffer[] = [];
  const fcs: number[] = [];
  let offset = fibSize;
  for (const piece of pieces) {
    const bytes = piece.compressed ? Buffer.from(piece.text, 'latin1') : Buffer.from(piece.text, 'utf16le');
    fcs.push(piece.compressed ? ((offset * 2) | 0x40000000) >>> 0 : offset);
    textParts.push(bytes);
    offset += bytes.length;
  }

  // 1Table: CLX = Pcdt (0x02, lcb, PlcPcd).
  const cps = [0];
  for (const piece of pieces) cps.push(cps.at(-1)! + piece.text.length);
  const plc = Buffer.alloc(cps.length * 4 + pieces.length * 8);
  cps.forEach((cp, i) => plc.writeUInt32LE(cp, i * 4));
  fcs.forEach((fc, i) => plc.writeUInt32LE(fc, cps.length * 4 + i * 8 + 2));
  const clx = Buffer.concat([Buffer.from([0x02]), Buffer.alloc(4), plc]);
  clx.writeUInt32LE(plc.length, 1);

  const fib = Buffer.alloc(fibSize);
  fib.writeUInt16LE(0xa5ec, 0);
  fib.writeUInt16LE(0x0200, 0x0a); // usa 1Table
  fib.writeUInt16LE(0, 32);
  fib.writeUInt16LE(0, 34);
  fib.writeUInt16LE(34, 36);
  fib.writeUInt32LE(0, 38 + 33 * 8); // fcClx
  fib.writeUInt32LE(clx.length, 38 + 33 * 8 + 4); // lcbClx
  const wordDocument = Buffer.concat([fib, ...textParts]);

  // Arquivo composto: setor 0 = FAT, 1 = diretório, depois os dois fluxos (sem mini fluxo: cutoff 0).
  const pad = (data: Buffer) => Buffer.concat([data, Buffer.alloc((SECTOR - (data.length % SECTOR)) % SECTOR)]);
  const wordData = pad(wordDocument);
  const tableData = pad(clx);
  const wordStart = 2;
  const tableStart = wordStart + wordData.length / SECTOR;
  const total = tableStart + tableData.length / SECTOR;

  const fat = Buffer.alloc(SECTOR, 0xff);
  const chainOf = (start: number, count: number) => {
    for (let i = 0; i < count; i++) fat.writeUInt32LE(i === count - 1 ? END : start + i + 1, (start + i) * 4);
  };
  fat.writeUInt32LE(FAT_SECTOR, 0);
  fat.writeUInt32LE(END, 4);
  chainOf(wordStart, wordData.length / SECTOR);
  chainOf(tableStart, tableData.length / SECTOR);
  expect(total).toBeLessThan(SECTOR / 4);

  const directory = Buffer.alloc(SECTOR);
  const entry = (index: number, name: string, type: number, start: number, size: number) => {
    const at = index * 128;
    directory.write(name, at, 'utf16le');
    directory.writeUInt16LE((name.length + 1) * 2, at + 64);
    directory[at + 66] = type;
    directory.writeUInt32LE(FREE, at + 68);
    directory.writeUInt32LE(FREE, at + 72);
    directory.writeUInt32LE(FREE, at + 76);
    directory.writeUInt32LE(start, at + 116);
    directory.writeUInt32LE(size, at + 120);
  };
  entry(0, 'Root Entry', 5, END, 0);
  entry(1, 'WordDocument', 2, wordStart, wordDocument.length);
  entry(2, '1Table', 2, tableStart, clx.length);

  const header = Buffer.alloc(SECTOR);
  header.writeUInt32LE(0xe011cfd0, 0);
  header.writeUInt32LE(0xe11ab1a1, 4);
  header.writeUInt16LE(9, 30);
  header.writeUInt16LE(6, 32);
  header.writeUInt32LE(1, 44);
  header.writeUInt32LE(1, 48);
  header.writeUInt32LE(0, 56);
  header.writeUInt32LE(END, 60);
  header.writeUInt32LE(END, 68);
  header.writeUInt32LE(0, 76);
  for (let i = 1; i < 109; i++) header.writeUInt32LE(FREE, 76 + i * 4);

  return Buffer.concat([header, fat, directory, wordData, tableData]);
}

describe('leitor de Word antigo (.doc/.dot)', () => {
  const tabela = [
    { text: 'TABELA DE EXEMPLO DE CÓDIGOS\r', compressed: false },
    { text: '07\u0007ITEM FICTICIO SETE\u0007\u0007', compressed: true },
    { text: '12\u0007ITEM FICTÍCIO DOZE\u0007\u0007', compressed: false },
  ];

  it('junta pedaços de 16 e de 8 bits e monta a tabela com código e nome na mesma linha', () => {
    expect(word97Text(buildWord97(tabela))).toBe(
      'TABELA DE EXEMPLO DE CÓDIGOS\n07 | ITEM FICTICIO SETE\n12 | ITEM FICTÍCIO DOZE',
    );
  });

  it('o extrator de .dot usa o leitor novo', () => {
    expect(legacyWordFileToText(buildWord97(tabela))).toContain('07 | ITEM FICTICIO SETE');
  });

  it('arquivo fora do padrão cai na leitura aproximada sem quebrar', () => {
    const text = Buffer.from('Texto de exemplo de um normativo antigo qualquer', 'utf16le');
    expect(legacyWordFileToText(Buffer.concat([Buffer.alloc(600), text]))).toContain('normativo antigo');
  });

  it('tira código de campo e mantém o resultado', () => {
    expect(cleanWordText('Veja \u0013 HYPERLINK \\l "_Toc1" \u0014o item 3\u0015 do manual\r')).toBe('Veja o item 3 do manual');
  });
});
