/**
 * Teste do robô contra a cópia simulada das telas (não acessa a Caixa).
 *   npx tsx simulado/teste-simulado.ts
 */
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import {
  countFormalIncomes,
  describeInformalIncomes,
  extraIncomeNumbers,
  findProofMonths,
  incomeSourcesIn,
  incomeProofMonth,
  incomeProofProblem,
  isForeignIdentityCard,
  isIdentityCard,
  isRecentProof,
  consultClient,
  registerClient,
  isWithoutNumber,
  requiredMissingOnScreen,
  setCepFinderForTests,
  splitStreetType,
  streetTypeForExisting,
  toCaixaName,
  toMoney,
  formalIncomeChanges,
  listedFormalIncomes,
} from '../src/cadastro.js';
import type { RobotJob } from '../src/api.js';
import { estateOf, estateWords, findCepCandidates, numberFits, rankCandidates, streetCore, type ViaCepEntry } from '../src/cep-correios.js';
import { Cenario, instalarCaixaSimulado } from './caixa-simulado.js';

/** Mês passado (MM/AAAA): comprovante de renda dentro dos 2 meses que a Caixa aceita. */
const MES_ATUAL = `${String(new Date().getMonth() + 1).padStart(2, '0')}/${new Date().getFullYear()}`;
const MES_PASSADO = (() => {
  const d = new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1);
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
})();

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
  'Data do Comprovante de Renda': MES_PASSADO,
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

// CHROMIUM_PATH: navegador já instalado (opcional); sem ele usa o do Playwright.
const navegador = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });

async function rodar(cenario: Cenario, dryRun: boolean, data = dados) {
  // Um navegador para todos os cenários; cada cenário tem o seu contexto (cookies e rotas próprios).
  const context = await navegador.newContext();
  const registro = await instalarCaixaSimulado(context, cenario);
  const page = await context.newPage();
  await page.goto('https://caixaaqui.caixa.gov.br/caixaaqui/CaixaAquiController');
  const resultado = await registerClient(page, job(data), dryRun);
  await context.close();
  console.log(`${cenario}${dryRun ? ' (teste)' : ''}:`, resultado.status, '-', resultado.message);
  return { resultado, registro };
}

// PROP-614: erro de vínculo do SICLI → conclui como solteiro e depois com o cônjuge.
const vinculo = await rodar('vinculo_conjuge', false);
assert.equal(vinculo.resultado.status, 'completed');
assert.equal(vinculo.registro.campos.concluiuCivil, '2,1,2');
assert.equal(vinculo.registro.campos.civil, '2');
assert.match(vinculo.resultado.message, /Desvinculei o cônjuge, deixei como solteiro e concluí; depois coloquei o cônjuge de novo e concluí/);

const novo = await rodar('novo', false);
assert.equal(novo.resultado.status, 'completed');
assert.equal(novo.registro.concluido, true);
const c = novo.registro.campos;
assert.equal(c.nome, 'MARIA EXEMPLO DA SILVA');
assert.equal(c.p1, 'on');
assert.equal(c.p4, 'on');
assert.equal(c.p3, undefined);
assert.equal(c.fh, 'true');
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
assert.equal(c.cnpjFonte, '11222333000181', 'CNPJ da fonte pagadora no campo "CNPJ"');
{
  assert.equal(c.comprovante, '1', 'sem comprovante na proposta: contracheque');
  assert.equal(c.dtRefCompr, MES_PASSADO, 'data do comprovante da proposta');
  assert.equal(c.irRetido, '0,00');
}
assert.equal(c.agencia, '9');

// Mais de uma renda formal: cada fonte pagadora é salva em separado, com os seus dados.
{
  const outraRenda = (numero: number, cnpj: string, bruta: string) => ({
    [`Tipo de Fonte (${numero}ª renda)`]: 'JURÍDICA',
    [`CPF/CNPJ da Fonte Pagadora (${numero}ª renda)`]: cnpj,
    [`Ocupação da Renda Formal (${numero}ª renda)`]: 'VENDEDOR',
    [`Data de Admissão (${numero}ª renda)`]: '01/02/2024',
    [`Renda Bruta (${numero}ª renda)`]: bruta,
    [`Renda Líquida (${numero}ª renda)`]: '1000,00',
    [`Data do Comprovante de Renda (${numero}ª renda)`]: MES_PASSADO,
  });
  const principal = `11222333000181|ELETRICISTA E ASSEMELHADOS|06/10/2025|2969,39|2025,37|${MES_PASSADO};`;

  const varias = await rodar('novo', false, { ...dados, ...outraRenda(2, '99888777000166', '1200,00'), ...outraRenda(3, '55444333000122', '1100') });
  assert.equal(varias.resultado.status, 'completed', varias.resultado.message);
  assert.equal(
    varias.registro.campos.rendasSalvas,
    `${principal}99888777000166|VENDEDOR|01/02/2024|1200,00|1000,00|${MES_PASSADO};55444333000122|VENDEDOR|01/02/2024|1100,00|1000,00|${MES_PASSADO};`,
  );
  assert.match(varias.resultado.message, /3 rendas formais separadas/);

  // Fonte pagadora pessoa física (autônomo, com o próprio CPF): vai no campo "CPF" (PROP-621).
  const autonomo = { ...outraRenda(2, '11144477735', '1200,00'), 'Tipo de Fonte (2ª renda)': 'FÍSICA' };
  const comAutonomo = await rodar('novo', false, { ...dados, ...autonomo });
  assert.equal(comAutonomo.resultado.status, 'completed', comAutonomo.resultado.message);
  assert.equal(comAutonomo.registro.campos.rendasSalvas, `${principal}11144477735|VENDEDOR|01/02/2024|1200,00|1000,00|${MES_PASSADO};`);
  // Uma renda só, de pessoa física; e física antes da jurídica.
  const soAutonomo = await rodar('novo', false, { ...dados, 'Tipo de Fonte': 'FÍSICA', 'CPF/CNPJ da Fonte Pagadora': '11144477735' });
  assert.equal(soAutonomo.resultado.status, 'completed', soAutonomo.resultado.message);
  assert.equal(soAutonomo.registro.campos.cpfFonte, '11144477735');
  assert.equal(soAutonomo.registro.campos.cnpjFonte, '');
  // Tentou antes e a Caixa ficou só com a 1ª: inclui a de pessoa física que falta.
  const faltaAutonomo = await rodar('ja_cadastrado_renda_recente', false, { ...dados, 'CPF/CNPJ da Fonte Pagadora': '07316197000898', ...autonomo });
  assert.match(faltaAutonomo.resultado.message, /Incluí a renda formal que faltava \(fonte pagadora 11144477735\)/);
  assert.equal(faltaAutonomo.registro.campos.rendasSalvas, `11144477735|VENDEDOR|01/02/2024|1200,00|1000,00|${MES_PASSADO};`);

  // A Caixa recusou a 2ª: não conclui e diz qual foi.
  const recusada = await rodar('novo', false, { ...dados, ...outraRenda(2, '11222333000181', '1200,00') });
  assert.equal(recusada.resultado.status, 'needs_review');
  assert.match(recusada.resultado.message, /2ª renda formal, mas ela não apareceu na lista \(a Caixa disse: Renda já cadastrada/);
  assert.equal(recusada.registro.concluido, false);

  // Falta dado da 2ª: não salva com o que sobrou da 1ª na tela.
  const incompleta = await rodar('novo', false, { ...dados, ...outraRenda(2, '99888777000166', '1200,00'), 'Data de Admissão (2ª renda)': '' });
  assert.equal(incompleta.resultado.status, 'needs_review');
  assert.match(incompleta.resultado.message, /2ª renda formal: falta Data de Admissão/);
  assert.equal(incompleta.registro.concluido, false);

  // Rendas antigas saem e as duas novas entram.
  const trocadas = await rodar('ja_cadastrado_antigo', false, { ...dados, ...outraRenda(2, '99888777000166', '1200,00') });
  assert.equal(trocadas.resultado.status, 'completed', trocadas.resultado.message);
  assert.equal(trocadas.registro.campos.rendaRemovida, '1');
  assert.equal(trocadas.registro.campos.rendasSalvas, `${principal}99888777000166|VENDEDOR|01/02/2024|1200,00|1000,00|${MES_PASSADO};`);

  // Cadastro recente que só tem uma das rendas → inclui a que falta, sem excluir nada.
  const daCaixa = { ...dados, 'CPF/CNPJ da Fonte Pagadora': '07316197000898' };
  const completada = await rodar('ja_cadastrado_renda_recente', false, { ...daCaixa, ...outraRenda(2, '99888777000166', '1200,00') });
  assert.equal(completada.resultado.status, 'already_registered', completada.resultado.message);
  assert.match(completada.resultado.message, /mantive o que já estava lá .* Incluí a renda formal que faltava \(fonte pagadora 99888777000166\)/);
  assert.doesNotMatch(completada.resultado.message, /não fiz nenhuma alteração/);
  assert.equal(completada.registro.campos.rendasSalvas, `99888777000166|VENDEDOR|01/02/2024|1200,00|1000,00|${MES_PASSADO};`);
  assert.equal(completada.registro.campos.rendaRemovida, undefined, 'não exclui a que já estava');
  assert.equal(completada.registro.campos.fh, 'false', 'parte 1 sem alteração');
  assert.equal(completada.registro.concluido, true);

  // A que falta é a principal da proposta.
  const faltaPrincipal = await rodar('ja_cadastrado_renda_recente', false, { ...dados, ...outraRenda(2, '07316197000898', '1200,00') });
  assert.equal(faltaPrincipal.resultado.status, 'already_registered', faltaPrincipal.resultado.message);
  assert.equal(faltaPrincipal.registro.campos.rendasSalvas, principal);

  // Nenhuma fonte da proposta está na Caixa: não mexe e avisa.
  const outroEmprego = await rodar('ja_cadastrado_renda_recente', false, { ...dados, ...outraRenda(2, '99888777000166', '1200,00') });
  assert.equal(outroEmprego.resultado.status, 'already_registered');
  assert.match(outroEmprego.resultado.message, /nenhuma das fontes pagadoras está no CAIXA Aqui: não mexi nas rendas/);
  assert.equal(outroEmprego.registro.campos.rendasSalvas, '');

  // Falta dado da que seria incluída: não conclui.
  const semAdmissao = await rodar('ja_cadastrado_renda_recente', false, { ...daCaixa, ...outraRenda(2, '99888777000166', '1200,00'), 'Data de Admissão (2ª renda)': '' });
  assert.equal(semAdmissao.resultado.status, 'needs_review');
  assert.match(semAdmissao.resultado.message, /2ª renda formal: falta Data de Admissão/);
  assert.equal(semAdmissao.registro.concluido, false);

  assert.deepEqual(incomeSourcesIn('Jurídica\t07316197000898\nBruta\t2087,76\nFísica 111.444.777-35'), ['7316197000898', '11144477735']);
  assert.deepEqual(extraIncomeNumbers({ 'Renda Bruta': '1', 'Renda Bruta (3ª renda)': '1', 'Renda Bruta (2ª renda)': '1', 'Renda Bruta (4ª renda)': '' }), [2, 3]);
  assert.equal(countFormalIncomes('Tipo de Fonte JURÍDICA Lista de Rendas Formais Jurídica 1 Física 2 Renda Informal Física'), 2);
}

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

// Regra dos 60 dias (contados do último dia do mês do comprovante).
assert.equal(isRecentProof(10, 2026, new Date(2026, 11, 10)), true, '10/2026 em 10/12/2026: 40 dias');
assert.equal(isRecentProof(9, 2026, new Date(2026, 11, 10)), false, '09/2026 em 10/12/2026: 71 dias');
assert.equal(isRecentProof(12, 2026, new Date(2026, 11, 10)), true, 'mês atual');
assert.deepEqual(findProofMonths('Admissão 01/02/2020\nComprovante 11/2026\nOutro 13/2026'), [{ month: 11, year: 2026 }]);
assert.deepEqual(findProofMonths('Admissão 10/07/2025\nData da Comprovação de Renda 6/2026'), [{ month: 6, year: 2026 }], 'Caixa mostra o mês sem zero');

// Já cadastrado com comprovante de residência recente: não mexe, não conclui e avisa.
// Regra do escritório: comprovante de menos de 60 dias → não altera nada, só põe a
// agência da Effectus, conclui e pede ao operador para conferir.
const recente = await rodar('ja_cadastrado_recente', false);
assert.equal(recente.resultado.status, 'already_registered', recente.resultado.message);
assert.match(recente.resultado.message, /comprovante de residência de .* \(menos de 60 dias\)/);
assert.match(recente.resultado.message, /não fiz nenhuma alteração/);
assert.match(recente.resultado.message, /Só alterei a agência para a nossa, 0001 AGENCIA EXEMPLO/);
assert.match(recente.resultado.message, /confira o cadastro/);
assert.equal(recente.registro.concluido, true);
assert.equal(recente.registro.campos.agencia, '9', 'agência trocada');
assert.equal(recente.registro.campos.fh, 'false', 'Financiamento Habitacional da Caixa ficou como estava');
assert.equal(recente.registro.campos.nomeReduzido, '', 'nada preenchido');

// Cadastro recente com o tipo de logradouro vazio: a Caixa não avança sem ele. O robô escolhe
// só o tipo (mesmo CEP e mesma rua da proposta), não mexe no resto e conclui.
{
  const semTipo = await rodar('ja_cadastrado_recente_sem_tipo_logradouro', false, { ...dados, 'Tipo de Logradouro': 'RUA', Endereço: 'NA DAS FLORES' });
  assert.equal(semTipo.resultado.status, 'already_registered', semTipo.resultado.message);
  assert.match(semTipo.resultado.message, /tipo de logradouro estava vazio .* escolhi "RUA"/);
  assert.doesNotMatch(semTipo.resultado.message, /nenhuma alteração|Só alterei/);
  assert.equal(semTipo.registro.concluido, true);
  assert.equal(semTipo.registro.campos.tipoLog, 'R  ');
  assert.equal(semTipo.registro.campos.logradouro, 'DAS FLORES', 'a rua da Caixa ficou como estava');
  assert.equal(semTipo.registro.campos.numero, '10', 'o número da Caixa ficou como estava');
  assert.equal(semTipo.registro.campos.nomeReduzido, '', 'nada mais preenchido');

  // Outra rua na proposta: não chuta o tipo, para e avisa.
  const outraRua = await rodar('ja_cadastrado_recente_sem_tipo_logradouro', false, { ...dados, 'Tipo de Logradouro': 'AVENIDA', Endereço: 'BRASIL' });
  assert.equal(outraRua.resultado.status, 'needs_review', outraRua.resultado.message);
  assert.match(outraRua.resultado.message, /Selecione o tipo de logradouro/);
  assert.equal(outraRua.registro.concluido, false);

  const tipos = ['ÁREA', 'AVENIDA', 'RUA', 'TRAVESSA'];
  const proposta = { street: 'DAS FLORES', cep: '60000-000', type: 'TR' };
  assert.equal(streetTypeForExisting({ street: 'AV BRASIL', cep: '' }, proposta, tipos), 'AVENIDA', 'escrito na rua da Caixa');
  assert.equal(streetTypeForExisting({ street: 'DAS FLORES', cep: '60000000' }, proposta, tipos), 'TRAVESSA');
  assert.equal(streetTypeForExisting({ street: 'DAS FLORES', cep: '60000001' }, proposta, tipos), undefined, 'outro CEP');
  assert.equal(streetTypeForExisting({ street: '', cep: '60000000' }, proposta, tipos), undefined, 'rua vazia');
  assert.equal(streetTypeForExisting({ street: 'DAS FLORES', cep: '60000000' }, { ...proposta, type: '' }, tipos), undefined, 'proposta sem tipo');
}

// Residência antiga, renda recente: abre de novo sem mexer em nada, só a agência, e conclui.
const rendaRecente = await rodar('ja_cadastrado_renda_recente', false);
assert.equal(rendaRecente.resultado.status, 'already_registered', rendaRecente.resultado.message);
assert.match(rendaRecente.resultado.message, /comprovante de renda de .* \(menos de 60 dias\)/);
assert.equal(rendaRecente.registro.concluido, true);
assert.equal(rendaRecente.registro.campos.rendaRemovida, undefined);
assert.equal(rendaRecente.registro.campos.fh, 'false', 'parte 1 sem alteração');
assert.equal(rendaRecente.registro.campos.agencia, '9');

// Tudo com mais de 60 dias: atualiza o endereço, exclui a renda antiga e cadastra a nova.
const antigo = await rodar('ja_cadastrado_antigo', false);
assert.equal(antigo.resultado.status, 'completed', antigo.resultado.message);
assert.equal(antigo.registro.concluido, true);
assert.equal(antigo.registro.campos.rendaRemovida, '1', 'renda antiga excluída');
assert.equal(antigo.registro.campos.mesComp, '11', 'comprovante de residência novo');
assert.equal(antigo.registro.campos.anoComp, '2026');
assert.equal(antigo.registro.campos.bruta, '2969,39', 'renda nova cadastrada');
assert.match(antigo.resultado.message, /excluí 1 renda/);

// PROP-613: só renda informal ("Sem Renda" na formal): não marca "Sem Renda", salva a informal e conclui.
const soInformal = await rodar('novo', false, {
  ...dados,
  'Característica da Renda': 'SEM RENDA',
  'Renda Bruta': '',
  'Renda Líquida': '',
  'Atividade da Renda Informal': 'VENDEDOR AUTONOMO',
  'Data de Início da Renda Informal': '01/12/2022',
  'Renda Informal Líquida Mensal': '2600',
});
assert.equal(soInformal.resultado.status, 'completed', soInformal.resultado.message);
assert.equal(soInformal.registro.campos.informalSalva, '1', 'renda informal salva na lista');

// Renda toda informal e renda formal antiga na Caixa: a Renda Formal fica como está.
const informalComFormalAntiga = await rodar('ja_cadastrado_antigo', false, {
  ...dados,
  'Característica da Renda': 'SEM RENDA',
  'Renda Bruta': '',
  'Renda Líquida': '',
  'Atividade da Renda Informal': 'VENDEDOR AUTONOMO',
  'Data de Início da Renda Informal': '01/12/2022',
  'Renda Informal Líquida Mensal': '2600',
});
assert.equal(informalComFormalAntiga.resultado.status, 'completed', informalComFormalAntiga.resultado.message);
assert.equal(informalComFormalAntiga.registro.campos.rendaRemovida, undefined, 'renda formal da Caixa não foi excluída');
assert.equal(informalComFormalAntiga.registro.campos.informalSalva, '1');

// PROP-598: residência antiga e renda informal já cadastrada: atualiza o endereço,
// troca só a renda formal, deixa a informal como está, conclui e avisa o operador.
const informalJa = await rodar('ja_cadastrado_informal', false, {
  ...dados,
  'Atividade da Renda Informal': 'VENDEDOR AUTONOMO',
  'Data de Início da Renda Informal': '01/01/2024',
  'Renda Informal Líquida Mensal': '2000',
});
assert.equal(informalJa.resultado.status, 'completed', informalJa.resultado.message);
assert.equal(informalJa.registro.concluido, true);
assert.equal(informalJa.registro.campos.informalRemovida, undefined, 'renda informal da Caixa não foi excluída');
assert.equal(informalJa.registro.campos.rendaRemovida, '1', 'renda formal antiga foi trocada');
assert.equal(informalJa.registro.campos.mesComp, '11', 'endereço atualizado');
assert.ok(!informalJa.registro.campos.rendaInformal, 'renda informal da proposta não foi digitada');
assert.match(informalJa.resultado.message, /o cadastro ficou com a renda informal que já estava cadastrada no CAIXA Aqui/);

// PROP-622: a proposta só tem renda formal e a Caixa ficou com uma informal antiga, numa parte
// depois da formal (como na tela real). Cadastro com mais de 60 dias: troca a formal, exclui a
// informal, diz qual era e conclui.
const informalAntiga = await rodar('ja_cadastrado_informal_separada', false);
assert.equal(informalAntiga.resultado.status, 'completed', informalAntiga.resultado.message);
assert.equal(informalAntiga.registro.concluido, true);
assert.equal(informalAntiga.registro.campos.rendaRemovida, '1');
assert.equal(informalAntiga.registro.campos.informalRemovida, '1', 'renda informal antiga excluída');
assert.match(informalAntiga.resultado.message, /excluí a renda informal antiga que não está na proposta \(CONFEITEIRO, R\$ 1500,00\)/);

// Menos de 60 dias e a renda formal da proposta não está na Caixa: não exclui nada, só avisa.
const informalRecente = await rodar('ja_cadastrado_informal_separada_recente', false);
assert.equal(informalRecente.resultado.status, 'already_registered', informalRecente.resultado.message);
assert.equal(informalRecente.registro.campos.informalRemovida, undefined);
assert.equal(informalRecente.registro.campos.rendaRemovida, undefined);
assert.match(informalRecente.resultado.message, /renda informal que não está na proposta \(CONFEITEIRO, R\$ 1500,00\): não excluí, confira/);

// Menos de 60 dias e mesma fonte pagadora: corrige a formal pela proposta e exclui a informal.
{
  const mesmaFonte = { ...dados, 'CPF/CNPJ da Fonte Pagadora': '07316197000898' };
  const corrigida = await rodar('ja_cadastrado_informal_separada_recente', false, mesmaFonte);
  assert.equal(corrigida.resultado.status, 'already_registered', corrigida.resultado.message);
  assert.equal(corrigida.registro.concluido, true);
  assert.equal(corrigida.registro.campos.rendaRemovida, '1');
  assert.equal(corrigida.registro.campos.informalRemovida, '1');
  assert.match(corrigida.registro.campos.rendasSalvas ?? '', /^07316197000898\|[^;]+;$/, 'uma renda só, a da proposta');
  assert.match(corrigida.resultado.message, /mantive o endereço e os outros dados .* Corrigi a renda formal pela proposta \(fonte pagadora 07316197000898: bruta de 2087,76 para /);
  assert.match(corrigida.resultado.message, /Excluí a renda informal que não está na proposta \(CONFEITEIRO, R\$ 1500,00\)/);
  assert.equal(corrigida.registro.campos.nomeReduzido, '', 'o resto do cadastro não muda');

  // Já está igual: não exclui nem salva de novo.
  const igual = await rodar('ja_cadastrado_renda_recente', false, {
    ...mesmaFonte, 'Renda Bruta': '2.087,76', 'Renda Líquida': '1095,07', 'Data de Admissão': '10/07/2025', 'Data do Comprovante de Renda': MES_ATUAL,
  });
  assert.equal(igual.registro.campos.rendaRemovida, undefined);
  assert.match(igual.resultado.message, /não fiz nenhuma alteração/);

  // Comprovante da Caixa mais novo que o da proposta: só avisa.
  const maisNovo = await rodar('ja_cadastrado_renda_recente', false, mesmaFonte);
  assert.equal(maisNovo.registro.campos.rendaRemovida, undefined);
  assert.match(maisNovo.resultado.message, /não corrigi porque o comprovante da Caixa é mais novo que o da proposta/);

  // Falta dado na proposta: não exclui a da Caixa.
  const incompleta = await rodar('ja_cadastrado_informal_separada_recente', false, { ...mesmaFonte, 'Data de Admissão': '' });
  assert.equal(incompleta.registro.campos.rendaRemovida, undefined);
  assert.match(incompleta.resultado.message, /não corrigi porque falta dado dessa renda na proposta/);

  const lista = listedFormalIncomes(
    'Jurídica\t11222333000181\nOcupação\tMOTORISTA\nAdmissão\t01/08/2026\nBruta\t4798,62\tLíquida\t3598,12\nData da Comprovação de Renda\t11/2026\nAlterar Excluir\n' +
      'Jurídica\t07316197000898\nAdmissão\t10/07/2025\nBruta\t2087,76\tLíquida\t1095,07\nData da Comprovação de Renda\t6/2026',
  );
  assert.deepEqual(lista.map(({ source, gross, proof }) => [source, gross, proof]), [['11222333000181', '4798,62', '11/2026'], ['7316197000898', '2087,76', '06/2026']]);
  assert.deepEqual(
    formalIncomeChanges(lista[0]!, { gross: '4.798,61', net: '3598,11', admission: '01/08/2026', proof: '11/2026' }),
    ['bruta de 4798,62 para 4.798,61', 'líquida de 3598,12 para 3598,11'],
  );
}

// A proposta também tem renda informal, ou é "sem renda": a da Caixa fica como está, e avisa.
const ficaComInformal: Array<Record<string, string>> = [
  { 'Atividade da Renda Informal': 'VENDEDOR AUTONOMO', 'Data de Início da Renda Informal': '01/01/2024', 'Renda Informal Líquida Mensal': '2000' },
  { 'Característica da Renda': 'SEM RENDA', 'Renda Bruta': '', 'Renda Líquida': '', 'Data do Comprovante de Renda': '' },
];
for (const mudanca of ficaComInformal) {
  const fica = await rodar('ja_cadastrado_informal_separada', false, { ...dados, ...mudanca });
  assert.equal(fica.registro.campos.informalRemovida, undefined, 'renda informal da Caixa não foi excluída');
  assert.match(fica.resultado.message, /renda informal que já estava cadastrada no CAIXA Aqui/);
}
assert.equal(describeInformalIncomes('Atividade\tVENDEDOR \nData Início\t06/02/2023\nRenda Liquida\t1414,59\nAlterar Excluir'), ' (VENDEDOR, R$ 1414,59)');
assert.equal(describeInformalIncomes(''), '');

// PROP-598 de verdade: proposta "SEM RENDA" e renda informal na Caixa. A Caixa recusa
// "Sem Renda" com renda ativa: o robô não salva a renda formal e conclui com a informal.
const semRendaInformal = await rodar('ja_cadastrado_informal', false, {
  ...dados,
  'Característica da Renda': 'SEM RENDA',
  'Renda Bruta': '',
  'Renda Líquida': '',
  'Data do Comprovante de Renda': '',
});
assert.equal(semRendaInformal.resultado.status, 'completed', semRendaInformal.resultado.message);
assert.equal(semRendaInformal.registro.concluido, true);
assert.equal(semRendaInformal.registro.campos.informalRemovida, undefined);
assert.doesNotMatch(semRendaInformal.resultado.message, /possui renda ativa/);
assert.match(semRendaInformal.resultado.message, /renda informal que já estava cadastrada/);
assert.doesNotMatch(semRendaInformal.resultado.message, /cadastrei a renda nova/);

// PROP-598 na tela real: a renda informal só aparece depois da Renda Formal. A Caixa recusa
// "Sem Renda" porque o CPF tem renda ativa: não é erro, o robô segue e conclui.
const rendaAtiva = await rodar('ja_cadastrado_renda_ativa', false, {
  ...dados,
  'Característica da Renda': 'SEM RENDA',
  'Renda Bruta': '',
  'Renda Líquida': '',
  'Data do Comprovante de Renda': '',
});
assert.equal(rendaAtiva.resultado.status, 'completed', rendaAtiva.resultado.message);
assert.equal(rendaAtiva.registro.concluido, true);
assert.match(rendaAtiva.resultado.message, /não marquei "Sem Renda" na Renda Formal porque o CPF já tem renda ativa/);

assert.equal((await rodar('sessao_cai_no_formulario', false)).resultado.status, 'session_lost');

// PROP-600: CEP geral da cidade, endereço rural sem número. A Caixa não escolhe o
// tipo de logradouro e o campo Número só aceita dígitos (fica em branco).
const TIPOS = ['ACESSO', 'ÁREA', 'AVENIDA', 'RUA', 'SÍTIO', 'TRAVESSA', 'FAZENDA', 'QUADRA'];
assert.deepEqual(splitStreetType('SITIO SAO JOSE', 'ZONA RURAL', TIPOS), { type: 'SÍTIO', name: 'SAO JOSE' });
assert.deepEqual(splitStreetType('SÃO JOSÉ', 'ZONA RURAL', TIPOS), { type: 'SÍTIO', name: 'SÃO JOSÉ' });
assert.deepEqual(splitStreetType('AV. BRASIL', 'CENTRO', TIPOS), { type: 'AVENIDA', name: 'BRASIL' });
// A seta ">" não avançou: a agência (última parte) nem apareceu; não acusar.
{
  const filled = (field: string) => ({ 'Código e Nome da Agência': '0001', CEP: '60000000' } as Record<string, string>)[field] ?? '';
  assert.deepEqual(requiredMissingOnScreen(filled, new Set(['CEP']), { stoppedEarly: true }), []);
  assert.deepEqual(requiredMissingOnScreen(filled, new Set(['CEP']), { stoppedEarly: false }), ['Código e Nome da Agência']);
}
// Conta de água: "TR" é travessa (PROP-603).
assert.deepEqual(splitStreetType('TR FULANO DE TAL', 'CENTRO', TIPOS), { type: 'TRAVESSA', name: 'FULANO DE TAL' });
assert.deepEqual(splitStreetType('R SANTOS DUMONT', 'ALDEOTA', TIPOS), { type: 'RUA', name: 'SANTOS DUMONT' });
assert.deepEqual(splitStreetType('A ESPERANCA', 'CENTRO', TIPOS), { type: 'RUA', name: 'A ESPERANCA' });
assert.deepEqual(splitStreetType('JOSE DE ALENCAR', 'CENTRO', TIPOS), { type: 'RUA', name: 'JOSE DE ALENCAR' });
for (const sn of ['SN', 'S/N', 's/n', 'S.N.', 'SEM NUMERO', 'Sem número']) assert.equal(isWithoutNumber(sn), true, sn);
for (const n of ['10', '0', '12A', '']) assert.equal(isWithoutNumber(n), false, n);

const rural = await rodar('cep_geral_cidade', false, { ...dados, CEP: '62910000', Endereço: 'SÃO JOSÉ', Número: 'SN', Bairro: 'ZONA RURAL' });
assert.equal(rural.resultado.status, 'completed', rural.resultado.message);
assert.equal(rural.registro.campos.tipoLog, 'SIT');
assert.equal(rural.registro.campos.logradouro, 'SÃO JOSÉ');
assert.equal(rural.registro.campos.numero, '');
assert.equal(rural.registro.campos.bairro, 'ZONA RURAL');
assert.match(rural.resultado.message, /escolhi "SÍTIO" no tipo de logradouro/);
assert.match(rural.resultado.message, /sem número: deixei "Número" em branco/);

const ruralComTipo = await rodar('cep_geral_cidade', false, { ...dados, CEP: '62910000', Endereço: 'TRAVESSA DAS FLORES', Número: '25', Bairro: 'CENTRO' });
assert.equal(ruralComTipo.resultado.status, 'completed', ruralComTipo.resultado.message);
assert.equal(ruralComTipo.registro.campos.tipoLog, 'TV ');
assert.equal(ruralComTipo.registro.campos.logradouro, 'DAS FLORES');
assert.equal(ruralComTipo.registro.campos.numero, '25');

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

// Dado vazio: deixa em branco, aperta Consultar; se a Caixa recusar, diz o que ficou em branco.
// Documento sem o nome do pai: o campo vai com "NC".
const paiNc = await rodar('novo', false, { ...dados, 'Nome do Pai': '' });
assert.equal(paiNc.resultado.status, 'completed', paiNc.resultado.message);
assert.equal(paiNc.registro.campos.pai, 'NC');

const semPai = await rodar('identificacao_positiva', false, { ...dados, 'Nome do Pai': '' });
assert.equal(semPai.registro.campos.identificacao, '|01234567890');
assert.equal(semPai.resultado.status, 'needs_review');
assert.match(semPai.resultado.message, /ficou em branco: primeiro nome do pai/);

// 09/12/2026: "Número da Identidade" (pergunta nova): responde o pai, deixa em branco e aperta Consultar.
const identidade = await rodar('identificacao_identidade', false);
assert.equal(identidade.registro.campos.identificacao, 'JOSE|');
assert.equal(identidade.resultado.status, 'completed', identidade.resultado.message);
assert.equal(identidade.registro.concluido, true);

// PROP-586: RG vira "DOCUMENTO DE IDENTIFICAÇÃO" + subtipo "CARTEIRA DE IDENTIDADE"; nome sem acento e em maiúsculas.
const rg = await rodar('novo', false, {
  ...dados,
  'Nome do Cliente Completo': 'josé wuarliton lima rodrigues',
  'Tipo de Documento de Identificação': 'RG - REGISTRO GERAL',
  'Órgão Emissor': 'PEFOCE',
});
assert.equal(rg.resultado.status, 'completed', rg.resultado.message);
assert.equal(rg.registro.campos.tipoDoc, '1');
assert.equal(rg.registro.campos.subtipoDoc, '1');
assert.equal(rg.registro.campos.orgao, '2', 'RG com PEFOCE: Secretaria de Segurança Pública');
assert.equal(rg.registro.campos.nome, 'JOSE WUARLITON LIMA RODRIGUES');
assert.equal(toCaixaName("Maria d'Ávila  Conceição"), 'MARIA DAVILA CONCEICAO');
assert.equal(isIdentityCard('RG'), true);
assert.equal(isIdentityCard('Carteira de Identidade'), true);
assert.equal(isIdentityCard('CNH - CARTEIRA NACIONAL DE HABILITAÇÃO'), false);
assert.equal(isIdentityCard('RIC - REGISTRO DE IDENTIDADE CIVIL'), false);

// PROP-588: estrangeiro → Documento de Identificação + Carteira de Identidade Estrangeira, Polícia Federal, UF em branco.
const estrangeiro = await rodar('novo', false, {
  ...dados,
  'Tipo de Documento de Identificação': 'RNE - REGISTRO NACIONAL DE ESTRANGEIRO',
  'Órgão Emissor': 'DPF',
  'UF do Documento': 'CE',
});
assert.equal(estrangeiro.resultado.status, 'completed', estrangeiro.resultado.message);
assert.equal(estrangeiro.registro.campos.tipoDoc, '1');
assert.equal(estrangeiro.registro.campos.subtipoDoc, '3');
assert.equal(estrangeiro.registro.campos.orgao, '3');
assert.equal(estrangeiro.registro.campos.ufDoc, '');
assert.equal(isForeignIdentityCard('CARTEIRA DE IDENTIDADE ESTRANGEIRA'), true);
assert.equal(isForeignIdentityCard('CRNM'), true);
assert.equal(isForeignIdentityCard('Registro Nacional Migratório'), true);
assert.equal(isForeignIdentityCard('RG - REGISTRO GERAL'), false);
assert.equal(isForeignIdentityCard('CNH - CARTEIRA NACIONAL DE HABILITAÇÃO'), false);

// PROP-580: sair do número do documento recarrega a página antes do Órgão Emissor.
const postback = await rodar('postback_documento', false);
assert.equal(postback.registro.campos.postbacks, '1');
assert.equal(postback.resultado.status, 'completed', postback.resultado.message);
assert.equal(postback.registro.campos.numDoc, '01234567890');
assert.equal(postback.registro.campos.orgao, '1');
assert.equal(postback.registro.campos.ufDoc, '1');
assert.equal(postback.registro.campos.nome, 'MARIA EXEMPLO DA SILVA');

// Sem renda: passa pela Renda Formal só com "SEM RENDA" e salva na lista.
const semRenda = await rodar('novo', false, {
  ...dados,
  'Característica da Renda': 'SEM RENDA',
  'Tipo de Fonte': '',
  'CPF/CNPJ da Fonte Pagadora': '',
  'Ocupação da Renda Formal': '',
  'Data de Admissão': '',
  'Renda Bruta': '',
  'Renda Líquida': '',
});
assert.equal(semRenda.resultado.status, 'completed', semRenda.resultado.message);
assert.equal(semRenda.registro.campos.caract, '2');
assert.equal(semRenda.registro.campos.agencia, '9');

// PROP-580: sem renda, informal, "DO LAR" fora da lista e órgão errado para CNH.
const prop580 = await rodar('novo', false, {
  ...dados,
  'Característica da Renda': 'SEM RENDA',
  'Tipo de Fonte': '',
  'CPF/CNPJ da Fonte Pagadora': '',
  'Ocupação da Renda Formal': '',
  'Data de Admissão': '',
  'Renda Bruta': '',
  'Renda Líquida': '',
  'Tipo de Ocupação': 'INFORMAL',
  Ocupação: 'DO LAR',
  'Órgão Emissor': 'POLICIA FEDERAL',
  'Empréstimos/Financiamentos': 'NÃO',
  'Financiamento Habitacional': 'NÃO',
  'Movimentação de Conta de Depósito/Poupança': 'NÃO',
  'Cartão de Crédito': 'NÃO',
  Investimentos: 'SIM',
  'Operações Internacionais/Câmbio': 'SIM',
});
assert.equal(prop580.resultado.status, 'completed', prop580.resultado.message);
assert.equal(prop580.registro.campos.ocupInf, '2', 'ocupação fora da lista: usa "OUTROS" da lista INFORMAL');
assert.equal(prop580.registro.campos.ocup, '', 'lista FORMAL (escondida) fica intacta');
assert.equal(prop580.registro.campos.orgao, '1', 'CNH: órgão de trânsito');
assert.equal(prop580.registro.campos.p2, 'on', 'Empréstimos/Financiamentos sempre marcado');
assert.equal(prop580.registro.campos.fh, 'true', 'Financiamento Habitacional sempre SIM');
assert.equal(prop580.registro.campos.p1, 'on', 'Movimentação de Conta sempre marcada');
assert.equal(prop580.registro.campos.p4, 'on', 'Cartão de Crédito sempre marcado');
assert.equal(prop580.registro.campos.p3, undefined, 'Investimentos sempre desmarcado');
assert.equal(prop580.registro.campos.p6, undefined, 'Operações Internacionais sempre desmarcado');
assert.match(prop580.resultado.message, /"DO LAR" não existe em "Ocupação"; usei "OUTROS"/);

// PROP-581: divorciada com CPF do ex lido da certidão: o robô não preenche cônjuge.
const divorciada = await rodar('novo', false, { ...dados, 'Estado Civil': 'DIVORCIADO (A)' });
assert.equal(divorciada.resultado.status, 'completed', divorciada.resultado.message);
assert.equal(divorciada.registro.campos.cpfConjuge, '');

// PROP-581: "VENDEDOR(A)" vale como "VENDEDOR" nas listas de ocupação.
const vendedora = await rodar('novo', false, { ...dados, Ocupação: 'VENDEDOR(A)', 'Ocupação da Renda Formal': 'VENDEDOR(A)' });
assert.equal(vendedora.resultado.status, 'completed', vendedora.resultado.message);
assert.equal(vendedora.registro.campos.ocup, '2');
assert.equal(vendedora.registro.campos.ocupRenda, '2');

// Opção que não existe e sem alternativa: a mensagem mostra as opções da tela.
const sexo = await rodar('novo', false, { ...dados, Sexo: 'OUTRO' });
assert.equal(sexo.resultado.status, 'needs_review');
assert.match(sexo.resultado.message, /opções na tela: FEMININO \/ MASCULINO/);

// Atividade da renda informal fora da lista: uma que comece igual, senão qualquer uma.
{
  const informal = {
    ...dados,
    'Atividade da Renda Informal': 'VENDAS',
    'Data de Início da Renda Informal': '01/01/2020',
    'Renda Informal Líquida Mensal': '1500,00',
  };
  const vendas = await rodar('novo', false, informal);
  assert.equal(vendas.resultado.status, 'completed', vendas.resultado.message);
  assert.equal(vendas.registro.campos.atividade, '3', '"VENDAS" → "VENDEDOR AUTONOMO"');
  assert.match(vendas.resultado.message, /"VENDAS" não existe em "Atividade da Renda Informal"; usei "VENDEDOR AUTONOMO"/);

  const outra = await rodar('novo', false, { ...informal, 'Atividade da Renda Informal': 'PIPOQUEIRO' });
  assert.equal(outra.resultado.status, 'completed', outra.resultado.message);
  assert.equal(outra.registro.campos.atividade, '1', 'sem parecida: a primeira da lista');
}

// Valores em reais: a Caixa lê o digitado como centavos; o robô manda sempre com ",00".
assert.equal(toMoney("4000"), "4000,00");
assert.equal(toMoney("4.000"), "4000,00");
assert.equal(toMoney("R$ 4.000,5"), "4000,50");
assert.equal(toMoney("2969.39"), "2969,39");
assert.equal(toMoney("2.969,39"), "2969,39");
assert.equal(toMoney("0,00"), "0,00");
{
  const renda = await rodar("novo", false, {
    ...dados,
    "Atividade da Renda Informal": "VENDEDOR AUTONOMO",
    "Data de Início da Renda Informal": "15/08/2023",
    "Renda Informal Líquida Mensal": "4000",
  });
  assert.equal(renda.resultado.status, "completed", renda.resultado.message);
  assert.equal(renda.registro.campos.rendaInformal, "4000,00", "PROP-582: 4000 não pode virar 40,00");
}

// PROP-581: cliente atendido por outro convênio. O robô não responde ao aviso e devolve bloqueado.
{
  const convenio = await rodar('outro_convenio', false);
  assert.equal(convenio.resultado.status, 'blocked', convenio.resultado.message);
  assert.match(convenio.resultado.message, /outro convênio/);
  assert.equal(convenio.registro.concluido, false);
}

// Data do comprovante: só os 2 últimos meses valem na Caixa.
{
  const hoje = new Date(2026, 11, 8); // 08/12/2026
  assert.equal(incomeProofMonth('11/2026', hoje), '11/2026');
  assert.equal(incomeProofMonth('15/10/2026', hoje), '10/2026');
  assert.equal(incomeProofMonth('12/26', hoje), '12/2026');
  assert.equal(incomeProofMonth('09/2026', hoje), '', 'mais de 2 meses atrás');
  assert.equal(incomeProofMonth('01/2027', hoje), '', 'mês futuro');
  assert.equal(incomeProofMonth('', hoje), '');
  const ir = 'DECLARAÇÃO DE IMPOSTO DE RENDA';
  for (const entrega of ['05/2026', '08/2026', '']) {
    assert.equal(incomeProofMonth(entrega, hoje, ir), '12/2026', 'IR: sempre o mês do cadastro (PROP-621)');
  }
  assert.match(incomeProofProblem('09/2026', '', hoje), /até 2 meses antes/);
  assert.equal(incomeProofMonth('01/2026', hoje, 'NOTAS FISCAIS DE VENDAS (ATIVIDADE RURAL)'), '01/2026', 'notas rurais: 12 meses');
}

// Documento e data do comprovante informados na proposta: o robô usa esses.
{
  const agora = new Date();
  const mesAtual = `${String(agora.getMonth() + 1).padStart(2, '0')}/${agora.getFullYear()}`;
  const comprovante = await rodar('novo', false, {
    ...dados,
    'Documento de Comprovante de Renda': 'DECORE',
    'Data do Comprovante de Renda': mesAtual,
  });
  assert.equal(comprovante.resultado.status, 'completed', comprovante.resultado.message);
  assert.equal(comprovante.registro.campos.comprovante, '2');
  assert.equal(comprovante.registro.campos.dtRefCompr, mesAtual);
  assert.doesNotMatch(comprovante.resultado.message, /Comprovante de Renda/);
}

// Declaração de IR com o mês da entrega: vai com o mês do cadastro (PROP-621).
{
  const agora = new Date();
  const mesAtual = `${String(agora.getMonth() + 1).padStart(2, '0')}/${agora.getFullYear()}`;
  const declaracao = await rodar('novo', false, {
    ...dados,
    'Documento de Comprovante de Renda': 'DECLARAÇÃO DE IMPOSTO DE RENDA',
    'Data do Comprovante de Renda': '07/2020',
  });
  assert.equal(declaracao.resultado.status, 'completed', declaracao.resultado.message);
  assert.equal(declaracao.registro.campos.dtRefCompr, mesAtual);
}

// Comprovante de renda vencido (mais de 2 meses): norma da Caixa, não troca a data, para e avisa.
{
  const vencido = await rodar('novo', false, { ...dados, 'Data do Comprovante de Renda': '01/2020' });
  assert.equal(vencido.resultado.status, 'needs_review', vencido.resultado.message);
  assert.match(vencido.resultado.message, /comprovante de renda é de 01\/2020 .* peça um comprovante atual/);
  assert.notEqual(vencido.registro.campos.dtRefCompr, '01/2020');
  assert.doesNotMatch(vencido.resultado.message, /não avançou|não recebeu/);
  const semData = await rodar('novo', false, { ...dados, 'Data do Comprovante de Renda': '' });
  assert.equal(semData.resultado.status, 'needs_review', semData.resultado.message);
  assert.match(semData.resultado.message, /falta o mês\/ano do comprovante de renda/);
}

// CEP que a Caixa não tem (PROP-592): procura nos Correios o CEP da mesma rua pela faixa de número.
{
  // Resposta real do ViaCEP (11/12/2026) para Avenida I, Fortaleza.
  const avenidaI: ViaCepEntry[] = [
    { cep: '60533-674', logradouro: 'Avenida I', complemento: '(Cj Ceará) - de 668 ao fim - lado par', bairro: 'Conjunto Ceará II', localidade: 'Fortaleza', uf: 'CE' },
    { cep: '60533-672', logradouro: 'Avenida I', complemento: '(Cj Ceará) - até 666 - lado par', bairro: 'Conjunto Ceará I', localidade: 'Fortaleza', uf: 'CE' },
    { cep: '60763-495', logradouro: 'Avenida I', complemento: '', bairro: 'Conjunto Esperança', localidade: 'Fortaleza', uf: 'CE' },
    { cep: '60531-515', logradouro: 'Rua 236 do Conjunto Ceará I', complemento: '', bairro: 'Conjunto Ceará I', localidade: 'Fortaleza', uf: 'CE' },
  ];
  const urls: string[] = [];
  const correios = async (url: string) => {
    urls.push(url);
    return /AVENIDA%20I\//.test(url) ? avenidaI : /\/60533671\//.test(url) ? { erro: 'true' } : [];
  };
  const endereco592 = { cep: '60533671', street: 'I CONJUNTO CEARA', number: '920', district: 'CONJUNTO CEARA', city: 'FORTALEZA', uf: 'CE' };

  assert.equal(streetCore('I CONJUNTO CEARA', 'CONJUNTO CEARA'), 'I');
  assert.equal(streetCore('Avenida I', 'Conjunto Ceará II'), 'I');
  assert.equal(streetCore('Rua 236 do Conjunto Ceará I', 'Conjunto Ceará I'), '236');
  assert.equal(numberFits('(Cj Ceará) - até 666 - lado par', '920'), false);
  assert.equal(numberFits('(Cj Ceará) - de 668 ao fim - lado par', '920'), true);
  assert.equal(numberFits('(Cj Ceará) - de 668 ao fim - lado par', '921'), false, 'lado ímpar');
  assert.equal(numberFits('de 1 a 99 - lado ímpar', '51'), true);
  assert.equal(numberFits('', '920'), undefined);

  const ranking = rankCandidates(endereco592, avenidaI);
  assert.deepEqual(ranking.map((item) => item.cep), ['60533674'], '920 é do trecho de 668 ao fim; a Avenida I do Conjunto Esperança é outra');

  const achados = await findCepCandidates(endereco592, 4, correios);
  assert.equal(achados[0]?.cep, '60533674');
  assert.ok(urls.some((url) => url.includes('/CE/FORTALEZA/AVENIDA%20I/json/')), urls.join('\n'));

  // PROP-598: Fortaleza tem dezenas de "Rua B"; o conjunto escrito no endereço decide qual é.
  // Resposta real do ViaCEP (15/12/2026) para Rua B, Fortaleza (trecho).
  const ruaB: ViaCepEntry[] = [
    { cep: '60540-258', logradouro: 'Rua B', complemento: '(Cj Palmares)', bairro: 'Granja Lisboa', localidade: 'Fortaleza', uf: 'CE' },
    { cep: '60762-592', logradouro: 'Rua B', complemento: '(Cj Res Marcos Freire)', bairro: 'Mondubim', localidade: 'Fortaleza', uf: 'CE' },
    { cep: '60874-407', logradouro: 'Rua B', complemento: '', bairro: 'Pedras', localidade: 'Fortaleza', uf: 'CE' },
    { cep: '60873-565', logradouro: 'Rua B', complemento: '(Conjunto Residencial dos Escritores', bairro: 'Paupina', localidade: 'Fortaleza', uf: 'CE' },
    { cep: '60872-402', logradouro: 'Rua B', complemento: '(Cj Res Messejana II)', bairro: 'Coaçu', localidade: 'Fortaleza', uf: 'CE' },
  ];
  const endereco598 = { cep: '60873640', street: 'B CONJ RES DOS ESCRITORES', number: '200', district: 'PAUPINA', city: 'FORTALEZA', uf: 'CE' };
  assert.equal(streetCore(endereco598.street, endereco598.district), 'B');
  assert.equal(estateOf(endereco598.street), 'CONJ RES DOS ESCRITORES');
  assert.deepEqual(estateWords('(Cj Res Messejana II)'), ['MESSEJANA']);
  const ranking598 = rankCandidates(endereco598, ruaB);
  assert.equal(ranking598[0]?.cep, '60873565', JSON.stringify(ranking598));
  assert.deepEqual(ranking598.map((item) => item.cep), ['60873565'], 'Rua B de outro conjunto ou bairro fica de fora');
  const urls598: string[] = [];
  const achados598 = await findCepCandidates(endereco598, 4, async (url) => {
    urls598.push(url);
    return /RUA%20B\//.test(url) ? ruaB : /\/60873640\//.test(url) ? { erro: 'true' } : [];
  });
  assert.equal(achados598[0]?.cep, '60873565', urls598.join('\n'));

  setCepFinderForTests((address) => findCepCandidates(address, 4, correios));
  const prop592 = await rodar('novo', false, { ...dados, ...{ CEP: '60533671', Endereço: 'I CONJUNTO CEARA', Número: '920', Bairro: 'CONJUNTO CEARA', Município: 'FORTALEZA', 'UF do Endereço': 'CE' } });
  assert.equal(prop592.resultado.status, 'completed', prop592.resultado.message);
  assert.equal(prop592.registro.campos.cep, '60533674');
  assert.equal(prop592.registro.campos.numero, '920');
  assert.match(prop592.resultado.message, /a Caixa não tem o CEP 60533-671.*usei o 60533-674.*Avenida I, de 668 ao fim - lado par/);

  // Nada nos Correios: para com o motivo certo, sem o "Digite um CEP válido" da seta.
  setCepFinderForTests(async () => []);
  const semCep = await rodar('novo', false, { ...dados, CEP: '99999999' });
  assert.equal(semCep.resultado.status, 'needs_review');
  assert.equal(semCep.registro.concluido, false);
  assert.match(semCep.resultado.message, /o CAIXA Aqui não encontrou o CEP 99999-999 na base dela \("CEP não localizado"\) e não achei nos Correios/);
  assert.doesNotMatch(semCep.resultado.message, /Digite um CEP|seta/);
}

// Consulta no CAIXA Aqui (só leitura): lê o que a Caixa tem, avança pela seta, não altera nada.
async function consultar(cenario: Cenario) {
  // Um navegador para todos os cenários; cada cenário tem o seu contexto (cookies e rotas próprios).
  const context = await navegador.newContext();
  const registro = await instalarCaixaSimulado(context, cenario);
  const page = await context.newPage();
  await page.goto('https://caixaaqui.caixa.gov.br/caixaaqui/CaixaAquiController');
  const resultado = await consultClient(page, job());
  await context.close();
  console.log(`consulta ${cenario}:`, resultado.status, '-', resultado.message);
  return { resultado, registro };
}

const consultaJa = await consultar('ja_cadastrado_informal');
assert.equal(consultaJa.resultado.status, 'completed', consultaJa.resultado.message);
assert.equal(consultaJa.resultado.snapshot?.prefilled, true);
assert.ok((consultaJa.resultado.snapshot?.partsRead ?? 0) >= 2, 'avançou pela seta até as rendas');
assert.match(consultaJa.resultado.snapshot?.informalIncomes ?? '', /CONFEITEIRO/);
assert.match(consultaJa.resultado.snapshot?.formalIncomes ?? '', /COMPROVADA/);
assert.ok(consultaJa.resultado.snapshot?.fields.some((field) => /Comprovante Resid/i.test(field.label)), JSON.stringify(consultaJa.resultado.snapshot?.fields));
assert.match(consultaJa.resultado.message, /Nada foi alterado/);
assert.match(consultaJa.resultado.message, /Comprovante de residência na Caixa: 01\/2025\./);
assert.equal(consultaJa.registro.concluido, false, 'não concluiu');
assert.equal(consultaJa.registro.campos.rendaRemovida, undefined, 'não excluiu renda');
assert.equal(consultaJa.registro.campos.informalRemovida, undefined);
assert.equal(consultaJa.registro.rendaSalva, false);

// A Caixa exige o tipo de logradouro (vazio no cadastro dela) para sair da parte 1:
// o robô escolhe só na tela, chega nas rendas e não salva nada.
const consultaTrava = await consultar('ja_cadastrado_sem_tipo_logradouro');
assert.equal(consultaTrava.resultado.status, 'completed', consultaTrava.resultado.message);
assert.equal(consultaTrava.resultado.snapshot?.stoppedReason, null, consultaTrava.resultado.message);
assert.deepEqual(consultaTrava.resultado.snapshot?.chosenOnScreen, [{ label: 'Endereço', value: 'AVENIDA' }]);
assert.match(consultaTrava.resultado.snapshot?.informalIncomes ?? '', /CONFEITEIRO/);
assert.match(consultaTrava.resultado.message, /escolhi só na tela \(não salvei\): Endereço = AVENIDA/);
assert.match(consultaTrava.resultado.message, /Comprovante de residência na Caixa: 11\/2026\./);
assert.equal(consultaTrava.registro.concluido, false);
assert.equal(consultaTrava.registro.rendaSalva, false);
assert.equal(consultaTrava.registro.campos.rendaRemovida, undefined);

const consultaNovo = await consultar('novo');
assert.equal(consultaNovo.resultado.status, 'not_registered', consultaNovo.resultado.message);
assert.equal(consultaNovo.registro.concluido, false);

await navegador.close();

console.log('\nTodos os cenários simulados passaram.');
