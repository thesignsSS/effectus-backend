// Teste da limpeza dos prints (sem navegador): npx tsx simulado/teste-limpeza.ts
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cleanupPrints, REVIEW_INDEX } from '../src/limpeza.js';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-12-16T12:00:00Z');
const dir = await mkdtemp(path.join(os.tmpdir(), 'teste-limpeza-'));

async function file(name: string, daysOld: number) {
  const full = path.join(dir, name);
  await writeFile(full, 'x');
  const at = new Date(now.getTime() - daysOld * DAY);
  await utimes(full, at, at);
}

try {
  await file('ok-novo.png', 10);
  await file('ok-velho.png', 40);
  await file('ok-velho.html', 40);
  await file('revisar-90.png', 90);
  await file('revisar-90.html', 90);
  await file('revisar-200.png', 200);
  await file('outro.txt', 400);
  await writeFile(
    path.join(dir, REVIEW_INDEX),
    [
      JSON.stringify({ em: new Date(now.getTime() - 90 * DAY).toISOString(), arquivos: 'prints\\revisar-90' }),
      JSON.stringify({ em: new Date(now.getTime() - 200 * DAY).toISOString(), arquivos: 'prints\\revisar-200' }),
    ].join('\n') + '\n',
  );

  const result = await cleanupPrints({ dir, now });
  const left = (await readdir(dir)).sort();

  assert.deepEqual(left, ['ok-novo.png', 'outro.txt', 'revisar-90.html', 'revisar-90.png', REVIEW_INDEX].sort());
  assert.deepEqual(result, { removed: 3, indexLinesRemoved: 1 });
  assert.match(await readFile(path.join(dir, REVIEW_INDEX), 'utf8'), /revisar-90/);
  assert.doesNotMatch(await readFile(path.join(dir, REVIEW_INDEX), 'utf8'), /revisar-200/);

  // Sem pasta prints: não quebra.
  assert.deepEqual(await cleanupPrints({ dir: path.join(dir, 'nao-existe'), now }), { removed: 0, indexLinesRemoved: 0 });
  console.log('Limpeza dos prints: todos os casos passaram.');
} finally {
  await rm(dir, { recursive: true, force: true });
}
