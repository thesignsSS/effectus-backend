-- Marketing: imóveis cadastrados no site para anúncios (Meta, Google, TikTok)
-- e portais imobiliários. Só o backend (service role) acessa.
create table if not exists public.marketing_properties (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  purpose text not null default 'venda' check (purpose in ('venda', 'aluguel')),
  property_type text not null,
  status text not null default 'rascunho' check (status in ('rascunho', 'ativo', 'pausado', 'vendido', 'alugado')),
  price numeric(14, 2),
  condo_fee numeric(14, 2),
  iptu numeric(14, 2),
  cep text,
  address text,
  address_number text,
  complement text,
  neighborhood text,
  city text,
  uf text,
  bedrooms integer,
  suites integer,
  bathrooms integer,
  parking_spaces integer,
  area_m2 numeric(10, 2),
  description text,
  features jsonb not null default '[]'::jsonb,
  photos jsonb not null default '[]'::jsonb,
  creci text,
  created_by uuid,
  created_by_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists marketing_properties_created_at_idx on public.marketing_properties (created_at desc);
create index if not exists marketing_properties_status_idx on public.marketing_properties (status);

alter table public.marketing_properties enable row level security;
