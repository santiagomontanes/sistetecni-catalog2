-- FASE 1 · Consultas por ubicación: qué hay en una ubicación (escaneando su QR «UBI:CÓDIGO») y qué está sin ubicación.
-- Solo lectura y aditiva: dos funciones nuevas. Los traslados siguen usando el comando «move» existente (con origen, destino y motivo).
-- Rollback: drop function erp_workshop_location_contents(text), erp_workshop_unlocated().
begin;

create or replace function public.erp_workshop_location_path(p_id uuid)
returns text language sql stable security definer set search_path=public,pg_temp as $$
  with recursive up(id,name,parent_id,depth) as (
    select id,name,parent_id,0 from public.workshop_locations where id=p_id
    union all select l.id,l.name,l.parent_id,up.depth+1 from public.workshop_locations l join up on l.id=up.parent_id where up.depth<20)
  select string_agg(name,' › ' order by depth desc) from up;
$$;
revoke all on function public.erp_workshop_location_path(uuid) from public,anon,authenticated;

-- Contenido directo de una ubicación (los equipos con sus piezas instaladas cuentan como un elemento: la pieza instalada
-- hereda la ubicación del equipo), sus sub-ubicaciones con conteo y los últimos traslados que entraron o salieron.
create or replace function public.erp_workshop_location_contents(p_code text)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare l public.workshop_locations%rowtype;
begin
  perform public.erp_assert_permission('inventory.read');
  select * into l from public.workshop_locations where code=upper(btrim(regexp_replace(coalesce(p_code,''),'^UBI:','','i')));
  if not found then raise exception 'workshop_location_missing'; end if;
  return jsonb_build_object(
    'location',jsonb_build_object('id',l.id,'code',l.code,'name',l.name,'active',l.active,'path',public.erp_workshop_location_path(l.id)),
    'children',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'code',c.code,'name',c.name,'active',c.active,
        'items',(select count(*) from public.product_units u where u.location_id=c.id and u.installed_in_unit_id is null and u.status not in('sold','retired'))) order by c.name)
      from public.workshop_locations c where c.parent_id=l.id),'[]'::jsonb),
    'items',coalesce((select jsonb_agg(jsonb_build_object('id',u.id,'unit_code',u.unit_code,'asset_kind',u.asset_kind,'status',u.status,'workshop_phase',u.workshop_phase,
        'component_condition',u.component_condition,'component_attributes',u.component_attributes,'preliminary_condition',u.preliminary_condition,'row_version',u.row_version,
        'installedParts',(select count(*) from public.product_units p where p.installed_in_unit_id=u.id)) order by u.asset_kind<>'computer',u.unit_code)
      from (select * from public.product_units u where u.location_id=l.id and u.installed_in_unit_id is null and u.status not in('sold','retired') order by u.unit_code limit 500) u),'[]'::jsonb),
    'recent',coalesce((select jsonb_agg(jsonb_build_object('unitId',e.unit_id,'unitCode',(select unit_code from public.product_units where id=e.unit_id),'at',e.created_at,'reason',e.reason,
        'direction',case when e.after_data->>'location_id'=l.id::text then 'in' else 'out' end,
        'from',public.erp_workshop_location_path(nullif(e.before_data->>'location_id','')::uuid),'to',public.erp_workshop_location_path(nullif(e.after_data->>'location_id','')::uuid)) order by e.created_at desc)
      from (select * from public.workshop_events e where e.event_type='move' and (e.after_data->>'location_id'=l.id::text or e.before_data->>'location_id'=l.id::text) order by e.created_at desc limit 30) e),'[]'::jsonb));
end $$;
revoke all on function public.erp_workshop_location_contents(text) from public,anon;
grant execute on function public.erp_workshop_location_contents(text) to authenticated;

-- Pendientes de ubicación: equipos y piezas sueltas del taller sin ubicación (por ejemplo, piezas retiradas que aún no se guardan).
create or replace function public.erp_workshop_unlocated()
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  perform public.erp_assert_permission('inventory.read');
  return coalesce((select jsonb_agg(jsonb_build_object('id',u.id,'unit_code',u.unit_code,'asset_kind',u.asset_kind,'status',u.status,'component_condition',u.component_condition,'created_at',u.created_at) order by u.created_at)
    from (select * from public.product_units u where u.workshop_managed and u.location_id is null and u.installed_in_unit_id is null and u.status not in('sold','retired') order by u.created_at limit 200) u),'[]'::jsonb);
end $$;
revoke all on function public.erp_workshop_unlocated() from public,anon;
grant execute on function public.erp_workshop_unlocated() to authenticated;

commit;
notify pgrst, 'reload schema';
