-- Segurança (fase D): ajuste das regras de acesso (RLS), já aplicado à mão no Supabase.
-- O servidor usa a chave de serviço e não depende das regras abaixo.

-- 1) Perfis: um corretor logado podia mudar o próprio papel para 'admin'
--    (ou se reativar) usando a chave pública do site. Agora só um admin
--    (ou o servidor) muda papel, ativo e acesso aos insights.
create or replace function public.protect_profile_privileges()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Servidor (chave de serviço) e SQL do painel: sem usuário logado.
  if auth.uid() is null or public.is_admin() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.role is distinct from 'broker' or coalesce(new.can_view_preferences_insights, false) then
      raise exception 'Sem permissão para criar perfil com acesso de administrador';
    end if;
    return new;
  end if;

  if new.role is distinct from old.role
     or new.is_active is distinct from old.is_active
     or new.can_view_preferences_insights is distinct from old.can_view_preferences_insights then
    raise exception 'Sem permissão para mudar papel, situação ou acessos do perfil';
  end if;

  return new;
end;
$$;

drop trigger if exists protect_profile_privileges_on_profiles on public.profiles;
create trigger protect_profile_privileges_on_profiles
before insert or update on public.profiles
for each row
execute function public.protect_profile_privileges();

-- 2) Notificações: qualquer pessoa com a chave pública podia criar aviso
--    no sino de qualquer usuário (regra "insert ... with check (true)").
--    Quem cria notificação é só o servidor.
drop policy if exists "notifications_insert_service_role" on public.notifications;

-- 3) Colaboradores e convites: um corretor logado podia se colocar como
--    colaborador (ou se convidar) em proposta de outro e, pelo servidor,
--    ver dados e documentos dela. Compartilhar passa só pelo servidor,
--    que confere quem é o dono.
drop policy if exists "proposal_collaborators_insert_owner_or_admin" on public.proposal_collaborators;
drop policy if exists "proposal_invitations_insert_owner_or_admin" on public.proposal_invitations;
drop policy if exists "proposal_invitations_update_related_or_admin" on public.proposal_invitations;
