-- Conferencias funcionais da 011_correcoes_revisao_2026_12.sql.
-- Roda num banco descartavel ja com BASELINE + migracoes + 011 aplicadas
-- (ver tests/correcoes-v257-database.cjs). Tudo dentro de uma transacao
-- desfeita no fim; qualquer falha interrompe com a mensagem da conferencia.
begin;

-- Usuarios: root ja existe na montagem do teste (a1). Visitante que ve tudo
-- (v), gestor sem ver tudo (g).
insert into public.atlas_accounts(id,email,password_hash,status) values
  ('00000000-0000-0000-0000-0000000000b1','visao@example.test','x','active'),
  ('00000000-0000-0000-0000-0000000000b2','gestor@example.test','x','active');
insert into public.atlas_profiles(id,email,nome,role,status,ve_todos_os_quadros) values
  ('00000000-0000-0000-0000-0000000000b1','visao@example.test','Visao','visitante','ativo',true),
  ('00000000-0000-0000-0000-0000000000b2','gestor@example.test','Gestor','gestor','ativo',false);

insert into public.atlas_v2_workspaces(id,nome,tipo_acesso,criado_por) values
  ('10000000-0000-0000-0000-000000000001','Area','private','00000000-0000-0000-0000-0000000000b2');
insert into public.atlas_v2_modules(id,workspace_id,nome) values
  ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','Modulo');
insert into public.atlas_v2_boards(id,module_id,nome,tipo_acesso,criado_por) values
  ('30000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','Quadro','private','00000000-0000-0000-0000-0000000000b2');
insert into public.atlas_v2_groups(id,board_id,nome) values
  ('40000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001','Setor');
insert into public.atlas_v2_columns(id,board_id,nome,tipo) values
  ('50000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001','Aberta','text'),
  ('50000000-0000-0000-0000-000000000002','30000000-0000-0000-0000-000000000001','Sigilosa','text');
insert into public.atlas_v2_items(id,board_id,group_id,nome,ordem) values
  ('60000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000001','Liberado',0),
  ('60000000-0000-0000-0000-000000000002','30000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000001','Restrito',1);
-- 12: a BASELINE (producao) traz atlas_v2_access_rules_single_scope_check,
-- que so aceitava area/modulo/quadro; a 011 a remove. Regras por setor,
-- coluna e elemento precisam entrar sem nenhum ajuste aqui.
insert into public.atlas_v2_access_rules(user_id,group_id,nivel) values
  ('00000000-0000-0000-0000-0000000000b1','40000000-0000-0000-0000-000000000001','viewer');
do $$
begin
  begin
    insert into public.atlas_v2_access_rules(user_id,board_id,item_id,nivel) values
      ('00000000-0000-0000-0000-0000000000b1','30000000-0000-0000-0000-000000000001',
       '60000000-0000-0000-0000-000000000001','viewer');
    raise exception 'FALHA 12: regra com dois escopos aceita';
  exception when check_violation then null;
  end;
end $$;
insert into public.atlas_v2_access_rules(user_id,column_id,nivel) values
  ('00000000-0000-0000-0000-0000000000b2','50000000-0000-0000-0000-000000000002','blocked');
insert into public.atlas_v2_access_rules(user_id,item_id,nivel) values
  ('00000000-0000-0000-0000-0000000000b2','60000000-0000-0000-0000-000000000002','blocked');

-- ---------------------------------------------------------------------------
-- 1. Visao sem poder em setor, modulo e area; Root continua podendo tudo.
-- ---------------------------------------------------------------------------
select set_config('atlas.user_id','00000000-0000-0000-0000-0000000000b1',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}',true);
do $$
begin
  if not public.atlas_v2_can_group('40000000-0000-0000-0000-000000000001','view') then raise exception 'FALHA 1: visao perdeu leitura do setor'; end if;
  if public.atlas_v2_can_group('40000000-0000-0000-0000-000000000001','edit') then raise exception 'FALHA 1: visao edita setor'; end if;
  if not public.atlas_v2_can_module('20000000-0000-0000-0000-000000000001','view') then raise exception 'FALHA 1: visao perdeu leitura do modulo'; end if;
  if public.atlas_v2_can_module('20000000-0000-0000-0000-000000000001','configure') then raise exception 'FALHA 1: visao configura modulo'; end if;
  if public.atlas_v2_can_workspace('10000000-0000-0000-0000-000000000001','delete') then raise exception 'FALHA 1: visao exclui area'; end if;
  if public.atlas_v2_can_storage_action('30000000-0000-0000-0000-000000000001',null,'configure') then raise exception 'FALHA 1: visao configura armazenamento'; end if;
end $$;

savepoint s_ws;
set local role atlas_app_user;
do $$
begin
  begin
    insert into public.atlas_v2_workspaces(nome,criado_por) values('Intrusa','00000000-0000-0000-0000-0000000000b1');
    raise exception 'FALHA 1: visao criou area';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.atlas_v2_restore_deleted_change(1);
    raise exception 'FALHA 1: visao restaurou exclusao';
  exception when insufficient_privilege then null;
  end;
  -- Leitura de quem ve tudo continua: a policy irma devolve as integracoes.
  if not exists (select 1 from pg_policies where policyname = 'atlas_v2_integrations_admin_visao') then
    raise exception 'FALHA 1: leitura das integracoes nao foi preservada';
  end if;
end $$;
reset role;
rollback to savepoint s_ws;

select set_config('atlas.user_id','00000000-0000-0000-0000-0000000000a1',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}',true);
do $$
begin
  if not public.atlas_v2_can_workspace('10000000-0000-0000-0000-000000000001','delete') then raise exception 'FALHA 1: Root perdeu poder na area'; end if;
  if not public.atlas_v2_can_group('40000000-0000-0000-0000-000000000001','edit') then raise exception 'FALHA 1: Root perdeu poder no setor'; end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Feed filtra coluna e elemento.
-- ---------------------------------------------------------------------------
create temp table feed_cursor as select coalesce(max(id),0) as id from public.atlas_v2_change_log;
insert into public.atlas_v2_item_values(item_id,column_id,valor) values
  ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000001','"visivel"'),
  ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000002','"segredo-coluna"'),
  ('60000000-0000-0000-0000-000000000002','50000000-0000-0000-0000-000000000001','"segredo-item"');
update public.atlas_v2_items set nome='Restrito renomeado' where id='60000000-0000-0000-0000-000000000002';

select set_config('atlas.user_id','00000000-0000-0000-0000-0000000000b2',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-0000000000b2","role":"authenticated"}',true);
do $$
declare v jsonb; v_text text;
begin
  v := public.atlas_v2_get_changes_since((select id from feed_cursor), 500);
  v_text := v::text;
  if v_text not like '%visivel%' then raise exception 'FALHA 2: valor permitido nao chegou: %', v_text; end if;
  if v_text like '%segredo-coluna%' then raise exception 'FALHA 2: coluna bloqueada vazou'; end if;
  if v_text like '%segredo-item%' then raise exception 'FALHA 2: valor de elemento bloqueado vazou'; end if;
  if v_text like '%Restrito renomeado%' then raise exception 'FALHA 2: elemento bloqueado vazou'; end if;
  if (v->>'cursor')::bigint < (select max(id) from public.atlas_v2_change_log) then
    raise exception 'FALHA 2: cursor nao avancou sobre linhas filtradas';
  end if;
end $$;

-- 2b. Coluna apagada: o DELETE em cascata dos valores chega a quem ve o
--     quadro (mesmo com a coluna bloqueada antes), sem o conteudo antigo.
select set_config('atlas.user_id','00000000-0000-0000-0000-0000000000a1',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}',true);
truncate feed_cursor;
insert into feed_cursor select coalesce(max(id),0) from public.atlas_v2_change_log;
delete from public.atlas_v2_columns where id = '50000000-0000-0000-0000-000000000002';
select set_config('atlas.user_id','00000000-0000-0000-0000-0000000000b2',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-0000000000b2","role":"authenticated"}',true);
do $$
declare v jsonb; v_entry jsonb;
begin
  v := public.atlas_v2_get_changes_since((select id from feed_cursor), 500);
  select e into v_entry from jsonb_array_elements(v->'changes') e
   where e->>'table' = 'atlas_v2_item_values' and e->>'eventType' = 'DELETE'
     and e->'old'->>'column_id' = '50000000-0000-0000-0000-000000000002';
  if v_entry is null then raise exception 'FALHA 2b: DELETE do valor da coluna apagada nao chegou: %', v; end if;
  if v::text like '%segredo-coluna%' then raise exception 'FALHA 2b: conteudo da coluna apagada vazou'; end if;
end $$;

-- ---------------------------------------------------------------------------
-- 5. Sincronizar perfil nao apaga o e-mail (Root passa pelo gatilho).
-- ---------------------------------------------------------------------------
select set_config('atlas.user_id','00000000-0000-0000-0000-0000000000a1',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}',true);
do $$
declare r public.atlas_profiles;
begin
  r := public.atlas_sync_current_profile();
  if coalesce(r.email,'') <> 'root@example.test' then raise exception 'FALHA 5: e-mail do Root virou "%"', r.email; end if;
end $$;

-- ---------------------------------------------------------------------------
-- 6. Cadastro nasce sem confirmacao ficticia.
-- ---------------------------------------------------------------------------
select set_config('atlas.user_id','',true);
do $$
declare v_confirmed timestamptz;
begin
  select email_confirmed_at into v_confirmed
  from public.atlas_api_create_pending_account('novo@example.test','hash','Novo');
  if v_confirmed is not null then raise exception 'FALHA 6: cadastro nasceu confirmado'; end if;
end $$;

-- ---------------------------------------------------------------------------
-- 7. atlas_app_user nao alcanca objetos de servico; a API mantem o seu.
-- ---------------------------------------------------------------------------
do $$
begin
  if has_function_privilege('atlas_app_user','public.atlas_v2_submit_public_form(text,uuid,jsonb,jsonb)','execute')
     or has_function_privilege('atlas_app_user','public.atlas_v2_form_image_cleanup_candidates(integer)','execute')
     or has_table_privilege('atlas_app_user','public.atlas_v2_backup_options_v243','select') then
    raise exception 'FALHA 7: atlas_app_user ainda alcanca objeto de servico';
  end if;
  if not has_function_privilege('atlas_app_user','public.atlas_v2_save_public_form(uuid,uuid,jsonb)','execute') then
    raise exception 'FALHA 7: atlas_app_user perdeu RPC legitima';
  end if;
  if not has_function_privilege('service_role','public.atlas_v2_submit_public_form(text,uuid,jsonb,jsonb)','execute') then
    raise exception 'FALHA 7: service_role perdeu o formulario';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 3 e 10. Formulario: regras por elemento e usuario das automacoes.
-- ---------------------------------------------------------------------------
create temp table automation_calls(user_id text, event text);
create or replace function public.atlas_v2_run_automations(target_board uuid, target_item uuid, event_name text,
  event_payload jsonb default '{}'::jsonb, only_automation uuid default null::uuid) returns jsonb
language plpgsql as $$
begin
  insert into automation_calls values (current_setting('atlas.user_id', true), event_name);
  return '{}'::jsonb;
end $$;

select set_config('atlas.user_id','00000000-0000-0000-0000-0000000000b2',true);
select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-0000000000b2","role":"authenticated"}',true);
create temp table form_token as
select (public.atlas_v2_save_public_form('30000000-0000-0000-0000-000000000001', null, jsonb_build_object(
  'title','Atualizacao','groupId','40000000-0000-0000-0000-000000000001','active',true,'submissionMode','existing',
  'fields',jsonb_build_array(jsonb_build_object('columnId','50000000-0000-0000-0000-000000000001','label','Aberta'))
)))->>'token' as token;

-- O servico de formularios chama sem usuario.
select set_config('atlas.user_id','',true);
select set_config('request.jwt.claims','',true);
do $$
declare v jsonb; v_token text := (select token from form_token);
begin
  v := public.atlas_v2_public_form_definition(v_token);
  if v->'targets' @> '[{"id":"60000000-0000-0000-0000-000000000002"}]' then
    raise exception 'FALHA 10: definicao lista elemento bloqueado ao publicador';
  end if;
  if not v->'targets' @> '[{"id":"60000000-0000-0000-0000-000000000001"}]' then
    raise exception 'FALHA 10: definicao perdeu elemento permitido';
  end if;
  begin
    perform public.atlas_v2_submit_public_form(v_token, gen_random_uuid(),
      '{"__target__":"60000000-0000-0000-0000-000000000002","50000000-0000-0000-0000-000000000001":"x"}'::jsonb, '[]'::jsonb);
    raise exception 'FALHA 10: envio alterou elemento bloqueado';
  exception when others then
    if sqlerrm not like 'FORM:O registro escolhido%' then raise; end if;
  end;
  perform public.atlas_v2_submit_public_form(v_token, gen_random_uuid(),
    '{"__target__":"60000000-0000-0000-0000-000000000001","50000000-0000-0000-0000-000000000001":"novo"}'::jsonb, '[]'::jsonb);
  if not exists (select 1 from automation_calls where user_id = '00000000-0000-0000-0000-0000000000b2') then
    raise exception 'FALHA 3: automacao rodou sem o publicador: %', (select string_agg(coalesce(user_id,'<null>'),',') from automation_calls);
  end if;
  if coalesce(current_setting('atlas.user_id', true), '') <> '' then
    raise exception 'FALHA 3: contexto do publicador nao foi restaurado';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 9. Participantes de conversa privada sao imutaveis.
-- ---------------------------------------------------------------------------
insert into public.atlas_accounts(id,email,password_hash,status) values
  ('00000000-0000-0000-0000-0000000000c1','intruso@example.test','x','active');
insert into public.atlas_direct_conversations(id,user_low,user_high) values
  ('70000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000b2');
select set_config('atlas.user_id','00000000-0000-0000-0000-0000000000b1',true);
savepoint s_dm;
set local role atlas_app_user;
do $$
begin
  update public.atlas_direct_conversations set read_low = 5 where id='70000000-0000-0000-0000-000000000001';
  begin
    update public.atlas_direct_conversations set user_high='00000000-0000-0000-0000-0000000000c1'
    where id='70000000-0000-0000-0000-000000000001';
    raise exception 'FALHA 9: participante trocado';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.atlas_direct_conversations set read_high = 99 where id='70000000-0000-0000-0000-000000000001';
    raise exception 'FALHA 9: marcou leitura do outro';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
rollback to savepoint s_dm;

-- ---------------------------------------------------------------------------
-- 13. Raiz da conexao so sai para quem a acao foi liberada.
-- ---------------------------------------------------------------------------
select set_config('atlas.user_id','00000000-0000-0000-0000-0000000000a1',true);
savepoint s_raiz;
set local role atlas_app_user;
do $$
declare v_conexao uuid;
begin
  select id into v_conexao from public.atlas_v2_storage_connections where centralizado;
  if v_conexao is null then raise exception 'FALHA 13: montagem sem conexao central'; end if;
  if public.atlas_v2_storage_connection_root('30000000-0000-0000-0000-000000000001', v_conexao, 'upload') is distinct from 'x' then
    raise exception 'FALHA 13: Root nao recebeu a raiz da conexao central';
  end if;
  if public.atlas_v2_storage_connection_root('30000000-0000-0000-0000-000000000001', gen_random_uuid(), 'upload') is not null then
    raise exception 'FALHA 13: conexao inexistente devolveu raiz';
  end if;
  perform set_config('atlas.user_id','00000000-0000-0000-0000-0000000000b1',true);
  if public.atlas_v2_storage_connection_root('30000000-0000-0000-0000-000000000001', v_conexao, 'upload') is not null then
    raise exception 'FALHA 13: visao sem edicao recebeu raiz para envio';
  end if;
end $$;
reset role;
rollback to savepoint s_raiz;

-- ---------------------------------------------------------------------------
-- 7b. Papel de login herdeiro de atlas_app_user (servico de formularios)
--     recebe as funcoes diretamente; atlas_app_user nao.
-- ---------------------------------------------------------------------------
do $$
begin
  if not has_function_privilege('atlas_forms_login', 'public.atlas_v2_submit_public_form(text,uuid,jsonb,jsonb)', 'execute') then
    raise exception 'FALHA 7b: login herdeiro de atlas_app_user perdeu o envio do formulario';
  end if;
  if not exists (select 1 from information_schema.routine_privileges
                 where grantee = 'atlas_forms_login' and routine_name = 'atlas_v2_public_form_definition') then
    raise exception 'FALHA 7b: concessao nao foi direta';
  end if;
  if has_function_privilege('atlas_app_user', 'public.atlas_v2_public_form_definition(text)', 'execute') then
    raise exception 'FALHA 7b: atlas_app_user ainda executa a definicao do formulario';
  end if;
end $$;

select 'CONFERENCIAS 011 OK' as resultado;
rollback;
