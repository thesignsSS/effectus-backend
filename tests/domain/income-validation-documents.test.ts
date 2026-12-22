import { describe, expect, it } from 'vitest';
import {
  classifyIncomeDocument,
  incomeValidationTypeOf,
} from '../../src/app/domain/constants/income-validation-documents.js';

describe('tipo de cada documento para a validação de renda', () => {
  it('pelo nome do arquivo', () => {
    expect(classifyIncomeDocument('RG frente.jpg')).toBe('identidade');
    expect(classifyIncomeDocument('cnh-digital.pdf')).toBe('identidade');
    expect(classifyIncomeDocument('Contracheque outubro.pdf')).toBe('contracheque');
    expect(classifyIncomeDocument('holerite_09.pdf')).toBe('contracheque');
    expect(classifyIncomeDocument('Extrato Nubank 6 meses.pdf')).toBe('extrato_bancario');
    expect(classifyIncomeDocument('IRPF 2026.pdf')).toBe('imposto_renda');
    expect(classifyIncomeDocument('DARF.pdf')).toBe('darf');
    expect(classifyIncomeDocument('simulação caixa.pdf')).toBe('simulacao');
    expect(classifyIncomeDocument('Ficha cadastro CAIXA - MARIA.pdf')).toBe('ficha_cadastro');
    expect(classifyIncomeDocument('contrato social.pdf')).toBe('pj');
    expect(classifyIncomeDocument('carteira CREA.jpg')).toBe('conselho_classe');
    expect(classifyIncomeDocument('conta de luz.jpg')).toBe('comprovante_residencia');
    expect(classifyIncomeDocument('certidão de casamento.pdf')).toBe('certidao');
    expect(classifyIncomeDocument('extrato de pagamento de beneficio.pdf')).toBe('beneficio_inss');
  });

  it('documentos que não são de renda não entram como extrato ou identidade', () => {
    expect(classifyIncomeDocument('MATRÍCULA ATUALIZADA RESIDENCIAL TESTE.pdf')).toBe('imovel');
    expect(classifyIncomeDocument('doc.pdf', 'CARTÓRIO DE REGISTRO GERAL DE IMÓVEIS matrícula 123')).toBe('imovel');
    expect(classifyIncomeDocument('EXTRATO FGTS - TESTE.pdf')).toBe('fgts');
    expect(classifyIncomeDocument('FATURA JUNHO - TESTE.pdf')).toBe('fatura_cartao');
    expect(classifyIncomeDocument('comprovante2026-12-09_204415.pdf')).toBe('comprovante_transferencia');
    expect(classifyIncomeDocument('doc.pdf', 'Comprovante de transferência Pix enviado R$ 50,00')).toBe('comprovante_transferencia');
    // extrato que cita fatura/FGTS continua extrato; contracheque que cita FGTS continua contracheque
    expect(classifyIncomeDocument('EXTRATOS BANCÁRIOS - TESTE.pdf')).toBe('extrato_bancario');
    expect(classifyIncomeDocument('doc.pdf', 'Extrato conta corrente saldo anterior PAGTO FATURA CARTAO SAQUE FGTS')).toBe('extrato_bancario');
    expect(classifyIncomeDocument('doc.pdf', 'Demonstrativo de pagamento Base FGTS 3.000,00')).toBe('contracheque');
    expect(classifyIncomeDocument('D. P. - AGOSTO - TESTE - 2026.pdf', 'Recibo de pagamento de salário')).toBe('contracheque');
    expect(classifyIncomeDocument('informe.pdf', 'Comprovante de rendimentos pagos e de imposto sobre a renda retido na fonte')).toBe('imposto_renda');
    expect(classifyIncomeDocument('conta de luz.jpg', 'fatura de energia')).toBe('comprovante_residencia');
  });
  it('sem pista no nome, pelo texto lido', () => {
    expect(classifyIncomeDocument('IMG_2031.jpg', 'REPÚBLICA FEDERATIVA DO BRASIL CARTEIRA NACIONAL DE HABILITAÇÃO')).toBe('identidade');
    expect(classifyIncomeDocument('doc1.pdf', 'DEMONSTRATIVO DE PAGAMENTO DE SALÁRIO Empresa X')).toBe('contracheque');
    expect(classifyIncomeDocument('doc2.pdf', 'Extrato de conta corrente Saldo anterior 1.000,00')).toBe('extrato_bancario');
    expect(classifyIncomeDocument('doc3.pdf', 'DECLARAÇÃO DE AJUSTE ANUAL IMPOSTO SOBRE A RENDA - PESSOA FÍSICA')).toBe('imposto_renda');
    expect(classifyIncomeDocument('IMG_2032.jpg', 'foto sem título')).toBe('outro');
  });
});

describe('formal, informal ou mista pelo cadastro lido', () => {
  it('olha todas as pessoas da proposta', () => {
    const formal = { 'Tipo de Fonte': 'JURÍDICA', 'Renda Bruta': '3000,00' };
    const informal = { 'Atividade da Renda Informal': 'CONFEITEIRO(A)' };
    expect(incomeValidationTypeOf([formal])).toBe('Renda formal');
    expect(incomeValidationTypeOf([informal])).toBe('Renda informal');
    expect(incomeValidationTypeOf([formal, informal])).toBe('Renda mista');
    expect(incomeValidationTypeOf([{ 'Característica da Renda': 'SEM RENDA' }])).toBeNull();
    expect(incomeValidationTypeOf([{}])).toBeNull();
  });
});

describe('comprovante de endereço: nomes e empresas (PROP-611)', () => {
  it('reconhece pelo nome do arquivo', () => {
    for (const name of ['endereço.jpg', 'Comprovante de residencia.pdf', 'luz.pdf', 'conta agua.jpg', 'energia maio.pdf', 'condominio.pdf', 'Vivo.pdf', 'fatura claro.pdf']) {
      expect(classifyIncomeDocument(name)).toBe('comprovante_residencia');
    }
    // "comprovante 1" continua sendo transferência; matrícula residencial continua imóvel.
    expect(classifyIncomeDocument('comprovante 1.jpg')).toBe('comprovante_transferencia');
    expect(classifyIncomeDocument('MATRÍCULA ATUALIZADA RESIDENCIAL TESTE.pdf')).toBe('imovel');
  });

  it('reconhece contas de outras empresas pelo texto', () => {
    for (const text of ['NEOENERGIA COELBA NOTA FISCAL', 'EQUATORIAL ENERGIA PARÁ', 'SABESP CONTA', 'CEMIG DISTRIBUIÇÃO', 'LEITURA ATUAL 12345 LEITURA ANTERIOR 12000']) {
      expect(classifyIncomeDocument('IMG_2026.jpg', text)).toBe('comprovante_residencia');
    }
  });
});
