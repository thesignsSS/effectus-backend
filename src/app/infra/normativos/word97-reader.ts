/**
 * Leitor de Word 97-2003 (.doc/.dot): abre o arquivo composto (CFB), acha o
 * fluxo WordDocument e monta o texto pela tabela de pedaços (piece table),
 * do jeito que o Word lê. Cada pedaço pode estar em 16 bits ou "comprimido"
 * em 8 bits (cp1252); a varredura aproximada só via um dos dois e perdia,
 * por exemplo, os códigos das tabelas.
 */
const CP1252_HIGH = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
const END_OF_CHAIN = 0xfffffffe;
/** Marca interna do fim de célula (7), antes de virar " | ". */
const CELL = '\uE000';

interface DirectoryEntry {
  name: string;
  type: number;
  start: number;
  size: number;
}

export function readCompoundStreams(buffer: Buffer): Map<string, Buffer> {
  if (buffer.length < 512 || buffer.readUInt32LE(0) !== 0xe011cfd0 || buffer.readUInt32LE(4) !== 0xe11ab1a1) {
    throw new Error('não é um arquivo do Word antigo');
  }
  const sectorSize = 1 << buffer.readUInt16LE(30);
  const miniSectorSize = 1 << buffer.readUInt16LE(32);
  const fatSectorCount = buffer.readUInt32LE(44);
  const firstDirectorySector = buffer.readUInt32LE(48);
  const miniStreamCutoff = buffer.readUInt32LE(56);
  const firstMiniFatSector = buffer.readUInt32LE(60);
  let nextDifatSector = buffer.readUInt32LE(68);

  const sectorAt = (index: number) => buffer.subarray(512 + index * sectorSize, 512 + (index + 1) * sectorSize);

  const fatSectors: number[] = [];
  for (let i = 0; i < 109 && fatSectors.length < fatSectorCount; i++) fatSectors.push(buffer.readUInt32LE(76 + i * 4));
  for (let guard = 0; nextDifatSector < END_OF_CHAIN && fatSectors.length < fatSectorCount && guard < 10_000; guard++) {
    const sector = sectorAt(nextDifatSector);
    for (let i = 0; i < sectorSize / 4 - 1 && fatSectors.length < fatSectorCount; i++) {
      fatSectors.push(sector.readUInt32LE(i * 4));
    }
    nextDifatSector = sector.readUInt32LE(sectorSize - 4);
  }

  const fat: number[] = [];
  for (const index of fatSectors) {
    const sector = sectorAt(index);
    for (let i = 0; i + 4 <= sector.length; i += 4) fat.push(sector.readUInt32LE(i));
  }

  const chain = (start: number, table: number[]) => {
    const sectors: number[] = [];
    for (let sector = start; sector < END_OF_CHAIN && sectors.length <= table.length; sector = table[sector] ?? END_OF_CHAIN) {
      sectors.push(sector);
    }
    return sectors;
  };
  const regularStream = (start: number, size?: number) => {
    const data = Buffer.concat(chain(start, fat).map(sectorAt));
    return size === undefined ? data : data.subarray(0, size);
  };

  const directory = regularStream(firstDirectorySector);
  const entries: DirectoryEntry[] = [];
  for (let offset = 0; offset + 128 <= directory.length; offset += 128) {
    const nameLength = directory.readUInt16LE(offset + 64);
    entries.push({
      name: directory.subarray(offset, offset + Math.max(0, nameLength - 2)).toString('utf16le'),
      type: directory[offset + 66] ?? 0,
      start: directory.readUInt32LE(offset + 116),
      size: directory.readUInt32LE(offset + 120),
    });
  }

  const root = entries.find((entry) => entry.type === 5);
  const miniStream = root ? regularStream(root.start, root.size) : Buffer.alloc(0);
  const miniFatData = firstMiniFatSector < END_OF_CHAIN ? regularStream(firstMiniFatSector) : Buffer.alloc(0);
  const miniFat: number[] = [];
  for (let i = 0; i + 4 <= miniFatData.length; i += 4) miniFat.push(miniFatData.readUInt32LE(i));

  const streams = new Map<string, Buffer>();
  for (const entry of entries) {
    if (entry.type !== 2) continue;
    streams.set(
      entry.name,
      entry.size < miniStreamCutoff
        ? Buffer.concat(
            chain(entry.start, miniFat).map((sector) =>
              miniStream.subarray(sector * miniSectorSize, (sector + 1) * miniSectorSize),
            ),
          ).subarray(0, entry.size)
        : regularStream(entry.start, entry.size),
    );
  }
  return streams;
}

/** Texto do documento (corpo, tabelas, notas), com as células separadas por " | ". */
export function word97Text(buffer: Buffer): string {
  const streams = readCompoundStreams(buffer);
  const word = streams.get('WordDocument');
  if (!word || word.length < 64 || word.readUInt16LE(0) !== 0xa5ec) throw new Error('não achei o texto do Word antigo');

  const table = streams.get(word.readUInt16LE(0x0a) & 0x0200 ? '1Table' : '0Table');
  if (!table) throw new Error('não achei a tabela do Word antigo');

  // FIB: base (32) → csw + fibRgW → cslw + fibRgLw → cbRgFcLcb + fibRgFcLcb (fcClx é o 34º par).
  const csw = word.readUInt16LE(32);
  const cslwAt = 34 + csw * 2;
  const cslw = word.readUInt16LE(cslwAt);
  const fcLcbAt = cslwAt + 2 + cslw * 4 + 2;
  const fcClx = word.readUInt32LE(fcLcbAt + 33 * 8);
  const lcbClx = word.readUInt32LE(fcLcbAt + 33 * 8 + 4);
  const clx = table.subarray(fcClx, fcClx + lcbClx);

  let at = 0;
  while (clx[at] === 0x01) at += 3 + clx.readUInt16LE(at + 1);
  if (clx[at] !== 0x02) throw new Error('não achei a tabela de pedaços do Word antigo');

  const plcSize = clx.readUInt32LE(at + 1);
  const plc = clx.subarray(at + 5, at + 5 + plcSize);
  const pieces = (plcSize - 4) / 12;
  let raw = '';
  for (let i = 0; i < pieces; i++) {
    const count = plc.readUInt32LE((i + 1) * 4) - plc.readUInt32LE(i * 4);
    const fc = plc.readUInt32LE((pieces + 1) * 4 + i * 8 + 2);
    if (fc & 0x40000000) {
      const from = (fc & 0x3fffffff) / 2;
      for (const code of word.subarray(from, from + count)) {
        raw += code >= 128 && code < 160 ? CP1252_HIGH.charAt(code - 128) : String.fromCharCode(code);
      }
    } else {
      raw += word.subarray(fc, fc + count * 2).toString('utf16le');
    }
  }
  return cleanWordText(raw);
}

/** Tira códigos de campo e marcas especiais; célula (7) vira " | ", fim de linha da tabela (7 7) vira quebra. */
export function cleanWordText(raw: string): string {
  let out = '';
  const fields: boolean[] = []; // true = ainda no código do campo (antes do separador)
  for (const char of raw) {
    const code = char.charCodeAt(0);
    if (code === 19) {
      fields.push(true);
      continue;
    }
    if (code === 20) {
      if (fields.length) fields[fields.length - 1] = false;
      continue;
    }
    if (code === 21) {
      fields.pop();
      continue;
    }
    if (fields.includes(true)) continue;
    if (code === 13 || code === 11 || code === 12) out += '\n';
    else if (code === 7) out += CELL;
    else if (code === 9) out += '\t';
    else if (code === 30) out += '-';
    else if (code === 0xa0) out += ' ';
    else if (code >= 32) out += char;
  }
  return out
    .replaceAll(CELL + CELL, '\n')
    .replaceAll(CELL, ' | ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
