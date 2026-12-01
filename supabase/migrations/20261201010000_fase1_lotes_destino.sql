-- FASE 1 · Lote de compra enlazado a cada equipo y pieza, control de costos del lote y destino del equipo.
-- Decisiones del dueño (2026-12-01, docs/erp/19): costo «pendiente» permitido (nulo ≠ 0), «Malo» ya no manda a la fase Bodega
-- (Bodega es una ubicación) y el destino se decide con motivo.
-- Aditiva: columnas nulas, tabla nueva y funciones reemplazadas. No reescribe filas existentes (las unidades en 'warehouse' se conservan).
-- Rollback: restaurar erp_workshop_command de 20261119010000_no_compat_checks.sql y erp_workshop_guard_unit de 20261118010000_part_reviews.sql;
-- las columnas y la tabla nuevas pueden quedarse (nulas / sin uso).
begin;

alter table public.product_units add column if not exists auction_lot_id uuid references public.auction_lots(id) on delete restrict;
alter table public.product_units add column if not exists disposition text;
do $$ begin
  if not exists(select 1 from pg_constraint where conname='product_units_disposition_check') then
    alter table public.product_units add constraint product_units_disposition_check check (disposition is null or disposition in('repair','parts','as_is','scrap'));
  end if;
end $$;
create index if not exists product_units_auction_lot on public.product_units(auction_lot_id) where auction_lot_id is not null;

alter table public.auction_lots add column if not exists received_on date;
alter table public.auction_lots add column if not exists extra_costs_cop bigint not null default 0;
alter table public.auction_lots add column if not exists status text not null default 'open';
do $$ begin
  if not exists(select 1 from pg_constraint where conname='auction_lots_extra_costs_range') then
    alter table public.auction_lots add constraint auction_lots_extra_costs_range check (extra_costs_cop between 0 and 999999999999);
  end if;
  if not exists(select 1 from pg_constraint where conname='auction_lots_status_check') then
    alter table public.auction_lots add constraint auction_lots_status_check check (status in('open','closed'));
  end if;
end $$;

-- Cambios del lote (cantidad esperada, gastos, fecha de recepción, cierre): solo se agregan, nunca se editan ni borran.
create table if not exists public.auction_lot_events (
  id uuid primary key default gen_random_uuid(),
  lot_id uuid not null references public.auction_lots(id) on delete restrict,
  operation_id uuid not null unique,
  before_data jsonb not null,
  after_data jsonb not null,
  payload jsonb not null,
  reason text not null check (length(btrim(reason)) between 3 and 1000),
  actor_id uuid not null references public.profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists auction_lot_events_lot on public.auction_lot_events(lot_id,created_at desc);
alter table public.auction_lot_events enable row level security;
revoke all on table public.auction_lot_events from anon, authenticated;
grant select on table public.auction_lot_events to authenticated;
drop policy if exists auction_lot_events_admin_read on public.auction_lot_events;
create policy auction_lot_events_admin_read on public.auction_lot_events for select to authenticated using (public.erp_has_permission('users.manage'));
drop trigger if exists workshop_immutable on public.auction_lot_events;
create trigger workshop_immutable before update or delete on public.auction_lot_events for each row execute function public.erp_workshop_immutable();

-- Resumen del lote: lo recibido y la diferencia entre lo pagado y lo asignado a cada unidad. Costo nulo = pendiente; 0 = sin costo.
create or replace function public.erp_auction_lot_stats(p_lot_ids uuid[])
returns table(lot_id uuid, computers integer, components integer, assigned_cop text, pending_cost integer, zero_cost integer, difference_cop text)
language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  perform public.erp_assert_permission('users.manage');
  if coalesce(array_length(p_lot_ids,1),0)>100 then raise exception 'auction_invalid_request'; end if;
  return query
  select l.id,
    count(u.id) filter(where u.asset_kind='computer')::integer,
    count(u.id) filter(where u.asset_kind<>'computer')::integer,
    coalesce(sum(u.acquisition_cost_cop),0)::text,
    count(u.id) filter(where u.acquisition_cost_cop is null)::integer,
    count(u.id) filter(where u.acquisition_cost_cop=0)::integer,
    (l.total_price_cop+l.extra_costs_cop-coalesce(sum(u.acquisition_cost_cop),0))::text
  from public.auction_lots l left join public.product_units u on u.auction_lot_id=l.id
  where l.id=any(p_lot_ids) group by l.id;
end $$;
revoke all on function public.erp_auction_lot_stats(uuid[]) from public,anon;
grant execute on function public.erp_auction_lot_stats(uuid[]) to authenticated;

-- Lotes abiertos para elegir en la recepción: quien recibe ve número, proveedor y avance, nunca precios.
create or replace function public.erp_auction_lots_open()
returns table(id uuid, lot_number text, supplier_name text, purchased_on date, expected integer, received integer)
language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  perform public.erp_assert_permission('inventory.manage');
  return query
  select l.id,l.lot_number,l.supplier_name,l.purchased_on,l.machines,
    (select count(*)::integer from public.product_units u where u.auction_lot_id=l.id and u.asset_kind='computer')
  from public.auction_lots l where l.status='open' order by l.created_at desc limit 50;
end $$;
revoke all on function public.erp_auction_lots_open() from public,anon;
grant execute on function public.erp_auction_lots_open() to authenticated;

-- Ajustes del lote con motivo. Idempotente por clave; la misma clave con otros datos se rechaza.
create or replace function public.erp_auction_lot_update(p_lot uuid, p_payload jsonb, p_key uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_actor uuid:=auth.uid(); l public.auction_lots%rowtype; v_after public.auction_lots%rowtype; e public.auction_lot_events%rowtype; v_reason text:=nullif(btrim(p_payload->>'reason'),'');
begin
  perform public.erp_assert_permission('users.manage');
  if p_key is null or p_lot is null or p_payload is null or jsonb_typeof(p_payload)<>'object' or octet_length(p_payload::text)>4000
     or exists(select 1 from jsonb_object_keys(p_payload) k where k<>all(array['machines','extraCostsCop','receivedOn','status','reason'])) then
    raise exception 'auction_invalid_request';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_key::text,733));
  select * into e from public.auction_lot_events where operation_id=p_key;
  if found then
    if e.payload<>p_payload or e.actor_id<>v_actor or e.lot_id<>p_lot then raise exception 'auction_idempotency_conflict'; end if;
    return e.after_data;
  end if;
  if v_reason is null or length(v_reason)<3 then raise exception 'auction_reason_required'; end if;
  select * into l from public.auction_lots where id=p_lot for update;
  if not found then raise exception 'auction_lot_missing'; end if;
  begin
    update public.auction_lots set
      machines=coalesce((p_payload->>'machines')::integer,machines),
      extra_costs_cop=coalesce((p_payload->>'extraCostsCop')::bigint,extra_costs_cop),
      received_on=case when p_payload ? 'receivedOn' then nullif(p_payload->>'receivedOn','')::date else received_on end,
      status=coalesce(p_payload->>'status',status)
    where id=p_lot returning * into v_after;
  exception when check_violation or invalid_text_representation or numeric_value_out_of_range or invalid_datetime_format then raise exception 'auction_invalid_request';
  end;
  insert into public.auction_lot_events(lot_id,operation_id,before_data,after_data,payload,reason,actor_id)
    values(p_lot,p_key,to_jsonb(l)-'payload',to_jsonb(v_after)-'payload',p_payload,v_reason,v_actor);
  insert into public.audit_events(actor_type,actor_ref,channel,operation,entity_type,entity_id,metadata)
    values('web_admin',v_actor::text,'web','auction_lot.update','auction_lot',p_lot,jsonb_build_object('operationId',p_key,'reason',v_reason));
  return to_jsonb(v_after)-'payload';
end $$;
revoke all on function public.erp_auction_lot_update(uuid,jsonb,uuid) from public,anon;
grant execute on function public.erp_auction_lot_update(uuid,jsonb,uuid) to authenticated;

create or replace function public.erp_workshop_guard_unit() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if tg_op='UPDATE' then new.row_version:=old.row_version+1; end if;
  if current_setting('erp.workshop_write',true) is distinct from 'on' then
    if tg_op='INSERT' and (new.workshop_managed or new.asset_kind<>'computer' or new.installed_in_unit_id is not null or new.auction_lot_id is not null or new.disposition is not null) then raise exception 'workshop_use_command'; end if;
    if tg_op='UPDATE' and (new.asset_kind is distinct from old.asset_kind or new.installed_in_unit_id is distinct from old.installed_in_unit_id
      or new.workshop_managed is distinct from old.workshop_managed or new.workshop_phase is distinct from old.workshop_phase
      or new.location_id is distinct from old.location_id or new.component_condition is distinct from old.component_condition
      or new.component_attributes is distinct from old.component_attributes or new.component_cost_entry_id is distinct from old.component_cost_entry_id
      or new.final_battery is distinct from old.final_battery or new.preliminary_condition is distinct from old.preliminary_condition
      or new.auction_lot_id is distinct from old.auction_lot_id or new.disposition is distinct from old.disposition
      or (old.workshop_managed and new.spec_overrides is distinct from old.spec_overrides)) then raise exception 'workshop_use_command'; end if;
  end if;
  if new.asset_kind<>'computer' then
    if new.status in('available','reserved','sold') or new.product_id is not null then
      raise exception 'workshop_component_not_commercial';
    end if;
    if new.installed_in_unit_id is not null and not exists(select 1 from public.product_units where id=new.installed_in_unit_id and asset_kind='computer') then
      raise exception 'workshop_invalid_component_parent';
    end if;
  elsif new.installed_in_unit_id is not null then raise exception 'workshop_computer_cannot_be_installed'; end if;
  if new.status in('available','reserved','sold') and new.product_id is null then raise exception 'workshop_product_required'; end if;
  if new.component_attributes ? 'capacityGb' and jsonb_typeof(new.component_attributes->'capacityGb')<>'null' then
    if jsonb_typeof(new.component_attributes->'capacityGb')<>'number' or (new.component_attributes->>'capacityGb')::numeric<=0 or (new.component_attributes->>'capacityGb')::numeric>100000 then raise exception 'workshop_capacity_invalid'; end if;
  end if;
  if new.asset_kind='ram' and new.component_attributes->>'generation' is not null and new.component_attributes->>'generation' not in('DDR2','DDR3','DDR3L','DDR4','DDR5') then raise exception 'workshop_generation_invalid'; end if;
  if new.workshop_managed and (new.status in('available','reserved') or (new.status='sold' and (tg_op='INSERT' or old.status is distinct from 'sold'))) then
    if new.workshop_phase<>'ready' or new.workshop_phase is null then raise exception 'workshop_not_ready'; end if;
    if public.erp_workshop_pending_parts(new.id)>0 then raise exception 'workshop_parts_pending'; end if;
    if exists(select 1 from public.workshop_check_definitions d where d.active and d.required and not exists(
      select 1 from (select c.result from public.workshop_checks c where c.unit_id=new.id and c.code=d.code order by c.created_at desc,c.id desc limit 1) c
      where c.result in('passed','not_applicable'))) then raise exception 'workshop_required_checks_missing'; end if;
  end if;
  return new;
end $$;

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
  v_reason text:=nullif(btrim(p_payload->>'reason'),''); v_phase text; v_before jsonb; v_kind text; v_verdict text; v_note text; v_attrs jsonb; v_review_target text; v_reserved text; v_lot public.auction_lots%rowtype;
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
        insert into public.workshop_receipts(unit_id,snapshot,created_by) values(v_id,v_snapshot,v_actor);
        update public.workshop_qr_labels set state='assigned',unit_id=v_id,assigned_at=now() where id=v_label.id;
        for v_item in select value from jsonb_array_elements(coalesce(v_snapshot->'components','[]')) loop
          if v_item->>'kind' not in('ram','storage','charger','battery','screen','mouse','case','keyboard','usb','wifi','bluetooth','other') then raise exception 'workshop_component_kind_invalid'; end if;
          insert into public.product_units(unit_code,asset_kind,installed_in_unit_id,component_attributes,component_condition,acquisition_cost_cop,location_id,workshop_managed,created_by)
          values(public.erp_next_kind_code(v_item->>'kind'),v_item->>'kind',v_id,v_item-'kind','untested',0,v_location,true,v_actor) returning id into v_target;
          insert into public.inventory_movements(unit_id,movement_type,to_status,created_by,metadata)
          values(v_target,'receipt','received',v_actor,jsonb_build_object('receivedInstalledIn',v_id,'costIncludedInParent',true,'operationId',p_key));
          insert into public.workshop_qr_labels(batch_id,code,kind,state,unit_id,created_by,assigned_at)
          select gen_random_uuid(),unit_code,asset_kind,'assigned',id,v_actor,now() from public.product_units where id=v_target;
        end loop;
        update public.product_units set spec_overrides=spec_overrides||jsonb_build_object('ramGb',(
          select case when count(*)=0 or count(*) filter(where component_attributes->>'capacityGb' is null)>0 then null else sum((component_attributes->>'capacityGb')::numeric) end
          from public.product_units where installed_in_unit_id=v_id and asset_kind='ram')) where id=v_id;
      else
        if p_payload->>'kind' not in('ram','storage','charger','battery','screen','mouse','case','keyboard','usb','wifi','bluetooth','other') then raise exception 'workshop_component_kind_invalid'; end if;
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
        if found and (p_payload ?| array['brand','model','serial','source']) then
          insert into public.workshop_receipts(unit_id,snapshot,correction_of,reason,created_by)
          values(v_id,v_snapshot||coalesce((select jsonb_object_agg(k,btrim(p_payload->>k)) from unnest(array['brand','model','serial','source']) k where p_payload ? k),'{}'::jsonb),v_target,v_reason,v_actor);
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

commit;
notify pgrst, 'reload schema';
