-- Gravação nestas tabelas passa a ser feita só pelo servidor (chave de serviço).
-- Usuários logados mantêm apenas as regras de leitura.

do $$
declare p record;
begin
  for p in
    select tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename in ('broker_clients','engineering_requests','engineering_request_documents',
                        'certidoes','chat_conversations','chat_conversation_participants','chat_messages')
      and cmd in ('INSERT','UPDATE','DELETE','ALL')
  loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;
