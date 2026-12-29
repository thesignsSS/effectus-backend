-- Página "Controle" (só administradores): o que o escritório digita em cada linha.
-- O resto da linha vem da proposta na hora. Linha importada da planilha que não tem
-- proposta no sistema fica com proposal_id vazio e "kind" preenchido.
-- Só o backend (service role) acessa.
create table if not exists public.proposal_controls (
  id uuid primary key default gen_random_uuid(),
  proposal_id uuid unique references public.proposals (id) on delete cascade,
  kind text check (kind in ('clients', 'used')),
  -- Mês da lista de clientes (AAAA-MM), quando não é o mês em que a proposta chegou.
  month text check (month ~ '^\d{4}-\d{2}$'),
  data jsonb not null default '{}'::jsonb,
  updated_by uuid,
  updated_by_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (proposal_id is not null or kind is not null)
);

create index if not exists proposal_controls_month_idx on public.proposal_controls (month);

alter table public.proposal_controls enable row level security;
