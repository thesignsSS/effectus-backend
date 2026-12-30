-- Pasta do ITBI: documentos escolhidos e conferidos de cada proposta, e o link
-- da Secretaria de Finanças de cada município. Só o backend (service role) acessa.
create table if not exists public.proposal_itbi_folders (
  proposal_id uuid primary key references public.proposals (id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.itbi_cities (
  city text primary key,
  link text,
  notes text,
  updated_by_name text,
  updated_at timestamptz not null default now()
);

alter table public.proposal_itbi_folders enable row level security;
alter table public.itbi_cities enable row level security;

revoke all on public.proposal_itbi_folders, public.itbi_cities from anon, authenticated;
