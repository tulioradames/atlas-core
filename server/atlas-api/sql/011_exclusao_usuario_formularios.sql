-- Preserva formularios vinculados ao perfil e remove a conta e o perfil juntos.
-- Aplicar primeiro em homologacao.
begin;

create or replace function public.atlas_delete_user(p_user_id uuid) returns boolean
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  actor_id uuid := public.atlas_current_user_id();
  target_role text;
begin
  if actor_id is null or not public.atlas_v2_is_root() then
    raise exception 'Somente o Root pode excluir usuarios.' using errcode = '42501';
  end if;
  if p_user_id is null or p_user_id = actor_id then
    raise exception 'Usuario invalido ou conta atual.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('atlas_admin_access_guard'));
  select role into target_role from public.atlas_profiles where id = p_user_id for update;
  if not found then raise exception 'Perfil de usuario nao encontrado.' using errcode = '22023'; end if;
  if target_role = 'root' then
    raise exception 'O Root nao pode ser excluido.' using errcode = '42501';
  end if;

  update public.atlas_v2_public_forms
  set created_by = case when created_by = p_user_id then actor_id else created_by end,
      published_by = case when published_by = p_user_id then actor_id else published_by end,
      updated_at = now()
  where created_by = p_user_id or published_by = p_user_id;

  delete from public.atlas_accounts where id = p_user_id;
  delete from public.atlas_profiles where id = p_user_id;
  return true;
end;
$$;

revoke all on function public.atlas_delete_user(uuid) from public, anon, authenticated;
grant execute on function public.atlas_delete_user(uuid) to atlas_app_user;

commit;
