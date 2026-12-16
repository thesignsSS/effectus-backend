-- Busca nos normativos: os 2 trechos que mais batem por palavra exata (ex.: nome
-- de ocupação, código de benefício) sempre entram no resultado, marcados como
-- "exato", mesmo quando a busca por sentido não os acha.
drop function if exists public.buscar_normativo(vector, text, integer);

create function public.buscar_normativo(
  consulta_embedding vector(1536),
  consulta_texto text,
  limite integer default 6
)
returns table (
  id uuid,
  documento text,
  item text,
  titulo text,
  texto text,
  similaridade double precision,
  exato boolean
)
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
    select a.id, row_number() over (order by ts_rank_cd(a.busca, q, 1) desc) as posicao
    from ativos a, to_tsquery('portuguese', coalesce(nullif(consulta_texto, ''), 'xyzsemconsulta')) q
    where a.busca @@ q
    order by ts_rank_cd(a.busca, q, 1) desc
    limit 30
  ),
  juntos as (
    select x.id, sum(1.0 / (60 + x.posicao)) as pontos
    from (select * from por_sentido union all select * from por_palavra) x
    group by x.id
  ),
  ordenados as (
    select j.id, j.pontos, row_number() over (order by j.pontos desc) as posicao,
      exists (select 1 from por_palavra p where p.id = j.id and p.posicao <= 2) as exato
    from juntos j
  )
  select t.id, n.nome, t.item, t.titulo, t.texto, 1 - (t.embedding <=> consulta_embedding), o.exato
  from ordenados o
  join public.normativo_trechos t on t.id = o.id
  join public.normativos n on n.id = t.normativo_id
  order by (o.posicao <= greatest(limite - 2, 1) or o.exato) desc, o.pontos desc
  limit limite;
$$;

revoke all on function public.buscar_normativo(vector, text, integer) from public, anon, authenticated;
