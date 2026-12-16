/**
 * Divide o texto de um normativo em trechos para a busca do assistente.
 *
 * - Norma com sumário ("3.5.4.1<tab>TÍTULO"): cada título do sumário, achado no
 *   corpo na mesma ordem, abre um trecho com o número do item. No Word o número
 *   dos títulos do corpo é automático (não vem no texto), por isso o sumário.
 * - FAQ ("12 – pergunta…?"): cada pergunta abre um trecho "pergunta 12".
 * - Sem nada disso (tabelas, anexos soltos): trechos por tamanho, sem item.
 *
 * Trecho grande é cortado em partes nos parágrafos, repetindo item e título.
 */

export type NormativoTrecho = {
  /** "3.5.4.1", "pergunta 12" ou "" (sem item). */
  item: string;
  titulo: string;
  texto: string;
};

const MAX_CHARS = 1800;
const MIN_CHARS = 40;

const TOC_LINE = /^(\d+(?:\.\d+)*)\t+(.+?)(?:,?\s*PAGEREF\b.*|,\s*\d+\s*|\t+\d+\s*)?$/;
const FAQ_LINE = /^(\d{1,3})\s*[–—-]\s*(\S.*)$/;
const FIELD_CODE = /\b(?:PAGEREF|HYPERLINK|MERGEFORMAT)\b|^\s*TOC\s+\\/;

type Section = { item: string; titulo: string; linhas: string[] };

export function chunkNormativo(rawText: string): NormativoTrecho[] {
  const lines = cleanLines(rawText);
  const toc = readToc(lines);
  const bodyStart = toc.length > 0 ? toc[toc.length - 1].line + 1 : 0;
  const sections: Section[] = [];
  let current: Section = { item: '', titulo: '', linhas: [] };
  let nextToc = 0;

  for (let index = bodyStart; index < lines.length; index += 1) {
    const line = lines[index];
    if (FIELD_CODE.test(line)) continue;

    // Título do sumário: aceita pular até 2 títulos que não aparecem no corpo.
    // Item de lista ("Extrato de FGTS;") não é título.
    const tocMatch = /[;.,:]$/.test(line) ? -1 : toc
      .slice(nextToc, nextToc + 3)
      .findIndex((entry) => normalizeTitle(line) === entry.key);
    if (tocMatch >= 0) {
      const entry = toc[nextToc + tocMatch];
      nextToc += tocMatch + 1;
      sections.push(current);
      current = { item: entry.number, titulo: entry.title, linhas: [] };
      continue;
    }

    const faq = line.match(FAQ_LINE);
    if (faq && line.includes('?') && toc.length === 0) {
      sections.push(current);
      current = { item: `pergunta ${Number(faq[1])}`, titulo: shorten(faq[2]), linhas: [line] };
      continue;
    }

    current.linhas.push(line);
  }
  sections.push(current);

  return sections.flatMap(splitSection).filter((trecho) => trecho.texto.length >= MIN_CHARS);
}

/** Referência mostrada ao corretor: "Documento, item 3.5.4.1" / "Documento, pergunta 12" / "Documento". */
export function referenciaTrecho(documento: string, item: string): string {
  if (!item) return documento;
  return /^\d/.test(item) ? `${documento}, item ${item}` : `${documento}, ${item}`;
}

function cleanLines(rawText: string): string[] {
  return rawText
    .replace(/\r\n?/g, '\n')
    // Caracteres de controle do Word (exceto tab e quebra de linha).
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .split('\n')
    .map((line) => line.replace(/[ \u00a0]+/g, ' ').replace(/ *\t */g, '\t').trim())
    .filter((line) => line.length > 0 && looksLikeText(line));
}

/** Descarta lixo binário que a leitura de .doc/.dot antigo deixa passar. */
function looksLikeText(line: string): boolean {
  const normal = line.match(/[A-Za-zÀ-ÿ0-9\s.,;:!?()/%ºª°"'“”‘’–—\-+=*&@#$]/g)?.length ?? 0;
  return normal / line.length >= 0.9 && /[A-Za-zÀ-ÿ0-9]/.test(line);
}

function readToc(lines: string[]): Array<{ number: string; title: string; key: string; line: number }> {
  const entries: Array<{ number: string; title: string; key: string; line: number }> = [];

  lines.forEach((line, index) => {
    const match = line.replace(/^TOC\s+\\.*?MERGEFORMAT\s*/, '').match(TOC_LINE);
    if (!match) return;
    const title = match[2].replace(/\t+\d+$/, '').trim();
    if (!isMostlyUpperCase(title) || title.length > 160) return;
    // Sumário fica junto no começo: entrada muito longe da anterior é corpo.
    if (entries.length > 0 && index - entries[entries.length - 1].line > 3) return;
    entries.push({ number: match[1], title, key: normalizeTitle(title), line: index });
  });

  // Tabela numerada (código + nome em maiúsculas) parece sumário: sumário de verdade não toma metade do texto.
  const isToc = entries.length >= 3 && entries[entries.length - 1].line < lines.length / 2;
  return isToc ? entries : [];
}

function splitSection(section: Section): NormativoTrecho[] {
  const pieces: string[] = [];
  let buffer = '';

  for (const line of section.linhas) {
    if (buffer && buffer.length + line.length + 1 > MAX_CHARS) {
      pieces.push(buffer);
      buffer = '';
    }
    // Parágrafo maior que o limite sozinho: corta em frases.
    if (line.length > MAX_CHARS) {
      for (const part of line.match(new RegExp(`.{1,${MAX_CHARS}}(?:\\s|$)`, 'g')) ?? [line]) {
        pieces.push(part.trim());
      }
      continue;
    }
    buffer = buffer ? `${buffer}\n${line}` : line;
  }
  if (buffer) pieces.push(buffer);

  return pieces.map((texto) => ({ item: section.item, titulo: section.titulo, texto }));
}

function normalizeTitle(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9/]+/g, ' ')
    .trim()
    .toUpperCase();
}

function isMostlyUpperCase(value: string): boolean {
  const letters = value.replace(/[^A-Za-zÀ-ÿ]/g, '');
  if (letters.length < 3) return false;
  const upper = letters.replace(/[^A-ZÀ-Þ]/g, '').length;
  return upper / letters.length >= 0.8;
}

function shorten(value: string): string {
  return value.length > 160 ? `${value.slice(0, 157).trimEnd()}…` : value;
}
