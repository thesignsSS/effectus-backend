import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import { describe, expect, it } from 'vitest';

// Guarda das bibliotecas de e-mail: o servidor monta com o nodemailer (envio pelo
// Gmail) e lê a resposta da agência com o mailparser. Se uma atualização mudar o
// formato do e-mail ou dos anexos, este teste quebra antes do deploy.
describe('bibliotecas de e-mail (nodemailer + mailparser)', () => {
  it('e-mail com anexo vai e volta igual', async () => {
    const transporter = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
    const pdf = Buffer.from('%PDF-1.4 teste fictício');
    const sent = await transporter.sendMail({
      from: 'escritorio@example.com',
      to: 'agencia@example.com',
      subject: 'Proposta PROP-000 — MARIA TESTE: extrato do FGTS',
      text: 'Bom dia, segue o documento em anexo.',
      html: '<p>Bom dia, segue o documento <b>em anexo</b>.</p>',
      attachments: [{ filename: 'extrato fgts.pdf', content: pdf, contentType: 'application/pdf' }],
    });

    const parsed = await simpleParser(sent.message as Buffer);
    expect(parsed.subject).toBe('Proposta PROP-000 — MARIA TESTE: extrato do FGTS');
    expect(parsed.text?.trim()).toBe('Bom dia, segue o documento em anexo.');
    expect(parsed.html).toContain('<b>em anexo</b>');
    expect(parsed.attachments).toHaveLength(1);
    expect(parsed.attachments[0].filename).toBe('extrato fgts.pdf');
    expect(parsed.attachments[0].contentType).toBe('application/pdf');
    expect(Buffer.compare(parsed.attachments[0].content, pdf)).toBe(0);
  });

  it('o transporte do Gmail continua aceitando a mesma configuração', () => {
    const transporter = nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      auth: { user: 'teste@example.com', pass: 'senha-ficticia' },
    });
    expect(typeof transporter.sendMail).toBe('function');
    transporter.close();
  });
});
