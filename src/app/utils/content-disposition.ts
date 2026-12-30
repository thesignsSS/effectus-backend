/**
 * Cabeçalho de download com o nome do arquivo. O Node recusa caracteres fora do
 * Latin-1 (traço longo, emoji, acento separado da letra, como vem do iPhone) e
 * derruba o download: vai um nome simples e, em `filename*`, o nome verdadeiro.
 */
export function attachmentDisposition(filename: string): string {
  const name = filename.normalize('NFC').replace(/\p{Cc}/gu, ' ').replace(/\p{Cs}/gu, '_').trim() || 'documento';
  const simple = name
    .replace(/[\u2010-\u2015]/g, '-')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e]/gu, '_')
    .replace(/["\\]/g, '_');
  const exact = encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${simple}"; filename*=UTF-8''${exact}`;
}
