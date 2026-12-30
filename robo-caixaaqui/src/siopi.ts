import type { BrowserContext, Page } from 'playwright';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import {
  claimCartorioLookup,
  claimLaudo,
  knownCartorioMunicipios,
  reportCartorioLookup,
  reportLaudo,
  type LaudoJob,
  type LaudoResult,
  type LaudoResultStatus,
  type SiopiCartorio,
} from './api.js';
import { config } from './config.js';
import { isActiveMachine, waitForTurn } from './maquina.js';

/**
 * Consulta de laudo no SIOPI (Engenharia → Consulta de laudo no site).
 *
 * Roda numa aba própria da janela do robô, ao lado do CAIXA Aqui. O login do
 * SIOPI é feito por um admin nessa aba (o robô não digita senha). Só consulta:
 *   Imóvel Individual → matrícula + cartório (lupa: UF + município → cartório) →
 *   detalhe do imóvel (se o SIOPI barrar o detalhe por perfil: ícone "espelho do
 *   imóvel" da coluna Ações, como a equipe faz) → Avaliação do Imóvel →
 *   OS com laudo "Válido" mais recente → Dados de Engenharia →
 *   lê e fotografa "Dados da Atribuição de Valor".
 * Nunca aciona Alterar, Excluir, Finalizar Laudo, Revisão nem Registrar.
 */

export const SIOPI_BASE = 'https://habitacao.caixa.gov.br/siopiweb-web';
const SIOPI_HOME = `${SIOPI_BASE}/`;
const CONSULTA_URL = `${SIOPI_BASE}/mantemCadastroImovelIndividual.do?method=iniciarCasoUso`;
const STEP_TIMEOUT = 60_000;

export const SIOPI_LOGIN_MESSAGE =
  'Sessão do SIOPI fechada. Um admin precisa entrar no SIOPI na aba "Habitação Caixa" da janela do robô.';

class SessionLost extends Error {}
class Outcome extends Error {
  constructor(
    readonly status: Exclude<LaudoResultStatus, 'completed' | 'session_lost'>,
    message: string,
  ) {
    super(message);
  }
}

function log(message: string, extra?: unknown): void {
  const time = new Date().toLocaleString('pt-BR');
  console.log(`[${time}] [SIOPI] ${message}`, extra ?? '');
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** Logado = página do SIOPI sem tela de senha. Sem sessão o robô não mexe na aba. */
export async function isSiopiLoggedIn(page: Page): Promise<boolean> {
  const url = page.url();

  if (!url.startsWith(SIOPI_BASE) || /login|auth|openid/i.test(url)) {
    return false;
  }

  const hasPassword = await page
    .locator('input[type="password"]')
    .first()
    .isVisible({ timeout: 1_000 })
    .catch(() => false);

  if (hasPassword) {
    return false;
  }

  // Sessão vencida (ou aberta em outro lugar): o SIOPI mostra "Sessão expirada!" e usuário ANONIMO.
  const text = await page
    .locator('body')
    .innerText({ timeout: 2_000 })
    .catch(() => '');
  return !/Sess[ãa]o expirada|Usu[áa]rio:\s*ANONIMO/i.test(text);
}

type TableRow = { cells: string[]; call: string };

/**
 * Linhas da tabela de resultado (`table.tb_lista`) que têm link para `fn(...)`.
 * Espera a tabela aparecer e monta a chamada a partir dos argumentos do link.
 */
async function readRows(page: Page, fn: string): Promise<TableRow[]> {
  // Espera a página terminar e a tabela trazer o rodapé ("N itens encontrados").
  await page
    .waitForFunction(
      () => document.readyState === 'complete' && Boolean(document.querySelector('table.tb_lista tfoot')),
      undefined,
      { timeout: 15_000 },
    )
    .catch(() => undefined);
  const rows = await page.evaluate((name) => {
    const pattern = new RegExp(`${name}\\s*\\(([^)]*)\\)`);
    return Array.from(document.querySelectorAll('table.tb_lista tr'))
      .map((tr) => {
        const cells = Array.from((tr as HTMLTableRowElement).cells).map(
          (cell) => cell.textContent?.replace(/\s+/g, ' ').trim() ?? '',
        );
        const handler = Array.from(tr.querySelectorAll('[onclick]'))
          .map((element) => element.getAttribute('onclick') ?? '')
          .find((value) => pattern.test(value));
        const args = handler?.match(pattern)?.[1] ?? null;
        return { cells, args };
      })
      .filter((row) => row.args !== null);
  }, fn);

  return rows
    .map((row) => {
      // Na lista do espelho do imóvel os códigos vêm sem aspas: detalharOrdemServico(9138413,4598007).
      const args = [...(row.args ?? '').matchAll(/'([^']*)'|(\d+)/g)].map((item) => item[1] ?? item[2]);
      return { cells: row.cells, call: `${fn}(${args.map((value) => `'${value}'`).join(', ')});` };
    })
    .filter((row) => /\('\d+'/.test(row.call));
}

async function keepPagePrint(page: Page, job: LaudoJob, label: string): Promise<void> {
  try {
    await mkdir('prints', { recursive: true });
    const name = path.join('prints', `${new Date().toISOString().replace(/[:.]/g, '-')}_laudo_${label}_${job.id}`);
    await writeFile(`${name}.png`, await page.screenshot({ fullPage: true }));
    await writeFile(`${name}.html`, await page.content());
  } catch {
    // Só para conferência local.
  }
}

async function ensureSession(page: Page): Promise<void> {
  if (!(await isSiopiLoggedIn(page))) {
    throw new SessionLost('A sessão do SIOPI caiu durante a consulta.');
  }
}

/** Únicas funções do SIOPI que o robô aciona: todas de consulta. */
const ALLOWED_CALLS = new Set([
  'consultar',
  'exibirDetalhe',
  'exibirEspelhoImovelIndividual',
  'consultarOrdensServicoPorImovel',
  'detalharOrdemServico',
  'exibirLaudoEngenharia',
]);

/** "nome('a', 'b')" → { name, args }, só para as funções permitidas. */
export function parseCall(call: string): { name: string; args: string[] } {
  const match = call.trim().match(/^(\w+)\(((?:\s*'[^']*'\s*,?)*)\);?$/);

  if (!match || !ALLOWED_CALLS.has(match[1])) {
    throw new Error(`Ação do SIOPI não permitida: ${call.slice(0, 80)}`);
  }

  if (match[1] === 'exibirLaudoEngenharia' && !/'false'/.test(match[2])) {
    // 'true' abre a inclusão de registro; o robô só lê.
    throw new Error('Ação do SIOPI não permitida: inclusão de laudo');
  }

  return { name: match[1], args: [...match[2].matchAll(/'([^']*)'/g)].map((item) => item[1]) };
}

/** Roda uma função da própria página do SIOPI (a mesma do clique) e espera a próxima tela. */
async function step(page: Page, call: string, urlPart: RegExp): Promise<void> {
  const { name, args } = parseCall(call);
  await Promise.all([
    page.waitForURL(urlPart, { timeout: STEP_TIMEOUT, waitUntil: 'domcontentloaded' }),
    page.evaluate(
      ({ fn, values }) => {
        const target = (window as unknown as Record<string, unknown>)[fn];

        if (typeof target !== 'function') {
          throw new Error(`Função ${fn} não existe nesta tela do SIOPI`);
        }

        (target as (...input: string[]) => void)(...values);
      },
      { fn: name, values: args },
    ),
  ]);
  await page.waitForLoadState('load', { timeout: STEP_TIMEOUT }).catch(() => undefined);
  await ensureSession(page);
}

/** Cliques que nunca acontecem, mesmo dentro da busca de cartório. */
const FORBIDDEN_CLICK = /excluir|alterar|finalizar|registrar|salvar|gravar|incluir|revis/i;

/** Dígitos do código do cartório ("01.930-7", "01930-7" e "019307" são o mesmo). */
export function cartorioDigits(value: string): string {
  return value.replace(/\D/g, '').replace(/^0+/, '');
}

type CartorioRow = { cells: string[]; codigo: string | null; nome: string; index: number };

/** Linha da lista da lupa → código e nome do cartório. */
export function parseCartorioRow(cells: string[], index: number): CartorioRow {
  const codeCell = cells.findIndex((cell) => /^\d{2}\.?\d{3}-?\d$/.test(cell.trim()));
  const inline = codeCell < 0 ? cells.join(' ').match(/\b(\d{2}\.\d{3}-\d|\d{5}-\d)\b/) : null;
  const codigo = codeCell >= 0 ? cells[codeCell].trim() : inline?.[1] ?? null;
  const nome =
    cells
      .filter((_, position) => position !== codeCell)
      .map((cell) => cell.trim())
      .filter((cell) => cell && !/^\d[\d.\-/]*$/.test(cell))
      .sort((a, b) => b.length - a.length)[0] ?? '';
  return { cells, codigo, nome, index };
}

/**
 * Lupa do campo Cartório: escolhe UF, digita o município e consulta, como o
 * admin faz na tela. Devolve as linhas da lista (ou a mensagem do SIOPI).
 */
async function searchCartorios(
  page: Page,
  uf: string,
  municipio: string,
): Promise<{ rows: CartorioRow[]; message: string }> {
  // Abre a busca pela lupa ao lado do Cartório (se a tela tiver o ícone).
  const lupa = page
    .locator('input[name="nuCnj"]')
    .locator('xpath=ancestor::tr[1]')
    .locator('img, a, input[type="image"], [onclick]')
    .filter({ hasNot: page.locator('input[type="text"]') });
  const count = await lupa.count().catch(() => 0);

  for (let index = count - 1; index >= 0; index -= 1) {
    const element = lupa.nth(index);
    const description = await element
      .evaluate((node) => `${node.getAttribute('onclick') ?? ''} ${node.getAttribute('src') ?? ''} ${node.getAttribute('title') ?? ''}`)
      .catch(() => '');

    if (!FORBIDDEN_CLICK.test(description) && (await element.isVisible().catch(() => false))) {
      await element.click({ timeout: 5_000 }).catch(() => undefined);
      break;
    }
  }

  await page.locator('#sgUFConsultaCartorio').waitFor({ state: 'attached', timeout: 15_000 });
  await page.evaluate(
    ({ ufValue, cidade }) => {
      const select = document.getElementById('sgUFConsultaCartorio') as HTMLSelectElement | null;
      const text = document.getElementById('noLocalidadeComarca') as HTMLInputElement | null;

      if (!select || !text) {
        throw new Error('Busca de cartório não encontrada na tela do SIOPI');
      }

      select.value = ufValue;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      text.value = cidade;
      text.dispatchEvent(new Event('change', { bubbles: true }));
      const results = document.getElementById('resultadoPesquisaDiv');

      if (results) {
        results.innerHTML = '';
      }

      const consultar = (window as unknown as Record<string, unknown>).consultarCartorio;

      if (typeof consultar !== 'function') {
        throw new Error('Função consultarCartorio não existe nesta tela do SIOPI');
      }

      (consultar as () => void)();
    },
    { ufValue: uf, cidade: municipio },
  );

  // A lista chega por AJAX dentro de #resultadoPesquisaDiv.
  await page
    .waitForFunction(
      () => (document.getElementById('resultadoPesquisaDiv')?.textContent ?? '').trim().length > 0,
      undefined,
      { timeout: 30_000 },
    )
    .catch(() => undefined);
  await sleep(500);

  const raw = await page.evaluate(() => {
    const root = document.getElementById('resultadoPesquisaDiv');
    const rows = Array.from(root?.querySelectorAll('tr') ?? [])
      .map((tr) => Array.from((tr as HTMLTableRowElement).cells).map((cell) => cell.textContent?.replace(/\s+/g, ' ').trim() ?? ''))
      .filter((cells) => cells.some(Boolean));
    return { rows, text: root?.textContent?.replace(/\s+/g, ' ').trim() ?? '' };
  });

  return {
    rows: raw.rows.map((cells, index) => parseCartorioRow(cells, index)).filter((row) => row.codigo),
    message: raw.text.slice(0, 300),
  };
}

/** Clica na linha do cartório na lista da lupa; o SIOPI preenche o campo Cartório. */
async function pickCartorio(page: Page, row: CartorioRow, codigo: string): Promise<void> {
  const tr = page.locator('#resultadoPesquisaDiv tr').filter({ hasText: row.codigo ?? codigo }).first();
  const clickable = tr.locator('[onclick], a, input[type="radio"], input[type="checkbox"]').first();
  const target = (await clickable.count()) > 0 ? clickable : tr;
  const handler = await target.evaluate((node) => node.getAttribute('onclick') ?? node.getAttribute('href') ?? '').catch(() => '');

  if (FORBIDDEN_CLICK.test(handler)) {
    throw new Error('Ação do SIOPI não permitida na lista de cartórios');
  }

  await target.click({ timeout: 10_000 });
  await sleep(800);

  // Se a lista tiver botão de confirmar a escolha, o SIOPI pede; senão o clique já preencheu.
  const current = await page.locator('input[name="nuCnj"]').inputValue().catch(() => '');

  if (cartorioDigits(current) !== cartorioDigits(codigo)) {
    // Mesmo valor que a lupa poria: preenche o campo como o próprio SIOPI faz.
    await page.evaluate((value) => {
      const input = document.querySelector('input[name="nuCnj"]') as HTMLInputElement | null;

      if (input) {
        input.value = value;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }, row.codigo ?? codigo);
  }

  // Fecha a janela da busca, se continuar aberta.
  await page
    .evaluate(() => {
      const fechar = (window as unknown as Record<string, unknown>).fecharConsultarCartorio;

      if (typeof fechar === 'function') {
        (fechar as () => void)();
      }
    })
    .catch(() => undefined);
}

/** Busca de cartórios pedida pelo site ou da lista do CE: lê e devolve ao backend. */
async function lookupCartorios(page: Page, uf: string, municipio: string): Promise<void> {
  try {
    await page.goto(CONSULTA_URL, { waitUntil: 'load', timeout: STEP_TIMEOUT });
    await ensureSession(page);
    const { rows, message } = await searchCartorios(page, uf, municipio);
    const cartorios: SiopiCartorio[] = rows.map((row) => ({ codigo: row.codigo ?? '', nome: row.nome }));
    const empty = /n[ãa]o existe registro|nenhum/i.test(message);
    const ok = cartorios.length > 0 || empty;

    if (!ok) {
      await keepLookupPrint(page, uf, municipio);
    }

    await reportCartorioLookup({
      uf,
      municipio,
      ok,
      cartorios,
      message: ok ? null : message || 'O SIOPI não mostrou a lista de cartórios.',
    });
    log(`Cartórios de ${municipio}/${uf}: ${ok ? cartorios.length : 'falhou'}`);
  } catch (error) {
    if (error instanceof SessionLost) {
      throw error;
    }

    await keepLookupPrint(page, uf, municipio);
    await reportCartorioLookup({
      uf,
      municipio,
      ok: false,
      cartorios: [],
      message: `Erro na busca de cartório: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`,
    }).catch(() => undefined);
  }
}

async function keepLookupPrint(page: Page, uf: string, municipio: string): Promise<void> {
  try {
    await mkdir('prints', { recursive: true });
    const name = path.join('prints', `${new Date().toISOString().replace(/[:.]/g, '-')}_cartorios_${uf}_${municipio.replace(/\W+/g, '-')}`);
    await writeFile(`${name}.png`, await page.screenshot({ fullPage: true }));
    await writeFile(`${name}.html`, await page.content());
  } catch {
    // Só para conferência local.
  }
}

/** UF cuja lista de cartórios o robô monta sozinho quando está parado. */
const PREFETCH_UF = 'CE';
let prefetchMunicipios: string[] | null = null;

/** Municípios da UF (IBGE), em maiúsculas e sem acento, como o SIOPI pesquisa. */
async function municipiosDaUf(uf: string): Promise<string[]> {
  if (prefetchMunicipios) {
    return prefetchMunicipios;
  }

  const response = await fetch(`https://servicodados.ibge.gov.br/api/v1/localidades/estados/${uf}/municipios`);

  if (!response.ok) {
    throw new Error(`IBGE respondeu ${response.status}`);
  }

  const data = (await response.json()) as Array<{ nome: string }>;
  prefetchMunicipios = data.map((item) =>
    item.nome
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Za-z0-9' -]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toUpperCase(),
  );
  return prefetchMunicipios;
}

/** Próximo município do CE sem lista guardada (null quando a lista está completa). */
async function nextPrefetch(): Promise<string | null> {
  const [all, known] = await Promise.all([municipiosDaUf(PREFETCH_UF), knownCartorioMunicipios(PREFETCH_UF)]);
  const done = new Set(known);
  return all.find((municipio) => !done.has(municipio) && !prefetchFailed.has(municipio)) ?? null;
}

/** Municípios que falharam nesta execução: não insiste até o robô reiniciar. */
const prefetchFailed = new Set<string>();

type OsRow = { identificacao: string; abertura: string; laudo: string; call: string; cells?: string[] };

/** Todas as avaliações do imóvel com laudo "Inválido": não há laudo válido. */
export function allInvalid(rows: Array<{ laudo: string }>): boolean {
  return rows.length > 0 && rows.every((row) => /^inv[áa]lido$/i.test(row.laudo.trim()));
}

/** Laudo "Válido" mais recente; sem válido, o mais recente (para conferência). */
export function pickOrdemServico(rows: OsRow[]): { row: OsRow; valid: boolean } | null {
  const dateKey = (value: string) => {
    const [d, m, y] = value.split('/');
    return `${y ?? ''}${m ?? ''}${d ?? ''}`;
  };
  const sorted = [...rows].sort((a, b) => dateKey(b.abertura).localeCompare(dateKey(a.abertura)));
  const valid = sorted.find((row) => /^v[áa]lido$/i.test(row.laudo.trim()));

  if (valid) {
    return { row: valid, valid: true };
  }

  return sorted[0] ? { row: sorted[0], valid: false } : null;
}

/** "Dados da Atribuição de Valor" (rótulo → valor) no formato do resultado. */
export function toLaudoResult(fields: Record<string, string>, os: OsRow, cidadeUf: string | null): LaudoResult {
  const get = (label: RegExp) => Object.entries(fields).find(([key]) => label.test(key))?.[1]?.trim() || null;
  return {
    ordemServico: os.identificacao || null,
    situacaoLaudo: os.laudo || null,
    dataPecaTecnica: get(/^data pe[çc]a t[ée]cnica$/i),
    dataValidade: get(/^data de validade$/i),
    prazoValidade: get(/^prazo de validade$/i),
    valorAtribuido: get(/^valor atribu[íi]do$/i),
    valorCompraVenda: get(/^valor da compra e venda$/i),
    cidadeUf,
  };
}

/** 1. Matrícula; cartório pela lupa (UF + município → cartório), como na tela; Consultar. */
async function buscarImovel(page: Page, job: LaudoJob): Promise<void> {
  await page.goto(CONSULTA_URL, { waitUntil: 'load', timeout: STEP_TIMEOUT });
  await ensureSession(page);
  await page.locator('input[name="nuMatricula"]').fill(job.matricula);

  if (job.uf && job.municipio) {
    const { rows, message } = await searchCartorios(page, job.uf, job.municipio);
    const row = rows.find((item) => cartorioDigits(item.codigo ?? '') === cartorioDigits(job.cartorio));

    if (!row) {
      throw new Outcome(
        'not_found',
        `Cartório ${job.cartorio} não aparece na busca de cartório do SIOPI para ${job.municipio}/${job.uf}${
          rows.length === 0 && message ? ` (${message.slice(0, 120)})` : ''
        }.`,
      );
    }

    await pickCartorio(page, row, job.cartorio);
  } else {
    // Consultas antigas, sem UF/município: só o código.
    await page.locator('input[name="nuCnj"]').fill(job.cartorio);
  }

  log(`Campo Cartório: ${await page.locator('input[name="nuCnj"]').inputValue().catch(() => '?')}`);
  await step(page, 'consultar();', /method=consultar/);
}

/** Página de erro do SIOPI "O seu perfil de usuário não tem permissão…". */
async function isPermissionDenied(page: Page): Promise<boolean> {
  const text = await page.locator('body').innerText({ timeout: 5_000 }).catch(() => '');
  return /n[ãa]o tem permiss[ãa]o para consultar/i.test(text);
}

/**
 * Clica no ícone "espelho do imóvel" (coluna Ações). Pode abrir na mesma aba ou
 * numa janela nova: devolve a página onde o espelho abriu.
 */
async function openEspelho(page: Page, call: string): Promise<Page> {
  const { name, args } = parseCall(call);
  const before = page.url();
  const popup = page.context().waitForEvent('page', { timeout: STEP_TIMEOUT }).catch(() => null);
  const sameTab = page
    .waitForURL((url) => url.href !== before, { timeout: STEP_TIMEOUT, waitUntil: 'domcontentloaded' })
    .then(() => page)
    .catch(() => null);

  await page.evaluate(
    ({ fn, values }) => {
      const target = (window as unknown as Record<string, unknown>)[fn];

      if (typeof target !== 'function') {
        throw new Error(`Função ${fn} não existe nesta tela do SIOPI`);
      }

      (target as (...input: string[]) => void)(...values);
    },
    { fn: name, values: args },
  );

  const opened = await Promise.race([popup, sameTab]);
  const view = opened ?? (await sameTab) ?? (await popup);

  if (!view) {
    throw new Error('O espelho do imóvel não abriu.');
  }

  await view.waitForLoadState('load', { timeout: STEP_TIMEOUT }).catch(() => undefined);
  await ensureSession(page);
  return view;
}

export async function consultarLaudo(
  page: Page,
  job: LaudoJob,
): Promise<{ status: LaudoResultStatus; message: string; result?: LaudoResult; screenshot?: Buffer }> {
  // Página onde o fluxo está (o espelho pode abrir numa janela nova).
  let view: Page = page;
  // Abriu pelo espelho do imóvel (na mesma aba ou numa janela nova).
  let viaEspelho = false;

  try {
    await buscarImovel(page, job);
    // A matrícula e o "Id. Complementar" levam ao mesmo imóvel: um por código.
    const imoveis = (await readRows(page, 'exibirDetalhe')).filter(
      (row, index, all) => all.findIndex((other) => other.call === row.call) === index,
    );

    if (imoveis.length === 0) {
      throw new Outcome('not_found', `Nenhum imóvel no SIOPI com matrícula ${job.matricula} e cartório ${job.cartorio}.`);
    }

    if (imoveis.length > 1) {
      throw new Outcome(
        'needs_review',
        `Mais de um imóvel com matrícula ${job.matricula} e cartório ${job.cartorio} (${imoveis
          .map((row) => row.cells[5])
          .join(', ')}). Consulte manualmente.`,
      );
    }

    const cidadeUf = imoveis[0].cells[5] || null;

    // 2. Detalhe do imóvel → Avaliação do Imóvel (lista de ordens de serviço).
    await step(page, imoveis[0].call, /method=exibirDetalhe/);

    if (await isPermissionDenied(page)) {
      // O SIOPI não deixa abrir o detalhe deste imóvel com o nosso perfil: vai
      // pelo ícone "espelho do imóvel" da lista, como a equipe faz à mão.
      log('Detalhe do imóvel bloqueado pelo SIOPI; abrindo pelo espelho do imóvel.');
      await buscarImovel(page, job);
      const espelho = (await readRows(page, 'exibirEspelhoImovelIndividual'))[0];

      if (!espelho) {
        throw new Outcome('needs_review', 'O SIOPI não deixa ver o detalhe deste imóvel e a lista não tem o ícone do espelho. Consulte manualmente.');
      }

      view = await openEspelho(page, espelho.call);
      viaEspelho = true;

      if (await isPermissionDenied(view)) {
        throw new Outcome('needs_review', 'O SIOPI não permite ao nosso perfil ver este imóvel, nem pelo espelho. Consulte com a agência.');
      }
    }

    // O espelho do imóvel já traz a lista de avaliações; o detalhe precisa do botão "Avaliação do Imóvel".
    let osRows = viaEspelho ? await readRows(view, 'detalharOrdemServico') : [];

    if (osRows.length === 0) {
      const hasOrdens = await view.evaluate(
        () => typeof (window as unknown as Record<string, unknown>).consultarOrdensServicoPorImovel === 'function',
      );

      if (!hasOrdens) {
        throw new Outcome('needs_review', 'Tela do imóvel aberta, mas sem a lista de avaliações nem o botão Avaliação do Imóvel. Consulte manualmente.');
      }

      await step(view, 'consultarOrdensServicoPorImovel();', /avaliacaoImovel\.do/);
      osRows = await readRows(view, 'detalharOrdemServico');
    }

    const ordens: OsRow[] = osRows.map((row) => ({
      identificacao: row.cells[0] ?? '',
      abertura: row.cells[2] ?? '',
      laudo: row.cells[4] ?? '',
      call: row.call,
      cells: row.cells,
    }));
    const chosen = pickOrdemServico(ordens);

    if (!chosen) {
      throw new Outcome('not_found', `Imóvel encontrado (${cidadeUf ?? 'cidade não informada'}), mas sem ordem de serviço de avaliação.`);
    }

    // Coluna "Laudo" toda "Inválido": avisa que não há laudo válido (não abre nenhum).
    if (allInvalid(ordens)) {
      throw new Outcome(
        'not_found',
        `Não tem laudo válido para o imóvel consultado (${cidadeUf ?? 'cidade não informada'}): ${
          ordens.length === 1 ? 'a avaliação encontrada está' : `as ${ordens.length} avaliações encontradas estão`
        } com laudo Inválido. A mais recente é a ${chosen.row.identificacao}, aberta em ${chosen.row.abertura}.`,
      );
    }

    // Pelo espelho: os valores já estão na lista (Valor Atribuído, Data de Validade, Prazo).
    if (viaEspelho && (chosen.row.cells?.length ?? 0) >= 9) {
      const cells = chosen.row.cells ?? [];
      const table = view.locator('table.tb_lista', { has: view.locator('[onclick*="detalharOrdemServico"]') }).first();
      const screenshot = await table.screenshot();
      await keepLocalCopy(job, screenshot);
      const result = toLaudoResult(
        { 'Valor Atribuído': cells[5] ?? '', 'Data de Validade': cells[7] ?? '', 'Prazo de Validade': cells[8] ?? '' },
        chosen.row,
        cidadeUf,
      );

      if (!chosen.valid) {
        return {
          status: 'needs_review',
          message: `Nenhum laudo válido: lido o mais recente (${chosen.row.identificacao}, laudo ${chosen.row.laudo || 'sem situação'}).`,
          result,
          screenshot,
        };
      }

      return { status: 'completed', message: `Laudo ${chosen.row.identificacao} lido (pelo espelho do imóvel).`, result, screenshot };
    }

    // 3. Detalhe da OS → "Dados de Engenharia" (só leitura).
    await step(view, chosen.row.call, /method=detalharOrdemServico/);
    await step(view, "exibirLaudoEngenharia('false');", /exibirDetalheRegistroComOrdemServico/);

    const section = view.locator('table', { has: view.locator('th', { hasText: /DADOS DA ATRIBUI/i }) }).first();
    await section.waitFor({ state: 'visible', timeout: STEP_TIMEOUT });
    const fields = await section.evaluate((table) => {
      const map: Record<string, string> = {};
      const cells = Array.from(table.querySelectorAll('td'));

      for (let index = 0; index < cells.length - 1; index += 1) {
        const label = cells[index].textContent?.replace(/\s+/g, ' ').trim() ?? '';

        if (/[:?]$/.test(label)) {
          map[label.replace(/[:?]$/, '').trim()] = cells[index + 1].textContent?.replace(/\s+/g, ' ').trim() ?? '';
        }
      }

      return map;
    });
    const screenshot = await section.screenshot();
    await keepLocalCopy(job, screenshot);
    const result = toLaudoResult(fields, chosen.row, cidadeUf);

    if (!result.valorAtribuido && !result.dataValidade) {
      return { status: 'needs_review', message: 'Tela do laudo aberta, mas sem valor atribuído nem data de validade.', result, screenshot };
    }

    if (!chosen.valid) {
      return {
        status: 'needs_review',
        message: `Nenhum laudo válido: lido o mais recente (${chosen.row.identificacao}, laudo ${chosen.row.laudo || 'sem situação'}).`,
        result,
        screenshot,
      };
    }

    return { status: 'completed', message: `Laudo ${chosen.row.identificacao} lido.`, result, screenshot };
  } catch (error) {
    if (error instanceof Outcome) {
      await keepPagePrint(view, job, error.status);
      return { status: error.status, message: error.message };
    }

    if (error instanceof SessionLost || !(await isSiopiLoggedIn(page))) {
      return { status: 'session_lost', message: 'A sessão do SIOPI caiu durante a consulta.' };
    }

    await keepPagePrint(view, job, 'erro');
    return { status: 'failed', message: `Erro na consulta: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}` };
  } finally {
    if (view !== page) {
      await view.close().catch(() => undefined);
    }
  }
}

async function keepLocalCopy(job: LaudoJob, buffer: Buffer): Promise<void> {
  try {
    await mkdir('prints', { recursive: true });
    const name = path.join('prints', `${new Date().toISOString().replace(/[:.]/g, '-')}_laudo_${job.id}.png`);
    await writeFile(name, buffer);
  } catch {
    // Cópia local é só conveniência.
  }
}

/** Sessão do SIOPI aberta na última volta do ciclo (null: ainda não conferiu). */
let siopiSessionOpen: boolean | null = null;

export function isSiopiSessionOpen(): boolean | null {
  return siopiSessionOpen;
}

let siopiPage: Page | null = null;
let siopiBusy = false;

/** Consultando laudo ou cartório agora? */
export function isSiopiBusy(): boolean {
  return siopiBusy;
}

/** Recarrega a aba do SIOPI depois de fechar a sessão (computador trocado no site). */
export async function reloadSiopi(): Promise<void> {
  siopiSessionOpen = false;
  await siopiPage?.goto(SIOPI_HOME, { waitUntil: 'domcontentloaded', timeout: STEP_TIMEOUT }).catch(() => undefined);
}

/** Ciclo do SIOPI: aba própria, independente do cadastro no CAIXA Aqui. */
export async function runSiopiLoop(context: BrowserContext, isStopping: () => boolean): Promise<void> {
  const page = await context.newPage();
  siopiPage = page;
  await page.goto(SIOPI_HOME, { waitUntil: 'domcontentloaded', timeout: STEP_TIMEOUT }).catch(() => undefined);
  let lastLogged: boolean | null = null;
  let lastActivity = Date.now();

  while (!isStopping()) {
    try {
      const loggedIn = await isSiopiLoggedIn(page);
      siopiSessionOpen = loggedIn;

      if (loggedIn !== lastLogged) {
        log(loggedIn ? 'Sessão do SIOPI aberta.' : SIOPI_LOGIN_MESSAGE);
        lastLogged = loggedIn;
      }

      siopiBusy = loggedIn && isActiveMachine();
      const job = await claimLaudo(loggedIn ? 'ready' : 'logged_out', loggedIn ? null : SIOPI_LOGIN_MESSAGE);

      // Lista de cartórios pedida pelo site (antes da próxima consulta de laudo).
      const lookup = loggedIn && !job ? await claimCartorioLookup().catch(() => null) : null;

      if (lookup) {
        log(`Buscando cartórios de ${lookup.municipio}/${lookup.uf}.`);
        await lookupCartorios(page, lookup.uf, lookup.municipio);
        lastActivity = Date.now();
        continue;
      }

      // Parado e logado: monta a lista de cartórios do CE, um município por vez.
      const municipio = loggedIn && !job && isActiveMachine() ? await nextPrefetch().catch(() => null) : null;

      if (municipio) {
        const before = Date.now();
        await lookupCartorios(page, PREFETCH_UF, municipio);
        const known = await knownCartorioMunicipios(PREFETCH_UF).catch(() => [] as string[]);

        if (!known.includes(municipio)) {
          prefetchFailed.add(municipio);
        }

        lastActivity = Date.now();
        await sleep(Math.max(2_000, 5_000 - (Date.now() - before)));
        continue;
      }

      if (!job) {
        siopiBusy = false;
        // Mantém a sessão viva recarregando a tela de consulta (só com sessão aberta).
        if (loggedIn && isActiveMachine() && Date.now() - lastActivity > config.keepAliveMs) {
          await page.goto(CONSULTA_URL, { waitUntil: 'domcontentloaded', timeout: STEP_TIMEOUT }).catch(() => undefined);
          lastActivity = Date.now();
        }

        await waitForTurn(config.pollMs);
        continue;
      }

      siopiBusy = true;
      log(`Consultando laudo da matrícula ${job.matricula} (cartório ${job.cartorio}).`);
      const outcome = await consultarLaudo(page, job);
      lastActivity = Date.now();
      await reportLaudo({
        id: job.id,
        status: outcome.status,
        message: outcome.message,
        result: outcome.result,
        screenshotBase64: outcome.screenshot?.toString('base64'),
      });
      log(`Resultado: ${outcome.status} — ${outcome.message}`);
    } catch (error) {
      siopiBusy = false;
      log('Erro no ciclo do SIOPI', error instanceof Error ? error.message : error);
      await sleep(config.pollMs);
    }
  }
}
