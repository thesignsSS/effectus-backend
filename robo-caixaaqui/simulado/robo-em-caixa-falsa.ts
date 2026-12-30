/**
 * Roda o robô inteiro (src/main.ts) com todas as páginas trocadas por cópias
 * falsas da Caixa. Usado pelo teste-dois-computadores.ts; não acessa a internet.
 */
import { chromium } from 'playwright';

const abrir = chromium.launchPersistentContext.bind(chromium);
const pagina = (corpo: string) => `<!doctype html><meta charset="utf-8"><body>${corpo}</body>`;

chromium.launchPersistentContext = (async (dir: string, options: object) => {
  const context = await abrir(dir, { ...options, headless: true, args: [] });
  await context.route('**/*', async (route) => {
    const url = route.request().url();
    const siopi = url.includes('siopi');
    const cookie = (await context.cookies(url)).find((item) => item.name === (siopi ? 'siopi' : 'caixa'));
    let corpo: string;

    if (siopi) {
      corpo = cookie ? 'SIOPI Usuário: FULANO' : 'Entrar <input type="password">';
    } else if (!cookie) {
      corpo = `<input id="u" style="position:absolute;left:20px;top:20px;width:200px;height:30px">
        <script>document.getElementById('u').addEventListener('keydown', (e) => { if (e.key === 'Enter') {
          document.cookie = 'caixa=' + e.target.value + ';path=/'; location.reload(); } });</script>`;
    } else {
      // Cadastro demorado: dá tempo de trocar de computador no meio.
      if (url.includes('cadastro_cliente')) await new Promise((resolve) => setTimeout(resolve, 7_000));
      corpo = `Código do Convênio: 1<br>Identificação do Operador ${cookie.value.toUpperCase()}`;
    }

    await route.fulfill({ contentType: 'text/html; charset=utf-8', body: pagina(corpo) }).catch(() => undefined);
  });
  // O SIOPI já começa logado, para conferir que a troca também fecha a sessão dele.
  await context.addCookies([{ name: 'siopi', value: '1', url: 'https://habitacao.caixa.gov.br/' }]);
  return context;
}) as typeof chromium.launchPersistentContext;

// Fora o servidor do teste, nada sai para a internet.
const buscar = globalThis.fetch;
globalThis.fetch = ((url: string, init?: RequestInit) =>
  String(url).startsWith('http://127.0.0.1:') ? buscar(url, init) : Promise.reject(new Error('sem internet no teste'))) as typeof fetch;

await import('../src/main.js');
