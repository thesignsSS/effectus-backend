/**
 * Leitura do "Espelho da Proposta" do SIOPI (PDF com texto) para preencher
 * os requerimentos de ITBI das prefeituras.
 *
 * O espelho é um relatório fixo: blocos numerados ("2.1 - Dados do
 * Participante - Vendedor (a)", "3 - IMÓVEL"...) com pares "Rótulo: valor".
 * Aqui só lemos o que está escrito; nada é estimado. Campo que o espelho não
 * traz volta vazio para ser preenchido na tela de conferência.
 */

export interface ItbiParty {
  nome: string;
  cpfCnpj: string;
  estadoCivil: string;
  documentoTipo: string;
  documentoNumero: string;
  documentoOrgao: string;
  documentoUf: string;
  documentoData: string;
  telefone: string;
  email: string;
  logradouro: string;
  numero: string;
  complemento: string;
  bairro: string;
  cidade: string;
  uf: string;
  cep: string;
}

export interface ItbiProperty {
  matricula: string;
  cartorio: string;
  inscricaoIptu: string;
  logradouro: string;
  numero: string;
  complemento: string;
  bairro: string;
  cidade: string;
  uf: string;
  cep: string;
  tipo: string;
  categoria: string;
  descricao: string;
  condominio: string;
  quadra: string;
  lote: string;
  areaTerreno: string;
  areaPrivativa: string;
  areaComum: string;
  areaTotal: string;
  fracaoIdeal: string;
}

export interface ItbiValues {
  compraVenda: string;
  financiado: string;
  naoFinanciado: string;
  recursosProprios: string;
  fgts: string;
  subsidio: string;
  orgaoFinanciador: string;
  /** "Valor Atribuído" da Avaliação de Engenharia (tabela "Tipo de Atribuição de Valor"). */
  avaliacao: string;
}

export interface ItbiData {
  numeroProposta: string;
  produto: string;
  /** Produto do Minha Casa Minha Vida (item de produto com "MCMV"). */
  pmcmv: boolean;
  naturezaTransacao: string;
  adquirentes: ItbiParty[];
  transmitentes: ItbiParty[];
  imovel: ItbiProperty;
  valores: ItbiValues;
}

export const EMPTY_ITBI_PARTY: ItbiParty = {
  nome: '',
  cpfCnpj: '',
  estadoCivil: '',
  documentoTipo: '',
  documentoNumero: '',
  documentoOrgao: '',
  documentoUf: '',
  documentoData: '',
  telefone: '',
  email: '',
  logradouro: '',
  numero: '',
  complemento: '',
  bairro: '',
  cidade: '',
  uf: '',
  cep: '',
};

export function emptyItbiData(): ItbiData {
  return {
    numeroProposta: '',
    produto: '',
    pmcmv: false,
    naturezaTransacao: 'COMPRA E VENDA',
    adquirentes: [],
    transmitentes: [],
    imovel: {
      matricula: '',
      cartorio: '',
      inscricaoIptu: '',
      logradouro: '',
      numero: '',
      complemento: '',
      bairro: '',
      cidade: '',
      uf: '',
      cep: '',
      tipo: '',
      categoria: '',
      descricao: '',
      condominio: '',
      quadra: '',
      lote: '',
      areaTerreno: '',
      areaPrivativa: '',
      areaComum: '',
      areaTotal: '',
      fracaoIdeal: '',
    },
    valores: {
      compraVenda: '',
      financiado: '',
      naoFinanciado: '',
      recursosProprios: '',
      fgts: '',
      subsidio: '',
      orgaoFinanciador: '',
      avaliacao: '',
    },
  };
}

/** O texto parece um espelho de proposta do SIOPI? */
export function looksLikeEspelho(text: string): boolean {
  return /Espelho da Proposta/i.test(text) && /IDENTIFICA[ÇC][ÃA]O DA PROPOSTA/i.test(text);
}

export function parseEspelhoText(rawText: string): ItbiData {
  const text = cleanText(rawText);
  const data = emptyItbiData();

  const header = sectionUntil(text, /^\s*2\s*-\s*PARTICIPANTE/im);
  data.numeroProposta = field(header, 'Número da Proposta');
  data.produto = field(header, 'Item de Produto');
  data.pmcmv = /MCMV/i.test(data.produto);

  for (const participant of participantSections(text)) {
    if (/vendedor/i.test(participant.role)) {
      data.transmitentes.push(readParty(participant.body));
    } else if (/proponente|comprador/i.test(participant.role)) {
      data.adquirentes.push(readParty(participant.body));
    }
  }

  data.imovel = readProperty(text);
  data.valores = readValues(text);

  if (data.valores.financiado) {
    data.valores.orgaoFinanciador = 'CAIXA ECONÔMICA FEDERAL';
  }

  return data;
}

// ---- Partes ---------------------------------------------------------------

function participantSections(text: string): Array<{ role: string; body: string }> {
  const heading = /^\s*\d+\.\d+\s*-\s*Dados do Participante\s*-\s*(.+)$/gim;
  const matches = [...text.matchAll(heading)];
  const end = text.search(/^\s*3\s*-\s*IM[ÓO]VEL\s*$/im);

  return matches.map((match, index) => {
    const start = (match.index ?? 0) + match[0].length;
    const next = matches[index + 1]?.index ?? (end > start ? end : text.length);
    return { role: match[1].trim(), body: text.slice(start, next) };
  });
}

function readParty(body: string): ItbiParty {
  const party = { ...EMPTY_ITBI_PARTY };
  const addressStart = body.search(/^\s*Endere[çc]o\s*$/im);
  const personal = addressStart >= 0 ? body.slice(0, addressStart) : body;
  const address = addressStart >= 0 ? body.slice(addressStart) : '';

  party.cpfCnpj = field(personal, 'CNPJ') || field(personal, 'CPF');
  party.nome = field(personal, 'Razão Social', { multiline: true }) || field(personal, 'Nome', { multiline: true });
  party.estadoCivil = field(personal, 'Estado Civil');
  party.telefone = field(personal, 'Telefone Celular') || field(personal, 'Telefone');
  party.email = field(personal, 'E-mail').toLowerCase();

  const identification = afterLabel(personal, 'Tipo de Identificação');
  if (identification) {
    party.documentoTipo = field(personal, 'Tipo de Identificação');
    party.documentoNumero = field(identification, 'Número');
    party.documentoOrgao = field(identification, 'Órgão Expedidor');
    party.documentoUf = field(identification, 'UF Emissora');
    party.documentoData = field(identification, 'Data Expedição');
  }

  if (address) {
    const tipo = field(address, 'Tipo de Logradouro');
    const logradouro = field(address, 'Logradouro', { multiline: true });
    party.logradouro = joinStreet(tipo, logradouro);
    party.numero = field(address, 'Número');
    party.complemento = field(address, 'Complemento');
    party.bairro = field(address, 'Bairro');
    party.cidade = field(address, 'Município');
    party.uf = field(address, 'UF');
    party.cep = formatCep(field(address, 'CEP'));
  }

  return party;
}

// ---- Imóvel ---------------------------------------------------------------

function readProperty(text: string): ItbiProperty {
  const property = emptyItbiData().imovel;
  const start = text.search(/^\s*3\s*-\s*IM[ÓO]VEL\s*$/im);

  if (start < 0) {
    return property;
  }

  const end = text.slice(start).search(/^\s*4\s*-\s*PESQUISA/im);
  const block = end > 0 ? text.slice(start, start + end) : text.slice(start);

  property.matricula = field(block, 'Matricula') || field(block, 'Matrícula');
  property.cartorio = field(block, 'Cartório', { multiline: true });

  const dados = afterLabel(block, '3.2 - Dados do Imóvel') ?? block;
  property.cep = formatCep(field(dados, 'CEP'));
  property.logradouro = joinStreet(field(dados, 'Tipo de Logradouro'), field(dados, 'Logradouro', { multiline: true }));
  property.numero = field(dados, 'Número');
  property.complemento = field(dados, 'Complemento');
  property.bairro = field(dados, 'Bairro');
  property.cidade = field(dados, 'Município');
  property.uf = field(dados, 'UF');
  property.inscricaoIptu = field(dados, 'Inscrição Municipal');

  property.areaPrivativa = formatArea(field(block, 'Área Privativa'));
  property.areaComum = formatArea(field(block, 'Área Comum'));
  property.areaTerreno = formatArea(field(block, 'Área Terreno'));
  property.fracaoIdeal = formatArea(field(block, 'Fração Ideal Terreno'));
  property.areaTotal = sumAreas(property.areaPrivativa, property.areaComum);

  property.categoria = stripCode(field(block, 'Categoria do Imóvel'));
  property.descricao = field(block, 'Descrição', { multiline: true });
  property.tipo = propertyKind(property.descricao, field(block, 'Tipo de Imóvel'));
  property.condominio = condominiumName(property.descricao);

  return property;
}

function propertyKind(description: string, rawType: string): string {
  const upper = description.toUpperCase();

  if (/APARTAMENTO|\bAPTO\b/.test(upper)) return 'Apartamento';
  if (/\bCASA\b/.test(upper)) return 'Casa';
  if (/TERRENO|\bLOTE\b/.test(upper)) return 'Terreno';
  if (/SALA|LOJA/.test(upper)) return 'Comercial';

  return stripCode(rawType);
}

function condominiumName(description: string): string {
  // "APARTAMENTO RESIDENCIAL DE nº 201" não é nome: procura primeiro condomínio/loteamento.
  for (const word of ['CONDOM[IÍ]NIO', 'LOTEAMENTO', 'RESIDENCIAL']) {
    const match = description.match(new RegExp(`\\b${word}\\s+(?!DE\\s+N|N[º°]?\\s*\\d)([^,]+?)(?:,|\\s+SITUAD|$)`, 'i'));

    if (match) {
      return match[1].replace(/^(DE|DO|DA)\s+/i, '').trim();
    }
  }

  return '';
}

// ---- Valores --------------------------------------------------------------

function readValues(text: string): ItbiValues {
  const values = emptyItbiData().valores;
  const start = text.search(/^\s*5\s*-\s*VALORES DA OPERA[ÇC][ÃA]O/im);
  const block = start >= 0 ? text.slice(start) : '';

  if (!block) {
    return values;
  }

  values.compraVenda = money(field(block, 'Valor Compra e Venda ou Orçamento Proposto pelo Cliente'));
  values.financiado = money(field(block, 'Valor Financiamento Negociado'));
  values.recursosProprios = money(field(block, 'Valor Recursos Próprios'));
  values.fgts = money(field(block, 'Valor Total Utilizado FGTS'));
  values.subsidio = money(field(block, 'Subsídio Complemento Capacidade Financeira'));

  values.avaliacao = readAppraisal(text);

  const total = parseMoney(values.compraVenda);
  const financed = parseMoney(values.financiado);

  if (total !== null) {
    values.naoFinanciado = formatMoney(Math.max(total - (financed ?? 0), 0));
  }

  return values;
}

/**
 * Tabela "Tipo de Atribuição de Valor": linha "Avaliação de Engenharia", com a
 * identificação da demanda, o "Valor Atribuído", a data da peça técnica... O
 * valor é o primeiro número com centavos depois do nome da linha. Se houver
 * mais de uma avaliação, vale a última.
 */
function readAppraisal(text: string): string {
  const regex = /Avalia[çc][ãa]o\s+de\s+Engenharia[^,]{0,160}?(\d{1,3}(?:\.\d{3})*,\d{2})(?!\d)/gi;
  let value = '';
  for (const match of text.matchAll(regex)) {
    value = money(match[1]);
  }
  return value;
}

// ---- Utilitários de leitura -----------------------------------------------

function cleanText(raw: string): string {
  return raw
    .replace(/\r/g, '')
    .split('\n')
    .filter(
      (line) =>
        !/^\s*--\s*\d+\s+of\s+\d+\s*--\s*$/i.test(line) &&
        !/^\s*https?:\/\/\S*siopi/i.test(line) &&
        !/^\s*\d{2}\/\d{2}\/\d{4},\s*\d{2}:\d{2}\s+SIOPI/i.test(line),
    )
    .join('\n');
}

function sectionUntil(text: string, end: RegExp): string {
  const index = text.search(end);
  return index >= 0 ? text.slice(0, index) : text;
}

function labelPattern(label: string): string {
  return label
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'))
    .join('\\s+');
}

/** Texto logo depois do rótulo (sem o valor do rótulo em si). */
function afterLabel(text: string, label: string): string | null {
  const match = new RegExp(`(?:^|[\\t\\n])[ ]*${labelPattern(label)}`, 'i').exec(text);
  return match ? text.slice(match.index + match[0].length) : null;
}

/**
 * Valor de "Rótulo: valor". O rótulo pode quebrar linha no PDF; o valor vai
 * até o próximo tab ou fim de linha. Com `multiline`, junta as linhas
 * seguintes que não têm rótulo (nomes e descrições longos quebram linha).
 */
function field(text: string, label: string, options: { multiline?: boolean } = {}): string {
  const regex = new RegExp(`(?:^|[\\t\\n])[ ]*${labelPattern(label)}\\s*:[ ]*([^\\t\\n]*)`, 'i');
  const match = regex.exec(text);

  if (!match) {
    return '';
  }

  let value = match[1].trim();

  if (options.multiline) {
    const rest = text.slice(match.index + match[0].length).split('\n').slice(1);

    for (const line of rest) {
      const trimmed = line.trim();

      if (!trimmed || trimmed.includes(':') || trimmed.includes('\t') || /^\d+(\.\d+)*\s*-\s/.test(trimmed)) {
        break;
      }

      value = `${value} ${trimmed}`.trim();
    }
  }

  return value.replace(/\s+/g, ' ').replace(/^-$/, '').trim();
}

function joinStreet(type: string, street: string): string {
  if (!street) return '';
  if (!type || street.toUpperCase().startsWith(type.toUpperCase())) return street;

  const types: Record<string, string> = { R: 'RUA', AV: 'AVENIDA', TV: 'TRAVESSA', AL: 'ALAMEDA', ROD: 'RODOVIA', EST: 'ESTRADA' };
  return `${types[type.toUpperCase()] ?? type} ${street}`;
}

function stripCode(value: string): string {
  return value.replace(/^\d+\s*-\s*/, '').trim();
}

function formatCep(value: string): string {
  const digits = value.replace(/\D/g, '');
  return digits.length === 8 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : value;
}

function parseNumber(value: string): number | null {
  const cleaned = value.trim();
  if (!cleaned) return null;

  // Áreas vêm com ponto decimal ("56.8200"); valores, no padrão brasileiro.
  const normalized = /,\d+$/.test(cleaned) ? cleaned.replace(/\./g, '').replace(',', '.') : cleaned;
  const number = Number(normalized);
  return Number.isFinite(number) ? number : null;
}

function formatArea(value: string): string {
  const number = parseNumber(value);
  return number === null || number === 0 ? '' : formatDecimal(number);
}

function sumAreas(a: string, b: string): string {
  const first = parseMoney(a);
  const second = parseMoney(b);
  if (first === null) return '';
  return formatDecimal(first + (second ?? 0));
}

function formatDecimal(value: number): string {
  return value.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function money(value: string): string {
  const number = parseMoney(value);
  return number === null ? '' : formatMoney(number);
}

export function parseMoney(value: string): number | null {
  const cleaned = value.replace(/[^\d.,-]/g, '');
  if (!cleaned) return null;
  const number = Number(cleaned.replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(number) ? number : null;
}

export function formatMoney(value: number): string {
  return formatDecimal(value);
}
