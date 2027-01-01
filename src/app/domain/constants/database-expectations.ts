/**
 * O que cada SQL deixa no banco. Os SQLs são rodados à mão no Supabase; o servidor
 * compara esta lista com o banco e avisa em Falhas quando algum ficou para trás.
 *
 * SQL novo em supabase/migrations precisa entrar aqui (o teste database-expectations
 * cobra). A lista é do estado FINAL: o que um SQL posterior trocou ou tirou fica no
 * SQL posterior, para não avisar à toa.
 */
export interface DatabaseExpectation {
  sql: string;
  /** Itens que têm de existir, como a função conferir_banco() devolve (sem o "=..."). */
  has?: string[];
  /** Itens que têm de conter estes textos (valores aceitos por uma regra, trecho de uma função). */
  contains?: Record<string, string[]>;
  /** Itens que não podem mais existir. */
  gone?: RegExp[];
}

const tables = (...names: string[]) => names.flatMap((name) => [`tabela:${name}`, `protegida:${name}`]);
const columns = (table: string, ...names: string[]) => names.map((name) => `coluna:${table}.${name}`);

export const DATABASE_EXPECTATIONS: DatabaseExpectation[] = [
  { sql: '20260611_create_broker_clients.sql', has: [...tables('broker_clients'), 'funcao:set_updated_at', 'gatilho:broker_clients.set_broker_clients_updated_at'] },
  { sql: '20260611_alter_broker_clients_add_profile_fields.sql', has: columns('broker_clients', 'broker_name', 'client_cpf', 'client_email', 'client_phone', 'form_data') },
  { sql: '20260611_create_proposals.sql', has: [...tables('proposals', 'proposal_documents'), 'gatilho:proposals.set_proposals_updated_at'] },
  { sql: '20260611_add_proposal_broker_phone.sql', has: columns('proposals', 'broker_phone') },
  { sql: '20260611_add_proposal_pending_reason_and_comments.sql', has: columns('proposals', 'pending_reason', 'proposal_comments') },
  { sql: '20260611_add_proposal_status.sql', has: columns('proposals', 'status') },
  {
    sql: '20260611_create_profiles_and_admin_policies.sql',
    has: [
      ...tables('profiles'),
      'funcao:is_admin',
      'funcao:handle_new_user_profile',
      'gatilho:users.on_auth_user_created_profile',
      'gatilho:profiles.set_profiles_updated_at',
    ],
  },
  { sql: '20260613_create_notifications.sql', has: tables('notifications') },
  {
    sql: '20260614_create_chat.sql',
    has: [
      ...tables('chat_conversations', 'chat_conversation_participants', 'chat_messages'),
      ...columns('notifications', 'conversation_id'),
      'gatilho:chat_conversations.set_chat_conversations_updated_at',
    ],
  },
  {
    sql: '20260615_add_profile_is_active.sql',
    has: [...columns('profiles', 'is_active'), 'funcao:ensure_active_admin_remains', 'gatilho:profiles.ensure_active_admin_remains_on_profiles'],
  },
  { sql: '20260616_add_proposal_document_uploader.sql', has: columns('proposal_documents', 'uploaded_by_user_id') },
  { sql: '20260618_add_proposal_invitations.sql', has: [...tables('proposal_invitations'), 'gatilho:proposal_invitations.set_proposal_invitations_updated_at'] },
  { sql: '20260618_add_proposal_sharing.sql', has: [...tables('proposal_share_links', 'proposal_collaborators'), 'gatilho:proposal_share_links.set_proposal_share_links_updated_at'] },
  { sql: '20260619_add_profile_avatar_path.sql', has: columns('profiles', 'avatar_path') },
  { sql: '20260619_create_avatars_bucket.sql', has: ['pasta:avatars'] },
  { sql: '20260620_add_profile_preferences_insights.sql', has: columns('profiles', 'can_view_preferences_insights', 'ux_preferences', 'ux_preferences_updated_at') },
  { sql: '20260623_add_income_validation_proposal_status.sql', contains: { 'regra:proposals.proposals_status_check': ['validacao_renda'] } },
  { sql: '20260629_add_proposal_document_scope.sql', has: columns('proposal_documents', 'document_scope') },
  { sql: '20260708_add_profile_appears_in_chat.sql', has: columns('profiles', 'appears_in_chat') },
  { sql: '20260715_expand_proposal_document_scopes.sql', contains: { 'regra:proposal_documents.proposal_documents_document_scope_check': ['proposal', 'income_validation', 'seller', 'property'] } },
  { sql: '20260715_expand_proposal_statuses.sql', contains: { 'regra:proposals.proposals_status_check': ['engenharia', 'formularios'] } },
  {
    sql: '20260718120000_add_normalized_proposal_search.sql',
    has: [...columns('proposals', 'client_name_search', 'broker_name_search'), 'funcao:sync_proposal_search_columns', 'gatilho:proposals.proposals_sync_search_columns'],
  },
  {
    sql: '20260718_expand_proposal_final_statuses.sql',
    contains: { 'regra:proposals.proposals_status_check': ['aguardando_reserva', 'conformidade', 'agendamento_agencia', 'itbi', 'assinatura_contrato', 'registro', 'finalizado'] },
  },
  { sql: '20260807_create_engineering_requests.sql', has: [...tables('engineering_requests', 'engineering_request_documents'), 'gatilho:engineering_requests.set_engineering_requests_updated_at'] },
  { sql: '20260807130000_add_engineering_request_comments.sql', has: columns('engineering_requests', 'comments') },
  {
    sql: '20260808_update_engineering_request_statuses.sql',
    contains: { 'regra:engineering_requests.engineering_requests_status_check': ['solicitar_engenharia', 'pendencia', 'boleto_enviado', 'ordem_servico', 'engenharia_concluida'] },
  },
  { sql: '20260830_add_engineering_document_uploader.sql', has: columns('engineering_request_documents', 'uploaded_by_user_id') },
  { sql: '20260830_create_proposal_email_messages.sql', has: ['tabela:proposal_email_messages'] },
  { sql: '20261202_add_email_reply_content.sql', has: columns('proposal_email_messages', 'reply_from', 'reply_received_at', 'reply_subject', 'reply_text') },
  { sql: '20261214_create_laudo_consultations.sql', has: tables('laudo_consultations') },
  { sql: '20261215_laudo_consultations_localidade.sql', has: [...columns('laudo_consultations', 'cartorio_nome', 'municipio', 'uf'), ...tables('siopi_cartorios')] },
  { sql: '20261216_profile_can_consult_laudo.sql', has: columns('profiles', 'can_consult_laudo') },
  { sql: '20261217_create_marketing_properties.sql', has: tables('marketing_properties') },
  { sql: '20261218_create_normativos.sql', has: tables('normativos', 'normativo_trechos') },
  { sql: '20261219_buscar_normativo_palavra_exata.sql', contains: { 'funcao:buscar_normativo': ['as exato'] } },
  { sql: '20261220_create_system_incidents.sql', has: tables('system_incidents') },
  { sql: '20261221_system_incidents_suggestion.sql', has: columns('system_incidents', 'suggestion') },
  { sql: '20261222_incident_reflexes.sql', has: tables('incident_reflexes', 'system_jobs') },
  { sql: '20261223_perfil_protege_consulta_laudo.sql', contains: { 'funcao:protect_profile_privileges': ['can_consult_laudo'] } },
  { sql: '20261223_system_incidents_seguranca.sql', contains: { 'regra:system_incidents.system_incidents_kind_check': ['seguranca'] } },
  {
    sql: '20261224_fechar_brechas_rls.sql',
    has: ['gatilho:profiles.protect_profile_privileges_on_profiles'],
    gone: [
      /^politica:notifications\.notifications_insert_service_role=/,
      /^politica:proposal_collaborators\.proposal_collaborators_insert_owner_or_admin=/,
      /^politica:proposal_invitations\.proposal_invitations_(insert_owner|update_related)_or_admin=/,
    ],
  },
  {
    sql: '20261225_propostas_so_pelo_servidor.sql',
    has: ['funcao:protect_proposal_fields', 'gatilho:proposals.protect_proposal_fields_on_proposals'],
    gone: [
      /^politica:proposal_documents\.proposal_documents_(delete|insert|update)_own_or_admin=/,
      /^politica:proposals\.proposals_(delete|insert)_own_or_admin=/,
    ],
  },
  {
    sql: '20261226_gravacao_so_pelo_servidor.sql',
    gone: [
      /^politica:(broker_clients|engineering_requests|engineering_request_documents|certidoes|chat_conversations|chat_conversation_participants|chat_messages)\..*=(INSERT|UPDATE|DELETE|ALL)$/,
    ],
  },
  { sql: '20261229_conferencia_do_banco.sql', has: ['funcao:conferir_banco'], contains: { 'regra:system_incidents.system_incidents_kind_check': ['banco'] } },

  { sql: '20261230_create_proposal_controls.sql', has: tables('proposal_controls') },
  { sql: '20261231_create_itbi_folders.sql', has: tables('proposal_itbi_folders', 'itbi_cities') },

  // SQLs que estão no repositório do site.
  { sql: 'site: 20261202180000_certidoes.sql', has: tables('certidoes') },
  { sql: 'site: 20261207120000_add_email_reply_notification_type.sql', contains: { 'regra:notifications.notifications_type_check': ['proposal_email_reply_received'] } },
  {
    sql: 'site: 20261208120000_caixa_registration_robot.sql',
    has: tables('caixa_registration_jobs', 'caixa_robot_status'),
    contains: { 'regra:notifications.notifications_type_check': ['caixa_registration_completed', 'caixa_registration_attention', 'caixa_robot_session_lost'] },
  },
  {
    sql: 'site: 20261211160000_engineering_request_notification.sql',
    has: columns('notifications', 'engineering_request_id'),
    contains: { 'regra:notifications.notifications_type_check': ['engineering_request_submitted'] },
  },
  {
    sql: 'site: 20261211170000_engineering_request_broker_notifications.sql',
    contains: { 'regra:notifications.notifications_type_check': ['engineering_request_status_changed', 'engineering_request_comment_added'] },
  },
  { sql: '20261230_create_push_subscriptions.sql', has: tables('push_subscriptions', 'push_server_key') },
  { sql: '20261230_create_caixa_robot_machines.sql', has: tables('caixa_robot_machines') },
  { sql: '20270101_create_caixa_robot_access.sql', has: tables('caixa_robot_access') },
];

const LABEL: Record<string, string> = {
  tabela: 'tabela',
  protegida: 'proteção (RLS) da tabela',
  coluna: 'coluna',
  funcao: 'função',
  gatilho: 'gatilho',
  regra: 'regra',
  pasta: 'pasta de arquivos',
};

const describe = (item: string) => {
  const [kind = '', ...rest] = item.split(':');
  return `${LABEL[kind] ?? kind} ${rest.join(':')}`;
};

export interface MissingSql {
  sql: string;
  problems: string[];
}

/** SQLs que parecem não ter sido rodados, com o que falta de cada um. */
export function findMissingSqls(items: string[], expectations = DATABASE_EXPECTATIONS): MissingSql[] {
  const found = new Map<string, string>();
  for (const item of items) {
    const cut = item.indexOf('=');
    const name = cut < 0 ? item : item.slice(0, cut);
    found.set(name, `${found.get(name) ?? ''}\n${cut < 0 ? '' : item.slice(cut + 1)}`);
  }

  return expectations.flatMap(({ sql, has = [], contains = {}, gone = [] }) => {
    const problems = has.filter((item) => !found.has(item)).map((item) => `falta ${describe(item)}`);

    for (const [item, texts] of Object.entries(contains)) {
      const content = found.get(item);
      if (content === undefined) {
        problems.push(`falta ${describe(item)}`);
        continue;
      }
      // Valor de regra vem entre aspas simples; trecho de função, solto.
      const absent = texts.filter((text) => !content.includes(item.startsWith('regra:') ? `'${text}'` : text));
      if (absent.length > 0) problems.push(`${describe(item)} sem: ${absent.join(', ')}`);
    }

    if (items.some((item) => gone.some((pattern) => pattern.test(item)))) {
      problems.push('ainda há regra de acesso que este SQL retira');
    }

    return problems.length > 0 ? [{ sql, problems }] : [];
  });
}
