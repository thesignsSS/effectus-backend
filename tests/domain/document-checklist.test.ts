import { expiredCnhDate } from '../../src/app/domain/constants/caixa-registration-rules.js';
import { describe, expect, it } from 'vitest';
import {
  findDocumentIssues,
  incompleteDocumentIssues,
  informalIncomeIssues,
  notAcceptedBenefitIssues,
} from '../../src/app/domain/constants/document-checklist.js';

describe('benefício que a Caixa não aceita como renda', () => {
  it('extrato do INSS com espécie 87 (BPC) e nenhuma outra renda: pede outra renda', () => {
    const issues = notAcceptedBenefitIssues({}, {
      texts: ['Espécie: 87 - BENEFÍCIO DE PRESTAÇÃO CONTINUADA A PESSOA COM DEFICIÊNCIA'],
      attachedKinds: ['beneficio_inss', 'identidade'],
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/^Renda: BPC\/LOAS .* não é aceito pela Caixa/);
  });

  it('alerta da leitura com Bolsa Família: avisa', () => {
    expect(notAcceptedBenefitIssues({ 'Alertas da Renda': 'renda do Bolsa Família não é aceita' }, { texts: [] })[0]).toContain(
      'Bolsa Família / Auxílio Brasil',
    );
  });

  it('com contracheque ou renda informal: o benefício só não conta, não vira pendência', () => {
    const texts = ['BOLSA FAMILIA 600,00'];
    expect(notAcceptedBenefitIssues({}, { texts, attachedKinds: ['contracheque'] })).toEqual([]);
    expect(notAcceptedBenefitIssues({ 'Atividade da Renda Informal': 'VENDEDOR' }, { texts })).toEqual([]);
  });

  it('aposentadoria comum do INSS (espécie 41): nada', () => {
    expect(notAcceptedBenefitIssues({}, { texts: ['Espécie: 41 - APOSENTADORIA POR IDADE'] })).toEqual([]);
  });
});

const NOW = new Date(2026, 11, 16);
const OK = {
  'Tipo de Documento de Identificação': 'CNH - CARTEIRA NACIONAL DE HABILITAÇÃO',
  'Número da Carteira Nacional de Habilitação': '12345678900',
  'Mês do Comprovante de Residência': '11',
  'Ano do Comprovante de Residência': '2026',
  'Característica da Renda': 'COMPROVADA',
  'Tipo de Fonte': 'JURÍDICA',
  'Documento de Comprovante de Renda': 'CONTRACHEQUE',
};

describe('documentos que faltam ou estão vencidos', () => {
  it('tudo certo: nada a avisar', () => {
    expect(findDocumentIssues(OK, { hasCivilCertificate: true, documentsRead: 3, now: NOW })).toEqual([]);
  });

  it('avisa identidade, endereço, renda e certidão que não vieram', () => {
    const issues = findDocumentIssues(
      { 'Tipo de Fonte': 'JURÍDICA' },
      { hasCivilCertificate: false, documentsRead: 1, now: NOW },
    );
    expect(issues).toHaveLength(3);
    expect(issues[0]).toMatch(/^Documento de identidade/);
    expect(issues[1]).toMatch(/^Comprovante de endereço: não encontrei/);
    expect(issues[2]).toMatch(/^Comprovante de renda \(contracheque/);
  });

  it('sem certidão e nada indicando outro estado civil: vai como solteiro, sem pendência', () => {
    expect(findDocumentIssues(OK, { hasCivilCertificate: false, documentsRead: 3, now: NOW, civilStatusHints: ['', 'cliente quer financiar'] })).toEqual([]);
    expect(findDocumentIssues(OK, { hasCivilCertificate: false, documentsRead: 3, now: NOW, civilStatusHints: ['SOLTEIRO (A)'] })).toEqual([]);
  });

  it('sem certidão, mas casado/divorciado em algum lugar ou com cônjuge: pede a certidão', () => {
    const casado = findDocumentIssues(OK, { hasCivilCertificate: false, documentsRead: 3, now: NOW, civilStatusHints: ['CASADO (A) COM COMUNHÃO PARCIAL DE BENS'] });
    expect(casado).toHaveLength(1);
    expect(casado[0]).toMatch(/^Certidão de casamento .*os documentos indicam outro estado civil.*SOLTEIRO/);
    expect(findDocumentIssues(OK, { hasCivilCertificate: false, documentsRead: 3, now: NOW, civilStatusHints: ['', 'cliente é divorciada'] })).toHaveLength(1);
    expect(findDocumentIssues(OK, { hasCivilCertificate: false, documentsRead: 3, now: NOW, hasSpouse: true })[0]).toContain('a proposta tem cônjuge');
    expect(findDocumentIssues(OK, { hasCivilCertificate: true, documentsRead: 3, now: NOW, hasSpouse: true })).toEqual([]);
  });

  it('comprovante de endereço com mais de 60 dias (contando do fim do mês)', () => {
    const old = { ...OK, 'Mês do Comprovante de Residência': '9', 'Ano do Comprovante de Residência': '2026' };
    expect(findDocumentIssues(old, { hasCivilCertificate: true, documentsRead: 2, now: NOW })).toEqual([
      'Comprovante de endereço de 09/2026: tem mais de 60 dias, mande um mais recente.',
    ]);
    // 31/10 a 16/12 = 46 dias: ainda vale.
    const october = { ...OK, 'Mês do Comprovante de Residência': '10' };
    expect(findDocumentIssues(october, { hasCivilCertificate: true, documentsRead: 2, now: NOW })).toEqual([]);
  });

  it('sem renda e renda informal não pedem comprovante de renda', () => {
    const base = { ...OK, 'Característica da Renda': '', 'Tipo de Fonte': '', 'Documento de Comprovante de Renda': '' };
    expect(findDocumentIssues({ ...base, 'Característica da Renda': 'SEM RENDA' }, { hasCivilCertificate: true, documentsRead: 2, now: NOW })).toEqual([]);
    expect(findDocumentIssues({ ...base, 'Atividade da Renda Informal': 'CONFEITEIRO(A)' }, { hasCivilCertificate: true, documentsRead: 2, now: NOW })).toEqual([]);
    expect(findDocumentIssues(base, { hasCivilCertificate: true, documentsRead: 2, now: NOW })[0]).toMatch(/sem renda/);
  });

  it('dado preenchido sem o documento anexado: pede o documento (PROP-599)', () => {
    const issues = findDocumentIssues(OK, {
      hasCivilCertificate: true,
      documentsRead: 2,
      now: NOW,
      attachedKinds: ['certidao', 'outro'],
    });
    expect(issues).toEqual([
      'Documento de identidade com foto (RG ou CNH): não está nos anexos.',
      'Comprovante de endereço (conta de luz, água, telefone ou internet): não está nos anexos.',
      'Comprovante de renda (contracheque, extrato do INSS ou declaração de IR): não está nos anexos.',
    ]);
  });

  it('com os documentos anexados: confere só a validade', () => {
    const kinds = ['identidade', 'comprovante_residencia', 'contracheque', 'certidao'];
    expect(findDocumentIssues(OK, { hasCivilCertificate: true, documentsRead: 4, now: NOW, attachedKinds: kinds })).toEqual([]);
    const old = { ...OK, 'Mês do Comprovante de Residência': '9' };
    expect(findDocumentIssues(old, { hasCivilCertificate: true, documentsRead: 4, now: NOW, attachedKinds: kinds })).toEqual([
      'Comprovante de endereço de 09/2026: tem mais de 60 dias, mande um mais recente.',
    ]);
  });

  it('CEP sem nenhum CEP válido para a rua: pede comprovante com CEP válido', () => {
    const kinds = ['identidade', 'comprovante_residencia', 'contracheque', 'certidao'];
    const semCep = { ...OK, CEP: '61880000', 'Alertas do Cadastro': 'o CEP 61880-000 não existe nos Correios e não achei outro para esse endereço. Confira o comprovante, corrija o CEP e apague este alerta' };
    expect(findDocumentIssues(semCep, { hasCivilCertificate: true, documentsRead: 4, now: NOW, attachedKinds: kinds })).toEqual([
      'Comprovante de endereço: o CEP 61880-000 não existe nos Correios e não achei CEP válido para a rua do comprovante. Mande um comprovante de endereço com o CEP válido da rua.',
    ]);
    // CEP trocado por um da rua (alerta diferente) ou alerta apagado: sem pendência.
    const trocado = { ...OK, 'Alertas do Cadastro': 'o CEP 60533-671 do comprovante não existe nos Correios: troquei pelo 60533-674. Confira e apague este alerta' };
    expect(findDocumentIssues(trocado, { hasCivilCertificate: true, documentsRead: 4, now: NOW, attachedKinds: kinds })).toEqual([]);
  });

  it('renda informal (declarada) e sem renda não pedem comprovante de renda anexado', () => {
    const informal = { ...OK, 'Característica da Renda': '', 'Tipo de Fonte': '', 'Documento de Comprovante de Renda': '', 'Atividade da Renda Informal': 'CONFEITEIRO(A)' };
    const kinds = ['identidade', 'comprovante_residencia'];
    expect(findDocumentIssues(informal, { hasCivilCertificate: true, documentsRead: 2, now: NOW, attachedKinds: kinds })).toEqual([]);
  });

  it('nenhum documento lido', () => {
    expect(findDocumentIssues({}, { hasCivilCertificate: false, documentsRead: 0, now: NOW })).toEqual([
      'Nenhum documento pôde ser lido: mande fotos ou PDF legíveis dos documentos do cliente.',
    ]);
  });
});

describe('informalIncomeIssues', () => {
  it('pede ao corretor só o que falta, numa frase', () => {
    expect(informalIncomeIssues(['Atividade da Renda Informal'])).toEqual([
      'Renda informal do cliente: falta informar qual a atividade (o que faz para ganhar essa renda).',
    ]);
    expect(
      informalIncomeIssues(
        ['Atividade da Renda Informal', 'Data de Início da Renda Informal', 'Renda Informal Líquida Mensal'],
        'de MARIA TESTE',
      ),
    ).toEqual([
      'Renda informal de MARIA TESTE: falta informar qual a atividade (o que faz para ganhar essa renda), desde quando tem essa renda (mês e ano) e quanto ganha por mês com ela.',
    ]);
  });

  it('nada da renda informal faltando: nenhuma pendência', () => {
    expect(informalIncomeIssues(['CEP'])).toEqual([]);
  });
});

describe('comprovante de endereço anexado com nome ou tipo que não diz (PROP-611)', () => {
  const kinds = ['identidade', 'outro', 'contracheque', 'certidao'];

  it('a leitura dos anexos achou o mês/ano do comprovante: não pede o comprovante', () => {
    expect(
      findDocumentIssues(OK, { hasCivilCertificate: true, documentsRead: 4, now: NOW, attachedKinds: kinds, dataFromAttachments: true }),
    ).toEqual([]);
  });

  it('comprovante anexado sem mês/ano lido: não diz que falta (incompleteDocumentIssues pede inteiro)', () => {
    const noDate = { ...OK, 'Mês do Comprovante de Residência': '', 'Ano do Comprovante de Residência': '' };
    const attached = ['identidade', 'comprovante_residencia', 'contracheque', 'certidao'];
    expect(
      findDocumentIssues(noDate, { hasCivilCertificate: true, documentsRead: 4, now: NOW, attachedKinds: attached, dataFromAttachments: true }),
    ).toEqual([]);
  });

  it('sem comprovante e sem mês/ano: continua pedindo', () => {
    const noDate = { ...OK, 'Mês do Comprovante de Residência': '', 'Ano do Comprovante de Residência': '' };
    expect(
      findDocumentIssues(noDate, { hasCivilCertificate: true, documentsRead: 4, now: NOW, attachedKinds: kinds, dataFromAttachments: true }),
    ).toEqual(['Comprovante de endereço (conta de luz, água, telefone ou internet): não está nos anexos.']);
  });
});

describe('documento pela metade ou ilegível (PROP-618)', () => {
  const all = { identity: true, residence: true, payslip: true };

  it('CNH só com a parte de cima: pede o documento inteiro e a cidade de nascimento', () => {
    expect(incompleteDocumentIssues(['Naturalidade Município', 'Data de Emissão'], all)).toEqual([
      'Documento de identidade (RG ou CNH): está pela metade ou não deu para ler. Falta: data de emissão. Confira e mande a foto do documento aberto, inteiro (frente e verso) e legível.',
      'Cidade de nascimento: não aparece nos documentos anexados. Mande o RG (frente e verso) ou a certidão de nascimento ou casamento.',
    ]);
  });

  it('comprovante de endereço e contracheque cortados, inclusive da 2ª renda', () => {
    const issues = incompleteDocumentIssues(['CEP', 'Mês do Comprovante de Residência', 'Renda Bruta', 'Data de Admissão (2ª renda)'], all, 'de JOAO TESTE');
    expect(issues[0]).toMatch(/^Comprovante de endereço de JOAO TESTE: .*Falta: CEP, mês da conta\./);
    expect(issues[1]).toMatch(/^Contracheque de JOAO TESTE: .*Falta: renda bruta, data de admissão \(2ª renda\)\./);
  });

  it('CNH vencida: pede uma válida ou o RG, no lugar da foto melhor (PROP-618 e 619)', () => {
    expect(
      incompleteDocumentIssues(['Número da Carteira Nacional de Habilitação', 'Naturalidade Município'], { ...all, expiredCnh: '15/10/2016' }, 'de JOAO TESTE'),
    ).toEqual([
      'CNH de JOAO TESTE: venceu em 15/10/2016. Mande a CNH válida ou o RG (frente e verso), inteiro e legível.',
      expect.stringMatching(/^Cidade de nascimento de JOAO TESTE/),
    ]);
    const cnh = { 'Tipo de Documento de Identificação': 'CNH - CARTEIRA NACIONAL DE HABILITAÇÃO', 'Data Fim Validade': '15/10/2026' };
    expect(expiredCnhDate(cnh, new Date(2026, 9, 15, 18))).toBeUndefined();
    expect(expiredCnhDate(cnh, new Date(2026, 9, 16, 1))).toBe('15/10/2026');
    expect(expiredCnhDate({ ...cnh, 'Tipo de Documento de Identificação': 'RG - REGISTRO GERAL' }, new Date(2030, 0, 1))).toBeUndefined();
    expect(expiredCnhDate({ ...cnh, 'Data Fim Validade': '' })).toBeUndefined();
  });

  it('documento que nem está anexado não é pedido duas vezes; nada faltando, nada a pedir', () => {
    expect(incompleteDocumentIssues(['Data de Emissão', 'CEP', 'Renda Bruta'], { identity: false, residence: false, payslip: false })).toEqual([]);
    expect(incompleteDocumentIssues(['Grau de Instrução'], all)).toEqual([]);
  });

  it('foto da CNH com nome do WhatsApp, lida pela IA: não diz que falta a identidade', () => {
    const cnh = { ...OK, 'Data da 1ª Habilitação': '10/06/2002', 'Data Fim Validade': '29/07/2030' };
    const context = { hasCivilCertificate: true, documentsRead: 3, now: NOW, dataFromAttachments: true };
    const kinds = ['outro', 'comprovante_residencia', 'contracheque'];
    expect(findDocumentIssues(cnh, { ...context, attachedKinds: kinds })).toEqual([]);
    // Só o número (pode vir de outro papel), sem arquivo desconhecido ou com a ficha da Caixa: continua pedindo.
    for (const [data, attachedKinds] of [
      [OK, kinds],
      [cnh, kinds.slice(1)],
      [cnh, [...kinds, 'ficha_cadastro']],
    ] as const) {
      expect(findDocumentIssues(data, { ...context, attachedKinds: [...attachedKinds] })[0]).toMatch(/^Documento de identidade/);
    }
  });
});
