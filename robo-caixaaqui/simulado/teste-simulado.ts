/**
 * Teste do robô contra a cópia simulada das telas (não acessa a Caixa).
 *   npx tsx simulado/teste-simulado.ts
 */
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { registerClient } from '../src/cadastro.js';
import type { RobotJob } from '../src/api.js';
import { Cenario, instalarCaixaSimulado } from './caixa-simulado.js';

const dados: Record<string, string> = {
  'CPF do Cliente': '52998224725',
  'Nome do Cliente Completo': 'MARIA EXEMPLO DA SILVA',
  'Nome do Cliente Reduzido': 'MARIA E DA SILVA',
  'Movimentação de Conta de Depósito/Poupança': 'SIM',
  'Empréstimos/Financiamentos': 'SIM',
  'Financiamento Habitacional': 'SIM',
  Investimentos: 'NÃO',
  'Cartão de Crédito': 'SIM',
  'Seguros/Previdência Privada/Capitalização/Consórcios': 'NÃO',
  'Operações Internacionais/Câmbio': 'NÃO',
  'Data de Nascimento': '18/01/1985',
  Sexo: 'FEMININO',
  Nacionalidade: 'BRASILEIRA',
  'Naturalidade UF': 'CE',
  'Naturalidade Município': 'FORTALEZA',
  'Nome do Pai': 'JOSE EXEMPLO',
  'Nome da Mãe': 'ANA EXEMPLO',
  'Grau de Instrução': 'SUPERIOR COMPLETO',
  'PIS/NIS': '12345678901',
  'Tipo de Documento de Identificação': 'CNH - CARTEIRA NACIONAL DE HABILITAÇÃO',
  'Número da Carteira Nacional de Habilitação': '01234567890',
  'Órgão Emissor': 'ÓRGÃO DE TRÂNSITO',
  'UF do Documento': 'CE',
  'Data da 1ª Habilitação': '02/05/2013',
  'Data de Emissão': '19/06/2023',
  'Data Fim Validade': '08/05/2033',
  'Estado Civil': 'CASADO (A) COM COMUNHÃO PARCIAL DE BENS',
  'Tipo de Ocupação': 'FORMAL',
  Ocupação: 'ELETRICISTA E ASSEMELHADOS',
  'CPF do Cônjuge': '11144477735',
  CEP: '60000000',
  Endereço: 'RUA DO DOCUMENTO',
  Número: '100',
  Complemento: 'AP 201',
  Bairro: 'CENTRO',
  'Tipo de Imóvel': 'CASA',
  'Ocupação do Imóvel': 'OUTROS',
  'Mês do Comprovante de Residência': '11',
  'Ano do Comprovante de Residência': '2026',
  'Telefone Celular DDD': '85',
  'Telefone Celular Número': '999990000',
  'E-mail': 'MARIA@EXEMPLO.COM',
  'Característica da Renda': 'COMPROVADA',
  'Tipo de Fonte': 'JURÍDICA',
  'CPF/CNPJ da Fonte Pagadora': '11222333000181',
  'Ocupação da Renda Formal': 'ELETRICISTA E ASSEMELHADOS',
  'Data de Admissão': '06/10/2025',
  'Renda Bruta': '2969,39',
  'Renda Líquida': '2025,37',
  'Número de Dependentes': '0',
  'Despesa Mensal com Aluguel': '0,00',
  'Despesa Mensal com Condomínio': '0,00',
  'Despesa Mensal com Pensão Alimentícia': '0,00',
  'Agência de Relacionamento UF': 'CE',
  'Agência de Relacionamento Município': 'FORTALEZA',
  'Código e Nome da Agência': '0001',
};

const job = (data = dados): RobotJob => ({
  id: 'teste',
  proposalId: 'p',
  clientCpf: data['CPF do Cliente'],
  clientName: data['Nome do Cliente Completo'],
  attempts: 1,
  data,
});

async function rodar(cenario: Cenario, dryRun: boolean, data = dados) {
  // CHROMIUM_PATH: navegador já instalado (opcional); sem ele usa o do Playwright.
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const context = await browser.newContext();
  const registro = await instalarCaixaSimulado(context, cenario);
  const page = await context.newPage();
  await page.goto('https://caixaaqui.caixa.gov.br/caixaaqui/CaixaAquiController');
  const resultado = await registerClient(page, job(data), dryRun);
  await browser.close();
  console.log(`${cenario}${dryRun ? ' (teste)' : ''}:`, resultado.status, '-', resultado.message);
  return { resultado, registro };
}

const novo = await rodar('novo', false);
assert.equal(novo.resultado.status, 'completed');
assert.equal(novo.registro.concluido, true);
const c = novo.registro.campos;
assert.equal(c.nome, 'MARIA EXEMPLO DA SILVA');
assert.equal(c.p1, 'on');
assert.equal(c.p4, 'on');
assert.equal(c.p3, undefined);
assert.equal(c.fh, 'S');
assert.equal(c.natCidade, '10');
assert.equal(c.ufDoc, '1');
assert.equal(c.emissao, '19/06/2023');
assert.equal(c.validade, '08/05/2033');
assert.equal(c.civil, '2');
assert.equal(c.cpfConjuge, '11144477735');
assert.equal(c.logradouro, 'RUA DOS CORREIOS', 'endereço dos Correios deve prevalecer');
assert.equal(c.numero, '100');
assert.equal(c.mesComp, '11');
assert.equal(c.anoComp, '2026');
assert.equal(c.ddd, '85');
assert.equal(c.email, 'MARIA@EXEMPLO.COM');
assert.equal(c.ocupRenda, '1');
assert.equal(c.bruta, '2969,39');
assert.equal(c.agencia, '9');

const teste = await rodar('novo', true);
assert.equal(teste.resultado.status, 'needs_review');
assert.equal(teste.registro.concluido, false);

assert.equal((await rodar('bloqueado', false)).resultado.status, 'blocked');

// Formulário que já vem com dados: completa e atualiza; o que o site não tem fica.
const ja = await rodar('ja_cadastrado', false, { ...dados, 'Grau de Instrução': 'ENSINO MEDIO COMPLETO', 'PIS/NIS': '' });
assert.equal(ja.resultado.status, 'completed');
assert.match(ja.resultado.message, /já tinha dados no CAIXA Aqui/);
assert.equal(ja.registro.concluido, true);
assert.equal(ja.registro.campos.instrucao, '1', 'grau de instrução do site substitui o da Caixa');
assert.equal(ja.registro.campos.pis, '12345678901', 'PIS da Caixa fica quando o site não tem');
assert.equal(ja.registro.campos.mae, 'ANA EXEMPLO');
assert.equal(ja.registro.campos.pai, 'JOSE EXEMPLO', 'campo vazio na Caixa é completado');

assert.equal((await rodar('sessao_cai_no_formulario', false)).resultado.status, 'session_lost');

const ambiguo = await rodar('novo', false, { ...dados, 'Estado Civil': 'CASADO (A)' });
assert.equal(ambiguo.resultado.status, 'needs_review');
assert.equal(ambiguo.registro.concluido, false);

const identificado = await rodar('identificacao_positiva', false);
assert.equal(identificado.registro.campos.identificacao, 'JOSE|01234567890');
assert.equal(identificado.resultado.status, 'completed');
assert.equal(identificado.registro.concluido, true);

const recusado = await rodar('identificacao_positiva', false, {
  ...dados,
  'Número da Carteira Nacional de Habilitação': '99999999999',
});
assert.equal(recusado.resultado.status, 'needs_review');
assert.match(recusado.resultado.message, /não aceitou a Identificação Positiva/);
assert.equal(recusado.registro.concluido, false);

const semPai = await rodar('identificacao_positiva', false, { ...dados, 'Nome do Pai': '' });
assert.equal(semPai.resultado.status, 'needs_review');
assert.match(semPai.resultado.message, /primeiro nome do pai/);

console.log('\nTodos os cenários simulados passaram.');
