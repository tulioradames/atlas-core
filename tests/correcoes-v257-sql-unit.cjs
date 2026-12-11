'use strict';
// Revisao de banco 2026-12: conferencias estaticas (sem banco) da 011 e das
// correcoes feitas no proprio 001. O comportamento e provado em
// tests/correcoes-v257-database.cjs.
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (entry) => fs.readFileSync(path.join(root, entry), 'utf8').replace(/\r\n/g, '\n');
let falhas = 0;
function conferir(nome, condicao) {
  if (condicao) console.log(`  ok   ${nome}`);
  else { falhas += 1; console.log(`  FALHA ${nome}`); }
}

const contas = read('server/atlas-api/sql/001_contas_sessoes_atlas.sql');
const copia = contas.match(/insert into public\.atlas_accounts[\s\S]*?\$copy\$/)?.[0] || '';
console.log('\n001: copia de contas');
conferir('reexecutar nao sobrescreve conta ja copiada', /on conflict \(id\) do nothing/.test(copia) && !/do update/.test(copia));
conferir('conflito de e-mail nao e engolido: on conflict so por id', !/on conflict do nothing/.test(contas));
conferir('e-mail repetido interrompe com a lista', /E-mails repetidos impedem copiar contas de auth\.users/.test(contas)
  && contas.indexOf('E-mails repetidos') < contas.indexOf('insert into public.atlas_accounts\n'));
conferir('copia tambem contas sem senha (FKs da 002)', !/where[\s\S]*encrypted_password/.test(copia));
conferir('conta sem senha entra bloqueada', /nullif\(u\.encrypted_password, ''\) is null then 'blocked'/.test(copia));

const sql = read('server/atlas-api/sql/011_correcoes_revisao_2026_12.sql');
console.log('\n011: estrutura');
conferir('uma transacao so', (sql.match(/^begin;$/gm) || []).length === 1 && (sql.match(/^commit;$/gm) || []).length === 1);
conferir('confere pre-requisitos antes de mexer', sql.indexOf('Pre-requisitos') < sql.indexOf('1a.'));
conferir('registra em atlas_v2_schema_migrations', sql.includes("'011_correcoes_revisao_2026_12.sql'"));
conferir('nao usa mais auth.uid() fora de comentario',
  !sql.split('\n').filter((line) => !/^\s*--/.test(line)).join('\n').includes('auth.uid()'));

console.log('\n011: achados');
for (const nome of ['atlas_v2_can_group', 'atlas_v2_can_module', 'atlas_v2_can_workspace']) {
  conferir(`1: ${nome} recebe a visao sem poder`, sql.includes(`'${nome}'`));
}
for (const nome of ['atlas_v2_access_rules_write', 'atlas_v2_storage_connections_admin', 'atlas_v2_integrations_admin',
  'atlas_v2_trash_delete', 'atlas_v2_workspaces_insert', 'atlas_v2_item_messages_delete',
  'atlas_v2_notifications_delete', 'atlas_v2_notifications_update']) {
  conferir(`1: policy ${nome} passa a exigir Root`, sql.includes(`'${nome}'`));
}
for (const alvo of ['atlas_v2_restore_deleted_change(bigint)', 'atlas_v2_guard_status_change()']) {
  conferir(`1: funcao ${alvo} passa a exigir Root`, sql.includes(`'public.${alvo}'`));
}
conferir('1: policies mantem os papeis (alter policy, nao drop/create)', /format\('alter policy %I on public\.%I'/.test(sql));
conferir('2: feed julga cada linha', /atlas_v2_change_row_visible\(w\.table_name, w\.row_new/.test(sql));
conferir('2: valores e anexos respeitam a coluna', /v_id := nullif\(p_row->>'column_id',''\)::uuid;[\s\S]{0,400}atlas_v2_can_column\(v_id, 'view'\)/.test(sql));
conferir('2b: coluna apagada libera o DELETE so para quem ve o quadro, sem o conteudo',
  /not exists \(select 1 from public\.atlas_v2_columns c where c\.id = v_id\)[\s\S]{0,200}atlas_v2_can_view_board\(p_board\)/.test(sql)
  && /jsonb_build_object\('id', j\.row_old->'id', 'item_id', j\.row_old->'item_id',/.test(sql));
conferir('3: automacao do formulario roda com atlas.user_id do publicador',
  /set_config\('atlas\.user_id',f\.published_by::text,true\);\s+if f\.submission_mode/.test(sql));
conferir('3: contexto do servico restaurado', /set_config\('atlas\.user_id',old_user,true\);\s+return jsonb_build_object\('success'/.test(sql));
conferir('5: e-mail vem de atlas_accounts', /FROM public\.atlas_accounts a WHERE a\.id = v_uid/.test(sql));
conferir('5: e-mail vazio nunca sobrescreve', /email = COALESCE\(NULLIF\(EXCLUDED\.email, ''\), public\.atlas_profiles\.email\)/.test(sql));
conferir('6: cadastro nasce com email_confirmed_at nulo', /values \(lower\(p_email\), p_password_hash, null, 'pending'\)/.test(sql));
for (const alvo of ['atlas_v2_public_form_definition(text)', 'atlas_v2_submit_public_form(text,uuid,jsonb,jsonb)',
  'atlas_v2_form_image_cleanup_candidates(integer)', 'atlas_v2_finalize_form_image_cleanup(uuid[])']) {
  conferir(`7: ${alvo} sai de atlas_app_user`, sql.includes(`'public.${alvo}'`));
}
conferir('7: tabelas de servico saem de atlas_app_user',
  sql.includes("'public.atlas_v2_form_images', 'public.atlas_v2_backup_options_v243'"));
conferir('7: logins herdeiros de atlas_app_user recebem as funcoes direto, antes do revoke',
  /pg_auth_members/.test(sql) && /r\.rolcanlogin/.test(sql)
  && sql.indexOf("execute format('grant execute on function %s to %I', v_alvo, v_papel)")
     < sql.indexOf("execute format('revoke all on function %s from public, atlas_app_user', v_alvo)"));
conferir('7: delete_form_images (usada pela API) continua', /perdeu atlas_v2_delete_form_images/.test(sql));
conferir('9: gatilho trava participantes', /new\.user_low is distinct from old\.user_low/.test(sql)
  && /before update on public\.atlas_direct_conversations/.test(sql));
conferir('10: definicao lista so o que o publicador edita', /reachable/.test(sql) && /filter \(where reachable\)/.test(sql));
conferir('10: envio confere elemento e setor do publicador',
  sql.includes("publisher_can_item(f,target_item,'edit')") && sql.includes("publisher_can_item(f,null,'create')"));
conferir('12: remove a CHECK antiga de escopo (so area/modulo/quadro)',
  /alter table public\.atlas_v2_access_rules\s+drop constraint if exists atlas_v2_access_rules_single_scope_check;/.test(sql));
conferir('12: so remove a antiga com a regra das seis colunas no lugar',
  sql.indexOf("conname = 'atlas_v2_access_rules_single_scope'") > -1
  && sql.indexOf("conname = 'atlas_v2_access_rules_single_scope'") < sql.indexOf('drop constraint if exists atlas_v2_access_rules_single_scope_check'));
conferir('12: conferencia final exige single_scope e ausencia de _check',
  /Escopo de atlas_v2_access_rules ainda recusa/.test(sql));
const fixture = read('tests/fixtures/correcoes-v257-sql-checks.sql');
conferir('12: teste de banco nao remove a CHECK por conta propria (prova que a 011 remove)',
  !fixture.split('\n').filter((line) => !/^\s*--/.test(line)).join('\n').includes('single_scope_check'));
conferir('12: teste de banco insere regra por setor, coluna e elemento',
  /access_rules\(user_id,group_id,nivel\)/.test(fixture) && /access_rules\(user_id,column_id,nivel\)/.test(fixture)
  && /access_rules\(user_id,item_id,nivel\)/.test(fixture));
conferir('13: raiz da conexao so sai depois de atlas_v2_can_storage_action',
  /atlas_v2_storage_connection_root[\s\S]{0,400}atlas_v2_can_storage_action\(p_board_id, p_connection_id, p_action\)/.test(sql));
conferir('13: raiz da conexao executavel so por atlas_app_user',
  /revoke all on function public\.atlas_v2_storage_connection_root\(uuid,uuid,text\) from public;/.test(sql)
  && /grant execute on function public\.atlas_v2_storage_connection_root\(uuid,uuid,text\) to atlas_app_user;/.test(sql));
const baseline = read('supabase/BASELINE_PRODUCAO.sql');
conferir('12: BASELINE de producao ainda traz a CHECK antiga (motivo do item 12)',
  baseline.includes('CONSTRAINT atlas_v2_access_rules_single_scope_check'));

console.log('\nDocumentacao');
const leiame = read('supabase/README.md');
const ordem = ['ATLAS_V2_5_0_CADASTRO_CONFIRMADO.sql', '001_contas_sessoes_atlas.sql', '010_sla_notificacoes_unicas.sql',
  'ATLAS_V2_5_4_FORMULARIOS_SUBELEMENTOS.sql', 'ATLAS_V2_5_6_2_FORMULARIOS_ELEMENTOS.sql', '011_correcoes_revisao_2026_12.sql'];
conferir('README lista a ordem completa', ordem.every((nome, i) => leiame.includes(nome)
  && (i === 0 || leiame.indexOf(ordem[i - 1]) < leiame.indexOf(nome))));
const base = read('supabase/BASELINE_PRODUCAO.sql');
conferir('BASELINE avisa que e anterior a 2.5.x e a API', /ANTERIOR A[\s\S]{0,400}ATLAS_V2_5_\*[\s\S]{0,300}server\/atlas-api\/sql/.test(base.slice(0, 1500)));

console.log(`\n${falhas === 0 ? 'TODOS OS TESTES PASSARAM' : `${falhas} FALHA(S)`}`);
process.exit(falhas === 0 ? 0 : 1);
