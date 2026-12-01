-- Apply in homologation first. Replaces only the scanner; keeps its privileges.
-- Does not delete notifications or change recipients/access policies.
begin;

create or replace function public.atlas_v2_scan_sla(p_silent boolean default false)
returns table (notificados integer, marcados integer, limpos integer)
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_notificados integer := 0;
  v_marcados integer := 0;
  v_limpos integer := 0;
begin
  -- Serialize the snapshot, cleanup and claim, including concurrent cron jobs.
  perform pg_advisory_xact_lock(21432503, 1);
  drop table if exists pg_temp._atlas_sla_unique;
  create temp table _atlas_sla_unique on commit drop as
  select distinct on (e.item_id, e.level, d.user_id)
    e.board_id, e.board_nome, e.item_id, e.item_nome, e.level, e.dias, d.user_id
  from public.atlas_v2_sla_estado e
  cross join lateral public.atlas_v2_sla_destinatarios(e.board_id) d
  where e.level in ('warning', 'late')
  order by e.item_id, e.level, d.user_id, e.dias, e.board_id;

  with removidas as (
    delete from public.atlas_v2_sla_marks m
    where not exists (
      select 1 from pg_temp._atlas_sla_unique a
      where a.item_id = m.item_id and a.level = m.level and a.user_id = m.user_id
    ) returning 1
  ) select count(*) into v_limpos from removidas;

  -- Only rows actually claimed by this transaction may produce a notification.
  -- If notification insertion fails, PostgreSQL rolls back the marks too.
  with claimed as (
    insert into public.atlas_v2_sla_marks (item_id, board_id, level, user_id)
    select item_id, board_id, level, user_id from pg_temp._atlas_sla_unique
    on conflict (item_id, level, user_id) do nothing
    returning item_id, level, user_id
  ), notified as (
    insert into public.atlas_v2_notifications (user_id, board_id, item_id, titulo, mensagem, tipo, dados)
    select a.user_id, a.board_id, a.item_id,
      case when a.level = 'late' then 'Prazo vencido: ' || a.item_nome
           else 'Prazo próximo: ' || a.item_nome end,
      case when a.level = 'late' then abs(a.dias) || 'd atrasado no quadro ' || a.board_nome || '.'
           when a.dias = 0 then 'Vence hoje no quadro ' || a.board_nome || '.'
           else a.dias || 'd restante no quadro ' || a.board_nome || '.' end,
      'sla', jsonb_build_object('source', 'atlas-servidor-sla-unico', 'level', a.level, 'dias', a.dias)
    from pg_temp._atlas_sla_unique a
    join claimed c on c.item_id = a.item_id and c.level = a.level and c.user_id = a.user_id
    where not p_silent
    returning 1
  )
  select (select count(*) from claimed), (select count(*) from notified)
    into v_marcados, v_notificados;

  return query select v_notificados, v_marcados, v_limpos;
end;
$$;
commit;
