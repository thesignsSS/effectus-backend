import type { Locator, Page, Request } from 'playwright';
import type { JobResultStatus, RegistrationData, RobotJob } from './api.js';
import { CAIXA_BASE_URL, CAIXA_CADASTRO_URL } from './caixa-urls.js';
import { findCepCandidates, formatCep, type CepAddress, type CepCandidate } from './cep-correios.js';
import {
  LabelQuery,
  markButton,
  markButtonNear,
  markCheckbox,
  markControls,
  markNextArrow,
  markRadio,
  pickOption,
  simplify,
} from './caixa-form.js';

export interface CadastroResult {
  status: JobResultStatus;
  message: string;
}

/** Sinal de que a página é do CAIXA Aqui logado (rodapé com convênio/operador). */
export async function isLoggedIn(page: Page): Promise<boolean> {
  try {
    const text = await page.locator('body').innerText({ timeout: 5_000 });
    return /C[oó]digo do Conv[eê]nio/i.test(text) && /Identifica[cç][aã]o do Operador/i.test(text);
  } catch {
    return false;
  }
}

/** Ação leve para a sessão não cair por inatividade: abre o menu inicial. */
export async function keepAlive(page: Page): Promise<boolean> {
  await page.goto(CAIXA_BASE_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  return isLoggedIn(page);
}

class SessionLostError extends Error {}

const CPF_CONSULTA: LabelQuery = { label: '^CPF do Cliente$', heading: true };

const POSITIVE_IDENTIFICATION_TITLE = /Identifica[çc][ãa]o Positiva/i;

/** Botão final: "Concluir Cadastro" no cliente novo; pode vir como alterar/atualizar no existente. */
const FINISH_BUTTON = /^(Concluir|Alterar|Atualizar) Cadastro$/i;

/** Perguntas da tela "Identificação Positiva" e de onde vem cada resposta. */
const POSITIVE_IDENTIFICATION_QUESTIONS: Array<{
  key: string;
  query: LabelQuery;
  name: string;
  answer: (data: RegistrationData) => string;
}> = [
  {
    key: 'id-pai',
    query: { label: '^Primeiro Nome do Pai:?$' },
    name: 'primeiro nome do pai',
    answer: (data) => firstName(data['Nome do Pai']),
  },
  {
    key: 'id-mae',
    query: { label: '^Primeiro Nome da M[ãa]e:?$' },
    name: 'primeiro nome da mãe',
    answer: (data) => firstName(data['Nome da Mãe']),
  },
  {
    key: 'id-cnh',
    query: { label: '^N[úu]mero da Carteira Nacional de Habilita[çc][ãa]o:?$' },
    name: 'número da CNH',
    answer: (data) => (data['Número da Carteira Nacional de Habilitação'] ?? '').replace(/\D/g, ''),
  },
  {
    key: 'id-nascimento',
    query: { label: '^Data de Nascimento:?$' },
    name: 'data de nascimento',
    answer: (data) => (data['Data de Nascimento'] ?? '').trim(),
  },
];

function firstName(value: string | undefined): string {
  return (value ?? '').trim().toUpperCase().split(/\s+/)[0] ?? '';
}

/**
 * CPF que a Caixa já conhece abre antes a tela "Identificação Positiva"
 * (ex.: primeiro nome do pai e número da CNH ou da identidade). O robô
 * responde o que sabe com os dados do cadastro, deixa em branco o resto
 * (pergunta nova ou dado vazio) e clica em Consultar: a Caixa costuma liberar
 * assim mesmo (pedido do escritório, 09/12/2026). Só consulta: não grava nada na Caixa.
 * Devolve um resultado quando não dá para seguir; `null` para continuar.
 */
async function passPositiveIdentification(
  page: Page,
  data: RegistrationData,
  dialogs: string[],
): Promise<CadastroResult | null> {
  if (!POSITIVE_IDENTIFICATION_TITLE.test(await bodyText(page)) || (await hasFormField(page))) {
    return null;
  }

  const blank: string[] = [];

  for (const question of POSITIVE_IDENTIFICATION_QUESTIONS) {
    if ((await markControls(page, question.key, question.query)) === 0) {
      continue;
    }

    const answer = question.answer(data);

    if (answer) {
      await page.locator(`[data-robo="${question.key}#0"]`).fill(answer);
    } else {
      blank.push(question.name);
    }
  }

  const unknown = await page
    .locator('input[type=text]:visible:not([data-robo]), input:not([type]):visible:not([data-robo])')
    .count();

  if (unknown > 0) {
    blank.push(unknown === 1 ? 'uma pergunta nova' : `${unknown} perguntas novas`);
  }

  const dialogsBefore = dialogs.length;

  if (!(await markButton(page, 'id-consultar', /^Consultar$/i))) {
    return { status: 'needs_review', message: 'Não encontrei o botão "Consultar" da Identificação Positiva.' };
  }

  await clickAndWait(page, '[data-robo="id-consultar"]');
  await ensureLoggedIn(page);

  if (POSITIVE_IDENTIFICATION_TITLE.test(await bodyText(page)) && !(await hasFormField(page))) {
    const reason = findErrorMessage(dialogs.slice(dialogsBefore));
    return {
      status: 'needs_review',
      message: `A Caixa não aceitou a Identificação Positiva${
        blank.length ? ` (ficou em branco: ${blank.join(', ')})` : ' (dados do cadastro)'
      }${reason ? `: ${reason}` : ''}. Responda no CAIXA Aqui ou confira os dados no site.`,
    };
  }

  return null;
}

/**
 * Cadastra um cliente seguindo as telas do CAIXA Aqui:
 * Cadastro de Clientes → CPF → Consultar → formulário (várias partes) → Concluir Cadastro.
 *
 * Regras de segurança:
 * - CPF que já tem dados na Caixa: completa o que falta e atualiza o que difere;
 *   campo que a Caixa tem e o site não tem fica como está.
 * - Qualquer campo que não conseguiu preencher: não conclui (`needs_review`).
 * - DRY_RUN: preenche e para antes de concluir (e não salva rendas).
 */
export async function registerClient(page: Page, job: RobotJob, dryRun: boolean): Promise<CadastroResult> {
  const dialogs: string[] = [];
  const onDialog = (dialog: { message(): string; type(): string; accept(): Promise<void>; dismiss(): Promise<void> }) => {
    dialogs.push(dialog.message());

    // Pergunta que cancela algo (ex.: atendimento de outro convênio): responde NÃO.
    if (dialog.type() === 'confirm' && /cancelar|excluir|encerrar/i.test(dialog.message())) {
      void dialog.dismiss().catch(() => undefined);
      return;
    }

    void dialog.accept().catch(() => undefined);
  };
  page.on('dialog', onDialog);

  try {
    const result = await runCadastro(page, job, dryRun, dialogs);

    if (!dryRun && result.status === 'failed' && isSpouseLinkError(result.message) && hasSpouse(job.data)) {
      return await relinkSpouse(page, job, dialogs, result.message);
    }

    return result;
  } catch (error) {
    if (error instanceof SessionLostError) {
      return { status: 'session_lost', message: 'A sessão do CAIXA Aqui caiu durante o cadastro.' };
    }

    const message = error instanceof Error ? error.message : String(error);
    return { status: 'needs_review', message: `Erro inesperado do robô: ${message.slice(0, 500)}` };
  } finally {
    page.off('dialog', onDialog);
  }
}

/** Erro do SICLI ao gravar o vínculo com o cônjuge (PROP-614). */
export function isSpouseLinkError(message: string): boolean {
  return /VINCULO/i.test(message) && /CLITBF14|ERRO NA ALTERA/i.test(message);
}

function hasSpouse(data: Record<string, string>): boolean {
  return Boolean(data['CPF do Cônjuge']) && /^(CASAD|UNI[AÃ]O)/i.test(data['Estado Civil'] ?? '');
}

/**
 * Procedimento do escritório para o erro de vínculo do SICLI (PROP-614):
 * desvincula o cônjuge (deixa como solteiro) e conclui; depois coloca o cônjuge
 * de novo e conclui. Nas duas voltas, comprovante com menos de 60 dias não para
 * o robô (foi ele mesmo que acabou de gravar).
 */
async function relinkSpouse(page: Page, job: RobotJob, dialogs: string[], firstError: string): Promise<CadastroResult> {
  const intro = `O CAIXA Aqui recusou o vínculo com o cônjuge (${firstError.replace(/^\[|\]$/g, '').trim()}).`;
  console.log(`[${new Date().toLocaleString('pt-BR')}]   erro de vínculo do cônjuge: concluindo como solteiro e depois com o cônjuge`);
  const single = Object.fromEntries(Object.entries(job.data).filter(([key]) => !/C[ôo]njuge/i.test(key)));
  single['Estado Civil'] = 'SOLTEIRO (A)';

  const alone = await runCadastro(page, { ...job, data: single }, false, dialogs, undefined, true);

  if (alone.status !== 'completed') {
    return {
      status: alone.status === 'session_lost' ? 'session_lost' : 'needs_review',
      message: `${intro} Tentei desvincular o cônjuge e concluir como solteiro, mas não deu: ${alone.message}`,
    };
  }

  const together = await runCadastro(page, job, false, dialogs, undefined, true);

  if (together.status === 'completed') {
    return {
      status: 'completed',
      message:
        `${intro} Desvinculei o cônjuge, deixei como solteiro e concluí; depois coloquei o cônjuge de novo e concluí. ${together.message}`,
    };
  }

  return {
    status: together.status === 'session_lost' ? 'session_lost' : 'needs_review',
    message:
      `${intro} Desvinculei o cônjuge e concluí como solteiro, mas ao colocar o cônjuge de novo: ${together.message} ` +
      'ATENÇÃO: o cadastro está como SOLTEIRO no CAIXA Aqui. Confira e coloque o cônjuge.',
  };
}

async function runCadastro(
  page: Page,
  job: RobotJob,
  dryRun: boolean,
  dialogs: string[],
  /**
   * Cadastro com comprovante de menos de 60 dias (regra do escritório): não altera
   * nada, só põe a agência da Effectus e conclui. O texto é o comprovante achado.
   */
  keepOnly?: string,
  /** Voltas do procedimento do vínculo do cônjuge: comprovante recente não para o robô. */
  relinkRetry = false,
): Promise<CadastroResult> {
  const data = job.data;
  const cpf = (data['CPF do Cliente'] || job.clientCpf).replace(/\D/g, '');

  await openCadastroScreen(page);

  // 1. Consulta do CPF
  // Na tela de consulta "CPF do Cliente" é a faixa azul acima do campo.
  if ((await markControls(page, 'cpf-consulta', CPF_CONSULTA)) === 0) {
    return { status: 'needs_review', message: 'Não encontrei o campo "CPF do Cliente" na tela de cadastro.' };
  }

  await page.locator('[data-robo="cpf-consulta#0"]').fill(cpf);
  await clickAndWait(page, (await markButtonNear(page, 'cpf-consulta#0', /^Consultar$/i))
    ? '[data-robo="cpf-consulta#0-botao"]'
    : 'text=Consultar');
  await ensureLoggedIn(page);

  const afterConsult = await bodyText(page);
  const blocked = findBlockedMessage(afterConsult, dialogs);

  if (blocked) {
    return { status: 'blocked', message: blocked };
  }

  const identification = await passPositiveIdentification(page, data, dialogs);

  if (identification) {
    return identification;
  }

  const error = findErrorMessage(dialogs);

  if (error && !(await hasFormField(page))) {
    return { status: 'failed', message: `O CAIXA Aqui recusou o CPF: ${error}` };
  }

  if (!(await hasFormField(page))) {
    return { status: 'needs_review', message: 'Depois de consultar o CPF a tela não mostrou o formulário de cadastro.' };
  }

  // Formulário que já vem com dados (a Caixa conhece o CPF, mas o cadastro
  // está incompleto): o robô completa o que falta e atualiza o que difere.
  // Campo que a Caixa tem e o site não tem fica como está.
  // "Este cliente já está sendo atendido por outro convênio. Deseja cancelar...?"
  // O robô não responde (SIM cancelaria o atendimento do outro convênio): devolve
  // bloqueado e o servidor manda a carta de cancelamento para a agência.
  if (await servedByOtherAgreement(page, dialogs)) {
    return { status: 'blocked', message: OTHER_AGREEMENT_MESSAGE };
  }

  const prefilled = await looksAlreadyRegistered(page);
  const prefilledNote = prefilled ? ' O CPF já tinha dados no CAIXA Aqui: o robô completou e atualizou.' : '';
  const prefilledInfo = prefilled ? ' O CPF já tinha dados no CAIXA Aqui.' : '';

  // 2. Preenche cada parte do formulário até aparecer "Concluir Cadastro"
  const filler = new Filler(page, data, dialogs);
  filler.prefilled = prefilled;
  filler.keepOnly = keepOnly;
  filler.relinkRetry = relinkRetry;

  for (let part = 0; part < 8; part += 1) {
    console.log(`[${new Date().toLocaleString('pt-BR')}]   preenchendo a parte ${part + 1} do formulário`);
    await filler.fillVisibleFields(dryRun);

    // Comprovante de residência ou de renda com menos de 60 dias (regra do escritório):
    // nada é alterado; só a agência vira a da Effectus e o cadastro é concluído. Achou
    // depois da 1ª parte (a renda): abre o cadastro de novo, para não salvar o que já
    // tinha sido preenchido nas partes anteriores.
    if (filler.keptAsIs && filler.recentProof && !filler.keepOnly) {
      if (part > 0) {
        return runCadastro(page, job, dryRun, dialogs, filler.keptAsIs);
      }

      filler.keepOnly = filler.keptAsIs;
      await filler.fillVisibleFields(dryRun);
    }

    // Já cadastrado e sem data de comprovante legível: o escritório quer o cadastro como está.
    if (filler.keptAsIs && !filler.keepOnly) {
      return {
        status: 'needs_review',
        message:
          `O CPF já tem cadastro preenchido no CAIXA Aqui com ${filler.keptAsIs}. ` +
          (part === 0
            ? 'Deixei o cadastro como está: não alterei nada e não cliquei em "Concluir Cadastro".'
            : 'Parei sem mexer na renda e sem clicar em "Concluir Cadastro": o cadastro não foi concluído.') +
          ' Confira o cadastro no CAIXA Aqui.',
      };
    }

    if (await markButton(page, 'concluir', FINISH_BUTTON)) {
      break;
    }

    if (!(await markNextArrow(page))) {
      filler.problem('Não encontrei a seta ">" para a próxima parte do formulário nem o botão "Concluir Cadastro".');
      filler.formIncomplete = true;
      break;
    }

    const before = await bodyText(page);
    const dialogsBefore = dialogs.length;
    await clickAndWait(page, '[data-robo="proxima-parte"]');
    await ensureLoggedIn(page);

    // A Caixa não deixou avançar (falta algo nesta parte): para em vez de repetir a mesma tela.
    // CEP que a Caixa não achou já tem o motivo certo; o "Digite um CEP válido" da seta só confunde.
    if (filler.cepNotFound || filler.stopped) {
      break;
    }

    if ((await bodyText(page)) === before) {
      const reason = dialogs.slice(dialogsBefore).join(' / ');
      filler.problem(
        `cliquei na seta ">", mas o CAIXA Aqui não avançou${reason ? `: ${reason}` : ''}`,
      );
      filler.formIncomplete = true;
      break;
    }
  }

  if (filler.keepOnly) {
    if (!filler.agencySeen && !filler.formIncomplete) {
      filler.problem('não encontrei o campo "Código e Nome da Agência"');
    }
  } else {
    filler.checkRequiredWereFilled();
  }

  const keptIntro = filler.keepOnly
    ? `Este cliente já tem cadastro no CAIXA Aqui com ${filler.keepOnly}: ` +
      (filler.incomesChanged
        ? `mantive o endereço e os outros dados porque o cadastro está com menos de 60 dias. ${filler.incomesInfo} `
        : filler.incomesAdded > 0
        ? `mantive o que já estava lá porque o cadastro está com menos de 60 dias. ${filler.incomesInfo} `
        : `${filler.streetTypeInfo ? 'mantive o que já estava lá' : 'não fiz nenhuma alteração'} porque o cadastro está com menos de 60 dias. ${filler.incomesInfo ? `${filler.incomesInfo} ` : ''}`) +
      (filler.streetTypeInfo ? `${filler.streetTypeInfo} ` : '')
    : '';

  if (filler.problems.length > 0) {
    return {
      status: 'needs_review',
      message: `${keptIntro}Não concluí o cadastro porque: ${filler.problems.join(' | ')}${prefilledInfo}${filler.notesText()}`,
    };
  }

  if (dryRun) {
    return {
      status: 'needs_review',
      message: `Modo teste (DRY_RUN): formulário preenchido e NÃO concluído. Confira o print e a tela do robô.${prefilledInfo}${filler.notesText()}`,
    };
  }

  if (!(await markButton(page, 'concluir', FINISH_BUTTON))) {
    return { status: 'needs_review', message: 'Formulário preenchido, mas o botão "Concluir Cadastro" não apareceu.' };
  }

  const dialogsBefore = dialogs.length;
  await clickAndWait(page, '[data-robo="concluir"]');
  await ensureLoggedIn(page);

  const finalText = await bodyText(page);
  const newDialogs = dialogs.slice(dialogsBefore);
  const finalBlocked = findBlockedMessage(finalText, newDialogs);

  if (finalBlocked) {
    return { status: 'blocked', message: finalBlocked };
  }

  // O CAIXA Aqui real não mostra "sucesso": abre o formulário para imprimir, com o protocolo.
  const protocol = finalText.match(/Protocolo\s*(\d{5,})/i);
  const success = findLine(finalText, /sucesso|cadastrad[oa] com|conclu[ií]d[oa]|realizad[oa]/i) ??
    newDialogs.find((message) => /sucesso|conclu[ií]d|realizad/i.test(message)) ??
    (protocol && /Imprimir Formul[aá]rio/i.test(finalText) ? `Cadastro concluído no CAIXA Aqui. Protocolo ${protocol[1]}.` : undefined);

  if (success && filler.keepOnly) {
    const agency = filler.agencyChanged
      ? `${filler.incomesAdded > 0 || filler.incomesChanged || filler.streetTypeInfo ? 'Alterei' : 'Só alterei'} a agência para a nossa, ${filler.agencyLabel()}.`
      : `A agência já era a nossa, ${filler.agencyLabel()}.`;
    return {
      status: 'already_registered',
      message: `${keptIntro}${agency} ${success.trim()} Por favor, confira o cadastro para ver se está tudo correto.`,
    };
  }

  if (success) {
    return { status: 'completed', message: `${success.trim()}${prefilledNote}${filler.notesText()}` };
  }

  const failure = findErrorMessage(newDialogs) ?? findLine(finalText, /erro|inv[aá]lid|obrigat[oó]ri|n[aã]o foi poss[ií]vel/i);

  if (failure) {
    return { status: 'failed', message: failure.trim() };
  }

  return {
    status: 'needs_review',
    message: 'Cliquei em "Concluir Cadastro", mas não reconheci a mensagem da tela. Confira o print.',
  };
}

async function openCadastroScreen(page: Page): Promise<void> {
  await page.goto(CAIXA_CADASTRO_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await ensureLoggedIn(page);

  if ((await markControls(page, 'cpf-consulta', CPF_CONSULTA)) > 0) {
    return;
  }

  // O endereço direto não abriu a tela: segue pelos menus, como o operador faz.
  await page.goto(CAIXA_BASE_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await ensureLoggedIn(page);

  for (const item of ['Serviços ao Cliente', 'Negócios', 'Cadastro de Clientes']) {
    await clickAndWait(page, `text="${item}"`);
    await ensureLoggedIn(page);
  }
}

async function ensureLoggedIn(page: Page): Promise<void> {
  if (!(await isLoggedIn(page))) {
    throw new SessionLostError();
  }
}

async function clickAndWait(page: Page, selector: string): Promise<void> {
  // Se o clique abre outra página, espera a navegação começar (até 3 s) antes de seguir.
  const navigation = page
    .waitForEvent('framenavigated', { predicate: (frame) => frame === page.mainFrame(), timeout: 3_000 })
    .catch(() => null);
  await page.locator(selector).first().click({ timeout: 15_000 });
  await navigation;
  await settle(page);
}

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded', { timeout: 60_000 }).catch(() => undefined);
  // As páginas do CAIXA Aqui quase nunca ficam "quietas" na rede: esperar por
  // isso custava 15 s em cada lista. Espera no máximo 2 s; listas dependentes
  // (cidade, agência) já esperam as opções aparecerem em select().
  await page.waitForLoadState('networkidle', { timeout: 2_000 }).catch(() => undefined);
  await page.waitForTimeout(300);
}

async function bodyText(page: Page): Promise<string> {
  return page.locator('body').innerText({ timeout: 10_000 }).catch(() => '');
}

function findLine(text: string, regex: RegExp): string | undefined {
  return text
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 3 && line.length < 400 && regex.test(line));
}

/** Texto que o servidor reconhece para mandar a carta de cancelamento à agência. */
export const OTHER_AGREEMENT_MESSAGE =
  'Cliente já está sendo atendido por outro convênio no CAIXA Aqui. É preciso a carta de cancelamento para a agência liberar o cadastro.';

const OTHER_AGREEMENT = /atendid[oa] por outro conv[eê]nio/i;

/** O aviso aparece numa janela da própria página ao abrir o formulário: confere duas vezes (0,5 s). */
async function servedByOtherAgreement(page: Page, dialogs: string[]): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (dialogs.some((message) => OTHER_AGREEMENT.test(message)) || OTHER_AGREEMENT.test(await bodyText(page))) {
      return true;
    }

    await page.waitForTimeout(500);
  }

  return false;
}

function findBlockedMessage(text: string, dialogs: string[]): string | undefined {
  const regex = /bloquead|impedid|impedimento|restri[cç][aã]o cadastral|suspens/i;
  return dialogs.find((message) => regex.test(message)) ?? findLine(text, regex);
}

function findErrorMessage(dialogs: string[]): string | undefined {
  return dialogs.find((message) => /erro|inv[aá]lid|n[aã]o|obrigat/i.test(message));
}

async function hasFormField(page: Page): Promise<boolean> {
  return (await markControls(page, 'nome-completo', { label: '^Nome do Cliente \\(Completo' })) > 0;
}

/**
 * Cliente novo: o formulário abre vazio (no máximo com o nome vindo da Receita).
 * Cliente já cadastrado: vem com filiação, escolaridade, endereço etc.
 */
async function looksAlreadyRegistered(page: Page): Promise<boolean> {
  const probes: Array<[string, LabelQuery]> = [
    ['probe-mae', { label: '^Nome da M[ãa]e$' }],
    ['probe-instrucao', { label: '^Grau de Instru[çc][ãa]o$' }],
    ['probe-civil', { label: '^Estado Civil$' }],
    ['probe-cep', { label: '^CEP$' }],
    ['probe-pis', { label: '^PIS/NIS$' }],
    ['probe-numero', { label: '^N[úu]mero$' }],
  ];
  let filled = 0;

  for (const [key, query] of probes) {
    if ((await markControls(page, key, query)) === 0) {
      continue;
    }

    const value = await page
      .locator(`[data-robo="${key}#0"]`)
      .evaluate((element) => {
        if (element instanceof HTMLSelectElement) {
          return element.selectedIndex > 0 ? element.value : '';
        }

        return (element as HTMLInputElement).value;
      })
      .catch(() => '');

    if (value.trim()) {
      filled += 1;
    }
  }

  return filled >= 3;
}

/** Preenche os campos que estiverem na parte atual do formulário. */
type CepFinder = (address: CepAddress) => Promise<CepCandidate[]>;
let cepFinder: CepFinder = (address) => findCepCandidates(address);

/** Só para o teste simulado: troca a busca nos Correios por uma resposta fixa. */
export function setCepFinderForTests(finder: CepFinder): void {
  cepFinder = finder;
}

const CEP_NOT_FOUND = /CEP n[ãa]o localizado/i;

class Filler {
  readonly problems: string[] = [];
  /** Escolhas que o robô fez sozinho pelas regras do escritório (vão na mensagem). */
  readonly notes: string[] = [];
  private readonly done = new Set<string>();
  /** O CPF já tinha dados no CAIXA Aqui (vale a regra dos 60 dias dos comprovantes). */
  prefilled = false;
  /** Comprovante já cadastrado com menos de 60 dias: o robô para sem mexer e avisa o admin. */
  keptAsIs?: string;
  /** keptAsIs veio de um comprovante (residência ou renda) com menos de 60 dias. */
  recentProof = false;
  /** Modo "não altera nada": só a agência (regra do escritório para cadastro recente). */
  keepOnly?: string;
  /**
   * Volta do procedimento do vínculo do cônjuge: o comprovante recente pode ser o que o
   * próprio robô acabou de gravar; não para e não mexe na renda que já está lá.
   */
  relinkRetry = false;
  /** No modo keepOnly: a agência apareceu na tela / foi trocada para a da Effectus. */
  agencySeen = false;
  agencyChanged = false;
  /** No modo keepOnly: tipo de logradouro que estava vazio e o robô escolheu (sem ele a Caixa não avança). */
  streetTypeInfo = '';
  /** No modo keepOnly: o que aconteceu com as rendas da proposta que tem mais de uma (vai na mensagem). */
  incomesInfo = '';
  incomesAdded = 0;
  /** No modo keepOnly: corrigiu ou excluiu alguma renda. */
  incomesChanged = false;
  /** No modo keepOnly: alguma renda formal da proposta está na Caixa (só então a informal pode sair). */
  private formalConfirmed = false;
  /** Fontes pagadoras já corrigidas nesta passada. */
  private correctedSources: string[] = [];
  /** O CPF já tinha renda informal no CAIXA Aqui: fica como está e o cadastro é concluído com ela. */
  keptInformal = false;
  /** A Caixa mostrou comprovante com mais de 60 dias: dá para trocar as rendas antigas. */
  private oldRegistration = false;
  /** A Caixa não achou o CEP e nenhum CEP dos Correios para o endereço serviu. */
  cepNotFound = false;
  /** Parou de propósito por uma regra da Caixa (ex.: comprovante de renda vencido). */
  stopped = false;
  /**
   * A Caixa não deixou passar de uma parte do formulário: as partes seguintes
   * (ex.: a agência, na última) nem apareceram na tela.
   */
  formIncomplete = false;

  constructor(
    private readonly page: Page,
    private readonly data: RegistrationData,
    /** Mensagens (alert) que a Caixa mostrou; o robô aceita todas. */
    private readonly dialogs: string[] = [],
  ) {}

  note(message: string): void {
    if (!this.notes.includes(message)) {
      this.notes.push(message);
    }
  }

  notesText(): string {
    return this.notes.length > 0 ? ` Atenção: ${this.notes.join('; ')}.` : '';
  }

  problem(message: string): void {
    if (!this.problems.includes(message)) {
      this.problems.push(message);
    }
  }

  private value(field: string): string {
    return (this.data[field] ?? '').trim();
  }

  async fillVisibleFields(dryRun: boolean): Promise<void> {
    const d = (field: string) => this.value(field);

    // Cadastro que já existia: comprovante de residência ou de renda com menos de 60 dias
    // fica como está; com mais de 60 dias, atualiza o endereço e troca a renda.
    if (this.keepOnly) {
      await this.emptyStreetType();
      await this.correctFormalIncomes(dryRun);
      if (this.stopped) return;
      await this.addMissingFormalIncomes(dryRun);
      if (this.stopped) return;
      await this.handleLeftoverInformal();
      await this.agencyOnly();
      return;
    }

    if (this.prefilled) {
      if (await this.keepRecentRegistration()) {
        return;
      }
      await this.handleLeftoverInformal();
    }

    // ---- Dados Cadastrais ----
    await this.text('Nome do Cliente Completo', { label: '^Nome do Cliente \\(Completo' });
    await this.purposes();
    await this.text('Nome do Cliente Reduzido', { label: '^Nome do Cliente \\(Formato Reduzido' });
    await this.text('Data de Nascimento', { label: '^Data de Nascimento$' });
    await this.select('Sexo', { label: '^Sexo:?$' });
    await this.select('Nacionalidade', { label: '^Nacionalidade$' });
    await this.select('Naturalidade UF', { label: '^Naturalidade$' }, 0);
    await this.select('Naturalidade Município', { label: '^Naturalidade$' }, 1);
    if (d('Nome do Pai').trim()) {
      await this.text('Nome do Pai', { label: '^Nome do Pai$' }, 0, false);
    } else {
      // Documento sem o nome do pai (regra do escritório): "NC". Só em campo vazio:
      // pai que a Caixa já tem fica como está.
      this.data['Nome do Pai'] = 'NC';

      try {
        await this.text('Nome do Pai', { label: '^Nome do Pai$' }, 0, false, true);
      } finally {
        this.data['Nome do Pai'] = '';
      }
    }
    await this.text('Nome da Mãe', { label: '^Nome da M[ãa]e$' });
    await this.select('Grau de Instrução', { label: '^Grau de Instru[çc][ãa]o$' });
    await this.text('PIS/NIS', { label: '^PIS/NIS$' }, 0, false);
    // RG: a Caixa não tem "RG" na lista; é "DOCUMENTO DE IDENTIFICAÇÃO" com o
    // subtipo "CARTEIRA DE IDENTIDADE" (print do escritório, PROP-586).
    // Estrangeiro (RNE/CRNM): "DOCUMENTO DE IDENTIFICAÇÃO" + "CARTEIRA DE IDENTIDADE
    // ESTRANGEIRA", órgão Polícia Federal e UF em branco (print do escritório, PROP-588).
    const foreignId = isForeignIdentityCard(d('Tipo de Documento de Identificação'));

    if (foreignId) {
      this.data['Tipo de Documento de Identificação'] = 'DOCUMENTO DE IDENTIFICAÇÃO';
      this.data['Subtipo do Documento'] = 'CARTEIRA DE IDENTIDADE ESTRANGEIRA';
      this.data['Órgão Emissor'] = 'POLÍCIA FEDERAL';
    } else if (isIdentityCard(d('Tipo de Documento de Identificação'))) {
      this.data['Tipo de Documento de Identificação'] = 'DOCUMENTO DE IDENTIFICAÇÃO';
      this.data['Subtipo do Documento'] ||= 'CARTEIRA DE IDENTIDADE';
    }

    await this.select('Tipo de Documento de Identificação', { label: '^Tipo de Documento de Identifica' });

    if (d('Subtipo do Documento')) {
      // O subtipo aparece depois de escolher o tipo.
      await this.page
        .getByText(/Subtipo do Documento/i)
        .first()
        .waitFor({ state: 'visible', timeout: 5_000 })
        .catch(() => undefined);
      await this.select('Subtipo do Documento', { label: '^Subtipo do Documento$' });
    }

    await this.text('Número da Carteira Nacional de Habilitação', {
      label: '^N[úu]mero d[ao] (Carteira|Documento|RG|Registro|Identidade)',
    });
    // CNH é emitida pelo órgão de trânsito: se a leitura trouxe outro órgão, usa o de trânsito.
    // RG com órgão que não está na lista (ex.: PEFOCE, IGP, SSP/CE): usa a Secretaria de
    // Segurança Pública (PROP-586).
    if (
      /CNH|HABILITA/i.test(d('Tipo de Documento de Identificação')) &&
      !/TR[AÂ]NSITO|DETRAN/i.test(d('Órgão Emissor'))
    ) {
      // Ex.: leitura trouxe "POLICIA FEDERAL" numa CNH (PROP-580): não aceita, vai para o de trânsito.
      this.data['Órgão Emissor'] = 'DETRAN';
    }

    await this.select('Órgão Emissor', { label: '^[ÓO]rg[ãa]o Emissor$' }, 0, (options) =>
      /CNH|HABILITA/i.test(d('Tipo de Documento de Identificação'))
        ? options.find((option) => /TR[AÂ]NSITO|DETRAN/i.test(option.text))
        : /DOCUMENTO DE IDENTIFICA/i.test(d('Tipo de Documento de Identificação'))
          ? options.find((option) => /SEGURAN[ÇC]A P[ÚU]BLICA|^SSP\b/i.test(option.text))
          : undefined,
    );
    if (!foreignId) {
      await this.select('UF do Documento', { label: '^UF$', after: '^[ÓO]rg[ãa]o Emissor$' });
    }
    await this.text('Data da 1ª Habilitação', { label: '^Data 1[ªa°o]? ?Habilita' }, 0, false);
    await this.text('Data de Emissão', { label: '^Data de Emiss[ãa]o$' });
    await this.text('Data Fim Validade', { label: '^Data Fim Validade$' }, 0, false);
    await this.select('Estado Civil', { label: '^Estado Civil$' });
    await this.select('Tipo de Ocupação', { label: '^Tipo de Ocupa[çc][ãa]o$' });
    // Regra do escritório: se a ocupação não existir na lista, qualquer uma serve para seguir.
    await this.select('Ocupação', { label: '^Ocupa[çc][ãa]o$', after: '^Tipo de Ocupa[çc][ãa]o$' }, 0, anyOccupation);

    // ---- Dados do Cônjuge ----
    // Só casado/união estável tem cônjuge (divorciado pode vir com o CPF do ex lido da certidão).
    if (d('CPF do Cônjuge') && /^(CASAD|UNI[AÃ]O)/i.test(d('Estado Civil'))) {
      await this.textWithConsult('CPF do Cônjuge', { label: '^CPF$', after: '^Dados do C[ôo]njuge$' });
    }

    // ---- Endereço ----
    await this.textWithConsult('CEP', { label: '^CEP$' });
    await this.streetType();
    await this.text('Endereço', { label: '^Endere[çc]o$', after: '^CEP$' }, 1, true, true);
    if (isWithoutNumber(d('Número'))) {
      // O campo da Caixa só aceita dígitos e pode ficar em branco (PROP-600).
      this.done.add('Número');
      this.note('endereço sem número: deixei "Número" em branco');
    } else {
      await this.text('Número', { label: '^N[úu]mero$', after: '^CEP$' });
    }
    await this.text('Complemento', { label: '^Complemento$' }, 0, false);
    await this.text('Bairro', { label: '^Bairro$' }, 0, true, true);
    await this.select('Tipo de Imóvel', { label: '^Tipo de Im[óo]vel$' });
    await this.select('Ocupação do Imóvel', { label: '^Ocupa[çc][ãa]o do Im[óo]vel$' });
    await this.text('Mês do Comprovante de Residência', { label: '^Comprovante Resid' }, 0);
    await this.text('Ano do Comprovante de Residência', { label: '^Comprovante Resid' }, 1);

    // ---- Telefone e e-mail ----
    await this.text('Telefone Celular DDD', { label: '^Telefone Celular$' }, 0);
    await this.text('Telefone Celular Número', { label: '^Telefone Celular$' }, 1);
    await this.text('E-mail', { label: '^E-?mail$', heading: true });

    // ---- Renda ----
    // Sem renda também passa pela Renda Formal: a Caixa precisa de "Sem Renda" na lista.
    if (d('Renda Bruta') || d('Renda Líquida') || isWithoutIncome(d('Característica da Renda'))) {
      await this.formalIncome(dryRun);
    }

    if (d('Renda Informal Líquida Mensal')) {
      await this.informalIncome(dryRun);
    }

    // ---- Dependentes e despesas ----
    await this.text('Número de Dependentes', { label: '^N[úu]mero de Dependentes$' });
    await this.text('Despesa Mensal com Aluguel', { label: '^Aluguel$' });
    await this.text('Despesa Mensal com Condomínio', { label: '^Condom[íi]nio$' });
    await this.text('Despesa Mensal com Pensão Alimentícia', { label: '^Pens[ãa]o Aliment' });

    // ---- Agência de relacionamento ----
    await this.select('Agência de Relacionamento UF', { label: '^UF$', after: '^Ag[êe]ncia de Relacionamento' });
    await this.select('Agência de Relacionamento Município', {
      label: '^Munic[íi]pio$',
      after: '^Ag[êe]ncia de Relacionamento',
    });
    await this.select('Código e Nome da Agência', { label: '^C[óo]digo e Nome das? Ag[êe]ncias?$' });
  }

  /** "Papicu 4551": o nome da agência que a tela mostra, ou o código pedido. */
  agencyLabel(): string {
    return this.agencyShown || `agência ${this.value('Código e Nome da Agência')}`;
  }

  private agencyShown = '';

  /**
   * Modo keepOnly: confere a agência de relacionamento e, se não for a da Effectus,
   * troca (UF, município e agência). Nenhum outro campo é mexido.
   */
  private async agencyOnly(): Promise<void> {
    if (this.agencySeen) return;
    const query = { label: '^C[óo]digo e Nome das? Ag[êe]ncias?$' };
    if ((await markControls(this.page, 'agencia-atual', query)) === 0) return;
    this.agencySeen = true;

    const code = this.value('Código e Nome da Agência').replace(/\D/g, '');
    const current = await this.page
      .locator('[data-robo="agencia-atual#0"]')
      .evaluate((element) =>
        element instanceof HTMLSelectElement ? element.options[element.selectedIndex]?.text ?? '' : '',
      )
      .catch(() => '');

    if (code && current.replace(/\D/g, '').includes(code)) {
      this.agencyShown = current.replace(/\s+/g, ' ').trim();
      return;
    }

    await this.select('Agência de Relacionamento UF', { label: '^UF$', after: '^Ag[êe]ncia de Relacionamento' });
    await this.select('Agência de Relacionamento Município', {
      label: '^Munic[íi]pio$',
      after: '^Ag[êe]ncia de Relacionamento',
    });
    await this.select('Código e Nome da Agência', query);
    this.agencyChanged = true;
    // Depois de escolher, a lista é marcada com a chave do campo: lê a opção escolhida por ela.
    this.agencyShown = (
      await this.page
        .locator('[data-robo^="campo-CODIGO-E-NOME-DA-AGENCIA#"], [data-robo="agencia-atual#0"]')
        .first()
        .evaluate((element) =>
          element instanceof HTMLSelectElement ? element.options[element.selectedIndex]?.text ?? '' : '',
        )
        .catch(() => '')
    )
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** Campos obrigatórios que nenhuma parte do formulário recebeu. */
  checkRequiredWereFilled(): void {
    const missing = requiredMissingOnScreen((field) => this.value(field), this.done, {
      stoppedEarly: this.cepNotFound || this.stopped || this.formIncomplete,
    });

    for (const field of missing) {
      this.problem(`não encontrei na tela o campo "${field}"`);
    }
  }

  private async text(
    field: string,
    query: LabelQuery,
    index = 0,
    requiredWhenPresent = true,
    onlyIfEmpty = false,
  ): Promise<void> {
    const started = Date.now();

    try {
      await this.textNow(field, query, index, requiredWhenPresent, onlyIfEmpty);
    } finally {
      logIfSlow(field, started);
    }
  }

  private async textNow(
    field: string,
    query: LabelQuery,
    index: number,
    requiredWhenPresent: boolean,
    onlyIfEmpty: boolean,
  ): Promise<void> {
    // Campos em reais da Caixa leem o que se digita como centavos ("4000" vira 40,00):
    // manda sempre com os centavos ("4000,00").
    // Nomes: a Caixa recusa minúsculas/acentos ("Nome inválido", PROP-586).
    const value = MONEY_FIELDS.has(field)
      ? toMoney(this.value(field))
      : NAME_FIELDS.has(field)
        ? toCaixaName(this.value(field))
        : this.value(field);

    if (this.done.has(field) || !value) {
      return;
    }

    const key = `campo-${simplify(field).replace(/[^A-Z0-9]+/g, '-')}`;
    // Linha com mais de um campo e o primeiro escondido: usa o visível.
    index = await this.visibleIndex(key, query, index);
    const found = await this.read(key, query, index, (element) => ({
      disabled: (element as HTMLInputElement).disabled || (element as HTMLInputElement).readOnly,
      current: (element as HTMLInputElement).value ?? '',
      isSelect: element instanceof HTMLSelectElement,
    }));

    if (!found) {
      return; // campo não está nesta parte do formulário
    }

    const { locator, result: state } = found;

    if (state.isSelect) {
      return this.selectNow(field, query, index);
    }

    if (state.disabled || (onlyIfEmpty && state.current.trim())) {
      this.done.add(field);
      return;
    }

    // Campo escondido (ex.: CPF do Cônjuge, que a Caixa só mostra para alguns
    // estados civis): espera até 3 s e, se continuar escondido, avisa em vez de travar.
    let visible = await locator.isVisible().catch(() => false);

    for (let attempt = 0; !visible && attempt < 6; attempt += 1) {
      await this.page.waitForTimeout(500);
      visible = await locator.isVisible().catch(() => false);
    }

    if (!visible) {
      if (requiredWhenPresent) {
        this.problem(
          `o campo "${field}" está escondido na tela do CAIXA Aqui` +
            (field === 'CPF do Cônjuge' ? ` (confira o Estado Civil: "${this.value('Estado Civil')}")` : ''),
        );
      }

      return;
    }

    const reloaded = await this.typeAndLeave(locator, value);

    if (!reloaded) {
      const typed = await locator.inputValue({ timeout: 5_000 }).catch(() => value);

      if (onlyDigits(typed) !== onlyDigits(value) && simplify(typed) !== simplify(value)) {
        // Campos com máscara: tenta só os dígitos.
        await this.typeAndLeave(locator, onlyDigits(value) || value);
      }
    }

    const finalValue =
      (await this.read(key, query, index, (element) => (element as HTMLInputElement).value ?? ''))?.result ??
      value;

    if (!finalValue.trim() && requiredWhenPresent) {
      this.problem(`o campo "${field}" não aceitou o valor "${value}"`);
      return;
    }

    this.done.add(field);
  }

  /**
   * CEP geral da cidade (ex.: 62910000, Palhano-CE, PROP-600): a Caixa não escolhe o
   * tipo de logradouro e não deixa sair da parte 1 sem ele. Escolhe pelo começo do
   * endereço ("SITIO SAO JOSE" → SÍTIO); sem tipo no endereço, SÍTIO na zona rural e
   * RUA no resto.
   */
  private async streetType(): Promise<void> {
    const query: LabelQuery = { label: '^Endere[çc]o$', after: '^CEP$' };
    const found = await this.read('campo-TIPO-DE-LOGRADOURO', query, 0, (element) =>
      element instanceof HTMLSelectElement
        ? { value: element.value, options: Array.from(element.options).map((option) => option.text.trim()).filter(Boolean) }
        : null,
    );

    if (!found?.result || found.result.value.trim()) {
      return; // a Caixa já escolheu pelo CEP (ou o campo não está nesta parte)
    }

    const street = this.value('Endereço');
    // A leitura às vezes separa o tipo ("TR") do nome ("DAS FLORES"): junta de novo (PROP-603).
    const typed = this.value('Tipo de Logradouro');
    const startsWithType = (text: string) => text.toUpperCase().startsWith(`${typed.toUpperCase()} `);
    const full = typed && !startsWithType(street) ? `${typed} ${street}` : street;
    const { type, name } = splitStreetType(full, this.value('Bairro'), found.result.options);

    if (!type) {
      return;
    }

    this.data['Tipo de Logradouro'] = type;
    if (name && name !== street) {
      this.data['Endereço'] = name;
    }

    await this.select('Tipo de Logradouro', query, 0);

    if (this.done.has('Tipo de Logradouro')) {
      this.note(`o CEP não trouxe a rua: escolhi "${type}" no tipo de logradouro`);
    }
  }

  /**
   * Cadastro recente (nada é alterado) com o tipo de logradouro vazio na Caixa: ela não
   * deixa sair da parte 1 sem ele. Escolhe só o tipo, sem mexer no resto do endereço, e só
   * com fonte: o começo da rua que já está na Caixa ou o tipo da proposta quando o CEP e a
   * rua são os mesmos. Sem fonte não chuta: a seta não avança e o operador confere.
   */
  private async emptyStreetType(): Promise<void> {
    const query: LabelQuery = { label: '^Endere[çc]o$', after: '^CEP$' };
    const found = await this.read('campo-TIPO-DE-LOGRADOURO', query, 0, (element) =>
      element instanceof HTMLSelectElement
        ? { value: element.value, options: Array.from(element.options).map((option) => option.text.trim()).filter(Boolean) }
        : null,
    );

    if (!found?.result || found.result.value.trim()) {
      return;
    }

    const inputValue = (element: Element) => (element as HTMLInputElement).value ?? '';
    const street = (await this.read('rua-existente', query, 1, inputValue))?.result ?? '';
    const cep = (await this.read('cep-existente', { label: '^CEP$' }, 0, inputValue))?.result ?? '';
    const type = streetTypeForExisting(
      { street, cep },
      { street: this.value('Endereço'), cep: this.value('CEP'), type: this.value('Tipo de Logradouro') },
      found.result.options,
    );

    if (!type) {
      return;
    }

    this.data['Tipo de Logradouro'] = type;
    await this.select('Tipo de Logradouro', query, 0);

    if (this.done.has('Tipo de Logradouro')) {
      this.streetTypeInfo = `O tipo de logradouro estava vazio e a Caixa não avança sem ele: escolhi "${type}".`;
    }
  }

  private async textWithConsult(field: string, query: LabelQuery): Promise<void> {
    const wasDone = this.done.has(field);
    await this.text(field, query);

    if (wasDone || !this.done.has(field)) {
      return;
    }

    const messages = await this.consult(field);

    if (field === 'CEP' && messages.some((message) => CEP_NOT_FOUND.test(message))) {
      await this.cepNotLocated(query);
    }
  }

  /** Clica em "Consultar" ao lado do campo e devolve os avisos que a Caixa mostrou. */
  private async consult(field: string): Promise<string[]> {
    const key = `campo-${simplify(field).replace(/[^A-Z0-9]+/g, '-')}`;
    const before = this.dialogs.length;

    if (await markButtonNear(this.page, `${key}#0`, /^Consultar$/i)) {
      await clickAndWait(this.page, `[data-robo="${key}#0-botao"]`);
      await ensureLoggedIn(this.page);
      // O "CEP não localizado" aparece quando a página volta (no init da tela).
      await this.page.waitForTimeout(300);
    }

    return this.dialogs.slice(before);
  }

  /**
   * A Caixa respondeu "CEP não localizado" (CEP novo ou que mudou nos Correios, PROP-592):
   * procura nos Correios o CEP da mesma rua pela faixa de número e tenta na Caixa.
   */
  private async cepNotLocated(query: LabelQuery): Promise<void> {
    const original = this.value('CEP');
    const shownOriginal = formatCep(original);
    const candidates = await cepFinder({
      cep: original,
      street: this.value('Endereço'),
      number: this.value('Número'),
      district: this.value('Bairro'),
      city: this.value('Município') || this.value('Agência de Relacionamento Município'),
      uf: this.value('UF do Endereço') || this.value('Agência de Relacionamento UF'),
    }).catch(() => [] as CepCandidate[]);
    const tried: string[] = [];

    for (const candidate of candidates) {
      tried.push(formatCep(candidate.cep));
      this.data['CEP'] = candidate.cep;
      this.done.delete('CEP');
      await this.text('CEP', query);

      if (!this.done.has('CEP')) {
        continue;
      }

      const messages = await this.consult('CEP');

      if (!messages.some((message) => CEP_NOT_FOUND.test(message))) {
        const range = candidate.range ? `, ${candidate.range.replace(/^\(.*?\)\s*-?\s*/, '')}` : '';
        this.note(
          `a Caixa não tem o CEP ${shownOriginal} ("CEP não localizado"); usei o ${formatCep(candidate.cep)}, ` +
            `que os Correios dão para ${candidate.street}${range} (${candidate.district}). Confira se o CEP está certo`,
        );
        return;
      }
    }

    this.data['CEP'] = original;
    this.cepNotFound = true;
    this.problem(
      `o CAIXA Aqui não encontrou o CEP ${shownOriginal} na base dela ("CEP não localizado")` +
        (tried.length > 0
          ? ` e também não aceitou os CEPs dos Correios para esse endereço (tentei ${tried.join(', ')})`
          : ' e não achei nos Correios outro CEP para esse endereço') +
        '. Troque o CEP na aba Cadastro CAIXA (ex.: pergunte à agência) e reenvie ao robô',
    );
  }

  /**
   * Digita e sai do campo. Alguns campos do CAIXA Aqui recarregam a página ao
   * sair deles (postback): só nesse caso espera a página carregar. Devolve se
   * recarregou.
   */
  private async typeAndLeave(locator: Locator, text: string): Promise<boolean> {
    return this.settleIfReloaded(async () => {
      await locator.fill('', { timeout: 10_000 });
      await locator.pressSequentially(text, { delay: 10 });
      await locator.blur().catch(() => undefined);
    });
  }

  /**
   * Faz a ação e só espera a página carregar se ela recarregou (postback).
   * Esperar sempre custava ~2 s por campo. Devolve se recarregou.
   */
  private async settleIfReloaded(action: () => Promise<unknown>): Promise<boolean> {
    let reloaded = false;
    const onRequest = (request: Request) => {
      if (request.isNavigationRequest() && request.frame() === this.page.mainFrame()) {
        reloaded = true;
      }
    };

    this.page.on('request', onRequest);

    try {
      await action();
      // Tempo para o onchange/onblur da Caixa disparar o recarregamento.
      await this.page.waitForTimeout(250);
    } finally {
      this.page.off('request', onRequest);
    }

    if (reloaded) {
      await settle(this.page);
    }

    return reloaded;
  }

  /** Se o campo na posição pedida está escondido, devolve a posição de um campo visível depois dele. */
  private async visibleIndex(key: string, query: LabelQuery, index: number): Promise<number> {
    const count = await markControls(this.page, key, query);
    const isVisible = (position: number) =>
      this.page.locator(`[data-robo="${key}#${position}"]`).isVisible().catch(() => false);

    if (count <= index || (await isVisible(index))) {
      return index;
    }

    for (let position = index + 1; position < count; position += 1) {
      if (await isVisible(position)) {
        return position;
      }
    }

    return index;
  }

  /**
   * Marca o campo e lê algo dele. Se a página recarregar no meio (postback do
   * CAIXA Aqui) e a marca sumir, espera a página assentar e marca de novo, em
   * vez de ficar 30 s esperando um elemento que não existe mais.
   */
  private async read<T>(
    key: string,
    query: LabelQuery,
    index: number,
    fn: (element: Element) => T,
  ): Promise<{ locator: Locator; result: T } | null> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if ((await markControls(this.page, key, query)) <= index) {
        return null;
      }

      const locator = this.page.locator(`[data-robo="${key}#${index}"]`);

      try {
        return { locator, result: await locator.evaluate(fn, undefined, { timeout: 5_000 }) };
      } catch {
        await settle(this.page);
      }
    }

    return null;
  }

  private async select(
    field: string,
    query: LabelQuery,
    index = 0,
    /** Opção a usar quando a pedida não existe na lista (regra do escritório). */
    fallback?: (options: Array<{ value: string; text: string }>) => { value: string; text: string } | undefined,
  ): Promise<void> {
    const started = Date.now();

    try {
      await this.selectNow(field, query, index, fallback);
    } finally {
      logIfSlow(field, started);
    }
  }

  private async selectNow(
    field: string,
    query: LabelQuery,
    index: number,
    fallback?: (options: Array<{ value: string; text: string }>) => { value: string; text: string } | undefined,
  ): Promise<void> {
    const value = this.value(field);

    if (this.done.has(field) || !value) {
      return;
    }

    const key = `campo-${simplify(field).replace(/[^A-Z0-9]+/g, '-')}`;
    const readOptions = (element: Element) =>
      element instanceof HTMLSelectElement
        ? Array.from(element.options).map((option) => ({ value: option.value, text: option.text }))
        : null;

    // A Caixa tem listas alternativas escondidas (ex.: Ocupação FORMAL e INFORMAL);
    // usa a que está visível.
    index = await this.visibleIndex(key, query, index);

    if (await this.page.locator(`[data-robo="${key}#${index}"]`).count()) {
      let visible = false;

      for (let attempt = 0; attempt < 7 && !visible; attempt += 1) {
        visible = await this.page.locator(`[data-robo="${key}#${index}"]`).isVisible().catch(() => false);

        if (!visible) {
          await this.page.waitForTimeout(500);
        }
      }

      if (!visible) {
        this.problem(`a lista "${field}" está escondida na tela do CAIXA Aqui`);
        return;
      }
    }

    // Selects dependentes (cidade, agência) são carregados depois do anterior: espera até 15 s.
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const found = await this.read(key, query, index, readOptions);

      if (!found) {
        if (attempt === 0) {
          return; // campo não está nesta parte do formulário
        }

        this.problem(`o campo "${field}" sumiu da tela enquanto o robô preenchia`);
        return;
      }

      const { locator, result: options } = found;

      if (!options) {
        this.problem(`o campo "${field}" não é uma lista de opções como esperado`);
        return;
      }

      const picked = pickOption(options, value);
      let { ambiguous, match } = picked;
      const byText = (text: string) => options.find((option) => option.text.trim() === text);

      if (fallback && !match) {
        // Campo em que qualquer opção serve (ex.: Ocupação): "PROFESSOR(A)" vale
        // como "PROFESSOR" e, se várias opções servirem, usa a primeira.
        const base = value.replace(/\s*\((A|O|AS|OS)\)/gi, '').trim();
        const loose = ambiguous ? picked : base !== value ? pickOption(options, base) : {};
        const close = loose.match ?? (loose.ambiguous ? byText(loose.ambiguous[0]) : undefined);

        if (close) {
          match = close;
          ambiguous = undefined;

          if (simplify(close.text) !== simplify(value)) {
            this.note(`"${value}" em "${field}": usei "${close.text.trim()}"`);
          }
        }
      }

      // Depois de 3 s (listas dependentes já carregaram), usa a opção alternativa.
      if (!match && !ambiguous && fallback && attempt >= 6) {
        match = fallback(options.filter((option) => option.value && option.text.trim()));

        if (match) {
          this.note(`"${value}" não existe em "${field}"; usei "${match.text.trim()}"`);
        }
      }

      if (ambiguous) {
        this.problem(`"${value}" serve para mais de uma opção em "${field}" (${ambiguous.slice(0, 4).join(' / ')}); escolha a exata no site`);
        return;
      }

      if (match) {
        let selected = false;
        const reloaded = await this.settleIfReloaded(async () => {
          selected = await locator
            .selectOption(match.value, { timeout: 5_000 })
            .then(() => true)
            .catch(() => false);
        });

        if (!selected) {
          // A página recarregou entre ler e escolher: procura o campo de novo.
          await settle(this.page);
          continue;
        }

        if (reloaded) {
          await ensureLoggedIn(this.page);
        }
        this.done.add(field);
        return;
      }

      await this.page.waitForTimeout(500);
    }

    const available = (await this.read(key, query, index, readOptions))?.result
      ?.map((option) => option.text.trim())
      .filter(Boolean);
    const list = available?.length
      ? ` (opções na tela: ${available.slice(0, 12).join(' / ')}${available.length > 12 ? ' …' : ''})`
      : '';
    this.problem(`não achei a opção "${value}" em "${field}"${list}`);
  }

  private async purposes(): Promise<void> {
    if (this.done.has('Declaração de Propósitos')) {
      return;
    }

    const checkboxes: Array<[string, string]> = [
      ['Movimentação de Conta de Depósito/Poupança', 'Movimentação de Conta'],
      ['Empréstimos/Financiamentos', 'Empréstimos/Financiamentos'],
      ['Investimentos', 'Investimentos'],
      ['Cartão de Crédito', 'Cartão de Crédito'],
      ['Seguros/Previdência Privada/Capitalização/Consórcios', 'Seguros/Previdência'],
      ['Operações Internacionais/Câmbio', 'Operações Internacionais'],
    ];
    let found = 0;

    for (const [field, label] of checkboxes) {
      const key = `proposito-${found}`;

      if (!(await markCheckbox(this.page, key, label))) {
        continue;
      }

      found += 1;
      // Regra do escritório (print de 10/12/2026): sempre Movimentação de Conta,
      // Empréstimos/Financiamentos e Cartão de Crédito; os outros sempre desmarcados.
      const checked = ALWAYS_CHECKED_PURPOSES.has(field);
      await this.page.locator(`[data-robo="${key}"]`).setChecked(checked);
    }

    if (found === 0) {
      return; // seção não está nesta parte
    }

    // Regra do escritório: Empréstimos/Financiamentos marcado e Financiamento Habitacional SIM, sempre.
    {
      const option = 'SIM';
      let found = false;

      // O SIM/NÃO pode aparecer só depois de marcar "Empréstimos/Financiamentos": espera até 3 s.
      for (let attempt = 0; attempt < 6 && !found; attempt += 1) {
        found = await markRadio(this.page, 'financiamento-habitacional', 'Financiamento Habitacional', option);

        if (!found) {
          await this.page.waitForTimeout(500);
        }
      }

      if (found) {
        await this.page.locator('[data-robo="financiamento-habitacional"]').check();
      } else {
        this.problem('não encontrei a opção SIM/NÃO de "Financiamento Habitacional"');
      }
    }

    if (found < checkboxes.length) {
      this.problem(`encontrei só ${found} de ${checkboxes.length} opções da Declaração de Propósitos`);
    }

    this.done.add('Declaração de Propósitos');
  }

  /**
   * Confere os comprovantes do cadastro que a Caixa já tinha. Devolve true quando algum
   * tem menos de 60 dias (o robô para sem mexer). Com mais de 60 dias, exclui as rendas
   * formais antigas para cadastrar a nova; o endereço é atualizado pelo preenchimento normal.
   * Renda informal que a Caixa já tinha fica como está (regra do escritório, PROP-598)
   * quando a proposta também tem renda informal ou é "sem renda"; proposta só com renda
   * formal: ver handleLeftoverInformal.
   */
  private async keepRecentRegistration(): Promise<boolean> {
    const today = new Date();

    if (
      !this.done.has('residencia-conferida') &&
      (await markControls(this.page, 'residencia-existente', { label: '^Comprovante Resid' })) >= 2
    ) {
      this.done.add('residencia-conferida');
      const [month, year] = await Promise.all(
        [0, 1].map((index) =>
          this.page.locator(`[data-robo="residencia-existente#${index}"]`).inputValue().catch(() => ''),
        ),
      );
      const shown = `${month.trim().padStart(2, '0')}/${year.trim()}`;

      if (month.trim() && year.trim() && isRecentProof(Number(month), Number(year), today) && !this.relinkRetry) {
        this.keptAsIs = `comprovante de residência de ${shown} (menos de 60 dias)`;
        this.recentProof = true;
        return true;
      }

      if (month.trim() && year.trim()) {
        this.oldRegistration = true;
        this.note(`comprovante de residência na Caixa era de ${shown} (mais de 60 dias): atualizei o endereço`);

        if (!this.value('Mês do Comprovante de Residência')) {
          this.note('a proposta não tem a data de um comprovante de residência novo');
        }
      }
    }

    // Na tela real a renda informal vem numa parte depois da formal: confere em todas as partes.
    const { formal: existing, informal } = await this.page.evaluate(INCOME_LINKS);

    if (informal.count > 0 && !this.keptInformal && !this.onlyFormalIncome()) {
      this.keptInformal = true;
      this.done.add('renda-informal');
      this.note(
        'o cadastro ficou com a renda informal que já estava cadastrada no CAIXA Aqui (não alterei' +
          (this.value('Renda Informal Líquida Mensal') ? ' e não cadastrei a renda informal da proposta)' : ')'),
      );
    }

    if (existing.count === 0 || this.done.has('rendas-conferidas')) {
      return false;
    }

    this.done.add('rendas-conferidas');
    const months = findProofMonths(existing.text);
    const recent = months.find((proof) => isRecentProof(proof.month, proof.year, today));

    if (recent && this.relinkRetry) {
      this.done.add('renda-formal');
      this.done.add('renda-informal');
      return false;
    }

    if (recent) {
      this.keptAsIs = `comprovante de renda de ${String(recent.month).padStart(2, '0')}/${recent.year} (menos de 60 dias)`;
      this.recentProof = true;
      return true;
    }

    // Renda toda informal (regra do escritório, PROP-613): a Renda Formal fica como está.
    // Só uma linha "Sem Renda" sai, porque com ela a Caixa não aceita a renda informal.
    if (this.onlyInformalIncome()) {
      if (months.length === 0 && /SEM RENDA/i.test(existing.text)) {
        await this.removeExistingIncomes(existing.count);
      } else {
        this.note('a renda da proposta é só informal: não mexi na Renda Formal que já estava no CAIXA Aqui');
      }
      return false;
    }

    if (months.length === 0 && !/SEM RENDA/i.test(existing.text)) {
      this.keptAsIs = 'renda já cadastrada, mas não consegui ler a data do comprovante de renda';
      return true;
    }

    this.oldRegistration = true;
    await this.removeExistingIncomes(existing.count);
    return false;
  }

  /** A proposta só tem renda formal: nada de informal, e não é "sem renda". */
  private onlyFormalIncome(): boolean {
    return (
      Boolean(this.value('Renda Bruta') || this.value('Renda Líquida')) &&
      !isWithoutIncome(this.value('Característica da Renda')) &&
      !['Atividade da Renda Informal', 'Data de Início da Renda Informal', 'Renda Informal Líquida Mensal'].some((field) => this.value(field))
    );
  }

  /**
   * Renda informal antiga na Caixa e proposta só com renda formal (regra do escritório,
   * PROP-622): exclui e avisa qual era, também com menos de 60 dias. Só avisa quando não
   * deu para saber a idade do cadastro, ou quando o cadastro é recente e a renda formal da
   * proposta não está nele (o cliente ficaria sem a renda).
   */
  private async handleLeftoverInformal(): Promise<void> {
    if (this.done.has('renda-informal-antiga') || this.relinkRetry || !this.onlyFormalIncome()) {
      return;
    }

    const { informal } = await this.page.evaluate(INCOME_LINKS);

    if (informal.count === 0) {
      return;
    }

    this.done.add('renda-informal-antiga');
    const shown = describeInformalIncomes(informal.text);

    if (this.keepOnly) {
      // Vai na mensagem de cadastro recente, que não mostra as outras observações.
      if (!this.formalConfirmed) {
        this.addIncomesInfo(`A Caixa tem renda informal que não está na proposta${shown}: não excluí, confira.`);
      } else if (await this.removeIncomes('informal', informal.count)) {
        this.incomesChanged = true;
        this.addIncomesInfo(`Excluí a renda informal que não está na proposta${shown}.`);
      } else {
        this.problem('tentei excluir a renda informal no CAIXA Aqui, mas ela continua na lista');
      }
      return;
    }

    if (!this.oldRegistration) {
      this.note(`a Caixa tem renda informal que não está na proposta${shown}: não excluí porque não consegui ver se o cadastro tem mais de 60 dias; confira`);
      return;
    }

    if (await this.removeIncomes('informal', informal.count)) {
      this.note(`excluí a renda informal antiga que não está na proposta${shown}`);
    } else {
      this.problem('tentei excluir a renda informal antiga no CAIXA Aqui, mas ela continua na lista');
    }
  }

  /** A proposta só tem renda informal: nada de renda formal (bruta/líquida) para cadastrar. */
  private onlyInformalIncome(): boolean {
    return Boolean(this.value('Renda Informal Líquida Mensal')) && !this.value('Renda Bruta') && !this.value('Renda Líquida');
  }

  /** Exclui as rendas formais que a Caixa já tinha (comprovante com mais de 60 dias), uma por vez. */
  private async removeExistingIncomes(total: number): Promise<void> {
    if (await this.removeIncomes('formal', total)) {
      const replaced = !(isWithoutIncome(this.value('Característica da Renda')) && this.keptInformal);
      this.note(`excluí ${total} renda(s) antiga(s) (comprovante com mais de 60 dias)${replaced ? ' e cadastrei a renda nova' : ''}`);
    } else {
      this.problem('tentei excluir as rendas antigas no CAIXA Aqui, mas elas continuam na lista');
    }
  }

  /** Exclui uma a uma as rendas da lista. Falso: a lista não ficou vazia. */
  private async removeIncomes(kind: 'formal' | 'informal', total: number): Promise<boolean> {
    for (let attempt = 0; attempt < total + 5; attempt += 1) {
      const { [kind]: listed } = await this.page.evaluate(INCOME_LINKS);
      const found = listed.first.match(/(remove\w*Renda\w*)\s*\(\s*'?(\d+)'?\s*\)/i);
      const call = found ? { name: found[1], index: Number(found[2]) } : null;

      if (!call) {
        return listed.count === 0;
      }

      await this.callRemove(call);
    }

    return false;
  }

  /** Chama a função "Excluir" da própria página (sem o clique, que pode abrir um "Deseja excluir?"). */
  private async callRemove(call: { name: string; index: number }): Promise<void> {
    const navigation = this.page
      .waitForEvent('framenavigated', { predicate: (frame) => frame === this.page.mainFrame(), timeout: 15_000 })
      .catch(() => null);
    await this.page.evaluate(({ name, index }) => {
      const remove = (window as unknown as Record<string, unknown>)[name];

      if (typeof remove === 'function') {
        (remove as (position: number) => void)(index);
      }
    }, call);
    await navigation;
    await settle(this.page);
    await ensureLoggedIn(this.page);
  }

  private addIncomesInfo(text: string): void {
    this.incomesInfo = `${this.incomesInfo} ${text}`.trim();
  }

  /**
   * Cadastro recente e proposta só com renda formal (regra do escritório, PROP-622): a renda
   * da mesma fonte pagadora com valor, admissão ou comprovante diferente é trocada pela da
   * proposta. Só exclui depois de conferir que tem tudo para cadastrar de novo. Fonte que não
   * está na proposta, ou comprovante da Caixa mais novo que o da proposta: só avisa.
   */
  private async correctFormalIncomes(dryRun: boolean): Promise<void> {
    if (
      this.done.has('rendas-corrigidas') ||
      this.relinkRetry ||
      !this.onlyFormalIncome() ||
      (await markControls(this.page, 'renda-formal-teste', { label: '^Caracter[íi]stica da Renda$' })) === 0
    ) {
      return;
    }

    this.done.add('rendas-corrigidas');
    const proposal = [1, ...extraIncomeNumbers(this.data)].map((number) => {
      const field = (name: string) => this.value(number === 1 ? name : `${name} (${number}ª renda)`);
      const document = field('Documento de Comprovante de Renda') || 'CONTRACHEQUE/HOLLERITH';
      return {
        number,
        source: withoutLeadingZeros(field('CPF/CNPJ da Fonte Pagadora')),
        complete: FORMAL_INCOME_REQUIRED.every((name) => field(name)),
        admission: field('Data de Admissão'),
        gross: field('Renda Bruta'),
        net: field('Renda Líquida'),
        proof: incomeProofMonth(field('Data do Comprovante de Renda'), new Date(), document),
      };
    });
    const read = async () => {
      const { formal } = await this.page.evaluate(INCOME_LINKS);
      return { incomes: listedFormalIncomes(formal.text), calls: formal.calls, count: formal.count };
    };
    const start = await read();
    const matched = proposal.filter(({ source }) => start.incomes.some((income) => income.source === source));
    this.formalConfirmed = matched.length > 0;

    if (matched.length === 0) {
      // Com mais de uma renda na proposta quem avisa é addMissingFormalIncomes.
      if (proposal.length === 1) {
        this.addIncomesInfo('A renda formal da proposta não está no CAIXA Aqui: não mexi nas rendas formais, confira.');
      }
      return;
    }

    for (const wanted of matched) {
      const { incomes, calls, count } = await read();
      const position = incomes.findIndex((income) => income.source === wanted.source);
      const current = incomes[position];
      const changes = current ? formalIncomeChanges(current, wanted) : [];

      if (!current || changes.length === 0) {
        continue;
      }

      const shown = `fonte pagadora ${wanted.source.padStart(wanted.source.length > 11 ? 14 : 11, '0')}: ${changes.join(', ')}`;
      const found = calls[position]?.match(/(remove\w*Renda\w*)\s*\(\s*'?(\d+)'?\s*\)/i);
      const repeated = [incomes, proposal].some((list) => list.filter(({ source }) => source === wanted.source).length > 1);
      const reason = repeated
        ? 'há mais de uma renda dessa fonte'
        : isOlderMonth(wanted.proof, current.proof)
          ? 'o comprovante da Caixa é mais novo que o da proposta'
          : !wanted.complete || !wanted.proof
            ? 'falta dado dessa renda na proposta'
            : !found || count !== incomes.length
              ? 'não consegui ler a lista de rendas'
              : '';

      if (reason || !found) {
        this.addIncomesInfo(`A renda formal na Caixa está diferente da proposta (${shown}): não corrigi porque ${reason}; confira.`);
        continue;
      }

      await this.callRemove({ name: found[1]!, index: Number(found[2]) });
      const after = await read();

      if (after.count !== count - 1 || after.incomes.some((income) => income.source === wanted.source)) {
        this.problem(`tentei corrigir a renda formal no CAIXA Aqui (${shown}), mas não consegui excluir a antiga`);
        this.stopped = true;
        return;
      }

      const saved = await this.saveIncomesOneByOne(dryRun, [wanted.number]);

      if (saved.length === 0) {
        this.problem(`excluí a renda formal para corrigir (${shown}) e não consegui cadastrar de novo: confira as rendas no CAIXA Aqui`);
        this.stopped = true;
        return;
      }

      this.correctedSources.push(wanted.source);
      this.incomesChanged = true;
      this.addIncomesInfo(`Corrigi a renda formal pela proposta (${shown}).`);
    }

    const others = start.incomes.filter((income) => !proposal.some(({ source }) => source === income.source));
    if (others.length > 0) {
      this.addIncomesInfo(
        `A Caixa tem renda formal que não está na proposta (${others.map(({ source, gross }) => `fonte pagadora ${source}, bruta ${gross || '?'}`).join('; ')}): não mexi, confira.`,
      );
    }
  }

  private async formalIncome(dryRun: boolean): Promise<void> {
    if (this.done.has('renda-formal') || (await markControls(this.page, 'renda-formal-teste', { label: '^Caracter[íi]stica da Renda$' })) === 0) {
      return;
    }

    // "Sem Renda" com renda informal ativa a Caixa recusa ("Cliente cadastrado como 'sem renda'
    // possui renda ativa!", PROP-598): a renda do cliente é a informal que já estava lá.
    // Também quando a proposta tem renda informal para cadastrar (PROP-613): com "Sem Renda"
    // na Renda Formal o "Salvar" da Renda Informal é recusado e a seta não avança.
    if ((isWithoutIncome(this.value('Característica da Renda')) && this.keptInformal) || this.onlyInformalIncome()) {
      this.done.add('renda-formal');
      return;
    }

    const section = '^Renda Formal$';
    await this.select('Característica da Renda', { label: '^Caracter[íi]stica da Renda$', after: section });

    if (isWithoutIncome(this.value('Característica da Renda'))) {
      // Sem renda: a Caixa só pede a característica; os outros campos ficam vazios.
      return this.saveFormalIncome(dryRun);
    }

    if (!(await this.fillFormalIncome())) {
      return;
    }
    const problemsBefore = this.problems.length;
    await this.saveFormalIncome(dryRun);

    if (this.problems.length === problemsBefore) {
      await this.extraFormalIncomes(dryRun);
    }
  }

  /**
   * A Caixa tem uma linha "CNPJ" e outra "CPF" e só mostra a do Tipo de Fonte escolhido.
   * A do CNPJ vem primeiro: procurar as duas juntas achava sempre ela (PROP-621).
   */
  private incomeSourceQuery(): LabelQuery {
    return { label: simplify(this.value('Tipo de Fonte')).startsWith('FISICA') ? '^CPF$' : '^CNPJ$', after: '^Renda Formal$' };
  }

  /** Preenche a Renda Formal com os dados atuais. Falso: comprovante sem data válida (parou). */
  private async fillFormalIncome(): Promise<boolean> {
    const section = '^Renda Formal$';
    await this.select('Característica da Renda', { label: '^Caracter[íi]stica da Renda$', after: section });
    await this.select('Tipo de Fonte', { label: '^Tipo de Fonte$', after: section });
    await this.textWithConsult('CPF/CNPJ da Fonte Pagadora', this.incomeSourceQuery());
    await this.select('Ocupação da Renda Formal', { label: '^Ocupa[çc][ãa]o$', after: section }, 0, anyOccupation);
    await this.text('Data de Admissão', { label: '^Data de Admiss[ãa]o$', after: section });
    await this.text('Renda Bruta', { label: '^Bruta$', after: section });
    await this.text('Renda Líquida', { label: '^L[íi]quida$', after: section });
    if (!(await this.incomeProof())) {
      // Comprovante sem data válida: não salva a renda e para o cadastro aqui.
      this.stopped = true;
      return false;
    }
    return true;
  }

  /**
   * Outras rendas formais da pessoa (ex.: contracheques de empresas diferentes): a Caixa
   * cadastra cada fonte pagadora em separado. Usa o mesmo formulário da 1ª renda, uma por
   * vez, e só segue quando a renda aparece na lista. Os dados vêm nos mesmos campos com
   * "(2ª renda)", "(3ª renda)"...
   */
  private async extraFormalIncomes(dryRun: boolean): Promise<void> {
    const numbers = extraIncomeNumbers(this.data);

    if (numbers.length === 0) {
      return;
    }

    const saved = [this.value('CPF/CNPJ da Fonte Pagadora'), ...(await this.saveIncomesOneByOne(dryRun, numbers))];

    if (saved.length === numbers.length + 1) {
      this.note(`cadastrei ${saved.length} rendas formais separadas (fontes pagadoras ${saved.join(', ')})`);
    }
  }

  /**
   * Cadastro recente (nada é alterado) de quem tem mais de uma renda formal na proposta:
   * compara as fontes pagadoras com a lista da Caixa e inclui só a que falta (a que está
   * diferente é com correctFormalIncomes). Se nenhuma fonte da proposta
   * está na lista, não mexe: pode ser outro emprego, e o operador confere.
   */
  private async addMissingFormalIncomes(dryRun: boolean): Promise<void> {
    const numbers = [1, ...extraIncomeNumbers(this.data)];

    if (
      numbers.length === 1 ||
      this.done.has('rendas-completadas') ||
      (await markControls(this.page, 'renda-formal-teste', { label: '^Caracter[íi]stica da Renda$' })) === 0
    ) {
      return;
    }

    this.done.add('rendas-completadas');
    const { formal } = await this.page.evaluate(INCOME_LINKS);
    const listed = [...incomeSourcesIn(formal.text), ...this.correctedSources];
    const sources = numbers.map((number) => ({
      number,
      source: withoutLeadingZeros(this.value(number === 1 ? 'CPF/CNPJ da Fonte Pagadora' : `CPF/CNPJ da Fonte Pagadora (${number}ª renda)`)),
    }));
    const missing = sources.filter(({ source }) => !listed.includes(source));

    if (missing.length === sources.length) {
      this.addIncomesInfo(`A proposta tem ${sources.length} rendas formais e nenhuma das fontes pagadoras está no CAIXA Aqui: não mexi nas rendas, confira.`);
      return;
    }

    if (missing.length === 0) {
      // Duas rendas da mesma fonte (ocupações diferentes): a lista pode ter só uma delas.
      const repeated = new Set(sources.map(({ source }) => source)).size < sources.length;
      this.addIncomesInfo(
        repeated
          ? `A proposta tem ${sources.length} rendas formais, duas da mesma fonte pagadora: confira se todas estão no CAIXA Aqui.`
          : `As ${sources.length} rendas formais da proposta já estavam no CAIXA Aqui.`,
      );
      return;
    }

    const saved = await this.saveIncomesOneByOne(dryRun, missing.map(({ number }) => number));
    this.incomesAdded = saved.length;

    if (saved.length > 0) {
      this.addIncomesInfo(`Incluí ${saved.length === 1 ? 'a renda formal que faltava (fonte pagadora' : `as ${saved.length} rendas formais que faltavam (fontes pagadoras`} ${saved.join(', ')}).`);
    }

    if (saved.length < missing.length) {
      this.stopped = true;
    }
  }

  /** Preenche e salva estas rendas (1 = a principal), uma por vez; para na primeira que falhar. Devolve as fontes salvas. */
  private async saveIncomesOneByOne(dryRun: boolean, numbers: number[]): Promise<string[]> {
    const principal = Object.fromEntries(FORMAL_INCOME_FIELDS.map((field) => [field, this.data[field] ?? '']));
    const saved: string[] = [];

    try {
      for (const number of numbers) {
        const problemsBefore = this.problems.length;

        for (const field of FORMAL_INCOME_FIELDS) {
          this.data[field] = (number === 1 ? principal[field] : this.data[`${field} (${number}ª renda)`]) ?? '';
          this.done.delete(field);
        }
        this.done.delete('Característica da Renda');

        // Campo vazio deixaria na tela o dado da renda anterior.
        const missing = FORMAL_INCOME_REQUIRED.filter((field) => !this.value(field));
        if (missing.length > 0) {
          this.problem(`${number}ª renda formal: falta ${missing.join(', ')}`);
          return saved;
        }

        await this.oneFormalIncome(dryRun, number);

        if (this.stopped || this.problems.length > problemsBefore) {
          return saved;
        }
        saved.push(this.value('CPF/CNPJ da Fonte Pagadora'));
      }

      return saved;
    } finally {
      Object.assign(this.data, principal);
    }
  }

  /** Preenche e salva uma renda formal na lista que já tem outra. */
  private async oneFormalIncome(dryRun: boolean, number: number): Promise<void> {
    const problemsBefore = this.problems.length;

    if (!(await this.fillFormalIncome())) {
      return;
    }

    const notFilled = FORMAL_INCOME_REQUIRED.filter((field) => !this.done.has(field));
    const source = this.value('CPF/CNPJ da Fonte Pagadora');
    const query = this.incomeSourceQuery();
    const index = await this.visibleIndex('conferir-fonte-pagadora', query, 0);
    const shown = (await this.read('conferir-fonte-pagadora', query, index, (element) => (element as HTMLInputElement).value ?? ''))?.result ?? '';

    // Não salva com a fonte pagadora (ou outro dado) da renda anterior ainda na tela.
    if (notFilled.length > 0 || onlyDigits(shown) !== onlyDigits(source)) {
      this.problem(
        `${number}ª renda formal: o CAIXA Aqui não aceitou ${notFilled.length > 0 ? notFilled.join(', ') : `a fonte pagadora ${source}`}; não salvei essa renda`,
      );
      return;
    }

    if (this.problems.length > problemsBefore) {
      return;
    }

    await this.saveFormalIncome(dryRun, number, true);
  }

  /**
   * Renda COMPROVADA: a Caixa só salva com o documento e o mês/ano do comprovante
   * (de no máximo 2 meses atrás). Sem documento informado usa contracheque; sem
   * data válida do comprovante, para e avisa (não inventa outra data).
   */
  private async incomeProof(): Promise<boolean> {
    const section = '^Renda Formal$';

    if ((await markControls(this.page, 'comprovante-teste', { label: '^Documento de Comprovante de Renda$', after: section })) === 0) {
      return true;
    }

    if (!this.value('Documento de Comprovante de Renda')) {
      this.data['Documento de Comprovante de Renda'] = 'CONTRACHEQUE/HOLLERITH';
      this.note('"Documento de Comprovante de Renda": usei "CONTRACHEQUE/HOLLERITH"');
    }

    const informed = this.value('Data do Comprovante de Renda');
    const document = this.value('Documento de Comprovante de Renda');
    const reference = incomeProofMonth(informed, new Date(), document);

    if (reference) {
      this.data['Data do Comprovante de Renda'] = reference;
    } else {
      // Norma da Caixa: a data cadastrada é a do documento e tem prazo conforme o tipo
      // (ver incomeProofProblem). Não inventamos outra data: para e avisa.
      this.problem(informed ? incomeProofProblem(informed, document) : 'falta o mês/ano do comprovante de renda');
      return false;
    }

    await this.select(
      'Documento de Comprovante de Renda',
      { label: '^Documento de Comprovante de Renda$', after: section },
      0,
      (options) => options.find((option) => /^CONTRACHEQUE/i.test(simplify(option.text))),
    );
    await this.text('Data do Comprovante de Renda', { label: '^Data do Comprovante de Renda$', after: section });

    // Contracheque: a Caixa exige um valor no Imposto de Renda Retido (0,00 serve).
    if (await markControls(this.page, 'campo-ir-retido', { label: '^Imposto de Renda Retido$', after: section })) {
      const ir = this.page.locator('[data-robo="campo-ir-retido#0"]');

      if ((await ir.isEnabled().catch(() => false)) && !(await ir.inputValue().catch(() => '0,00')).trim()) {
        await ir.fill('0,00').catch(() => undefined);
      }
    }

    return true;
  }

  private async saveFormalIncome(dryRun: boolean, number = 1, listHasOthers = false): Promise<void> {
    this.done.add('renda-formal');
    const listedBefore = countFormalIncomes(await bodyText(this.page));

    // Salva também no modo teste: sem a renda na lista a Caixa não deixa avançar.
    // O cadastro continua sem ser concluído.
    if (!(await markButton(this.page, 'salvar-renda-formal', /^Salvar$/i, /^Renda Formal$/i))) {
      this.problem(`não encontrei o botão "Salvar" da Renda Formal${number > 1 ? ` (${number}ª renda)` : ''}`);
      return;
    }

    const dialogsBefore = this.dialogs.length;
    await clickAndWait(this.page, '[data-robo="salvar-renda-formal"]');
    await ensureLoggedIn(this.page);

    const listed = await bodyText(this.page);

    // A lista já tinha outra renda: tem de aparecer mais uma.
    if (listHasOthers) {
      if (countFormalIncomes(listed) <= listedBefore) {
        const shown = this.dialogs.slice(dialogsBefore).join(' / ');
        this.problem(
          `cliquei em "Salvar" na ${number}ª renda formal, mas ela não apareceu na lista` + (shown ? ` (a Caixa disse: ${shown})` : ''),
        );
      }
      return;
    }

    if (!/Lista de Rendas Formais[\s\S]*(Jur[ií]dica|F[ií]sica|Sem Renda)/i.test(listed)) {
      const shown = this.dialogs.slice(dialogsBefore).join(' / ');

      // "Cliente cadastrado como 'sem renda' possui renda ativa!": o CPF já tem renda (ex.:
      // informal) no CAIXA Aqui, que fica como está. Na tela real a lista de rendas informais
      // vem depois da Renda Formal, então o robô só fica sabendo aqui (PROP-598).
      if (isWithoutIncome(this.value('Característica da Renda')) && /possui renda ativa/i.test(shown)) {
        this.note('não marquei "Sem Renda" na Renda Formal porque o CPF já tem renda ativa no CAIXA Aqui');
        return;
      }

      this.problem(
        'cliquei em "Salvar" na Renda Formal, mas a renda não apareceu na lista' + (shown ? ` (a Caixa disse: ${shown})` : ''),
      );
    }
  }

  private async informalIncome(dryRun: boolean): Promise<void> {
    if (this.done.has('renda-informal') || (await markControls(this.page, 'renda-informal-teste', { label: '^Nome da Atividade$' })) === 0) {
      return;
    }

    const section = '^Renda Informal$';
    // Regra do escritório: atividade fora da lista vale qualquer uma (como na Ocupação),
    // de preferência uma que comece igual (ex.: "VENDAS" → "VENDEDOR...").
    const wanted = simplify(this.value('Atividade da Renda Informal')).slice(0, 4);
    await this.select('Atividade da Renda Informal', { label: '^Nome da Atividade$', after: section }, 0, (options) =>
      (wanted.length === 4 ? options.find((option) => simplify(option.text).startsWith(wanted)) : undefined) ??
      anyOccupation(options),
    );
    await this.text('Data de Início da Renda Informal', { label: '^Data de In[íi]cio$', after: section });
    await this.text('Renda Informal Líquida Mensal', { label: '^Renda L[íi]quida Mensal$', after: section });
    this.done.add('renda-informal');

    if (!(await markButton(this.page, 'salvar-renda-informal', /^Salvar$/i, /^Renda Informal$/i))) {
      this.problem('não encontrei o botão "Salvar" da Renda Informal');
      return;
    }

    const dialogsBefore = this.dialogs.length;
    await clickAndWait(this.page, '[data-robo="salvar-renda-informal"]');
    await ensureLoggedIn(this.page);

    // A Caixa recusa com um aviso (ex.: "Cliente está cadastrado como 'sem renda'"): diz qual,
    // em vez do "não avançou" genérico da seta.
    const shown = this.dialogs.slice(dialogsBefore).join(' / ');
    if (shown) {
      this.problem(`cliquei em "Salvar" na Renda Informal, mas a Caixa disse: ${shown}`);
    }
  }
}

/**
 * Links "Excluir" das rendas que a Caixa já tinha, separados em formais e informais.
 * Informal: a função é de renda informal ou o link fica depois da "Lista de Rendas Informais".
 * Roda dentro da página.
 */
const INCOME_LINKS = () => {
  const links = Array.from(document.querySelectorAll('[href*="emoveRenda"], [onclick*="emoveRenda"]'));
  const header = Array.from(document.querySelectorAll('th, td, h1, h2, h3, h4, span, div')).find(
    (node) => node.children.length === 0 && /Lista de Rendas Informais/i.test(node.textContent ?? ''),
  );
  const groups = {
    formal: { count: 0, text: '', first: '', calls: [] as string[] },
    informal: { count: 0, text: '', first: '', calls: [] as string[] },
  };
  const tables = { formal: new Set<Element>(), informal: new Set<Element>() };
  const listed = document.getElementById('comprovada');

  if (listed) {
    tables.formal.add(listed);
  }

  for (const link of links) {
    const code = `${link.getAttribute('onclick') ?? ''} ${link.getAttribute('href') ?? ''}`;
    const afterInformalList = Boolean(header && header.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING);
    const kind = /informal/i.test(code) || afterInformalList ? 'informal' : 'formal';
    const table = link.closest('table');

    groups[kind].count += 1;
    groups[kind].first ||= code;
    groups[kind].calls.push(code);

    if (table) {
      tables[kind].add(table);
    }
  }

  groups.formal.text = Array.from(tables.formal).map((table) => (table as HTMLElement).innerText).join('\n');
  groups.informal.text = Array.from(tables.informal).map((table) => (table as HTMLElement).innerText).join('\n');
  return groups;
};

/** Dados de uma renda formal; as outras rendas repetem estes campos com "(2ª renda)"... */
const FORMAL_INCOME_REQUIRED = [
  'Tipo de Fonte',
  'CPF/CNPJ da Fonte Pagadora',
  'Ocupação da Renda Formal',
  'Data de Admissão',
  'Renda Bruta',
  'Renda Líquida',
];
const FORMAL_INCOME_FIELDS = [...FORMAL_INCOME_REQUIRED, 'Documento de Comprovante de Renda', 'Data do Comprovante de Renda'];

/** Números das outras rendas formais que vieram na proposta (2, 3...). */
export function extraIncomeNumbers(data: Record<string, string>): number[] {
  const numbers = Object.entries(data).flatMap(([key, value]) => {
    const found = value?.trim() ? key.match(/ \((\d+)ª renda\)$/) : null;
    return found ? [Number(found[1])] : [];
  });
  return [...new Set(numbers)].sort((a, b) => a - b);
}

/** " (VENDEDOR, R$ 1414,59)" pelo texto da lista de rendas informais da Caixa; vazio se não deu para ler. */
export function describeInformalIncomes(text: string): string {
  const activities = [...text.matchAll(/Atividade[ \t]*\n?[ \t]*([^\n\t]+)/gi)].map((found) => found[1]!.trim());
  const values = [...text.matchAll(/Renda L[íi]quida(?: Mensal)?\s*([\d.]+,\d{2})/gi)].map((found) => found[1]!);
  const items = activities.map((activity, index) => [activity, values[index] ? `R$ ${values[index]}` : ''].filter(Boolean).join(', '));
  return items.length > 0 ? ` (${items.join('; ')})` : '';
}

const withoutLeadingZeros = (value: string) => value.replace(/\D/g, '').replace(/^0+/, '');

/** CNPJ/CPF das fontes pagadoras na lista de rendas da Caixa (linha "Jurídica 07316197000898"), sem zeros à esquerda. */
export function incomeSourcesIn(text: string): string[] {
  return [...text.matchAll(/(?:Jur[ií]dica|F[ií]sica)[:\s]*(\d[\d./-]{7,17})/gi)].map((found) => withoutLeadingZeros(found[1]!));
}

export interface ListedFormalIncome {
  source: string;
  admission: string;
  gross: string;
  net: string;
  /** "06/2026"; vazio se não deu para ler. */
  proof: string;
}

/** As rendas da "Lista de Rendas Formais" da Caixa, na ordem da tela. */
export function listedFormalIncomes(text: string): ListedFormalIncome[] {
  return text
    .split(/(?=(?:Jur[ií]dica|F[ií]sica)[:\s]*\d[\d./-]{7,17})/i)
    .filter((block) => incomeSourcesIn(block).length > 0)
    .map((block) => {
      const proof = findProofMonths(block)[0];
      return {
        source: incomeSourcesIn(block)[0]!,
        admission: block.match(/Admiss[ãa]o[:\s]*(\d{2}\/\d{2}\/\d{4})/i)?.[1] ?? '',
        gross: block.match(/Bruta[:\s]*([\d.]+,\d{2})/i)?.[1] ?? '',
        net: block.match(/L[íi]quida[:\s]*([\d.]+,\d{2})/i)?.[1] ?? '',
        proof: proof ? `${String(proof.month).padStart(2, '0')}/${proof.year}` : '',
      };
    });
}

/** Valor em centavos: "4.798,61", "4798,61" e "4798.61"; nulo se não deu para ler. */
function moneyCents(value: string): number | null {
  const text = value.replace(/[^\d.,]/g, '');
  const plain = text.includes(',') ? text.replace(/\./g, '').replace(',', '.') : /^\d{1,3}(\.\d{3})+$/.test(text) ? text.replace(/\./g, '') : text;
  return /^\d+(\.\d+)?$/.test(plain) ? Math.round(Number(plain) * 100) : null;
}

/** O que muda da renda da Caixa para a da proposta ("bruta de 4798,62 para 4798,61"). Dado ilegível não conta. */
export function formalIncomeChanges(current: ListedFormalIncome, wanted: Omit<ListedFormalIncome, 'source'>): string[] {
  const money = (label: string, before: string, after: string) => {
    const [from, to] = [moneyCents(before), moneyCents(after)];
    return from !== null && to !== null && from !== to ? [`${label} de ${before} para ${after}`] : [];
  };
  const text = (label: string, before: string, after: string) =>
    before && after && before !== after ? [`${label} de ${before} para ${after}`] : [];
  return [
    ...money('bruta', current.gross, wanted.gross),
    ...money('líquida', current.net, wanted.net),
    ...text('admissão', current.admission, wanted.admission),
    ...text('comprovante', current.proof, wanted.proof),
  ];
}

/** "05/2026" é antes de "06/2026"? Falso quando falta uma das datas. */
function isOlderMonth(value: string, other: string): boolean {
  const order = (month: string) => month.split('/').reverse().join('');
  return Boolean(value && other) && order(value) < order(other);
}

/** Quantas rendas a "Lista de Rendas Formais" mostra (cada uma começa por Jurídica ou Física). */
export function countFormalIncomes(text: string): number {
  const list = text.split(/Lista de Rendas Formais/i)[1]?.split(/Renda Informal|Rendas Informais/i)[0] ?? '';
  return (list.match(/Jur[ií]dica|F[ií]sica/gi) ?? []).length;
}

/** Mostra no terminal do robô o campo que demorou (para achar o que deixa o cadastro lento). */
function logIfSlow(field: string, started: number): void {
  const seconds = (Date.now() - started) / 1000;

  if (seconds >= 3) {
    console.log(`[${new Date().toLocaleString('pt-BR')}]   campo "${field}" levou ${seconds.toFixed(0)} s`);
  }
}

/** Ocupação parecida com "do lar"/"outros", senão a primeira da lista. */
function anyOccupation(options: Array<{ value: string; text: string }>) {
  return (
    options.find((option) => /DO LAR|DONA DE CASA/i.test(option.text)) ??
    options.find((option) => /^OUTR[AO]S?$|^OUTRAS OCUPA/i.test(simplify(option.text))) ??
    options[0]
  );
}

/**
 * Mês/ano do comprovante como a Caixa aceita, em MM/AAAA ("11/2026", "11/26" ou
 * "15/11/2026"). Fora do prazo do documento (ver incomeProofProblem), vazio.
 */
export function incomeProofMonth(value: string, today = new Date(), document = ''): string {
  // Declaração de IR: regra do escritório, sempre o mês do cadastro (PROP-621).
  if (isIncomeTaxReturn(document)) {
    return `${String(today.getMonth() + 1).padStart(2, '0')}/${today.getFullYear()}`;
  }

  const parsed = parseIncomeProofMonth(value);

  if (!parsed || incomeProofProblem(value, document, today)) {
    return '';
  }

  return `${String(parsed.month).padStart(2, '0')}/${parsed.year}`;
}

function isIncomeTaxReturn(document: string): boolean {
  return document.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().includes('IMPOSTO DE RENDA');
}

function parseIncomeProofMonth(value: string): { month: number; year: number } | null {
  const match = value.trim().match(/^(?:\d{1,2}\/)?(\d{1,2})\/(\d{2}|\d{4})$/);

  if (!match) {
    return null;
  }

  const month = Number(match[1]);
  const year = match[2].length === 2 ? 2000 + Number(match[2]) : Number(match[2]);
  return month >= 1 && month <= 12 ? { month, year } : null;
}

/**
 * Por que a data do comprovante não vale (vazio = vale), pela norma da Caixa:
 * - declaração de IR: vai com o mês do cadastro (ver incomeProofMonth); o prazo de
 *   entrega é conferido pela Effectus na leitura (Alertas da Renda);
 * - notas fiscais rurais: até 12 meses antes do mês atual;
 * - demais: do mês atual até 2 meses antes.
 */
export function incomeProofProblem(value: string, document = '', today = new Date()): string {
  const parsed = parseIncomeProofMonth(value);
  const shown = value.trim();

  if (!parsed) {
    return `a data do comprovante de renda "${shown}" não é um mês/ano (MM/AAAA)`;
  }

  const year = today.getFullYear();
  const month = today.getMonth() + 1;
  const monthsAgo = (year - parsed.year) * 12 + (month - parsed.month);
  const doc = document.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();

  if (monthsAgo < 0) {
    return `a data do comprovante de renda ${shown} está no futuro`;
  }

  if (doc.includes('ATIVIDADE RURAL')) {
    return monthsAgo <= 12 ? '' : `as notas fiscais rurais são de ${shown} e a Caixa só aceita as dos últimos 12 meses`;
  }

  return monthsAgo <= 2
    ? ''
    : `o comprovante de renda é de ${shown} e a Caixa só aceita até 2 meses antes do mês atual: peça um comprovante atual`;
}

const NAME_FIELDS = new Set(['Nome do Cliente Completo', 'Nome do Cliente Reduzido', 'Nome do Pai', 'Nome da Mãe']);

/** Nome como a Caixa aceita: maiúsculas, sem acento nem pontuação ("josé d'ávila" → "JOSE DAVILA"). */
export function toCaixaName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "RG", "RG - REGISTRO GERAL", "CARTEIRA DE IDENTIDADE"... (não CNH, RIC nem passaporte). */
/** Documento de estrangeiro: RNE, CRNM/RNM, "carteira de identidade estrangeira", "registro nacional migratório". */
export function isForeignIdentityCard(value: string): boolean {
  const text = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
  return /ESTRANGEIR|MIGRATORI|(^|[^A-Z])(RNE|CRNM|RNM)([^A-Z]|$)/.test(text);
}

export function isIdentityCard(value: string): boolean {
  const text = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
  return (
    /(^|[^A-Z])RG([^A-Z]|$)|REGISTRO GERAL|CARTEIRA DE IDENTIDADE/.test(text) &&
    !/HABILITA|CNH|RIC|CIVIL|PASSAPORTE/.test(text)
  );
}

const MONEY_FIELDS = new Set([
  'Renda Bruta',
  'Renda Líquida',
  'Renda Informal Líquida Mensal',
  'Despesa Mensal com Aluguel',
  'Despesa Mensal com Condomínio',
  'Despesa Mensal com Pensão Alimentícia',
]);

/**
 * Valor em reais no formato da Caixa, sempre com centavos: "4000" → "4000,00",
 * "R$ 4.000,5" → "4000,50", "2969.39" → "2969,39". Texto sem número fica como está.
 */
export function toMoney(value: string): string {
  let text = value.replace(/[^\d.,]/g, '');

  if (!/\d/.test(text)) {
    return value;
  }

  // Último separador seguido de 1 ou 2 dígitos é o dos centavos; os outros são de milhar.
  const decimal = text.match(/[.,](\d{1,2})$/);
  const cents = decimal ? decimal[1].padEnd(2, '0') : '00';
  const reais = (decimal ? text.slice(0, decimal.index) : text).replace(/[.,]/g, '') || '0';
  text = `${Number(reais)},${cents}`;
  return text;
}

function isWithoutIncome(value: string): boolean {
  return simplify(value) === 'SEM RENDA';
}

function onlyDigits(value: string): string {
  return value.replace(/\D/g, '');
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Declaração de Propósitos: marcados sempre, qualquer que seja o dado da proposta. */
const ALWAYS_CHECKED_PURPOSES = new Set([
  'Movimentação de Conta de Depósito/Poupança',
  'Empréstimos/Financiamentos',
  'Cartão de Crédito',
]);

/**
 * Comprovante de mês/ano (MM/AAAA) com menos de 60 dias? Conta a partir do último
 * dia do mês do comprovante (ex.: 10/2026 em 10/12/2026 = 40 dias).
 */
export function isRecentProof(month: number, year: number, today = new Date(), days = 60): boolean {
  if (!(month >= 1 && month <= 12) || !(year >= 2000)) {
    return false;
  }

  const lastDay = new Date(year, month, 0);
  return today.getTime() - lastDay.getTime() < days * DAY_MS;
}

/**
 * Datas MM/AAAA ou M/AAAA soltas no texto: a lista de rendas da Caixa mostra
 * "Data da Comprovação de Renda" como "6/2026". Ignora DD/MM/AAAA, como a admissão.
 */
export function findProofMonths(text: string): Array<{ month: number; year: number }> {
  return Array.from(text.matchAll(/(?<![\d/])(0?[1-9]|1[0-2])\/((?:19|20)\d{2})(?![\d/])/g)).map((found) => ({
    month: Number(found[1]),
    year: Number(found[2]),
  }));
}

// ---- Consulta no CAIXA Aqui (só leitura) ------------------------------------

/** O que o CAIXA Aqui já tem do CPF, lido sem alterar nada. */
export interface ConsultSnapshot {
  /** A Caixa já conhecia o CPF (formulário veio preenchido). */
  prefilled: boolean;
  /** Campos com valor, na ordem da tela ("Parte 1 · CEP" → "60873565"). */
  fields: Array<{ label: string; value: string }>;
  /** Rendas que a Caixa já tem (texto de cada lista). */
  formalIncomes: string;
  informalIncomes: string;
  partsRead: number;
  /** Por que parou antes do fim (ex.: a Caixa não deixou avançar). */
  stoppedReason: string | null;
  /**
   * Listas que estavam vazias e a Caixa exigiu para avançar: o robô escolheu uma
   * opção só na tela (nada foi salvo), para conseguir chegar nas rendas.
   */
  chosenOnScreen?: Array<{ label: string; value: string }>;
}

/** A Caixa não deixa avançar porque falta escolher/preencher um campo. */
const REQUIRED_FIELD_DIALOG = /selecione|informe|preencha|obrigat|escolha/i;

/**
 * Marca as listas vazias e visíveis da parte atual que a mensagem da Caixa pede
 * (ou todas, se a mensagem não ajudar), com a opção a escolher. Roda na página.
 * Só listas: texto nunca é inventado.
 */
const MARK_EMPTY_SELECTS = (message: string) => {
  const normalize = (text: string) =>
    text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const words = normalize(message)
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 3 && !/^(selecione|informe|preencha|campo|obrigatorio|escolha|favor)$/.test(word));
  const selects = (Array.from(document.querySelectorAll('select')) as HTMLSelectElement[]).filter(
    (select) =>
      select.offsetParent !== null &&
      !select.disabled &&
      (select.selectedIndex < 0 || !select.value || select.selectedIndex === 0 && !select.options[0]?.text.trim()) &&
      Array.from(select.options).some((option) => option.value && option.text.trim()),
  );
  const labelOf = (select: HTMLSelectElement) => {
    const row = select.closest('tr');
    return (row?.cells[0]?.innerText ?? select.name ?? '').replace(/\s+/g, ' ').trim();
  };
  const scored = selects.map((select) => {
    const hay = normalize([select.name, select.id, select.title, labelOf(select)].join(' '));
    return { select, score: words.filter((word) => hay.includes(word) || (word.length >= 6 && hay.includes(word.slice(0, 3)))).length };
  });
  const best = Math.max(0, ...scored.map((item) => item.score));
  const chosen = best > 0 ? scored.filter((item) => item.score === best) : scored;

  return chosen.map(({ select }, index) => {
    // Opção: a que já aparece no texto da mesma linha (ex.: "RUA" de "RUA B"), senão a primeira.
    const rowText = normalize(
      Array.from(select.closest('tr')?.querySelectorAll('input') ?? [])
        .map((input) => (input as HTMLInputElement).value)
        .join(' '),
    );
    const options = Array.from(select.options).filter((option) => option.value && option.text.trim());
    const option =
      options.find((item) => rowText && new RegExp(`(^|\\s)${normalize(item.text.trim())}(\\s|$)`).test(rowText)) ??
      options[0]!;
    select.setAttribute('data-robo', `destravar#${index}`);
    return { selector: `[data-robo="destravar#${index}"]`, value: option.value, label: labelOf(select), text: option.text.trim() };
  });
};

export interface ConsultResult {
  status: 'completed' | 'not_registered' | 'blocked' | 'needs_review' | 'session_lost';
  message: string;
  snapshot?: ConsultSnapshot;
}

/** Valores dos campos visíveis da parte atual, com o rótulo da linha da tabela. Roda na página. */
const VISIBLE_FIELDS = () => {
  const result: Array<{ label: string; value: string }> = [];
  const controls = Array.from(document.querySelectorAll('input, select, textarea')) as Array<
    HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
  >;

  for (const control of controls) {
    const type = (control.getAttribute('type') ?? '').toLowerCase();

    if (control.offsetParent === null || /^(hidden|button|submit|image|reset|password|file)$/.test(type)) {
      continue;
    }

    let value = '';

    if (control instanceof HTMLSelectElement) {
      value = control.selectedIndex > 0 ? (control.options[control.selectedIndex]?.text ?? '') : '';
    } else if (type === 'checkbox' || type === 'radio') {
      value = (control as HTMLInputElement).checked ? 'marcado' : '';
    } else {
      value = control.value;
    }

    value = value.replace(/\s+/g, ' ').trim();

    if (!value) {
      continue;
    }

    // Rótulo: a célula anterior da mesma linha, senão a primeira célula da linha.
    const cell = control.closest('td');
    const row = control.closest('tr');
    let label = '';
    let previous = cell?.previousElementSibling as HTMLElement | null | undefined;

    while (previous && !label) {
      label = previous.innerText?.replace(/\s+/g, ' ').trim() ?? '';
      previous = previous.previousElementSibling as HTMLElement | null;
    }

    if (!label && row) {
      label = (row.cells[0]?.innerText ?? '').replace(/\s+/g, ' ').trim();
    }

    if (type === 'radio' || type === 'checkbox') {
      const own = control.closest('label')?.innerText ?? control.nextSibling?.textContent ?? '';
      label = `${label} ${own}`.replace(/\s+/g, ' ').trim();
    }

    result.push({ label: (label || control.getAttribute('name') || 'campo').slice(0, 80), value: value.slice(0, 200) });
  }

  return result;
};

/**
 * Consulta o CPF no CAIXA Aqui e lê o que a Caixa já tem, parte por parte,
 * avançando só pela seta ">". Não digita em campo nenhum, não salva renda, não
 * exclui nada e não clica em "Concluir Cadastro". Pergunta de confirmação é
 * sempre respondida NÃO.
 */
export async function consultClient(page: Page, job: RobotJob): Promise<ConsultResult> {
  const dialogs: string[] = [];
  const onDialog = (dialog: { message(): string; type(): string; accept(): Promise<void>; dismiss(): Promise<void> }) => {
    dialogs.push(dialog.message());
    void (dialog.type() === 'confirm' ? dialog.dismiss() : dialog.accept()).catch(() => undefined);
  };
  page.on('dialog', onDialog);

  try {
    return await runConsult(page, job, dialogs);
  } catch (error) {
    if (error instanceof SessionLostError) {
      return { status: 'session_lost', message: 'A sessão do CAIXA Aqui caiu durante a consulta.' };
    }

    const message = error instanceof Error ? error.message : String(error);
    return { status: 'needs_review', message: `Erro inesperado do robô na consulta: ${message.slice(0, 500)}` };
  } finally {
    page.off('dialog', onDialog);
  }
}

async function runConsult(page: Page, job: RobotJob, dialogs: string[]): Promise<ConsultResult> {
  const cpf = (job.data['CPF do Cliente'] || job.clientCpf).replace(/\D/g, '');
  await openCadastroScreen(page);

  if ((await markControls(page, 'cpf-consulta', CPF_CONSULTA)) === 0) {
    return { status: 'needs_review', message: 'Não encontrei o campo "CPF do Cliente" na tela de cadastro.' };
  }

  await page.locator('[data-robo="cpf-consulta#0"]').fill(cpf);
  await clickAndWait(page, (await markButtonNear(page, 'cpf-consulta#0', /^Consultar$/i))
    ? '[data-robo="cpf-consulta#0-botao"]'
    : 'text=Consultar');
  await ensureLoggedIn(page);

  const blocked = findBlockedMessage(await bodyText(page), dialogs);
  if (blocked) {
    return { status: 'blocked', message: blocked };
  }

  const identification = await passPositiveIdentification(page, job.data, dialogs);
  if (identification) {
    return { status: identification.status === 'blocked' ? 'blocked' : 'needs_review', message: identification.message };
  }

  if (!(await hasFormField(page))) {
    const error = findErrorMessage(dialogs);
    return {
      status: 'needs_review',
      message: error ? `O CAIXA Aqui respondeu: ${error}` : 'Depois de consultar o CPF a tela não mostrou o formulário de cadastro.',
    };
  }

  if (await servedByOtherAgreement(page, dialogs)) {
    return { status: 'blocked', message: OTHER_AGREEMENT_MESSAGE };
  }

  const prefilled = await looksAlreadyRegistered(page);
  const snapshot: ConsultSnapshot = {
    prefilled,
    fields: [],
    formalIncomes: '',
    informalIncomes: '',
    partsRead: 0,
    stoppedReason: null,
  };

  for (let part = 1; part <= 8; part += 1) {
    const fields = await page.evaluate(VISIBLE_FIELDS).catch(() => [] as Array<{ label: string; value: string }>);
    snapshot.fields.push(...fields.map((field) => ({ label: `Parte ${part} · ${field.label}`, value: field.value })));
    const incomes = await page.evaluate(INCOME_LINKS).catch(() => null);

    if (incomes?.formal.text) snapshot.formalIncomes = incomes.formal.text.slice(0, 2000);
    if (incomes?.informal.text) snapshot.informalIncomes = incomes.informal.text.slice(0, 2000);
    snapshot.partsRead = part;

    if (!prefilled) {
      break; // CPF novo: não há o que ler nas outras partes
    }

    if (await markButton(page, 'concluir-consulta', FINISH_BUTTON)) {
      break; // chegou no fim: NÃO clica em "Concluir Cadastro"
    }

    if (!(await markNextArrow(page))) {
      snapshot.stoppedReason = `não achei a seta ">" depois da parte ${part}`;
      break;
    }

    const before = await bodyText(page);
    let dialogsBefore = dialogs.length;
    await clickAndWait(page, '[data-robo="proxima-parte"]');
    await ensureLoggedIn(page);

    // A Caixa pediu uma lista que está vazia no cadastro dela: escolhe uma opção
    // só na tela (não salva nada) e tenta a seta de novo, até 3 vezes.
    for (let attempt = 0; attempt < 3 && (await bodyText(page)) === before; attempt += 1) {
      const message = dialogs.slice(dialogsBefore).join(' / ');

      if (!REQUIRED_FIELD_DIALOG.test(message)) {
        break;
      }

      const picks = await page.evaluate(MARK_EMPTY_SELECTS, message).catch(() => []);

      if (picks.length === 0) {
        break;
      }

      for (const pick of picks) {
        await page.locator(pick.selector).selectOption(pick.value).catch(() => undefined);
        await settle(page);
        (snapshot.chosenOnScreen ??= []).push({ label: pick.label || 'campo', value: pick.text });
      }

      if (!(await markNextArrow(page))) {
        break;
      }

      dialogsBefore = dialogs.length;
      await clickAndWait(page, '[data-robo="proxima-parte"]');
      await ensureLoggedIn(page);
    }

    if ((await bodyText(page)) === before) {
      const reason = dialogs.slice(dialogsBefore).join(' / ');
      snapshot.stoppedReason = `a Caixa não deixou avançar da parte ${part}${reason ? ` (${reason})` : ''}`;
      break;
    }
  }

  if (!prefilled) {
    return {
      status: 'not_registered',
      message: 'O CPF ainda não tem cadastro no CAIXA Aqui: o formulário abriu vazio.',
      snapshot,
    };
  }

  // Mês e ano do comprovante são dois campos na mesma linha.
  const proofParts = snapshot.fields.filter((field) => /Comprovante Resid/i.test(field.label)).map((field) => field.value);
  const proof = proofParts.length > 0 ? { value: proofParts.join('/') } : null;
  const summary = [
    'O CPF já tem cadastro no CAIXA Aqui.',
    proof ? `Comprovante de residência na Caixa: ${proof.value}.` : '',
    // Parou antes das rendas: não dá para dizer que não tem renda.
    ...(snapshot.stoppedReason && !snapshot.formalIncomes && !snapshot.informalIncomes
      ? ['Não cheguei nas rendas, então não sei se há renda cadastrada.']
      : [
          snapshot.formalIncomes ? 'Tem renda formal cadastrada.' : 'Sem renda formal cadastrada.',
          snapshot.informalIncomes ? 'Tem renda informal cadastrada.' : 'Sem renda informal cadastrada.',
        ]),
    snapshot.stoppedReason ? `Parei antes do fim: ${snapshot.stoppedReason}.` : '',
    snapshot.chosenOnScreen?.length
      ? `Para avançar, escolhi só na tela (não salvei): ${snapshot.chosenOnScreen.map((item) => `${item.label} = ${item.value}`).join('; ')}. Esse campo está vazio no cadastro da Caixa.`
      : '',
    'Nada foi alterado.',
  ]
    .filter(Boolean)
    .join(' ');

  return { status: 'completed', message: summary, snapshot };
}

const REQUIRED_ON_SCREEN = [
  'Nome do Cliente Completo',
  'Data de Nascimento',
  'Nome da Mãe',
  'CEP',
  'Número',
  'Telefone Celular Número',
  'E-mail',
  'Código e Nome da Agência',
];

/**
 * Campos obrigatórios com valor que o robô não achou na tela. Se ele parou no
 * meio (CEP que a Caixa não achou, regra da Caixa ou a seta ">" não avançou),
 * o resto do formulário nem apareceu: o motivo real já foi dito, e acusar os
 * campos das partes seguintes (ex.: "Código e Nome da Agência") só confunde.
 */
export function requiredMissingOnScreen(
  value: (field: string) => string,
  done: ReadonlySet<string>,
  options: { stoppedEarly: boolean },
): string[] {
  if (options.stoppedEarly) {
    return [];
  }

  return REQUIRED_ON_SCREEN.filter((field) => value(field) && !done.has(field));
}

/** "SN", "S/N", "S.N.", "SEM NUMERO": endereço sem número. */
export function isWithoutNumber(value: string): boolean {
  return /^(S\.?\s*\/?\s*N\.?|SEM\s*N(UMERO|º|O)?)$/i.test(value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim());
}

const STREET_TYPE_ALIASES: Record<string, string> = {
  R: 'RUA', AV: 'AVENIDA', AVN: 'AVENIDA', TV: 'TRAVESSA', TR: 'TRAVESSA', TRAV: 'TRAVESSA', AL: 'ALAMEDA',
  ROD: 'RODOVIA', EST: 'ESTRADA', ESTR: 'ESTRADA', PC: 'PRACA', PCA: 'PRACA', PRC: 'PRACA',
  VL: 'VILA', LOT: 'LOTEAMENTO', CJ: 'CONJUNTO', CONJ: 'CONJUNTO', QD: 'QUADRA', Q: 'QUADRA',
  SIT: 'SITIO', FAZ: 'FAZENDA', CH: 'CHACARA', BC: 'BECO', LD: 'LADEIRA', CAM: 'CAMINHO',
};
const RURAL = /\b(ZONA RURAL|SITIO|FAZENDA|LOCALIDADE|POVOADO|ASSENTAMENTO|COMUNIDADE|DISTRITO|AREA RURAL)\b/;

/**
 * Tipo de logradouro (uma das opções da Caixa) e o nome sem ele, pelo endereço lido.
 * "SITIO SAO JOSE" → SÍTIO + "SAO JOSE"; "AV. BRASIL" → AVENIDA + "BRASIL";
 * sem tipo no endereço: SÍTIO se for zona rural, senão RUA.
 */
export function splitStreetType(street: string, district: string, options: string[]): { type?: string; name: string } {
  const written = writtenStreetType(street, options);
  if (written) {
    return written;
  }

  const type = RURAL.test(streetKey(`${street} ${district}`)) ? 'SITIO' : 'RUA';
  return { type: options.find((text) => streetKey(text) === type), name: street };
}

const streetKey = (text: string) =>
  text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toUpperCase();

/** Só o tipo que está escrito no começo do endereço; sem tipo escrito, undefined. */
function writtenStreetType(street: string, options: string[]): { type: string; name: string } | undefined {
  const words = street.trim().split(/\s+/).filter(Boolean);
  const plain = streetKey(street);
  const choices = options.map((text) => ({ text, key: streetKey(text) })).filter((option) => option.key);
  const option = (wanted: string) => choices.find((choice) => choice.key === wanted)?.text;

  // Opção escrita por extenso no começo (ignora siglas curtas como "A" = ÁREA).
  const direct = choices
    .filter((choice) => choice.key.length >= 3 && plain.startsWith(`${choice.key} `))
    .sort((a, b) => b.key.length - a.key.length)[0];
  if (direct) {
    return { type: direct.text, name: words.slice(direct.key.split(' ').length).join(' ') };
  }

  const alias = STREET_TYPE_ALIASES[streetKey(words[0] ?? '').replace(/[.:]$/, '')];
  const aliased = alias ? option(alias) : undefined;
  if (aliased && words.length > 1) {
    return { type: aliased, name: words.slice(1).join(' ') };
  }

  return undefined;
}

/**
 * Tipo para um endereço que já está na Caixa sem ele: o escrito na própria rua ou, se o CEP
 * e o nome da rua forem os da proposta, o da proposta. Sem fonte, undefined (não chuta).
 */
export function streetTypeForExisting(
  existing: { street: string; cep: string },
  proposal: { street: string; cep: string; type: string },
  options: string[],
): string | undefined {
  const current = writtenStreetType(existing.street, options);
  if (current) {
    return current.type;
  }

  const digits = (text: string) => text.replace(/\D/g, '');
  const typed = proposal.type.trim();
  const full = typed && !streetKey(proposal.street).startsWith(`${streetKey(typed)} `) ? `${typed} ${proposal.street}` : proposal.street;
  const written = writtenStreetType(full, options);
  const name = streetKey(existing.street);

  // A leitura às vezes traz uma sobra antes do nome ("NA DAS FLORES"): basta terminar igual.
  return written && name && digits(existing.cep) && digits(existing.cep) === digits(proposal.cep) &&
    ` ${streetKey(written.name)}`.endsWith(` ${name}`)
    ? written.type
    : undefined;
}
