import { describe, expect, it } from 'vitest';
import {
  ACTIVITY_SYNONYMS,
  applyInformalIncomeRules,
  closestInformalActivity,
  formatDeclaredIncome,
  formatDeclaredStartDate,
} from '../../src/app/domain/constants/caixa-informal-income.js';
import { CAIXA_INFORMAL_ACTIVITIES } from '../../src/app/domain/constants/caixa-option-lists.js';
import {
  applyCaixaExtractionRules,
  findMissingCaixaFields,
} from '../../src/app/domain/constants/caixa-registration-rules.js';

describe('renda informal', () => {
  it('todo sinônimo aponta para uma atividade que existe na lista da Caixa', () => {
    const list = new Set<string>(CAIXA_INFORMAL_ACTIVITIES);
    for (const [, activity] of ACTIVITY_SYNONYMS) {
      expect(list.has(activity), activity).toBe(true);
    }
  });

  it('acha a atividade mais parecida com a função escrita pelo corretor', () => {
    expect(closestInformalActivity('ela faz unha em casa')).toBe('MANICURE, PEDICURE');
    expect(closestInformalActivity('Diarista')).toBe('FAXINEIRO(A)');
    expect(closestInformalActivity('motorista de uber')).toBe('MOTORISTA');
    expect(closestInformalActivity('entregador ifood')).toBe('MOTOBOY');
    expect(closestInformalActivity('ajudante de pedreiro')).toBe('SERVENTE DE OBRAS');
    expect(closestInformalActivity('revende cosméticos')).toBe('VENDEDOR (DOMICÍLIO, AMBULANTES, BANCAS)');
    expect(closestInformalActivity('cabeleireira')).toBe('CABELEIREIRO(A)');
    expect(closestInformalActivity('Eletricista')).toBe('ELETRICISTA');
    expect(closestInformalActivity('xyz')).toBe('');
  });

  it('formata renda e data declaradas', () => {
    expect(formatDeclaredIncome('2.500,00')).toBe('2500,00');
    expect(formatDeclaredIncome('R$ 2500')).toBe('2500,00');
    expect(formatDeclaredIncome('1800.5')).toBe('1800,50');
    expect(formatDeclaredIncome('abc')).toBe('');
    expect(formatDeclaredStartDate('2022-03-15')).toBe('15/03/2022');
    expect(formatDeclaredStartDate('3/2021')).toBe('01/03/2021');
    expect(formatDeclaredStartDate('há 3 anos')).toBe('');
  });

  it('cliente só informal: atividade da lista, Tipo de Ocupação INFORMAL e o que o cliente declarou', () => {
    const result = applyInformalIncomeRules(
      { 'Atividade da Renda Informal': 'faz unhas', 'Ocupação': 'MANICURE', 'Tipo de Ocupação': 'FORMAL' },
      { income: '2.300,00', startDate: '05/2021' },
    );
    expect(result['Atividade da Renda Informal']).toBe('MANICURE, PEDICURE');
    expect(result['Tipo de Ocupação']).toBe('INFORMAL');
    expect(result['Ocupação']).toBe('MANICURE, PEDICURE');
    expect(result['Renda Informal Líquida Mensal']).toBe('2300,00');
    expect(result['Data de Início da Renda Informal']).toBe('01/05/2021');
  });

  it('renda sem comprovante lida como formal vira o valor único da renda informal', () => {
    const result = applyInformalIncomeRules({
      'Atividade da Renda Informal': 'VENDEDOR (DOMICÍLIO, AMBULANTES, BANCAS)',
      'Renda Bruta': '2000,00',
      'Renda Líquida': '2000,00',
    });
    expect(result['Renda Informal Líquida Mensal']).toBe('2000,00');
    expect(result['Renda Bruta']).toBe('');
    expect(result['Renda Líquida']).toBe('');
  });

  it('não inventa renda nem data: sem o que o cliente declarou, fica em Faltam dados', () => {
    const data = applyCaixaExtractionRules(
      { 'Atividade da Renda Informal': '' },
      { additionalInfo: 'cliente é diarista, trabalha por conta própria', hasCivilCertificate: false, declaredInformalIncome: '' },
    );
    // Sem nenhum sinal de renda informal, a regra não liga sozinha.
    expect(data['Renda Informal Líquida Mensal'] ?? '').toBe('');

    const informal = applyCaixaExtractionRules(
      { 'Atividade da Renda Informal': 'DIARISTA' },
      { additionalInfo: '', hasCivilCertificate: false },
    );
    expect(informal['Atividade da Renda Informal']).toBe('FAXINEIRO(A)');
    expect(informal['Renda Informal Líquida Mensal'] ?? '').toBe('');
    expect(informal['Data de Início da Renda Informal'] ?? '').toBe('');
    const missing = findMissingCaixaFields(informal);
    expect(missing).toContain('Data de Início da Renda Informal');
    expect(missing).toContain('Renda Informal Líquida Mensal');
  });

  it('quem mandou Pix não vira fonte pagadora: fica só a renda informal (PROP-618)', () => {
    const reading = {
      'Característica da Renda': 'COMPROVADA',
      'Tipo de Fonte': 'JURÍDICA',
      'CPF/CNPJ da Fonte Pagadora': '11222333000181',
      'Nome da Fonte Pagadora': 'REEMBOLSO PIX EMPRESA TESTE',
      'Atividade da Renda Informal': 'CUIDADOR DE IDOSOS',
      'Data de Início da Renda Informal': '20/01/2024',
      'Renda Informal Líquida Mensal': '2000,00',
    };
    const result = applyInformalIncomeRules(reading);
    expect(result['CPF/CNPJ da Fonte Pagadora']).toBe('');
    expect(result['Nome da Fonte Pagadora']).toBe('');
    expect(result['Renda Informal Líquida Mensal']).toBe('2000,00');
    expect(result['Tipo de Ocupação']).toBe('INFORMAL');
    const missing = findMissingCaixaFields(result);
    for (const field of ['Renda Bruta', 'Renda Líquida', 'Data de Admissão']) expect(missing).not.toContain(field);
    // Contracheque anexado (mesmo ilegível) ou algum valor lido: a fonte pagadora fica.
    for (const kept of [applyInformalIncomeRules(reading, { payslipAttached: true }), applyInformalIncomeRules({ ...reading, 'Renda Bruta': '1800,00' })]) {
      expect(kept['CPF/CNPJ da Fonte Pagadora']).toBe('11222333000181');
    }
  });

  it('palavra genérica do recado não vira atividade', () => {
    for (const text of ['renda informal', 'autônoma', 'trabalha por conta própria', 'segue o extrato da conta', 'atividade desde 01/2024', 'comprovante da empresa']) {
      expect(closestInformalActivity(text)).toBe('');
    }
    expect(closestInformalActivity('contador')).toBe('CONTADOR');
    expect(closestInformalActivity('caminhoneiro autônomo')).toBe('CAMINHONEIRO AUTONOMO');
    expect(closestInformalActivity('serviços gerais')).toBe('SERVIÇOS GERAIS');
    // Toda atividade da lista continua sendo achada pelo próprio nome.
    for (const activity of CAIXA_INFORMAL_ACTIVITIES) expect(closestInformalActivity(activity)).toBe(activity);
  });

  it('"corretor" no comentário é quem enviou, não a atividade do cliente (PROP-626)', () => {
    const activity = (additionalInfo: string) => applyInformalIncomeRules({}, { startDate: '01/2024', additionalInfo })['Atividade da Renda Informal'];

    for (const text of [
      'Resposta do corretor: maria@exemplo.com\n\nTELEFONE:\n(85) 9 0000 0000',
      'Resposta do corretor: RENDA INFORMAL: R$ 2.000,00',
      'O corretor vai mandar o extrato amanhã',
      'renda informal, corretor vai confirmar',
    ]) {
      expect(activity(text)).toBe('');
    }
    for (const text of ['Resposta do corretor: ela é corretora', 'Resposta do corretor: Corretor', 'cliente trabalha como corretor', 'profissão: corretor', 'corretora de imóveis autônoma']) {
      expect(activity(text)).toBe('CORRETOR');
    }
    expect(activity('Resposta do corretor: ela faz unha em casa')).toBe('MANICURE, PEDICURE');
  });

  it('não mexe na renda formal de quem tem comprovante', () => {
    const result = applyInformalIncomeRules({
      'Documento de Comprovante de Renda': 'CONTRACHEQUE/HOLLERITH',
      'CPF/CNPJ da Fonte Pagadora': '12345678000199',
      'Renda Bruta': '3000,00',
      'Tipo de Ocupação': 'FORMAL',
      'Atividade da Renda Informal': 'bolos',
    });
    expect(result['Renda Bruta']).toBe('3000,00');
    expect(result['Tipo de Ocupação']).toBe('FORMAL');
    expect(result['Atividade da Renda Informal']).toBe('CONFEITEIRO(A)');
  });
});
