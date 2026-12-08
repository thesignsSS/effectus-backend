import type { Page } from 'playwright';

/**
 * Acesso aos campos do formulário "Cadastro de Clientes" do CAIXA Aqui.
 *
 * O formulário é uma tabela: o nome do campo fica numa célula e o campo na
 * célula ao lado. Por isso o robô acha cada campo pelo texto da célula vizinha
 * (o mesmo que aparece na tela) e marca o elemento com `data-robo="<chave>"`
 * para o Playwright preencher. Se a Caixa mudar um texto, ajuste a regex aqui.
 */

export interface LabelQuery {
  /** Regex (texto) do nome do campo, comparado com o texto da célula sem espaços extras. */
  label: string;
  /** Só procura depois da primeira célula cujo texto casa com esta regex (ex.: título da seção). */
  after?: string;
  /** Título de seção sem célula de nome (ex.: "E-mail"): pega o primeiro campo depois dele. */
  heading?: boolean;
}

/**
 * O tsx (que roda o robô) acrescenta chamadas `__name(...)` nas funções que
 * mandamos para o navegador; sem isto elas quebram com "__name is not defined".
 */
async function shim(page: Page): Promise<void> {
  await page.evaluate('globalThis.__name = globalThis.__name || ((fn) => fn)');
}

const CONTROL_SELECTOR =
  'input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=image]):not([type=checkbox]):not([type=radio]), select, textarea';

/**
 * Marca os campos depois do nome indicado. Devolve quantos foram marcados
 * (`<chave>#0`, `<chave>#1`… para linhas com mais de um campo, como UF + Município).
 */
export async function markControls(page: Page, key: string, query: LabelQuery): Promise<number> {
  await shim(page);
  return page.evaluate(
    ({ key, query, controlSelector }) => {
      const normalize = (value: string | null) => (value ?? '').replace(/\s+/g, ' ').trim();
      const labelRegex = new RegExp(query.label, 'i');
      const cells = Array.from(document.querySelectorAll('td, th'));
      let start = 0;

      if (query.after) {
        const afterRegex = new RegExp(query.after, 'i');
        const anchor = cells.findIndex(
          (cell) => !cell.querySelector(controlSelector) && afterRegex.test(normalize((cell as HTMLElement).innerText)),
        );

        if (anchor < 0) {
          return 0;
        }

        start = anchor + 1;
      }

      document.querySelectorAll(`[data-robo^="${key}#"]`).forEach((element) => {
        element.removeAttribute('data-robo');
      });

      for (const cell of cells.slice(start)) {
        if (cell.querySelector(controlSelector) || !labelRegex.test(normalize((cell as HTMLElement).innerText))) {
          continue;
        }

        let controls: Element[] = [];

        if (query.heading) {
          const next = Array.from(document.querySelectorAll(controlSelector)).find(
            (control) => cell.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING,
          );
          controls = next ? [next] : [];
        } else {
          let sibling = cell.nextElementSibling;

          while (sibling) {
            const found = Array.from(sibling.querySelectorAll(controlSelector));

            if (found.length === 0 && normalize((sibling as HTMLElement).innerText)) {
              break; // próxima célula de nome na mesma linha
            }

            controls.push(...found);
            sibling = sibling.nextElementSibling;
          }
        }

        if (controls.length === 0) {
          continue;
        }

        controls.forEach((control, index) => control.setAttribute('data-robo', `${key}#${index}`));
        return controls.length;
      }

      return 0;
    },
    { key, query, controlSelector: CONTROL_SELECTOR },
  );
}

/** Marca o botão (ex.: "Consultar") que fica na mesma célula do campo marcado. */
export async function markButtonNear(page: Page, controlKey: string, text: RegExp): Promise<boolean> {
  await shim(page);
  return page.evaluate(
    ({ controlKey, source, flags }) => {
      const control = document.querySelector(`[data-robo="${controlKey}"]`);
      const regex = new RegExp(source, flags);
      const scope = control?.closest('td')?.parentElement ?? null;
      const button = Array.from(
        scope?.querySelectorAll('input[type=button], input[type=submit], button, a') ?? [],
      ).find((element) =>
        regex.test(((element as HTMLInputElement).value || element.textContent || '').trim()),
      );

      if (!button) {
        return false;
      }

      button.setAttribute('data-robo', `${controlKey}-botao`);
      return true;
    },
    { controlKey, source: text.source, flags: text.flags },
  );
}

/** Marca o primeiro botão visível cujo texto casa (ex.: "Concluir Cadastro"). */
export async function markButton(page: Page, key: string, text: RegExp, after?: RegExp): Promise<boolean> {
  await shim(page);
  return page.evaluate(
    ({ key, source, flags, afterSource }) => {
      const regex = new RegExp(source, flags);
      const normalize = (value: string | null) => (value ?? '').replace(/\s+/g, ' ').trim();
      let anchor: Element | undefined;

      if (afterSource) {
        const afterRegex = new RegExp(afterSource, 'i');
        anchor = Array.from(document.querySelectorAll('td, th, div, span, h1, h2, h3')).find(
          (element) => element.children.length === 0 && afterRegex.test(normalize((element as HTMLElement).innerText)),
        );

        if (!anchor) {
          return false;
        }
      }

      const button = Array.from(
        document.querySelectorAll('input[type=button], input[type=submit], button, a'),
      ).find((element) => {
        const label = normalize((element as HTMLInputElement).value || element.textContent);
        const isAfter = !anchor || Boolean(anchor.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING);
        return isAfter && regex.test(label) && (element as HTMLElement).offsetParent !== null;
      });

      if (!button) {
        return false;
      }

      button.setAttribute('data-robo', key);
      return true;
    },
    { key, source: text.source, flags: text.flags, afterSource: after?.source },
  );
}

/**
 * Seta ">" que leva para a próxima parte do formulário. Não temos o HTML dela,
 * então procura um elemento clicável com cara de "avançar".
 */
export async function markNextArrow(page: Page): Promise<boolean> {
  await shim(page);
  return page.evaluate(() => {
    const forward = /avan|prox|próx|next|seta|direit|continu|right|›|»|^>$/i;
    const backward = /volt|anterior|back|prev|menu|sair|esquer|left|‹|«|^<$/i;
    const candidates = Array.from(
      document.querySelectorAll('a, img, button, input[type=image], input[type=button], [onclick]'),
    ).filter((element) => (element as HTMLElement).offsetParent !== null);
    const describe = (element: Element) =>
      [
        element.getAttribute('src'),
        element.getAttribute('alt'),
        element.getAttribute('title'),
        element.id,
        element.getAttribute('class'),
        element.getAttribute('onclick'),
        element.getAttribute('href'),
        (element as HTMLInputElement).value,
        element.textContent,
      ]
        .filter(Boolean)
        .join(' ')
        .trim();
    const target = candidates
      .filter((element) => forward.test(describe(element)) && !backward.test(describe(element)))
      .sort((a, b) => b.getBoundingClientRect().left - a.getBoundingClientRect().left)[0];

    if (!target) {
      return false;
    }

    document.querySelectorAll('[data-robo="proxima-parte"]').forEach((element) => {
      element.removeAttribute('data-robo');
    });
    target.setAttribute('data-robo', 'proxima-parte');
    return true;
  });
}

/** Marca o checkbox cujo texto ao lado começa com `label` (Declaração de Propósitos). */
export async function markCheckbox(page: Page, key: string, label: string): Promise<boolean> {
  await shim(page);
  return page.evaluate(
    ({ key, label }) => {
      const simplify = (value: string) =>
        value.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toUpperCase();
      const wanted = simplify(label);

      for (const checkbox of Array.from(document.querySelectorAll('input[type=checkbox]'))) {
        let text = '';
        let node = checkbox.nextSibling;

        while (node && !(node instanceof HTMLInputElement) && text.length < 120) {
          text += ` ${node.textContent ?? ''}`;
          node = node.nextSibling;
        }

        const labelElement = checkbox.id ? document.querySelector(`label[for="${checkbox.id}"]`) : null;
        const candidate = simplify(labelElement?.textContent ?? text);

        if (candidate.startsWith(wanted)) {
          checkbox.setAttribute('data-robo', key);
          return true;
        }
      }

      return false;
    },
    { key, label },
  );
}

/** Marca o rádio SIM/NÃO da linha que contém `lineText` (Financiamento Habitacional). */
export async function markRadio(page: Page, key: string, lineText: string, option: 'SIM' | 'NÃO'): Promise<boolean> {
  await shim(page);
  return page.evaluate(
    ({ key, lineText, option }) => {
      const simplify = (value: string) =>
        value.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toUpperCase();
      const wantedLine = simplify(lineText);
      const wantedOption = simplify(option);

      // A linha pode estar no pai ou alguns níveis acima (span, div, td) do botão.
      const nearLine = (radio: Element) => {
        let node: Element | null = radio.parentElement;

        for (let level = 0; node && level < 4; level += 1, node = node.parentElement) {
          if (simplify(node.textContent ?? '').includes(wantedLine)) {
            return true;
          }
        }

        return false;
      };

      // Texto logo depois do botão até o próximo campo (" SIM", <label>SIM</label>...).
      const textAfter = (radio: Element) => {
        const id = (radio as HTMLInputElement).id;
        const label = id ? document.querySelector(`label[for="${id}"]`)?.textContent ?? '' : '';
        let text = '';
        let node = radio.nextSibling;

        while (node && !(node instanceof HTMLInputElement) && text.length < 30) {
          text += ` ${node.textContent ?? ''}`;
          node = node.nextSibling;
        }

        return simplify(`${label} ${text}`);
      };

      for (const radio of Array.from(document.querySelectorAll('input[type=radio]'))) {
        if (!nearLine(radio)) {
          continue;
        }

        const after = textAfter(radio);
        const value = simplify((radio as HTMLInputElement).value);

        // A Caixa usa value="true"/"false" no SIM/NÃO do Financiamento Habitacional.
        const boolValue = value === 'TRUE' ? 'SIM' : value === 'FALSE' ? 'NAO' : '';

        if (
          after.startsWith(wantedOption) ||
          value === wantedOption ||
          value === wantedOption[0] ||
          boolValue === wantedOption
        ) {
          radio.setAttribute('data-robo', key);
          return true;
        }
      }

      return false;
    },
    { key, lineText, option },
  );
}

export function simplify(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

/**
 * Escolhe a opção do select que melhor corresponde ao valor lido:
 * igual → única que começa com → única que contém. Ignora acentos e
 * maiúsculas. Se mais de uma opção servir (ex.: "CASADO (A)" sem o regime de
 * bens), não escolhe: devolve `ambiguous` para o admin decidir.
 */
export function pickOption(
  options: Array<{ value: string; text: string }>,
  wanted: string,
): { match?: { value: string; text: string }; ambiguous?: string[] } {
  const target = simplify(wanted);

  if (!target) {
    return {};
  }

  const usable = options.filter((option) => simplify(option.text) && option.value !== '');
  const exact = usable.find((option) => simplify(option.text) === target);

  if (exact) {
    return { match: exact };
  }

  const tiers = [
    usable.filter((option) => simplify(option.text).startsWith(target)),
    usable.filter((option) => target.startsWith(simplify(option.text))),
    usable.filter((option) => simplify(option.text).includes(target)),
  ];

  for (const tier of tiers) {
    if (tier.length === 1) {
      return { match: tier[0] };
    }

    if (tier.length > 1) {
      return { ambiguous: tier.map((option) => option.text.trim()) };
    }
  }

  return {};
}
