-- Consulta de laudo no SIOPI (menu Engenharia → Consulta de laudo).
-- O site cria o pedido (matrícula + cartório); o robô do escritório entra no SIOPI,
-- lê "Dados da Atribuição de Valor" do laudo válido mais recente e devolve os
-- valores e o print. Comentários e anexos ficam no próprio pedido.
-- Acesso só pelo backend (service role); o site passa pela API.

create table if not exists public.laudo_consultations (
  id uuid primary key default gen_random_uuid(),
  matricula text not null,
  cartorio text not null,
  referencia text,
  status text not null default 'queued'
    check (status in ('queued', 'running', 'completed', 'not_found', 'needs_review', 'failed')),
  result_message text,
  -- { ordemServico, situacaoLaudo, dataPecaTecnica, dataValidade, prazoValidade,
  --   valorAtribuido, valorCompraVenda, cidadeUf }
  result jsonb,
  -- [{ id, authorId, authorName, authorRole, message, createdAt }]
  comments jsonb not null default '[]'::jsonb,
  -- [{ id, filename, contentType, sizeBytes, storageLocation, uploadedBy, source, uploadedAt }]
  attachments jsonb not null default '[]'::jsonb,
  attempts integer not null default 0,
  requested_by uuid,
  requested_by_name text,
  claimed_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create index if not exists laudo_consultations_status_created_idx
  on public.laudo_consultations (status, created_at);

create index if not exists laudo_consultations_created_idx
  on public.laudo_consultations (created_at desc);

alter table public.laudo_consultations enable row level security;
