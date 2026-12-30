-- Robô CAIXA em mais de um computador: nome de cada um e qual está escolhido.
-- Só o backend (service role) acessa.
create table if not exists public.caixa_robot_machines (
  id text primary key,
  name text not null,
  selected boolean not null default false,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

-- Só um computador escolhido por vez.
create unique index if not exists caixa_robot_machines_selected_idx
  on public.caixa_robot_machines (selected) where selected;

alter table public.caixa_robot_machines enable row level security;

revoke all on public.caixa_robot_machines from anon, authenticated;
