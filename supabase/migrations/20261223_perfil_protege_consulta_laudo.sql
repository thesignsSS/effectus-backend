-- Perfis: o acesso à Consulta de laudo entra na mesma proteção de papel,
-- situação e insights (só admin ou o servidor mudam). Já aplicado à mão no Supabase.
create or replace function public.protect_profile_privileges()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or public.is_admin() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.role is distinct from 'broker'
       or coalesce(new.can_view_preferences_insights, false)
       or coalesce(new.can_consult_laudo, false) then
      raise exception 'Sem permissão para criar perfil com acesso de administrador';
    end if;
    return new;
  end if;

  if new.role is distinct from old.role
     or new.is_active is distinct from old.is_active
     or new.can_view_preferences_insights is distinct from old.can_view_preferences_insights
     or new.can_consult_laudo is distinct from old.can_consult_laudo then
    raise exception 'Sem permissão para mudar papel, situação ou acessos do perfil';
  end if;

  return new;
end;
$$;
