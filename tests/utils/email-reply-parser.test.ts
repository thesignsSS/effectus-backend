import { describe, expect, it } from 'vitest';
import { parseEmailReply, stripQuotedHistory } from '../../src/app/utils/email-reply-parser.js';

const headers = (extra: string[] = []) => ['From: Fulano <fulano@caixa.gov.br>', 'Subject: Re: Autorizar QV', 'Date: Tue, 02 Dec 2026 15:40:00 +0000', 'MIME-Version: 1.0', ...extra];

describe('stripQuotedHistory', () => {
  it('corta no "Em ... escreveu:" do Gmail em português', () => {
    expect(stripQuotedHistory('Tudo certo.\n\nEm ter., 2 de dez. de 2026 às 12:07, Elias <e@x.com> escreveu:\n> pedido original')).toBe('Tudo certo.');
  });

  it('corta no "On ... wrote:" em inglês', () => {
    expect(stripQuotedHistory('Done.\n\nOn Tue, Dec 2, 2026 at 12:07 PM Elias <e@x.com> wrote:\n> original')).toBe('Done.');
  });

  it('corta quando a atribuição quebra em duas linhas', () => {
    expect(stripQuotedHistory('Feito.\n\nEm ter., 2 de dez. de 2026 às 12:07, Elias Braga Alves <eliasbragga44@gmail.com>\nescreveu:\n> original')).toBe('Feito.');
  });

  it('corta bloco de cabeçalho do Outlook (De/Enviado)', () => {
    expect(stripQuotedHistory('Aprovado.\n\nDe: Elias <e@x.com>\nEnviado: terça-feira, 2 de dezembro de 2026 12:07\nPara: Caixa\nAssunto: Autorizar QV\n\ntexto original')).toBe('Aprovado.');
  });

  it('corta em "Mensagem original" e remove linhas citadas com >', () => {
    expect(stripQuotedHistory('Ok.\n> citado solto\nSegue.\n\n-----Mensagem original-----\nantigo')).toBe('Ok.\nSegue.');
  });

  it('não corta frase normal que começa com "Em"', () => {
    expect(stripQuotedHistory('Em anexo segue o documento.\nObrigado.')).toBe('Em anexo segue o documento.\nObrigado.');
  });

  it('limita o tamanho e junta linhas em branco repetidas', () => {
    expect(stripQuotedHistory('a\n\n\n\n\nb')).toBe('a\n\nb');
    expect(stripQuotedHistory('x'.repeat(30_000)).length).toBe(20_000);
  });
});

describe('parseEmailReply', () => {
  it('lê texto simples e metadados', async () => {
    const reply = await parseEmailReply([...headers(['Content-Type: text/plain; charset="UTF-8"']), '', 'Autorizado.'].join('\r\n'));
    expect(reply).toMatchObject({ from: 'fulano@caixa.gov.br', subject: 'Re: Autorizar QV', text: 'Autorizado.' });
    expect(reply.receivedAt?.toISOString()).toBe('2026-12-02T15:40:00.000Z');
  });

  it('decodifica base64', async () => {
    const body = Buffer.from('Autorização concluída.', 'utf8').toString('base64');
    const reply = await parseEmailReply([...headers(['Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: base64']), '', body].join('\r\n'));
    expect(reply.text).toBe('Autorização concluída.');
  });

  it('usa o texto do HTML quando não há text/plain', async () => {
    const reply = await parseEmailReply([...headers(['Content-Type: text/html; charset="UTF-8"']), '', '<div>Tudo <b>certo</b>.</div><div><br></div><div>Em ter., 2 de dez. de 2026 às 12:07, E &lt;e@x.com&gt; escreveu:</div><blockquote>antigo</blockquote>'].join('\r\n'));
    expect(reply.text).toBe('Tudo certo.');
  });

  it('devolve texto vazio quando só há anexo', async () => {
    const source = [...headers(['Content-Type: multipart/mixed; boundary="b"']), '', '--b', 'Content-Type: application/pdf; name="a.pdf"', 'Content-Transfer-Encoding: base64', 'Content-Disposition: attachment; filename="a.pdf"', '', 'JVBERi0=', '--b--', ''].join('\r\n');
    expect((await parseEmailReply(source)).text).toBe('');
  });
});
