import { describe, expect, it } from 'vitest';
import {
  applyControlEdit,
  belongsToUsed,
  buildControlRow,
  type ControlProposal,
  financingFromPropertyText,
  hasContinuity,
  matriculaRequestMessage,
  matriculaToRequest,
  parseControlSheet,
} from '../../src/app/domain/constants/proposal-control.js';

const TODAY = '2026-12-29';

const proposal = (changes: Partial<ControlProposal> = {}): ControlProposal => ({
  id: 'p1',
  code: 'PROP-900',
  status: 'em_analise',
  brokerUserId: 'b1',
  brokerName: 'CORRETOR TESTE',
  clientName: 'MARIA TESTE',
  clientCpf: '111.444.777-35',
  propertyType: 'Usado',
  propertyCity: 'Fortaleza',
  createdAt: '2026-12-10T12:00:00Z',
  comments: [],
  registration: null,
  ...changes,
});

const comment = (message: string, type = 'comment') => ({ message, type });

describe('controle de clientes', () => {
  it('preenche a linha com os dados da proposta', () => {
    const { values, manual } = buildControlRow('clients', null, proposal({
      status: 'engenharia',
      incomeValidation: { financedAmountValue: 'R$ 168.000,00', financingInstallmentValue: '1.442,02' },
      registration: {
        status: 'completed',
        people: [
          { 'Renda Bruta': '2.000,50', 'Documento de Comprovante de Renda': 'HOLERITE', 'Data de Admissão': '29/12/2023', 'Renda Bruta (2ª renda)': '1.000,00' },
          { 'Renda Informal Líquida Mensal': '600,00' },
        ],
      },
    }), TODAY);

    expect(values).toMatchObject({
      data: '2026-12-10', cpf: '11144477735', documentacao: 'Usado · Fortaleza', tresAnos: true,
      formal1: 2000.5, formal2: 1000, informal: 600, total: 3600.5, status: 'APROVADO',
      valorFinanciamento: 168000, valorParcela: 1442.02, impostoRenda: false, continuidade: true,
    });
    expect(manual).toEqual([]);
  });

  it('etapa da proposta nas duas abas, sem ser célula digitada', () => {
    for (const kind of ['clients', 'used'] as const) {
      expect(buildControlRow(kind, null, proposal({ status: 'itbi' }), TODAY).values.etapa).toBe('itbi');
      expect(buildControlRow(kind, { id: 'c1', data: { etapa: 'aprovado' } }, proposal({ status: 'itbi' }), TODAY).values.etapa).toBe('itbi');
    }
    expect(() => applyControlEdit({}, 'etapa', 'itbi')).toThrow('Coluna inválida');
  });

  it('status na linguagem da planilha', () => {
    const status = (changes: Partial<ControlProposal>) => buildControlRow('clients', null, proposal(changes), TODAY).values.status;
    expect(status({ status: 'pendente' })).toBe('AGUARDANDO DOC');
    expect(status({ status: 'condicionado', waitingQv: true })).toBe('AGUARDANDO QV');
    expect(status({ registration: { status: 'blocked', people: [] } })).toBe('BLOQUEADO');
    expect(status({ status: 'reprovado', waitingQv: true })).toBe('REPROVADO');
    expect(status({ status: 'aprovado', waitingQv: true })).toBe('APROVADO');
  });

  it('status marcado à mão vale até a proposta mudar de situação', () => {
    const data = applyControlEdit({}, 'status', 'BLOQUEADO', 'em_analise');
    const row = (changes: Partial<ControlProposal>) => buildControlRow('clients', { id: 'c1', data }, proposal(changes), TODAY);
    expect(row({}).values.status).toBe('BLOQUEADO');
    expect(row({}).manual).toEqual(['status']);
    expect(row({ status: 'aprovado' }).values.status).toBe('APROVADO');
  });

  it('o que foi digitado vale mais que a proposta, e apagar volta', () => {
    let data = applyControlEdit({}, 'documentacao', 'usado 225mil');
    data = applyControlEdit(data, 'tresAnos', false);
    const row = buildControlRow('clients', { id: 'c1', data }, proposal(), TODAY);
    expect(row.values).toMatchObject({ documentacao: 'usado 225mil', tresAnos: false, valorFinanciamento: 180000 });
    expect(row.manual).toEqual(['documentacao', 'tresAnos']);
    expect(applyControlEdit(applyControlEdit({}, 'restricao', 'renda'), 'restricao', '')).toEqual({});
    expect(applyControlEdit({}, 'valorParcela', 'R$ 0,00')).toEqual({ valorParcela: 0 });
  });

  it('recusa coluna e valor inválidos', () => {
    expect(() => applyControlEdit({}, 'nome', 'x')).toThrow('Coluna inválida');
    expect(() => applyControlEdit({}, 'statusBase', 'x')).toThrow('Coluna inválida');
    expect(() => applyControlEdit({}, 'valorParcela', 'abc')).toThrow('Valor inválido');
    expect(() => applyControlEdit({}, 'dataAssinatura', '31/02/2026')).toThrow('Valor inválido');
    expect(() => applyControlEdit({}, 'status', 'OUTRO')).toThrow('Valor inválido');
  });

  it('3 anos: contrato atual curto, autônomo ou órgão público fica para conferir', () => {
    const years = (income: Record<string, string>) =>
      buildControlRow('clients', null, proposal({ registration: { status: 'completed', people: [income] } }), TODAY).values.tresAnos;
    const clt = { 'Documento de Comprovante de Renda': 'HOLERITE' };
    expect(years({ ...clt, 'Data de Admissão': '30/12/2023' })).toBeNull();
    expect(years({ 'Documento de Comprovante de Renda': 'DECLARACAO DE IMPOSTO DE RENDA', 'Data de Admissão': '01/01/2015' })).toBeNull();
    expect(years({ ...clt, 'Data de Admissão': '01/01/2015', 'Nome da Fonte Pagadora': 'PREFEITURA MUNICIPAL TESTE' })).toBeNull();
  });

  it('continuidade pelos comentários', () => {
    const says = (...messages: string[]) => hasContinuity({ status: 'aprovado', comments: messages.map((text) => comment(text)) });
    expect(says('Pode dar continuidade no processo, vamos para a validação de renda.')).toBe(true);
    expect(says('Podemos seguir com os formulários')).toBe(true);
    expect(says('Não dar continuidade por enquanto')).toBe(false);
    expect(says('Pode dar continuidade?')).toBe(false);
    expect(says('Pode dar continuidade', 'Cliente desistiu, sem continuidade')).toBe(false);
    expect(says('Obrigado')).toBe(false);
    expect(hasContinuity({ status: 'aprovado', comments: [comment('Pode seguir', 'audit')] })).toBe(false);
  });

  it('financiamento de 80% do valor escrito', () => {
    expect(financingFromPropertyText('usado 225m Exemplo')).toBe(180000);
    expect(financingFromPropertyText('adjudicado 255mil')).toBe(204000);
    expect(financingFromPropertyText('usado exemplo 210')).toBe(168000);
    expect(financingFromPropertyText('novo')).toBeNull();
  });
});

describe('controle de usados', () => {
  it('só entra nas etapas do escritório, também a importada; dá para tirar à mão', () => {
    const shown = ['validacao_renda', 'formularios', 'aguardando_reserva', 'conformidade', 'agendamento_agencia', 'itbi', 'assinatura_contrato'] as const;
    const hidden = ['em_analise', 'pendente', 'aprovado', 'renda_validada', 'renda_nao_validada', 'engenharia', 'registro', 'finalizado'] as const;
    for (const status of shown) expect(belongsToUsed(proposal({ status }), {}), status).toBe(true);
    for (const status of hidden) {
      expect(belongsToUsed(proposal({ status }), {}), status).toBe(false);
      expect(belongsToUsed(proposal({ status }), { usados: true }), status).toBe(false);
    }
    expect(belongsToUsed(proposal({ status: 'conformidade', propertyType: 'Novo' }), {})).toBe(false);
    expect(belongsToUsed(proposal({ status: 'conformidade', propertyType: 'Novo' }), { usados: true })).toBe(true);
    expect(belongsToUsed(proposal({ status: 'conformidade' }), { usados: false })).toBe(false);
  });

  it('matrícula vale 30 dias da emissão; emissão nova troca o vencimento antigo', () => {
    let data = applyControlEdit({}, 'matriculaVencimento', '10/12/2026');
    data = applyControlEdit(data, 'matriculaEmissao', '04/12/2026');
    expect(buildControlRow('used', { id: 'c1', data }, proposal({ status: 'engenharia' }), TODAY).values.matriculaVencimento).toBe('2027-01-03');
  });

  it('pede uma vez a matrícula que falta, a vencida e a que vence em 5 dias', () => {
    const due = (vencimento: string | null, extra = {}, status: ControlProposal['status'] = 'engenharia') => {
      const data = { ...applyControlEdit({}, 'matriculaVencimento', vencimento), ...extra };
      return matriculaToRequest(buildControlRow('used', { id: 'c1', data }, proposal({ status }), TODAY), data, status, TODAY);
    };
    expect(due('04/01/2027')).toBeNull();
    expect(due('03/01/2027')).toBe('2027-01-03');
    expect(due('29/12/2026')).toBe('2026-12-29');
    expect(due('28/12/2026')).toBe('2026-12-28');
    expect(due('28/12/2026', { matriculaPedida: '2026-12-28' })).toBeNull();
    expect(due(null)).toBe('falta');
    expect(due(null, { matriculaPedida: 'falta' })).toBeNull();
    expect(due('03/01/2027', { matriculaPedida: '2027-01-03' })).toBeNull();
    expect(due('03/01/2027', {}, 'registro')).toBeNull();
    expect(matriculaRequestMessage('2027-01-03', TODAY)).toContain('vence em 03/01/2027');
    expect(matriculaRequestMessage('2026-12-01', TODAY)).toContain('venceu em 01/12/2026');
    expect(matriculaRequestMessage('falta', TODAY)).toContain('Não encontramos a matrícula');
  });
});

describe('planilha colada', () => {
  it('lê a de clientes, com CPF sem o zero da frente e linhas de fórmula vazias', () => {
    const { kind, rows, ignored } = parseControlSheet([
      'CORRETOR\tNOME\tCPF\tRESTRIÇÃO\tDOCUMENTAÇÃO\t3 ANOS\tFORMAL 1 (R$)\tFORMAL 2 (R$)\tINFORMAL  (R$)\tFORMAL/INFORMAL\tSTATUS\tVL DE FINAN.  AP.\tVL DE PARCELA  AP.\tIMPOSTO DE RENDA\tCONTINUIDADE',
      'Corretor\tMaria Teste\t1234567890\t"renda ""x"""\tusado 225mil\tSim\tR$ 1.924,94\t\tR$ 623,36\tR$ 2.548,30\tAPROVADO\tR$ 168.000,00\tR$ 0,00\tNão\tSim',
      'Corretor\tJoao Exemplo\tsem cpf\t\t\t\t\t\t\t\t\t\t\t\t',
      '\t\t\t\t\t\t\t\t\tR$ 0,00\t\tR$ 0,00\tR$ 0,00\t\t',
    ].join('\r\n'));
    expect(kind).toBe('clients');
    expect(ignored).toBe(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      cpf: '01234567890',
      data: { restricao: 'renda "x"', tresAnos: true, formal1: 1924.94, informal: 623.36, status: 'APROVADO', valorFinanciamento: 168000, continuidade: true },
    });
    expect(rows[0]!.data).not.toHaveProperty('valorParcela');
  });

  it('reconhece a de usados pelos títulos', () => {
    const { kind, rows } = parseControlSheet([
      'Coluna 1\tNome do Cliente\tcorretor\tCPF\tStatus\tconfor?\tValor do fin (R$)\tVenc da Matrícula\tSubsídio\tVali Laudo\tVali Avaliação\tFichas Assinadas\tdata assinatura\tdocs vendedor\tObservação',
      '10/11/2026\tMaria Teste\tCorretor\t111.444.777-35\treserva até 10/12\tsim\tR$ 145.600,00\t30/12/2026\tNão\t14/11/2026\t12/10/2026\tSim\t04/01/2027\tnão\t"enviar\nmatrícula"',
    ].join('\n'));
    expect(kind).toBe('used');
    expect(rows[0]).toEqual({
      cpf: '11144477735', name: 'Maria Teste',
      base: { nome: 'Maria Teste', cpf: '11144477735', corretor: 'Corretor', data: '2026-11-10' },
      data: {
        detalhe: 'reserva até 10/12', conformidade: true, valorFinanciado: 145600, matriculaVencimento: '2026-12-30',
        subsidio: false, laudoValidade: '2026-11-14', avaliacaoValidade: '2026-10-12', fichasAssinadas: true,
        dataAssinatura: '2027-01-04', docsVendedor: false, observacao: 'enviar matrícula',
      },
    });
  });

  it('sem os títulos, explica como copiar', () => {
    expect(() => parseControlSheet('Maria\t123')).toThrow('Não achei os títulos');
  });
});
