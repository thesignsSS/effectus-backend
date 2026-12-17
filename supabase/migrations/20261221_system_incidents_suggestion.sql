-- Fase 3 do agente de triagem: correção de dado sugerida pelo agente, que o
-- admin aplica com um clique na tela "Falhas do sistema".
-- Formato: { "person": 0, "fields": { "Campo do Cadastro CAIXA": "valor" }, "reason": "..." }
alter table public.system_incidents add column if not exists suggestion jsonb;

notify pgrst, 'reload schema';
