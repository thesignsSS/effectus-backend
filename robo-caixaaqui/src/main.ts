import { chromium, type BrowserContext, type Page } from 'playwright';
import path from 'node:path';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { claimConsult, claimJob, reportConsult, reportResult, sendHeartbeat, setInstalledVersion, type RobotState } from './api.js';
import { findRepo, installedVersion, updateIfNeeded } from './atualizacao.js';
import { cleanupPrints } from './limpeza.js';
import { consultClient, isLoggedIn, keepAlive, registerClient } from './cadastro.js';
import { CAIXA_BASE_URL, config, ROBOT_VERSION } from './config.js';
import { runLiveView } from './live.js';
import { isActiveMachine, isReleased, markReleased, waitForTurn } from './maquina.js';
import { isSiopiBusy, isSiopiSessionOpen, reloadSiopi, runSiopiLoop } from './siopi.js';

const LOGIN_MESSAGE =
  'Sessão do CAIXA Aqui fechada. Qualquer admin pode entrar pelo site (Propostas → "Entrar no CAIXA Aqui") ou na janela do robô.';

const WAITING_MESSAGE = 'Em espera: outro computador está em uso. Para usar este, escolha ele no site (Propostas → "Entrar no CAIXA Aqui").';

function log(message: string, extra?: unknown): void {
  const time = new Date().toLocaleString('pt-BR');
  console.log(`[${time}] ${message}`, extra ?? '');
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Outro computador foi escolhido no site: fecha as sessões da Caixa deste (CAIXA
 * Aqui e SIOPI), porque o mesmo operador em dois lugares derruba a sessão.
 */
async function releaseSessions(context: BrowserContext, page: Page): Promise<void> {
  await context.clearCookies();
  await page.goto(CAIXA_BASE_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => undefined);
  await reloadSiopi();
}

async function openBrowser(): Promise<{ context: BrowserContext; page: Page }> {
  const context = await chromium.launchPersistentContext(path.resolve(config.profileDir), {
    channel: config.browserChannel,
    headless: false,
    viewport: null,
    args: ['--start-maximized'],
  });
  // A primeira aba é do robô. Para usar o CAIXA Aqui você mesmo, abra outra aba nesta janela.
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(CAIXA_BASE_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => undefined);
  return { context, page };
}

/** Página de erro do servidor da Caixa (fora do ar), em vez da tela de login. */
const CAIXA_ERROR_PAGE =
  /(^|s)(50[0-4])s*-|Service Unavailable|Bad Gateway|Gateway Time-?out|Internal Server Error|ERR_[A-Z_]+|n[ãa]o pode ser acessad|n[ãa]o est[áa] dispon[íi]vel/i;
const ERROR_RELOAD_MS = 60_000;

async function showsCaixaError(page: Page): Promise<boolean> {
  const text = await page
    .locator('body')
    .innerText({ timeout: 3_000 })
    .catch(() => '');
  return text.length < 2_000 && CAIXA_ERROR_PAGE.test(text);
}

/** Último print salvo em prints/ (sem extensão), para o índice das telas a revisar. */
let lastPrintName = '';

/** Statuses em que o robô parou numa tela que não soube resolver. */
const REVIEW_STATUSES = new Set(['needs_review', 'failed']);

/**
 * Índice local (prints/telas-para-revisar.jsonl) das telas em que o robô parou:
 * vira cenário novo no simulado, sempre com dados fictícios. Tem dados de
 * cliente: fica só neste computador (a pasta prints não vai para o GitHub).
 */
async function noteScreenToReview(kind: 'cadastro' | 'consulta', status: string, message: string): Promise<void> {
  if (!REVIEW_STATUSES.has(status)) {
    return;
  }

  const line = JSON.stringify({ em: new Date().toISOString(), tipo: kind, status, mensagem: message, arquivos: lastPrintName });
  await appendFile(path.join('prints', 'telas-para-revisar.jsonl'), `${line}\n`).catch(() => undefined);
}

async function screenshotBase64(page: Page, jobId: string): Promise<string | undefined> {
  try {
    const buffer = await page.screenshot({ fullPage: true });
    // Cópia local para conferência no próprio PC (print e o HTML da tela, que
    // mostra as opções das listas). Fica só neste computador.
    const name = path.join('prints', `${new Date().toISOString().replace(/[:.]/g, '-')}_${jobId}`);
    await mkdir('prints', { recursive: true });
    await writeFile(`${name}.png`, buffer);
    await writeFile(`${name}.html`, await page.content()).catch(() => undefined);
    lastPrintName = name;
    return buffer.toString('base64');
  } catch (error) {
    log('Não consegui tirar o print da tela', error instanceof Error ? error.message : error);
    return undefined;
  }
}

async function main(): Promise<void> {
  log(`Robô CAIXA Aqui ${ROBOT_VERSION} iniciando${config.dryRun ? ' em MODO TESTE (não conclui cadastros)' : ''}.`);
  const { context, page } = await openBrowser();
  let lastActivity = Date.now();
  let lastState: RobotState | null = null;
  let stopping = false;
  let busy = false;
  let lastErrorReload = 0;
  // Atualização automática: confere a main logo que fica parado e depois de tempos em tempos.
  const updateRepo = findRepo(process.cwd(), config.updateRepo);
  let lastUpdateCheck = 0;
  setInstalledVersion(await installedVersion(process.cwd()));

  // Limpeza dos prints (dados de cliente): 30 dias, ou 180 para as telas a revisar.
  const runCleanup = () =>
    void cleanupPrints()
      .then(({ removed, indexLinesRemoved }) => {
        if (removed > 0 || indexLinesRemoved > 0) {
          log(`Limpeza dos prints: apaguei ${removed} arquivo(s) antigo(s) e ${indexLinesRemoved} linha(s) do índice.`);
        }
      })
      .catch((error) => log('Não consegui limpar os prints antigos', error instanceof Error ? error.message : error));
  runCleanup();
  setInterval(runCleanup, 24 * 60 * 60 * 1000).unref();
  log(updateRepo ? `Atualização automática ligada (pela main de ${updateRepo}).` : 'Atualização automática desligada.');

  const reportState = async (state: RobotState, message: string | null) => {
    try {
      await sendHeartbeat(state, message);
    } catch (error) {
      log('Servidor do bot não respondeu ao sinal de vida', error instanceof Error ? error.message : error);
    }

    if (state !== lastState) {
      log(state === 'logged_out' ? (message ?? LOGIN_MESSAGE) : `Situação: ${state}`);
      lastState = state;
    }
  };

  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    log('Encerrando o robô...');
    await reportState('logged_out', 'Robô desligado no computador do escritório.');
    await context.close().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  context.on('close', () => void shutdown());

  // Tela ao vivo no site: admins entram no CAIXA Aqui sem estar neste computador.
  void runLiveView(page, () => busy, () => stopping);

  // Consulta de laudo no SIOPI: aba própria, independente da sessão do CAIXA Aqui.
  void runSiopiLoop(context, () => stopping);

  while (!stopping) {
    try {
      // Outro computador foi escolhido: termina o SIOPI, fecha as sessões uma vez e fica em espera.
      if (!isActiveMachine() && !isReleased()) {
        if (isSiopiBusy()) {
          await sleep(1_000);
          continue;
        }

        await releaseSessions(context, page);
        markReleased();
        log(WAITING_MESSAGE);
      }

      // Sem sessão: não mexe na aba (o operador pode estar digitando a senha), só espera.
      if (!(await isLoggedIn(page))) {
        // Caixa fora do ar (503 etc.): recarrega a cada minuto até voltar a tela de login.
        if (Date.now() - lastErrorReload > ERROR_RELOAD_MS && (await showsCaixaError(page))) {
          lastErrorReload = Date.now();
          log('CAIXA Aqui mostrou uma página de erro (fora do ar?). Recarregando...');
          await page.goto(CAIXA_BASE_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => undefined);
        }

        // Atualização automática só com o CAIXA Aqui E o SIOPI fechados: reiniciar o
        // navegador derruba as duas sessões, então ninguém perde o login (à noite,
        // quando as sessões caem, o robô se atualiza sozinho).
        if (updateRepo && isSiopiSessionOpen() === false && Date.now() - lastUpdateCheck > config.updateCheckMs) {
          lastUpdateCheck = Date.now();
          const updated = await updateIfNeeded({ robotDir: process.cwd(), repoDir: updateRepo }).catch((error) => {
            log('Não consegui conferir se há robô novo', error instanceof Error ? error.message : error);
            return null;
          });

          if (updated) {
            log(`Robô atualizado para a versão ${updated.slice(0, 7)}. Reiniciando...`);
            stopping = true;
            await reportState('logged_out', 'Robô reiniciando para atualizar; volta em cerca de 1 minuto.');
            await context.close().catch(() => undefined);
            process.exit(0);
          }
        }

        await reportState('logged_out', isActiveMachine() ? LOGIN_MESSAGE : WAITING_MESSAGE);
        await waitForTurn(config.pollMs);
        continue;
      }

      await reportState('ready', null);

      // Em espera, mas alguém entrou na janela deste computador: não trabalha nem mexe na sessão.
      if (!isActiveMachine()) {
        await waitForTurn(config.pollMs);
        continue;
      }

      const job = await claimJob();

      if (!job) {
        // Sem cadastro na fila: consulta pedida no site (só lê o CAIXA Aqui, não altera nada).
        const consult = await claimConsult().catch((error) => {
          log('Servidor não respondeu à busca de consultas', error instanceof Error ? error.message : error);
          return null;
        });

        if (consult) {
          const consultStarted = Date.now();
          log(`Consultando ${consult.clientName} no CAIXA Aqui (pedido ${consult.id}).`);
          busy = true;
          await reportState('busy', `Consultando ${consult.clientName}`);
          const consultResult = await consultClient(page, consult).finally(() => {
            busy = false;
          });
          const consultShot = await screenshotBase64(page, `consulta_${consult.id}`);
          lastActivity = Date.now();
          await reportConsult({
            jobId: consult.id,
            status: consultResult.status,
            message: consultResult.message,
            snapshot: consultResult.snapshot,
            screenshotBase64: consultShot,
          });
          log(`Consulta (em ${Math.round((Date.now() - consultStarted) / 1000)} s): ${consultResult.status} — ${consultResult.message}`);
          await noteScreenToReview('consulta', consultResult.status, consultResult.message);
          await keepAlive(page).catch(() => false);
          continue;
        }

        if (Date.now() - lastActivity > config.keepAliveMs) {
          const stillLogged = await keepAlive(page);
          lastActivity = Date.now();
          log(stillLogged ? 'Sessão mantida (menu recarregado).' : 'A sessão caiu no keep-alive.');
        }

        await waitForTurn(config.pollMs);
        continue;
      }

      const startedAt = Date.now();
      log(`Cadastrando ${job.clientName} (pedido ${job.id}, tentativa ${job.attempts}).`);
      busy = true;
      await reportState('busy', `Cadastrando ${job.clientName}`);
      const result = await registerClient(page, job, config.dryRun).finally(() => {
        busy = false;
      });
      const screenshot = await screenshotBase64(page, job.id);
      lastActivity = Date.now();

      await reportResult({
        jobId: job.id,
        status: result.status,
        message: result.message,
        screenshotBase64: screenshot,
      });
      log(`Resultado (em ${Math.round((Date.now() - startedAt) / 1000)} s): ${result.status} — ${result.message}`);
      await noteScreenToReview('cadastro', result.status, result.message);

      // Volta ao menu para a próxima volta (e confirma se a sessão segue aberta).
      await keepAlive(page).catch(() => false);
    } catch (error) {
      log('Erro no ciclo do robô', error instanceof Error ? error.message : error);
      await sleep(config.pollMs);
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
