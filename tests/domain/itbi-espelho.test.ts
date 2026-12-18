import { describe, expect, it } from 'vitest';
import { looksLikeEspelho, parseEspelhoText } from '../../src/app/domain/constants/itbi-espelho.js';

// Espelho fictício, no mesmo formato que o pdf-parse devolve do SIOPI.
const FOOTER = [
  '01/02/2026, 10:00 \tSIOPI - Operações Imobiliárias',
  'https://habitacao.caixa.gov.br/siopiweb-web/efetuaValidacaoProposta.do?method=visualizarEspelhoProposta&nuProposta=0000… 1/6',
  '',
  '-- 1 of 6 --',
  '',
].join('\n');

const ESPELHO_NOVO = [
  'CONCESSÃO - Espelho da Proposta',
  'Responsável: \tData: 01/02/2026 - 10:00 \tSIOPI',
  '1 - IDENTIFICAÇÃO DA PROPOSTA',
  'Número da Proposta: 0001.2345.0006789-0 \tNúmero Contrato para Administração: 1.2345.6789012-3',
  'Item de Produto: 817601107 - NPMCMV - Imóvel Novo Individual',
  'CPF do Proponente: 111.222.333-44 \tCódigo do Proponente (COCLI):',
  'Nome do Proponente: FULANO DE TAL TESTE',
  FOOTER,
  '2 - PARTICIPANTE',
  '2.1 - Dados do Participante - Vendedor (a)',
  'CNPJ: 11.222.333/0001-44 \tRazão Social: CONSTRUTORA EXEMPLO',
  'SPE LTDA',
  'COCLI: 000.000.0000.000 \tTelefone:',
  'Endereço',
  'Tipo de Logradouro: R \tLogradouro: DAS FLORES',
  'Número: 100 \tComplemento: SALA 2',
  'Bairro: CENTRO \tMunicípio: FORTALEZA',
  'UF: CE \tCEP: 60000-000',
  'Dados do Representante Legal',
  'Código do Representante',
  'Legal (COCLI):',
  'Nome: \tCPF:',
  '2.2 - Dados do Participante - Construtor (a)',
  'CNPJ: 11.222.333/0001-44 \tRazão Social: CONSTRUTORA EXEMPLO',
  '2.3 - Dados do Participante - Responsável Técnico',
  'COCLI: \tCPF: 999.888.777-66',
  'Nome: ENGENHEIRO FICTICIO',
  '2.4 - Dados do Participante - Proponente/Comprador',
  'COCLI: \tCPF: 111.222.333-44',
  'Nome: FULANO DE TAL TESTE',
  'Sexo: Masculino \tEstado Civil SICLI: Solteiro(a)',
  'Estado Civil: Solteiro(a) \tData de Nascimento: 01/01/1990',
  'Tipo de Identificação: CNH \tÓrgão Expedidor: Órgão de Trânsito',
  'Número: 01234567890 \tUF Emissora: CE',
  'Data Expedição: 10/10/2024 \tTelefone Residencial:',
  'Telefone Comercial: \tTelefone Celular: (85) 90000-0000',
  FOOTER,
  '2 - PARTICIPANTE',
  'E-mail: FULANO@EXEMPLO.COM',
  'Carteira de Trabalho',
  'Número: \tSérie:',
  'Endereço',
  'Tipo de Logradouro: AV \tLogradouro: CENTRAL',
  'Número: 50 \tComplemento: CASA B',
  'Bairro: JARDIM \tMunicípio: FORTALEZA',
  'UF: CE \tCEP: 60111-222',
  '3 - IMÓVEL',
  '3.1 - Identificação do Imóvel',
  'Matricula: 12345',
  'Cartório: 00000-0 - CARTÓRIO DE EXEMPLO',
  'Livro: 2',
  '3.2 - Dados do Imóvel',
  'CEP: 61.880-000 \tTipo de Logradouro: RUA',
  'Logradouro: PROJETADA 10',
  'Número: 40 \tComplemento: AP 101',
  'Bairro: BAIRRO NOVO \tMunicípio: ITAITINGA',
  'UF: CE \tInscrição Municipal:',
  'Optante Selo Casa Azul: Não se aplica',
  '3.3 - Áreas(m²)',
  'Área Privativa: 50.5000',
  'Área Comum: 2.2500',
  'Área Terreno: 300.0000',
  'Fração Ideal Terreno:',
  '3.4 - Descrição do Imóvel',
  'Tipo de Imóvel: 1 - Residencial \tCategoria do Imóvel: 1 - Novo',
  'Descrição: UM APARTAMENTO RESIDENCIAL DE n 101, DO CONDOMINIO JARDIM TESTE, SITUADO NA RUA PROJETADA 10,',
  'BAIRRO NOVO, ITAITINGA-CE',
  'Data do Habite-se: 01/01/2026',
  'Tipo de Atribuição de Valor \tIdentificação da Demanda \tValor Atribuído \tData da Peça Técnica',
  'Avaliação de Engenharia \t0000.0000.000000000/2026.01.01 \t250.000,00 \t28/10/2026 \tNão se aplica \t0',
  '4 - PESQUISA DE SUBSÍDIOS',
  '5 - VALORES DA OPERAÇÃO',
  '5.3 - Negociação da Proposta',
  'Número da Operação - DAMP: \tValor Total Utilizado FGTS: 0,00',
  'Valor Compra e Venda ou',
  'Orçamento Proposto pelo Cliente: 200.000,00',
  'Valor Financiamento Negociado: 160.000,00',
  'Subsídio Complemento',
  'Capacidade Financeira: 10.000,00',
  FOOTER,
  '5 - VALORES DA OPERAÇÃO',
  'Valor Recursos Próprios: 30.000,00',
].join('\n');

describe('parseEspelhoText', () => {
  it('reconhece o espelho do SIOPI', () => {
    expect(looksLikeEspelho(ESPELHO_NOVO)).toBe(true);
    expect(looksLikeEspelho('Extrato bancário')).toBe(false);
  });

  it('lê comprador, vendedor, imóvel e valores', () => {
    const data = parseEspelhoText(ESPELHO_NOVO);

    expect(data.numeroProposta).toBe('0001.2345.0006789-0');
    expect(data.pmcmv).toBe(true);

    expect(data.transmitentes).toHaveLength(1);
    expect(data.transmitentes[0]).toMatchObject({
      nome: 'CONSTRUTORA EXEMPLO SPE LTDA',
      cpfCnpj: '11.222.333/0001-44',
      telefone: '',
      logradouro: 'RUA DAS FLORES',
      numero: '100',
      complemento: 'SALA 2',
      cidade: 'FORTALEZA',
      cep: '60000-000',
    });

    expect(data.adquirentes).toHaveLength(1);
    expect(data.adquirentes[0]).toMatchObject({
      nome: 'FULANO DE TAL TESTE',
      cpfCnpj: '111.222.333-44',
      estadoCivil: 'Solteiro(a)',
      documentoTipo: 'CNH',
      documentoNumero: '01234567890',
      documentoOrgao: 'Órgão de Trânsito',
      documentoUf: 'CE',
      documentoData: '10/10/2024',
      telefone: '(85) 90000-0000',
      email: 'fulano@exemplo.com',
      logradouro: 'AVENIDA CENTRAL',
      numero: '50',
      complemento: 'CASA B',
      cep: '60111-222',
    });

    expect(data.imovel).toMatchObject({
      matricula: '12345',
      inscricaoIptu: '',
      logradouro: 'RUA PROJETADA 10',
      numero: '40',
      complemento: 'AP 101',
      bairro: 'BAIRRO NOVO',
      cidade: 'ITAITINGA',
      uf: 'CE',
      cep: '61880-000',
      tipo: 'Apartamento',
      categoria: 'Novo',
      condominio: 'JARDIM TESTE',
      areaPrivativa: '50,50',
      areaComum: '2,25',
      areaTotal: '52,75',
      areaTerreno: '300,00',
      fracaoIdeal: '',
    });

    expect(data.valores).toEqual({
      compraVenda: '200.000,00',
      financiado: '160.000,00',
      naoFinanciado: '40.000,00',
      recursosProprios: '30.000,00',
      fgts: '0,00',
      subsidio: '10.000,00',
      orgaoFinanciador: 'CAIXA ECONÔMICA FEDERAL',
      avaliacao: '250.000,00',
    });
  });

  it('lê o valor de avaliação mesmo com a linha quebrada e fica vazio sem a tabela', () => {
    const quebrado = ESPELHO_NOVO.replace(
      'Avaliação de Engenharia \t0000.0000.000000000/2026.01.01 \t250.000,00',
      'Avaliação de\nEngenharia\n0000.0000.000000000/2026.01.01\n187.500,50',
    );
    expect(parseEspelhoText(quebrado).valores.avaliacao).toBe('187.500,50');

    const semTabela = ESPELHO_NOVO.replace(/Avaliação de Engenharia[^\n]*\n/, '');
    expect(parseEspelhoText(semTabela).valores.avaliacao).toBe('');
  });

  it('lê vendedor pessoa física e dois compradores', () => {
    const text = ESPELHO_NOVO.replace(
      'CNPJ: 11.222.333/0001-44 \tRazão Social: CONSTRUTORA EXEMPLO\nSPE LTDA',
      'COCLI: \tCPF: 555.666.777-88\nNome: VENDEDORA PESSOA FISICA',
    )
      .replace('Item de Produto: 817601107 - NPMCMV - Imóvel Novo Individual', 'Item de Produto: 123 - SBPE - Imóvel Usado')
      .replace(
        '3 - IMÓVEL',
        [
          '2.5 - Dados do Participante - Proponente/Comprador',
          'COCLI: \tCPF: 222.333.444-55',
          'Nome: CONJUGE TESTE',
          'Endereço',
          'Tipo de Logradouro: R \tLogradouro: CENTRAL',
          '3 - IMÓVEL',
        ].join('\n'),
      );
    const data = parseEspelhoText(text);

    expect(data.pmcmv).toBe(false);
    expect(data.transmitentes[0]).toMatchObject({ nome: 'VENDEDORA PESSOA FISICA', cpfCnpj: '555.666.777-88' });
    expect(data.adquirentes.map((buyer) => buyer.nome)).toEqual(['FULANO DE TAL TESTE', 'CONJUGE TESTE']);
    expect(data.adquirentes[1].logradouro).toBe('RUA CENTRAL');
  });

  it('sem financiamento, o valor não financiado é o total e não há órgão financiador', () => {
    const data = parseEspelhoText(ESPELHO_NOVO.replace('Valor Financiamento Negociado: 160.000,00', 'Valor Financiamento Negociado:'));

    expect(data.valores.financiado).toBe('');
    expect(data.valores.naoFinanciado).toBe('200.000,00');
    expect(data.valores.orgaoFinanciador).toBe('');
  });
});
