import { describe, expect, it } from 'vitest';
import { mayBeMatricula, readMatriculaEmission } from '../../src/app/domain/constants/matricula-emission.js';

const HEAD = '1º Ofício de Registro de Imóveis de Fortaleza - CE\nMATRÍCULA 12.345\nIMÓVEL: casa de teste.\nR-01: Fortaleza, 10 de março de 2015. Dou fé.\n';
const SALE = 'R-02: compra e venda. Horizonte, 10 de dezembro de 2025. Eu, oficial substituto, subscrevi e dou fé.\n';
const CERTIFICATE =
  'Certidão de inteiro teor, extraída nos termos do artigo 19, §1º, da Lei 6.015, de 31 de dezembro de 1973. Esta certidão possui validade de 30 dias.\n';
const FOOTER = 'ASSINADO DIGITALMENTE\nVálido somente com selo de autenticidade. A consulta do selo é feita pelo art. 19 do Provimento 4, de 12 de maio de 2023.';
const read = (text: string, filename = 'certidao-ABCDE-12345.pdf', uploadedOn = '2026-12-30') => readMatriculaEmission({ filename, text, uploadedOn });

describe('data de emissão da matrícula', () => {
  it('pega a data do fecho da certidão, não a dos atos nem a das leis', () => {
    expect(read(`${HEAD}${SALE}${CERTIFICATE}Fortaleza(CE), 21 de dezembro de 2026.\n${FOOTER}`)).toEqual({ kind: 'issued', date: '2026-12-21' });
    expect(read(`${HEAD}${SALE}Certifico que é cópia fiel da matrícula. O referido é verdade.\nCertidão válida por 30 dias.\nHORIZONTE-CE, 1º de dezembro de 2026`)).toEqual({ kind: 'issued', date: '2026-12-01' });
  });

  it('lei citada logo antes da cidade não esconde a emissão', () => {
    expect(read(`${HEAD}Certidão válida por 30 dias, na forma do art. 19 da Lei 6.015/73. HORIZONTE-CE, 30 de novembro de 2026`)).toEqual({ kind: 'issued', date: '2026-11-30' });
  });

  it('entende "Cidade, dd/mm/aaaa hh:mm" no fecho, mas não uma data solta', () => {
    const closing = `${HEAD}Certidão extraída nos termos do artigo 19. Esta certidão é válida por 30 (trinta) dias.\n`;
    expect(read(`${closing}Emolumentos: 100,00 Horizonte, 05/02/2026 08:15:00 - 08:16\nAssinado digitalmente`)).toEqual({ kind: 'issued', date: '2026-02-05' });
    expect(read(`${closing}Protocolo 123 05/02/2026 08:15:00`)).toEqual({ kind: 'unsure' });
  });

  it('certidão em duas colunas: a data vem antes da validade', () => {
    const text = `${HEAD}Continuação da certidão da matrícula, cujo último ato é AV.2, datada de 05 de março de 2026. Busca em 08:15:00 06/03/2026.
Certifico que a presente cópia contém todos os assentamentos da matrícula. Fortaleza, 06 de março de 2026. ASSINADO DIGITALMENTE
Custas. CERTIDÃO VÁLIDA, SOMENTE COM SELO DE AUTENTICIDADE, POR 30 (TRINTA) DIAS`;
    expect(read(text)).toEqual({ kind: 'issued', date: '2026-03-06' });
  });

  it('aceita a data com rótulo e ignora a validade', () => {
    expect(read(`${HEAD}Certidão de inteiro teor. Emitida em: 18/12/2026. Validade: 17/01/2027`)).toEqual({ kind: 'issued', date: '2026-12-18' });
  });

  it.each([
    ['a data da emissão não foi lida', `${HEAD}${SALE}${CERTIFICATE}Fortaleza(CE), 2l de dezernbro de 2O26.\n${FOOTER}`],
    ['emissão antes de um ato que está nela', `${HEAD}${SALE}${CERTIFICATE}Fortaleza(CE), 21 de dezembro de 2020.`],
    ['emissão depois de anexada', `${HEAD}${CERTIFICATE}Fortaleza(CE), 31 de dezembro de 2026.`],
    ['só visualização', `${HEAD}Não vale como certidão. ${CERTIFICATE}Fortaleza(CE), 21 de dezembro de 2026.`],
    ['só os atos, sem o fecho', `${HEAD}${SALE}`],
  ])('na dúvida não chuta: %s', (_, text) => {
    expect(read(text, 'Matricula 12345.pdf')).toEqual({ kind: 'unsure' });
  });

  it('outro documento do imóvel não é matrícula', () => {
    expect(read('LAUDO DE AVALIAÇÃO. Matrícula 12.345 do registro de imóveis. Fortaleza, 21 de dezembro de 2026', '0000.LDO.pdf')).toEqual({ kind: 'other' });
  });

  it('escolhe o que abrir pelo nome e pela aba', () => {
    const may = (filename: string, scope = 'property') => mayBeMatricula({ filename, scope });
    expect(['Matricula 123 casa 1.pdf', 'certidao-ABCDE-12345.pdf', '00001234.PDF', 'matrícula atualizada.jpg'].map((name) => may(name))).toEqual([true, true, true, true]);
    expect(may('Matrícula atualizada.pdf', 'proposal')).toBe(true);
    expect(may('00001234.pdf', 'proposal')).toBe(false);
    expect(['MAT 123 INTEIRO TEOR - PEDIDO 456-Assinado.pdf', 'certidao-ABCDE-12345-FGHIJ-67890.pdf'].map((name) => may(name, 'proposal'))).toEqual([true, true]);
    expect(['Certidao-00000000000.pdf', 'CERTIDÃO DE CASAMENTO.pdf', 'certidao de nascimento inteiro teor.pdf', 'material.pdf'].filter((name) => may(name, 'proposal'))).toEqual([]);
    expect(
      ['Laudo Matricula 123.pdf', 'OS Matricula 123.pdf', 'Boleto Matricula 123.pdf', '0000.01-LDO.pdf', 'FD – FORMULÁRIO DO ITBI.pdf', 'IPTU.pdf', 'certidao de casamento.pdf', 'matricula.docx'].filter((name) => may(name)),
    ).toEqual([]);
  });
});
