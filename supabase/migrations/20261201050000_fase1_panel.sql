-- FASE 1 · Panel de recepción: indicadores reales (sin datos ficticios) con filtros por fecha, usuario, lote, ubicación, marca y estado.
-- Solo lectura y aditiva: una función e índices. Sin dinero: lo ve quien tiene inventory.read.
-- El tiempo que se informa es el transcurrido entre abrir el borrador y confirmar la recepción, no tiempo efectivo de trabajo.
-- Rollback: drop function erp_workshop_reception_dashboard(jsonb) y los índices nuevos.
begin;

create index if not exists workshop_receipts_original_time on public.workshop_receipts(created_at) where correction_of is null;
create index if not exists workshop_events_type_time on public.workshop_events(event_type,created_at);
create index if not exists workshop_qr_labels_free on public.workshop_qr_labels(kind) where state='free';
create index if not exists product_units_loose_parts on public.product_units(asset_kind,component_condition) where workshop_managed and installed_in_unit_id is null and asset_kind<>'computer';

create or replace function public.erp_workshop_reception_dashboard(p_filters jsonb)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare
  v_from date; v_to date; v_start timestamptz; v_end timestamptz; v_today timestamptz; v_week timestamptz;
  v_actor uuid; v_lot uuid; v_location uuid; v_brand text; v_condition text; v_result jsonb;
begin
  perform public.erp_assert_permission('inventory.read');
  if p_filters is null or jsonb_typeof(p_filters)<>'object' or exists(select 1 from jsonb_object_keys(p_filters) k where k<>all(array['from','to','actorId','lotId','locationId','brand','condition'])) then raise exception 'invalid_report_range'; end if;
  begin
    v_from:=coalesce(nullif(p_filters->>'from','')::date,(now() at time zone 'America/Bogota')::date-6);
    v_to:=coalesce(nullif(p_filters->>'to','')::date,(now() at time zone 'America/Bogota')::date);
    v_actor:=nullif(p_filters->>'actorId','')::uuid; v_lot:=nullif(p_filters->>'lotId','')::uuid; v_location:=nullif(p_filters->>'locationId','')::uuid;
  exception when others then raise exception 'invalid_report_range'; end;
  if v_from>v_to or v_to-v_from>366 then raise exception 'invalid_report_range'; end if;
  v_brand:=nullif(btrim(p_filters->>'brand'),''); v_condition:=nullif(p_filters->>'condition','');
  if v_condition is not null and v_condition not in('good','fair','bad') then raise exception 'invalid_report_range'; end if;
  v_start:=v_from::timestamp at time zone 'America/Bogota'; v_end:=(v_to+1)::timestamp at time zone 'America/Bogota';
  v_today:=(now() at time zone 'America/Bogota')::date::timestamp at time zone 'America/Bogota';
  v_week:=date_trunc('week',now() at time zone 'America/Bogota') at time zone 'America/Bogota';

  with latest as (
    -- Última versión de la evidencia de cada equipo (las correcciones cuentan para marca y diagnóstico).
    select distinct on (r.unit_id) r.unit_id,r.snapshot from public.workshop_receipts r order by r.unit_id,r.created_at desc,r.id desc
  ), pcs as (
    select u.*,l.snapshot from public.product_units u join latest l on l.unit_id=u.id
    where u.asset_kind='computer' and u.workshop_managed and u.status not in('sold','retired')
      and (v_lot is null or u.auction_lot_id=v_lot) and (v_location is null or u.location_id=v_location)
      and (v_brand is null or l.snapshot->>'brand' ilike '%'||v_brand||'%') and (v_condition is null or u.preliminary_condition=v_condition)
  ), rec as (
    select r.unit_id,r.created_at,r.created_by from public.workshop_receipts r join public.product_units u on u.id=r.unit_id join latest l on l.unit_id=r.unit_id
    where r.correction_of is null and u.asset_kind='computer' and r.created_at>=least(v_start,v_week)
      and (v_actor is null or r.created_by=v_actor) and (v_lot is null or u.auction_lot_id=v_lot) and (v_location is null or u.location_id=v_location)
      and (v_brand is null or l.snapshot->>'brand' ilike '%'||v_brand||'%') and (v_condition is null or u.preliminary_condition=v_condition)
  ), loose as (
    select u.asset_kind,u.component_condition,u.location_id from public.product_units u
    where u.workshop_managed and u.installed_in_unit_id is null and u.asset_kind<>'computer' and u.status not in('sold','retired')
      and (v_location is null or u.location_id=v_location)
      -- Una pieza pertenece al lote si se compró en él o si salió de un equipo de ese lote.
      and (v_lot is null or u.auction_lot_id=v_lot or exists(select 1 from public.workshop_events e join public.product_units c on c.id=(e.after_data->>'fromComputerId')::uuid
        where e.unit_id=u.id and e.event_type='reception_removal' and c.auction_lot_id=v_lot))
  )
  select jsonb_build_object(
    'range',jsonb_build_object('from',v_from,'to',v_to),
    'receivedToday',(select count(*) from rec where created_at>=v_today),
    'receivedWeek',(select count(*) from rec where created_at>=v_week),
    'receivedInRange',(select count(*) from rec where created_at>=v_start and created_at<v_end),
    'inProgress',(select count(*) from public.workshop_reception_drafts d where d.status='open' and (v_actor is null or d.owner_id=v_actor)),
    'openLots',coalesce((select jsonb_agg(x order by x->>'lotNumber' desc) from (select jsonb_build_object('id',l.id,'lotNumber',l.lot_number,'supplier',l.supplier_name,'expected',l.machines,
        'received',(select count(*) from public.product_units u where u.auction_lot_id=l.id and u.asset_kind='computer')) x
      from public.auction_lots l where l.status='open' and (v_lot is null or l.id=v_lot) order by l.created_at desc limit 30) s),'[]'::jsonb),
    'recoveredByKind',coalesce((select jsonb_object_agg(kind,n) from (select u.asset_kind kind,count(*) n from public.workshop_events e join public.product_units u on u.id=e.unit_id
        where e.event_type='reception_removal' and e.created_at>=v_start and e.created_at<v_end and (v_actor is null or e.actor_id=v_actor) and (v_lot is null or exists(select 1 from public.product_units c where c.id=(e.after_data->>'fromComputerId')::uuid and c.auction_lot_id=v_lot))
        group by u.asset_kind) s),'{}'::jsonb),
    'looseParts',coalesce((select jsonb_agg(jsonb_build_object('kind',asset_kind,'condition',component_condition,'count',n)) from (select asset_kind,component_condition,count(*) n from loose group by 1,2 order by 1,2) s),'[]'::jsonb),
    'partsUntested',(select count(*) from loose where component_condition='untested'),
    'partsDefective',(select count(*) from loose where component_condition='defective'),
    'partsUnlocated',(select count(*) from loose where location_id is null),
    'computers',(select count(*) from pcs),
    'computersNoLocation',(select count(*) from pcs where location_id is null),
    'computersNoProduct',(select count(*) from pcs where product_id is null),
    'computersNotPowering',(select count(*) from pcs where snapshot->>'powersOn'='no'),
    'computersPendingWork',(select count(*) from pcs where jsonb_typeof(snapshot->'pendingWork')='array' and jsonb_array_length(snapshot->'pendingWork')>0),
    'computersCostPending',(select count(*) from pcs where acquisition_cost_cop is null),
    'computersBadNoDisposition',(select count(*) from pcs where preliminary_condition='bad' and disposition is null),
    'freeLabels',coalesce((select jsonb_object_agg(kind,n) from (select kind,count(*) n from public.workshop_qr_labels q where q.state='free'
        and not exists(select 1 from public.workshop_reception_drafts d where d.label_id=q.id and d.status='open') group by kind) s),'{}'::jsonb),
    'byUser',coalesce((select jsonb_agg(jsonb_build_object('actorId',created_by,'name',(select coalesce(p.display_name,p.email,'—') from public.profiles p where p.id=created_by),'received',n) order by n desc)
      from (select created_by,count(*) n from rec where created_at>=v_start and created_at<v_end group by created_by) s),'[]'::jsonb),
    'elapsed',(select jsonb_build_object('receptions',count(*),'avgMinutes',round(avg(extract(epoch from d.closed_at-d.created_at)/60)::numeric,1),
        'medianMinutes',round((percentile_cont(0.5) within group (order by extract(epoch from d.closed_at-d.created_at)/60))::numeric,1))
      from public.workshop_reception_drafts d where d.status='completed' and d.closed_at>=v_start and d.closed_at<v_end and (v_actor is null or d.owner_id=v_actor)),
    'actors',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'name',coalesce(p.display_name,p.email,'—')) order by coalesce(p.display_name,p.email))
      from public.profiles p where p.active and exists(select 1 from public.workshop_receipts r where r.created_by=p.id)),'[]'::jsonb)
  ) into v_result;
  return v_result;
end $$;
revoke all on function public.erp_workshop_reception_dashboard(jsonb) from public,anon;
grant execute on function public.erp_workshop_reception_dashboard(jsonb) to authenticated;

commit;
notify pgrst, 'reload schema';
