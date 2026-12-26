-- Panel del Taller (paso 2): resumen técnico (marca, modelo, CPU, RAM, disco) junto a cada equipo pendiente.
-- Solo reemplaza la función de lectura erp_fase2_dashboard; no cambia tablas ni datos.

begin;

create or replace function public.erp_fase2_dashboard(p_filters jsonb default '{}')
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare f jsonb:=coalesce(p_filters,'{}'); v_fin boolean:=public.erp_has_permission('profitability.view');
begin
  perform public.erp_assert_permission('inventory.read');
  return (with units as (
      select u.id,u.unit_code,u.location_id,u.auction_lot_id,public.erp_fase2_stage(u.id) stage from public.product_units u
      where u.asset_kind='computer' and u.workshop_managed and u.status not in ('sold','retired')
        and (f->>'lotId' is null or u.auction_lot_id=(f->>'lotId')::uuid) and (f->>'locationId' is null or u.location_id=(f->>'locationId')::uuid)),
    pend_loc as (select id from public.workshop_locations where 'fase2_pending'=any(coalesce(purposes,'{}')))
    select jsonb_build_object(
      'stages',(select coalesce(jsonb_object_agg(stage,n),'{}') from (select stage,count(*) n from units group by stage) s),
      'pendingInConfiguredLocations',(select count(*) from units where stage='diagnosis_pending' and location_id in (select id from pend_loc)),
      'pendingList',coalesce((select jsonb_agg(jsonb_build_object('id',id,'code',unit_code,'stage',stage,'location',(select name from public.workshop_locations l where l.id=units.location_id),'alerts',public.erp_fase2_alerts(id),'profile',public.erp_unit_profile(id)) order by unit_code)
        from (select * from units where stage<>'completed' order by unit_code limit 100) units),'[]'),
      'notPowering',(select count(distinct d.unit_id) from public.workshop_diagnoses d join units u on u.id=d.unit_id where d.power_result='no' and d.started_at=(select max(started_at) from public.workshop_diagnoses x where x.unit_id=d.unit_id)),
      'openFaults',(select count(*) from public.workshop_faults x join units u on u.id=x.unit_id where x.status<>'solved'),
      'correctivesDone',(select count(*) from public.workshop_fault_events e join units u on u.id=e.unit_id where e.action='corrective' and (f->>'from' is null or e.created_at>=(f->>'from')::timestamptz)),
      'toolsTotal',(select count(*) from public.product_units where operational_use='diagnostic_tool' and status<>'retired'),
      'toolsInstalled',(select count(*) from public.workshop_temp_changes where change_kind='tool_installed' and closed_at is null),
      'toolsOverdue',(select count(*) from public.workshop_temp_changes where change_kind='tool_installed' and closed_at is null and opened_at<now()-interval '12 hours'),
      'toolsDefective',(select count(*) from public.product_units where operational_use='diagnostic_tool' and component_condition='defective'),
      'plansOpen',(select count(*) from public.config_plans where status in ('draft','approved')),
      'requests',(select coalesce(jsonb_object_agg(status,n),'{}') from (select status,count(*) n from public.part_purchase_requests group by status) r),
      'capitalPendingApproval',case when v_fin then (select coalesce(sum(budget_cop),0) from public.part_purchase_requests where status='pending_approval') end,
      'lots',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'number',l.lot_number,'units',(select count(*) from units u where u.auction_lot_id=l.id),
          'completed',(select count(*) from units u where u.auction_lot_id=l.id and u.stage='completed')) order by l.created_at desc)
        from public.auction_lots l where exists(select 1 from units u where u.auction_lot_id=l.id)),'[]')));
end $$;
revoke all on function public.erp_fase2_dashboard(jsonb) from public,anon;
grant execute on function public.erp_fase2_dashboard(jsonb) to authenticated;

commit;
notify pgrst, 'reload schema';
