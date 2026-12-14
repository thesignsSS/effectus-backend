import { PDFParse } from 'pdf-parse';
import { CustomerRegistrationData } from '../domain/constants/customer-registration-fields.constants.js';
import {
  EMPTY_ITBI_PARTY,
  ItbiData,
  ItbiParty,
  emptyItbiData,
  looksLikeEspelho,
  parseEspelhoText,
} from '../domain/constants/itbi-espelho.js';
import { CaixaRegistrationStore } from '../domain/interfaces/caixa-registration-store.interface.js';
import { Logger } from '../domain/interfaces/logger.interface.js';
import { ProposalDetail, ProposalDocument, ProposalStore } from '../domain/interfaces/proposal-store.interface.js';

export interface ItbiSource {
  /** Arquivo do espelho usado; `null` quando a proposta não tem espelho legível. */
  espelho: { filename: string } | null;
  /** Avisos para a tela de conferência (o que faltou e de onde veio). */
  warnings: string[];
  data: ItbiData;
}

type Registration = Partial<CustomerRegistrationData>;

const ESPELHO_NAME = /espelho/i;

/**
 * Junta o que o requerimento de ITBI precisa: o espelho da proposta (SIOPI)
 * anexado na proposta e, para completar o comprador, o Cadastro CAIXA.
 */
export class ItbiService {
  constructor(
    private readonly proposalStore: Pick<ProposalStore, 'getById'>,
    private readonly storageService: { download(location: string): Promise<Buffer> },
    private readonly registrationStore: Pick<CaixaRegistrationStore, 'getByProposalId'>,
    private readonly logger: Logger,
    private readonly extractText: (buffer: Buffer) => Promise<string> = extractPdfText,
  ) {}

  async getForProposal(input: { proposalId: string; adminUserId: string }): Promise<ItbiSource> {
    const proposal = await this.proposalStore.getById({
      brokerUserId: input.adminUserId,
      proposalId: input.proposalId,
    });

    if (!proposal) {
      throw new Error('Proposta não encontrada');
    }

    const warnings: string[] = [];
    const espelho = await this.readEspelho(proposal, warnings);
    const job = await this.registrationStore.getByProposalId(proposal.id);
    const registrations: Registration[] = job
      ? [job.registrationData, ...job.people.map((person) => person.registrationData)]
      : [];

    const data = espelho?.data ?? emptyItbiData();
    data.adquirentes = mergeBuyers(data.adquirentes, registrations, proposal);

    if (!data.imovel.cidade && proposal.property.city) {
      data.imovel.cidade = proposal.property.city.toUpperCase();
      data.imovel.uf = proposal.property.state.toUpperCase();
    }

    if (!espelho) {
      warnings.push(
        'Espelho da proposta não encontrado. Anexe o PDF do espelho (SIOPI) com "espelho" no nome do arquivo para preencher imóvel, vendedor e valores.',
      );
    } else {
      if (!data.transmitentes.length) warnings.push('O espelho não trouxe o vendedor (transmitente).');
      if (!data.valores.compraVenda) warnings.push('O espelho não trouxe o valor de compra e venda.');
      if (!data.imovel.inscricaoIptu) warnings.push('Inscrição do IPTU não consta no espelho: preencha se a prefeitura pedir.');
    }

    if (!job) {
      warnings.push('Proposta sem Cadastro CAIXA: os dados do comprador vieram só do espelho e do formulário.');
    }

    return { espelho: espelho ? { filename: espelho.filename } : null, warnings, data };
  }

  private async readEspelho(
    proposal: ProposalDetail,
    warnings: string[],
  ): Promise<{ filename: string; data: ItbiData } | null> {
    const candidates = espelhoCandidates(proposal);

    for (const document of candidates) {
      const filename = document.displayName || document.originalFilename;

      try {
        const text = await this.extractText(await this.storageService.download(document.storageLocation));

        if (looksLikeEspelho(text)) {
          return { filename, data: parseEspelhoText(text) };
        }

        warnings.push(`"${filename}" não parece o espelho do SIOPI (sem texto legível ou em outro formato).`);
      } catch (error) {
        this.logger.warn('ITBI: falha ao ler o espelho', {
          proposalId: proposal.id,
          filename,
          error: error instanceof Error ? error.message : String(error),
        });
        warnings.push(`Não consegui ler "${filename}".`);
      }
    }

    return null;
  }
}

/** Documentos com "espelho" no nome, do mais recente para o mais antigo. */
export function espelhoCandidates(proposal: ProposalDetail): ProposalDocument[] {
  return [
    ...proposal.documents,
    ...proposal.propertyDocuments,
    ...proposal.sellerDocuments,
    ...proposal.emailDocuments,
    ...proposal.incomeValidationDocuments,
  ]
    .filter((document) => {
      const name = `${document.displayName} ${document.originalFilename}`;
      return ESPELHO_NAME.test(name) && (/pdf/i.test(document.contentType) || /\.pdf\b/i.test(name));
    })
    .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
}

/**
 * Compradores do espelho completados com o Cadastro CAIXA (mesmo CPF). Sem
 * espelho, os compradores saem do cadastro ou, por último, do formulário.
 */
export function mergeBuyers(
  fromEspelho: ItbiParty[],
  registrations: Registration[],
  proposal: Pick<ProposalDetail, 'client'>,
): ItbiParty[] {
  const fromRegistration = registrations.map(partyFromRegistration).filter((party) => party.nome || party.cpfCnpj);

  if (!fromEspelho.length) {
    if (fromRegistration.length) return fromRegistration;

    return [
      {
        ...EMPTY_ITBI_PARTY,
        nome: proposal.client.name.toUpperCase(),
        cpfCnpj: proposal.client.cpf,
        telefone: proposal.client.phone,
        email: proposal.client.email.toLowerCase(),
      },
    ];
  }

  return fromEspelho.map((buyer) => {
    const match = fromRegistration.find((party) => sameDocument(party.cpfCnpj, buyer.cpfCnpj));
    return match ? fillBlanks(buyer, match) : buyer;
  });
}

export function partyFromRegistration(registration: Registration): ItbiParty {
  const get = (key: keyof CustomerRegistrationData) => String(registration[key] ?? '').trim();
  const ddd = get('Telefone Celular DDD').replace(/\D/g, '');
  const phone = get('Telefone Celular Número').replace(/\D/g, '');
  const street = [get('Tipo de Logradouro'), get('Endereço')].filter(Boolean).join(' ');

  return {
    nome: get('Nome do Cliente Completo').toUpperCase(),
    cpfCnpj: formatCpf(get('CPF do Cliente')),
    estadoCivil: get('Estado Civil'),
    documentoTipo: get('Tipo de Documento de Identificação'),
    documentoNumero: get('Número da Carteira Nacional de Habilitação'),
    documentoOrgao: get('Órgão Emissor'),
    documentoUf: get('UF do Documento'),
    documentoData: get('Data de Emissão'),
    telefone: ddd && phone ? `(${ddd}) ${phone.replace(/(\d{4,5})(\d{4})$/, '$1-$2')}` : '',
    email: get('E-mail').toLowerCase(),
    logradouro: street.toUpperCase(),
    numero: get('Número'),
    complemento: get('Complemento').toUpperCase(),
    bairro: get('Bairro').toUpperCase(),
    cidade: get('Município').toUpperCase(),
    uf: get('UF do Endereço').toUpperCase(),
    cep: get('CEP'),
  };
}

function fillBlanks(base: ItbiParty, extra: ItbiParty): ItbiParty {
  const result = { ...base };

  for (const key of Object.keys(result) as Array<keyof ItbiParty>) {
    if (!result[key] && extra[key]) {
      result[key] = extra[key];
    }
  }

  return result;
}

function sameDocument(a: string, b: string): boolean {
  const left = a.replace(/\D/g, '');
  return Boolean(left) && left === b.replace(/\D/g, '');
}

function formatCpf(value: string): string {
  const digits = value.replace(/\D/g, '');
  return digits.length === 11 ? digits.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4') : value;
}

async function extractPdfText(buffer: Buffer): Promise<string> {
  const parser = new PDFParse({ data: new Uint8Array(buffer) });

  try {
    return (await parser.getText()).text;
  } finally {
    await parser.destroy().catch(() => undefined);
  }
}
