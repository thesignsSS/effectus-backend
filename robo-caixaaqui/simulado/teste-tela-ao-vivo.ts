// Teste de ponta a ponta da tela ao vivo: robô (runLiveView) ↔ repasse do servidor ↔ "admin".
import http from 'node:http';
import { chromium } from 'playwright';
import { CaixaRobotLiveService, parseLiveInput } from '../../src/app/services/caixa-robot-live.service.js';

const live = new CaixaRobotLiveService();
const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const data = body ? JSON.parse(body) : {};
  res.setHeader('Content-Type', 'application/json');
  if (req.url === '/api/caixa-robot/live/sync') {
    if (req.headers['x-robot-key'] !== 'k') return res.end(JSON.stringify({ ok: false }));
    return res.end(JSON.stringify({ ok: true, ...live.robotSync(data) }));
  }
  res.statusCode = 404;
  res.end('{}');
});
await new Promise<void>((resolve) => server.listen(0, resolve));
const port = (server.address() as { port: number }).port;
process.env.EFFECTUS_API_URL = `http://127.0.0.1:${port}/api`;
process.env.CAIXA_ROBOT_API_KEY = 'k';
const { runLiveView } = await import('../src/live.js');

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1000, height: 600 } });
await page.setContent(`<h1>Acesso ao CAIXA Aqui</h1>
  <input id="u" style="position:absolute;left:100px;top:200px;width:200px;height:30px">
  <input id="p" type="password" style="position:absolute;left:100px;top:260px;width:200px;height:30px">
  <div id="rodape"></div>
  <script>document.getElementById('p').addEventListener('keydown', e => { if (e.key === 'Enter')
    document.getElementById('rodape').innerText = 'Identificação do Operador ' + document.getElementById('u').value.toUpperCase(); });</script>`);

let stop = false;
let busy = false;
void runLiveView(page, () => busy, () => stop);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const check = (ok: boolean, msg: string) => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${msg}`); if (!ok) process.exitCode = 1; };

// Admin abre a janela e espera a tela chegar.
for (let i = 0; i < 20 && !live.view().frame; i++) await wait(500);
const view = live.view();
check(Boolean(view.frame) && view.frame!.width === 1000 && view.frame!.height === 600, 'tela chega ao site com o tamanho da página');
check(view.robotConnected && view.operator === null, 'robô conectado e sem operador');

// Clique no campo usuário, digita, Tab, senha, Enter.
const send = (input: unknown) => live.queue(parseLiveInput(input));
send({ type: 'click', x: 150, y: 215 });
send({ type: 'text', text: 'rafael' });
send({ type: 'key', key: 'Tab' });
send({ type: 'text', text: 'senha123' });
send({ type: 'key', key: 'Enter' });
for (let i = 0; i < 20 && !live.view().operator; i++) await wait(500);
check((await page.inputValue('#u')) === 'rafael', 'clique + texto foram para o campo usuário');
check((await page.inputValue('#p')) === 'senha123', 'Tab + senha foram para o campo senha');
check(live.view().operator === 'RAFAEL', 'site mostra o operador logado (RAFAEL)');

// Cadastrando: cliques são recusados.
busy = true;
await wait(4_000);
let refused = false;
try { send({ type: 'click', x: 1, y: 1 }); } catch { refused = true; }
check(refused, 'com o robô cadastrando, o site não consegue clicar');

stop = true;
await wait(3_500);
await browser.close();
server.close();
