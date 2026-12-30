import type { Page } from 'playwright';
import { liveSync, type LiveInput } from './api.js';
import { isReleased, setActiveMachine } from './maquina.js';

/**
 * Tela ao vivo do robô no site ("Entrar no CAIXA Aqui"). Qualquer admin vê a
 * janela do robô e clica/digita nela para entrar com o próprio operador, sem
 * estar no computador do robô.
 *
 * Roda ao lado do ciclo de cadastro: só manda imagem quando alguém está olhando
 * e só aplica cliques/teclas quando o robô não está cadastrando. As teclas
 * (senha do operador) não são guardadas nem escritas no terminal.
 */
export async function runLiveView(page: Page, isBusy: () => boolean, isStopping: () => boolean): Promise<void> {
  let viewerActive = false;

  while (!isStopping()) {
    try {
      const busy = isBusy();
      const frame = viewerActive ? await captureFrame(page) : null;
      const result = await liveSync({ frame, operator: await readOperator(page), busy, released: isReleased() });
      setActiveMachine(result.active);
      viewerActive = result.viewerActive;

      for (const command of result.commands) {
        if (isBusy()) {
          break;
        }

        await apply(page, command);
      }
    } catch {
      // Servidor fora do ar ou página no meio de uma troca: tenta na próxima volta.
    }

    await new Promise((resolve) => setTimeout(resolve, viewerActive ? 500 : 3_000));
  }
}

async function captureFrame(page: Page): Promise<{ image: string; width: number; height: number } | null> {
  const size = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  // scale "css": a imagem tem o tamanho da página em pixels CSS, e um clique em
  // (x, y) da imagem é o mesmo (x, y) na página.
  const buffer = await page.screenshot({ type: 'jpeg', quality: 60, scale: 'css', timeout: 5_000 });
  return { image: buffer.toString('base64'), ...size };
}

/** Operador logado, do rodapé "Identificação do Operador RAFAEL". */
async function readOperator(page: Page): Promise<string | null> {
  const text = await page
    .locator('body')
    .innerText({ timeout: 2_000 })
    .catch(() => '');
  return text.match(/Identifica[çc][ãa]o do Operador\s+([^\n]+)/i)?.[1]?.trim().slice(0, 60) || null;
}

async function apply(page: Page, command: LiveInput): Promise<void> {
  switch (command.type) {
    case 'click':
      await page.mouse.click(command.x, command.y);
      break;
    case 'text':
      await page.keyboard.type(command.text, { delay: 20 });
      break;
    case 'key':
      await page.keyboard.press(command.key);
      break;
    case 'scroll':
      await page.mouse.wheel(0, command.deltaY);
      break;
    case 'reload':
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
      break;
  }
}
