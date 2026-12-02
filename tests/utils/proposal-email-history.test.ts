import { describe, expect, it } from 'vitest';
import type { ProposalComment } from '../../src/app/domain/interfaces/proposal-store.interface.js';
import { buildProposalEmailHistory, ProposalEmailRow } from '../../src/app/utils/proposal-email-history.js';

const NOW = new Date('2026-12-10T12:00:00Z');

function sentComment(id: string, subject: string, createdAt: string, to = 'caixa@x.com'): ProposalComment {
  return { id, authorName: 'Elias', authorRole: 'admin', createdAt, message: `E-mail "${subject}" enviado para "${to}".`, type: 'audit', scope: 'email' };
}

function row(id: string, subject: string, sentAt: string, extra: Partial<ProposalEmailRow> = {}): ProposalEmailRow {
  return { id, recipient: 'caixa@x.com', subject, sent_at: sentAt, replied_at: null, reply_from: null, reply_subject: null, reply_text: null, reply_received_at: null, ...extra };
}

describe('buildProposalEmailHistory', () => {
  it('marca como respondido e traz o texto da resposta', () => {
    const entries = buildProposalEmailHistory(
      [sentComment('c1', 'Autorizar QV', '2026-12-09T10:00:00Z')],
      [row('r1', 'Autorizar QV', '2026-12-09T10:00:01Z', { replied_at: '2026-12-09T11:00:00Z', reply_from: 'caixa@x.com', reply_text: 'Autorizado.' })],
      NOW,
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ commentId: 'c1', status: 'replied' });
    expect(entries[0]?.messages[0]?.reply).toMatchObject({ from: 'caixa@x.com', text: 'Autorizado.' });
  });

  it('aguardando quando enviado há até 5 dias e sem resposta', () => {
    const entries = buildProposalEmailHistory([sentComment('c1', 'Autorizar QV', '2026-12-06T12:00:01Z')], [row('r1', 'Autorizar QV', '2026-12-06T12:00:02Z')], NOW);
    expect(entries[0]?.status).toBe('waiting');
  });

  it('expirado quando enviado há mais de 5 dias e sem resposta', () => {
    const entries = buildProposalEmailHistory([sentComment('c1', 'Autorizar QV', '2026-12-05T11:59:00Z')], [row('r1', 'Autorizar QV', '2026-12-05T11:59:01Z')], NOW);
    expect(entries[0]?.status).toBe('expired');
  });

  it('envio antigo sem linha rastreada: expirado se passou de 5 dias, aguardando se não', () => {
    const entries = buildProposalEmailHistory(
      [sentComment('velho', 'Extrato FGTS', '2026-11-01T10:00:00Z'), sentComment('novo', 'Extrato FGTS', '2026-12-09T10:00:00Z')],
      [],
      NOW,
    );
    expect(entries.map((entry) => [entry.commentId, entry.status])).toEqual([['velho', 'expired'], ['novo', 'waiting']]);
  });

  it('casa cada comentário com a linha do mesmo assunto e horário, sem misturar envios iguais', () => {
    const entries = buildProposalEmailHistory(
      [sentComment('c1', 'Autorizar QV', '2026-12-08T10:00:00Z'), sentComment('c2', 'Autorizar QV', '2026-12-09T10:00:00Z')],
      [row('r1', 'Autorizar QV', '2026-12-08T10:00:01Z'), row('r2', 'Autorizar QV', '2026-12-09T10:00:01Z', { replied_at: '2026-12-09T12:00:00Z', reply_text: 'ok' })],
      NOW,
    );
    expect(entries.map((entry) => [entry.commentId, entry.status])).toEqual([['c1', 'waiting'], ['c2', 'replied']]);
  });

  it('ignora comentários que não são envio de e-mail', () => {
    const other: ProposalComment = { ...sentComment('x', 'Autorizar QV', '2026-12-09T10:00:00Z'), scope: 'proposal' };
    const notSent: ProposalComment = { ...sentComment('y', 'a', '2026-12-09T10:00:00Z'), message: 'Resposta recebida de a@x.com ao e-mail "a".' };
    expect(buildProposalEmailHistory([other, notSent], [], NOW)).toEqual([]);
  });
});
