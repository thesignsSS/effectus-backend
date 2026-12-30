import { validateHeaderValue } from 'node:http';
import { describe, expect, it } from 'vitest';
import { attachmentDisposition } from '../../src/app/utils/content-disposition.js';

/** Como o site lê o nome de volta (extractFilenameFromDisposition). */
const read = (value: string) => decodeURIComponent(value.match(/filename\*=UTF-8''([^;]+)/i)![1]!);

describe('nome do arquivo no download', () => {
  it.each([
    ['FD – FORMULÁRIO DO ITBI 2026.pdf', 'FD - FORMULARIO DO ITBI 2026.pdf'],
    ['certida\u0303o.pdf', 'certidao.pdf'],
    ['casa 🏠 (1).jpg', 'casa _ (1).jpg'],
    ['aspas "x"; fim.pdf', 'aspas _x_; fim.pdf'],
    ['contrato.pdf', 'contrato.pdf'],
  ])('%s: o Node aceita e o site recebe o nome verdadeiro', (name, simple) => {
    const value = attachmentDisposition(name);
    expect(() => validateHeaderValue('Content-Disposition', value)).not.toThrow();
    expect(value).toContain(`filename="${simple}"`);
    expect(read(value)).toBe(name.normalize('NFC'));
  });

  it('quebra de linha e nome vazio não quebram o cabeçalho', () => {
    expect(() => validateHeaderValue('Content-Disposition', attachmentDisposition('a\r\nX: 1.pdf'))).not.toThrow();
    expect(attachmentDisposition('  ')).toContain('filename="documento"');
  });
});
