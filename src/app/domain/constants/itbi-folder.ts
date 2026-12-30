import { classifyIncomeDocument } from './income-validation-documents.js';
import type { ItbiData, ItbiParty } from './itbi-espelho.js';

/**
 * Pasta do ITBI: o que cada prefeitura pede, qual anexo da proposta serve para
 * cada item e o que dá para conferir sozinho.
 *
 * As exigências vêm dos próprios formulários das prefeituras (public/itbi no
 * site). Quem confirma cada documento é sempre a pessoa: aqui só se sugere.
 */

export type ItbiItemKey =
  | 'requerimento'
  | 'declaracao'
  | 'oficio'
  | 'comprador_identidade'
  | 'comprador_certidao'
  | 'comprador_residencia'
  | 'vendedor_identidade'
  | 'vendedor_certidao'
  | 'vendedor_residencia'
  | 'vendedor_empresa'
  | 'matricula'
  | 'laudo'
  | 'contrato'
  | 'iptu'
  | 'cnd'
  | 'outros';

export interface ItbiItemRule {
  key: ItbiItemKey;
  label: string;
  required: boolean;
  /** Tem que vir assinado: a tela pede para conferir a assinatura. */
  signed?: boolean;
  hint?: string;
  /** Idade máxima, em dias, da data de emissão. */
  maxAgeDays?: number;
}

/** Na ordem em que entram no arquivo único. */
export const ITBI_ITEM_KEYS: ItbiItemKey[] = [
  'requerimento', 'declaracao', 'oficio',
  'comprador_identidade', 'comprador_certidao', 'comprador_residencia',
  'vendedor_empresa', 'vendedor_identidade', 'vendedor_certidao', 'vendedor_residencia',
  'matricula', 'laudo', 'contrato', 'iptu', 'cnd', 'outros',
];

interface CityRule {
  required: ItbiItemKey[];
  matriculaDays: number;
  link?: string;
  notes?: string;
  hints?: Partial<Record<ItbiItemKey, string>>;
}

/** Regra do escritório quando o formulário da prefeitura não diz o prazo. */
const DEFAULT_MATRICULA_DAYS = 30;
const CND_DAYS = 90;

const CITY_RULES: Record<string, CityRule> = {
  FORTALEZA: {
    required: [],
    matriculaDays: 90,
    link: 'https://www.sefin.fortaleza.ce.gov.br/',
    notes: 'Documentos legíveis, coloridos, em PDF ou JPEG.',
    hints: { declaracao: 'No financiamento, Fortaleza pede a declaração da CAIXA ou o carimbo com os valores no requerimento.' },
  },
  CAUCAIA: { required: ['declaracao'], matriculaDays: 90, link: 'https://sefin.caucaia.ce.gov.br/' },
  EUSEBIO: { required: ['declaracao', 'contrato', 'cnd'], matriculaDays: DEFAULT_MATRICULA_DAYS },
  ITAITINGA: { required: ['declaracao', 'contrato', 'iptu'], matriculaDays: DEFAULT_MATRICULA_DAYS },
  MARACANAU: { required: ['declaracao'], matriculaDays: DEFAULT_MATRICULA_DAYS },
  PACAJUS: { required: ['oficio', 'contrato'], matriculaDays: DEFAULT_MATRICULA_DAYS },
  PACATUBA: { required: ['contrato', 'cnd'], matriculaDays: 30 },
  HORIZONTE: { required: [], matriculaDays: DEFAULT_MATRICULA_DAYS },
  BARREIRA: { required: [], matriculaDays: DEFAULT_MATRICULA_DAYS },
};

export function normalizeItbiCity(city: string): string {
  return plain(city).replace(/[\s/]+ce$/, '').replace(/[^a-z' ]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
}

export function itbiCityRule(city: string): CityRule & { known: boolean } {
  const rule = CITY_RULES[normalizeItbiCity(city)];
  return rule ? { ...rule, known: true } : { required: [], matriculaDays: DEFAULT_MATRICULA_DAYS, known: false };
}

const married = (parties: ItbiParty[]) => parties.some((party) => /casad|uni[aã]o est/i.test(party.estadoCivil));
const unknownCivil = (parties: ItbiParty[]) => !parties.length || parties.some((party) => !party.estadoCivil.trim());
const isCompany = (party: ItbiParty) => party.cpfCnpj.replace(/\D/g, '').length === 14;

/** Itens da pasta para esta proposta, na ordem do arquivo único. */
export function itbiItems(data: ItbiData, city: string): ItbiItemRule[] {
  const rule = itbiCityRule(city);
  const has = (key: ItbiItemKey) => rule.required.includes(key);
  const people = data.transmitentes.filter((party) => !isCompany(party));
  const company = data.transmitentes.some(isCompany);
  const onlyCompany = company && people.length === 0;
  const civil = (parties: ItbiParty[]) =>
    married(parties) ? 'Pede a certidão porque está como casado(a) ou em união estável.' : unknownCivil(parties) ? 'Estado civil não informado: se não for casado(a), marque "Não precisa".' : undefined;

  const items: ItbiItemRule[] = [
    { key: 'requerimento', label: 'Requerimento de ITBI assinado', required: true, signed: true },
    { key: 'declaracao', label: 'Declaração de ITBI assinada pela agência', required: has('declaracao'), signed: true, hint: rule.hints?.declaracao },
    { key: 'oficio', label: 'Ofício (SFH) assinado pela agência', required: has('oficio'), signed: true },
    { key: 'comprador_identidade', label: 'RG ou CNH e CPF do comprador', required: true },
    { key: 'comprador_certidao', label: 'Certidão de casamento do comprador', required: married(data.adquirentes) || unknownCivil(data.adquirentes), hint: civil(data.adquirentes) },
    { key: 'comprador_residencia', label: 'Comprovante de endereço do comprador', required: true },
    { key: 'vendedor_empresa', label: 'CNPJ e contrato social da empresa vendedora', required: company },
    { key: 'vendedor_identidade', label: onlyCompany ? 'RG ou CNH e CPF do representante da empresa' : 'RG ou CNH e CPF do vendedor', required: true },
    { key: 'vendedor_certidao', label: 'Certidão de casamento do vendedor', required: !onlyCompany && (married(people) || unknownCivil(people)), hint: onlyCompany ? undefined : civil(people) },
    { key: 'vendedor_residencia', label: onlyCompany ? 'Comprovante de endereço do representante' : 'Comprovante de endereço do vendedor', required: normalizeItbiCity(city) !== 'PACATUBA' },
    { key: 'matricula', label: 'Matrícula atualizada do imóvel', required: true, maxAgeDays: rule.matriculaDays },
    { key: 'laudo', label: 'Laudo de avaliação', required: true },
    { key: 'contrato', label: 'Contrato de compra e venda ou minuta', required: has('contrato') },
    { key: 'iptu', label: 'IPTU', required: has('iptu'), hint: has('iptu') ? 'A prefeitura pede o IPTU em dia.' : undefined },
    { key: 'cnd', label: 'Certidão negativa de débitos do município', required: has('cnd'), maxAgeDays: CND_DAYS },
    { key: 'outros', label: 'Outros documentos', required: false },
  ];

  // O que não se aplica nem aparece; o opcional continua à mão.
  return items.filter((item) => item.required || !['oficio', 'comprador_certidao', 'vendedor_certidao', 'vendedor_empresa'].includes(item.key));
}

// ---- Qual anexo é o quê ------------------------------------------------------

export type ItbiDocumentKind =
  | 'requerimento' | 'declaracao' | 'oficio' | 'identidade' | 'casamento' | 'residencia'
  | 'empresa' | 'matricula' | 'laudo' | 'contrato' | 'iptu' | 'cnd' | 'outro';

const RULES: Array<{ kind: ItbiDocumentKind; pattern: RegExp }> = [
  { kind: 'oficio', pattern: /\boficio\b/ },
  { kind: 'declaracao', pattern: /declaracao (de |do |para )?itbi|itbi.{0,20}\bdeclaracao\b|declaracao itbi/ },
  { kind: 'requerimento', pattern: /requerimento (de |do |para )?(avaliacao (de |do ))?itbi|\bitbi\b.{0,40}requerimento|declaracao de transacao imobiliaria|\bdti\b|guia de informacao.{0,20}itbi|^itbi\b/ },
  { kind: 'laudo', pattern: /\blaudo\b|avaliacao de engenharia|dados da atribuicao de valor/ },
  { kind: 'cnd', pattern: /certidao negativa|\bcnd\b|certidao (positiva com efeito|de debitos)/ },
  { kind: 'iptu', pattern: /\biptu\b|imposto predial/ },
  { kind: 'contrato', pattern: /contrato (particular )?(de )?(promessa (de )?)?(compra|venda|compromisso)|minuta|compromisso de compra|contrato de financiamento/ },
  // Conta de internet, telefone e energia no modelo novo de nota fiscal.
  { kind: 'residencia', pattern: /\bdanf ?com\b|\bdanf ?3e\b|nota fiscal.{0,30}(comunicacao|energia eletrica)/ },
  { kind: 'casamento', pattern: /certidao de casamento|casamento|uniao estavel/ },
  { kind: 'empresa', pattern: /contrato social|cartao (do )?cnpj|comprovante de inscricao e de situacao cadastral|estatuto|alteracao contratual|certificado.{0,30}microempreendedor/ },
  { kind: 'matricula', pattern: /\bmatricula\b.{0,40}(imovel|atualizada|cartorio)|^matricula|registro (geral )?de imoveis|inteiro teor|onus reais/ },
];

export function plain(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Pelo nome do arquivo; sem pista, pelo começo do texto lido. */
export function classifyItbiDocument(filename: string, text = ''): ItbiDocumentKind {
  const find = (value: string) => RULES.find((rule) => rule.pattern.test(value))?.kind;
  const name = plain(filename.replace(/\.[a-z0-9]{2,5}$/i, ''));
  // Espelho, simulação e ficha trazem quase todas estas palavras e não vão para a prefeitura.
  if (/espelho|simula|ficha cadastro/.test(name)) return 'outro';
  const byName = find(name) ?? fromIncome(classifyIncomeDocument(filename));
  if (byName) return byName;
  const incomeKind = classifyIncomeDocument(filename, text);
  if (['simulacao', 'ficha_cadastro', 'contracheque', 'imposto_renda', 'extrato_bancario', 'darf', 'beneficio_inss', 'fgts'].includes(incomeKind)) return 'outro';
  // No texto vale o que aparece primeiro (o título): uma matrícula também fala de casamento e de IPTU.
  const start = plain(text.slice(0, 1500));
  const [first] = RULES.map((rule) => ({ kind: rule.kind, at: start.search(rule.pattern) }))
    .filter((item) => item.at >= 0)
    .sort((a, b) => a.at - b.at);
  return first?.kind ?? fromIncome(incomeKind) ?? 'outro';
}

function fromIncome(kind: string): ItbiDocumentKind | undefined {
  if (kind === 'identidade') return 'identidade';
  if (kind === 'comprovante_residencia') return 'residencia';
  if (kind === 'imovel') return 'matricula';
  return undefined;
}

// ---- O que a leitura achou ---------------------------------------------------

/** Só o resultado da conferência fica guardado, nunca o texto do documento. */
export interface ItbiReading {
  /** Muda quando os dados da proposta mudam: a leitura antiga deixa de valer. */
  version: string;
  readable: boolean;
  kind: ItbiDocumentKind;
  buyers: number[];
  sellers: number[];
  matricula: boolean;
  /** Data mais recente que não está no futuro (AAAA-MM-DD). */
  latestDate: string | null;
  /** "Validade" escrita no documento. */
  validUntil: string | null;
  digitalSignature: boolean;
}

function mentions(text: string, cpfs: Set<string>, party: ItbiParty): boolean {
  const digits = party.cpfCnpj.replace(/\D/g, '');
  if (digits && cpfs.has(digits)) return true;
  const words = plain(party.nome).split(' ').filter((word) => word.length > 2);
  if (words.length < 2) return false;
  // O nome inteiro perto um do outro; uma palavra pode ter saído errada na leitura da foto.
  const at = text.indexOf(words[0]!);
  if (at < 0) return false;
  for (let start = at; start >= 0; start = text.indexOf(words[0]!, start + 1)) {
    const near = new Set(text.slice(start, start + party.nome.length + 30).split(/[^a-z0-9]+/));
    const missing = words.filter((word) => !near.has(word)).length;
    if (missing === 0 || (missing === 1 && words.length >= 4)) return true;
  }
  return false;
}

function isoDate(day: string, month: string, year: string): string | null {
  const iso = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  const date = new Date(`${iso}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso) ? iso : null;
}

const MONTHS = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

function datesIn(text: string): string[] {
  const numeric = [...text.matchAll(/\b(\d{1,2})[/ ](\d{1,2})[/ ]((?:19|20)\d{2})\b/g)].map((item) => isoDate(item[1]!, item[2]!, item[3]!));
  const written = [...text.matchAll(/\b(\d{1,2}) de ([a-z]+) de ((?:19|20)\d{2})\b/g)].map((item) => {
    const month = MONTHS.indexOf(item[2]!) + 1;
    return month ? isoDate(item[1]!, String(month), item[3]!) : null;
  });
  return [...numeric, ...written].filter((date): date is string => Boolean(date));
}

export function readItbiDocument(input: {
  filename: string;
  text: string;
  digitalSignature: boolean;
  data: ItbiData;
  version: string;
  today: string;
}): ItbiReading {
  const text = plain(input.text);
  const cpfs = new Set([...input.text.matchAll(/\d{2,3}[.\s]?\d{3}[.\s]?\d{3}(?:[/\s]?\d{4})?[-.\s]?\d{2}/g)].map((item) => item[0].replace(/\D/g, '')));
  const found = (parties: ItbiParty[]) => parties.flatMap((party, index) => (mentions(text, cpfs, party) ? [index] : []));
  const matricula = input.data.imovel.matricula.replace(/\D/g, '').replace(/^0+/, '');
  const numbers = new Set([...input.text.matchAll(/\d[\d.]*/g)].map((item) => item[0].replace(/\D/g, '').replace(/^0+/, '')));
  const validity = text.match(/(?:validade|valida ate|valido ate)[^0-9]{0,40}(\d{1,2})[/ ](\d{1,2})[/ ]((?:19|20)\d{2})/);

  return {
    version: input.version,
    readable: text.length >= 40,
    kind: classifyItbiDocument(input.filename, input.text),
    buyers: found(input.data.adquirentes),
    sellers: found(input.data.transmitentes),
    matricula: matricula.length >= 2 && numbers.has(matricula),
    latestDate: datesIn(text).filter((date) => date <= input.today).sort().at(-1) ?? null,
    validUntil: validity ? isoDate(validity[1]!, validity[2]!, validity[3]!) : null,
    digitalSignature: input.digitalSignature || /assinado (digitalmente|eletronicamente|de forma digital)|assinatura (digital|eletronica)|icp brasil|assinador iti/.test(text),
  };
}

// ---- Sugestão e conferência --------------------------------------------------

export type ItbiScope = 'proposal' | 'income_validation' | 'seller' | 'property' | 'email';

/** Item em que o documento entra sozinho; null fica fora até alguém escolher. */
export function suggestItbiItem(document: { filename: string; scope: ItbiScope; reading?: ItbiReading }): ItbiItemKey | null {
  const { reading } = document;
  const byName = classifyItbiDocument(document.filename);
  const kind = byName !== 'outro' ? byName : reading?.kind ?? 'outro';
  // De quem é: vale quem aparece no documento; sem isso, a aba em que foi anexado.
  const isSeller =
    reading && reading.buyers.length + reading.sellers.length > 0 && (!reading.buyers.length || !reading.sellers.length)
      ? reading.sellers.length > 0
      : document.scope === 'seller' || /vendedor|vendedora|transmitente/.test(plain(document.filename));
  const who = isSeller ? 'vendedor' : 'comprador';

  switch (kind) {
    case 'identidade': return `${who}_identidade`;
    case 'casamento': return `${who}_certidao`;
    case 'residencia': return `${who}_residencia`;
    case 'empresa': return isSeller ? 'vendedor_empresa' : null;
    case 'outro': return null;
    default: return kind;
  }
}

export interface ItbiFinding {
  level: 'ok' | 'warn';
  text: string;
}

const brDate = (iso: string) => iso.split('-').reverse().join('/');
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
const firstName = (party: ItbiParty) => party.nome.trim() || party.cpfCnpj;

/** O que a leitura confirma ou estranha em um item. */
export function itbiFindings(rule: ItbiItemRule, readings: Array<ItbiReading | undefined>, data: ItbiData, today: string): ItbiFinding[] {
  if (!readings.length) return [];
  const findings: ItbiFinding[] = [];
  const read = readings.filter((item): item is ItbiReading => Boolean(item?.readable));
  const unreadable = readings.filter((item) => item && !item.readable).length;
  const pending = readings.filter((item) => !item).length;

  if (unreadable) findings.push({ level: 'warn', text: unreadable === 1 ? 'Um arquivo não deu para ler: confira abrindo.' : `${unreadable} arquivos não deram para ler: confira abrindo.` });

  if (read.length) {
    const people = (parties: ItbiParty[], key: 'buyers' | 'sellers') => {
      const seen = new Set(read.flatMap((item) => item[key]));
      for (const [index, party] of parties.entries()) {
        if (!firstName(party)) continue;
        if (seen.has(index)) findings.push({ level: 'ok', text: `Achei ${firstName(party)}.` });
        // Com arquivo ilegível ou por ler, pode estar nele.
        else if (!pending && !unreadable) findings.push({ level: 'warn', text: `Não achei ${firstName(party)}.` });
      }
    };
    const { key } = rule;
    const people_ = data.transmitentes.filter((party) => !isCompany(party));

    if (['requerimento', 'declaracao', 'oficio', 'contrato', 'comprador_identidade'].includes(key)) people(data.adquirentes, 'buyers');
    if (key === 'vendedor_empresa' || key === 'contrato' || (key === 'vendedor_identidade' && people_.length === data.transmitentes.length)) people(data.transmitentes, 'sellers');

    if (key === 'matricula' || key === 'laudo') {
      if (data.imovel.matricula) {
        const ok = read.some((item) => item.matricula);
        if (ok) findings.push({ level: 'ok', text: `Matrícula ${data.imovel.matricula} confere.` });
        else if (!pending) findings.push({ level: 'warn', text: `Não achei o número da matrícula (${data.imovel.matricula}).` });
      } else {
        findings.push({ level: 'warn', text: 'A proposta não tem o número da matrícula (vem do espelho): confira abrindo.' });
      }
    }

    if (rule.maxAgeDays) {
      const latest = read.map((item) => item.latestDate).filter((date): date is string => Boolean(date)).sort().at(-1);
      if (!latest) findings.push({ level: 'warn', text: 'Não achei a data de emissão.' });
      else {
        const age = daysBetween(latest, today);
        findings.push(
          age > rule.maxAgeDays
            ? { level: 'warn', text: `Data mais recente: ${brDate(latest)}. Passou dos ${rule.maxAgeDays} dias.` }
            : { level: 'ok', text: `Data mais recente: ${brDate(latest)} (limite de ${rule.maxAgeDays} dias).` },
        );
      }
    }

    if (key === 'laudo' || key === 'cnd') {
      const until = read.map((item) => item.validUntil).filter((date): date is string => Boolean(date)).sort().at(-1);
      if (until) findings.push(until < today ? { level: 'warn', text: `Venceu em ${brDate(until)}.` } : { level: 'ok', text: `Válido até ${brDate(until)}.` });
    }
  }

  if (rule.signed && !pending) {
    findings.push(
      readings.some((item) => item?.digitalSignature)
        ? { level: 'ok', text: 'Tem assinatura digital. Confira se é de quem deve assinar.' }
        : { level: 'warn', text: 'Confira a assinatura abrindo o arquivo: o sistema não reconhece assinatura à mão.' },
    );
  }

  return findings;
}
