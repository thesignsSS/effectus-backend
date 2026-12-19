import { inflateRawSync } from 'node:zlib';
import { PDFParse } from 'pdf-parse';
import { word97Text } from './word97-reader.js';

/**
 * Texto de um normativo enviado pelo admin: Word novo (.docx/.dotx), Word
 * antigo (.doc/.dot, pela tabela de pedaços; aproximada se não abrir), PDF
 * ou texto puro.
 */
export async function extractNormativoText(buffer: Buffer, filename: string): Promise<string> {
  const extension = filename.toLowerCase().split('.').pop() ?? '';

  switch (extension) {
    case 'docx':
    case 'dotx':
    case 'docm':
    case 'dotm': {
      const xml = readZipEntry(buffer, 'word/document.xml');
      if (!xml) throw new Error('Arquivo do Word inválido: não achei o texto do documento');
      return wordXmlToText(xml.toString('utf-8'));
    }
    case 'doc':
    case 'dot':
      return legacyWordFileToText(buffer);
    case 'pdf': {
      const parser = new PDFParse({ data: new Uint8Array(buffer) });
      try {
        return (await parser.getText()).text;
      } finally {
        await parser.destroy().catch(() => undefined);
      }
    }
    case 'txt':
      return buffer.toString('utf-8');
    default:
      throw new Error('Formato inválido: envie .docx, .dotx, .doc, .dot, .pdf ou .txt');
  }
}

/** Lê um arquivo de dentro de um .zip (o .docx é um zip). */
export function readZipEntry(zip: Buffer, name: string): Buffer | null {
  // Fim do diretório central: procura de trás para frente (comentário do zip vem depois).
  let end = -1;
  for (let index = zip.length - 22; index >= Math.max(0, zip.length - 65_557); index -= 1) {
    if (zip.readUInt32LE(index) === 0x06054b50) {
      end = index;
      break;
    }
  }
  if (end < 0) return null;

  const count = zip.readUInt16LE(end + 10);
  let offset = zip.readUInt32LE(end + 16);

  for (let entry = 0; entry < count; entry += 1) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) return null;
    const method = zip.readUInt16LE(offset + 10);
    const compressedSize = zip.readUInt32LE(offset + 20);
    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    const localOffset = zip.readUInt32LE(offset + 42);
    const entryName = zip.toString('utf-8', offset + 46, offset + 46 + nameLength);

    if (entryName === name) {
      const localNameLength = zip.readUInt16LE(localOffset + 26);
      const localExtraLength = zip.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + localNameLength + localExtraLength;
      const data = zip.subarray(start, start + compressedSize);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return inflateRawSync(data);
      throw new Error('Arquivo do Word com compressão não suportada');
    }

    offset += 46 + nameLength + extraLength + commentLength;
  }

  return null;
}

/** document.xml do Word → texto: um parágrafo por linha, células separadas por tab. */
export function wordXmlToText(xml: string): string {
  return decodeXmlEntities(
    xml
      // Códigos de campo (sumário, links) não são texto do documento.
      .replace(/<w:instrText[^>]*>[\s\S]*?<\/w:instrText>/g, '')
      .replace(/<w:delText[^>]*>[\s\S]*?<\/w:delText>/g, '')
      .replace(/<w:tab\/>/g, '\t')
      .replace(/<w:(?:br|cr)\/>/g, '\n')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<\/w:tc>/g, '\t')
      .replace(/<[^>]+>/g, ''),
  )
    .split('\n')
    .map((line) => line.replace(/\t+$/, ''))
    .join('\n');
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, '&');
}

const CP1252_HIGH = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';

/**
 * Word 97 (.doc/.dot): varre trechos de texto em UTF-16 e em 8 bits (o Word
 * guarda num dos dois) e fica com a leitura que tem mais palavras. O lixo
 * que sobra é descartado na divisão em trechos.
 */
/** Word antigo: leitura certa pela tabela de pedaços; se não abrir, varredura aproximada. */
export function legacyWordFileToText(buffer: Buffer): string {
  try {
    const text = word97Text(buffer);
    if (text.replace(/[^A-Za-zÀ-ÿ]/g, '').length >= 20) return text;
  } catch {
    // arquivo fora do padrão: segue para a leitura aproximada
  }
  return legacyWordToText(buffer);
}

/** Preenchimento binário ou XML interno do Word (metadados), não é texto do normativo. */
function looksLikeJunk(run: string): boolean {
  if (/[ÿþ]{4}/.test(run)) return true;
  const tags = (run.match(/<\/?[A-Za-z][\w.-]*:[\w.-]+/g) ?? []).length;
  return tags >= 2 || /xmlns[:=]|schemas\.(openxmlformats|microsoft)\.com/.test(run);
}

export function legacyWordToText(buffer: Buffer): string {
  const runs = (read: (push: (code: number | null) => void) => void): string => {
    const out: string[] = [];
    let run = '';
    const flush = () => {
      if (run.replace(/[^A-Za-zÀ-ÿ]/g, '').length >= 12 && !looksLikeJunk(run)) out.push(run);
      run = '';
    };
    read((code) => {
      if (code === null) flush();
      // 7 = fim de célula de tabela no Word antigo: vira coluna, para o código
      // (espécie, ocupação) ficar na mesma linha do nome.
      else run += code === 13 ? '\n' : code === 7 ? ' | ' : String.fromCharCode(code);
    });
    flush();
    return out.join('\n');
  };

  const utf16 = runs((push) => {
    for (let index = 0; index + 1 < buffer.length; index += 2) {
      const code = buffer.readUInt16LE(index);
      const ok =
        code === 7 ||
        code === 9 ||
        code === 10 ||
        code === 13 ||
        (code >= 32 && code < 0x250 && code !== 0xfe && code !== 0xff) ||
        (code >= 0x2010 && code <= 0x2026);
      push(ok ? code : null);
    }
  });
  const eightBit = runs((push) => {
    for (const code of buffer) {
      const ok = code === 9 || code === 10 || code === 13 || (code >= 32 && code < 127) || code >= 128;
      push(ok ? (code >= 128 && code < 160 ? CP1252_HIGH.charCodeAt(code - 128) : code) : null);
    }
  });

  const words = (text: string) => (text.match(/[a-zà-ú]{3,}/g) ?? []).length;
  return words(utf16) >= words(eightBit) ? utf16 : eightBit;
}
