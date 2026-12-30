-- Aviso no celular: quais aparelhos ativaram e a chave com que o servidor assina os avisos.
-- A chave é criada pelo próprio servidor no primeiro uso. Só o backend (service role) acessa.
create table if not exists public.push_subscriptions (
  endpoint text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);

create table if not exists public.push_server_key (
  id smallint primary key default 1 check (id = 1),
  public_key text not null,
  private_key text not null,
  created_at timestamptz not null default now()
);

alter table public.push_subscriptions enable row level security;
alter table public.push_server_key enable row level security;

revoke all on public.push_subscriptions, public.push_server_key from anon, authenticated;
