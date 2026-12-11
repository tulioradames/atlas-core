-- Atlas API 0.11.0 - correcoes da revisao de banco de 2026-12.
--
-- ORDEM: aplicar DEPOIS de server/atlas-api/sql/001..010,
-- ATLAS_V2_5_4_FORMULARIOS_SUBELEMENTOS.sql e
-- ATLAS_V2_5_6_2_FORMULARIOS_ELEMENTOS.sql. Primeiro em homologacao.
--
--   psql "$URL" -v ON_ERROR_STOP=1 \
--     -c "set atlas.environment = 'homologacao'" -f 011_correcoes_revisao_2026_12.sql
--   (o -c acima vale para a sessao inteira; SET LOCAL nao funcionaria ali)
--
-- Idempotente: pode ser reaplicada. Tudo em uma transacao; qualquer
-- conferencia que falhe desfaz o arquivo inteiro.
--
-- O QUE MUDA (numeracao da revisao):
--   1. "ve todos os quadros" (atlas_v2_is_admin) deixa de conceder ESCRITA:
--      can_group/can_module/can_workspace recebem o mesmo ajuste da
--      ATLAS_V2_5_0_VISAO_SEM_PODER.sql; funcoes e policies de escrita
--      passam a exigir atlas_v2_is_root(). Leitura de quem ve tudo continua.
--   2. atlas_v2_get_changes_since filtra cada linha por coluna/elemento.
--   3. Formulario publico: automacoes rodam com atlas.user_id do publicador.
--   5. atlas_sync_current_profile le o e-mail de atlas_accounts e nunca grava
--      e-mail vazio por cima do existente.
--   6. Conta criada pelo cadastro nasce com email_confirmed_at NULL.
--   7. Objetos so de servico deixam de ser executaveis/legiveis por
--      atlas_app_user.
--   9. Participantes de conversa privada nao podem ser trocados.
--  10. Formulario publico respeita regras por elemento do publicador.
--  12. Sai a CHECK antiga atlas_v2_access_rules_single_scope_check, que
--      recusava regra de acesso por setor/coluna/elemento em producao.
--  13. atlas_v2_storage_connection_root: a API informa ao servico de arquivos
--      a pasta da conexao autorizada (antes vinha do navegador).
-- (4 e 8 foram corrigidos no proprio 001_contas_sessoes_atlas.sql.)

begin;

set local search_path = public, pg_temp;
set local lock_timeout = '10s';

-- =============================================================================
-- 0. Pre-requisitos: falhar cedo e com mensagem clara
-- =============================================================================
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'atlas_app_user') then
    raise exception 'atlas_app_user nao existe: aplique 002_desacoplar_runtime.sql antes.';
  end if;
  if to_regprocedure('public.atlas_v2_is_root()') is null then
    raise exception 'atlas_v2_is_root() nao existe: aplique ATLAS_V2_5_0_PAPEIS.sql antes.';
  end if;
  if to_regprocedure('public.atlas_current_user_id()') is null
     or to_regclass('public.atlas_accounts') is null then
    raise exception 'Contas Atlas ausentes: aplique 001..003 antes.';
  end if;
  if to_regclass('public.atlas_direct_conversations') is null then
    raise exception 'Conversas privadas ausentes: aplique 007_conversas_privadas.sql antes.';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'atlas_v2_public_forms_submission_mode_check'
      and pg_get_constraintdef(oid) like '%manage%'
  ) then
    raise exception 'Formularios desatualizados: aplique ATLAS_V2_5_6_2_FORMULARIOS_ELEMENTOS.sql antes.';
  end if;
end $$;

-- =============================================================================
-- 1a. can_group / can_module / can_workspace: visao sem poder
-- =============================================================================
-- Mesma troca da ATLAS_V2_5_0_VISAO_SEM_PODER.sql, que deixou estas tres de
-- fora. O corpo vem do banco (pg_get_functiondef), so o atalho muda, e cada
-- troca e conferida. Reaplicar: funcao ja ajustada e reconhecida e pulada.
do $$
declare
  v_nome text;
  v_def text;
  v_novo text;
  r record;
begin
  foreach v_nome in array array['atlas_v2_can_group','atlas_v2_can_module','atlas_v2_can_workspace'] loop
    if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                   where n.nspname = 'public' and p.proname = v_nome) then
      raise exception 'Funcao % nao encontrada. Esquema inesperado - confira a mao.', v_nome;
    end if;
    for r in
      select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = v_nome
    loop
      v_def := pg_get_functiondef(r.oid);
      if v_def ~* 'atlas_v2_is_admin\(\)\s+THEN\s+RETURN\s+public\.atlas_v2_role_allows\(' then
        raise notice 'ja ajustada: %', v_nome;
        continue;
      end if;
      v_novo := regexp_replace(
        v_def,
        'IF\s+public\.atlas_v2_is_admin\(\)\s+THEN\s+RETURN\s+true;\s+END\s+IF;',
        'IF public.atlas_v2_is_root() THEN' || chr(10) ||
        '    RETURN true;' || chr(10) ||
        '  END IF;' || chr(10) ||
        '  -- Enxerga tudo, mas so faz o que o papel dele permite (revisao 011).' || chr(10) ||
        '  IF public.atlas_v2_is_admin() THEN' || chr(10) ||
        '    RETURN public.atlas_v2_role_allows(capability);' || chr(10) ||
        '  END IF;',
        'i'
      );
      if v_novo = v_def then
        raise exception 'Nao encontrei o atalho de admin em %(oid %). O texto da funcao mudou - confira a mao.', v_nome, r.oid;
      end if;
      execute v_novo;
      raise notice 'ajustada: %', v_nome;
    end loop;
  end loop;
end $$;

-- =============================================================================
-- 1b. Funcoes de ESCRITA: atalho passa a ser so do Root
-- =============================================================================
-- Nestas funcoes toda chamada a atlas_v2_is_admin() decide uma escrita
-- (restaurar exclusao, passar por cima de aprovadores, mandar para a lixeira,
-- liberar arquivo da lixeira, configurar armazenamento). Quem so "ve tudo"
-- continua passando pelo caminho normal (can_board com as capacidades do
-- papel), que a 2.5.0 ja ajustou.
do $$
declare
  v_alvo text;
  v_def text;
  v_novo text;
  v_oid oid;
begin
  foreach v_alvo in array array[
    'public.atlas_v2_restore_deleted_change(bigint)',
    'public.atlas_v2_guard_status_change()',
    'public.atlas_v2_stage_trash_entries(jsonb)',
    'public.atlas_v2_filter_storage_files(text[],text)',
    'public.atlas_v2_can_storage_action(uuid,uuid,text)'
  ] loop
    v_oid := to_regprocedure(v_alvo);
    if v_oid is null then
      raise exception 'Funcao % nao encontrada. Esquema inesperado - confira a mao.', v_alvo;
    end if;
    v_def := pg_get_functiondef(v_oid);
    if v_def !~ 'atlas_v2_is_admin\(\)' then
      raise notice 'ja ajustada: %', v_alvo;
      continue;
    end if;
    v_novo := regexp_replace(v_def, '(public\.)?atlas_v2_is_admin\(\)', 'public.atlas_v2_is_root()', 'g');
    execute v_novo;
    raise notice 'escrita so para Root: %', v_alvo;
  end loop;
end $$;

-- =============================================================================
-- 1c. Policies de ESCRITA
-- =============================================================================
-- ALTER POLICY (e nao drop/create) de proposito: preserva o comando e os
-- papeis que a 002 deixou (TO atlas_app_user nas que eram TO authenticated,
-- PUBLIC nas demais). So a expressao muda: atlas_v2_is_admin() -> is_root().
--
-- Policy FOR ALL tambem cobre SELECT. Onde ela era a UNICA leitura de quem ve
-- tudo, nasce uma policy irma "<nome>_visao" FOR SELECT com a expressao antiga,
-- para a leitura nao mudar.
--
-- notifications_select fica como esta (leitura).
do $$
declare
  v_alvos constant text[][] := array[
    -- tabela, policy, cria irma de leitura?
    ['atlas_v2_access_rules',            'atlas_v2_access_rules_write',             'nao'],
    ['atlas_v2_storage_connections',     'atlas_v2_storage_connections_admin',      'nao'],
    ['atlas_v2_integrations',            'atlas_v2_integrations_admin',             'sim'],
    ['atlas_v2_storage_health',          'atlas_v2_storage_health_admin',           'sim'],
    ['atlas_v2_automation_schedule_runs','atlas_v2_automation_schedule_runs_manage','sim'],
    ['atlas_v2_trash',                   'atlas_v2_trash_delete',                   'nao'],
    ['atlas_v2_workspaces',              'atlas_v2_workspaces_insert',              'nao'],
    ['atlas_v2_item_messages',           'atlas_v2_item_messages_delete',           'nao'],
    ['atlas_v2_notifications',           'atlas_v2_notifications_delete',           'nao'],
    ['atlas_v2_notifications',           'atlas_v2_notifications_update',           'nao'],
    ['atlas_v2_field_templates',         'atlas_v2_field_templates_write',          'nao'],
    ['atlas_v2_board_templates',         'atlas_v2_templates_write',                'nao'],
    ['atlas_v2_activity',                'atlas_v2_activity_insert',                'nao']
  ];
  v_tabela text;
  v_policy text;
  v_irma text;
  v_using text;
  v_check text;
  v_cmd "char";
  v_roles text;
  v_sql text;
begin
  for i in 1 .. array_length(v_alvos, 1) loop
    v_tabela := v_alvos[i][1];
    v_policy := v_alvos[i][2];
    select pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid), p.polcmd,
           case when 0 = any(p.polroles) then 'public'
                else (select string_agg(quote_ident(r.rolname), ', ' order by r.rolname)
                      from pg_roles r where r.oid = any(p.polroles)) end
      into v_using, v_check, v_cmd, v_roles
    from pg_policy p
    where p.polrelid = to_regclass('public.' || v_tabela) and p.polname = v_policy;
    if not found then
      raise notice 'policy %.% nao existe neste banco - pulando.', v_tabela, v_policy;
      continue;
    end if;
    if coalesce(v_using, '') !~ 'atlas_v2_is_admin\(\)' and coalesce(v_check, '') !~ 'atlas_v2_is_admin\(\)' then
      raise notice 'ja ajustada: %', v_policy;
      continue;
    end if;

    if v_alvos[i][3] = 'sim' and v_cmd = '*' and v_using is not null then
      v_irma := v_policy || '_visao';
      execute format('drop policy if exists %I on public.%I', v_irma, v_tabela);
      execute format('create policy %I on public.%I for select to %s using (%s)',
        v_irma, v_tabela, v_roles, v_using);
      raise notice 'leitura preservada em %', v_irma;
    end if;

    v_sql := format('alter policy %I on public.%I', v_policy, v_tabela);
    if v_using is not null then
      v_sql := v_sql || ' using (' ||
        regexp_replace(v_using, '(public\.)?atlas_v2_is_admin\(\)', 'public.atlas_v2_is_root()', 'g') || ')';
    end if;
    if v_check is not null then
      v_sql := v_sql || ' with check (' ||
        regexp_replace(v_check, '(public\.)?atlas_v2_is_admin\(\)', 'public.atlas_v2_is_root()', 'g') || ')';
    end if;
    execute v_sql;
    raise notice 'escrita so para Root: %', v_policy;
  end loop;
end $$;

-- =============================================================================
-- 2. Feed de alteracoes respeita coluna e elemento
-- =============================================================================
-- Antes: so can_view_board. row_new/row_old de item_values, attachments,
-- item_messages, items, groups e columns iam inteiros para quem enxergava o
-- quadro, mesmo com regra negando a coluna, o setor ou o elemento.
--
-- Agora cada lado (novo/antigo) e julgado com as mesmas funcoes das policies
-- de SELECT. Lado invisivel sai vazio; se nenhum lado e visivel, a linha nao
-- e entregue. UPDATE que tira o registro do alcance vira DELETE (o cliente
-- remove o que tinha); UPDATE que traz para o alcance vira INSERT.
create or replace function public.atlas_v2_change_row_visible(p_table text, p_row jsonb, p_board uuid)
returns boolean
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
  v_item uuid;
  v_group uuid;
  v_item_board uuid;
  v_item_found boolean;
begin
  if p_row is null or p_row = '{}'::jsonb then
    return false;
  end if;

  if p_table = 'atlas_v2_items' then
    return coalesce(public.atlas_v2_can_item_scope(
      nullif(p_row->>'id','')::uuid,
      nullif(p_row->>'group_id','')::uuid,
      coalesce(nullif(p_row->>'board_id','')::uuid, p_board),
      'view'), false);
  end if;

  if p_table in ('atlas_v2_item_values', 'atlas_v2_attachments', 'atlas_v2_item_messages') then
    -- Mesma regra das policies de SELECT: coluna visivel (valores e anexos)
    -- E elemento visivel no escopo atual dele.
    -- Coluna ja apagada (so acontece no lado antigo de um DELETE em cascata):
    -- nao ha regra de coluna para consultar, e o cliente precisa remover o
    -- valor que tinha. Vale quem ve o quadro.
    if p_table <> 'atlas_v2_item_messages' then
      v_id := nullif(p_row->>'column_id','')::uuid;
      if v_id is not null and not exists (select 1 from public.atlas_v2_columns c where c.id = v_id) then
        if not coalesce(public.atlas_v2_can_view_board(p_board), false) then
          return false;
        end if;
      elsif not coalesce(public.atlas_v2_can_column(v_id, 'view'), false) then
        return false;
      end if;
    end if;
    v_item := nullif(p_row->>'item_id','')::uuid;
    if v_item is null then
      return false;
    end if;
    select i.group_id, i.board_id into v_group, v_item_board
    from public.atlas_v2_items i where i.id = v_item;
    v_item_found := found;
    if not v_item_found then
      -- Elemento ja apagado: regra do proprio elemento, senao o quadro.
      v_group := null;
      v_item_board := p_board;
    end if;
    return coalesce(public.atlas_v2_can_item_scope(v_item, v_group, coalesce(v_item_board, p_board), 'view'), false);
  end if;

  if p_table = 'atlas_v2_groups' then
    v_id := nullif(p_row->>'id','')::uuid;
    if exists (select 1 from public.atlas_v2_groups g where g.id = v_id) then
      return coalesce(public.atlas_v2_can_group(v_id, 'view'), false);
    end if;
    -- Setor apagado: o cliente precisa saber que ele sumiu.
    return coalesce(public.atlas_v2_can_view_board(p_board), false);
  end if;

  if p_table = 'atlas_v2_columns' then
    v_id := nullif(p_row->>'id','')::uuid;
    if exists (select 1 from public.atlas_v2_columns c where c.id = v_id and c.ativo) then
      return coalesce(public.atlas_v2_can_column(v_id, 'view'), false);
    end if;
    -- Coluna apagada ou desativada: o cliente precisa tira-la da tela.
    return coalesce(public.atlas_v2_can_view_board(p_board), false);
  end if;

  -- boards, views, automations: o filtro por quadro ja decide.
  return true;
end;
$$;

revoke all on function public.atlas_v2_change_row_visible(text, jsonb, uuid) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.atlas_v2_change_row_visible(text, jsonb, uuid) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function public.atlas_v2_change_row_visible(text, jsonb, uuid) from authenticated';
  end if;
end $$;
grant execute on function public.atlas_v2_change_row_visible(text, jsonb, uuid) to atlas_app_user;

create or replace function public.atlas_v2_get_changes_since(p_after bigint default null::bigint, p_limit integer default 250)
returns jsonb
language plpgsql security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 250), 500));
  v_changes jsonb := '[]'::jsonb;
  v_cursor bigint := coalesce(p_after, 0);
  v_window_max bigint;
begin
  if public.atlas_current_user_id() is null then
    raise exception 'Sessao expirada. Entre novamente no Atlas.' using errcode = '42501';
  end if;

  if not public.atlas_v2_is_active_user() then
    raise exception 'Usuario sem acesso ativo ao Atlas.' using errcode = '42501';
  end if;

  with window_rows as (
    select l.*
    from public.atlas_v2_change_log l
    where (
      (p_after is null and l.changed_at >= now() - interval '45 seconds')
      or (p_after is not null and l.id > p_after)
    )
      and (
        (l.board_id is not null and public.atlas_v2_can_view_board(l.board_id))
        or (l.board_id is null and public.atlas_v2_is_admin())
      )
    order by l.id
    limit v_limit
  ), judged as (
    select w.*,
      case when w.board_id is null then w.row_new is not null
           else public.atlas_v2_change_row_visible(w.table_name, w.row_new, w.board_id) end as new_ok,
      case when w.board_id is null then w.row_old is not null
           else public.atlas_v2_change_row_visible(w.table_name, w.row_old, w.board_id) end as old_ok
    from window_rows w
  ), shaped as (
    select j.id, j.table_name, j.board_id, j.item_id, j.changed_at,
      case
        when j.board_id is null then j.event_type
        when j.event_type = 'UPDATE' and j.new_ok and not j.old_ok then 'INSERT'
        when j.event_type = 'UPDATE' and j.old_ok and not j.new_ok then 'DELETE'
        else j.event_type
      end as event_type,
      case when j.board_id is null or j.new_ok then j.row_new end as row_new,
      case
        when j.board_id is not null and j.old_ok
             and j.table_name in ('atlas_v2_item_values', 'atlas_v2_attachments')
             and not exists (select 1 from public.atlas_v2_columns c
                             where c.id = nullif(j.row_old->>'column_id','')::uuid)
          -- Coluna apagada: o cliente so precisa saber O QUE remover. O
          -- conteudo antigo nao sai (a regra da coluna nao pode mais ser lida).
          then jsonb_build_object('id', j.row_old->'id', 'item_id', j.row_old->'item_id',
                                  'column_id', j.row_old->'column_id')
        when j.board_id is null or j.old_ok then j.row_old
      end as row_old
    from judged j
    where j.board_id is null or j.new_ok or j.old_ok
  )
  select
    coalesce((select jsonb_agg(jsonb_build_object(
      'id', s.id,
      'table', s.table_name,
      'eventType', s.event_type,
      'boardId', s.board_id,
      'itemId', s.item_id,
      'new', coalesce(s.row_new, '{}'::jsonb),
      'old', coalesce(s.row_old, '{}'::jsonb),
      'changedAt', s.changed_at
    ) order by s.id) from shaped s), '[]'::jsonb),
    (select max(w.id) from window_rows w)
  into v_changes, v_window_max;

  if v_window_max is not null then
    -- Linhas filtradas dentro da janela tambem avancam o cursor: senao o
    -- cliente pediria as mesmas para sempre.
    v_cursor := greatest(v_cursor, v_window_max);
  else
    select coalesce(max(id), v_cursor)
      into v_cursor
    from public.atlas_v2_change_log
    where p_after is null or id > p_after;
  end if;

  return jsonb_build_object(
    'cursor', coalesce(v_cursor, 0),
    'changes', v_changes,
    'serverTime', now()
  );
end;
$$;

-- =============================================================================
-- 5. Perfil sincronizado nao perde o e-mail
-- =============================================================================
-- Desde a 002 os claims da API so tem sub/role, sem e-mail: a versao anterior
-- gravava '' no perfil a cada login. Para quem nao e Root o gatilho de
-- protecao devolvia o valor antigo; para o Root o e-mail era apagado.
-- A fonte oficial passa a ser atlas_accounts, e vazio nunca sobrescreve.
create or replace function public.atlas_sync_current_profile() returns public.atlas_profiles
    language plpgsql security definer
    set search_path to 'public'
    as $$
DECLARE
  v_uid uuid := public.atlas_current_user_id();
  v_claims jsonb := public.atlas_current_claims();
  account_email text;
  account_meta jsonb;
  user_email text;
  user_name text;
  primeiro boolean;
  profile_row public.atlas_profiles;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Usuario nao autenticado';
  END IF;

  SELECT a.email, a.user_metadata INTO account_email, account_meta
  FROM public.atlas_accounts a WHERE a.id = v_uid;

  user_email := COALESCE(NULLIF(lower(account_email), ''), NULLIF(lower(v_claims ->> 'email'), ''), '');
  user_name := COALESCE(
    NULLIF(account_meta ->> 'nome', ''),
    NULLIF(account_meta ->> 'name', ''),
    NULLIF(v_claims -> 'user_metadata' ->> 'nome', ''),
    NULLIF(v_claims -> 'user_metadata' ->> 'name', ''),
    user_email
  );
  primeiro := NOT public.atlas_has_active_admin();

  INSERT INTO public.atlas_profiles (id, email, nome, role, status, ve_todos_os_quadros, last_sign_in_at, updated_at)
  VALUES (
    v_uid, user_email, user_name,
    CASE WHEN primeiro THEN 'root' ELSE 'visitante' END,
    CASE WHEN primeiro THEN 'ativo' ELSE 'pendente' END,
    primeiro,
    now(), now()
  )
  ON CONFLICT (id) DO UPDATE
  SET email = COALESCE(NULLIF(EXCLUDED.email, ''), public.atlas_profiles.email),
      nome = COALESCE(public.atlas_profiles.nome, EXCLUDED.nome),
      last_sign_in_at = now(),
      updated_at = now()
  RETURNING * INTO profile_row;

  RETURN profile_row;
END;
$$;

-- Ler atlas_accounts exige o dono que administra as contas (mesmo motivo da
-- 005_proprietarios_contas.sql).
alter function public.atlas_sync_current_profile() owner to current_user;

-- =============================================================================
-- 10 + 3. Formulario publico: regras por elemento e usuario das automacoes
-- =============================================================================
-- Reavalia o acesso do publicador a um elemento (ou ao setor, para criar),
-- no contexto dele, restaurando o contexto do servico ao terminar - mesmo
-- padrao de atlas_forms_private.available.
create or replace function atlas_forms_private.publisher_can_item(
  f public.atlas_v2_public_forms, p_item uuid, p_capability text
) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  old_claims text := coalesce(current_setting('request.jwt.claims', true), '');
  old_sub text := coalesce(current_setting('request.jwt.claim.sub', true), '');
  old_user text := coalesce(current_setting('atlas.user_id', true), '');
  v_group uuid;
  v_board uuid;
  ok boolean := false;
begin
  if f.published_by is null then
    return false;
  end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', f.published_by, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', f.published_by::text, true);
  perform set_config('atlas.user_id', f.published_by::text, true);
  if p_item is null then
    ok := public.atlas_v2_can_item_scope(f.group_id, f.board_id, p_capability);
  else
    select i.group_id, i.board_id into v_group, v_board
    from public.atlas_v2_items i where i.id = p_item;
    if found then
      ok := public.atlas_v2_can_item_scope(p_item, v_group, v_board, p_capability);
    end if;
  end if;
  perform set_config('request.jwt.claims', old_claims, true);
  perform set_config('request.jwt.claim.sub', old_sub, true);
  perform set_config('atlas.user_id', old_user, true);
  return coalesce(ok, false);
end;
$$;

revoke all on function atlas_forms_private.publisher_can_item(public.atlas_v2_public_forms, uuid, text) from public;

create or replace function public.atlas_v2_public_form_definition(p_token text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  f public.atlas_v2_public_forms;
  targets jsonb := '[]'::jsonb;
  target_count integer := 0;
  tree_count integer := 0;
  old_claims text := coalesce(current_setting('request.jwt.claims', true), '');
  old_sub text := coalesce(current_setting('request.jwt.claim.sub', true), '');
  old_user text := coalesce(current_setting('atlas.user_id', true), '');
begin
  select * into f from public.atlas_v2_public_forms where token=p_token;
  if not found or not atlas_forms_private.available(f) then
    raise exception 'FORM:Este formulario esta indisponivel ou encerrou o recebimento de respostas.' using errcode='P0002';
  end if;
  if f.submission_mode in ('existing','subitems','manage') then
    select count(*) into target_count from public.atlas_v2_items i
    where i.board_id=f.board_id and i.group_id=f.group_id and not i.arquivado;
    if target_count=0 and f.submission_mode<>'manage' then
      raise exception 'FORM:Este formulario ainda nao possui elementos disponiveis.' using errcode='P0002';
    elsif target_count>1000 then
      raise exception 'FORM:Este formulario possui registros demais para selecao. Divida-os em setores menores.' using errcode='P0003';
    end if;
    -- 011: a lista mostra so o que o PUBLICADOR pode editar (regras por
    -- elemento incluidas). Filho de elemento oculto tambem fica oculto, para
    -- a hierarquia exibida nunca apontar para um pai ausente.
    perform set_config('request.jwt.claims', jsonb_build_object('sub', f.published_by, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', f.published_by::text, true);
    perform set_config('atlas.user_id', f.published_by::text, true);
    with recursive item_tree as (
      select i.id,i.parent_item_id,i.nome,i.ordem,0 depth,
        array[lpad(greatest(i.ordem,0)::text,10,'0')||':'||i.id::text] path,
        coalesce(public.atlas_v2_can_item_scope(i.id,i.group_id,i.board_id,'edit'),false) reachable
      from public.atlas_v2_items i
      where i.board_id=f.board_id and i.group_id=f.group_id and not i.arquivado and i.parent_item_id is null
      union all
      select child.id,child.parent_item_id,child.nome,child.ordem,parent.depth+1,
        parent.path||(lpad(greatest(child.ordem,0)::text,10,'0')||':'||child.id::text),
        parent.reachable and coalesce(public.atlas_v2_can_item_scope(child.id,child.group_id,child.board_id,'edit'),false)
      from public.atlas_v2_items child
      join item_tree parent on parent.id=child.parent_item_id
      where child.board_id=f.board_id and child.group_id=f.group_id and not child.arquivado and parent.depth<20
    )
    select count(*),
      coalesce(jsonb_agg(jsonb_build_object(
        'id',id,'name',nome,'parentId',parent_item_id,'depth',depth
      ) order by path) filter (where reachable),'[]'::jsonb)
      into tree_count, targets from item_tree;
    perform set_config('request.jwt.claims', old_claims, true);
    perform set_config('request.jwt.claim.sub', old_sub, true);
    perform set_config('atlas.user_id', old_user, true);
    if tree_count<>target_count then
      raise exception 'FORM:A hierarquia deste setor precisa ser revisada antes de publicar o formulario.' using errcode='P0003';
    end if;
    if jsonb_array_length(targets)=0 and f.submission_mode<>'manage' then
      raise exception 'FORM:Este formulario ainda nao possui elementos disponiveis.' using errcode='P0002';
    end if;
  end if;
  return jsonb_build_object('title',f.title,'description',f.description,'nameLabel',f.name_label,
    'submissionMode',f.submission_mode,'targets',targets,'fields',f.fields,
    'updatedAt',f.updated_at,'successMessage',f.success_message);
end;
$$;

-- Copia da versao da ATLAS_V2_5_6_2_FORMULARIOS_ELEMENTOS.sql; mudancas marcadas '011'.
create or replace function public.atlas_v2_submit_public_form(
  p_token text,
  p_request_id uuid,
  p_answers jsonb,
  p_uploads jsonb default '[]'::jsonb
)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  f public.atlas_v2_public_forms; prior public.atlas_v2_form_submissions;
  selected_item public.atlas_v2_items;
  c public.atlas_v2_columns; q jsonb; v jsonb; upload jsonb; changed record;
  values_to_write jsonb:='{}'::jsonb; old_values_map jsonb:='{}'::jsonb;
  target_item uuid:=gen_random_uuid(); receipt uuid:=gen_random_uuid(); item_name text;
  old_create text:=coalesce(current_setting('atlas.v2_automation_internal_create',true),'0');
  old_atomic text:=coalesce(current_setting('atlas.v2_automation_atomic_write',true),'0');
  old_claims text:=coalesce(current_setting('request.jwt.claims',true),'');
  old_sub text:=coalesce(current_setting('request.jwt.claim.sub',true),'');
  old_user text:=coalesce(current_setting('atlas.user_id',true),'');
  automation_result jsonb;
  create_subitem boolean := false;
  editing_managed boolean := false;
  creating_managed boolean := false;
  action text;
  parent_item uuid;
begin
  if p_request_id is null or jsonb_typeof(p_answers) is distinct from 'object' or length(p_answers::text)>60000
    or jsonb_typeof(p_uploads) is distinct from 'array' or jsonb_array_length(p_uploads)>12
    or length(p_uploads::text)>64000 then raise exception 'FORM:Resposta invalida.'; end if;
  select * into f from public.atlas_v2_public_forms where token=p_token for update;
  if not found or not atlas_forms_private.available(f) then
    raise exception 'FORM:Este formulario esta indisponivel ou encerrou o recebimento de respostas.' using errcode='P0002'; end if;
  select * into prior from public.atlas_v2_form_submissions where form_id=f.id and request_id=p_request_id;
  if found then
    if prior.answers<>p_answers then raise exception 'FORM:Reabra o formulario para enviar uma nova resposta.'; end if;
    return jsonb_build_object('success',true,'receipt',prior.id,'message',f.success_message,'replayed',true);
  end if;
  if (select count(*) from public.atlas_v2_form_submissions where form_id=f.id and created_at>now()-interval '1 hour')>=f.hourly_limit then
    raise exception 'FORM:O limite temporario de respostas foi atingido. Tente mais tarde.' using errcode='P0003'; end if;
  action := p_answers->>'__action__';
  editing_managed := (f.submission_mode='manage' and action in ('edit_element','edit_subitem'))
    or (f.submission_mode='subitems' and action='edit');
  creating_managed := (f.submission_mode='manage' and action in ('create_element','create_subitem'))
    or (f.submission_mode='subitems' and action='create');

  if f.submission_mode='existing' or editing_managed then
    if jsonb_typeof(p_answers->'__target__')<>'string' or coalesce(p_answers->>'__target__','') !~ '^[0-9a-f-]{36}$' then
      raise exception 'FORM:Escolha um elemento ou subelemento.'; end if;
    target_item:=(p_answers->>'__target__')::uuid;
    select * into selected_item from public.atlas_v2_items
    where id=target_item and board_id=f.board_id and group_id=f.group_id and not arquivado for update;
    if not found or (editing_managed and (
      (action in ('edit','edit_subitem') and selected_item.parent_item_id is null)
      or (action='edit_element' and selected_item.parent_item_id is not null))) then
      raise exception 'FORM:O registro escolhido nao esta mais disponivel. Reabra o link.'; end if;
    -- 011: o link so altera o que o PUBLICADOR pode editar, inclusive regras
    -- por elemento. Mesmo texto de erro: nao revela que o registro existe.
    if not atlas_forms_private.publisher_can_item(f,target_item,'edit') then
      raise exception 'FORM:O registro escolhido nao esta mais disponivel. Reabra o link.'; end if;
    if exists(select 1 from jsonb_object_keys(p_answers) k
      where k not in ('__target__','__action__','__name__')
      and not exists(select 1 from jsonb_array_elements(f.fields) x where x->>'columnId'=k))
      or (f.submission_mode='existing' and (p_answers ? '__action__' or p_answers ? '__name__'))
      or (editing_managed and p_answers ? '__parent__') then
      raise exception 'FORM:A resposta contem um campo que nao foi publicado.'; end if;
    if editing_managed and p_answers ? '__name__' then
      item_name := btrim(coalesce(p_answers->>'__name__',''));
      if jsonb_typeof(p_answers->'__name__')<>'string' or length(item_name) not between 1 and 160 then
        raise exception 'FORM:O nome do registro deve ter ate 160 caracteres.'; end if;
    end if;
  elsif f.submission_mode='create' or creating_managed then
    create_subitem := creating_managed and action in ('create','create_subitem');
    item_name:=btrim(coalesce(p_answers->>'__name__',''));
    if jsonb_typeof(p_answers->'__name__')<>'string' or length(item_name) not between 1 and 160 then
      raise exception 'FORM:Preencha "%" com ate 160 caracteres.',f.name_label; end if;
    if create_subitem then
      if jsonb_typeof(p_answers->'__parent__')<>'string' or coalesce(p_answers->>'__parent__','') !~ '^[0-9a-f-]{36}$' then
        raise exception 'FORM:Escolha o elemento principal.'; end if;
      parent_item := (p_answers->>'__parent__')::uuid;
      perform 1 from public.atlas_v2_items
      where id=parent_item and board_id=f.board_id and group_id=f.group_id and parent_item_id is null and not arquivado for update;
      if not found or not atlas_forms_private.publisher_can_item(f,parent_item,'edit') then
        raise exception 'FORM:O elemento principal nao esta mais disponivel. Reabra o link.'; end if;
    end if;
    -- 011: criar no setor exige a capacidade de criar do publicador ali.
    if not atlas_forms_private.publisher_can_item(f,null,'create') then
      raise exception 'FORM:Este formulario nao pode mais criar registros neste setor.' using errcode='P0002'; end if;
    if exists(select 1 from jsonb_object_keys(p_answers) k
      where k not in ('__name__','__parent__','__action__')
      and not exists(select 1 from jsonb_array_elements(f.fields) x where x->>'columnId'=k))
      or (f.submission_mode='create' and (p_answers ? '__parent__' or p_answers ? '__action__'))
      or (creating_managed and (p_answers ? '__target__' or (not create_subitem and p_answers ? '__parent__'))) then
      raise exception 'FORM:A resposta contem um campo que nao foi publicado.'; end if;
  else
    raise exception 'FORM:Escolha uma acao valida para o registro.';
  end if;

  if (select count(*) from jsonb_array_elements(p_uploads))<>(
    select count(distinct (value->>'attachmentId',value->>'accessToken',value->>'storagePath'))
    from jsonb_array_elements(p_uploads)
  ) then raise exception 'FORM:Uma imagem foi repetida.'; end if;
  for upload in select value from jsonb_array_elements(p_uploads) loop
    if jsonb_typeof(upload) is distinct from 'object'
      or coalesce(upload->>'attachmentId','') !~ '^[0-9a-f-]{36}$'
      or coalesce(upload->>'columnId','') !~ '^[0-9a-f-]{36}$'
      or coalesce(upload->>'accessToken','') !~ '^[a-f0-9]{64}$'
      or coalesce(upload->>'storagePath','') !~ '^public-forms/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp|gif)$'
      or coalesce(upload->>'mimeType','') not in ('image/jpeg','image/png','image/webp','image/gif')
      or coalesce((upload->>'size')::bigint,0) not between 1 and 6291456
      or length(coalesce(upload->>'name','')) not between 1 and 180
      or coalesce(upload->>'viewUrl','') !~ ('^https://[^[:space:]]+/formularios/imagens/'||(upload->>'accessToken')||'$')
      or not exists(select 1 from jsonb_array_elements(f.fields) x
        where x->>'columnId'=upload->>'columnId' and x->>'type'='image') then
      raise exception 'FORM:Uma imagem enviada e invalida.';
    end if;
  end loop;

  for q in select value from jsonb_array_elements(f.fields) loop
    select * into c from public.atlas_v2_columns where id=(q->>'columnId')::uuid and board_id=f.board_id and ativo;
    if not found then raise exception 'FORM:O formulario foi atualizado. Reabra o link antes de enviar.'; end if;
    if editing_managed and not (p_answers ? c.id::text)
      and not exists(select 1 from jsonb_array_elements(p_uploads) x where x->>'columnId'=c.id::text) then
      continue;
    end if;
    if c.tipo='image' then
      if (coalesce((q->>'required')::boolean,false) or c.obrigatorio)
        and not exists(select 1 from jsonb_array_elements(p_uploads) x where x->>'columnId'=c.id::text) then
        raise exception 'FORM:Envie pelo menos uma imagem em "%".',q->>'label';
      end if;
      continue;
    end if;
    v:=atlas_forms_private.validate_value(q,c,p_answers->(q->>'columnId'));
    if v is not null then values_to_write:=values_to_write || jsonb_build_object(c.id::text,v); end if;
  end loop;
  if not editing_managed and exists(select 1 from public.atlas_v2_columns required_column
    where required_column.board_id=f.board_id and required_column.ativo and required_column.obrigatorio
      and required_column.tipo not in ('formula','mirror','created_at','updated_at','created_by')
      and not (
        (required_column.tipo='image' and exists(select 1 from jsonb_array_elements(p_uploads) x where x->>'columnId'=required_column.id::text))
        or (required_column.tipo<>'image' and values_to_write ? required_column.id::text)
      )) then raise exception 'FORM:O formulario foi atualizado. Reabra o link antes de enviar.'; end if;

  perform set_config('atlas.v2_automation_internal_create','1',true);
  perform set_config('atlas.v2_automation_atomic_write','1',true);
  if f.submission_mode='create' or creating_managed then
    perform pg_advisory_xact_lock(hashtextextended('atlas:form:group:'||f.group_id::text,0));
    insert into public.atlas_v2_items(id,board_id,group_id,parent_item_id,nome,ordem,criado_por)
      select target_item,f.board_id,f.group_id,parent_item,item_name,coalesce(max(ordem),-1)+1,null
      from public.atlas_v2_items where group_id=f.group_id and parent_item_id is not distinct from parent_item;
    insert into public.atlas_v2_item_values(item_id,column_id,valor,updated_by)
      select target_item,key::uuid,value,null from jsonb_each(values_to_write);
  else
    select coalesce(jsonb_object_agg(v.column_id::text,v.valor),'{}'::jsonb) into old_values_map
    from public.atlas_v2_item_values v where v.item_id=target_item and values_to_write ? v.column_id::text;
    if item_name is not null and item_name is distinct from selected_item.nome then
      update public.atlas_v2_items set nome=item_name,updated_at=now() where id=target_item;
      insert into public.atlas_v2_item_history(board_id,item_id,field_key,before_value,after_value,action_label,changed_by)
        values(f.board_id,target_item,'nome',to_jsonb(selected_item.nome),to_jsonb(item_name),'Formulario publico',null);
    end if;
    insert into public.atlas_v2_item_values(item_id,column_id,valor,updated_by)
      select target_item,key::uuid,value,null from jsonb_each(values_to_write)
      on conflict(item_id,column_id) do update set valor=excluded.valor,updated_by=null,updated_at=now();
    insert into public.atlas_v2_item_history(board_id,item_id,column_id,field_key,before_value,after_value,action_label,changed_by)
      select f.board_id,target_item,key::uuid,key,old_values_map->key,value,'Formulario publico',null
      from jsonb_each(values_to_write)
      where old_values_map->key is distinct from value;
  end if;

  insert into public.atlas_v2_attachments(
    id,item_id,column_id,storage_connection_id,file_id,folder_id,nome,mime_type,tamanho,view_url,thumbnail_url,ordem,criado_por
  )
  select (value->>'attachmentId')::uuid,target_item,(value->>'columnId')::uuid,null,
    'form-image:'||(value->>'accessToken'),'public-forms',value->>'name',value->>'mimeType',(value->>'size')::bigint,
    value->>'viewUrl',value->>'viewUrl',
    coalesce((select max(a.ordem)+1 from public.atlas_v2_attachments a
      where a.item_id=target_item and a.column_id=(value->>'columnId')::uuid),0)+(ordinality-1)::integer,null
  from jsonb_array_elements(p_uploads) with ordinality;
  insert into public.atlas_v2_form_images(attachment_id,storage_path,access_token)
  select (value->>'attachmentId')::uuid,value->>'storagePath',value->>'accessToken'
  from jsonb_array_elements(p_uploads);
  insert into public.atlas_v2_form_submissions(id,form_id,request_id,item_id,answers)
    values(receipt,f.id,p_request_id,target_item,p_answers);
  insert into public.atlas_v2_item_history(board_id,item_id,field_key,after_value,action_label,changed_by)
    values(f.board_id,target_item,'__form__',jsonb_build_object(
      'formId',f.id,'title',f.title,'mode',f.submission_mode,'images',jsonb_array_length(p_uploads)
    ),case when f.submission_mode='existing' or editing_managed
      then 'Preenchimento de formulario publico' else 'Resposta de formulario publico' end,null);
  perform set_config('atlas.v2_automation_internal_create',old_create,true);
  perform set_config('atlas.v2_automation_atomic_write',old_atomic,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',f.published_by,'role','authenticated')::text,true);
  perform set_config('request.jwt.claim.sub',f.published_by::text,true);
  -- 011: desde a 002 as permissoes leem atlas.user_id (atlas_current_user_id),
  -- nao mais os claims. Sem isto as automacoes rodavam sem usuario.
  perform set_config('atlas.user_id',f.published_by::text,true);
  if f.submission_mode='create' or creating_managed then
    automation_result:=public.atlas_v2_run_automations(f.board_id,target_item,'item_created',jsonb_build_object(
      'source','public_form','formId',f.id,'newGroupId',f.group_id
    ));
  else
    for changed in select key,value from jsonb_each(values_to_write) loop
      if old_values_map->(changed.key) is distinct from changed.value then
        automation_result:=public.atlas_v2_run_automations(f.board_id,target_item,'field_changed',jsonb_build_object(
          'source','public_form','formId',f.id,'columnId',changed.key,
          'oldValue',old_values_map->(changed.key),'newValue',changed.value
        ));
      end if;
    end loop;
  end if;
  perform set_config('request.jwt.claims',old_claims,true);
  perform set_config('request.jwt.claim.sub',old_sub,true);
  perform set_config('atlas.user_id',old_user,true);
  return jsonb_build_object('success',true,'receipt',receipt,'message',f.success_message,
    'images',jsonb_array_length(p_uploads));
end;
$$;

-- Assinaturas e acessos como na 2.5.6.2 (create or replace preserva a ACL;
-- a secao 7 tira atlas_app_user).

-- =============================================================================
-- 6. Cadastro nao se declara confirmado
-- =============================================================================
-- A 003 gravava email_confirmed_at = now() sem nenhuma verificacao. O login
-- da API nao depende desta coluna (o portao e o status do perfil, liberado por
-- um administrador), entao NULL nao bloqueia ninguem; so deixa de afirmar uma
-- confirmacao que nao aconteceu. A API passa a preencher a coluna quando a
-- pessoa prova o endereco (codigo de recuperacao ou de troca de e-mail).
create or replace function public.atlas_api_create_pending_account(
  p_email text,
  p_password_hash text,
  p_name text
)
returns table (
  id uuid,
  email text,
  email_confirmed_at timestamptz,
  status text,
  created_at timestamptz,
  nome text
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  created_account public.atlas_accounts%rowtype;
begin
  insert into public.atlas_accounts (email, password_hash, email_confirmed_at, status)
  values (lower(p_email), p_password_hash, null, 'pending')
  returning * into created_account;

  insert into public.atlas_profiles (id, email, nome, role, status, created_at, updated_at)
  values (created_account.id, created_account.email, p_name, 'visitante', 'pendente', now(), now());

  return query select created_account.id, created_account.email,
    created_account.email_confirmed_at, created_account.status,
    created_account.created_at, p_name;
end
$$;

revoke all on function public.atlas_api_create_pending_account(text, text, text) from public, atlas_app_user;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.atlas_api_create_pending_account(text, text, text) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function public.atlas_api_create_pending_account(text, text, text) from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'atlas_api') then
    execute 'grant execute on function public.atlas_api_create_pending_account(text, text, text) to atlas_api';
  end if;
end $$;

-- =============================================================================
-- 7. Objetos de servico deixam de valer para atlas_app_user
-- =============================================================================
-- A 002 concedeu tudo do schema public a atlas_app_user, desfazendo o
-- "somente service_role" das funcoes do formulario publico e da limpeza de
-- imagens, e expondo atlas_v2_backup_options_v243 (sem RLS).
--
-- Quem chama cada uma (conferido no codigo):
--   * server-forms/server.cjs, com a URL ATLAS_FORMS_DATABASE_URL, SEM
--     "set role": public_form_definition, submit_public_form,
--     public_form_image_metadata, public_form_submission_status,
--     form_image_cleanup_candidates, finalize_form_image_cleanup.
--   * server/atlas-api: so as RPCs de ALLOWED_RPCS (src/data.cjs), sempre
--     sob "set local role atlas_app_user". Nenhuma das acima esta la;
--     atlas_v2_delete_form_images esta e CONTINUA concedida.
--   * Nenhum codigo le atlas_v2_form_images ou o backup direto: as funcoes
--     acima sao SECURITY DEFINER.
--
-- O papel de login do servico de formularios (ATLAS_FORMS_DATABASE_URL) nao
-- esta no repositorio. Qualquer papel de LOGIN que herde de atlas_app_user
-- (direta ou indiretamente, ex.: atlas_api) so executava estas funcoes POR
-- HERANCA; tirar de atlas_app_user o deixaria sem elas. Por isso cada um
-- desses papeis recebe a concessao DIRETAMENTE (alem de service_role e
-- atlas_api, se existirem), e so depois atlas_app_user perde a sua. A API nunca
-- as chama sem "set role", e sob atlas_app_user a concessao direta nao vale.
-- Papel de login criado DEPOIS desta migracao precisa de
--   grant execute on function <funcao> to <papel>;
-- (lista acima) se for usado pelo servico de formularios.
do $$
declare
  v_alvo text;
  v_papel text;
  v_papeis text[];
begin
  with recursive membros(roleid) as (
    select m.member from pg_auth_members m
     where m.roleid = (select oid from pg_roles where rolname = 'atlas_app_user')
    union
    select m.member from pg_auth_members m join membros on m.roleid = membros.roleid
  )
  select coalesce(array_agg(distinct r.rolname order by r.rolname), array[]::text[]) into v_papeis
    from pg_roles r
   where (r.oid in (select roleid from membros) and r.rolcanlogin)
      or r.rolname in ('service_role', 'atlas_api');
  raise notice 'funcoes de formulario concedidas diretamente a: %', array_to_string(v_papeis, ', ');

  foreach v_alvo in array array[
    'public.atlas_v2_public_form_definition(text)',
    'public.atlas_v2_submit_public_form(text,uuid,jsonb,jsonb)',
    'public.atlas_v2_submit_public_form(text,uuid,jsonb)',
    'public.atlas_v2_public_form_image_metadata(text)',
    'public.atlas_v2_public_form_submission_status(text,uuid)',
    'public.atlas_v2_form_image_cleanup_candidates(integer)',
    'public.atlas_v2_finalize_form_image_cleanup(uuid[])'
  ] loop
    if to_regprocedure(v_alvo) is null then
      raise notice 'funcao % nao existe - pulando.', v_alvo;
      continue;
    end if;
    foreach v_papel in array v_papeis loop
      execute format('grant execute on function %s to %I', v_alvo, v_papel);
    end loop;
    execute format('revoke all on function %s from public, atlas_app_user', v_alvo);
  end loop;

  foreach v_alvo in array array['public.atlas_v2_form_images', 'public.atlas_v2_backup_options_v243'] loop
    if to_regclass(v_alvo) is null then
      raise notice 'tabela % nao existe - pulando.', v_alvo;
      continue;
    end if;
    execute format('revoke all on table %s from public, atlas_app_user', v_alvo);
    foreach v_papel in array array['anon', 'authenticated'] loop
      if exists (select 1 from pg_roles where rolname = v_papel) then
        execute format('revoke all on table %s from %I', v_alvo, v_papel);
      end if;
    end loop;
  end loop;
end $$;

-- Copia de seguranca de 2.4.3 sem RLS: mesmo sem concessao, fica trancada.
do $$
begin
  if to_regclass('public.atlas_v2_backup_options_v243') is not null then
    execute 'alter table public.atlas_v2_backup_options_v243 enable row level security';
  end if;
end $$;

-- =============================================================================
-- 9. Conversa privada: participantes imutaveis
-- =============================================================================
-- A policy de UPDATE deixava o participante trocar user_low/user_high (e com
-- isso entrar em conversa alheia ou tirar o outro). Policy nao filtra coluna;
-- gatilho filtra. Cada participante tambem so move o PROPRIO marcador de
-- leitura.
create or replace function public.atlas_direct_conversations_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := public.atlas_current_user_id();
begin
  if new.id is distinct from old.id
     or new.user_low is distinct from old.user_low
     or new.user_high is distinct from old.user_high
     or new.created_at is distinct from old.created_at then
    raise exception 'Os participantes da conversa nao podem ser alterados.' using errcode = '42501';
  end if;
  if v_uid is not null then
    if v_uid = old.user_low and new.read_high is distinct from old.read_high then
      raise exception 'Somente o proprio participante marca a leitura dele.' using errcode = '42501';
    end if;
    if v_uid = old.user_high and new.read_low is distinct from old.read_low then
      raise exception 'Somente o proprio participante marca a leitura dele.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.atlas_direct_conversations_guard() from public;

drop trigger if exists atlas_direct_conversations_guard_tg on public.atlas_direct_conversations;
create trigger atlas_direct_conversations_guard_tg
  before update on public.atlas_direct_conversations
  for each row execute function public.atlas_direct_conversations_guard();

-- =============================================================================
-- 12. Regra de acesso por setor/coluna/elemento aceita pelo banco
-- =============================================================================
-- A criacao original da tabela deixou a CHECK automatica
-- atlas_v2_access_rules_single_scope_check (exatamente uma de area/modulo/
-- quadro). A ATLAS_V2_3_0_ACESSO_POR_OBRA.sql criou a regra nova
-- atlas_v2_access_rules_single_scope (exatamente uma das seis) mas so removeu
-- a antiga se ela usasse num_nonnulls, o que nao era o caso: em producao as
-- duas coexistem e toda regra por setor, coluna ou elemento e recusada.
-- So sai a antiga se a nova estiver no lugar (senao a tabela ficaria sem
-- restricao de escopo).
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.atlas_v2_access_rules'::regclass
      and conname = 'atlas_v2_access_rules_single_scope'
      and pg_get_constraintdef(oid) ilike '%num_nonnulls%item_id%'
  ) then
    raise exception 'atlas_v2_access_rules_single_scope ausente: aplique ATLAS_V2_3_0_ACESSO_POR_OBRA.sql antes.';
  end if;
end $$;

alter table public.atlas_v2_access_rules
  drop constraint if exists atlas_v2_access_rules_single_scope_check;

-- =============================================================================
-- 13. Raiz da conexao confirmada pelo banco para o servico de arquivos
-- =============================================================================
-- O servico de arquivos gravava e conferia a "raiz do setor" a partir do
-- rootFolderId que o NAVEGADOR mandava. Agora a API devolve, junto com a
-- autorizacao, a pasta registrada na conexao - e so quando a mesma
-- atlas_v2_can_storage_action ja liberou a acao. Nada novo e decidido aqui.
create or replace function public.atlas_v2_storage_connection_root(
  p_board_id uuid default null, p_connection_id uuid default null, p_action text default 'upload'
) returns text language plpgsql stable security definer
set search_path = public, pg_temp as $$
begin
  if p_connection_id is null
     or not coalesce(public.atlas_v2_can_storage_action(p_board_id, p_connection_id, p_action), false) then
    return null;
  end if;
  return (select nullif(c.folder_id, '') from public.atlas_v2_storage_connections c where c.id = p_connection_id);
end $$;

revoke all on function public.atlas_v2_storage_connection_root(uuid,uuid,text) from public;
grant execute on function public.atlas_v2_storage_connection_root(uuid,uuid,text) to atlas_app_user;

-- =============================================================================
-- 11. Conferencias: se algo nao ficou como deveria, a transacao inteira cai
-- =============================================================================
do $$
declare
  v_sobrou text;
begin
  -- 12: so a regra de escopo das seis colunas.
  if not exists (select 1 from pg_constraint
                 where conrelid = 'public.atlas_v2_access_rules'::regclass
                   and conname = 'atlas_v2_access_rules_single_scope')
     or exists (select 1 from pg_constraint
                where conrelid = 'public.atlas_v2_access_rules'::regclass
                  and conname = 'atlas_v2_access_rules_single_scope_check') then
    raise exception 'Escopo de atlas_v2_access_rules ainda recusa setor/coluna/elemento.';
  end if;

  -- 1a: nenhuma funcao de permissao devolve true incondicional a quem ve tudo.
  select string_agg(p.proname, ', ') into v_sobrou
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname in ('atlas_v2_can_board','atlas_v2_can_column','atlas_v2_can_item_scope',
                      'atlas_v2_can_edit_board','atlas_v2_can_manage_board','atlas_v2_can_view_board',
                      'atlas_v2_can_group','atlas_v2_can_module','atlas_v2_can_workspace')
    and p.prosrc ~* 'atlas_v2_is_admin\(\)[[:space:]]*THEN[[:space:]]*RETURN[[:space:]]*true';
  if v_sobrou is not null then
    raise exception 'Ainda ha atalho de admin com poder total em: %', v_sobrou;
  end if;

  -- 1b: funcoes de escrita sem is_admin.
  select string_agg(p.oid::regprocedure::text, ', ') into v_sobrou
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname in ('atlas_v2_restore_deleted_change','atlas_v2_guard_status_change',
                      'atlas_v2_stage_trash_entries','atlas_v2_filter_storage_files',
                      'atlas_v2_can_storage_action')
    and p.prosrc ~ 'atlas_v2_is_admin\(\)';
  if v_sobrou is not null then
    raise exception 'Funcao de escrita ainda aceita quem so ve tudo: %', v_sobrou;
  end if;

  -- 1c: policies de escrita sem is_admin.
  select string_agg(pol.polname, ', ') into v_sobrou
  from pg_policy pol
  where pol.polname in ('atlas_v2_access_rules_write','atlas_v2_storage_connections_admin',
                        'atlas_v2_integrations_admin','atlas_v2_storage_health_admin',
                        'atlas_v2_automation_schedule_runs_manage','atlas_v2_trash_delete',
                        'atlas_v2_workspaces_insert','atlas_v2_item_messages_delete',
                        'atlas_v2_notifications_delete','atlas_v2_notifications_update',
                        'atlas_v2_field_templates_write','atlas_v2_templates_write',
                        'atlas_v2_activity_insert')
    and (coalesce(pg_get_expr(pol.polqual, pol.polrelid), '') ~ 'atlas_v2_is_admin\(\)'
      or coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '') ~ 'atlas_v2_is_admin\(\)');
  if v_sobrou is not null then
    raise exception 'Policy de escrita ainda aceita quem so ve tudo: %', v_sobrou;
  end if;

  -- 2: o feed passa pelo filtro por linha.
  if pg_get_functiondef('public.atlas_v2_get_changes_since(bigint,integer)'::regprocedure)
     !~ 'atlas_v2_change_row_visible' then
    raise exception 'atlas_v2_get_changes_since nao filtra por linha.';
  end if;

  -- 3 e 10: formulario com contexto do publicador.
  if pg_get_functiondef('public.atlas_v2_submit_public_form(text,uuid,jsonb,jsonb)'::regprocedure)
     !~ 'set_config\(''atlas\.user_id'',f\.published_by'
     or pg_get_functiondef('public.atlas_v2_submit_public_form(text,uuid,jsonb,jsonb)'::regprocedure)
     !~ 'publisher_can_item'
     or pg_get_functiondef('public.atlas_v2_public_form_definition(text)'::regprocedure)
     !~ 'atlas_v2_can_item_scope' then
    raise exception 'Formulario publico sem o contexto do publicador.';
  end if;

  -- 7: atlas_app_user nao executa nem le objetos de servico.
  if has_function_privilege('atlas_app_user', 'public.atlas_v2_submit_public_form(text,uuid,jsonb,jsonb)', 'execute')
     or has_function_privilege('atlas_app_user', 'public.atlas_v2_public_form_definition(text)', 'execute')
     or has_function_privilege('atlas_app_user', 'public.atlas_api_create_pending_account(text,text,text)', 'execute')
     or has_table_privilege('atlas_app_user', 'public.atlas_v2_form_images', 'select')
     or (to_regclass('public.atlas_v2_backup_options_v243') is not null
         and has_table_privilege('atlas_app_user', 'public.atlas_v2_backup_options_v243', 'select')) then
    raise exception 'atlas_app_user ainda alcanca objeto de servico.';
  end if;
  if not has_function_privilege('atlas_app_user', 'public.atlas_v2_delete_form_images(uuid[])', 'execute') then
    raise exception 'atlas_app_user perdeu atlas_v2_delete_form_images, usada pela API.';
  end if;

  -- 13: raiz da conexao disponivel so pelo caminho autorizado.
  if to_regprocedure('public.atlas_v2_storage_connection_root(uuid,uuid,text)') is null
     or pg_get_functiondef('public.atlas_v2_storage_connection_root(uuid,uuid,text)'::regprocedure)
        !~ 'atlas_v2_can_storage_action' then
    raise exception 'atlas_v2_storage_connection_root ausente ou sem autorizacao.';
  end if;

  -- 9: gatilho no lugar.
  if not exists (select 1 from pg_trigger where tgname = 'atlas_direct_conversations_guard_tg'
                 and tgrelid = 'public.atlas_direct_conversations'::regclass) then
    raise exception 'Gatilho de conversa privada ausente.';
  end if;
end $$;

insert into public.atlas_v2_schema_migrations (filename, environment, sha256, notes)
values (
  '011_correcoes_revisao_2026_12.sql',
  coalesce(nullif(current_setting('atlas.environment', true), ''), 'desconhecido'),
  null,
  'Revisao 2026-12: visao sem poder em grupo/modulo/area e na escrita; feed filtrado por coluna/elemento; formulario com contexto e regras do publicador; perfil sem e-mail vazio; cadastro sem confirmacao ficticia; objetos de servico fora de atlas_app_user; participantes de conversa imutaveis; regra de acesso por setor/coluna/elemento aceita; raiz da conexao confirmada pelo banco.'
)
on conflict (filename, environment) do update
  set applied_at = now(), notes = excluded.notes;

commit;

-- =============================================================================
-- DESFAZER
-- =============================================================================
-- Funcoes: reaplicar a versao anterior (ATLAS_V2_5_6_2_FORMULARIOS_ELEMENTOS.sql
-- para o formulario; BASELINE_PRODUCAO.sql + 002 para get_changes_since;
-- ATLAS_V2_5_0_PAPEIS.sql + 002 para atlas_sync_current_profile; 003 para o
-- cadastro). Policies: alter policy ... trocando atlas_v2_is_root() de volta
-- por atlas_v2_is_admin() e drop policy das irmas *_visao. Gatilho:
--   drop trigger atlas_direct_conversations_guard_tg on public.atlas_direct_conversations;
-- Privilegios: grant execute ... to atlas_app_user (nao recomendado).
