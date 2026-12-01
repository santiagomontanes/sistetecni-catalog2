-- FASE 1 · Borradores de recepción: autoguardado, reserva del QR mientras alguien lo registra y piezas retiradas
-- confirmadas antes de cerrar la recepción. La reserva vence por inactividad (8 h) para no bloquear etiquetas olvidadas.
-- Aditiva: tabla nueva, funciones nuevas y erp_workshop_command reemplazada.
-- Rollback: restaurar erp_workshop_command de 20261201020000_fase1_recepcion_ampliada.sql; la tabla puede quedarse.
begin;

create table if not exists public.workshop_reception_drafts (
  id uuid primary key default gen_random_uuid(),
  label_id uuid not null references public.workshop_qr_labels(id) on delete restrict,
  qr_code text not null,
  owner_id uuid not null references public.profiles(id),
  station_link_id uuid,
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload)='object' and octet_length(payload::text)<=80000),
  status text not null default 'open' check (status in('open','completed','cancelled','expired')),
  version bigint not null default 1,
  unit_id uuid references public.product_units(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  expires_at timestamptz not null default now()+interval '8 hours',
  closed_at timestamptz,
  closed_by uuid references public.profiles(id),
  close_reason text check (close_reason is null or length(close_reason)<=1000)
);
-- Una sola reserva vigente por etiqueta; las cerradas se conservan como historial.
create unique index if not exists workshop_reception_drafts_open on public.workshop_reception_drafts(label_id) where status='open';
create index if not exists workshop_reception_drafts_owner on public.workshop_reception_drafts(owner_id,status,updated_at desc);
alter table public.workshop_reception_drafts enable row level security;
revoke all on table public.workshop_reception_drafts from anon, authenticated;

create or replace function public.erp_reception_draft_json(d public.workshop_reception_drafts, p_with_payload boolean)
returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
  select jsonb_build_object('id',d.id,'qrCode',d.qr_code,'status',d.status,'version',d.version,'ownerId',d.owner_id,
    'ownerName',(select coalesce(p.display_name,p.email,'otro usuario') from public.profiles p where p.id=d.owner_id),
    'createdAt',d.created_at,'updatedAt',d.updated_at,'expiresAt',d.expires_at,'mine',d.owner_id=auth.uid(),
    'summary',jsonb_build_object('brand',d.payload#>>'{f,brand}','model',d.payload#>>'{f,model}','lot',d.payload#>>'{f,lot}'))
    ||case when p_with_payload then jsonb_build_object('payload',d.payload) else '{}'::jsonb end;
$$;
revoke all on function public.erp_reception_draft_json(public.workshop_reception_drafts,boolean) from public,anon,authenticated;

-- Guardar: crea la reserva si la etiqueta está libre y nadie más la tiene vigente; actualiza solo el dueño y con la versión leída.
create or replace function public.erp_reception_draft_save(p_qr text, p_payload jsonb, p_version bigint)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_actor uuid:=auth.uid(); v_label public.workshop_qr_labels%rowtype; d public.workshop_reception_drafts%rowtype;
begin
  perform public.erp_assert_permission('inventory.manage');
  if not exists(select 1 from public.erp_workshop_settings where id and enabled) then raise exception 'workshop_disabled'; end if;
  if p_payload is null or jsonb_typeof(p_payload)<>'object' or octet_length(p_payload::text)>80000 then raise exception 'workshop_draft_invalid'; end if;
  select * into v_label from public.workshop_qr_labels where code=upper(btrim(p_qr)) for update;
  if not found then raise exception 'workshop_qr_missing'; end if;
  if v_label.state<>'free' then raise exception 'workshop_qr_not_free'; end if;
  if v_label.kind<>'computer' then raise exception 'workshop_qr_kind_mismatch'; end if;
  select * into d from public.workshop_reception_drafts where label_id=v_label.id and status='open' for update;
  if found and d.owner_id<>v_actor then
    if d.expires_at>now() then raise exception 'workshop_qr_reserved'; end if;
    update public.workshop_reception_drafts set status='expired',closed_at=now(),closed_by=v_actor,close_reason='Reserva vencida; la tomó otro usuario' where id=d.id;
    d:=null;
  end if;
  if d.id is null then
    insert into public.workshop_reception_drafts(label_id,qr_code,owner_id,payload) values(v_label.id,v_label.code,v_actor,p_payload) returning * into d;
    insert into public.audit_events(actor_type,actor_ref,channel,operation,entity_type,entity_id,metadata)
      values('web_admin',v_actor::text,'web','workshop.draft_open','workshop_reception_draft',d.id,jsonb_build_object('qr',v_label.code));
  else
    if p_version is null or p_version<>d.version then raise exception 'workshop_version_conflict'; end if;
    update public.workshop_reception_drafts set payload=p_payload,version=version+1,updated_at=now(),expires_at=now()+interval '8 hours' where id=d.id returning * into d;
  end if;
  return public.erp_reception_draft_json(d,false);
end $$;

-- Leer el borrador vigente de una etiqueta: el dueño recibe su contenido; los demás, solo quién lo tiene reservado.
create or replace function public.erp_reception_draft_get(p_qr text)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare d public.workshop_reception_drafts%rowtype;
begin
  perform public.erp_assert_permission('inventory.read');
  select * into d from public.workshop_reception_drafts where qr_code=upper(btrim(p_qr)) and status='open';
  if not found then return null; end if;
  return public.erp_reception_draft_json(d,d.owner_id=auth.uid());
end $$;

-- Recepciones en proceso: las propias; el administrador ve todas.
create or replace function public.erp_reception_drafts_list()
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  perform public.erp_assert_permission('inventory.read');
  return coalesce((select jsonb_agg(public.erp_reception_draft_json(d,false) order by d.updated_at desc) from (
    select * from public.workshop_reception_drafts d where d.status='open' and (d.owner_id=auth.uid() or public.erp_has_permission('users.manage'))
    order by d.updated_at desc limit 100) d),'[]'::jsonb);
end $$;

-- Cancelar libera la etiqueta y conserva el borrador como historial. Las piezas ya registradas durante el borrador no se borran:
-- siguen en inventario con su origen anotado.
create or replace function public.erp_reception_draft_cancel(p_qr text, p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_actor uuid:=auth.uid(); d public.workshop_reception_drafts%rowtype;
begin
  perform public.erp_assert_permission('inventory.manage');
  if p_reason is null or length(btrim(p_reason))<3 then raise exception 'workshop_reason_required'; end if;
  select * into d from public.workshop_reception_drafts where qr_code=upper(btrim(p_qr)) and status='open' for update;
  if not found then raise exception 'workshop_draft_missing'; end if;
  if d.owner_id<>v_actor then perform public.erp_assert_permission('users.manage'); end if;
  update public.workshop_reception_drafts set status='cancelled',closed_at=now(),closed_by=v_actor,close_reason=btrim(p_reason) where id=d.id returning * into d;
  insert into public.audit_events(actor_type,actor_ref,channel,operation,entity_type,entity_id,metadata)
    values('web_admin',v_actor::text,'web','workshop.draft_cancel','workshop_reception_draft',d.id,jsonb_build_object('qr',d.qr_code,'reason',btrim(p_reason)));
  return public.erp_reception_draft_json(d,false);
end $$;

do $$ declare f text; begin
  foreach f in array array['erp_reception_draft_save(text,jsonb,bigint)','erp_reception_draft_get(text)','erp_reception_drafts_list()','erp_reception_draft_cancel(text,text)'] loop
    execute format('revoke all on function public.%s from public,anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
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
        if found and v_draft.owner_id<>v_actor and v_draft.expires_at>now() then raise exception 'workshop_qr_reserved'; end if;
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
        v_snapshot:=v_snapshot||jsonb_build_object('componentCodes',v_codes,'removedAtReception',v_removed);
        insert into public.workshop_receipts(unit_id,snapshot,created_by) values(v_id,v_snapshot,v_actor);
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
