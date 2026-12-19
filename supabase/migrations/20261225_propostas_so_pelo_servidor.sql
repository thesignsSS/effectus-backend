-- Segurança (fase D): propostas e documentos só mudam pelo servidor.
-- O site grava direto só o nome do corretor nas próprias propostas
-- (quando ele muda o nome no perfil). Ver continua igual.

create or replace function public.protect_proposal_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or public.is_admin() then
    return new;
  end if;

  if (to_jsonb(new) - 'broker_name' - 'updated_at') is distinct from (to_jsonb(old) - 'broker_name' - 'updated_at') then
    raise exception 'Sem permissão: proposta só muda pelo sistema';
  end if;

  return new;
end;
$$;

drop trigger if exists protect_proposal_fields_on_proposals on public.proposals;
create trigger protect_proposal_fields_on_proposals
before update on public.proposals
for each row
execute function public.protect_proposal_fields();

drop policy if exists "proposals_insert_own_or_admin" on public.proposals;
drop policy if exists "proposals_delete_own_or_admin" on public.proposals;
drop policy if exists "proposal_documents_insert_own_or_admin" on public.proposal_documents;
drop policy if exists "proposal_documents_update_own_or_admin" on public.proposal_documents;
drop policy if exists "proposal_documents_delete_own_or_admin" on public.proposal_documents;
