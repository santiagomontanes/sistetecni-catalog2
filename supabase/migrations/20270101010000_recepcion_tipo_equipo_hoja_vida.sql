-- Recepción (2026-12-30): el tipo de equipo (portátil o torre) lo elige quien recibe; antes se deducía de «pantalla externa».
-- Hoja de vida del computador: todo lo que le ha pasado, en orden, con quién y desde qué estación.
begin;

-- 1. Tipo de equipo: el elegido en la recepción; si no hay (equipos viejos), se deduce como antes.
create or replace function public.erp_fase2_device_type(p_unit uuid) returns text
language sql stable security definer set search_path=public,pg_temp as $$
  select coalesce(nullif(r.snapshot->>'deviceType',''), case when r.snapshot->>'screenType'='external' then 'desktop' else 'laptop' end)
  from public.workshop_receipts r where r.unit_id=p_unit order by r.created_at desc limit 1;
$$;
revoke all on function public.erp_fase2_device_type(uuid) from public,anon,authenticated;

-- 2. Hoja de vida -----------------------------------------------------------------------------------------------------
create or replace function public.erp_unit_lifecycle(p_unit uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare u public.product_units%rowtype; v_fin boolean:=public.erp_has_permission('profitability.view'); v_first public.workshop_receipts%rowtype;
begin
  perform public.erp_assert_permission('inventory.read');
  select * into u from public.product_units where id=p_unit;
  if not found then raise exception 'workshop_unit_missing'; end if;
  select * into v_first from public.workshop_receipts where unit_id=p_unit and correction_of is null order by created_at limit 1;
  return jsonb_build_object(
    'unitId',u.id,'code',u.unit_code,'kind',u.asset_kind,'status',u.status,'phase',u.workshop_phase,
    'deviceType',case when u.asset_kind='computer' then public.erp_fase2_device_type(u.id) end,
    'brand',v_first.snapshot->>'brand','model',v_first.snapshot->>'model','serial',u.serial_number,
    'product',(select title from public.products where id=u.product_id),
    'location',(select name from public.workshop_locations where id=u.location_id),
    'reception',case when v_first.id is null then null else jsonb_build_object('at',v_first.created_at,
      'by',(select coalesce(p.display_name,p.email) from public.profiles p where p.id=v_first.created_by),
      'station',coalesce(nullif(v_first.snapshot->>'station',''),(select e.station from public.workshop_events e where e.unit_id=u.id and e.event_type='receive' order by e.created_at limit 1)),
      'physical',v_first.snapshot->>'physical') end,
    'events',coalesce((select jsonb_agg(x order by x->>'at', x->>'type') from (
      -- Recepción y correcciones de la recepción
      select jsonb_build_object('at',r.created_at,'source','receipt','type',case when r.correction_of is null then 'receipt' else 'receipt_correction' end,
        'reason',r.reason,'by',(select coalesce(p.display_name,p.email) from public.profiles p where p.id=r.created_by),'station',r.snapshot->>'station',
        'detail',jsonb_strip_nulls(jsonb_build_object('brand',r.snapshot->>'brand','model',r.snapshot->>'model','physical',r.snapshot->>'physical','deviceType',r.snapshot->>'deviceType',
          'cost',case when v_fin and r.correction_of is null then u.acquisition_cost_cop end))) x
      from public.workshop_receipts r where r.unit_id=u.id
      union all
      -- Todo lo del Taller: traslados, fases, piezas, pruebas, diagnóstico, reparación, piezas de cambio, configuración final…
      select jsonb_build_object('at',e.created_at,'source','workshop','type',e.event_type,'reason',e.reason,'station',e.station,
        'by',(select coalesce(p.display_name,p.email) from public.profiles p where p.id=e.actor_id),
        'detail',jsonb_strip_nulls(jsonb_build_object(
          'location',case when e.event_type='move' then (select name from public.workshop_locations l where l.id=(e.after_data->>'location_id')::uuid) end,
          'phase',case when e.event_type='phase' then e.after_data->>'workshop_phase' end,
          'direction',e.after_data->>'direction','component',coalesce(e.after_data->>'component',(select unit_code from public.product_units c where c.id=nullif(e.after_data->>'componentId','')::uuid)),
          'kind',e.after_data->>'kind','status',e.after_data->>'status','label',e.after_data->>'label','code',e.after_data->>'code','result',e.after_data->>'result'))) x
      from public.workshop_events e where e.unit_id=u.id and e.event_type<>'receive'
      union all
      -- Averías: cada cambio de estado
      select jsonb_build_object('at',fe.created_at,'source','fault','type','fault.'||fe.action,'reason',fe.note,'station',fe.station,
        'by',(select coalesce(p.display_name,p.email) from public.profiles p where p.id=fe.actor_id),
        'detail',jsonb_build_object('fault',(select description from public.workshop_faults f where f.id=fe.fault_id),'status',fe.to_status)) x
      from public.workshop_fault_events fe where fe.unit_id=u.id
      union all
      select jsonb_build_object('at',h.created_at,'source','hardware','type','hardware_profile','reason',h.reason,'station',h.station,
        'by',(select coalesce(p.display_name,p.email) from public.profiles p where p.id=h.actor_id),'detail','{}'::jsonb) x
      from public.unit_hardware_profile_events h where h.unit_id=u.id
      union all
      -- Estados comerciales (disponible, reservado, vendido, garantía…)
      select jsonb_build_object('at',m.created_at,'source','inventory','type','status','reason',m.reason,
        'by',(select coalesce(p.display_name,p.email) from public.profiles p where p.id=m.created_by),
        'detail',jsonb_build_object('movement',m.movement_type,'from',m.from_status,'to',m.to_status)) x
      from public.inventory_movements m where m.unit_id=u.id and m.from_status is distinct from m.to_status
      union all
      select jsonb_build_object('at',s.created_at,'source','sale','type','sale','reason',null,
        'by',(select coalesce(p.display_name,p.email) from public.profiles p where p.id=s.created_by),
        'detail',jsonb_build_object('sale',s.sale_number,'customer',s.customer_name,'warrantyMonths',s.warranty_months,'price',case when v_fin then si.unit_price_cop end)) x
      from public.sale_items si join public.sales s on s.id=si.sale_id where si.product_unit_id=u.id
      union all
      -- Costos (solo quien ve rentabilidad)
      select jsonb_build_object('at',c.created_at,'source','cost','type','cost.'||c.entry_kind,'reason',c.description,
        'by',(select coalesce(p.display_name,p.email) from public.profiles p where p.id=c.created_by),
        'detail',jsonb_build_object('amount',c.amount_cop,'category',c.category)) x
      from public.cost_entries c where v_fin and c.product_unit_id=u.id
    ) t),'[]'));
end $$;
revoke all on function public.erp_unit_lifecycle(uuid) from public,anon;
grant execute on function public.erp_unit_lifecycle(uuid) to authenticated;

-- 3. Corregir la recepción: también tipo de equipo y estado físico (copia de 20261202010000 con ese cambio) ---------
CREATE OR REPLACE FUNCTION public.erp_workshop_command(p_action text, p_payload jsonb, p_key uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_actor uuid:=auth.uid(); v_previous public.workshop_operations%rowtype;
  v_unit public.product_units%rowtype; v_component public.product_units%rowtype;
  v_label public.workshop_qr_labels%rowtype; v_event public.workshop_events%rowtype;
  v_result jsonb; v_id uuid; v_location uuid; v_batch uuid; v_item jsonb; v_target uuid;
  v_snapshot jsonb; v_code text; v_count integer; v_cost uuid; v_old_cost public.cost_entries%rowtype;
  v_reason text:=nullif(btrim(p_payload->>'reason'),''); v_phase text; v_before jsonb; v_kind text; v_verdict text; v_note text; v_attrs jsonb; v_review_target text; v_reserved text; v_lot public.auction_lots%rowtype; v_cpu public.workshop_cpu_catalog%rowtype; v_part_location uuid; v_part_label public.workshop_qr_labels%rowtype; v_removed integer:=0; v_codes jsonb:='[]'::jsonb; v_draft public.workshop_reception_drafts%rowtype;
begin
  perform public.erp_assert_permission('inventory.manage');
  perform set_config('erp.workshop_write','on',true);
  if p_key is null or p_payload is null or jsonb_typeof(p_payload)<>'object' or octet_length(p_payload::text)>80000 then raise exception 'workshop_invalid_request'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_key::text,719));
  select * into v_previous from public.workshop_operations where id=p_key;
  if found then
    if v_previous.actor_id<>v_actor or v_previous.action<>p_action or v_previous.payload<>p_payload then raise exception 'workshop_idempotency_conflict'; end if;
    perform set_config('erp.workshop_write','off',true);
    return v_previous.result;
  end if;
  if p_action='configure' then
    perform public.erp_assert_permission('users.manage');
    update public.erp_workshop_settings set enabled=(p_payload->>'enabled')::boolean where id;
    v_result:=jsonb_build_object('enabled',(p_payload->>'enabled')::boolean);
  else
    if not exists(select 1 from public.erp_workshop_settings where id and enabled) then raise exception 'workshop_disabled'; end if;
    if p_action='qr_batch' then
      perform public.erp_assert_permission('users.manage'); -- solo administrador genera números STU
      v_count:=(p_payload->>'count')::integer;
      if v_count is null or v_count not between 1 and 200 then raise exception 'workshop_batch_1_to_200'; end if;
      v_batch:=gen_random_uuid();
      v_kind:=coalesce(nullif(p_payload->>'kind',''),'computer');
      if v_kind<>'computer' and public.erp_kind_prefix(v_kind) is null then raise exception 'workshop_component_kind_invalid'; end if;
      insert into public.workshop_qr_labels(batch_id,code,kind,created_by)
        select v_batch,case when v_kind='computer' then 'STU-'||lpad(public.erp_internal_next_product_unit_number()::text,6,'0') else public.erp_next_kind_code(v_kind) end,v_kind,v_actor from generate_series(1,v_count);
      select jsonb_build_object('batchId',v_batch,'labels',jsonb_agg(jsonb_build_object('id',id,'code',code,'kind',kind))) into v_result from public.workshop_qr_labels where batch_id=v_batch;
    elsif p_action='qr_void' then
      perform public.erp_assert_permission('users.manage');
      if v_reason is null or length(v_reason)<3 then raise exception 'workshop_reason_required'; end if;
      select * into v_label from public.workshop_qr_labels where code=upper(btrim(p_payload->>'code')) for update;
      if not found or v_label.state<>'free' then raise exception 'workshop_qr_not_free'; end if;
      update public.workshop_qr_labels set state='void',void_reason=v_reason where id=v_label.id;
      v_result:=jsonb_build_object('code',v_label.code,'state','void');
    elsif p_action='location' then
      v_id:=nullif(p_payload->>'id','')::uuid;
      v_location:=nullif(p_payload->>'parentId','')::uuid;
      if v_location is not null and not exists(select 1 from public.workshop_locations where id=v_location and active) then raise exception 'workshop_location_inactive'; end if;
      if v_id is null then
        insert into public.workshop_locations(code,name,parent_id,created_by) values(upper(btrim(p_payload->>'code')),btrim(p_payload->>'name'),v_location,v_actor) returning id into v_id;
      else
        -- La jerarquía se define al crear; no se reparenta una ubicación con historial.
        update public.workshop_locations set active=(p_payload->>'active')::boolean where id=v_id;
        if not found then raise exception 'workshop_location_missing'; end if;
      end if;
      v_result:=jsonb_build_object('id',v_id);
    elsif p_action='receive' or p_action='component_receive' then
      v_location:=nullif(p_payload->>'locationId','')::uuid;
      if v_location is null or not exists(select 1 from public.workshop_locations where id=v_location and active) then raise exception 'workshop_location_required'; end if;
      v_snapshot:=p_payload->'snapshot';
      if v_snapshot is null or jsonb_typeof(v_snapshot)<>'object' or octet_length(v_snapshot::text)>40000 then raise exception 'workshop_snapshot_invalid'; end if;
      -- Lote de compra: el indicado, o el lote para el que se imprimió la etiqueta. Nunca dos lotes distintos.
      if nullif(btrim(p_payload->>'qrCode'),'') is not null then
        select l.* into v_lot from public.auction_lots l join public.workshop_qr_labels q on q.batch_id=l.qr_batch_id where q.code=upper(btrim(p_payload->>'qrCode'));
      end if;
      if nullif(p_payload->>'lotId','') is not null then
        if v_lot.id is not null and v_lot.id<>(p_payload->>'lotId')::uuid then raise exception 'workshop_lot_mismatch'; end if;
        select * into v_lot from public.auction_lots where id=(p_payload->>'lotId')::uuid;
        if not found then raise exception 'workshop_lot_missing'; end if;
      end if;
      if v_lot.id is not null and v_lot.status<>'open' then raise exception 'workshop_lot_closed'; end if;
      if p_action='receive' and (jsonb_typeof(coalesce(v_snapshot->'components','[]'))<>'array' or jsonb_array_length(coalesce(v_snapshot->'components','[]'))>30) then raise exception 'workshop_components_invalid'; end if;
      if p_action='receive' then
        select * into v_label from public.workshop_qr_labels where code=upper(btrim(p_payload->>'qrCode')) for update;
        if not found then raise exception 'workshop_qr_missing'; end if;
        if v_label.state<>'free' then raise exception 'workshop_qr_not_free'; end if;
        if v_label.kind<>'computer' then raise exception 'workshop_qr_kind_mismatch'; end if;
        select * into v_draft from public.workshop_reception_drafts where label_id=v_label.id and status='open' for update;
        if found and v_draft.owner_id<>v_actor and (v_draft.expires_at>now() or v_draft.physical_at is not null) then raise exception 'workshop_qr_reserved'; end if;
        -- Procesador: identificado = fila del catálogo (se copian sus datos); parcial = fabricante y familia existentes; pendiente = nada.
        if jsonb_typeof(v_snapshot->'cpu')='object' then
          if v_snapshot->'cpu'->>'status' not in('identified','partial','pending') then raise exception 'workshop_cpu_invalid'; end if;
          if v_snapshot->'cpu'->>'status'='identified' then
            select * into v_cpu from public.workshop_cpu_catalog where id=nullif(v_snapshot->'cpu'->>'catalogId','')::uuid and active and model is not null;
            if not found then raise exception 'workshop_cpu_invalid'; end if;
            v_snapshot:=jsonb_set(v_snapshot,'{cpu}',jsonb_build_object('status','identified','catalogId',v_cpu.id,'manufacturer',v_cpu.manufacturer,'family',v_cpu.family,'model',v_cpu.model,'generation',v_cpu.generation));
          elsif v_snapshot->'cpu'->>'status'='partial' then
            if not exists(select 1 from public.workshop_cpu_catalog c where c.active and c.manufacturer=v_snapshot->'cpu'->>'manufacturer'
                and (nullif(v_snapshot->'cpu'->>'family','') is null or c.family=v_snapshot->'cpu'->>'family')) then raise exception 'workshop_cpu_invalid'; end if;
            if nullif(v_snapshot->'cpu'->>'generation','') is not null and not exists(select 1 from public.workshop_cpu_catalog c where c.active and c.model is null
                and c.manufacturer=v_snapshot->'cpu'->>'manufacturer' and c.family=v_snapshot->'cpu'->>'family' and (v_snapshot->'cpu'->>'generation')::integer=any(c.generations)) then raise exception 'workshop_cpu_invalid'; end if;
            v_snapshot:=jsonb_set(v_snapshot,'{cpu}',jsonb_strip_nulls(jsonb_build_object('status','partial','manufacturer',v_snapshot->'cpu'->>'manufacturer','family',nullif(v_snapshot->'cpu'->>'family',''),'generation',(nullif(v_snapshot->'cpu'->>'generation',''))::integer)));
          else v_snapshot:=jsonb_set(v_snapshot,'{cpu}',jsonb_build_object('status','pending')); end if;
        end if;
        v_id:=nullif(p_payload->>'existingUnitId','')::uuid;
        if v_id is not null then
          -- Una compra ya recibida conserva su STU y su costo de lote, sin doble recepción.
          select * into v_unit from public.product_units where id=v_id for update;
          if not found or v_unit.asset_kind<>'computer' or v_unit.workshop_managed or v_unit.status not in('received','inspection') then raise exception 'workshop_existing_unit_invalid'; end if;
          update public.product_units set workshop_managed=true,workshop_phase='reception',location_id=v_location,
            preliminary_condition=p_payload->>'condition',auction_lot_id=coalesce(v_lot.id,auction_lot_id) where id=v_id;
        else
          if v_label.code !~ '^STU-[0-9]{6,}$' then raise exception 'workshop_qr_legacy'; end if;
          v_code:=v_label.code;
          insert into public.product_units(auction_lot_id,unit_code,product_id,serial_number,acquisition_cost_cop,status,workshop_managed,workshop_phase,preliminary_condition,location_id,created_by,notes)
          values(v_lot.id,v_code,nullif(p_payload->>'productId','')::uuid,nullif(btrim(v_snapshot->>'serial'),''),nullif(p_payload->>'costCop','')::bigint,'received',true,
            'reception',p_payload->>'condition',v_location,v_actor,v_snapshot->>'notes') returning id into v_id;
        end if;
        select * into v_unit from public.product_units where id=v_id;
        v_snapshot:=v_snapshot||jsonb_build_object('unitCode',v_unit.unit_code,'receivedLocationId',v_location,
          'preliminaryCondition',v_unit.preliminary_condition,'acquisitionCostCop',v_unit.acquisition_cost_cop::text,'purchaseId',v_unit.purchase_id,
          'lotId',v_unit.auction_lot_id,'lotNumber',(select lot_number from public.auction_lots where id=v_unit.auction_lot_id));
        update public.workshop_qr_labels set state='assigned',unit_id=v_id,assigned_at=now() where id=v_label.id;
        -- El borrador propio queda completado; uno vencido de otra persona queda vencido (se conserva como historial).
        update public.workshop_reception_drafts set status=case when owner_id=v_actor then 'completed' else 'expired' end,unit_id=v_id,closed_at=now(),closed_by=v_actor
          where label_id=v_label.id and status='open';
        -- Cada pieza recibida es una fila física. «keep» queda instalada (su ubicación es la del equipo); «remove» sale en esta misma
        -- transacción a su propia ubicación (o queda con ubicación pendiente), conserva el origen y no se considera funcional por omisión.
        for v_item in select value from jsonb_array_elements(coalesce(v_snapshot->'components','[]')) loop
          if v_item->>'kind' not in('ram','storage','charger','battery','screen','mouse','case','keyboard','usb','wifi','bluetooth','other') then raise exception 'workshop_component_kind_invalid'; end if;
          if coalesce(v_item->>'installation','unknown') not in('removable','soldered','integrated','unknown') then raise exception 'workshop_part_installation_invalid'; end if;
          if coalesce(v_item->>'condition','untested') not in('untested','functional','defective') then raise exception 'workshop_condition_invalid'; end if;
          if coalesce(v_item->>'action','keep') not in('keep','remove') then raise exception 'workshop_part_action_invalid'; end if;
          if v_item->>'action'='remove' and v_item->>'installation' in('soldered','integrated') then raise exception 'workshop_part_fixed_cannot_remove'; end if;
          v_part_location:=null; v_part_label:=null; v_code:=null;
          if nullif(v_item->>'componentId','') is not null then
            -- Pieza que ya se retiró físicamente y se registró mientras la recepción seguía en borrador.
            select * into v_component from public.product_units where id=(v_item->>'componentId')::uuid for update;
            if not found or v_component.asset_kind<>v_item->>'kind' or v_component.installed_in_unit_id is not null
               or v_component.component_attributes->>'fromReceptionQr' is distinct from v_label.code
               or exists(select 1 from public.workshop_events e where e.unit_id=v_component.id and e.event_type='reception_removal') then raise exception 'workshop_draft_part_invalid'; end if;
            v_removed:=v_removed+1;
            insert into public.workshop_events(unit_id,event_type,after_data,reason,operation_id,actor_id)
            values(v_component.id,'reception_removal',jsonb_build_object('fromComputerId',v_id,'location_id',v_component.location_id,'component_condition',v_component.component_condition,'confirmedDuringDraft',true),'Retirada durante la recepción',p_key,v_actor);
            insert into public.inventory_movements(unit_id,movement_type,from_status,to_status,created_by,reason,metadata)
            values(v_component.id,'adjustment',v_component.status,v_component.status,v_actor,'Origen confirmado al cerrar la recepción',jsonb_build_object('direction','remove','computerId',v_id,'atReception',true,'operationId',p_key));
            v_codes:=v_codes||to_jsonb(v_component.unit_code);
            continue;
          end if;
          if v_item->>'action'='remove' then
            v_part_location:=nullif(v_item->>'locationId','')::uuid;
            if v_part_location is not null and not exists(select 1 from public.workshop_locations where id=v_part_location and active) then raise exception 'workshop_location_inactive'; end if;
            if nullif(btrim(v_item->>'qrCode'),'') is not null then
              select * into v_part_label from public.workshop_qr_labels where code=upper(btrim(v_item->>'qrCode')) for update;
              if not found then raise exception 'workshop_qr_missing'; end if;
              if v_part_label.state<>'free' then raise exception 'workshop_qr_not_free'; end if;
              if v_part_label.kind<>'computer' and v_part_label.kind<>v_item->>'kind' then raise exception 'workshop_qr_kind_mismatch'; end if;
              if v_part_label.code !~ '^STU[A-Z]{0,2}-[0-9]{4,}$' then raise exception 'workshop_qr_legacy'; end if;
              v_code:=v_part_label.code;
            end if;
          end if;
          insert into public.product_units(unit_code,asset_kind,installed_in_unit_id,component_attributes,component_condition,acquisition_cost_cop,location_id,workshop_managed,created_by)
          values(coalesce(v_code,public.erp_next_kind_code(v_item->>'kind')),v_item->>'kind',case when v_item->>'action'='remove' then null else v_id end,
            v_item-array['kind','condition','action','qrCode','locationId'],coalesce(v_item->>'condition','untested'),0,
            case when v_item->>'action'='remove' then v_part_location else v_location end,true,v_actor) returning id into v_target;
          insert into public.inventory_movements(unit_id,movement_type,to_status,created_by,metadata)
          values(v_target,'receipt','received',v_actor,jsonb_build_object('receivedInstalledIn',v_id,'costIncludedInParent',true,'operationId',p_key));
          if v_part_label.id is not null then
            update public.workshop_qr_labels set state='assigned',unit_id=v_target,assigned_at=now() where id=v_part_label.id;
          else
            insert into public.workshop_qr_labels(batch_id,code,kind,state,unit_id,created_by,assigned_at)
            select gen_random_uuid(),unit_code,asset_kind,'assigned',id,v_actor,now() from public.product_units where id=v_target;
          end if;
          if v_item->>'action'='remove' then
            v_removed:=v_removed+1;
            insert into public.inventory_movements(unit_id,movement_type,from_status,to_status,created_by,reason,metadata)
            values(v_target,'adjustment','received','received',v_actor,'Retirada durante la recepción',
              jsonb_build_object('direction','remove','computerId',v_id,'fromInstalledIn',v_id,'atReception',true,'toLocation',v_part_location,'operationId',p_key));
            insert into public.workshop_events(unit_id,event_type,after_data,reason,operation_id,actor_id)
            values(v_target,'reception_removal',jsonb_build_object('fromComputerId',v_id,'location_id',v_part_location,'component_condition',coalesce(v_item->>'condition','untested')),'Retirada durante la recepción',p_key,v_actor);
          end if;
          v_codes:=v_codes||to_jsonb((select unit_code from public.product_units where id=v_target));
        end loop;
        -- Configuración inicial completa: cada pieza con el código que recibió, en el mismo orden (instalada o retirada).
        -- Quién, desde qué sesión y estación: la sesión sale del token (no la envía el cliente); la estación, del vínculo activo.
        v_snapshot:=v_snapshot||jsonb_build_object('componentCodes',v_codes,'removedAtReception',v_removed,'sessionId',auth.jwt()->>'session_id','receivedBy',v_actor);
        insert into public.workshop_receipts(unit_id,snapshot,created_by) values(v_id,v_snapshot,v_actor) returning id into v_target;
        -- Fotos tomadas durante el borrador de ESTA etiqueta: pasan a la ficha como fotos de recepción (mismo archivo, sin copiar).
        with moved as (
          insert into public.erp_unit_photos(unit_id,path,mime,bytes,created_by,created_at,context,receipt_id)
          select v_id,p.path,p.mime,p.bytes,p.created_by,p.created_at,'reception',v_target from public.workshop_draft_photos p
            join public.workshop_reception_drafts d on d.id=p.draft_id where d.label_id=v_label.id and d.status='completed' and d.unit_id=v_id and d.owner_id=v_actor and p.unit_photo_id is null
          returning id,path)
        update public.workshop_draft_photos p set unit_photo_id=m.id from moved m where p.path=m.path;
        -- RAM actual = solo lo que queda instalado. 0 si llegó sin RAM o se retiró toda; nulo si falta identificar alguna.
        update public.product_units set spec_overrides=spec_overrides||jsonb_build_object('ramGb',(
          select case when count(*) filter(where component_attributes->>'capacityGb' is null)>0 then null
            when count(*)=0 then case when (v_snapshot->>'noRam')::boolean or exists(select 1 from jsonb_array_elements(v_snapshot->'components') c where c->>'kind'='ram') then 0 end
            else sum((component_attributes->>'capacityGb')::numeric) end
          from public.product_units where installed_in_unit_id=v_id and asset_kind='ram')) where id=v_id;
      else
        if p_payload->>'kind' not in('ram','storage','charger','battery','screen','mouse','case','keyboard','usb','wifi','bluetooth','other') then raise exception 'workshop_component_kind_invalid'; end if;
        -- Pieza retirada mientras la recepción de su equipo sigue en borrador: exige el borrador abierto propio de ese QR.
        if nullif(v_snapshot->>'fromReceptionQr','') is not null and not exists(select 1 from public.workshop_reception_drafts d join public.workshop_qr_labels q on q.id=d.label_id
            where q.code=upper(btrim(v_snapshot->>'fromReceptionQr')) and q.state='free' and d.status='open' and d.owner_id=v_actor) then raise exception 'workshop_draft_required'; end if;
        if nullif(v_snapshot->>'fromReceptionQr','') is not null then
          update public.workshop_reception_drafts set physical_at=coalesce(physical_at,now()),physical_reason=coalesce(physical_reason,'Pieza retirada registrada')
            where qr_code=upper(btrim(v_snapshot->>'fromReceptionQr')) and status='open';
        end if;
        -- Con etiqueta QR ya impresa (libre) el repuesto toma ese STU; sin etiqueta se reserva uno nuevo como antes.
        if nullif(btrim(p_payload->>'qrCode'),'') is not null then
          select * into v_label from public.workshop_qr_labels where code=upper(btrim(p_payload->>'qrCode')) for update;
          if not found then raise exception 'workshop_qr_missing'; end if;
          if v_label.state<>'free' then raise exception 'workshop_qr_not_free'; end if;
          if v_label.code !~ '^STU[A-Z]{0,2}-[0-9]{4,}$' then raise exception 'workshop_qr_legacy'; end if;
          if v_label.kind<>'computer' and v_label.kind<>p_payload->>'kind' then raise exception 'workshop_qr_kind_mismatch'; end if;
          v_code:=v_label.code;
        else
          v_code:=public.erp_next_kind_code(p_payload->>'kind');
        end if;
        insert into public.product_units(auction_lot_id,unit_code,asset_kind,component_attributes,component_condition,acquisition_cost_cop,location_id,workshop_managed,created_by)
        values(v_lot.id,v_code,p_payload->>'kind',v_snapshot,coalesce(p_payload->>'componentCondition','untested'),nullif(p_payload->>'costCop','')::bigint,v_location,true,v_actor) returning id into v_id;
        if v_label.id is not null then update public.workshop_qr_labels set state='assigned',unit_id=v_id,assigned_at=now() where id=v_label.id;         else
          insert into public.workshop_qr_labels(batch_id,code,kind,state,unit_id,created_by,assigned_at) values(gen_random_uuid(),v_code,p_payload->>'kind','assigned',v_id,v_actor,now());
        end if;
      end if;
      select * into v_unit from public.product_units where id=v_id;
      insert into public.inventory_movements(unit_id,product_id,movement_type,to_status,created_by,metadata)
      values(v_id,v_unit.product_id,'receipt',v_unit.status,v_actor,jsonb_build_object('workshopOperation',p_key));
      insert into public.workshop_events(unit_id,event_type,after_data,operation_id,actor_id)
      values(v_id,'receipt',v_snapshot||jsonb_build_object('workshop_phase',v_unit.workshop_phase,'location_id',v_unit.location_id),p_key,v_actor);
      v_result:=jsonb_build_object('unitId',v_id,'unitCode',v_unit.unit_code);
    elsif p_action='check_definition' then
      perform public.erp_assert_permission('users.manage');
      insert into public.workshop_check_definitions(code,label,required,active) values(p_payload->>'code',p_payload->>'label',(p_payload->>'required')::boolean,(p_payload->>'active')::boolean)
      on conflict(code) do update set label=excluded.label,required=excluded.required,active=excluded.active;
      if (p_payload->>'required')::boolean and (p_payload->>'active')::boolean then
        update public.product_units set status='inspection',workshop_phase='final_check' where workshop_managed and status='available';
      end if;
      v_result:=jsonb_build_object('code',p_payload->>'code');
    elsif p_action='usb' then
      insert into public.workshop_usb_tools(code,location_id,content,version,boot_modes,active,updated_by)
      values(btrim(p_payload->>'code'),nullif(p_payload->>'locationId','')::uuid,p_payload->>'content',p_payload->>'version',array(select jsonb_array_elements_text(coalesce(p_payload->'bootModes','[]'))),coalesce((p_payload->>'active')::boolean,true),v_actor)
      on conflict(code) do update set location_id=excluded.location_id,content=excluded.content,version=excluded.version,boot_modes=excluded.boot_modes,active=excluded.active,updated_by=v_actor,updated_at=now() returning id into v_id;
      v_result:=jsonb_build_object('id',v_id);
    else
      v_id:=nullif(p_payload->>'unitId','')::uuid;
      -- Orden estable de bloqueos: dos técnicos jamás consumen la misma pieza.
      perform 1 from public.product_units where id in(v_id,nullif(p_payload->>'componentId','')::uuid) order by id for update;
      select * into v_unit from public.product_units where id=v_id;
      if not found then raise exception 'workshop_unit_missing'; end if;
      if not v_unit.workshop_managed then raise exception 'workshop_receive_existing_first'; end if;
      if (p_payload->>'version') is null or (p_payload->>'version')::bigint<>v_unit.row_version then raise exception 'workshop_version_conflict'; end if;
      if v_unit.status in('sold','reserved','retired') then raise exception 'workshop_unit_locked_commercially'; end if;
      v_before:=to_jsonb(v_unit);
      if p_action='move' then
        v_location:=nullif(p_payload->>'locationId','')::uuid;
        if not exists(select 1 from public.workshop_locations where id=v_location and active) then raise exception 'workshop_location_inactive'; end if;
        if v_unit.installed_in_unit_id is not null then raise exception 'workshop_move_parent_instead'; end if;
        update public.product_units set location_id=v_location where id=v_id or installed_in_unit_id=v_id;
      elsif p_action='phase' then
        v_phase:=p_payload->>'phase';
        -- Bodega es una ubicación, no una fase: las unidades antiguas la conservan, pero ya no se envía nada nuevo a ella.
        if v_phase='warehouse' then raise exception 'workshop_phase_retired'; end if;
        update public.product_units set workshop_phase=v_phase,
          status=case when v_phase='ready' then 'available' when status='available' then 'inspection' else status end
        where id=v_id and asset_kind='computer';
        if not found then raise exception 'workshop_computer_required'; end if;
      elsif p_action='disposition' then
        if v_unit.asset_kind<>'computer' then raise exception 'workshop_computer_required'; end if;
        if p_payload->>'disposition' not in('repair','parts','as_is','scrap') then raise exception 'workshop_disposition_invalid'; end if;
        if length(coalesce(v_reason,''))<3 then raise exception 'workshop_reason_required'; end if;
        update public.product_units set disposition=p_payload->>'disposition' where id=v_id;
      elsif p_action='correct_receipt' then
        perform public.erp_assert_permission('users.manage');
        if length(coalesce(v_reason,''))<3 then raise exception 'workshop_reason_required'; end if;
        select id into v_target from public.workshop_receipts where unit_id=v_id order by created_at desc,id desc limit 1;
        if not found then raise exception 'workshop_receipt_missing'; end if;
        insert into public.workshop_receipts(unit_id,snapshot,correction_of,reason,created_by) values(v_id,p_payload->'snapshot',v_target,v_reason,v_actor);
        update public.product_units set notes=notes where id=v_id;
      elsif p_action='correct_unit' then
        -- Corrección de una recepción mal hecha: solo administrador, con justificación, y deja antes/después en workshop_events.
        perform public.erp_assert_permission('users.manage');
        if length(coalesce(v_reason,''))<3 then raise exception 'workshop_reason_required'; end if;
        if v_unit.asset_kind<>'computer' then raise exception 'workshop_computer_required'; end if;
        if p_payload ? 'costCop' and nullif(p_payload->>'costCop','') is not null then
          if v_unit.purchase_id is not null then raise exception 'workshop_cost_owned_by_purchase'; end if;
          if (p_payload->>'costCop') !~ '^\d{1,15}$' then raise exception 'workshop_cost_invalid'; end if;
          update public.product_units set acquisition_cost_cop=(p_payload->>'costCop')::bigint where id=v_id;
        end if;
        if coalesce((p_payload->>'costPending')::boolean,false) then
          if v_unit.purchase_id is not null then raise exception 'workshop_cost_owned_by_purchase'; end if;
          update public.product_units set acquisition_cost_cop=null where id=v_id;
        end if;
        if p_payload ? 'lotId' then
          if nullif(p_payload->>'lotId','') is not null and not exists(select 1 from public.auction_lots where id=(p_payload->>'lotId')::uuid) then raise exception 'workshop_lot_missing'; end if;
          update public.product_units set auction_lot_id=nullif(p_payload->>'lotId','')::uuid where id=v_id;
        end if;
        if nullif(p_payload->>'condition','') is not null then
          if p_payload->>'condition' not in('good','fair','bad') then raise exception 'workshop_condition_invalid'; end if;
          update public.product_units set preliminary_condition=p_payload->>'condition' where id=v_id;
        end if;
        v_location:=nullif(p_payload->>'locationId','')::uuid;
        if v_location is not null then
          if not exists(select 1 from public.workshop_locations where id=v_location and active) then raise exception 'workshop_location_inactive'; end if;
          update public.product_units set location_id=v_location where id=v_id or installed_in_unit_id=v_id;
        end if;
        if p_payload ? 'serial' then
          update public.product_units set serial_number=nullif(btrim(p_payload->>'serial'),'') where id=v_id;
        end if;
        -- La evidencia queda como una versión nueva con los datos de identificación corregidos.
        select id,snapshot into v_target,v_snapshot from public.workshop_receipts where unit_id=v_id order by created_at desc,id desc limit 1;
        -- 2026-12-30: también tipo de equipo (portátil/torre) y estado físico (nuevo, bueno, regular, malo).
        if p_payload ? 'deviceType' and p_payload->>'deviceType' not in ('laptop','desktop') then raise exception 'workshop_device_type_invalid'; end if;
        if p_payload ? 'physical' and p_payload->>'physical' not in ('new','good','fair','bad') then raise exception 'workshop_physical_invalid'; end if;
        if found and (p_payload ?| array['brand','model','serial','source','deviceType','physical']) then
          insert into public.workshop_receipts(unit_id,snapshot,correction_of,reason,created_by)
          values(v_id,v_snapshot||coalesce((select jsonb_object_agg(k,btrim(p_payload->>k)) from unnest(array['brand','model','serial','source','deviceType','physical']) k where p_payload ? k),'{}'::jsonb)
            ||case when p_payload->>'deviceType'='desktop' then '{"screenType":"external","screenInches":null}'::jsonb when p_payload->>'deviceType'='laptop' and v_snapshot->>'screenType'='external' then '{"screenType":"unknown"}'::jsonb else '{}'::jsonb end,
            v_target,v_reason,v_actor);
        end if;
        if jsonb_typeof(p_payload->'components')='array' and jsonb_array_length(p_payload->'components')>0 then
          for v_item in select * from jsonb_array_elements(p_payload->'components') loop
            update public.product_units set component_attributes=component_attributes||coalesce((
              select jsonb_object_agg(a.key,a.value) from jsonb_each(v_item->'attributes') a
              where a.key in('capacityGb','generation','formFactor','technology','interface','connector','voltage','current','watts')),'{}'::jsonb)
            where id=(v_item->>'id')::uuid and installed_in_unit_id=v_id;
            if not found then raise exception 'workshop_component_not_installed'; end if;
          end loop;
          update public.product_units set spec_overrides=spec_overrides || jsonb_build_object('ramGb',(select case when count(*) filter(where component_attributes->>'capacityGb' is null)>0 then null else coalesce(sum((component_attributes->>'capacityGb')::numeric),0) end from public.product_units where installed_in_unit_id=v_id and asset_kind='ram')),
            status=case when status='available' then 'inspection' else status end,
            workshop_phase=case when workshop_phase='ready' then 'final_check' else workshop_phase end where id=v_id;
        end if;
      elsif p_action='part_review' then
        -- Verificación de una pieza en la revisión técnica: coincide, se corrige, requiere cambio (pendiente) o ya se cambió.
        if v_unit.asset_kind<>'computer' then raise exception 'workshop_computer_required'; end if;
        v_verdict:=p_payload->>'verdict'; v_kind:=p_payload->>'kind'; v_note:=nullif(btrim(coalesce(p_payload->>'note','')),'');
        if v_verdict is null or v_verdict not in('confirmed','corrected','replace','replaced') then raise exception 'workshop_review_verdict_invalid'; end if;
        if v_kind is null or v_kind not in('ram','storage','charger','battery','screen','mouse','case','keyboard','usb','wifi','bluetooth','other') then raise exception 'workshop_component_kind_invalid'; end if;
        if v_verdict in('corrected','replace') and length(coalesce(v_note,''))<3 then raise exception 'workshop_review_note_required'; end if;
        if v_note is not null and length(v_note)>1000 then raise exception 'workshop_review_note_required'; end if;
        v_component:=null;
        if nullif(p_payload->>'componentId','') is not null then
          select * into v_component from public.product_units where id=(p_payload->>'componentId')::uuid for update;
          if not found or v_component.asset_kind<>v_kind then raise exception 'workshop_component_missing'; end if;
          if v_verdict in('confirmed','corrected','replace') and v_component.installed_in_unit_id is distinct from v_id then raise exception 'workshop_component_not_installed'; end if;
          v_review_target:=v_component.id::text;
        elsif v_verdict in('confirmed','corrected') then raise exception 'workshop_component_missing';
        else
          -- Pieza que falta (sin componente): el seguimiento se identifica con un código propio que se reutiliza al resolverla.
          v_review_target:=coalesce(nullif(p_payload->>'target',''),'new:'||gen_random_uuid()::text);
          if v_review_target !~ '^new:[0-9a-f-]{36}$' then raise exception 'workshop_review_target_invalid'; end if;
        end if;
        v_attrs:='{}'::jsonb;
        if v_verdict='corrected' then
          v_attrs:=coalesce(p_payload->'attributes','{}'::jsonb);
          if jsonb_typeof(v_attrs)<>'object' or v_attrs='{}'::jsonb or exists(select 1 from jsonb_object_keys(v_attrs) k where k not in('capacityGb','generation','formFactor','technology','interface','connector','voltage','current','watts','notes')) then raise exception 'workshop_review_attributes_invalid'; end if;
          update public.product_units set component_attributes=component_attributes||v_attrs where id=v_component.id;
          if v_kind='ram' then
            update public.product_units set spec_overrides=spec_overrides||jsonb_build_object('ramGb',(
              select case when count(*)=0 or count(*) filter(where component_attributes->>'capacityGb' is null)>0 then null else sum((component_attributes->>'capacityGb')::numeric) end
              from public.product_units where installed_in_unit_id=v_id and asset_kind='ram')) where id=v_id;
          end if;
        end if;
        if v_verdict='replaced' then
          if not exists(select 1 from public.product_units where id=nullif(p_payload->>'replacementId','')::uuid and installed_in_unit_id=v_id and asset_kind=v_kind) then raise exception 'workshop_replacement_not_installed'; end if;
        elsif nullif(p_payload->>'replacementId','') is not null then
          if not exists(select 1 from public.product_units where id=(p_payload->>'replacementId')::uuid and asset_kind=v_kind and installed_in_unit_id is null and status<>'retired') then raise exception 'workshop_replacement_invalid'; end if;
        end if;
        -- Repuesto por comprar: se reserva ya un código del tipo de pieza (STUB, STUM…); la etiqueta se pega cuando llegue.
        select replacement_code into v_reserved from public.workshop_part_reviews where unit_id=v_id and target=v_review_target order by created_at desc,id desc limit 1;
        if v_verdict<>'replace' or nullif(p_payload->>'replacementId','') is not null then v_reserved:=null; end if;
        if v_verdict='replace' and coalesce((p_payload->>'reserveCode')::boolean,false) and nullif(p_payload->>'replacementId','') is null
           and (v_reserved is null or not exists(select 1 from public.workshop_qr_labels where code=v_reserved and state in('free','assigned'))) then
          v_reserved:=public.erp_next_kind_code(v_kind);
          insert into public.workshop_qr_labels(batch_id,code,kind,state,created_by) values(gen_random_uuid(),v_reserved,v_kind,'free',v_actor);
        end if;
        insert into public.workshop_part_reviews(unit_id,target,kind,component_id,verdict,note,observed,replacement_id,replacement_note,replacement_code,operation_id,actor_id)
        values(v_id,v_review_target,v_kind,v_component.id,v_verdict,v_note,v_attrs,nullif(p_payload->>'replacementId','')::uuid,nullif(left(btrim(coalesce(p_payload->>'replacementNote','')),300),''),v_reserved,p_key,v_actor);
        update public.product_units set notes=notes where id=v_id;
      elsif p_action='extra_work' then
        -- Arreglo adicional ocasional: nombre y valor libres; su valor entra al costo del equipo (libro de costos).
        if v_unit.asset_kind<>'computer' then raise exception 'workshop_computer_required'; end if;
        if length(btrim(coalesce(p_payload->>'name','')))<3 or length(btrim(p_payload->>'name'))>120 then raise exception 'workshop_extra_name_required'; end if;
        if coalesce(p_payload->>'amountCop','') !~ '^[1-9][0-9]{0,14}$' then raise exception 'workshop_extra_amount_invalid'; end if;
        insert into public.cost_entries(cost_number,entry_kind,category,product_unit_id,description,amount_cop,reference_type,reference_id,created_by)
        values('CST-'||lpad(nextval('public.cost_entry_number_seq')::text,6,'0'),'cost','repair',v_id,'Arreglo adicional: '||btrim(p_payload->>'name'),(p_payload->>'amountCop')::bigint,'workshop_extra',p_key,v_actor);
        update public.product_units set notes=notes where id=v_id;
      elsif p_action='extra_work_reverse' then
        perform public.erp_assert_permission('users.manage');
        if length(coalesce(v_reason,''))<3 then raise exception 'workshop_reason_required'; end if;
        select * into v_old_cost from public.cost_entries where id=nullif(p_payload->>'costEntryId','')::uuid and product_unit_id=v_id and reference_type='workshop_extra' and entry_kind='cost' for update;
        if not found then raise exception 'workshop_extra_missing'; end if;
        if exists(select 1 from public.cost_entries c where c.reversal_of_id=v_old_cost.id) then raise exception 'workshop_extra_already_reversed'; end if;
        insert into public.cost_entries(cost_number,entry_kind,category,product_unit_id,description,amount_cop,reference_type,reference_id,reversal_of_id,created_by)
        values('CST-'||lpad(nextval('public.cost_entry_number_seq')::text,6,'0'),'reversal',v_old_cost.category,v_id,'Reverso de arreglo adicional: '||v_reason,-v_old_cost.amount_cop,v_old_cost.reference_type,v_old_cost.reference_id,v_old_cost.id,v_actor);
        update public.product_units set notes=notes where id=v_id;
      elsif p_action='repair_send' then
        -- Reparación mayor (pantalla, placa...): el equipo sale del flujo de revisión hasta que vuelve con lo hecho anotado.
        if v_unit.asset_kind<>'computer' then raise exception 'workshop_computer_required'; end if;
        if length(coalesce(v_reason,''))<3 then raise exception 'workshop_reason_required'; end if;
        if v_unit.workshop_phase='repair' then raise exception 'workshop_already_in_repair'; end if;
        update public.product_units set workshop_phase='repair',status=case when status='available' then 'inspection' else status end where id=v_id;
      elsif p_action='repair_return' then
        if v_unit.asset_kind<>'computer' then raise exception 'workshop_computer_required'; end if;
        if length(coalesce(v_reason,''))<3 then raise exception 'workshop_reason_required'; end if;
        if v_unit.workshop_phase is distinct from 'repair' then raise exception 'workshop_not_in_repair'; end if;
        -- Tras tocar el hardware se exige comprobar otra vez los controles obligatorios.
        insert into public.workshop_checks(unit_id,code,result,note,actor_id)
          select v_id,code,'failed','Pendiente de repetir después de reparación',v_actor from public.workshop_check_definitions where active and required;
        update public.product_units set workshop_phase='technical' where id=v_id;
      elsif p_action='configuration' then
        if v_unit.asset_kind<>'computer' or jsonb_typeof(p_payload->'configuration')<>'object' then raise exception 'workshop_configuration_invalid'; end if;
        if exists(select 1 from jsonb_object_keys(p_payload->'configuration') k where k not in('cpu','screen','ramGeneration','ramFormFactor','storageInterfaces','chargerVoltage','chargerConnector')) then raise exception 'workshop_configuration_key_invalid'; end if;
        update public.product_units set spec_overrides=spec_overrides||(p_payload->'configuration'),status=case when status='available' then 'inspection' else status end,
          workshop_phase=case when workshop_phase='ready' then 'final_check' else workshop_phase end where id=v_id;
      elsif p_action='check' then
        insert into public.workshop_checks(unit_id,code,result,note,actor_id) values(v_id,p_payload->>'code',p_payload->>'result',p_payload->>'note',v_actor);
        update public.product_units set status=case when status='available' then 'inspection' else status end,
          workshop_phase=case when workshop_phase='ready' then 'final_check' else workshop_phase end,
          final_battery=case when p_payload->>'code'='battery' then jsonb_build_object('result',p_payload->>'result','note',p_payload->>'note','testedAt',now()) else final_battery end where id=v_id;
      elsif p_action='software' then
        insert into public.workshop_software(unit_id,name,edition,version,installed,tested,notes,actor_id)
        values(v_id,p_payload->>'name',p_payload->>'edition',p_payload->>'softwareVersion',(p_payload->>'installed')::boolean,coalesce((p_payload->>'tested')::boolean,false),p_payload->>'notes',v_actor);
        update public.product_units set notes=notes where id=v_id;
      elsif p_action='component_test' then
        if v_unit.asset_kind='computer' or v_unit.installed_in_unit_id is not null then raise exception 'workshop_loose_component_required'; end if;
        update public.product_units set component_condition=p_payload->>'condition' where id=v_id;
      elsif p_action='component_move' then
        if v_unit.asset_kind<>'computer' then raise exception 'workshop_computer_required'; end if;
        select * into v_component from public.product_units where id=(p_payload->>'componentId')::uuid;
        if not found or v_component.asset_kind='computer' then raise exception 'workshop_component_missing'; end if;
        if v_component.row_version<>coalesce((p_payload->>'componentVersion')::bigint,-1) then raise exception 'workshop_version_conflict'; end if;
        if length(coalesce(v_reason,''))<3 then raise exception 'workshop_reason_required'; end if;
        if p_payload->>'reversalOf' is not null then
          select * into v_event from public.workshop_events where id=(p_payload->>'reversalOf')::uuid;
          if not found or v_event.unit_id<>v_id or v_event.event_type<>'component_move' or v_event.after_data->>'componentId'<>v_component.id::text or v_event.after_data->>'direction'=p_payload->>'direction' then raise exception 'workshop_invalid_reversal'; end if;
        end if;
        if p_payload->>'direction'='install' then
          if v_component.installed_in_unit_id is not null or v_component.component_condition<>'functional' or v_component.status='retired' then raise exception 'workshop_component_unavailable'; end if;
          v_cost:=null;
          if coalesce(v_component.acquisition_cost_cop,0)>0 then
            insert into public.cost_entries(cost_number,entry_kind,category,product_unit_id,description,amount_cop,reference_type,reference_id,created_by)
            values('CST-'||lpad(nextval('public.cost_entry_number_seq')::text,6,'0'),'cost','spare_part',v_id,'Instalación componente '||v_component.unit_code,v_component.acquisition_cost_cop,'workshop_component',v_component.id,v_actor) returning id into v_cost;
          end if;
          update public.product_units set installed_in_unit_id=v_id,location_id=v_unit.location_id,component_cost_entry_id=v_cost where id=v_component.id;
        elsif p_payload->>'direction'='remove' then
          if v_component.installed_in_unit_id is distinct from v_id then raise exception 'workshop_component_not_installed'; end if;
          v_location:=nullif(p_payload->>'locationId','')::uuid;
          if not exists(select 1 from public.workshop_locations where id=v_location and active) then raise exception 'workshop_location_required'; end if;
          if v_component.component_cost_entry_id is not null then
            select * into v_old_cost from public.cost_entries where id=v_component.component_cost_entry_id;
            insert into public.cost_entries(cost_number,entry_kind,category,product_unit_id,description,amount_cop,reference_type,reference_id,reversal_of_id,created_by)
            values('CST-'||lpad(nextval('public.cost_entry_number_seq')::text,6,'0'),'reversal',v_old_cost.category,v_id,'Retiro componente '||v_component.unit_code,-v_old_cost.amount_cop,v_old_cost.reference_type,v_old_cost.reference_id,v_old_cost.id,v_actor);
          end if;
          update public.product_units set installed_in_unit_id=null,location_id=v_location,component_condition=coalesce(p_payload->>'condition','untested'),component_cost_entry_id=null where id=v_component.id;
        else raise exception 'workshop_direction_invalid'; end if;
        -- Cambiar hardware invalida los controles anteriores: se exige comprobar otra vez.
        insert into public.workshop_checks(unit_id,code,result,note,actor_id)
          select v_id,code,'failed','Pendiente de repetir después de cambio de componentes',v_actor from public.workshop_check_definitions where active and required;
        update public.product_units set status=case when status='available' then 'inspection' else status end,workshop_phase=case when workshop_phase='repair' then 'repair' else 'technical' end,
          spec_overrides=spec_overrides || jsonb_build_object('ramGb',(select case when count(*) filter(where component_attributes->>'capacityGb' is null)>0 then null else coalesce(sum((component_attributes->>'capacityGb')::numeric),0) end from public.product_units where installed_in_unit_id=v_id and asset_kind='ram')) where id=v_id;
        insert into public.inventory_movements(unit_id,product_id,movement_type,from_status,to_status,created_by,reason,metadata)
        values(v_component.id,v_component.product_id,'adjustment',v_component.status,v_component.status,v_actor,v_reason,
          jsonb_build_object('direction',p_payload->>'direction','computerId',v_id,'fromInstalledIn',v_component.installed_in_unit_id,'fromLocation',v_component.location_id,'operationId',p_key));
      else raise exception 'workshop_action_unknown'; end if;
      select to_jsonb(u) into v_snapshot from public.product_units u where id=v_id;
      insert into public.workshop_events(unit_id,event_type,before_data,after_data,reason,reversal_of,operation_id,actor_id)
      values(v_id,p_action,v_before,v_snapshot||p_payload,v_reason,nullif(p_payload->>'reversalOf','')::uuid,p_key,v_actor);
      v_result:=jsonb_build_object('unitId',v_id,'version',v_snapshot->'row_version');
    end if;
  end if;
  insert into public.workshop_operations(id,actor_id,action,payload,result) values(p_key,v_actor,p_action,p_payload,v_result);
  insert into public.audit_events(actor_type,actor_ref,channel,operation,entity_type,entity_id,metadata)
    values('web_admin',v_actor::text,'web','workshop.'||p_action,'workshop_operation',p_key,jsonb_build_object('operationId',p_key));
  perform set_config('erp.workshop_write','off',true);
  return v_result;
end $function$;

-- 5. Lectura del taller: también reconoce etiquetas de pieza (STUM-, STUD-, STUB-…) para abrir su ficha o registrarlas.
CREATE OR REPLACE FUNCTION public.erp_workshop_read(p_unit_id uuid DEFAULT NULL::uuid, p_search text DEFAULT ''::text, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_unit jsonb; v_result jsonb; begin
  perform public.erp_assert_permission('inventory.read');
  if p_offset<0 or p_offset>100000 then raise exception 'workshop_offset_invalid'; end if;
  select to_jsonb(u) into v_unit from public.product_units u where id=p_unit_id;
  select jsonb_build_object(
    'enabled',(select enabled from public.erp_workshop_settings where id),
    'unit',v_unit,
    'locations',coalesce((select jsonb_agg(to_jsonb(l) order by code) from public.workshop_locations l),'[]'),
    'definitions',coalesce((select jsonb_agg(to_jsonb(d) order by code) from public.workshop_check_definitions d),'[]'),
    'units',coalesce((select jsonb_agg(to_jsonb(u)) from (select * from public.product_units where workshop_managed and (coalesce(p_search,'')='' or unit_code ilike '%'||p_search||'%' or serial_number ilike '%'||p_search||'%') order by received_at desc,id limit 50 offset p_offset) u),'[]'),
    'components',coalesce((select jsonb_agg(to_jsonb(c)) from(select * from public.product_units where asset_kind<>'computer' and (installed_in_unit_id=p_unit_id or installed_in_unit_id is null) order by installed_in_unit_id nulls last,unit_code limit 200) c),'[]'),
    'receipts',coalesce((select jsonb_agg(to_jsonb(r) order by created_at) from public.workshop_receipts r where unit_id=p_unit_id),'[]'),
    'events',coalesce((select jsonb_agg(to_jsonb(e)) from(select * from public.workshop_events where unit_id=p_unit_id order by created_at desc limit 100) e),'[]'),
    'checks',coalesce((select jsonb_agg(to_jsonb(c)) from(select distinct on(code) * from public.workshop_checks where unit_id=p_unit_id order by code,created_at desc,id desc) c),'[]'),
    'software',coalesce((select jsonb_agg(to_jsonb(s)) from(select * from public.workshop_software where unit_id=p_unit_id order by created_at desc limit 100) s),'[]'),
    'usb',coalesce((select jsonb_agg(to_jsonb(t) order by code) from public.workshop_usb_tools t),'[]'),
    'qr',case when upper(btrim(p_search)) ~ '^STU(SB|BT|[DMCBPWRFTO])?-[0-9]{4,}$' then (select to_jsonb(q) from public.workshop_qr_labels q where code=upper(btrim(p_search))) else null end
  ) into v_result;
  return v_result;
end $function$;

do $$ declare f text; begin
  foreach f in array array['erp_reception_draft_save(text,jsonb,bigint)','erp_reception_draft_mark_physical(text)','erp_reception_draft_cancel(text,text,boolean)',
    'erp_reception_draft_transfer(text,text)','erp_draft_photo_add(text,text,text,integer)','erp_draft_photos(text)','erp_draft_photo_remove(uuid)',
    'erp_draft_photos_to_purge()','erp_draft_photos_mark_purged(uuid[])'] loop
    execute format('revoke all on function public.%s from public,anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
revoke all on function public.erp_workshop_command(text,jsonb,uuid) from public,anon;
grant execute on function public.erp_workshop_command(text,jsonb,uuid) to authenticated;

commit;
