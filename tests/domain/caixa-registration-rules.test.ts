import { describe, expect, it } from 'vitest';
import {
  applyCaixaDefaults,
  applyCaixaExtractionRules,
  applyProposalFormOverrides,
  buildReducedName,
  clearImpossibleDocumentDates,
  findMissingCaixaFields,
  hasCivilCertificate,
  MISSING_INCOME_LABEL,
  MISSING_MARITAL_REGIME_LABEL,
  sanitizeRegistrationData,
  splitBrazilianPhone,
} from '../../src/app/domain/constants/caixa-registration-rules.js';
import { CustomerRegistrationData, isValidPis } from '../../src/app/domain/constants/customer-registration-fields.constants.js';

function completeData(): Partial<CustomerRegistrationData> {
  return {
    'CPF do Cliente': '52998224725',
    'Nome do Cliente Completo': 'MARIA EXEMPLO DA SILVA',
    'Nome do Cliente Reduzido': 'MARIA E DA SILVA',
    'Data de Nascimento': '10/04/1985',
    Sexo: 'FEMININO',
    Nacionalidade: 'BRASILEIRA',
    'Naturalidade UF': 'CE',
    'Naturalidade Município': 'FORTALEZA',
    'Nome da Mãe': 'ANA EXEMPLO',
    'Grau de Instrução': 'SUPERIOR COMPLETO',
    'Tipo de Documento de Identificação': 'CNH - CARTEIRA NACIONAL DE HABILITAÇÃO',
    'Número da Carteira Nacional de Habilitação': '12345678900',
    'Órgão Emissor': 'ÓRGÃO DE TRÂNSITO',
    'UF do Documento': 'CE',
    'Data da 1ª Habilitação': '01/01/2010',
    'Data de Emissão': '01/01/2023',
    'Data Fim Validade': '01/01/2033',
    'Estado Civil': 'SOLTEIRO (A)',
    'Tipo de Ocupação': 'FORMAL',
    Ocupação: 'ELETRICISTA E ASSEMELHADOS',
    CEP: '60000000',
    Endereço: 'RUA EXEMPLO',
    Número: '100',
    Bairro: 'CENTRO',
    'Tipo de Imóvel': 'CASA',
    'Ocupação do Imóvel': 'OUTROS',
    'Mês do Comprovante de Residência': '11',
    'Ano do Comprovante de Residência': '2026',
    'Telefone Celular DDD': '85',
    'Telefone Celular Número': '999999999',
    'E-mail': 'MARIA@EXEMPLO.COM',
    'Característica da Renda': 'COMPROVADA',
    'Tipo de Fonte': 'JURÍDICA',
    'CPF/CNPJ da Fonte Pagadora': '11222333000181',
    'Data de Admissão': '06/10/2025',
    'Renda Bruta': '2969,39',
    'Data do Comprovante de Renda': `${String(new Date().getMonth() + 1).padStart(2, '0')}/${new Date().getFullYear()}`,
    'Renda Líquida': '2025,37',
    'Agência de Relacionamento UF': 'CE',
    'Agência de Relacionamento Município': 'FORTALEZA',
    'Código e Nome da Agência': '0001 AGENCIA EXEMPLO, CE',
  };
}

describe('findMissingCaixaFields', () => {
  it('aceita um cadastro completo com renda formal', () => {
    expect(findMissingCaixaFields(completeData())).toEqual([]);
  });

  it('pede o regime de bens quando o estado civil é só "CASADO (A)"', () => {
    const data = { ...completeData(), 'Estado Civil': 'CASADO (A)', 'CPF do Cônjuge': '11144477735' };
    expect(findMissingCaixaFields(data)).toEqual([MISSING_MARITAL_REGIME_LABEL]);
  });

  it('pede CPF do cônjuge para casados', () => {
    const data = { ...completeData(), 'Estado Civil': 'CASADO (A) COM COMUNHÃO PARCIAL DE BENS' };
    expect(findMissingCaixaFields(data)).toEqual(['CPF do Cônjuge']);
  });

  it('pede renda quando não há nenhuma', () => {
    const data = completeData();
    for (const field of [
      'Característica da Renda',
      'Tipo de Fonte',
      'CPF/CNPJ da Fonte Pagadora',
      'Data de Admissão',
      'Renda Bruta',
      'Renda Líquida',
    ] as const) {
      data[field] = '';
    }
    expect(findMissingCaixaFields(data)).toEqual([MISSING_INCOME_LABEL]);
  });

  it('aceita renda informal completa no lugar da formal', () => {
    const data = {
      ...completeData(),
      'Característica da Renda': '',
      'Tipo de Fonte': '',
      'CPF/CNPJ da Fonte Pagadora': '',
      'Data de Admissão': '',
      'Renda Bruta': '',
      'Renda Líquida': '',
      'Atividade da Renda Informal': 'VENDEDOR (DOMICÍLIO, AMBULANTES, BANCAS)',
      'Data de Início da Renda Informal': '01/01/2020',
      'Renda Informal Líquida Mensal': '3000,00',
    };
    expect(findMissingCaixaFields(data)).toEqual([]);
  });

  it('só exige datas da CNH quando o documento é CNH', () => {
    const data = {
      ...completeData(),
      'Tipo de Documento de Identificação': 'RG - CARTEIRA DE IDENTIDADE',
      'Data da 1ª Habilitação': '',
      'Data Fim Validade': '',
    };
    expect(findMissingCaixaFields(data)).toEqual([]);
  });
});

describe('applyCaixaExtractionRules: RG novo', () => {
  it('RG novo sem número (emitido 2025): usa o CPF (Carteira de Identidade Nacional)', () => {
    const result = applyCaixaExtractionRules(
      { 'Tipo de Documento de Identificação': 'RG - REGISTRO GERAL', 'CPF do Cliente': '619.105.333-94', 'Data de Emissão': '02/05/2025' },
      { hasCivilCertificate: false },
    );
    expect(result['Número da Carteira Nacional de Habilitação']).toBe('61910533394');
  });

  it('RG antigo sem número (2015, sem validade): continua faltando', () => {
    const result = applyCaixaExtractionRules(
      { 'Tipo de Documento de Identificação': 'RG - REGISTRO GERAL', 'CPF do Cliente': '61910533394', 'Data de Emissão': '10/03/2015' },
      { hasCivilCertificate: false },
    );
    expect(result['Número da Carteira Nacional de Habilitação']).toBeUndefined();
  });

  it('não mexe em número lido, em CNH nem em documento de estrangeiro', () => {
    const rules = (data: Record<string, string>) =>
      applyCaixaExtractionRules({ 'CPF do Cliente': '61910533394', 'Data de Emissão': '02/05/2025', ...data }, { hasCivilCertificate: false })[
        'Número da Carteira Nacional de Habilitação'
      ];

    expect(rules({ 'Tipo de Documento de Identificação': 'RG - REGISTRO GERAL', 'Número da Carteira Nacional de Habilitação': '20071234567' })).toBe('20071234567');
    expect(rules({ 'Tipo de Documento de Identificação': 'CARTEIRA NACIONAL DE HABILITAÇÃO' })).toBeUndefined();
    expect(rules({ 'Tipo de Documento de Identificação': 'CARTEIRA DE IDENTIDADE ESTRANGEIRA' })).toBeUndefined();
  });
});

describe('applyCaixaDefaults', () => {
  it('propósitos fixos; completa despesas e agência padrão sem sobrescrever valores lidos', () => {
    const result = applyCaixaDefaults(
      { 'Cartão de Crédito': 'NÃO', Investimentos: 'SIM', 'Número de Dependentes': '2' },
      { agencyUf: 'ce', agencyCity: 'Fortaleza', agencyCode: '0001 Agencia, CE' },
    );

    expect(result['Movimentação de Conta de Depósito/Poupança']).toBe('SIM');
    expect(result['Empréstimos/Financiamentos']).toBe('SIM');
    expect(result['Financiamento Habitacional']).toBe('SIM');
    expect(result['Cartão de Crédito']).toBe('SIM');
    expect(result['Investimentos']).toBe('NÃO');
    expect(result['Seguros/Previdência Privada/Capitalização/Consórcios']).toBe('NÃO');
    expect(result['Operações Internacionais/Câmbio']).toBe('NÃO');
    expect(result['Número de Dependentes']).toBe('2');
    expect(result['Despesa Mensal com Aluguel']).toBe('0,00');
    expect(result['Agência de Relacionamento UF']).toBe('CE');
    expect(result['Código e Nome da Agência']).toBe('0001 AGENCIA, CE');
  });
});

describe('regras do escritório', () => {
  const noCertificate = { hasCivilCertificate: false };

  it('gera o nome reduzido do nome completo, mesmo se a leitura trouxe outro', () => {
    const result = applyCaixaExtractionRules(
      { 'Nome do Cliente Completo': 'RAFAEL PINTO RIBEIRO', 'Nome do Cliente Reduzido': 'DATA A VENCIMENTO' },
      noCertificate,
    );
    expect(result['Nome do Cliente Reduzido']).toBe('RAFAEL P RIBEIRO');
  });

  it('sempre usa ensino médio completo e ocupação do imóvel OUTROS', () => {
    const result = applyCaixaExtractionRules(
      { 'Grau de Instrução': 'SUPERIOR COMPLETO', 'Ocupação do Imóvel': 'PROPRIO' },
      noCertificate,
    );
    expect(result['Grau de Instrução']).toBe('ENSINO MEDIO COMPLETO');
    expect(result['Ocupação do Imóvel']).toBe('OUTROS');
  });

  it('sem certidão de nascimento/casamento, cadastra como solteiro', () => {
    const result = applyCaixaExtractionRules(
      { 'Estado Civil': 'CASADO (A)', 'CPF do Cônjuge': '11144477735' },
      noCertificate,
    );
    expect(result['Estado Civil']).toBe('SOLTEIRO (A)');
    expect(result['CPF do Cônjuge']).toBe('');
  });

  it('com certidão, mantém o estado civil lido', () => {
    const result = applyCaixaExtractionRules(
      { 'Estado Civil': 'CASADO (A) COM COMUNHÃO PARCIAL DE BENS' },
      { hasCivilCertificate: true },
    );
    expect(result['Estado Civil']).toBe('CASADO (A) COM COMUNHÃO PARCIAL DE BENS');
  });

  it('reconhece certidão pelo nome do arquivo ou pelo texto', () => {
    expect(hasCivilCertificate([{ filename: 'cnh.pdf', text: 'CARTEIRA NACIONAL' }])).toBe(false);
    expect(hasCivilCertificate([{ filename: 'certidao.pdf', text: 'CERTIDÃO DE CASAMENTO' }])).toBe(true);
    expect(hasCivilCertificate([{ filename: 'Certidão de Nascimento.jpg', text: '' }])).toBe(true);
  });

  it('tipo de imóvel CASA, salvo se o endereço falar de apartamento ou bloco', () => {
    expect(applyCaixaExtractionRules({ Complemento: 'CASA' }, noCertificate)['Tipo de Imóvel']).toBe('CASA');
    expect(applyCaixaExtractionRules({ Complemento: 'APTO 302 BLOCO B' }, noCertificate)['Tipo de Imóvel']).toBe(
      'APARTAMENTO',
    );
  });

  it('"sem renda" nas informações da proposta: SEM RENDA e sem exigir os campos de renda', () => {
    const result = applyCaixaExtractionRules(
      {
        ...completeData(),
        'Tipo de Fonte': 'JURÍDICA',
        'CPF/CNPJ da Fonte Pagadora': '59395061000148',
        'Nome da Fonte Pagadora': 'ADMINISTRADORA DO BOLETO',
        'Renda Bruta': '',
      },
      { additionalInfo: 'sEM RENDA', hasCivilCertificate: false },
    );

    expect(result['Característica da Renda']).toBe('SEM RENDA');
    expect(result['CPF/CNPJ da Fonte Pagadora']).toBe('');
    expect(result['Nome da Fonte Pagadora']).toBe('');
    expect(result['Ocupação']).toBe('DO LAR');
    expect(findMissingCaixaFields(applyCaixaDefaults(result, {}))).toEqual([]);
  });

  it('agência lida dos documentos não vale: fica a do escritório; a trocada à mão continua (PROP-622)', () => {
    const agency = {
      'Agência de Relacionamento UF': 'SP',
      'Agência de Relacionamento Município': 'SAO PAULO',
      'Código e Nome da Agência': '4581 - PAPICU, CE',
    };
    const read = applyCaixaDefaults(applyCaixaExtractionRules(agency, { hasCivilCertificate: false }), {});
    expect(read['Agência de Relacionamento UF']).toBe('CE');
    expect(read['Agência de Relacionamento Município']).toBe('FORTALEZA');
    expect(read['Código e Nome da Agência']).toBe('4551');

    // Salvar na tela só passa por applyCaixaDefaults.
    expect(applyCaixaDefaults(agency, {})).toMatchObject(agency);
  });

  it('agência padrão 4551 / FORTALEZA / CE quando o servidor não define outra', () => {
    const result = applyCaixaDefaults({}, {});
    expect(result['Agência de Relacionamento UF']).toBe('CE');
    expect(result['Agência de Relacionamento Município']).toBe('FORTALEZA');
    expect(result['Código e Nome da Agência']).toBe('4551');
    expect(result['Grau de Instrução']).toBe('ENSINO MEDIO COMPLETO');
    expect(result['Tipo de Imóvel']).toBe('CASA');
    expect(result['Ocupação do Imóvel']).toBe('OUTROS');
  });
});

describe('applyProposalFormOverrides', () => {
  it('usa CPF, e-mail e telefone digitados no site', () => {
    const result = applyProposalFormOverrides(
      { 'CPF do Cliente': '11111111111', 'Nome do Cliente Completo': 'NOME DO DOCUMENTO' },
      { cpf: '529.982.247-25', email: 'x@y.com', phone: '+55 (85) 98210-0000', name: 'Nome do site' },
    );

    expect(result['CPF do Cliente']).toBe('52998224725');
    expect(result['E-mail']).toBe('X@Y.COM');
    expect(result['Telefone Celular DDD']).toBe('85');
    expect(result['Telefone Celular Número']).toBe('982100000');
    expect(result['Nome do Cliente Completo']).toBe('NOME DO DOCUMENTO');
  });
});

describe('helpers', () => {
  it('monta o nome reduzido no formato da Caixa', () => {
    expect(buildReducedName('Maria Braga Marcelino de Brito')).toBe('MARIA B M DE BRITO');
    expect(buildReducedName('João Silva')).toBe('JOÃO SILVA');
  });

  it('separa DDD e número', () => {
    expect(splitBrazilianPhone('85982106960')).toEqual({ ddd: '85', number: '982106960' });
    expect(splitBrazilianPhone('123')).toBeUndefined();
  });

  it('descarta chaves desconhecidas e valores que não são texto', () => {
    expect(sanitizeRegistrationData({ CEP: ' 60000000 ', hack: 'x', Número: 10 })).toEqual({
      CEP: '60000000',
    });
  });
});

describe('datas impossíveis do documento de identificação', () => {
  const today = new Date(2026, 11, 14);

  it('validade anterior à emissão: limpa as duas para o admin conferir', () => {
    const result = clearImpossibleDocumentDates(
      { 'Data de Emissão': '12/12/2026', 'Data Fim Validade': '30/06/2024', 'Data da 1ª Habilitação': '08/06/2011' },
      today,
    );
    expect(result['Data de Emissão']).toBe('');
    expect(result['Data Fim Validade']).toBe('');
    expect(result['Data da 1ª Habilitação']).toBe('08/06/2011');
  });

  it('emissão no futuro é descartada', () => {
    const result = clearImpossibleDocumentDates({ 'Data de Emissão': '20/12/2026' }, today);
    expect(result['Data de Emissão']).toBe('');
  });

  it('datas coerentes ficam como estão', () => {
    const data = {
      'Data de Nascimento': '01/01/1990',
      'Data de Emissão': '30/06/2019',
      'Data Fim Validade': '30/06/2029',
      'Data da 1ª Habilitação': '08/06/2011',
    };
    expect(clearImpossibleDocumentDates(data, today)).toEqual(data);
  });

  it('1ª habilitação depois da emissão é descartada', () => {
    const result = clearImpossibleDocumentDates(
      { 'Data de Emissão': '30/06/2019', 'Data Fim Validade': '30/06/2029', 'Data da 1ª Habilitação': '01/01/2020' },
      today,
    );
    expect(result['Data da 1ª Habilitação']).toBe('');
    expect(result['Data de Emissão']).toBe('30/06/2019');
  });

  it('aplica a checagem na leitura do cadastro', () => {
    const result = applyCaixaExtractionRules(
      { 'Data de Emissão': '12/12/2026', 'Data Fim Validade': '30/06/2024' },
      { hasCivilCertificate: false, today },
    );
    expect(result['Data de Emissão']).toBe('');
    expect(result['Data Fim Validade']).toBe('');
  });
});

describe('PIS/NIS', () => {
  it('aceita PIS com dígito verificador certo, com ou sem pontuação', () => {
    expect(isValidPis('201.39994.46-1')).toBe(true);
    expect(isValidPis('20139994461')).toBe(true);
  });

  it('recusa número/série da CTPS, dígito errado e repetidos', () => {
    expect(isValidPis('1469474')).toBe(false);
    expect(isValidPis('20139994462')).toBe(false);
    expect(isValidPis('11111111111')).toBe(false);
    expect(isValidPis('')).toBe(false);
  });
});

describe('leitura que chutou (PROP-618)', () => {
  const context = { hasCivilCertificate: false };
  const number = 'Número da Carteira Nacional de Habilitação';

  it('nº da CNH com dígito a mais ou trocado fica vazio; certo e nº de RG ficam', () => {
    const cnh = (value: string, type = 'CNH - CARTEIRA NACIONAL DE HABILITAÇÃO') =>
      applyCaixaExtractionRules({ 'Tipo de Documento de Identificação': type, [number]: value }, context)[number];
    expect(cnh('12345678900')).toBe('12345678900');
    expect(cnh('123456788900')).toBe('');
    expect(cnh('12345678911')).toBe('');
    expect(cnh('2007123456', 'RG - REGISTRO GERAL')).toBe('2007123456');
  });

  const guessed = {
    'Característica da Renda': 'SEM RENDA',
    'Tipo de Fonte': 'JURÍDICA',
    'CPF/CNPJ da Fonte Pagadora': '11222333000181',
    'Nome da Fonte Pagadora': 'REEMBOLSO PIX EMPRESA TESTE',
    'Atividade da Renda Informal': 'CUIDADOR DE IDOSOS',
  };

  it('autônoma marcada SEM RENDA pela leitura: vira renda informal e pede o valor e o início', () => {
    const result = applyCaixaExtractionRules(guessed, { ...context, additionalInfo: 'autonoma cuidadora' });
    expect(result['Característica da Renda']).toBe('');
    expect(result['CPF/CNPJ da Fonte Pagadora']).toBe('');
    expect(result['Tipo de Ocupação']).toBe('INFORMAL');
    const missing = findMissingCaixaFields(result);
    expect(missing).toEqual(expect.arrayContaining(['Data de Início da Renda Informal', 'Renda Informal Líquida Mensal']));
    expect(missing).not.toContain('Renda Bruta');
  });

  it('SEM RENDA continua quando o corretor escreveu ou é o 2º proponente; com contracheque vira COMPROVADA', () => {
    const of = (data: object, extra: object) => applyCaixaExtractionRules(data, { ...context, ...extra })['Característica da Renda'];
    expect(of(guessed, { additionalInfo: 'cliente sem renda' })).toBe('SEM RENDA');
    expect(of({ 'Característica da Renda': 'SEM RENDA' }, { otherPerson: true })).toBe('SEM RENDA');
    expect(of({ ...guessed, 'Documento de Comprovante de Renda': 'CONTRACHEQUE', 'Renda Bruta': '2000,00' }, {})).toBe('COMPROVADA');
  });
});
