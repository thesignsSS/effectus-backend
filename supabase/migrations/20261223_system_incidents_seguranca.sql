-- Agente de segurança (fase 1): falhas do tipo "seguranca" na tela Falhas do sistema.
alter table public.system_incidents drop constraint if exists system_incidents_kind_check;
alter table public.system_incidents
  add constraint system_incidents_kind_check
  check (kind in ('robo', 'fila', 'leitura', 'robo_offline', 'email', 'seguranca'));
