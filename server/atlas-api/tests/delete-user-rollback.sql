-- Teste transacional: todos os dados sinteticos sao revertidos no final.
begin;

create temporary table atlas_delete_fixture (
  id uuid primary key,
  mode text not null
) on commit drop;
grant select on atlas_delete_fixture to atlas_app_user;

insert into atlas_delete_fixture(id, mode)
values (gen_random_uuid(), 'linked'), (gen_random_uuid(), 'orphan');

insert into public.atlas_accounts(id, email, password_hash, status)
select id, 'atlas-delete-test-' || id || '@example.invalid', 'disabled', 'active'
from atlas_delete_fixture where mode = 'linked';

insert into public.atlas_profiles(id, email, nome, role, status)
select id, 'atlas-delete-test-' || id || '@example.invalid', 'Teste exclusao', 'visitante', 'ativo'
from atlas_delete_fixture;

insert into public.atlas_v2_public_forms(board_id, group_id, title, created_by, published_by)
select destination.board_id, destination.group_id, 'Teste exclusao ' || fixture.id,
  fixture.id, fixture.id
from atlas_delete_fixture fixture
cross join lateral (
  select b.id as board_id, g.id as group_id
  from public.atlas_v2_boards b
  join public.atlas_v2_groups g on g.board_id = b.id
  order by b.id, g.id limit 1
) destination;

do $$
begin
  if (select count(*) from atlas_delete_fixture) <> 2 or
     (select count(*) from public.atlas_v2_public_forms f
      join atlas_delete_fixture x on f.created_by = x.id) <> 2 then
    raise exception 'Fixture incompleta: exige um quadro e setor na homologacao.';
  end if;
end $$;

select set_config('atlas.user_id', (
  select id::text from public.atlas_profiles
  where role = 'root' and status = 'ativo' limit 1
), true);

set local role atlas_app_user;
select public.atlas_delete_user(id)
from (select id from atlas_delete_fixture where mode = 'linked') x;
select public.atlas_delete_user(id)
from (select id from atlas_delete_fixture where mode = 'orphan') x;
reset role;

do $$
declare actor_id uuid := nullif(current_setting('atlas.user_id', true), '')::uuid;
begin
  if actor_id is null then raise exception 'Root ativo ausente.'; end if;
  if exists (select 1 from public.atlas_accounts a join atlas_delete_fixture x on a.id = x.id) or
     exists (select 1 from public.atlas_profiles p join atlas_delete_fixture x on p.id = x.id) then
    raise exception 'Conta ou perfil permaneceu apos a exclusao.';
  end if;
  if (select count(*) from public.atlas_v2_public_forms f
      join atlas_delete_fixture x on f.title = 'Teste exclusao ' || x.id
      where f.created_by = actor_id and f.published_by = actor_id) <> 2 then
    raise exception 'Formulario nao foi preservado e transferido ao Root.';
  end if;
  raise notice 'TESTE OK: contas e perfis removidos; formularios preservados. Tudo sera revertido.';
end $$;

rollback;
