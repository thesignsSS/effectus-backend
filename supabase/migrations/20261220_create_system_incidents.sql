-- Falhas do sistema (robô CAIXA, leitura de documentos, fila, e-mails) com as
-- provas, para o escritório e o agente de triagem investigarem. Só o backend
-- (service role) acessa.
create table if not exists public.system_incidents (
  id uuid primary key default gen_random_uuid(),
  -- Agrupa a mesma falha: repetir só soma "occurrences".
  fingerprint text not null unique,
  -- Identifica cada ocorrência: a mesma falha vista de novo pelo monitor não conta duas vezes.
  last_event_key text,
  kind text not null check (kind in ('robo', 'fila', 'leitura', 'robo_offline', 'email')),
  proposal_id uuid references public.proposals(id) on delete set null,
  title text not null,
  message text not null,
  evidence jsonb not null default '{}'::jsonb,
  status text not null default 'nova'
    check (status in ('nova', 'investigada', 'correcao_proposta', 'resolvida', 'ignorada')),
  occurrences integer not null default 1,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  diagnosis text,
  pr_url text,
  resolved_at timestamptz,
  resolved_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists system_incidents_status_idx on public.system_incidents (status, last_seen_at desc);
create index if not exists system_incidents_proposal_idx on public.system_incidents (proposal_id);

alter table public.system_incidents enable row level security;
