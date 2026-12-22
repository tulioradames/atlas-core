-- Valores e imagens do registro limitados ao setor e as perguntas publicadas.
begin;

create or replace function public.atlas_v2_public_form_item_values(p_token text, p_item_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  f public.atlas_v2_public_forms;
  item_name text;
  current_values jsonb := '{}'::jsonb;
  image_counts jsonb := '{}'::jsonb;
  image_attachments jsonb := '{}'::jsonb;
begin
  select * into f from public.atlas_v2_public_forms where token=p_token;
  if not found or not atlas_forms_private.available(f) then
    raise exception 'FORM:Este formulario esta indisponivel ou encerrou o recebimento de respostas.' using errcode='P0002';
  end if;
  if f.submission_mode not in ('existing','subitems','manage') or p_item_id is null then
    raise exception 'FORM:O registro escolhido nao esta mais disponivel. Reabra o link.' using errcode='P0002';
  end if;
  select i.nome into item_name from public.atlas_v2_items i
  where i.id=p_item_id and i.board_id=f.board_id and i.group_id=f.group_id and not i.arquivado
    and (f.submission_mode<>'subitems' or i.parent_item_id is not null);
  if not found then
    raise exception 'FORM:O registro escolhido nao esta mais disponivel. Reabra o link.' using errcode='P0002';
  end if;

  select coalesce(jsonb_object_agg(v.column_id::text,v.valor),'{}'::jsonb) into current_values
  from public.atlas_v2_item_values v
  join public.atlas_v2_columns c on c.id=v.column_id and c.board_id=f.board_id and c.ativo
  join jsonb_array_elements(f.fields) q on q->>'columnId'=c.id::text and q->>'type'<>'image'
  where v.item_id=p_item_id;

  select coalesce(jsonb_object_agg(column_id::text,quantity),'{}'::jsonb) into image_counts
  from (
    select a.column_id,count(distinct coalesce(a.documento_id,a.id)) quantity
    from public.atlas_v2_attachments a
    join public.atlas_v2_columns c on c.id=a.column_id and c.board_id=f.board_id and c.ativo
    join jsonb_array_elements(f.fields) q on q->>'columnId'=c.id::text and q->>'type'='image'
    where a.item_id=p_item_id group by a.column_id
  ) counts;

  select coalesce(jsonb_object_agg(column_id,attachments),'{}'::jsonb) into image_attachments
  from (
    select c.id::text column_id, coalesce((
      select jsonb_agg(jsonb_build_object('id',limited.id,'name',limited.nome) order by limited.ordem,limited.id)
      from (
        select a.id,a.nome,a.ordem from public.atlas_v2_attachments a
        where a.item_id=p_item_id and a.column_id=c.id
        order by a.ordem,a.id limit 12
      ) limited
    ),'[]'::jsonb) attachments
    from public.atlas_v2_columns c
    join jsonb_array_elements(f.fields) q on q->>'columnId'=c.id::text and q->>'type'='image'
    where c.board_id=f.board_id and c.ativo
  ) published_images;

  return jsonb_build_object('name',item_name,'values',current_values,'images',image_counts,'imageAttachments',image_attachments);
end;
$$;

create or replace function public.atlas_v2_public_form_item_image(p_token text,p_item_id uuid,p_attachment_id uuid)
returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
  select jsonb_build_object(
    'source',case when fi.id is not null then 'form' else 'operational' end,
    'storagePath',fi.storage_path,
    'fileId',case when fi.id is null then a.file_id else null end,
    'name',a.nome
  )
  from public.atlas_v2_public_forms f
  join public.atlas_v2_items i on i.id=p_item_id and i.board_id=f.board_id and i.group_id=f.group_id and not i.arquivado
  join public.atlas_v2_attachments a on a.id=p_attachment_id and a.item_id=i.id
  join public.atlas_v2_columns c on c.id=a.column_id and c.board_id=f.board_id and c.ativo
  join jsonb_array_elements(f.fields) q on q->>'columnId'=c.id::text and q->>'type'='image'
  left join public.atlas_v2_form_images fi on fi.attachment_id=a.id and fi.deleted_at is null
  where f.token=p_token and atlas_forms_private.available(f)
    and f.submission_mode in ('existing','subitems','manage')
    and (f.submission_mode<>'subitems' or i.parent_item_id is not null)
    and (fi.id is not null or a.file_id ~ '^[A-Za-z0-9_-]{6,128}$')
  limit 1;
$$;

revoke all on function public.atlas_v2_public_form_item_values(text,uuid) from public,anon,authenticated;
revoke all on function public.atlas_v2_public_form_item_image(text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.atlas_v2_public_form_item_values(text,uuid),
  public.atlas_v2_public_form_item_image(text,uuid,uuid) to atlas_api,service_role;

insert into public.atlas_v2_schema_migrations(filename,environment,notes)
select 'ATLAS_V2_5_6_4_FORMULARIOS_PREVIAS.sql',coalesce(nullif(current_setting('atlas.environment',true),''),'homolog'),
  'Valores atuais, imagem do registro e permissao do servico de formularios.'
where not exists(select 1 from public.atlas_v2_schema_migrations
  where filename='ATLAS_V2_5_6_4_FORMULARIOS_PREVIAS.sql'
    and environment=coalesce(nullif(current_setting('atlas.environment',true),''),'homolog'))
on conflict do nothing;
notify pgrst,'reload schema';
commit;
