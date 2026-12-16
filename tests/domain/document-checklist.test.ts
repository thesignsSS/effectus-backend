import { describe, expect, it } from 'vitest';
import { findDocumentIssues } from '../../src/app/domain/constants/document-checklist.js';

const NOW = new Date(2026, 11, 16);
const OK = {
  'Tipo de Documento de Identificação': 'CNH - CARTEIRA NACIONAL DE HABILITAÇÃO',
  'Número da Carteira Nacional de Habilitação': '12345678900',
  'Mês do Comprovante de Residência': '11',
  'Ano do Comprovante de Residência': '2026',
  'Característica da Renda': 'COMPROVADA',
  'Tipo de Fonte': 'JURÍDICA',
  'Documento de Comprovante de Renda': 'CONTRACHEQUE',
};

describe('documentos que faltam ou estão vencidos', () => {
  it('tudo certo: nada a avisar', () => {
    expect(findDocumentIssues(OK, { hasCivilCertificate: true, documentsRead: 3, now: NOW })).toEqual([]);
  });

  it('avisa identidade, endereço, renda e certidão que não vieram', () => {
    const issues = findDocumentIssues(
      { 'Tipo de Fonte': 'JURÍDICA' },
      { hasCivilCertificate: false, documentsRead: 1, now: NOW },
    );
    expect(issues).toHaveLength(4);
    expect(issues[0]).toMatch(/^Documento de identidade/);
    expect(issues[1]).toMatch(/^Comprovante de endereço: não encontrei/);
    expect(issues[2]).toMatch(/^Comprovante de renda \(contracheque/);
    expect(issues[3]).toMatch(/^Certidão de nascimento ou casamento.*SOLTEIRO/);
  });

  it('comprovante de endereço com mais de 60 dias (contando do fim do mês)', () => {
    const old = { ...OK, 'Mês do Comprovante de Residência': '9', 'Ano do Comprovante de Residência': '2026' };
    expect(findDocumentIssues(old, { hasCivilCertificate: true, documentsRead: 2, now: NOW })).toEqual([
      'Comprovante de endereço de 09/2026: tem mais de 60 dias, mande um mais recente.',
    ]);
    // 31/10 a 16/12 = 46 dias: ainda vale.
    const october = { ...OK, 'Mês do Comprovante de Residência': '10' };
    expect(findDocumentIssues(october, { hasCivilCertificate: true, documentsRead: 2, now: NOW })).toEqual([]);
  });

  it('sem renda e renda informal não pedem comprovante de renda', () => {
    const base = { ...OK, 'Característica da Renda': '', 'Tipo de Fonte': '', 'Documento de Comprovante de Renda': '' };
    expect(findDocumentIssues({ ...base, 'Característica da Renda': 'SEM RENDA' }, { hasCivilCertificate: true, documentsRead: 2, now: NOW })).toEqual([]);
    expect(findDocumentIssues({ ...base, 'Atividade da Renda Informal': 'CONFEITEIRO(A)' }, { hasCivilCertificate: true, documentsRead: 2, now: NOW })).toEqual([]);
    expect(findDocumentIssues(base, { hasCivilCertificate: true, documentsRead: 2, now: NOW })[0]).toMatch(/sem renda/);
  });

  it('nenhum documento lido', () => {
    expect(findDocumentIssues({}, { hasCivilCertificate: false, documentsRead: 0, now: NOW })).toEqual([
      'Nenhum documento pôde ser lido: mande fotos ou PDF legíveis dos documentos do cliente.',
    ]);
  });
});
