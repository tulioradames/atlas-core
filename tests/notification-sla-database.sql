-- Run only against a disposable database named atlas_sla_test.
\set ON_ERROR_STOP on
begin;
do $$ begin
  if current_database() <> 'atlas_sla_test' then raise exception 'Disposable atlas_sla_test database required'; end if;
  if to_regclass('public.atlas_v2_notifications') is not null then raise exception 'Empty database required'; end if;
end $$;
create table public.atlas_v2_sla_estado (
  board_id uuid, board_nome text, item_id uuid, item_nome text, level text, dias integer
);
create function public.atlas_v2_sla_destinatarios(uuid) returns table(user_id uuid)
language sql as $$ values ('00000000-0000-0000-0000-000000000001'::uuid), ('00000000-0000-0000-0000-000000000001'::uuid) $$;
create table public.atlas_v2_sla_marks (
  item_id uuid, board_id uuid, level text, user_id uuid, primary key(item_id, level, user_id)
);
create table public.atlas_v2_notifications (
  user_id uuid, board_id uuid, item_id uuid, titulo text, mensagem text, tipo text, dados jsonb
);
-- The fixture transaction must be committed before the migration's BEGIN.
commit;
\ir ../server/atlas-api/sql/010_sla_notificacoes_unicas.sql
begin;
insert into public.atlas_v2_sla_estado values
('00000000-0000-0000-0000-000000000002','Test','00000000-0000-0000-0000-000000000003','POP','warning',2),
('00000000-0000-0000-0000-000000000002','Test','00000000-0000-0000-0000-000000000003','POP','warning',2);
select * from public.atlas_v2_scan_sla(false);
select * from public.atlas_v2_scan_sla(false);
do $$ begin
  if (select count(*) from public.atlas_v2_notifications) <> 1 then raise exception 'Duplicate alert'; end if;
  if (select count(*) from public.atlas_v2_sla_marks) <> 1 then raise exception 'Duplicate mark'; end if;
end $$;
update public.atlas_v2_sla_estado set level='late',dias=-1;
select * from public.atlas_v2_scan_sla(false);
do $$ begin
  if (select count(*) from public.atlas_v2_notifications) <> 2 then raise exception 'Missing level transition'; end if;
end $$;
delete from public.atlas_v2_sla_estado;
select * from public.atlas_v2_scan_sla(false);
insert into public.atlas_v2_sla_estado values
('00000000-0000-0000-0000-000000000002','Test','00000000-0000-0000-0000-000000000003','POP','warning',2);
select * from public.atlas_v2_scan_sla(true);
select * from public.atlas_v2_scan_sla(false);
do $$ begin
  if (select count(*) from public.atlas_v2_notifications) <> 2 then raise exception 'Silent scan notified'; end if;
end $$;
rollback;
