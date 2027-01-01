-- Acesso próprio de cada computador com o robô CAIXA: código de instalação (uma
-- vez, 24 horas) e chave do computador. Só os resumos (SHA-256) ficam guardados.
-- Só o backend (service role) acessa.
create table if not exists public.caixa_robot_access (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  code_hash text not null unique,
  code_expires_at timestamptz not null,
  key_hash text unique,
  installed_at timestamptz,
  revoked_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now()
);

alter table public.caixa_robot_access enable row level security;

revoke all on public.caixa_robot_access from anon, authenticated;
