import { describe, expect, it } from 'vitest';
import { chunkNormativo, referenciaTrecho } from '../../src/app/domain/normativos/normativo-chunker.js';

// Texto fictício, no formato do Word: sumário numerado e títulos do corpo sem número.
const NORMA = [
  'MANUAL FICTÍCIO DE TESTE',
  'SUMÁRIO',
  '1\tOBJETIVO,4',
  '2\tREGRAS GERAIS, PAGEREF _Toc1 \\h 5',
  '2.1\tDOCUMENTO DE TESTE\t6',
  '2.2\tPRAZO DE TESTE,7',
  'TÍTULO',
  'objetivo',
  'Este manual fictício serve só para testar a divisão em trechos do assistente.',
  'regras gerais',
  'Os documentos aceitos são:',
  'Documento de teste;',
  'Prazo de teste.',
  'documento de teste',
  'O documento de teste precisa ter nome, data e assinatura legível para valer.',
  '\u0007\u0003ÿþ¤¤¤¤¤¤¤¤',
  'prazo de teste',
  'O prazo de teste é de trinta dias corridos contados da data de emissão.',
].join('\n');

describe('chunkNormativo', () => {
  it('usa o sumário para dar número aos títulos do corpo', () => {
    const trechos = chunkNormativo(NORMA);
    expect(trechos.map((trecho) => trecho.item)).toEqual(['1', '2', '2.1', '2.2']);
    expect(trechos[2]).toMatchObject({ titulo: 'DOCUMENTO DE TESTE' });
    expect(trechos[2].texto).toContain('assinatura legível');
  });

  it('item de lista com o mesmo nome do título não abre seção', () => {
    const regras = chunkNormativo(NORMA).find((trecho) => trecho.item === '2');
    expect(regras?.texto).toContain('Documento de teste;');
  });

  it('descarta lixo binário', () => {
    expect(chunkNormativo(NORMA).some((trecho) => trecho.texto.includes('¤'))).toBe(false);
  });

  it('separa as perguntas do FAQ', () => {
    const faq = [
      'ANEXO FICTÍCIO - FAQ',
      '1 – O documento fictício pode ser usado mais de uma vez?',
      'Sim, desde que esteja dentro do prazo de teste de trinta dias.',
      '2 - Vale cópia simples do documento fictício?',
      'Não, só a via original ou a digital com assinatura conferida.',
    ].join('\n');
    const trechos = chunkNormativo(faq);
    expect(trechos.map((trecho) => trecho.item)).toEqual(['pergunta 1', 'pergunta 2']);
    expect(trechos[1].texto).toContain('via original');
  });

  it('sem sumário nem perguntas, corta por tamanho em parágrafos', () => {
    const tabela = Array.from({ length: 120 }, (_, index) => `${index}\tOCUPAÇÃO FICTÍCIA NÚMERO ${index}`).join('\n');
    const trechos = chunkNormativo(tabela);
    expect(trechos.length).toBeGreaterThan(1);
    expect(trechos.every((trecho) => trecho.item === '' && trecho.texto.length <= 1800)).toBe(true);
  });

  it('monta a referência mostrada ao corretor', () => {
    expect(referenciaTrecho('Manual X', '3.5.4.1')).toBe('Manual X, item 3.5.4.1');
    expect(referenciaTrecho('Anexo II', 'pergunta 4')).toBe('Anexo II, pergunta 4');
    expect(referenciaTrecho('Anexo IV', '')).toBe('Anexo IV');
  });
});
