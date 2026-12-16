import { describe, expect, it } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import {
  extractNormativoText,
  legacyWordToText,
  readZipEntry,
  wordXmlToText,
} from '../../src/app/infra/normativos/normativo-text-extractor.js';

/** Zip mínimo (um arquivo, comprimido) no formato que o Word usa. */
function zipWith(name: string, content: string): Buffer {
  const data = deflateRawSync(Buffer.from(content, 'utf-8'));
  const nameBuffer = Buffer.from(name, 'utf-8');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(nameBuffer.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(nameBuffer.length, 28);
  central.writeUInt32LE(0, 42);
  const centralOffset = local.length + nameBuffer.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + nameBuffer.length, 12);
  end.writeUInt32LE(centralOffset, 16);
  return Buffer.concat([local, nameBuffer, data, central, nameBuffer, end]);
}

const XML =
  '<w:document><w:body>' +
  '<w:p><w:r><w:instrText> TOC \\o </w:instrText></w:r><w:r><w:t>2.1</w:t></w:r><w:r><w:tab/><w:t>TÍTULO &amp; TESTE</w:t></w:r></w:p>' +
  '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
  '</w:body></w:document>';

describe('extração de texto do normativo', () => {
  it('lê o document.xml de dentro do .docx', async () => {
    const docx = zipWith('word/document.xml', XML);
    expect(readZipEntry(docx, 'word/document.xml')?.toString('utf-8')).toBe(XML);
    expect(readZipEntry(docx, 'nao/existe.xml')).toBeNull();
    const text = await extractNormativoText(docx, 'manual.dotx');
    expect(text).toContain('2.1\tTÍTULO & TESTE');
    expect(text).not.toContain('TOC');
  });

  it('transforma o XML do Word em linhas', () => {
    expect(wordXmlToText('<w:p><w:r><w:t>linha um</w:t><w:br/><w:t>linha dois</w:t></w:r></w:p>')).toBe('linha um\nlinha dois\n');
  });

  it('lê texto UTF-16 de Word antigo', () => {
    const buffer = Buffer.concat([Buffer.from([0, 0, 1, 2]), Buffer.from('Texto fictício do normativo antigo\r', 'utf16le'), Buffer.from([0, 0])]);
    expect(legacyWordToText(buffer)).toContain('Texto fictício do normativo antigo');
  });

  it('recusa formato desconhecido', async () => {
    await expect(extractNormativoText(Buffer.from('x'), 'planilha.xlsx')).rejects.toThrow('Formato inválido');
  });
});
