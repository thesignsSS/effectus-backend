import { CEP_SAFE_SWAP, CEP_WITHOUT_VALID_STREET } from '../../domain/constants/caixa-consistency.js';
// Cópia do robô (robo-caixaaqui/src/cep-correios.ts) + conferência da Effectus no fim do arquivo.
/**
 * CEP que o CAIXA Aqui não conhece ("CEP não localizado"): procura na base dos
 * Correios (pelo ViaCEP, serviço público e gratuito com os dados dos Correios)
 * outros CEPs da mesma rua e escolhe pela faixa de número.
 *
 * Ex.: PROP-592, "I CONJUNTO CEARA", 920, CEP 60533-671 (não existe nos Correios):
 * a Avenida I tem 60533-672 (até 666, lado par) e 60533-674 (de 668 ao fim, lado par),
 * então o certo para o 920 é o 60533-674.
 *
 * Ex.: PROP-598, "B CONJ RES DOS ESCRITORES", CEP 60873-640 (não existe nos Correios):
 * Fortaleza tem dezenas de "Rua B"; a do Conjunto Residencial dos Escritores (Paupina)
 * é a 60873-565. O nome do conjunto decide qual Rua B é.
 */

export type CepAddress = {
  cep: string;
  street: string;
  number: string;
  district: string;
  city: string;
  uf: string;
};

export type ViaCepEntry = {
  cep: string;
  logradouro: string;
  complemento?: string;
  bairro: string;
  localidade: string;
  uf: string;
};

export type CepCandidate = { cep: string; street: string; district: string; range: string; score: number; sameEstate?: boolean; sameDistrict?: boolean };

type Fetcher = (url: string) => Promise<unknown>;

const VIACEP = 'https://viacep.com.br/ws';
const STREET_TYPES =
  /^(RUA|R|AVENIDA|AV|AVN|TRAVESSA|TV|TRAV|ALAMEDA|AL|ESTRADA|EST|RODOVIA|ROD|VILA|VL|PRACA|PC|LARGO|BECO|VIELA|PASSAGEM|LOTEAMENTO|CONJUNTO|QUADRA|SITIO|CORREGO)\b\.?\s*/;

/** Maiúsculas, sem acento nem pontuação. */
export function plain(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const digits = (text: string) => text.replace(/\D/g, '');
export const formatCep = (cep: string) => digits(cep).replace(/^(\d{5})(\d{3})$/, '$1-$2');

/** Palavras que só dizem que é conjunto/loteamento, não o nome dele. */
const ESTATE_WORDS =
  /^(CONJ|CONJUNTO|CJ|RES|RESID|RESIDENCIAL|HAB|HABITACIONAL|LOT|LOTEAMENTO|COND|CONDOMINIO|PARQUE|PQ|JARDIM|JD|VILA|NUCLEO|DO|DA|DE|DOS|DAS|E|[IVX]+|\d+)$/;
const ESTATE_START = /\s+(?:(?:DO|DA|DE|DOS|DAS)\s+)?(?:LOTEAMENTO|LOT|CONJUNTO|CONJ|CJ|RESIDENCIAL|RESID|RES|CONDOMINIO|COND|BAIRRO)\b.*$/;

/** Nome do conjunto/loteamento sem as palavras genéricas ("B CONJ RES DOS ESCRITORES" → ["ESCRITORES"]). */
export function estateWords(text: string): string[] {
  return plain(text)
    .split(' ')
    .filter((word) => word.length >= 3 && !ESTATE_WORDS.test(word));
}

/** O conjunto escrito no endereço ("B CONJ RES DOS ESCRITORES" → "CONJ RES DOS ESCRITORES"). */
export function estateOf(street: string): string {
  const text = plain(street).replace(STREET_TYPES, '');
  return text.match(ESTATE_START)?.[0].trim() ?? '';
}

/** Nome da rua sem o tipo (RUA, AV...) e sem o bairro grudado no fim ("I CONJUNTO CEARA" → "I"). */
export function streetCore(street: string, district = ''): string {
  let core = plain(street).replace(STREET_TYPES, '');
  const bairro = plain(district);

  if (bairro && core.endsWith(` ${bairro}`)) {
    core = core.slice(0, -bairro.length).trim();
    // 'Rua 236 do Conjunto Ceará I' sem o bairro fica '236 do': tira o 'do'.
    core = core.replace(/\s+(DO|DA|DE|DOS|DAS)$/, '').trim();
  }

  // "Rua 236 do Conjunto Ceará I" / "B CONJ RES DOS ESCRITORES": tira o conjunto do fim.
  core = core.replace(ESTATE_START, '').trim();
  return core;
}

/** O número cabe na faixa do Correios ("até 666 - lado par", "de 668 ao fim - lado par")? */
export function numberFits(range: string, number: string): boolean | undefined {
  const text = plain(range);
  const value = Number(digits(number));

  if (!text || !digits(number)) {
    return undefined;
  }

  if (/LADO PAR/.test(text) && value % 2 !== 0) return false;
  if (/LADO IMPAR/.test(text) && value % 2 === 0) return false;

  const between = text.match(/DE (\d+) (?:A|ATE) (\d+)/);
  if (between) return value >= Number(between[1]) && value <= Number(between[2]);

  const from = text.match(/DE (\d+) AO FIM/);
  if (from) return value >= Number(from[1]);

  const upTo = text.match(/ATE (\d+)/);
  if (upTo) return value <= Number(upTo[1]);

  return /LADO (PAR|IMPAR)/.test(text) ? true : undefined;
}

/** Ordena os CEPs da mesma rua: faixa de número que cabe, mesmo bairro, CEP parecido. */
export function rankCandidates(address: CepAddress, entries: ViaCepEntry[]): CepCandidate[] {
  const core = streetCore(address.street, address.district);
  const original = digits(address.cep);
  const district = plain(address.district);
  const city = plain(address.city);
  // Conjunto do endereço: o que veio na rua ou, se não veio, o bairro ("CONJUNTO CEARA").
  const estate = estateWords(estateOf(address.street) || (/\b(CONJ|CONJUNTO|CJ|LOT|LOTEAMENTO|RESIDENCIAL)\b/.test(district) ? district : ''));
  const seen = new Set<string>();
  const ranked: CepCandidate[] = [];

  for (const entry of entries) {
    const cep = digits(entry.cep);

    if (cep.length !== 8 || cep === original || seen.has(cep) || plain(entry.localidade) !== city) {
      continue;
    }

    const entryCore = streetCore(entry.logradouro, entry.bairro);

    if (!core || entryCore !== core) {
      continue; // outra rua
    }

    const range = entry.complemento ?? '';
    const fits = numberFits(range, address.number);

    if (fits === false) {
      continue; // a rua é a mesma, mas o número está em outro trecho
    }

    const entryDistrict = plain(entry.bairro);
    const sameDistrict = Boolean(district && (entryDistrict.includes(district) || district.includes(entryDistrict)));
    let score = fits ? 50 : 0;
    let sameEstate = false;

    if (estate.length > 0) {
      // "(Cj Res Marcos Freire)" no complemento ou "Conjunto Esperança" no bairro dos Correios.
      const entryEstate = new Set([...estateWords(range.replace(/\s-\s.*$/, '')), ...estateWords(entry.bairro)]);
      const named = /^\(/.test(range.trim()) || /\b(CONJ|CONJUNTO|CJ|LOT|LOTEAMENTO|RESIDENCIAL)\b/.test(entryDistrict);

      if (estate.some((word) => entryEstate.has(word))) {
        score += 40;
        sameEstate = true;
      } else if (named) {
        continue; // a mesma "Rua B", mas de outro conjunto
      }
    }

    // Rua de nome curto ("B", "10") existe em todo canto: só serve no mesmo bairro ou conjunto.
    if (core.length <= 2 && !sameDistrict && !sameEstate) {
      continue;
    }

    if (sameDistrict) score += 20;
    if (original && cep.slice(0, 5) === original.slice(0, 5)) score += 10;
    if (original) score -= Math.min(9, Math.abs(Number(cep) - Number(original)) / 1000);

    seen.add(cep);
    ranked.push({ cep, street: entry.logradouro, district: entry.bairro, range, score, sameEstate, sameDistrict });
  }

  // Achou a rua no conjunto certo: as de outros lugares não entram nem como reserva.
  const inEstate = ranked.filter((item) => item.sameEstate);
  return (inEstate.length > 0 ? inEstate : ranked).sort((a, b) => b.score - a.score);
}

async function viaCep(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  return response.ok ? response.json() : undefined;
}

const asEntries = (value: unknown): ViaCepEntry[] =>
  Array.isArray(value) ? (value as ViaCepEntry[]) : value && typeof value === 'object' && !('erro' in value) ? [value as ViaCepEntry] : [];

/**
 * Até `limit` CEPs dos Correios para o mesmo endereço, do mais provável para o menos.
 * Sem internet ou sem resultado: lista vazia (o robô avisa o admin).
 */
export async function findCepCandidates(address: CepAddress, limit = 4, fetcher: Fetcher = viaCep): Promise<CepCandidate[]> {
  const uf = plain(address.uf);
  const city = address.city.trim();

  if (uf.length !== 2 || city.length < 3) {
    return [];
  }

  let street = address.street;
  let district = address.district;

  // O CEP original pode existir nos Correios (só a Caixa não tem): usa a rua de lá.
  const original = digits(address.cep);
  if (original.length === 8) {
    const [known] = asEntries(await fetcher(`${VIACEP}/${original}/json/`).catch(() => undefined));
    if (known?.logradouro) {
      street = known.logradouro;
      district = known.bairro || district;
    }
  }

  const core = streetCore(street, district);
  if (!core) {
    return [];
  }

  const typed = plain(street).match(STREET_TYPES)?.[1];
  const queries = typed
    ? [`${typed === 'AV' || typed === 'AVN' ? 'AVENIDA' : typed === 'R' ? 'RUA' : typed} ${core}`]
    : [`RUA ${core}`, `AVENIDA ${core}`, `TRAVESSA ${core}`];
  if (core.length >= 3) queries.push(core);

  const entries: ViaCepEntry[] = [];
  for (const query of queries) {
    const url = `${VIACEP}/${uf}/${encodeURIComponent(city)}/${encodeURIComponent(query)}/json/`;
    entries.push(...asEntries(await fetcher(url).catch(() => undefined)));
  }

  return rankCandidates({ ...address, street, district }, entries).slice(0, limit);
}

// ---- Conferência do CEP na Effectus (antes do robô) ----------------------
// Cópia da busca do robô (robo-caixaaqui/src/cep-correios.ts): o robô roda em
// outro computador, com outro package. Mudou lá, mude aqui.

export type RegistrationCepCheck = {
  /** CEP dos Correios que substitui o lido (só quando a escolha é segura). */
  cep?: string;
  /** O que o operador precisa conferir. */
  alert?: string;
};

export interface RegistrationCepChecker {
  (address: CepAddress): Promise<RegistrationCepCheck>;
}

/**
 * O CEP lido existe nos Correios? Se não existe, procura o da mesma rua: troca
 * quando a escolha é segura (mesmo conjunto ou faixa de número que cabe) e
 * sempre deixa alerta para o operador conferir. Sem internet: não alerta.
 */
export async function checkRegistrationCep(address: CepAddress, fetcher: Fetcher = viaCep): Promise<RegistrationCepCheck> {
  const original = digits(address.cep);

  if (original.length !== 8) {
    return {};
  }

  const found = await fetcher(`${VIACEP}/${original}/json/`).catch(() => undefined);

  if (found === undefined || asEntries(found).length > 0) {
    return {}; // existe (ou o ViaCEP não respondeu: não atrapalha)
  }

  const shown = formatCep(original);
  const candidates = await findCepCandidates(address, 4, fetcher).catch(() => [] as CepCandidate[]);
  const [best] = candidates;
  const describe = (item: CepCandidate) =>
    `${formatCep(item.cep)} (${item.street}${item.range ? ` ${item.range.replace(/^\(|\)$/g, '')}` : ''}, ${item.district})`;

  if (best && (best.sameEstate || best.score >= 50 || candidates.length === 1)) {
    // Seguro: é o único CEP dos Correios para essa rua no mesmo bairro (a cidade já é a mesma).
    const safe = best.sameDistrict === true && candidates.filter((item) => item.sameDistrict).length === 1;
    return {
      cep: best.cep,
      alert: safe
        ? `o CEP ${shown} do comprovante não existe nos Correios: troquei pelo ${describe(best)}, ${CEP_SAFE_SWAP}`
        : `o CEP ${shown} do comprovante não existe nos Correios: troquei pelo ${describe(best)}. Confira e apague este alerta`,
    };
  }

  if (candidates.length > 0) {
    return {
      alert: `o CEP ${shown} não existe nos Correios. CEPs dos Correios para essa rua: ${candidates.map(describe).join(' / ')}. Corrija o CEP e apague este alerta`,
    };
  }

  return {
    alert: `o CEP ${shown} não existe nos Correios e ${CEP_WITHOUT_VALID_STREET}. Confira o comprovante, corrija o CEP e apague este alerta`,
  };
}
