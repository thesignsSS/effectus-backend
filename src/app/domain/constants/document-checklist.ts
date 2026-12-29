import { CEP_WITHOUT_VALID_STREET, REGISTRATION_ALERT_FIELD } from './caixa-consistency.js';
import { extraIncomeKey } from './caixa-extra-incomes.js';
import { EXTRA_INCOME_NUMBERS, type CustomerRegistrationData } from './customer-registration-fields.constants.js';
import {
  CAIXA_FORMAL_INCOME_FIELDS,
  CAIXA_INFORMAL_INCOME_FIELDS,
  isCnh,
  isFilled,
  isWithoutIncome,
} from './caixa-registration-rules.js';

/** Tipos de documento que comprovam renda formal (ver classifyIncomeDocument). */
const INCOME_PROOF_KINDS = ['contracheque', 'imposto_renda', 'beneficio_inss', 'extrato_bancario', 'pj', 'darf'];

/** Fim das frases de documento que não veio: o pedido ao corretor explica como resolver. */
export const NOT_ATTACHED = 'não está nos anexos.';

/** O que perguntar ao corretor para cada campo da renda informal. */
const INFORMAL_INCOME_QUESTIONS: Record<string, string> = {
  'Atividade da Renda Informal': 'qual a atividade (o que faz para ganhar essa renda)',
  'Data de Início da Renda Informal': 'desde quando tem essa renda (mês e ano)',
  'Renda Informal Líquida Mensal': 'quanto ganha por mês com ela',
};

/**
 * Renda informal pela metade (algum dos 3 campos faltando): vira pendência
 * para o corretor, numa frase só, junto com os documentos que faltam.
 */
export function informalIncomeIssues(missingFields: string[], who = 'do cliente'): string[] {
  const questions = CAIXA_INFORMAL_INCOME_FIELDS.filter((field) => missingFields.includes(field)).map(
    (field) => INFORMAL_INCOME_QUESTIONS[field]!,
  );
  if (!questions.length) return [];
  const list = questions.length === 1 ? questions[0] : `${questions.slice(0, -1).join(', ')} e ${questions.at(-1)}`;
  return [`Renda informal ${who}: falta informar ${list}.`];
}

/** O que cada documento traz: faltou na leitura com o documento anexado = foto pela metade ou ilegível. */
const IDENTITY_FIELDS: Record<string, string> = {
  'Número da Carteira Nacional de Habilitação': 'número do documento',
  'Órgão Emissor': 'órgão emissor',
  'UF do Documento': 'UF do documento',
  'Data de Emissão': 'data de emissão',
  'Data da 1ª Habilitação': 'data da 1ª habilitação',
  'Data Fim Validade': 'validade',
  'Data de Nascimento': 'data de nascimento',
  'Nome da Mãe': 'nome da mãe',
};
const RESIDENCE_FIELDS: Record<string, string> = {
  CEP: 'CEP',
  Endereço: 'rua',
  Número: 'número',
  Bairro: 'bairro',
  'Mês do Comprovante de Residência': 'mês da conta',
  'Ano do Comprovante de Residência': 'ano da conta',
};
const PAYSLIP_FIELDS = {
  'CPF/CNPJ da Fonte Pagadora': 'CNPJ da empresa',
  'Data de Admissão': 'data de admissão',
  'Renda Bruta': 'renda bruta',
  'Renda Líquida': 'renda líquida',
} as const;

/**
 * Documento anexado mas pela metade ou ilegível (ex.: só a parte de cima da CNH):
 * pede ao corretor para conferir e mandar inteiro (regra do escritório). Documento
 * que nem está nos anexos já é pedido em findDocumentIssues.
 */
export function incompleteDocumentIssues(
  missingFields: string[],
  attached: {
    identity: boolean;
    residence: boolean;
    payslip: boolean;
    /** Validade da CNH vencida (expiredCnhDate): pede outro documento, não a mesma foto melhor. */
    expiredCnh?: string;
  },
  who = '',
): string[] {
  const issues: string[] = [];
  const of = who ? ` ${who}` : '';
  const missingFrom = (fields: Record<string, string>) =>
    Object.keys(fields)
      .filter((field) => missingFields.includes(field))
      .map((field) => fields[field]!)
      .join(', ');

  if (attached.expiredCnh) {
    issues.push(`CNH${of}: venceu em ${attached.expiredCnh}. Mande a CNH válida ou o RG (frente e verso), inteiro e legível.`);
  }

  if (attached.identity) {
    const missing = missingFrom(IDENTITY_FIELDS);
    if (missing && !attached.expiredCnh) {
      issues.push(
        `Documento de identidade (RG ou CNH)${of}: está pela metade ou não deu para ler. Falta: ${missing}. Confira e mande a foto do documento aberto, inteiro (frente e verso) e legível.`,
      );
    }
    if (missingFields.includes('Naturalidade Município') || missingFields.includes('Naturalidade UF')) {
      issues.push(
        `Cidade de nascimento${of}: não aparece nos documentos anexados. Mande o RG (frente e verso) ou a certidão de nascimento ou casamento.`,
      );
    }
  }

  if (attached.residence) {
    const missing = missingFrom(RESIDENCE_FIELDS);
    if (missing) {
      issues.push(
        `Comprovante de endereço${of}: está pela metade ou não deu para ler. Falta: ${missing}. Confira e mande o comprovante inteiro e legível.`,
      );
    }
  }

  if (attached.payslip) {
    const missing = [
      missingFrom(PAYSLIP_FIELDS),
      ...EXTRA_INCOME_NUMBERS.map((number) => {
        const extra = (Object.keys(PAYSLIP_FIELDS) as Array<keyof typeof PAYSLIP_FIELDS>)
          .filter((field) => missingFields.includes(extraIncomeKey(field, number)))
          .map((field) => PAYSLIP_FIELDS[field]);
        return extra.length ? `${extra.join(', ')} (${number}ª renda)` : '';
      }),
    ]
      .filter(Boolean)
      .join(', ');
    if (missing) {
      issues.push(
        `Contracheque${of}: está pela metade ou não deu para ler. Falta: ${missing}. Confira e mande o contracheque inteiro e legível; se a data de admissão não aparece nele, mande também a carteira de trabalho.`,
      );
    }
  }

  return issues;
}

/**
 * RG ou CNH anexado? Pelo tipo dos arquivos ou, quando a foto não disse o que é
 * (nome do WhatsApp, foto deitada), pelos dados que só saem de um documento de
 * identidade. Com a ficha da Caixa anexada não dá para saber: ela traz os mesmos dados.
 */
export function hasIdentityDocument(data: Partial<CustomerRegistrationData>, kinds: string[]): boolean {
  if (kinds.includes('identidade')) return true;
  if (!kinds.includes('outro') || kinds.includes('ficha_cadastro')) return false;
  return isCnh(data)
    ? isFilled(data['Data da 1ª Habilitação']) && isFilled(data['Data Fim Validade'])
    : isFilled(data['Número da Carteira Nacional de Habilitação']) &&
        isFilled(data['Data de Emissão']) &&
        isFilled(data['Órgão Emissor']);
}

/** Comprovante de endereço anexado? Pelo tipo ou pelo mês/ano, que só sai dele (PROP-611). */
export function hasResidenceDocument(data: Partial<CustomerRegistrationData>, kinds: string[]): boolean {
  return (
    kinds.includes('comprovante_residencia') ||
    (isFilled(data['Mês do Comprovante de Residência']) && isFilled(data['Ano do Comprovante de Residência']))
  );
}

/** Estado civil que não é solteiro: casado, união estável, divorciado, separado, viúvo. */
const NOT_SINGLE = /\b(?:casad[oa]s?|uni[ãa]o\s+est[áa]vel|divorciad[oa]|separad[oa]|vi[úu]v[oa]|amasiad[oa]|convivente)\b/i;

/** Benefícios que a Caixa não aceita como renda (normativo de renda). */
const NOT_ACCEPTED_BENEFITS: Array<{ name: string; pattern: RegExp }> = [
  {
    name: 'BPC/LOAS (benefício assistencial)',
    pattern: /esp[ée]cie\s*:?\s*(?:8[78])\b|presta[çc][ãa]o\s+continuada|amparo\s+(?:social|assistencial)|\bLOAS\b|\bBPC\b/i,
  },
  { name: 'Bolsa Família / Auxílio Brasil', pattern: /bolsa\s+fam[íi]lia|aux[íi]lio\s+brasil/i },
];

/** Documentos que comprovam renda aceita (fora benefício do INSS e extrato). */
const ACCEPTED_INCOME_KINDS = ['contracheque', 'imposto_renda', 'pj', 'darf'];

/**
 * Renda só de benefício que a Caixa não aceita (BPC/LOAS, Bolsa Família): avisa o
 * corretor logo, junto com as outras pendências, em vez de o operador descobrir
 * depois. Com outra renda (contracheque, IR, pró-labore, renda informal) não pede
 * nada: o benefício só não conta.
 */
export function notAcceptedBenefitIssues(
  data: Partial<CustomerRegistrationData>,
  context: { texts: string[]; attachedKinds?: string[] },
): string[] {
  const sources = [data['Alertas da Renda'] ?? '', ...context.texts];
  const found = NOT_ACCEPTED_BENEFITS.filter((benefit) => sources.some((text) => benefit.pattern.test(text))).map(
    (benefit) => benefit.name,
  );

  if (found.length === 0) return [];

  const otherIncome =
    (context.attachedKinds ?? []).some((kind) => ACCEPTED_INCOME_KINDS.includes(kind)) ||
    CAIXA_INFORMAL_INCOME_FIELDS.some((field) => isFilled(data[field]));

  if (otherIncome) return [];

  return [
    `Renda: ${found.join(' e ')} não é aceito pela Caixa como renda. Informe outra renda do cliente (contracheque, pró-labore, aposentadoria/pensão do INSS ou renda informal com a atividade); sem outra renda, a proposta não pode seguir.`,
  ];
}

/** A Caixa aceita comprovante de residência de até 60 dias. */
const RESIDENCE_PROOF_MAX_DAYS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Documentos que faltam ou estão vencidos, em frases curtas para o corretor
 * (ele anexa tudo junto pelo celular; o sistema confere depois da leitura).
 * Vazio quando está tudo certo.
 */
export function findDocumentIssues(
  data: Partial<CustomerRegistrationData>,
  context: {
    hasCivilCertificate: boolean;
    /**
     * Onde mais aparece o estado civil (leitura dos documentos, informações da
     * proposta) e se há cônjuge na proposta. Sem certidão e sem nada disso
     * indicando outro estado civil, o cadastro vai como solteiro sem pendência.
     */
    civilStatusHints?: string[];
    hasSpouse?: boolean;
    documentsRead: number;
    now?: Date;
    /**
     * Tipos dos documentos anexados e lidos (classifyIncomeDocument). Com eles,
     * cada parte do cadastro precisa do documento anexado para conferir, não
     * basta o dado preenchido (regra do escritório, PROP-599).
     */
    attachedKinds?: string[];
    /**
     * Os dados saíram da leitura dos anexos (e não do cadastro da Caixa ou do
     * formulário): aí o mês/ano do comprovante de endereço prova que ele está
     * anexado, mesmo com o tipo do arquivo errado (PROP-611).
     */
    dataFromAttachments?: boolean;
  },
): string[] {
  if (context.documentsRead === 0) {
    return ['Nenhum documento pôde ser lido: mande fotos ou PDF legíveis dos documentos do cliente.'];
  }

  const issues: string[] = [];
  const now = context.now ?? new Date();

  const kinds = context.attachedKinds;
  const attached = (...wanted: string[]) => !kinds || kinds.some((kind) => wanted.includes(kind));

  const hasIdentity =
    attached('identidade') || (Boolean(context.dataFromAttachments) && hasIdentityDocument(data, kinds ?? []));

  if (!hasIdentity) {
    issues.push(`Documento de identidade com foto (RG ou CNH): ${NOT_ATTACHED}`);
  } else if (
    !kinds &&
    !isFilled(data['Tipo de Documento de Identificação']) &&
    !isFilled(data['Número da Carteira Nacional de Habilitação'])
  ) {
    issues.push('Documento de identidade com foto (RG ou CNH): não encontrei.');
  }

  const month = Number((data['Mês do Comprovante de Residência'] ?? '').replace(/\D/g, ''));
  const year = Number((data['Ano do Comprovante de Residência'] ?? '').replace(/\D/g, ''));

  // O mês/ano do comprovante só sai de um comprovante de endereço: se a leitura
  // achou, ele está anexado, mesmo que o nome do arquivo ou o tipo não digam
  // (PROP-611: conta com nome "IMG_..." ou de empresa que a regra não conhecia).
  const residenceDated = Boolean(month && year);
  const hasResidenceProof = attached('comprovante_residencia') || (Boolean(context.dataFromAttachments) && residenceDated);

  if (!hasResidenceProof) {
    issues.push(`Comprovante de endereço (conta de luz, água, telefone ou internet): ${NOT_ATTACHED}`);
  } else if (!residenceDated) {
    // Anexado, mas sem o mês/ano: incompleteDocumentIssues pede o comprovante
    // inteiro. Sem a lista dos tipos anexados (leitura antiga), avisa aqui.
    if (!kinds) issues.push('Comprovante de endereço: não encontrei.');
  } else {
    // Conta do último dia do mês do comprovante: só avisa quando vencido com certeza.
    const lastDay = new Date(year, month, 0);
    const days = Math.floor((now.getTime() - lastDay.getTime()) / DAY_MS);

    if (days > RESIDENCE_PROOF_MAX_DAYS) {
      issues.push(
        `Comprovante de endereço de ${String(month).padStart(2, '0')}/${year}: tem mais de ${RESIDENCE_PROOF_MAX_DAYS} dias, mande um mais recente.`,
      );
    }
  }

  // Regra do escritório: procurou CEP válido para a rua do comprovante e não achou
  // → pede um comprovante de endereço com CEP válido.
  const alerts = (data as Record<string, string | undefined>)[REGISTRATION_ALERT_FIELD] ?? '';
  if (hasResidenceProof && alerts.includes(CEP_WITHOUT_VALID_STREET)) {
    const cep = (data.CEP ?? '').replace(/\D/g, '');
    const shown = cep.length === 8 ? ` ${cep.slice(0, 5)}-${cep.slice(5)}` : '';
    issues.push(
      `Comprovante de endereço: o CEP${shown} não existe nos Correios e não achei CEP válido para a rua do comprovante. Mande um comprovante de endereço com o CEP válido da rua.`,
    );
  }

  if (!isWithoutIncome(data)) {
    const hasFormal = CAIXA_FORMAL_INCOME_FIELDS.some((field) => isFilled(data[field]));
    const hasInformal = CAIXA_INFORMAL_INCOME_FIELDS.some((field) => isFilled(data[field]));

    if (hasFormal && !attached(...INCOME_PROOF_KINDS)) {
      issues.push(`Comprovante de renda (contracheque, extrato do INSS ou declaração de IR): ${NOT_ATTACHED}`);
    } else if (hasFormal && !kinds && !isFilled(data['Documento de Comprovante de Renda'])) {
      issues.push('Comprovante de renda (contracheque, extrato do INSS ou declaração de IR): não encontrei.');
    } else if (!hasFormal && !hasInformal) {
      issues.push('Comprovante de renda: não encontrei (se o cliente não tem renda, escreva "sem renda" nas informações da proposta).');
    }
  }

  // Sem certidão: só pede quando algo indica que não é solteiro (regra do escritório).
  const notSingle = (context.civilStatusHints ?? []).find((hint) => NOT_SINGLE.test(hint));
  if (!context.hasCivilCertificate && (notSingle || context.hasSpouse)) {
    issues.push(
      `Certidão de casamento (ou de nascimento com averbação): ${
        context.hasSpouse ? 'a proposta tem cônjuge' : 'os documentos indicam outro estado civil'
      }, mas não encontrei a certidão. Sem ela o cadastro vai como SOLTEIRO(A); mande a certidão do estado civil atual.`,
    );
  }

  return issues;
}
