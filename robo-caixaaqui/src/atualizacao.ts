import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

/**
 * Atualização automática do robô: com o robô parado, confere se a pasta
 * robo-caixaaqui mudou na main do effectus-backend e, se mudou, copia o código
 * novo e fecha o robô para o iniciar-robo.bat abrir de novo (já atualizado).
 *
 * Usa um clone do effectus-backend neste computador (ROBO_ATUALIZAR_REPO, ou a
 * pasta effectus-backend ao lado de onde o robô está). Só faz "git fetch": não
 * troca de branch nem mexe nos arquivos desse clone.
 *
 * Não copia .env, perfil do navegador, prints nem o iniciar-robo.bat (que está
 * rodando). Os outros .bat e o .vbs vão junto.
 */

const run = promisify(execFile);
const VERSION_FILE = '.versao-robo';
const COPIED = [
  'src',
  'simulado',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'README.md',
  'iniciar-robo-oculto.vbs',
  'parar-robo.bat',
  'ver-log-robo.bat',
  'instalar-inicio-automatico.bat',
  'remover-inicio-automatico.bat',
];

export interface UpdaterOptions {
  /** Pasta do robô (onde está o package.json). */
  robotDir: string;
  /** Clone do effectus-backend; vazio: desligado. */
  repoDir: string | null;
  branch?: string;
}

/** Clone a usar: ROBO_ATUALIZAR_REPO ou ../../effectus-backend (se for um repositório git). */
export function findRepo(robotDir: string, configured?: string): string | null {
  if (configured?.trim().toLowerCase() === 'desligado') {
    return null;
  }

  const candidate = path.resolve(configured?.trim() || path.join(robotDir, '..', '..', 'effectus-backend'));

  // Robô rodando de dentro do próprio repositório (desenvolvimento): não se atualiza.
  if (path.resolve(robotDir).startsWith(candidate + path.sep)) {
    return null;
  }

  return existsSync(path.join(candidate, '.git')) && existsSync(path.join(candidate, 'robo-caixaaqui')) ? candidate : null;
}

async function git(repoDir: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', ['-C', repoDir, ...args], {
    timeout: 120_000,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    encoding: 'utf8',
    // Nunca pergunta senha (o robô ficaria parado esperando).
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return stdout.trim();
}

/** Versão (hash da pasta robo-caixaaqui) que está instalada aqui. */
export async function installedVersion(robotDir: string): Promise<string | null> {
  return (await readFile(path.join(robotDir, VERSION_FILE), 'utf8').catch(() => '')).trim() || null;
}

/**
 * Baixa a main e, se a pasta do robô mudou, instala o código novo.
 * Devolve a versão nova (instalada) ou null quando não há nada novo.
 */
export async function updateIfNeeded(options: UpdaterOptions): Promise<string | null> {
  const { robotDir, repoDir } = options;
  const branch = options.branch ?? 'main';

  if (!repoDir) {
    return null;
  }

  await git(repoDir, ['fetch', '--quiet', 'origin', branch]);
  const latest = await git(repoDir, ['rev-parse', `origin/${branch}:robo-caixaaqui`]);

  if (!/^[0-9a-f]{40}$/.test(latest) || latest === (await installedVersion(robotDir))) {
    return null;
  }

  const temp = await mkdtemp(path.join(os.tmpdir(), 'robo-atualizacao-'));

  try {
    const archive = path.join(temp, 'robo.tar');
    await git(repoDir, ['archive', '--format=tar', `--output=${archive}`, `origin/${branch}`, 'robo-caixaaqui']);
    // Caminho relativo: o tar do Git Bash entende 'C:' como outro computador.
    await run('tar', ['-xf', 'robo.tar'], { cwd: temp, timeout: 120_000, windowsHide: true });
    const source = path.join(temp, 'robo-caixaaqui');

    if (!existsSync(path.join(source, 'src', 'main.ts'))) {
      throw new Error('o pacote baixado não tem src/main.ts');
    }

    for (const item of COPIED) {
      const from = path.join(source, item);

      if (!existsSync(from)) {
        continue;
      }

      if (item === 'src' || item === 'simulado') {
        await rm(path.join(robotDir, item), { recursive: true, force: true });
      }

      if (/\.(bat|vbs)$/.test(item)) {
        // O Prompt de Comando do Windows precisa de fim de linha CRLF.
        const text = await readFile(from, 'latin1');
        await writeFile(path.join(robotDir, item), text.replace(/\r?\n/g, '\r\n'), 'latin1');
        continue;
      }

      await cp(from, path.join(robotDir, item), { recursive: true, force: true });
    }

    await writeFile(path.join(robotDir, VERSION_FILE), `${latest}\n`);
    return latest;
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined);
  }
}
