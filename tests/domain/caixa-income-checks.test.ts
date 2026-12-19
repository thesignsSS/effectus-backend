import { describe, expect, it } from 'vitest';
import { incomeChecksFor, incomeChecksForPeople } from '../../src/app/domain/constants/caixa-income-checks.js';

const TODAY = new Date('2026-12-19T12:00:00Z');

describe('o que conferir na validação de renda (etapa 4 dos normativos)', () => {
  it('extrato do INSS: prazo e espécie, com a referência', () => {
    const items = incomeChecksFor(
      {
        'Documento de Comprovante de Renda': 'EXTRATO DE BENEFÍCIO PREVIDENCIÁRIO',
        'Renda Bruta': '1.518,00',
        'Data do Comprovante de Renda': '11/2026',
      },
      TODAY,
    );
    expect(items.map((item) => item.reference)).toEqual(['MO43062, item 3.5.4.5', 'Anexo IV']);
    expect(items.every((item) => !item.problem)).toBe(true);
  });

  it('problema do dado lido vem primeiro, marcado', () => {
    const items = incomeChecksFor(
      {
        'Documento de Comprovante de Renda': 'CONTRACHEQUE/HOLLERITH',
        'Renda Bruta': '2.000,00',
        'Data do Comprovante de Renda': '06/2026',
        'Ocupação da Renda Formal': 'EMPREGADO DOMESTICO',
      },
      TODAY,
    );
    expect(items[0]).toMatchObject({ problem: true, reference: '' });
    expect(items[0]!.text).toMatch(/2 meses/);
    expect(items.some((item) => /eSocial/.test(item.text))).toBe(true);
  });

  it('pró-labore e renda informal ganham o aviso próprio', () => {
    const items = incomeChecksFor(
      {
        'Documento de Comprovante de Renda': 'CONTRACHEQUE/HOLLERITH',
        'Ocupação da Renda Formal': 'PROPRIETARIO DE ESTABELECIMENTO COMERCIAL',
        'Atividade da Renda Informal': 'CABELEIREIRO',
      },
      TODAY,
    );
    expect(items.some((item) => /Pró-labore/.test(item.text))).toBe(true);
    expect(items.some((item) => item.reference === 'MO43062, item 3.5.5; Anexo VI')).toBe(true);
  });

  it('por pessoa: quem não tem nada a conferir fica de fora', () => {
    const result = incomeChecksForPeople(
      [
        { person: 'Proponente principal', data: { 'Nome do Cliente Completo': 'MARIA TESTE', 'Documento de Comprovante de Renda': 'EXTRATO DE FGTS' } },
        { person: 'Cônjuge', data: { 'Nome do Cliente Completo': 'JOAO TESTE' } },
      ],
      TODAY,
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ person: 'Proponente principal', name: 'MARIA TESTE' });
    expect(result[0]!.items[0]!.reference).toBe('MO43062, item 3.5.4.3');
  });
});
