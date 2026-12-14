-- Permissão extra: usuário (não admin) que pode usar Engenharia → Consulta de laudo.
alter table public.profiles
  add column if not exists can_consult_laudo boolean not null default false;
