'use strict';
// Revisao de banco 2026-12 (server/atlas-api/sql/011_correcoes_revisao_2026_12.sql).
//
// Monta um banco descartavel com a CADEIA REAL: BASELINE_PRODUCAO.sql, as
// migracoes posteriores na ordem de supabase/README.md, as 001..010 da API e
// a 011 (duas vezes, para provar que e idempotente). Depois roda as
// conferencias funcionais de tests/fixtures/correcoes-v257-sql-checks.sql,
// que falham contra o banco SEM a 011.
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require(process.env.ATLAS_PGLITE_PATH || '@electric-sql/pglite');

const root = path.resolve(__dirname, '..');
const read = (entry) => fs.readFileSync(path.join(root, entry), 'utf8');

// Somente o que o Supabase fornecia e as migracoes citam. Nada de mock de
// regra de negocio: funcoes, policies e gatilhos vem dos arquivos reais.
const prelude = `
drop schema public cascade;
create role anon; create role authenticated; create role service_role;
create schema auth;
create table auth.users(
  id uuid primary key, email text, encrypted_password text, email_confirmed_at timestamptz,
  confirmation_token text, confirmation_sent_at timestamptz, raw_user_meta_data jsonb,
  created_at timestamptz default now(), updated_at timestamptz default now());
create function auth.uid() returns uuid language sql stable as $$
  select nullif(coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),
    nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub'),'')::uuid $$;
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
create function auth.role() returns text language sql stable as $$ select auth.jwt()->>'role' $$;
grant usage on schema auth to anon, authenticated, service_role;
create schema realtime;
create function realtime.send(payload jsonb, event text, topic text, private boolean default true)
  returns void language sql as $$ select $$;
create schema storage;
create table storage.objects(id uuid default gen_random_uuid(), bucket_id text, name text, owner uuid,
  metadata jsonb, path_tokens text[]);
create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint,
  allowed_mime_types text[]);
create function storage.foldername(name text) returns text[] language sql immutable as $$
  select string_to_array(name,'/') $$;
alter table storage.objects enable row level security;
`;

const seed = `
insert into auth.users(id,email,encrypted_password) values
  ('00000000-0000-0000-0000-0000000000a1','root@example.test','$2a$x'),
  ('00000000-0000-0000-0000-0000000000a2','semsenha@example.test',null);
insert into public.atlas_profiles(id,email,nome,role,status) values
  ('00000000-0000-0000-0000-0000000000a1','root@example.test','Root','admin','ativo'),
  ('00000000-0000-0000-0000-0000000000a2','semsenha@example.test','Sem senha','operador','ativo');
insert into public.atlas_v2_storage_connections
  (nome,setor,account_email,folder_id,folder_url,app_script_url,status,connector_version,tipo)
  values ('Local','TI','','x','','https://files.example.test','connected','1','local');
`;

const chain = [
  'supabase/ATLAS_V2_4_3_BYPASS_ADMIN_MARCADO.sql',
  'supabase/ATLAS_V2_4_4_LEITURA_EM_CONJUNTO.sql',
  'supabase/ATLAS_V2_4_5_FORMULARIOS.sql',
  'supabase/ATLAS_V2_4_6_FORMULARIOS_IMAGENS.sql',
  'supabase/ATLAS_V2_4_6_FORMULARIOS_REGISTROS_EXISTENTES.sql',
  'supabase/ATLAS_V2_5_0_PAPEIS.sql',
  'supabase/ATLAS_V2_5_0_VISAO_SEM_PODER.sql',
  'supabase/ATLAS_V2_5_0_PERFIL.sql',
  'supabase/ATLAS_V2_5_0_FOTO_PERFIL.sql',
  'supabase/ATLAS_V2_5_0_FOTO_GUARD_SEM_DONO.sql',
  'supabase/ATLAS_V2_5_0_TROCA_EMAIL.sql',
  'supabase/ATLAS_V2_5_0_CADASTRO_CONFIRMADO.sql',
  ...fs.readdirSync(path.join(root, 'server/atlas-api/sql'))
    .filter((name) => /^0(0\d|10)_.*\.sql$/.test(name)).sort()
    .map((name) => `server/atlas-api/sql/${name}`),
  'supabase/ATLAS_V2_5_4_FORMULARIOS_SUBELEMENTOS.sql',
  'supabase/ATLAS_V2_5_6_2_FORMULARIOS_ELEMENTOS.sql',
];
const migration = 'server/atlas-api/sql/011_correcoes_revisao_2026_12.sql';

(async () => {
  const db = new PGlite();
  const step = async (label, sql) => {
    try { await db.exec(sql); } catch (error) { throw new Error(`${label}: ${error.message}`); }
  };
  await step('prelude', prelude);
  // pg_dump 17 emite parametros de sessao que o motor de teste pode nao ter,
  // e deixa search_path vazio e row_security desligado para a sessao.
  await step('baseline', read('supabase/BASELINE_PRODUCAO.sql').replace(/^SET transaction_timeout = 0;$/m, ''));
  await step('reset', "reset row_security; set search_path = \"$user\", public; set check_function_bodies = on;");
  await step('seed', seed);
  await step('ambiente', "set atlas.root_email = 'root@example.test'; set atlas.environment = 'teste';");
  for (const file of chain) await step(file, read(file));
  // Papel de login do servico de formularios, herdando de atlas_app_user por
  // um papel intermediario (o caso que a 011 precisa cobrir).
  await step('papel de formularios', `
    do $r$ begin
      if not exists (select 1 from pg_roles where rolname = 'atlas_forms_grupo') then create role atlas_forms_grupo nologin; end if;
      if not exists (select 1 from pg_roles where rolname = 'atlas_forms_login') then create role atlas_forms_login login; end if;
    end $r$;
    grant atlas_app_user to atlas_forms_grupo;
    grant atlas_forms_grupo to atlas_forms_login;`);
  await step(`${migration} (1a vez)`, read(migration));
  await step(`${migration} (reaplicada)`, read(migration));

  const accounts = await db.query("select email,status,password_hash from public.atlas_accounts order by email");
  const semSenha = accounts.rows.find((row) => row.email === 'semsenha@example.test');
  if (!semSenha || semSenha.status !== 'blocked' || semSenha.password_hash !== '') {
    throw new Error('001: conta sem senha deveria ser copiada bloqueada e com hash vazio');
  }

  // 001 reaplicada com e-mail repetido (caixa diferente) em auth.users: para
  // com a lista em vez de pular a conta em silencio.
  await step('duplicado', "insert into auth.users(id,email,encrypted_password) values ('00000000-0000-0000-0000-0000000000d1','ROOT@example.test','$2a$y')");
  let duplicateError = '';
  try { await db.exec(read('server/atlas-api/sql/001_contas_sessoes_atlas.sql')); } catch (error) { duplicateError = error.message; }
  await db.exec('rollback').catch(() => {});
  if (!/E-mails repetidos[\s\S]*root@example\.test: 00000000-0000-0000-0000-0000000000d1/.test(duplicateError)) {
    throw new Error(`001: e-mail repetido deveria interromper com a lista (veio: ${duplicateError || 'sem erro'})`);
  }
  await step('limpa duplicado', "delete from auth.users where id = '00000000-0000-0000-0000-0000000000d1'");

  const checks = await db.exec(read('tests/fixtures/correcoes-v257-sql-checks.sql'));
  const ok = checks.some((result) => (result.rows || []).some((row) => row.resultado === 'CONFERENCIAS 011 OK'));
  if (!ok) throw new Error('As conferencias da 011 nao chegaram ao fim.');
  console.log('PASS correcoes v257 database: cadeia real + 011 idempotente + conferencias 1,2,2b,3,5,6,7,7b,9,10,12,13');
  await db.close();
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
