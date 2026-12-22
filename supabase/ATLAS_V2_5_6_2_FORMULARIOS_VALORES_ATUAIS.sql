-- Consulta publica sob demanda: somente valores das colunas publicadas no formulario.
begin;

create or replace function public.atlas_v2_public_form_item_values(p_token text, p_item_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  f public.atlas_v2_public_forms;
  current_values jsonb := '{}'::jsonb;
  image_counts jsonb := '{}'::jsonb;
begin
  select * into f from public.atlas_v2_public_forms where token=p_token;
  if not found or not atlas_forms_private.available(f) then
    raise exception 'FORM:Este formulario esta indisponivel ou encerrou o recebimento de respostas.' using errcode='P0002';
  end if;
  if f.submission_mode not in ('existing','subitems','manage') or p_item_id is null or not exists (
    select 1 from public.atlas_v2_items i
    where i.id=p_item_id and i.board_id=f.board_id and i.group_id=f.group_id and not i.arquivado
      and (f.submission_mode <> 'subitems' or i.parent_item_id is not null)
  ) then
    raise exception 'FORM:O registro escolhido nao esta mais disponivel. Reabra o link.' using errcode='P0002';
  end if;

  select coalesce(jsonb_object_agg(v.column_id::text,v.valor),'{}'::jsonb) into current_values
  from public.atlas_v2_item_values v
  join public.atlas_v2_columns c on c.id=v.column_id and c.board_id=f.board_id and c.ativo
  join jsonb_array_elements(f.fields) q on q->>'columnId'=c.id::text and q->>'type'<>'image'
  where v.item_id=p_item_id;

  select coalesce(jsonb_object_agg(column_id::text,quantity),'{}'::jsonb) into image_counts
  from (
    select a.column_id,count(distinct a.documento_id) quantity
    from public.atlas_v2_attachments a
    join public.atlas_v2_columns c on c.id=a.column_id and c.board_id=f.board_id and c.ativo
    join jsonb_array_elements(f.fields) q on q->>'columnId'=c.id::text and q->>'type'='image'
    where a.item_id=p_item_id
    group by a.column_id
  ) images;

  return jsonb_build_object('values',current_values,'images',image_counts);
end;
$$;

revoke all on function public.atlas_v2_public_form_item_values(text,uuid) from public,anon,authenticated;
grant execute on function public.atlas_v2_public_form_item_values(text,uuid) to service_role;

insert into public.atlas_v2_schema_migrations(filename,environment,notes)
select 'ATLAS_V2_5_6_2_FORMULARIOS_VALORES_ATUAIS.sql',coalesce(nullif(current_setting('atlas.environment',true),''),'homolog'),
  'Consulta sob demanda dos valores publicados do registro selecionado no formulario.'
where not exists(select 1 from public.atlas_v2_schema_migrations
  where filename='ATLAS_V2_5_6_2_FORMULARIOS_VALORES_ATUAIS.sql'
    and environment=coalesce(nullif(current_setting('atlas.environment',true),''),'homolog'))
on conflict do nothing;
notify pgrst,'reload schema';
commit;
