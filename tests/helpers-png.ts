import { crc32, deflateSync } from 'node:zlib';

/** PNG cinza de width x height (para testes, sem biblioteca de imagem). */
export function grayPng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bits
  header[9] = 0; // cinza
  const raw = Buffer.alloc((width + 1) * height, 0x80);
  for (let row = 0; row < height; row += 1) raw[row * (width + 1)] = 0; // filtro 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** PNG RGB branco com um bloco preto entre as colunas left e right (filtro "Sub", para testar o desfiltro). */
export function whitePngWithBlock(width: number, height: number, left: number, right: number): Buffer {
  const rows: Buffer[] = [];
  for (let row = 0; row < height; row += 1) {
    const pixels = Buffer.alloc(width * 3, 0xff);
    if (row > height / 4 && row < (height * 3) / 4) pixels.fill(0, left * 3, right * 3);
    // filtro 1 (Sub): cada byte menos o do pixel à esquerda
    const filtered = Buffer.alloc(width * 3);
    for (let x = 0; x < pixels.length; x += 1) filtered[x] = (pixels[x]! - (x >= 3 ? pixels[x - 3]! : 0)) & 255;
    rows.push(Buffer.from([1]), filtered);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return pngFile(header, deflateSync(Buffer.concat(rows)));
}

function pngFile(header: Buffer, idat: Buffer): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
