import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Limpeza da pasta prints (dados de cliente, só neste computador):
 * - prints de telas em "Conferir"/falha (os do índice telas-para-revisar.jsonl)
 *   ficam 180 dias, tempo para virarem cenário no simulado;
 * - os demais (cadastros que deram certo, laudos, cartórios) ficam 30 dias;
 * - linhas do índice com mais de 180 dias saem também.
 * Os prints de cada pedido que o site mostra ficam no servidor e não mudam.
 */

export const REVIEW_INDEX = 'telas-para-revisar.jsonl';
const DAY_MS = 24 * 60 * 60 * 1000;

export interface CleanupOptions {
  dir?: string;
  normalDays?: number;
  reviewDays?: number;
  now?: Date;
}

/** Nome do print sem pasta nem extensão ("2026-12-16T10-00-00-000Z_abc"). */
function printKey(file: string): string {
  return path.basename(file.replace(/\\/g, '/')).replace(/\.(png|html)$/i, '');
}

export async function cleanupPrints(options: CleanupOptions = {}): Promise<{ removed: number; indexLinesRemoved: number }> {
  const dir = options.dir ?? 'prints';
  const now = (options.now ?? new Date()).getTime();
  const normalLimit = now - (options.normalDays ?? 30) * DAY_MS;
  const reviewLimit = now - (options.reviewDays ?? 180) * DAY_MS;
  const indexPath = path.join(dir, REVIEW_INDEX);

  // Índice: tira as linhas vencidas e guarda quais prints ainda estão nele.
  const kept: string[] = [];
  const reviewed = new Set<string>();
  let indexLinesRemoved = 0;
  const index = await readFile(indexPath, 'utf8').catch(() => null);

  if (index !== null) {
    for (const line of index.split('\n').filter((item) => item.trim())) {
      let entry: { em?: string; arquivos?: string } | null = null;

      try {
        entry = JSON.parse(line) as { em?: string; arquivos?: string };
      } catch {
        entry = null;
      }

      const at = Date.parse(entry?.em ?? '');

      if (Number.isFinite(at) && at < reviewLimit) {
        indexLinesRemoved += 1;
        continue;
      }

      kept.push(line);

      if (entry?.arquivos) {
        reviewed.add(printKey(entry.arquivos));
      }
    }

    if (indexLinesRemoved > 0) {
      await writeFile(indexPath, kept.length > 0 ? `${kept.join('\n')}\n` : '');
    }
  }

  let removed = 0;
  const files = await readdir(dir).catch(() => [] as string[]);

  for (const file of files) {
    if (file === REVIEW_INDEX || !/\.(png|html)$/i.test(file)) {
      continue;
    }

    const full = path.join(dir, file);
    const info = await stat(full).catch(() => null);

    if (!info?.isFile()) {
      continue;
    }

    const limit = reviewed.has(printKey(file)) ? reviewLimit : normalLimit;

    if (info.mtimeMs < limit) {
      await rm(full, { force: true }).catch(() => undefined);
      removed += 1;
    }
  }

  return { removed, indexLinesRemoved };
}
