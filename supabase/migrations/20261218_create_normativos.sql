-- Normativos da Caixa para o assistente (RAG). O texto é confidencial:
-- só o backend (service role) lê; nada vai para o repositório.
create extension if not exists vector;

create table if not exists public.normativos (
  id uuid primary key default gen_random_uuid(),
  nome text not null,
  arquivo text not null,
  ativo boolean not null default true,
  trechos integer not null default 0,
  enviado_por uuid,
  enviado_por_nome text,
  created_at timestamptz not null default now()
);

create table if not exists public.normativo_trechos (
  id uuid primary key default gen_random_uuid(),
  normativo_id uuid not null references public.normativos (id) on delete cascade,
  ordem integer not null,
  item text not null default '',
  titulo text not null default '',
  texto text not null,
  embedding vector(1536) not null,
  busca tsvector generated always as (to_tsvector('portuguese', titulo || ' ' || texto)) stored
);

create index if not exists normativo_trechos_normativo_idx on public.normativo_trechos (normativo_id, ordem);
create index if not exists normativo_trechos_busca_idx on public.normativo_trechos using gin (busca);
create index if not exists normativo_trechos_embedding_idx on public.normativo_trechos using hnsw (embedding vector_cosine_ops);

alter table public.normativos enable row level security;
alter table public.normativo_trechos enable row level security;

-- Busca combinada: por sentido (embedding) e por palavra (texto), só nos normativos ativos.
-- consulta_texto já vem no formato do to_tsquery ("palavra1 | palavra2"), ou vazio.
create or replace function public.buscar_normativo(
  consulta_embedding vector(1536),
  consulta_texto text,
  limite integer default 6
)
returns table (id uuid, documento text, item text, titulo text, texto text, similaridade double precision)
language sql
stable
security definer
set search_path = public
as $$
  with ativos as (
    select t.id, t.embedding, t.busca
    from public.normativo_trechos t
    join public.normativos n on n.id = t.normativo_id and n.ativo
  ),
  por_sentido as (
    select a.id, row_number() over (order by a.embedding <=> consulta_embedding) as posicao
    from ativos a
    order by a.embedding <=> consulta_embedding
    limit 30
  ),
  por_palavra as (
    select a.id, row_number() over (order by ts_rank(a.busca, q) desc) as posicao
    from ativos a, to_tsquery('portuguese', coalesce(nullif(consulta_texto, ''), 'xyzsemconsulta')) q
    where a.busca @@ q
    order by ts_rank(a.busca, q) desc
    limit 30
  ),
  juntos as (
    select x.id, sum(1.0 / (60 + x.posicao)) as pontos
    from (select * from por_sentido union all select * from por_palavra) x
    group by x.id
  )
  select t.id, n.nome, t.item, t.titulo, t.texto, 1 - (t.embedding <=> consulta_embedding)
  from juntos j
  join public.normativo_trechos t on t.id = j.id
  join public.normativos n on n.id = t.normativo_id
  order by j.pontos desc
  limit limite;
$$;

revoke all on function public.buscar_normativo(vector, text, integer) from public, anon, authenticated;
