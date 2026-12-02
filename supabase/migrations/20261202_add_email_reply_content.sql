-- Guarda o conteúdo da resposta (texto já limpo) junto do e-mail enviado, para exibir no histórico de envios.
alter table public.proposal_email_messages
  add column if not exists reply_from text,
  add column if not exists reply_subject text,
  add column if not exists reply_text text,
  add column if not exists reply_received_at timestamptz;
