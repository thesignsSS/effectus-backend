import { describe, expect, it } from 'vitest';
import {
  StatementReading,
  classifyCredit,
  computeStatementAverage,
  formatStatementAverage,
} from '../../src/app/domain/constants/bank-statement-average.js';
import { parseStatementJson } from '../../src/app/infra/llm/openrouter-bank-statement.reader.js';
import { isStatementAverageRequest } from '../../src/app/services/bank-statement-average.service.js';

const CLIENT = 'Fulano de Tal Teste';

const month = (m: string, credits: StatementReading['credits']): StatementReading => ({
  filename: `extrato-${m}.pdf`,
  periodStart: `01/${m}/2026`,
  periodEnd: `${m === '09' ? '30' : '31'}/${m}/2026`,
  credits,
});
const renda = (date: string, amount: number, description = 'PIX RECEBIDO CICLANO') => ({
  date,
  description,
  amount,
  kind: 'renda' as const,
});

describe('média dos extratos', () => {
  it('faz a média dos meses completos e tira o que não é renda', () => {
    const result = computeStatementAverage(
      [
        month('08', [renda('05/08/2026', 3000), renda('20/08/2026', 500), renda('21/08/2026', 900, 'ESTORNO COMPRA')]),
        month('09', [renda('05/09/2026', 3200), renda('10/09/2026', 2000, 'RESGATE POUPANCA')]),
        month('10', [renda('05/10/2026', 3100), renda('12/10/2026', 1500, 'PIX RECEBIDO FULANO DE TAL TESTE')]),
      ],
      CLIENT,
    );

    expect(result.enoughMonths).toBe(true);
    expect(result.months.map((item) => [item.label, item.total])).toEqual([
      ['08/2026', 3500],
      ['09/2026', 3200],
      ['10/2026', 3100],
    ]);
    expect(result.average).toBe(3266.67);
    expect(result.excluded.map((item) => item.kind).sort()).toEqual(['estorno', 'resgate_aplicacao', 'transferencia_propria']);
  });

  it('exige no mínimo 3 meses completos', () => {
    const result = computeStatementAverage(
      [
        month('09', [renda('05/09/2026', 3000)]),
        month('10', [renda('05/10/2026', 3000)]),
        // novembro só até o dia 15: mês incompleto, não conta
        { filename: 'parcial.pdf', periodStart: '01/11/2026', periodEnd: '15/11/2026', credits: [renda('05/11/2026', 3000)] },
      ],
      CLIENT,
    );

    expect(result.enoughMonths).toBe(false);
    expect(result.average).toBeNull();
    expect(result.partialMonths).toEqual(['11/2026']);
    expect(formatStatementAverage(result, { proposalCode: 'PROP-1', files: ['a.pdf'], unreadable: [] })).toContain(
      'no mínimo 3',
    );
  });

  it('conta uma vez o lançamento repetido em extratos sobrepostos e mês sem entrada vale zero', () => {
    const credit = renda('05/08/2026', 3000);
    const result = computeStatementAverage(
      [
        { filename: 'a.pdf', periodStart: '01/08/2026', periodEnd: '30/09/2026', credits: [credit] },
        { filename: 'b.pdf', periodStart: '01/08/2026', periodEnd: '31/10/2026', credits: [credit, renda('05/10/2026', 3000)] },
      ],
      CLIENT,
    );

    expect(result.months.map((item) => item.total)).toEqual([3000, 0, 3000]);
    expect(result.average).toBe(2000);
  });

  it('lê o JSON da IA e reconhece o pedido', () => {
    const reading = parseStatementJson(
      {
        periodoInicio: '01/10/2026',
        periodoFim: '31/10/2026',
        creditos: [
          { data: '05/10/2026', descricao: 'SALARIO', valor: 2500.5, tipo: 'renda' },
          { data: 'xx', descricao: 'ruim', valor: 10 },
          { data: '06/10/2026', descricao: 'EMPRESTIMO', valor: '1000,00', tipo: 'emprestimo' },
        ],
      },
      'extrato.pdf',
    );

    expect(reading.credits).toHaveLength(2);
    expect(reading.credits[1]).toMatchObject({ amount: 1000, kind: 'emprestimo' });
    expect(classifyCredit({ date: '01/01/2026', description: 'CREDITO PESSOAL', amount: 1, kind: 'renda' }, CLIENT)).toBe(
      'emprestimo',
    );
    expect(isStatementAverageRequest('faz a média do que entra na conta pelos extratos')).toBe(true);
    expect(isStatementAverageRequest('qual a próxima etapa da proposta?')).toBe(false);
  });
});
