-- Conferência dos SQLs: o servidor pergunta o que existe no banco e avisa em
-- Falhas quando algum SQL do repositório não foi rodado. Só lê a estrutura
-- (nomes de tabelas, colunas, regras...), nunca os dados. Pode rodar de novo.

create or replace function public.conferir_banco()
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(x.item order by x.item), '{}'::text[])
  from (
    select 'tabela:' || c.relname as item
    from pg_catalog.pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
    union all
    select 'protegida:' || c.relname
    from pg_catalog.pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and c.relrowsecurity
    union all
    select 'coluna:' || c.relname || '.' || a.attname
    from pg_catalog.pg_attribute a
    join pg_catalog.pg_class c on c.oid = a.attrelid
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
      and a.attnum > 0 and not a.attisdropped
    union all
    -- Funções nossas, com o código (as de extensões ficam de fora).
    select 'funcao:' || p.proname || '=' || p.prosrc
    from pg_catalog.pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and not exists (
        select 1 from pg_catalog.pg_depend d
        where d.classid = 'pg_catalog.pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'
      )
    union all
    select 'gatilho:' || c.relname || '.' || t.tgname
    from pg_catalog.pg_trigger t
    join pg_catalog.pg_class c on c.oid = t.tgrelid
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public', 'auth') and not t.tgisinternal
    union all
    select 'politica:' || p.tablename || '.' || p.policyname || '=' || p.cmd
    from pg_catalog.pg_policies p
    where p.schemaname in ('public', 'storage')
    union all
    select 'regra:' || c.relname || '.' || k.conname || '=' || pg_catalog.pg_get_constraintdef(k.oid)
    from pg_catalog.pg_constraint k
    join pg_catalog.pg_class c on c.oid = k.conrelid
    where k.connamespace = 'public'::regnamespace and k.contype = 'c'
    union all
    select 'pasta:' || b.id from storage.buckets b
  ) x;
$$;

revoke all on function public.conferir_banco() from public, anon, authenticated;
grant execute on function public.conferir_banco() to service_role;

-- Novo tipo de falha: "banco" (SQL que falta rodar).
alter table public.system_incidents drop constraint if exists system_incidents_kind_check;
alter table public.system_incidents
  add constraint system_incidents_kind_check
  check (kind in ('robo', 'fila', 'leitura', 'robo_offline', 'email', 'seguranca', 'banco'));

notify pgrst, 'reload schema';
