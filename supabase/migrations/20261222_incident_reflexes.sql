-- Fase 4 do agente de triagem: reflexos e relatório semanal.
-- Reflexo: falha do mesmo tipo e com a mesma mensagem que o escritório ignorou
-- 3 vezes passa a ser ignorada sozinha pelo monitor (dá para desligar na tela).
create table if not exists public.incident_reflexes (
  id uuid primary key default gen_random_uuid(),
  signature text not null unique,
  kind text not null,
  sample_title text not null,
  sample_message text not null,
  action text not null default 'ignorar' check (action in ('ignorar')),
  active boolean not null default true,
  created_by text not null default 'automatico',
  created_at timestamptz not null default now(),
  disabled_at timestamptz
);

alter table public.incident_reflexes enable row level security;

-- Tarefas periódicas do servidor (ex.: relatório semanal), para não repetir depois de um deploy.
create table if not exists public.system_jobs (
  key text primary key,
  last_run_at timestamptz not null
);

alter table public.system_jobs enable row level security;

notify pgrst, 'reload schema';
