import type { BrowserContext } from 'playwright';

/**
 * Cópia simplificada das telas do CAIXA Aqui, montada a partir dos prints do
 * operador (dezembro/2026), para testar o robô sem tocar no sistema real.
 * Quando houver o HTML real das telas, ajuste esta cópia para ficar igual.
 */
export type Cenario =
  | 'novo'
  | 'bloqueado'
  | 'ja_cadastrado'
  | 'sessao_cai_no_formulario'
  | 'identificacao_positiva'
  /** Pai + Número da Identidade (pergunta que o robô não responde); a Caixa libera só com Consultar. */
  | 'identificacao_identidade'
  /** Sair do número do documento recarrega a página (postback), como na PROP-580. */
  | 'postback_documento'
  /** Formulário abre com o aviso de cliente atendido por outro convênio (PROP-581). */
  | 'outro_convenio'
  /** Já cadastrado com comprovante de residência do mês atual (menos de 60 dias). */
  | 'ja_cadastrado_recente'
  /** Já cadastrado: residência antiga, renda com comprovante do mês atual. */
  | 'ja_cadastrado_renda_recente'
  /** Já cadastrado: residência e renda com comprovantes de mais de 60 dias. */
  | 'ja_cadastrado_antigo'
  /** Residência antiga e renda INFORMAL já cadastrada (PROP-598): fica como está. */
  | 'ja_cadastrado_informal'
  /** Como a tela real (PROP-622): a renda informal antiga fica numa parte depois da formal. */
  | 'ja_cadastrado_informal_separada'
  /** O mesmo, com comprovante de residência do mês atual (menos de 60 dias). */
  | 'ja_cadastrado_informal_separada_recente'
  /** Como a tela real da PROP-598: a renda ativa (informal) não aparece na parte da Renda Formal. */
  | 'ja_cadastrado_renda_ativa'
  /** Cadastro antigo sem "tipo de logradouro": a Caixa não deixa avançar da parte 1 sem ele. */
  | 'ja_cadastrado_sem_tipo_logradouro'
  /** Comprovante do mês atual, rua preenchida e tipo de logradouro vazio: a Caixa não avança sem ele. */
  | 'ja_cadastrado_recente_sem_tipo_logradouro'
  /** CEP geral da cidade (PROP-600): a Caixa não traz a rua nem o tipo de logradouro e exige o tipo. */
  | 'cep_geral_cidade'
  /** PROP-614: o SICLI recusa o vínculo com o cônjuge até o cadastro ser concluído como solteiro. */
  | 'vinculo_conjuge';

const hoje = new Date();
const MES_ATUAL = String(hoje.getMonth() + 1).padStart(2, '0');
const ANO_ATUAL = String(hoje.getFullYear());

/** Depois do postback, a página volta com os valores que o formulário enviou. */
const restaurarValores = `<script>
  (function () {
    var params = new URLSearchParams(location.search);
    var form = document.forms[0];
    if (params.get('natUf') === '1') {
      document.getElementById('natCidade').innerHTML =
        '<option value=""></option><option value="10">FORTALEZA</option><option value="11">CAUCAIA</option>';
    }
    params.forEach(function (valor, nome) {
      var campo = form.elements[nome];
      if (!campo) return;
      if (campo.type === 'checkbox') campo.checked = true;
      else campo.value = valor;
    });
  })();
</script>`;

/** Tela pedida pela Caixa para CPF que ela já conhece (print de 08/12/2026). */
function identificacaoPositiva(aviso = '', segunda = 'Número da Carteira Nacional de Habilitação:'): string {
  return pagina(`<h1>Cadastro de Clientes</h1>${aviso ? `<p>${aviso}</p>` : ''}
  <form method="get" action="${BASE}/identificacao"><table>
    <tr><th class="titulo" colspan="2">Identificação Positiva</th></tr>
    <tr><td>Primeiro Nome do Pai</td><td><input name="pai"></td></tr>
    <tr><td>${segunda}</td><td><input name="cnh"></td></tr>
  </table><input type="submit" value="Consultar"></form>`);
}

export interface Registro {
  concluido: boolean;
  rendaSalva: boolean;
  campos: Record<string, string>;
}

const BASE = 'https://caixaaqui.caixa.gov.br/caixaaqui/CaixaAquiController';

const rodape = `
  <table><tr>
    <td>Código do Convênio</td><td>00000000-0</td>
    <td>Identificação do Operador</td><td>00000000</td>
  </tr></table>`;

const pagina = (corpo: string, logado = true) => `<!doctype html><html><head><meta charset="utf-8">
  <style>td,th{border:1px solid #ccc;padding:4px} .titulo{background:#005ca9;color:#fff}</style></head>
  <body>${corpo}${logado ? rodape : ''}</body></html>`;

const menu = (itens: Array<[string, string]>) =>
  pagina(`<div>${itens.map(([texto, href]) => `<p><a href="${href}">${texto}</a></p>`).join('')}<p><a href="${BASE}/sair">Sair</a></p></div>`);

const opcoes = (lista: string[], selecionada = '') =>
  `<option value=""></option>${lista
    .map((item, index) => `<option value="${index + 1}"${item === selecionada ? ' selected' : ''}>${item}</option>`)
    .join('')}`;

function parte1(preenchido: boolean, postback: 'nao' | 'envia' | 'voltou' = 'nao', residencia: [string, string] = ['', '']): string {
  const v = (valor: string) => (preenchido ? valor : '');
  const aoSairDoDocumento =
    postback === 'envia'
      ? ` onchange="this.form.action='${BASE}/postback'; this.form.submit()"`
      : '';
  return pagina(`
  <form method="get" action="${BASE}/cadastro_cliente_parte2">
  <table>
    <tr><th class="titulo" colspan="4">Dados Cadastrais</th></tr>
    <tr><td>CPF do Cliente</td><td colspan="3"><input name="cpf" value="52998224725" readonly></td></tr>
    <tr><td>Nome do Cliente<br>(Completo - sem<br>abreviações)</td><td colspan="3"><input name="nome" value="${v('MARIA EXEMPLO DA SILVA')}"></td></tr>
    <tr><td>Declaração de<br>Propósitos</td><td colspan="3">
      <div><input type="checkbox" name="p1"> Movimentação de Conta de Depósito/Poupança</div>
      <div><input type="checkbox" name="p2"> Empréstimos/Financiamentos</div>
      <div>&nbsp;&nbsp;&nbsp;<b>Financiamento Habitacional</b> &nbsp;&nbsp;&nbsp;
        <input type="radio" id="habitacionalSIM" name="fh" value="true">&nbsp;&nbsp;&nbsp;<b>SIM</b> &nbsp;&nbsp;&nbsp;
        <input type="radio" id="habitacionalNAO" name="fh" value="false" checked>&nbsp;&nbsp;&nbsp;<b>NÃO</b></div>
      <div><input type="checkbox" name="p3"> Investimentos</div>
      <div><input type="checkbox" name="p4"> Cartão de Crédito</div>
      <div><input type="checkbox" name="p5"> Seguros/Previdência Privada/Capitalização/Consórcios</div>
      <div><input type="checkbox" name="p6"> Operações Internacionais/Câmbio</div>
    </td></tr>
    <tr><td>Nome do Cliente<br>(Formato<br>Reduzido)</td><td colspan="3"><input name="nomeReduzido"></td></tr>
    <tr><td>Data de<br>Nascimento</td><td><input name="nascimento" maxlength="10"></td><td>Sexo:</td><td><select name="sexo">${opcoes(['FEMININO', 'MASCULINO'])}</select></td></tr>
    <tr><td>Nacionalidade</td><td colspan="3"><select name="nacionalidade">${opcoes(['BRASILEIRA', 'ESTRANGEIRA'])}</select></td></tr>
    <tr><td>Naturalidade</td><td><select name="natUf" onchange="carregaCidades(this, 'natCidade')">${opcoes(['CE', 'SP'])}</select></td>
        <td colspan="2"><select name="natCidade" id="natCidade"><option value=""></option></select></td></tr>
    <tr><td>Nome do Pai</td><td colspan="3"><input name="pai"></td></tr>
    <tr><td>Nome da Mãe</td><td colspan="3"><input name="mae" value="${v('ANA EXEMPLO')}"></td></tr>
    <tr><td>Grau de<br>Instrução</td><td colspan="3"><select name="instrucao">${opcoes(['ENSINO MEDIO COMPLETO', 'SUPERIOR COMPLETO'], preenchido ? 'SUPERIOR COMPLETO' : '')}</select></td></tr>
    <tr><td>PIS/NIS</td><td colspan="3"><input name="pis" value="${v('12345678901')}"></td></tr>
    <tr><td>Tipo de<br>Documento de<br>Identificação</td><td colspan="3"><select name="tipoDoc" onchange="document.getElementById('linhaSubtipo').style.display = this.options[this.selectedIndex].text === 'DOCUMENTO DE IDENTIFICAÇÃO' ? '' : 'none'">${opcoes(['DOCUMENTO DE IDENTIFICAÇÃO', 'RIC - REGISTRO DE IDENTIDADE CIVIL', 'PASSAPORTE', 'CNH - CARTEIRA NACIONAL DE HABILITAÇÃO'])}</select></td></tr>
    <tr id="linhaSubtipo" style="display:none"><td>Subtipo do<br>Documento</td><td colspan="3"><select name="subtipoDoc">${opcoes(['CARTEIRA DE IDENTIDADE', 'CARTEIRA FUNCIONAL', 'CARTEIRA DE IDENTIDADE ESTRANGEIRA'])}</select></td></tr>
    <tr><td>Número da<br>Carteira<br>Nacional de<br>Habilitação</td><td colspan="3"><input name="numDoc"${aoSairDoDocumento}></td></tr>
    <tr><td>Órgão Emissor</td><td colspan="3"><select name="orgao">${opcoes(['ÓRGÃO DE TRÂNSITO', 'SECRETARIA DE SEGURANÇA PÚBLICA', 'POLÍCIA FEDERAL'])}</select></td></tr>
    <tr><td>UF</td><td colspan="3"><select name="ufDoc">${opcoes(['CE', 'SP'])}</select></td></tr>
    <tr><td>Data 1ª<br>Habilitação</td><td colspan="3"><input name="primeiraHab"></td></tr>
    <tr><td>Data de<br>Emissão</td><td><input name="emissao"></td><td>Data Fim<br>Validade</td><td><input name="validade"></td></tr>
    <tr><td>Estado Civil</td><td colspan="3"><select name="civil" onchange="document.getElementsByName('cpfConjuge')[0].style.display = (this.value === '2' || this.value === '3') ? '' : 'none'">${opcoes(['SOLTEIRO (A)', 'CASADO (A) COM COMUNHÃO PARCIAL DE BENS', 'CASADO (A) COM COMUNHÃO UNIVERSAL DE BENS', 'DIVORCIADO (A)'], preenchido ? 'SOLTEIRO (A)' : '')}</select></td></tr>
    <tr><td>Tipo de<br>Ocupação</td><td colspan="3"><select name="tipoOcup" onchange="var f = this.value === '1'; document.getElementById('divFormal').style.display = f ? 'inline' : 'none'; document.getElementById('divInformal').style.display = f ? 'none' : 'inline';">${opcoes(['FORMAL', 'INFORMAL'])}</select></td></tr>
    <tr><td>Ocupação</td><td colspan="3">
      <div id="divFormal" style="display:none"><select name="ocup">${opcoes(['ELETRICISTA E ASSEMELHADOS', 'VENDEDOR'])}</select></div>
      <div id="divInformal" style="display:none"><select name="ocupInf">${opcoes(['AMBULANTE', 'OUTROS'])}</select></div></td></tr>
  </table>
  <table>
    <tr><th class="titulo" colspan="2">Dados do Cônjuge</th></tr>
    <tr><td>CPF</td><td><input name="cpfConjuge" style="display:none"><input type="button" value="Consultar" onclick="document.getElementById('nomeConjuge').value='CONJUGE EXEMPLO'"></td></tr>
    <tr><td>Nome</td><td><input id="nomeConjuge" disabled></td></tr>
  </table>
  <table>
    <tr><th class="titulo" colspan="4">Endereço</th></tr>
    <tr><td>CEP</td><td colspan="3"><input name="cep" value="${v('60000000')}"> <input type="button" value="Consultar" onclick="consultaCep()"> <input type="button" value="Localizar CEP - Correios"></td></tr>
    <tr><td>Endereço</td><td><select name="tipoLog"><option></option><option value="AV ">AVENIDA</option><option value="R  ">RUA</option><option value="SIT">SÍTIO</option><option value="TV ">TRAVESSA</option></select></td><td colspan="2"><input name="logradouro" id="logradouro"></td></tr>
    <tr><td>Número</td><td><input name="numero" value="${v('10')}" onkeypress="return event.charCode >= 48 && event.charCode <= 57;"></td><td>Complemento</td><td><input name="complemento"></td></tr>
    <tr><td>Bairro</td><td colspan="3"><input name="bairro" id="bairro"></td></tr>
    <tr><td>UF</td><td><input id="ufEnd" disabled></td><td>Município</td><td><input id="munEnd" disabled></td></tr>
    <tr><td>Tipo de<br>Imóvel</td><td colspan="3"><select name="tipoImovel">${opcoes(['CASA', 'APARTAMENTO'])}</select></td></tr>
    <tr><td>Ocupação do<br>Imóvel</td><td colspan="3"><select name="ocupImovel">${opcoes(['PROPRIO', 'ALUGADO', 'OUTROS'])}</select></td></tr>
    <tr><td>Comprovante<br>Residência</td><td colspan="3"><input name="mesComp" size="2" value="${residencia[0]}"> / <input name="anoComp" size="4" value="${residencia[1]}"></td></tr>
  </table>
  <table><tr><th class="titulo" colspan="2">Telefone</th></tr>
    <tr><td>Telefone Celular</td><td><input name="ddd" size="2"> <input name="cel"></td></tr></table>
  <table><tr><th class="titulo">E-mail</th></tr><tr><td><input name="email"></td></tr></table>
  <a href="#" onclick="if (window.exigeTipoLog && !document.forms[0].tipoLog.value) { alert('Selecione o tipo de logradouro.'); return false; } document.forms[0].submit(); return false;"><img alt="" src="${BASE}/img/seta_direita.png" width="20" height="30"></a>
  </form>
  <script>
    function carregaCidades(uf, alvo) {
      setTimeout(function () {
        document.getElementById(alvo).innerHTML = uf.value === '1'
          ? '<option value=""></option><option value="10">FORTALEZA</option><option value="11">CAUCAIA</option>'
          : '<option value=""></option><option value="20">SAO PAULO</option>';
      }, 300);
    }
    function consultaCep() {
      // CEP que a base da Caixa não tem (PROP-592): avisa e apaga o campo, como a tela real.
      var cep = document.getElementsByName('cep')[0];
      if (cep.value === '60533671' || cep.value === '99999999') {
        alert('CEP não localizado.');
        cep.value = '';
        return;
      }
      // CEP geral da cidade: a Caixa só traz UF e município (PROP-600).
      if (cep.value === '62910000') {
        document.getElementById('ufEnd').value = 'CE';
        document.getElementById('munEnd').value = 'PALHANO';
        return;
      }
      document.forms[0].tipoLog.value = 'R  ';
      document.getElementById('logradouro').value = 'RUA DOS CORREIOS';
      document.getElementById('bairro').value = 'CENTRO';
      document.getElementById('ufEnd').value = 'CE';
      document.getElementById('munEnd').value = 'FORTALEZA';
    }
  </script>${postback === 'voltou' ? restaurarValores : ''}`);
}

/** Renda que a Caixa já tinha, com o link de excluir (como o removeRendaFormal da tela real). */
// Igual à lista da tela real (print de 10/12/2026): a data vem como "6/2026", sem zero.
const rendaExistente = (comprovante: string) => `
  <table id="comprovada" class="tbBrancoRendas">
    <tr id="tr1"><td class="textoAzul">Jurídica</td><td colspan="3">07316197000898</td></tr>
    <tr id="tr2"><td class="textoAzul">Ocupação</td><td colspan="3">AUXILIAR DE ESCRITORIO E ASSEMELHADOS</td></tr>
    <tr id="tr3"><td class="textoAzul">Admissão</td><td colspan="3">10/07/2025</td></tr>
    <tr id="tr4"><td class="textoAzul">Característica da Renda</td><td colspan="3">COMPROVADA</td></tr>
    <tr id="tr5"><td class="textoAzul">Bruta</td><td>2087,76</td><td class="textoAzul">Líquida</td><td>1095,07</td></tr>
    <tr id="tr6"><td class="textoAzul">Comprovante de Renda</td><td colspan="3">CONTRACHEQUE/HOLLERITH</td></tr>
    <tr id="tr7"><td class="textoAzul">Data da Comprovação de Renda</td><td colspan="3">${comprovante}</td></tr>
    <tr id="tr8b"><td class="textoAzul">Valor do Imposto de Renda</td><td colspan="3">0,00</td></tr>
    <tr id="tr8b"><td class="textoAzul">Tempo no emprego anterior</td><td colspan="3"></td></tr>
    <tr id="tr8b"><td class="textoAzul">Ano de desligamento do emprego anterior</td><td colspan="3">0</td></tr>
    <tr id="tr9"><td colspan="4" align="right">
      <a class="btn-laranja" href="JavaScript:alterarRendaFormal('0');" title="Excluir"> Alterar </a>
      <a class="btn-azul" href="JavaScript:removeRendaFormal('0');" title="Excluir"> Excluir </a>
    </td></tr>
  </table>
  <script>
    function removeRendaFormal(index) { location.href = '${BASE}/remove_renda_formal?index=' + index; }
    function alterarRendaFormal() { document.title = 'alterou'; }
  </script>`;

/** Renda informal que a Caixa já tinha (fica na "Lista de Rendas Informais"). */
const rendaInformalExistente = `
  <table class="tbBrancoRendas">
    <tr><td class="textoAzul">Atividade</td><td>CONFEITEIRO</td></tr>
    <tr><td class="textoAzul">Data de Início</td><td>01/03/2020</td></tr>
    <tr><td class="textoAzul">Renda Líquida Mensal</td><td>1500,00</td></tr>
    <tr><td colspan="2" align="right"><a class="btn-azul" href="JavaScript:removeRendaInformal('0');" title="Excluir"> Excluir </a></td></tr>
  </table>
  <script>
    function removeRendaInformal(index) { location.href = '${BASE}/remove_renda_informal?index=' + index; }
  </script>`;

function parte2(existente = '', informalExistente = ''): string {
  return pagina(`
  <form method="get" action="${BASE}/concluir">
  <table>
    <tr><th class="titulo" colspan="4">Renda Formal</th></tr>
    <tr><td>Característica da Renda</td><td colspan="3"><select name="caract">${opcoes(['COMPROVADA', 'SEM RENDA'])}</select></td></tr>
    <tr><td>Tipo de Fonte</td><td colspan="3"><select name="tipoFonte" onchange="trocaFonte()">${opcoes(['FÍSICA', 'JURÍDICA'])}</select></td></tr>
    <tr id="trNumeroCnpj" hidden style="display: none"><td>CNPJ</td><td colspan="3"><input name="cnpjFonte"> <input type="button" value="Consultar" onclick="document.getElementById('nomeFonte').value='EMPRESA EXEMPLO LTDA'"></td></tr>
    <tr id="trNumeroCpf"><td>CPF</td><td colspan="3"><input name="cpfFonte"> <input type="button" value="Consultar" onclick="document.getElementById('nomeFonte').value='MARIA TESTE'"></td></tr>
    <tr><td>Nome da Fonte Pagadora</td><td colspan="3"><input id="nomeFonte" disabled></td></tr>
    <tr><td>Ocupação</td><td colspan="3"><select name="ocupRenda">${opcoes(['ELETRICISTA E ASSEMELHADOS', 'VENDEDOR'])}</select></td></tr>
    <tr><td>Data de Admissão</td><td colspan="3"><input name="admissao"></td></tr>
    <tr><td>Bruta</td><td><input name="bruta"></td><td>Líquida</td><td><input name="liquida"></td></tr>
    <tr><td>Documento de Comprovante de Renda</td><td colspan="3"><select name="comprovante">${opcoes(['CONTRACHEQUE/HOLLERITH', 'DECORE'])}</select></td></tr>
    <tr><td>Data do Comprovante de Renda</td><td colspan="3"><input name="dtRefCompr" maxlength="7" onkeypress="if (this.value.length == 2) this.value += '/'; return /[0-9]/.test(event.key);"></td></tr>
    <tr><td>Imposto de Renda Retido</td><td colspan="3"><input name="irRetido" value="0,00"></td></tr>
  </table>
  <input type="button" value="Salvar" onclick="salvarRenda()">
  <table id="lista"><tr><th class="titulo" colspan="2">Lista de Rendas Formais</th></tr></table>${existente}
  <table>
    <tr><th class="titulo" colspan="2">Renda Informal</th></tr>
    <tr><td>Nome da Atividade</td><td><select name="atividade">${opcoes(['ACOUGUEIRO', 'ADVOGADO', 'VENDEDOR AUTONOMO'])}</select></td></tr>
    <tr><td>Data de Início</td><td><input name="inicio"></td></tr>
    <tr><td>Renda Líquida Mensal</td><td><input name="rendaInformal"></td></tr>
  </table>
  <input type="button" value="Salvar" onclick="salvarRendaInformal()">
  <table id="listaInformal"><tr><th class="titulo">Lista de Rendas Informais</th></tr></table>${informalExistente}
  <input type="hidden" name="rendasSalvas" id="rendasSalvas" value="">
  <input type="hidden" name="informalSalva" id="informalSalva" value="">
  <h2>Cadastro de Clientes</h2>
  <table><tr><th class="titulo" colspan="2">Número de dependentes</th></tr>
    <tr><td>Número de Dependentes</td><td><input name="dependentes" value="0"></td></tr></table>
  <table><tr><th class="titulo" colspan="2">Valor Médio das Despesas Mensais do Grupo Familiar</th></tr>
    <tr><td>Aluguel</td><td><input name="aluguel" value="0,00"></td></tr>
    <tr><td>Condomínio</td><td><input name="condominio" value="0,00"></td></tr>
    <tr><td>Pensão Alimentícia</td><td><input name="pensao" value="0,00"></td></tr></table>
  <table><tr><th class="titulo" colspan="2">Agência de Relacionamento (Definida pelo Cliente)</th></tr>
    <tr><td>UF</td><td><select name="agUf" onchange="carregaMun(this)">${opcoes(['CE', 'SP'])}</select></td></tr>
    <tr><td>Município</td><td><select name="agMun" id="agMun" onchange="carregaAg(this)"><option value=""></option></select></td></tr>
    <tr><td>Código e Nome das Agências</td><td><select name="agencia" id="agencia"><option value=""></option></select></td></tr>
  </table>
  <input type="submit" value="Concluir Cadastro">
  </form>
  <script>
    // Como na Caixa: as linhas CNPJ e CPF existem sempre, nesta ordem, e só a do Tipo de Fonte aparece.
    function trocaFonte() {
      var juridica = document.forms[0].tipoFonte.selectedIndex === 2;
      [['trNumeroCnpj', juridica], ['trNumeroCpf', !juridica]].forEach(function (item) {
        var tr = document.getElementById(item[0]);
        tr.hidden = !item[1];
        tr.style.display = item[1] ? 'table-row' : 'none';
      });
    }
    function salvarRenda() {
      var fisica = document.forms[0].tipoFonte.selectedIndex === 1;
      var fonte = (fisica ? document.forms[0].cpfFonte : document.forms[0].cnpjFonte).value;
      var linha = document.createElement('tr');
      var semRenda = document.forms[0].caract.value === '2';
      // Como na Caixa (PROP-598): "sem renda" não salva se já há renda informal ativa.
      if (semRenda && (window.rendaAtiva || document.querySelector('a[href*="removeRendaInformal"]'))) { alert("Cliente cadastrado como 'sem renda' possui renda ativa! Atualizar o cadastro do cliente!"); return; }
      // Como na Caixa: renda COMPROVADA só salva com o comprovante e a data MM/AAAA.
      if (!semRenda && !document.forms[0].comprovante.value) { alert('Selecione um comprovante de renda.'); return; }
      if (!semRenda && !/^\\d{2}\\/\\d{4}$/.test(document.forms[0].dtRefCompr.value)) { alert('Preencha a data de referencia do comprovante.'); return; }
      // Mesma fonte pagadora duas vezes: a cópia recusa, para testar a renda que não entra na lista.
      if (!semRenda && document.getElementById('lista').textContent.includes(fonte)) { alert('Renda já cadastrada para esta fonte pagadora.'); return; }
      if (!semRenda) {
        var f = document.forms[0];
        document.getElementById('rendasSalvas').value += [fonte, f.ocupRenda.options[f.ocupRenda.selectedIndex].text, f.admissao.value, f.bruta.value, f.liquida.value, f.dtRefCompr.value].join('|') + ';';
      }
      linha.innerHTML = semRenda ? '<td>Sem Renda</td><td></td>' : '<td>' + (fisica ? 'Física' : 'Jurídica') + '</td><td>' + fonte + '</td>';
      document.getElementById('lista').appendChild(linha);
    }
    function salvarRendaInformal() {
      // Como na Caixa (PROP-613): com "Sem Renda" na Renda Formal a informal não salva.
      if (/Sem Renda/.test(document.getElementById('lista').textContent)) { alert('Cliente está cadastrado como "sem renda", atualize a situação na opção Rendas Formais encerrando a renda existente.'); return; }
      var linha = document.createElement('tr');
      linha.innerHTML = '<td>' + document.forms[0].rendaInformal.value + '</td>';
      document.getElementById('listaInformal').appendChild(linha);
      document.getElementById('informalSalva').value = '1';
    }
    function carregaMun(uf) {
      setTimeout(function () {
        document.getElementById('agMun').innerHTML = '<option value=""></option><option value="1">FORTALEZA</option>';
      }, 300);
    }
    function carregaAg() {
      setTimeout(function () {
        document.getElementById('agencia').innerHTML = '<option value=""></option><option value="9">0001 AGENCIA EXEMPLO, CE</option><option value="8">0002 OUTRA AGENCIA, CE</option>';
      }, 300);
    }
  </script>`);
}

const SETA = `<a href="#" onclick="document.forms[0].submit(); return false;"><img alt="" src="${BASE}/img/seta_direita.png" width="20" height="30"></a>`;
const CONCLUIR = '<input type="submit" value="Concluir Cadastro">';
const ENTRE_INFORMAL = /<table>\s*<tr><th class="titulo" colspan="2">Renda Informal<[\s\S]*?<input type="hidden" name="rendasSalvas"/;
const DEPOIS_DAS_RENDAS = /<h2>Cadastro de Clientes<\/h2>[\s\S]*?(?=<input type="submit" value="Concluir)/;

/** Só a Renda Formal, com a seta para a parte da informal. */
function parteFormal(existente = ''): string {
  return parte2(existente)
    .replace(ENTRE_INFORMAL, '<input type="hidden" name="rendasSalvas"')
    .replace(DEPOIS_DAS_RENDAS, '')
    .replace(CONCLUIR, SETA)
    .replace(`action="${BASE}/concluir"`, `action="${BASE}/cadastro_cliente_informal"`);
}

/** Última parte: dependentes, despesas e agência. */
function parteFinal(): string {
  return parte2().replace(/<table>\s*<tr><th class="titulo" colspan="4">Renda Formal[\s\S]*?(?=<h2>Cadastro de Clientes<\/h2>)/, '');
}

/** Parte da renda informal separada, como na tela real; a última parte (dependentes e agência) vem depois. */
function parteInformal(existente: string): string {
  return pagina(`<h1>Cadastro de Clientes</h1>
  <form method="get" action="${BASE}/cadastro_cliente_final"><table>
    <tr><th class="titulo" colspan="2">Renda Informal</th></tr>
    <tr><td>Nome da Atividade</td><td><select name="atividade">${opcoes(['ACOUGUEIRO', 'VENDEDOR AUTONOMO'])}</select></td></tr>
    <tr><td>Data de Início</td><td><input name="inicio"></td></tr>
    <tr><td>Renda Líquida Mensal</td><td><input name="rendaInformal"></td></tr>
  </table>
  <table id="informal_topo"><tr><td class="header">Lista de Rendas Informais</td></tr></table>${existente}
  ${SETA}</form>`);
}

/** Intercepta o endereço do CAIXA Aqui e responde com as telas simuladas. */
export async function instalarCaixaSimulado(context: BrowserContext, cenario: Cenario): Promise<Registro> {
  const registro: Registro = { concluido: false, rendaSalva: false, campos: {} };
  let logado = true;

  await context.route('https://caixaaqui.caixa.gov.br/**', async (route) => {
    const url = new URL(route.request().url());
    const caminho = url.pathname.replace('/caixaaqui/CaixaAquiController', '') || '/';
    const html = (corpo: string) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: corpo });

    if (caminho.startsWith('/img/')) {
      return route.fulfill({ contentType: 'image/png', body: Buffer.alloc(0) });
    }

    if (!logado) {
      return html(pagina('<h1>Acesso ao CAIXA Aqui</h1><input name="usuario"> <input type="password">', false));
    }

    switch (caminho) {
      case '/':
        return html(menu([
          ['Serviços ao Cliente', `${BASE}/menu_servicos`],
          ['Cadastro de Operadores', '#'],
        ]));
      case '/menu_servicos':
        return html(menu([['Negócios', `${BASE}/menu_negocios`], ['Voltar ao Menu Inicial', BASE]]));
      case '/menu_negocios':
        return html(menu([['Pesquisar Clientes', '#'], ['Cadastro de Clientes', `${BASE}/cadastro_cliente`]]));
      case '/cadastro_cliente':
        return html(pagina(`<h1>Cadastro de Clientes</h1>
          <form method="get" action="${BASE}/consulta_cpf"><table>
            <tr><th class="titulo" colspan="2">CPF do Cliente</th></tr>
            <tr><td colspan="2"><input name="cpf"> <input type="submit" value="Consultar"></td></tr>
          </table></form>`));
      case '/consulta_cpf':
        if (cenario === 'bloqueado') {
          return html(pagina('<p>Cliente com restrição: CADASTRO BLOQUEADO. Procure a agência.</p>'));
        }

        if (cenario === 'sessao_cai_no_formulario') {
          logado = false;
        }

        if (cenario === 'identificacao_positiva') {
          return html(identificacaoPositiva());
        }

        if (cenario === 'identificacao_identidade') {
          return html(identificacaoPositiva('', 'Número da Identidade'));
        }

        if (cenario === 'outro_convenio') {
          const aviso =
            '<div id="modal"><p>Este cliente já está sendo atendido por outro convênio.<br>Deseja cancelar avaliações de risco ou propostas válidas a pedido do cliente?</p>' +
            '<button type="button" onclick="document.title=\x27cancelou\x27">SIM</button><button type="button">NÃO</button></div>';
          return html(parte1(true).replace('<form', `${aviso}<form`));
        }

        if (cenario === 'ja_cadastrado_recente' || cenario === 'ja_cadastrado_informal_separada_recente') {
          return html(parte1(true, 'nao', [MES_ATUAL, ANO_ATUAL]));
        }

        if (cenario === 'ja_cadastrado_renda_recente' || cenario === 'ja_cadastrado_antigo' || cenario === 'ja_cadastrado_informal' || cenario === 'ja_cadastrado_informal_separada' || cenario === 'ja_cadastrado_renda_ativa') {
          return html(parte1(true, 'nao', ['01', '2025']));
        }

        if (cenario === 'cep_geral_cidade') {
          return html(parte1(false, 'nao').replace('<form', '<script>window.exigeTipoLog = true;</script><form'));
        }
        if (cenario === 'ja_cadastrado_recente_sem_tipo_logradouro') {
          return html(
            parte1(true, 'nao', [MES_ATUAL, ANO_ATUAL])
              .replace('<form', '<script>window.exigeTipoLog = true;</script><form')
              .replace('id="logradouro"', 'id="logradouro" value="DAS FLORES"'),
          );
        }
        if (cenario === 'ja_cadastrado_sem_tipo_logradouro') {
          return html(parte1(true, 'nao', ['11', '2026']).replace('<form', '<script>window.exigeTipoLog = true;</script><form'));
        }

        return html(parte1(cenario === 'ja_cadastrado', cenario === 'postback_documento' ? 'envia' : 'nao'));
      case '/postback':
        registro.campos.postbacks = String(Number(registro.campos.postbacks ?? 0) + 1);
        return html(parte1(false, 'voltou'));
      case '/identificacao':
        registro.campos.identificacao = `${url.searchParams.get('pai')}|${url.searchParams.get('cnh')}`;

        if (
          cenario !== 'identificacao_identidade' &&
          (url.searchParams.get('pai') !== 'JOSE' || url.searchParams.get('cnh') !== '01234567890')
        ) {
          return html(identificacaoPositiva('Dados da Identificação Positiva não conferem.'));
        }

        return html(parte1(false));
      case '/cadastro_cliente_parte2':
        Object.assign(registro.campos, Object.fromEntries(url.searchParams));
        if (cenario === 'ja_cadastrado_renda_recente') {
          return html(parte2(rendaExistente(`${Number(MES_ATUAL)}/${ANO_ATUAL}`)));
        }

        if (cenario === 'ja_cadastrado_antigo') {
          return html(parte2(rendaExistente('6/2026')));
        }

        if (cenario.startsWith('ja_cadastrado_informal_separada')) {
          return html(parteFormal(rendaExistente('6/2026')));
        }

        if (cenario === 'ja_cadastrado_renda_ativa') {
          return html(parte2().replace('<form', '<script>window.rendaAtiva = true;</script><form'));
        }

        if (cenario === 'ja_cadastrado_informal' || cenario === 'ja_cadastrado_sem_tipo_logradouro') {
          return html(parte2(rendaExistente('6/2026'), rendaInformalExistente));
        }

        return html(parte2());
      case '/remove_renda_informal':
        registro.campos.informalRemovida = String(Number(registro.campos.informalRemovida ?? 0) + 1);
        if (cenario.startsWith('ja_cadastrado_informal_separada')) {
          return html(parteInformal(''));
        }
        return html(parte2());
      case '/cadastro_cliente_informal':
        Object.assign(registro.campos, Object.fromEntries(url.searchParams));
        return html(parteInformal(rendaInformalExistente));
      case '/cadastro_cliente_final':
        return html(parteFinal());
      case '/remove_renda_formal':
        registro.campos.rendaRemovida = String(Number(registro.campos.rendaRemovida ?? 0) + 1);
        if (cenario.startsWith('ja_cadastrado_informal_separada')) {
          return html(parteFormal());
        }
        return html(parte2());
      case '/concluir':
        if (cenario === 'vinculo_conjuge') {
          // O estado civil vem da parte 1 (já guardado no registro).
          const civil = url.searchParams.get('civil') ?? registro.campos.civil ?? '';
          registro.campos.concluiuCivil = [registro.campos.concluiuCivil, civil].filter(Boolean).join(',');

          if ((civil === '2' || civil === '3') && !registro.campos.concluiuCivil.split(',').includes('1')) {
            return html(
              pagina('<p>[Manutencao com erro de critica do SICLI: SICLI - Manutenção com Erro de CRITICA - VINCULO - ERRO NA ALTERACAO DA CLITBF14]</p>'),
            );
          }
        }

        Object.assign(registro.campos, Object.fromEntries(url.searchParams));
        registro.concluido = true;
        registro.rendaSalva = url.searchParams.get('bruta') !== null;
        return html(pagina('<p>Cadastro do cliente realizado com sucesso.</p>'));
      default:
        return html(pagina('<p>Página não encontrada</p>'));
    }
  });

  return registro;
}
