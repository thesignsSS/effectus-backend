-- Consulta de laudo: cartório escolhido como no SIOPI (UF → Município → Cartório).
alter table public.laudo_consultations
  add column if not exists uf text,
  add column if not exists municipio text,
  add column if not exists cartorio_nome text;

-- Cartórios lidos da busca de cartório (lupa) do SIOPI, por município.
create table if not exists public.siopi_cartorios (
  uf text not null,
  municipio text not null,
  cartorios jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (uf, municipio)
);

alter table public.siopi_cartorios enable row level security;
