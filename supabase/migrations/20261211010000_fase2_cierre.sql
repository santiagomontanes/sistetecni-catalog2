-- FASE 2 · Cierre funcional y financiero.
-- 1) Costo de cada venta congelado al vender (costo actualizado) + ajustes explícitos y auditados.
-- 2) Ficha de ranuras de RAM y conexiones de almacenamiento por equipo, con referencias por modelo (sugeridas, nunca sobrescriben).
-- 3) Planificador con restricciones técnicas (ranuras, máximo, conexiones, NVMe) y bloqueos de aprobación.
-- 4) Precio de referencia: cotización, manual, último costo y promedio histórico de compras comparables; proveedores anteriores.
-- 5) Fotos opcionales por prueba, avería, correctivo y verificación (infraestructura de fotos de la FASE 1).
-- Aditiva. No modifica ventas, unidades, movimientos ni historiales existentes. Las ventas anteriores conservan su método.
-- Rollback: drop de las funciones y disparadores nuevos; restaurar las funciones redefinidas desde 20261210020000.
begin;

-- 1. Costo congelado por venta ---------------------------------------------------------------------------------------
create table if not exists public.sale_unit_cost_snapshots (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.sales(id),
  sale_item_id uuid not null unique references public.sale_items(id),
  unit_id uuid not null references public.product_units(id),
  historic_cop bigint, transferred_out_cop bigint not null, installed_parts_cop bigint not null, direct_costs_cop bigint not null,
  updated_cost_cop bigint, provisional boolean not null, pending jsonb not null default '{}',
  captured_at timestamptz not null default now()
);
create index if not exists sale_unit_cost_snapshots_sale on public.sale_unit_cost_snapshots(sale_id);
create table if not exists public.sale_cost_adjustments (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.sales(id),
  sale_item_id uuid not null references public.sale_items(id),
  amount_cop bigint not null check (amount_cop<>0 and abs(amount_cop)<=999999999),
  resolves_pending boolean not null default false,
  reason text not null check (length(btrim(reason)) between 3 and 1000),
  operation_id uuid not null unique,
  actor_id uuid not null references public.profiles(id), created_at timestamptz not null default now()
);
do $$ declare t text; begin
  foreach t in array array['sale_unit_cost_snapshots','sale_cost_adjustments'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
    execute format('drop trigger if exists %I on public.%I', t||'_immutable', t);
    execute format('create trigger %I before update or delete on public.%I for each row execute function public.erp_workshop_immutable()', t||'_immutable', t);
  end loop;
end $$;

-- Al registrar el ítem de venta de un equipo se congela su costo actualizado (no cambia con movimientos posteriores).
create or replace function public.erp_sale_cost_snapshot() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare c jsonb;
begin
  if new.product_unit_id is null then return new; end if;
  if not exists(select 1 from public.product_units where id=new.product_unit_id and asset_kind='computer') then return new; end if;
  c:=public.erp_unit_updated_cost(new.product_unit_id);
  insert into public.sale_unit_cost_snapshots(sale_id,sale_item_id,unit_id,historic_cop,transferred_out_cop,installed_parts_cop,direct_costs_cop,updated_cost_cop,provisional,pending)
  values(new.sale_id,new.id,new.product_unit_id,(c->>'historic')::bigint,(c->>'transferredOut')::bigint,(c->>'installedParts')::bigint,(c->>'directCosts')::bigint,
    (c->>'updated')::bigint,(c->>'provisional')::boolean,coalesce(c->'pending','{}'))
  on conflict (sale_item_id) do nothing;
  return new;
end $$;
drop trigger if exists sale_items_cost_snapshot on public.sale_items;
create trigger sale_items_cost_snapshot after insert on public.sale_items for each row execute function public.erp_sale_cost_snapshot();

-- Ajuste autorizado y auditado del costo de una venta (por ejemplo, resolver un costo pendiente después de vender).
create or replace function public.erp_sale_cost_adjust(p_payload jsonb, p_key uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_item public.sale_items%rowtype; v_id uuid; v_prev public.sale_cost_adjustments%rowtype;
begin
  perform public.erp_assert_permission('profitability.manage');
  if p_key is null then raise exception 'fase2_invalid_request'; end if;
  select * into v_prev from public.sale_cost_adjustments where operation_id=p_key;
  if found then return jsonb_build_object('id',v_prev.id); end if;
  select * into v_item from public.sale_items where id=(p_payload->>'saleItemId')::uuid;
  if not found or v_item.product_unit_id is null then raise exception 'fase2_sale_item_missing'; end if;
  if length(btrim(coalesce(p_payload->>'reason','')))<3 then raise exception 'workshop_reason_required'; end if;
  insert into public.sale_cost_adjustments(sale_id,sale_item_id,amount_cop,resolves_pending,reason,operation_id,actor_id)
  values(v_item.sale_id,v_item.id,(p_payload->>'amount')::bigint,coalesce((p_payload->>'resolvesPending')::boolean,false),btrim(p_payload->>'reason'),p_key,auth.uid()) returning id into v_id;
  insert into public.audit_events(actor_type,actor_ref,channel,operation,entity_type,entity_id,metadata)
  values('web_admin',auth.uid()::text,'web','sale.cost_adjust','sale',v_item.sale_id,jsonb_build_object('saleItemId',v_item.id,'amount',p_payload->>'amount','reason',p_payload->>'reason','resolvesPending',p_payload->'resolvesPending'));
  return jsonb_build_object('id',v_id);
end $$;

-- Base de costos de ventas para el reporte: método nuevo (costo congelado) o anterior (ventas previas, sin recalcular).
-- Incluye el resumen de envío para distinguir entrega personal, descuento de la transportadora y consignación.
create or replace function public.erp_sale_cost_basis(p_sale_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  perform public.erp_assert_permission('profitability.view');
  if cardinality(p_sale_ids)>500 then raise exception 'fase2_invalid_request'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('saleId',s.id,
    'items',coalesce((select jsonb_agg(jsonb_build_object('saleItemId',i.id,'unitId',i.product_unit_id,'method',case when sn.id is null then 'legacy' else 'updated_cost' end,
        'historic',sn.historic_cop,'transferredOut',sn.transferred_out_cop,'installedParts',sn.installed_parts_cop,'directCosts',sn.direct_costs_cop,'updatedCost',sn.updated_cost_cop,
        'provisional',sn.provisional,'pending',sn.pending,'capturedAt',sn.captured_at,
        'adjustments',(select coalesce(sum(a.amount_cop),0) from public.sale_cost_adjustments a where a.sale_item_id=i.id),
        'pendingResolved',exists(select 1 from public.sale_cost_adjustments a where a.sale_item_id=i.id and a.resolves_pending),
        'afterSalesCosts',case when sn.id is null then 0 else (select coalesce(sum(c.amount_cop),0) from public.cost_entries c where c.product_unit_id=i.product_unit_id and c.category='after_sales' and c.created_at>sn.captured_at) end))
      from public.sale_items i left join public.sale_unit_cost_snapshots sn on sn.sale_item_id=i.id where i.sale_id=s.id and i.product_unit_id is not null),'[]'),
    'shipping',(select jsonb_build_object('carrier',sh.carrier,'status',sh.status,'paymentMode',sh.payment_mode,'saleValue',sh.sale_value_cop,'collected',sh.collect_cop,
        'classified',sh.transport_classified,'reviewRequired',sh.transport_review_required,
        'carrierWithheld',case when sh.transport_classified then (select coalesce(sum(t.amount_cop),0) from public.erp_shipping_transport t where t.shipment_id=sh.id and t.settlement='withheld') end,
        'expectedNet',sh.expected_net_cop,'received',sh.received_cop,
        'openDifferences',(select count(*) from public.erp_shipping_differences d where d.shipment_id=sh.id and d.status='pending'),
        'deposits',(select count(distinct a.deposit_id) from public.erp_shipping_allocations a where a.shipment_id=sh.id and a.reversed_at is null))
      from public.erp_shipments sh where sh.sale_id=s.id and sh.status<>'cancelled' order by sh.created_at desc limit 1)
  )) from public.sales s where s.id=any(p_sale_ids)),'[]');
end $$;

-- 2. Ficha de ranuras y conexiones -------------------------------------------------------------------------------
create table if not exists public.unit_hardware_profiles (
  unit_id uuid primary key references public.product_units(id),
  ram_tech text check (ram_tech is null or ram_tech in ('DDR2','DDR3','DDR3L','DDR4','DDR5','LPDDR3','LPDDR4','LPDDR4X','LPDDR5')),
  ram_soldered_gb numeric check (ram_soldered_gb is null or ram_soldered_gb between 0 and 256),
  ram_slots integer check (ram_slots is null or ram_slots between 0 and 8),
  ram_max_per_slot_gb integer check (ram_max_per_slot_gb is null or ram_max_per_slot_gb between 1 and 256),
  ram_max_total_gb integer check (ram_max_total_gb is null or ram_max_total_gb between 1 and 1024),
  ram_restrictions text check (ram_restrictions is null or length(ram_restrictions)<=500),
  ram_verification text not null default 'unknown' check (ram_verification in ('unknown','suggested','verified')),
  storage_ports jsonb not null default '[]' check (jsonb_typeof(storage_ports)='array' and jsonb_array_length(storage_ports)<=6),
  storage_integrated boolean not null default false,
  storage_restrictions text check (storage_restrictions is null or length(storage_restrictions)<=500),
  storage_verification text not null default 'unknown' check (storage_verification in ('unknown','suggested','verified')),
  notes text check (notes is null or length(notes)<=1000),
  model_key text,
  row_version integer not null default 1,
  updated_by uuid references public.profiles(id), updated_at timestamptz not null default now()
);
create table if not exists public.hardware_model_references (
  model_key text primary key check (length(model_key) between 3 and 300),
  data jsonb not null check (jsonb_typeof(data)='object'),
  source_unit_id uuid references public.product_units(id),
  verified_by uuid not null references public.profiles(id), verified_at timestamptz not null default now()
);
create table if not exists public.unit_hardware_profile_events (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references public.product_units(id),
  before_data jsonb, after_data jsonb not null, reason text,
  actor_id uuid not null references public.profiles(id), created_at timestamptz not null default now(), session_id text, station text
);
do $$ declare t text; begin
  foreach t in array array['unit_hardware_profiles','hardware_model_references','unit_hardware_profile_events'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
  end loop;
end $$;
drop trigger if exists unit_hardware_profile_events_immutable on public.unit_hardware_profile_events;
create trigger unit_hardware_profile_events_immutable before update or delete on public.unit_hardware_profile_events for each row execute function public.erp_workshop_immutable();
drop trigger if exists unit_hardware_profile_events_station on public.unit_hardware_profile_events;
create trigger unit_hardware_profile_events_station before insert on public.unit_hardware_profile_events for each row execute function public.erp_stamp_station();

-- Clave de modelo: marca|modelo|variante (la variante es opcional y la escribe el técnico).
create or replace function public.erp_model_key(p_brand text, p_model text, p_variant text) returns text
language sql immutable as $$
  select case when nullif(btrim(p_brand),'') is null or nullif(btrim(p_model),'') is null then null
    else lower(regexp_replace(btrim(p_brand),'\s+',' ','g'))||'|'||lower(regexp_replace(btrim(p_model),'\s+',' ','g'))||'|'||lower(regexp_replace(btrim(coalesce(p_variant,'')),'\s+',' ','g')) end;
$$;

-- Tipo de conexión que ocupa un disco instalado (deducido de su interfaz y formato).
create or replace function public.erp_storage_port_of(a jsonb) returns text
language sql immutable as $$
  select case when a->>'installation' in ('soldered','integrated') then 'integrated'
    when a->>'interface'='NVMe' then 'm2_nvme'
    when a->>'interface'='SATA' and coalesce(a->>'formFactor','') ~* 'm\.?2' then 'm2_sata'
    when a->>'interface' in ('SATA','IDE') then 'sata25'
    else 'unknown' end;
$$;

create or replace function public.erp_hardware_profile(p_unit uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare h public.unit_hardware_profiles%rowtype; prof jsonb; v_key text; v_ref public.hardware_model_references%rowtype;
begin
  perform public.erp_assert_permission('inventory.read');
  select * into h from public.unit_hardware_profiles where unit_id=p_unit;
  prof:=public.erp_unit_profile(p_unit);
  v_key:=coalesce(h.model_key,public.erp_model_key(prof->>'brand',prof->>'model',null));
  select * into v_ref from public.hardware_model_references where model_key=v_key;
  return jsonb_build_object(
    'profile',case when h.unit_id is null then null else to_jsonb(h) end,
    'modelKey',v_key,
    'derived',jsonb_build_object(
      'ramSolderedGb',(prof->>'ramSolderedGb')::numeric,'ramTech',prof->>'ramTech',
      'ramModules',(select coalesce(jsonb_agg(x),'[]') from jsonb_array_elements(prof->'ramModules') x where x->>'installation' is distinct from 'soldered'),
      'ramSlotsOccupied',(select count(*) from jsonb_array_elements(prof->'ramModules') x where x->>'installation' is distinct from 'soldered'),
      'ramSlotsAvailable',case when h.ram_slots is null then null else greatest(h.ram_slots-(select count(*) from jsonb_array_elements(prof->'ramModules') x where x->>'installation' is distinct from 'soldered'),0) end,
      'storageOccupied',(select coalesce(jsonb_agg(jsonb_build_object('code',u.unit_code,'port',public.erp_storage_port_of(u.component_attributes||jsonb_build_object('installation',u.component_attributes->>'installation')),'gb',u.component_attributes->'capacityGb')),'[]')
        from public.product_units u where u.installed_in_unit_id=p_unit and u.asset_kind='storage')),
    'suggestion',case when v_ref.model_key is null then null else jsonb_build_object('modelKey',v_ref.model_key,'data',v_ref.data,'verifiedAt',v_ref.verified_at,
      'verifiedBy',(select coalesce(display_name,email) from public.profiles where id=v_ref.verified_by),'fromUnit',(select unit_code from public.product_units where id=v_ref.source_unit_id)) end,
    'events',coalesce((select jsonb_agg(jsonb_build_object('at',e.created_at,'by',(select coalesce(display_name,email) from public.profiles where id=e.actor_id),'reason',e.reason,'station',e.station) order by e.created_at desc)
      from public.unit_hardware_profile_events e where e.unit_id=p_unit),'[]'));
end $$;

-- Guardar la ficha. Todo es opcional (desconocido = vacío). Publicar como referencia solo con secciones verificadas.
create or replace function public.erp_hardware_profile_save(p_payload jsonb, p_key uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_unit uuid:=(p_payload->>'unitId')::uuid; h public.unit_hardware_profiles%rowtype; v_before jsonb; v_prev public.workshop_operations%rowtype; v_port jsonb; v_key text; prof jsonb;
begin
  perform public.erp_assert_permission('inventory.manage');
  select * into v_prev from public.workshop_operations where id=p_key;
  if found then return v_prev.result; end if;
  if not exists(select 1 from public.product_units where id=v_unit and asset_kind='computer') then raise exception 'workshop_unit_missing'; end if;
  for v_port in select * from jsonb_array_elements(coalesce(p_payload->'storagePorts','[]')) loop
    if v_port->>'type' not in ('sata25','m2_sata','m2_nvme','m2_sata_nvme','msata','unknown') then raise exception 'fase2_port_invalid'; end if;
  end loop;
  select * into h from public.unit_hardware_profiles where unit_id=v_unit for update;
  if found and (p_payload->>'version')::integer is distinct from h.row_version then raise exception 'workshop_version_conflict'; end if;
  v_before:=case when found then to_jsonb(h) end;
  prof:=public.erp_unit_profile(v_unit);
  v_key:=coalesce(public.erp_model_key(prof->>'brand',prof->>'model',p_payload->>'variant'),h.model_key);
  insert into public.unit_hardware_profiles(unit_id,ram_tech,ram_soldered_gb,ram_slots,ram_max_per_slot_gb,ram_max_total_gb,ram_restrictions,ram_verification,
    storage_ports,storage_integrated,storage_restrictions,storage_verification,notes,model_key,updated_by,updated_at)
  values(v_unit,nullif(p_payload->>'ramTech',''),nullif(p_payload->>'ramSolderedGb','')::numeric,nullif(p_payload->>'ramSlots','')::int,nullif(p_payload->>'ramMaxPerSlotGb','')::int,
    nullif(p_payload->>'ramMaxTotalGb','')::int,nullif(btrim(p_payload->>'ramRestrictions'),''),coalesce(nullif(p_payload->>'ramVerification',''),'unknown'),
    coalesce(p_payload->'storagePorts','[]'),coalesce((p_payload->>'storageIntegrated')::boolean,false),nullif(btrim(p_payload->>'storageRestrictions'),''),
    coalesce(nullif(p_payload->>'storageVerification',''),'unknown'),nullif(btrim(p_payload->>'notes'),''),v_key,auth.uid(),now())
  on conflict (unit_id) do update set ram_tech=excluded.ram_tech,ram_soldered_gb=excluded.ram_soldered_gb,ram_slots=excluded.ram_slots,ram_max_per_slot_gb=excluded.ram_max_per_slot_gb,
    ram_max_total_gb=excluded.ram_max_total_gb,ram_restrictions=excluded.ram_restrictions,ram_verification=excluded.ram_verification,storage_ports=excluded.storage_ports,
    storage_integrated=excluded.storage_integrated,storage_restrictions=excluded.storage_restrictions,storage_verification=excluded.storage_verification,notes=excluded.notes,
    model_key=excluded.model_key,updated_by=auth.uid(),updated_at=now(),row_version=unit_hardware_profiles.row_version+1
  returning * into h;
  insert into public.unit_hardware_profile_events(unit_id,before_data,after_data,reason,actor_id) values(v_unit,v_before,to_jsonb(h),nullif(btrim(p_payload->>'reason'),''),auth.uid());
  if coalesce((p_payload->>'publishReference')::boolean,false) then
    if h.model_key is null then raise exception 'fase2_model_unknown'; end if;
    if h.ram_verification<>'verified' and h.storage_verification<>'verified' then raise exception 'fase2_reference_requires_verified'; end if;
    insert into public.hardware_model_references(model_key,data,source_unit_id,verified_by)
    values(h.model_key,jsonb_strip_nulls(jsonb_build_object(
      'ramTech',case when h.ram_verification='verified' then h.ram_tech end,'ramSlots',case when h.ram_verification='verified' then h.ram_slots end,
      'ramSolderedGb',case when h.ram_verification='verified' then h.ram_soldered_gb end,'ramMaxPerSlotGb',case when h.ram_verification='verified' then h.ram_max_per_slot_gb end,
      'ramMaxTotalGb',case when h.ram_verification='verified' then h.ram_max_total_gb end,'ramRestrictions',case when h.ram_verification='verified' then h.ram_restrictions end,
      'storagePorts',case when h.storage_verification='verified' then h.storage_ports end,'storageIntegrated',case when h.storage_verification='verified' then h.storage_integrated end,
      'storageRestrictions',case when h.storage_verification='verified' then h.storage_restrictions end)),v_unit,auth.uid())
    on conflict (model_key) do update set data=excluded.data,source_unit_id=excluded.source_unit_id,verified_by=excluded.verified_by,verified_at=now();
  end if;
  insert into public.workshop_operations(id,actor_id,action,payload,result) values(p_key,auth.uid(),'hardware.profile_save',p_payload,jsonb_build_object('unitId',v_unit,'version',h.row_version));
  return jsonb_build_object('unitId',v_unit,'version',h.row_version);
end $$;

-- 5. Fotos opcionales con contexto de diagnóstico ----------------------------------------------------------------------
alter table public.erp_unit_photos add column if not exists context_ref text check (context_ref is null or length(context_ref)<=80);
alter table public.erp_unit_photos drop constraint if exists erp_unit_photos_context_check;
alter table public.erp_unit_photos add constraint erp_unit_photos_context_check check (context in ('reception','technical','aesthetic','final_check','diagnosis_test','fault','corrective','verification'));
create or replace function public.erp_unit_photo_add_context(p_unit uuid, p_path text, p_mime text, p_bytes integer, p_context text, p_ref text) returns uuid
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid;
begin
  if p_context not in ('diagnosis_test','fault','corrective','verification') then raise exception 'fase2_invalid_request'; end if;
  if p_ref is null or length(p_ref) not between 2 and 80 then raise exception 'fase2_invalid_request'; end if;
  if p_context='diagnosis_test' and not exists(select 1 from public.workshop_test_definitions where code=p_ref) then raise exception 'fase2_test_unknown'; end if;
  if p_context<>'diagnosis_test' and not exists(select 1 from public.workshop_faults where id::text=p_ref and unit_id=p_unit) then raise exception 'fase2_fault_missing'; end if;
  v_id:=public.erp_unit_photo_add(p_unit,p_path,p_mime,p_bytes);
  update public.erp_unit_photos set context=p_context,context_ref=p_ref,receipt_id=null where id=v_id;
  return v_id;
end $$;

-- 3. Planificador con restricciones técnicas ------------------------------------------------------------------------
-- Devuelve: needs (lo que se compra o toma del inventario), keep, remove, blocked (objetivos imposibles: no se recomienda comprar)
-- y la ficha usada. Sin ficha conocida se conserva el cálculo anterior marcado «compatibilidad por verificar».
create or replace function public.erp_plan_unit_needs(p_unit uuid, p_target uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare t public.config_plan_targets%rowtype; h public.unit_hardware_profiles%rowtype; prof jsonb;
  v_out jsonb:='[]'; v_keep jsonb:='[]'; v_remove jsonb:='[]'; v_blocked jsonb:='[]';
  v_form text; v_tech text; v_sold numeric; v_rem numeric; v_cnt integer; v_slots integer; v_maxper integer; v_need integer; v_full integer; v_mods integer[]; k integer; m integer;
  v_pending boolean; v_st jsonb; v_iface text; v_port jsonb; v_rmods jsonb; v_ok boolean;
begin
  select * into t from public.config_plan_targets where id=p_target;
  select * into h from public.unit_hardware_profiles where unit_id=p_unit;
  prof:=public.erp_unit_profile(p_unit);
  v_form:=case when prof->>'deviceType'='desktop' then 'DIMM' else 'SODIMM' end;
  v_tech:=coalesce(h.ram_tech,prof->>'ramTech');
  v_sold:=coalesce(h.ram_soldered_gb,(prof->>'ramSolderedGb')::numeric);
  v_rmods:=coalesce((select jsonb_agg(x) from jsonb_array_elements(prof->'ramModules') x where x->>'installation' is distinct from 'soldered'),'[]');
  v_rem:=coalesce((select sum((x->>'gb')::numeric) from jsonb_array_elements(v_rmods) x),0);
  v_cnt:=jsonb_array_length(v_rmods);
  v_slots:=h.ram_slots; v_maxper:=h.ram_max_per_slot_gb;
  v_pending:=v_tech is null or v_slots is null or coalesce(h.ram_verification,'unknown')<>'verified';

  if t.ram_total_gb is not null then
    if h.ram_max_total_gb is not null and t.ram_total_gb>h.ram_max_total_gb then
      v_blocked:=v_blocked||jsonb_build_object('kind','ram','code','ram_exceeds_max','detail',format('El máximo verificado es %s GB',h.ram_max_total_gb));
    elsif v_sold+v_rem>=t.ram_total_gb then
      v_keep:=v_keep||coalesce(prof->'ramModules','[]');
    elsif v_slots=0 then
      v_blocked:=v_blocked||jsonb_build_object('kind','ram','code','ram_no_slots','detail','Sin ranuras extraíbles: no se puede ampliar la RAM');
    else
      v_need:=(t.ram_total_gb-v_sold-v_rem)::integer;
      v_mods:=public.erp_ram_modules(v_need);
      -- 1) Agregar en ranuras libres conservando los módulos actuales.
      v_ok:=(v_slots is null and (v_cnt=0 or cardinality(v_mods)=1)) or (v_slots is not null and cardinality(v_mods)<=v_slots-v_cnt);
      if v_ok and v_maxper is not null then v_ok:=not exists(select 1 from unnest(v_mods) x where x>v_maxper); end if;
      if not v_ok then
        -- 2) Reemplazar los módulos extraíbles por otros que completen el total en las ranuras existentes.
        v_full:=(t.ram_total_gb-v_sold)::integer; v_mods:=null;
        -- Se prefiere llenar todas las ranuras con módulos iguales (doble canal) y luego menos módulos.
        for k in reverse coalesce(v_slots,greatest(v_cnt,1))..1 loop
          if v_full%k=0 and ((v_full/k)&((v_full/k)-1))=0 and (v_maxper is null or v_full/k<=v_maxper) then v_mods:=array_fill(v_full/k,array[k]); exit; end if;
        end loop;
        if v_mods is null then
          v_mods:=public.erp_ram_modules(v_full);
          if cardinality(v_mods)>coalesce(v_slots,greatest(v_cnt,1)) or (v_maxper is not null and exists(select 1 from unnest(v_mods) x where x>v_maxper)) then v_mods:=null; end if;
        end if;
        if v_mods is null then
          v_blocked:=v_blocked||jsonb_build_object('kind','ram','code','ram_unachievable','detail','Las ranuras o el máximo por ranura no permiten ese total');
        else
          v_remove:=v_remove||v_rmods;
          v_keep:=v_keep||coalesce((select jsonb_agg(x) from jsonb_array_elements(prof->'ramModules') x where x->>'installation'='soldered'),'[]');
        end if;
      else
        v_keep:=v_keep||coalesce(prof->'ramModules','[]');
      end if;
      if v_mods is not null then
        foreach m in array v_mods loop
          v_out:=v_out||jsonb_build_object('kind','ram','tech',coalesce(v_tech,'?'),'form',v_form,'gb',m,'quantity',1,'groupKey','ram|'||coalesce(v_tech,'?')||'|'||v_form||'|'||m,'compatibilityPending',v_pending);
        end loop;
      end if;
    end if;
  end if;

  if t.storage_gb is not null then
    select x into v_st from jsonb_array_elements(prof->'storage') x
      where (x->>'gb')::numeric>=t.storage_gb and (t.storage_type is null or x->>'type'=t.storage_type)
        and (t.storage_interface is null or (t.storage_interface='NVMe' and x->>'interface'='NVMe')
             or (t.storage_interface='M2_SATA' and x->>'interface'='SATA' and public.erp_storage_port_of(x||jsonb_build_object('formFactor',(select component_attributes->>'formFactor' from public.product_units where id=(x->>'id')::uuid)))='m2_sata')
             or (t.storage_interface='SATA' and x->>'interface'='SATA')) limit 1;
    if v_st is not null then v_keep:=v_keep||jsonb_build_array(v_st);
    elsif jsonb_array_length(coalesce(h.storage_ports,'[]'))=0 and coalesce(h.storage_integrated,false) then
      v_blocked:=v_blocked||jsonb_build_object('kind','storage','code','storage_integrated','detail','Almacenamiento integrado sin conexiones libres: no se reemplaza');
    elsif jsonb_array_length(coalesce(h.storage_ports,'[]'))=0 then
      -- Conexiones desconocidas: se pide verificar; nunca se asume que M.2 admite NVMe.
      v_iface:=coalesce(t.storage_interface,(select x->>'interface' from jsonb_array_elements(prof->'storage') x where x->>'interface' in ('SATA','NVMe') limit 1));
      v_remove:=v_remove||coalesce((select jsonb_agg(x) from jsonb_array_elements(prof->'storage') x where x->>'installation' is distinct from 'soldered' and x->>'installation' is distinct from 'integrated'),'[]');
      v_out:=v_out||jsonb_build_object('kind','storage','tech',coalesce(t.storage_type,'SSD'),'form',coalesce(v_iface,'?'),'gb',t.storage_gb,'quantity',1,
        'groupKey','storage|'||coalesce(t.storage_type,'SSD')||'|'||coalesce(v_iface,'?')||'|'||t.storage_gb,'compatibilityPending',true);
    else
      select p into v_port from jsonb_array_elements(h.storage_ports) p
        where case coalesce(t.storage_interface,'any')
          when 'NVMe' then p->>'type' in ('m2_nvme','m2_sata_nvme')
          when 'M2_SATA' then p->>'type' in ('m2_sata','m2_sata_nvme')
          when 'SATA' then p->>'type'='sata25'
          else p->>'type' in ('sata25','m2_sata','m2_nvme','m2_sata_nvme') end
        order by case p->>'type' when 'm2_nvme' then 1 when 'm2_sata_nvme' then 2 when 'sata25' then 3 else 4 end limit 1;
      if v_port is null then
        v_blocked:=v_blocked||jsonb_build_object('kind','storage','code',case when t.storage_interface='NVMe' then 'nvme_unsupported' else 'no_compatible_port' end,
          'detail',case when t.storage_interface='NVMe' then 'El equipo no tiene una conexión M.2 que admita NVMe' else 'No hay una conexión compatible con ese disco' end);
      else
        v_iface:=case v_port->>'type' when 'sata25' then 'SATA' when 'm2_sata' then 'M2_SATA' when 'm2_nvme' then 'NVMe' else coalesce(t.storage_interface,'NVMe') end;
        v_remove:=v_remove||coalesce((select jsonb_agg(x) from jsonb_array_elements(prof->'storage') x where x->>'installation' is distinct from 'soldered' and x->>'installation' is distinct from 'integrated'),'[]');
        v_out:=v_out||jsonb_build_object('kind','storage','tech',coalesce(t.storage_type,'SSD'),'form',v_iface,'gb',t.storage_gb,'quantity',1,
          'groupKey','storage|'||coalesce(t.storage_type,'SSD')||'|'||v_iface||'|'||t.storage_gb,'compatibilityPending',h.storage_verification<>'verified');
      end if;
    end if;
  end if;

  if t.battery_required and prof->>'hasBattery'<>'yes' then
    v_out:=v_out||jsonb_build_object('kind','battery','tech',concat_ws(' ',prof->>'brand',prof->>'model'),'form','-','gb',null,'quantity',1,
      'groupKey','battery|'||coalesce(lower(concat_ws(' ',prof->>'brand',prof->>'model')),'?'),'compatibilityPending',true);
  end if;
  return jsonb_build_object('needs',v_out,'keep',v_keep,'remove',v_remove,'blocked',v_blocked,'profile',prof,
    'hardware',case when h.unit_id is null then null else jsonb_build_object('ramSlots',h.ram_slots,'ramMaxTotalGb',h.ram_max_total_gb,'ramVerification',h.ram_verification,'storagePorts',h.storage_ports,'storageVerification',h.storage_verification) end);
end $$;

-- Pieza disponible para un grupo. SATA de 2,5" y M.2 SATA se distinguen por el formato; NVMe solo con interfaz NVMe.
create or replace function public.erp_component_matches(p_unit public.product_units, p_group text) returns boolean
language sql stable security definer set search_path=public,pg_temp as $$
  select p_unit.asset_kind=split_part(p_group,'|',1) and p_unit.installed_in_unit_id is null and p_unit.operational_use='stock'
    and p_unit.status not in ('sold','retired') and p_unit.component_condition='functional'
    and case split_part(p_group,'|',1)
      when 'ram' then coalesce(p_unit.component_attributes->>'generation','?')=split_part(p_group,'|',2)
        and (p_unit.component_attributes->>'formFactor' is null or case split_part(p_group,'|',3)
              when 'SODIMM' then replace(upper(p_unit.component_attributes->>'formFactor'),'-','') like '%SODIMM%'
              else replace(upper(p_unit.component_attributes->>'formFactor'),'-','') not like '%SODIMM%' end)
        and (p_unit.component_attributes->>'capacityGb')::numeric=split_part(p_group,'|',4)::numeric
      when 'storage' then coalesce(p_unit.component_attributes->>'technology','SSD')=split_part(p_group,'|',2)
        and (p_unit.component_attributes->>'capacityGb')::numeric=split_part(p_group,'|',4)::numeric
        and case split_part(p_group,'|',3)
          when '?' then true
          when 'NVMe' then p_unit.component_attributes->>'interface'='NVMe'
          when 'M2_SATA' then p_unit.component_attributes->>'interface'='SATA' and coalesce(p_unit.component_attributes->>'formFactor','') ~* 'm\.?2'
          when 'SATA' then p_unit.component_attributes->>'interface'='SATA' and coalesce(p_unit.component_attributes->>'formFactor','') !~* 'm\.?2'
          else false end
      when 'battery' then lower(coalesce(p_unit.component_attributes->>'notes',''))=split_part(p_group,'|',2)
      else false end;
$$;

-- Compras reales comparables de un grupo (piezas compradas sueltas: costo de adquisición propio > 0).
create or replace function public.erp_group_purchases(p_group text)
returns table(cost bigint, bought_at timestamptz, supplier text)
language sql stable security definer set search_path=public,pg_temp as $$
  select u.acquisition_cost_cop, u.created_at,
    coalesce((select l.supplier_name from public.auction_lots l where l.id=u.auction_lot_id),(select p.supplier_name_snapshot from public.purchases p where p.id=u.purchase_id))
  from public.product_units u
  where u.asset_kind=split_part(p_group,'|',1) and u.acquisition_cost_cop>0
    and (u.component_attributes->>'capacityGb')::numeric is not distinct from nullif(split_part(p_group,'|',4),'')::numeric
    and case split_part(p_group,'|',1)
      when 'ram' then u.component_attributes->>'generation'=split_part(p_group,'|',2)
      when 'storage' then coalesce(u.component_attributes->>'technology','SSD')=split_part(p_group,'|',2)
        and case split_part(p_group,'|',3) when '?' then true when 'NVMe' then u.component_attributes->>'interface'='NVMe'
          when 'M2_SATA' then u.component_attributes->>'interface'='SATA' and coalesce(u.component_attributes->>'formFactor','') ~* 'm\.?2'
          else u.component_attributes->>'interface'='SATA' and coalesce(u.component_attributes->>'formFactor','') !~* 'm\.?2' end
      else false end;
$$;

-- Referencia de precio para compras futuras (no es el costo contable de ninguna pieza existente).
create or replace function public.erp_group_cost(p_plan uuid, p_group text) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
  with pr as (select * from public.config_plan_prices where plan_id=p_plan and group_key=p_group),
  hist as (select * from public.erp_group_purchases(p_group)),
  last as (select cost, bought_at from hist order by bought_at desc limit 1),
  avg as (select round(avg(cost))::bigint v, count(*) n, min(bought_at) a, max(bought_at) b from hist)
  select jsonb_build_object(
    'unitCost',coalesce((select unit_cost_cop from pr),(select cost from last)),
    'source',coalesce((select source from pr),case when exists(select 1 from last) then 'last_purchase' else 'pending_quote' end),
    'date',coalesce((select updated_at from pr),(select bought_at from last)),
    'last',(select jsonb_build_object('cost',cost,'date',bought_at) from last),
    'average',(select case when n>0 then jsonb_build_object('cost',v,'count',n,'from',a,'to',b) end from avg),
    'suppliers',coalesce((select jsonb_agg(distinct supplier) from hist where supplier is not null),'[]'));
$$;

alter table public.config_plan_prices drop constraint if exists config_plan_prices_source_check;
alter table public.config_plan_prices add constraint config_plan_prices_source_check check (source in ('quote','manual','average','last_purchase'));
alter table public.part_purchase_request_lines drop constraint if exists part_purchase_request_lines_cost_source_check;
alter table public.part_purchase_request_lines add constraint part_purchase_request_lines_cost_source_check check (cost_source is null or cost_source in ('last_purchase','average','quote','manual'));
alter table public.part_purchase_requests add column if not exists unverified_accepted_reason text check (unverified_accepted_reason is null or length(unverified_accepted_reason) between 3 and 500);
alter table public.part_purchase_requests add column if not exists unverified_accepted_by uuid references public.profiles(id);

-- Funciones regeneradas desde 20261210020000 con: ficha técnica y bloqueos (resumen), objetivo imposible (etapa),
-- aprobación de plan factible, compra con compatibilidad verificada y cierre con objetivos bloqueados (comando).
create or replace function public.erp_plan_summary(p_plan uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare p public.config_plans%rowtype; v_units jsonb; v_groups jsonb; v_fin boolean:=public.erp_has_permission('profitability.view');
begin
  perform public.erp_assert_permission('inventory.read');
  select * into p from public.config_plans where id=p_plan;
  if not found then raise exception 'fase2_plan_missing'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('planUnitId',pu.id,'unitId',u.id,'code',u.unit_code,'targetId',pu.target_id,'target',t.name,'status',pu.status,
      'stage',public.erp_fase2_stage(u.id),'needs',n->'needs','keep',n->'keep','remove',n->'remove','blocked',coalesce(n->'blocked','[]'),'hardware',n->'hardware','profile',n->'profile',
      'reserved',(select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'componentId',r.component_id,'code',c.unit_code,'groupKey',r.group_key)),'[]') from public.component_reservations r join public.product_units c on c.id=r.component_id where r.plan_id=p.id and r.unit_id=u.id and r.status='active')
    ) order by u.unit_code),'[]') into v_units
  from public.config_plan_units pu join public.product_units u on u.id=pu.unit_id join public.config_plan_targets t on t.id=pu.target_id
  cross join lateral (select public.erp_plan_unit_needs(u.id,pu.target_id) n) x
  where pu.plan_id=p.id and pu.status in ('planned','completed');

  with need as (
    select x->>'groupKey' g, x->>'kind' kind, x->>'tech' tech, x->>'form' form, x->>'gb' gb, sum((x->>'quantity')::int) q, bool_or((x->>'compatibilityPending')::boolean) pend
    from jsonb_array_elements(v_units) u cross join lateral jsonb_array_elements(u->'needs') x
    where u->>'status'='planned' group by 1,2,3,4,5),
  calc as (
    select n.*,
      (select count(*) from public.component_reservations r where r.plan_id=p.id and r.group_key=n.g and r.status='active') reserved,
      (select count(*) from public.product_units c where public.erp_component_matches(c,n.g) and not exists(select 1 from public.component_reservations r where r.component_id=c.id and r.status='active')) available,
      (select coalesce(sum(l.quantity-l.received_qty),0) from public.part_purchase_request_lines l join public.part_purchase_requests q on q.id=l.request_id
         where l.group_key=n.g and q.status in ('approved','in_progress','partial') and (q.plan_id=p.id or q.plan_id is null)) pending_purchase,
      public.erp_group_cost(p.id,n.g) cost
    from need n)
  select coalesce(jsonb_agg(jsonb_build_object('groupKey',g,'kind',kind,'tech',tech,'form',form,'gb',gb,'required',q,'compatibilityPending',pend,
      'reserved',reserved,'available',available,'pendingPurchase',pending_purchase,
      'shortageNow',greatest(q-reserved-available,0),'shortageProjected',greatest(q-reserved-available-pending_purchase,0),
      'unitCost',case when v_fin then cost->'unitCost' end,'costSource',cost->>'source','costDate',cost->'date','lastPurchase',case when v_fin then cost->'last' end,'average',case when v_fin then cost->'average' end,'suppliers',cost->'suppliers',
      'capital',case when v_fin and cost->>'unitCost' is not null then greatest(q-reserved-available,0)*(cost->>'unitCost')::bigint end) order by kind,g),'[]') into v_groups from calc;

  return jsonb_build_object('plan',to_jsonb(p),
    'targets',coalesce((select jsonb_agg(to_jsonb(t)||jsonb_build_object('assigned',(select count(*) from public.config_plan_units pu where pu.target_id=t.id and pu.status in ('planned','completed')),
        'completed',(select count(*) from public.config_plan_units pu where pu.target_id=t.id and pu.status='completed'),
        'productStock',(select count(*) from public.product_units u where u.product_id=t.product_id and u.status='available'),
        'productTitle',(select title from public.products pr where pr.id=t.product_id)) order by t.name) from public.config_plan_targets t where t.plan_id=p.id and t.active),'[]'),
    'units',v_units,'groups',v_groups,
    'infeasible',coalesce((select jsonb_agg(jsonb_build_object('code',u->>'code','blocked',u->'blocked')) from jsonb_array_elements(v_units) u where u->>'status'='planned' and jsonb_array_length(coalesce(u->'blocked','[]'))>0),'[]'),
    'compatibilityPending',exists(select 1 from jsonb_array_elements(v_groups) g where (g->>'compatibilityPending')::boolean and (g->>'shortageNow')::int>0),
    'capitalIncomplete',exists(select 1 from jsonb_array_elements(v_groups) g where (g->>'shortageNow')::int>0 and g->>'costSource'='pending_quote'),
    'capitalRequired',case when v_fin then (select coalesce(sum((g->>'capital')::bigint),0) from jsonb_array_elements(v_groups) g) end,
    'lotUnitsWithoutPlan',case when p.lot_id is null then '[]'::jsonb else coalesce((select jsonb_agg(jsonb_build_object('unitId',u.id,'code',u.unit_code,'profile',public.erp_unit_profile(u.id),'stage',public.erp_fase2_stage(u.id)) order by u.unit_code)
      from public.product_units u where u.auction_lot_id=p.lot_id and u.asset_kind='computer' and u.status not in ('sold','retired')
        and not exists(select 1 from public.config_plan_units pu where pu.unit_id=u.id and pu.status='planned')),'[]') end,
    'requests',coalesce((select jsonb_agg(jsonb_build_object('id',q.id,'number',q.request_number,'status',q.status,'budget',case when v_fin then q.budget_cop end,'incomplete',q.incomplete_budget,'requestedAt',q.requested_at,
        'lines',(select jsonb_agg(jsonb_build_object('id',l.id,'groupKey',l.group_key,'quantity',l.quantity,'received',l.received_qty,'unitCost',case when v_fin then l.unit_cost_cop end,'source',l.cost_source)) from public.part_purchase_request_lines l where l.request_id=q.id)) order by q.requested_at desc)
      from public.part_purchase_requests q where q.plan_id=p.id),'[]'),
    'capital',case when v_fin then public.erp_capital_summary(p.lot_id,p.id) end,
    'versions',coalesce((select jsonb_agg(jsonb_build_object('version',v.version,'action',v.action,'reason',v.reason,'at',v.created_at,'by',(select coalesce(display_name,email) from public.profiles where id=v.actor_id)) order by v.created_at desc) from public.config_plan_versions v where v.plan_id=p.id),'[]'));
end $$;

create or replace function public.erp_fase2_stage(p_unit uuid) returns text
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare d public.workshop_diagnoses%rowtype; v_open text[]; pu public.config_plan_units%rowtype; n jsonb; v_res integer;
begin
  if exists(select 1 from public.workshop_fase2_completions where unit_id=p_unit and reopened_at is null) then return 'completed'; end if;
  select * into d from public.workshop_diagnoses where unit_id=p_unit order by started_at desc limit 1;
  if not found then return 'diagnosis_pending'; end if;
  select array_agg(status) into v_open from public.workshop_faults where unit_id=p_unit and status<>'solved' and blocking;
  if d.status='in_progress' then return case when d.kind='final_verification' then 'final_verification_pending' else 'diagnosis_in_progress' end; end if;
  if 'in_repair'=any(v_open) then return 'corrective_in_progress'; end if;
  if 'verification_pending'=any(v_open) then return 'repair_verification_pending'; end if;
  if cardinality(v_open)>0 then return 'corrective_pending'; end if;
  if not exists(select 1 from public.workshop_diagnoses where unit_id=p_unit and status='approved') then return 'diagnosis_pending'; end if;
  select * into pu from public.config_plan_units where unit_id=p_unit and status='planned';
  if not found then return 'config_pending'; end if;
  n:=public.erp_plan_unit_needs(p_unit,pu.target_id);
  if jsonb_array_length(coalesce(n->'blocked','[]'))>0 then return 'config_pending'; end if;
  if jsonb_array_length(n->'needs')=0 and jsonb_array_length(n->'remove')=0 then
    if exists(select 1 from public.workshop_diagnoses x where x.unit_id=p_unit and x.status='approved'
        and x.closed_at>coalesce((select max(e.created_at) from public.workshop_events e where e.unit_id=p_unit and e.event_type='component_move'),'-infinity')) then return 'hardware_verified'; end if;
    return 'final_verification_pending';
  end if;
  if exists(select 1 from public.component_reservations where unit_id=p_unit and plan_id=pu.plan_id and status='consumed') then return 'assembly_in_progress'; end if;
  select count(*) into v_res from public.component_reservations where unit_id=p_unit and status='active';
  if v_res=0 then return case when exists(select 1 from public.config_plans where id=pu.plan_id and status='approved') then 'components_pending' else 'config_planned' end; end if;
  if v_res>=jsonb_array_length(n->'needs') then return 'components_reserved'; end if;
  return 'components_pending';
end $$;

create or replace function public.erp_plan_command(p_action text, p_payload jsonb, p_key uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_actor uuid:=auth.uid(); v_prev public.workshop_operations%rowtype; v_result jsonb:='{}';
  v_plan public.config_plans%rowtype; v_target public.config_plan_targets%rowtype; v_req public.part_purchase_requests%rowtype; v_line public.part_purchase_request_lines%rowtype;
  v_unit public.product_units%rowtype; v_comp public.product_units%rowtype; v_res public.component_reservations%rowtype;
  v_id uuid; v_x jsonb; v_n integer; v_reason text:=nullif(btrim(p_payload->>'reason'),''); v_admin boolean; v_status text; v_needs jsonb; v_missing text[];
  v_budget bigint; v_incomplete boolean; v_imp public.workshop_diagnostic_imports%rowtype; v_diag public.workshop_diagnoses%rowtype; v_last timestamptz; v_loc uuid;
begin
  perform public.erp_assert_permission('inventory.manage');
  if p_key is null or p_payload is null or jsonb_typeof(p_payload)<>'object' or octet_length(p_payload::text)>220000 then raise exception 'fase2_invalid_request'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_key::text,719));
  select * into v_prev from public.workshop_operations where id=p_key;
  if found then
    if v_prev.actor_id<>v_actor or v_prev.action<>'plan.'||p_action or v_prev.payload<>p_payload then raise exception 'workshop_idempotency_conflict'; end if;
    return v_prev.result;
  end if;
  v_admin:=public.erp_has_permission('users.manage');
  perform set_config('erp.workshop_write','on',true);

  -- Planificación: supervisor/bodega/administrador (purchases.manage). Instalar y cerrar: técnico.
  if p_action in ('plan_create','plan_target','plan_assign','plan_release_unit','plan_approve','plan_cancel','plan_price','reserve','reserve_release','request_create','request_submit','request_receive_line') then
    perform public.erp_assert_permission('purchases.manage');
  end if;

  if p_action='plan_create' then
    insert into public.config_plans(name,lot_id,notes,created_by) values(btrim(p_payload->>'name'),nullif(p_payload->>'lotId','')::uuid,nullif(btrim(p_payload->>'notes'),''),v_actor) returning * into v_plan;
    insert into public.config_plan_versions(plan_id,version,action,data,actor_id) values(v_plan.id,1,'created',p_payload,v_actor);
    v_result:=jsonb_build_object('id',v_plan.id);

  elsif p_action in ('plan_target','plan_assign','plan_release_unit','plan_approve','plan_cancel','plan_price') then
    select * into v_plan from public.config_plans where id=(p_payload->>'planId')::uuid for update;
    if not found then raise exception 'fase2_plan_missing'; end if;
    if v_plan.status in ('cancelled','completed') then raise exception 'fase2_plan_closed'; end if;
    if p_action='plan_target' then
      if (p_payload->>'targetId') is not null then
        update public.config_plan_targets set name=btrim(p_payload->>'name'),ram_total_gb=nullif(p_payload->>'ramGb','')::int,storage_gb=nullif(p_payload->>'storageGb','')::int,
          storage_type=nullif(p_payload->>'storageType',''),storage_interface=nullif(p_payload->>'storageInterface',''),battery_required=coalesce((p_payload->>'batteryRequired')::boolean,false),
          other_parts=nullif(btrim(p_payload->>'otherParts'),''),product_id=nullif(p_payload->>'productId','')::uuid,quantity=nullif(p_payload->>'quantity','')::int,active=coalesce((p_payload->>'active')::boolean,true)
        where id=(p_payload->>'targetId')::uuid and plan_id=v_plan.id returning id into v_id;
        if v_id is null then raise exception 'fase2_target_missing'; end if;
        -- Reservas que ya no corresponden a lo que necesita el objetivo se liberan de forma controlada.
        update public.component_reservations r set status='released',closed_at=now(),closed_by=v_actor,close_reason='Objetivo modificado'
        where r.plan_id=v_plan.id and r.status='active' and r.unit_id in (select unit_id from public.config_plan_units where target_id=v_id and status='planned')
          and not exists(select 1 from jsonb_array_elements(public.erp_plan_unit_needs(r.unit_id,v_id)->'needs') x where x->>'groupKey'=r.group_key);
      else
        insert into public.config_plan_targets(plan_id,name,ram_total_gb,storage_gb,storage_type,storage_interface,battery_required,other_parts,product_id,quantity)
        values(v_plan.id,btrim(p_payload->>'name'),nullif(p_payload->>'ramGb','')::int,nullif(p_payload->>'storageGb','')::int,nullif(p_payload->>'storageType',''),nullif(p_payload->>'storageInterface',''),
          coalesce((p_payload->>'batteryRequired')::boolean,false),nullif(btrim(p_payload->>'otherParts'),''),nullif(p_payload->>'productId','')::uuid,nullif(p_payload->>'quantity','')::int) returning id into v_id;
      end if;
      v_result:=jsonb_build_object('targetId',v_id);
    elsif p_action='plan_assign' then
      select * into v_target from public.config_plan_targets where id=(p_payload->>'targetId')::uuid and plan_id=v_plan.id and active;
      if not found then raise exception 'fase2_target_missing'; end if;
      v_n:=0;
      for v_x in select * from jsonb_array_elements(coalesce(p_payload->'unitIds','[]')) loop
        select * into v_unit from public.product_units where id=(v_x#>>'{}')::uuid for update;
        if not found or v_unit.asset_kind<>'computer' or v_unit.status in ('sold','retired') then raise exception 'workshop_unit_missing'; end if;
        if v_plan.lot_id is not null and v_unit.auction_lot_id is distinct from v_plan.lot_id then raise exception 'fase2_unit_not_in_lot:%',v_unit.unit_code; end if;
        -- Un equipo en otro plan se mueve aquí solo liberando antes sus reservas.
        update public.component_reservations set status='released',closed_at=now(),closed_by=v_actor,close_reason='Equipo reasignado' where unit_id=v_unit.id and status='active';
        update public.config_plan_units set status='released',closed_at=now() where unit_id=v_unit.id and status='planned';
        insert into public.config_plan_units(plan_id,target_id,unit_id,added_by) values(v_plan.id,v_target.id,v_unit.id,v_actor);
        perform public.erp_fase2_event(v_unit.id,'fase2.plan_assign','{}',jsonb_build_object('planId',v_plan.id,'target',v_target.name),null,p_key);
        v_n:=v_n+1;
      end loop;
      v_result:=jsonb_build_object('assigned',v_n);
    elsif p_action='plan_release_unit' then
      update public.component_reservations set status='released',closed_at=now(),closed_by=v_actor,close_reason=coalesce(v_reason,'Equipo retirado del plan') where plan_id=v_plan.id and unit_id=(p_payload->>'unitId')::uuid and status='active';
      update public.config_plan_units set status='released',closed_at=now() where plan_id=v_plan.id and unit_id=(p_payload->>'unitId')::uuid and status='planned';
      v_result:=jsonb_build_object('released',true);
    elsif p_action='plan_approve' then
      if v_plan.status<>'draft' then raise exception 'fase2_plan_not_draft'; end if;
      -- Un objetivo técnicamente imposible (sin ranuras, por encima del máximo, sin conexión compatible) no se aprueba.
      select array_agg(distinct b->>'code') into v_missing from public.config_plan_units pu cross join lateral jsonb_array_elements(coalesce(public.erp_plan_unit_needs(pu.unit_id,pu.target_id)->'blocked','[]')) b
        where pu.plan_id=v_plan.id and pu.status='planned';
      if cardinality(v_missing)>0 then raise exception 'fase2_plan_infeasible:%',array_to_string(v_missing,','); end if;
      update public.config_plans set status='approved',approved_by=v_actor,approved_at=now(),updated_at=now() where id=v_plan.id;
      v_result:=jsonb_build_object('status','approved');
    elsif p_action='plan_cancel' then
      if v_reason is null then raise exception 'workshop_reason_required'; end if;
      update public.component_reservations set status='released',closed_at=now(),closed_by=v_actor,close_reason='Plan cancelado' where plan_id=v_plan.id and status='active';
      update public.config_plan_units set status='released',closed_at=now() where plan_id=v_plan.id and status='planned';
      update public.config_plans set status='cancelled',updated_at=now() where id=v_plan.id;
      v_result:=jsonb_build_object('status','cancelled');
    else -- plan_price
      if not public.erp_has_permission('profitability.view') then raise exception 'erp_forbidden'; end if;
      if (p_payload->>'unitCost') is null or (p_payload->>'unitCost')='' then
        delete from public.config_plan_prices where plan_id=v_plan.id and group_key=p_payload->>'groupKey';
      else
        insert into public.config_plan_prices(plan_id,group_key,unit_cost_cop,source,supplier_id,note,updated_by)
        values(v_plan.id,p_payload->>'groupKey',(p_payload->>'unitCost')::bigint,coalesce(p_payload->>'source','manual'),nullif(p_payload->>'supplierId','')::uuid,nullif(btrim(p_payload->>'note'),''),v_actor)
        on conflict (plan_id,group_key) do update set unit_cost_cop=excluded.unit_cost_cop,source=excluded.source,supplier_id=excluded.supplier_id,note=excluded.note,updated_by=v_actor,updated_at=now();
      end if;
      v_result:=jsonb_build_object('groupKey',p_payload->>'groupKey');
    end if;
    update public.config_plans set version=version+1,updated_at=now() where id=v_plan.id returning version into v_n;
    insert into public.config_plan_versions(plan_id,version,action,data,reason,actor_id) values(v_plan.id,v_n,p_action,p_payload,v_reason,v_actor);

  elsif p_action='reserve' then
    select * into v_plan from public.config_plans where id=(p_payload->>'planId')::uuid;
    if not found or v_plan.status not in ('draft','approved') then raise exception 'fase2_plan_missing'; end if;
    select * into v_comp from public.product_units where id=(p_payload->>'componentId')::uuid for update;
    if not found then raise exception 'workshop_component_missing'; end if;
    if v_comp.operational_use='diagnostic_tool' then raise exception 'fase2_tool_not_installable'; end if;
    if not public.erp_component_matches(v_comp,p_payload->>'groupKey') then raise exception 'fase2_component_not_matching'; end if;
    if exists(select 1 from public.component_reservations where component_id=v_comp.id and status='active') then raise exception 'fase2_component_reserved'; end if;
    if (p_payload->>'unitId') is not null and not exists(select 1 from public.config_plan_units where plan_id=v_plan.id and unit_id=(p_payload->>'unitId')::uuid and status='planned') then raise exception 'fase2_unit_not_in_plan'; end if;
    insert into public.component_reservations(component_id,plan_id,unit_id,group_key,created_by) values(v_comp.id,v_plan.id,nullif(p_payload->>'unitId','')::uuid,p_payload->>'groupKey',v_actor) returning * into v_res;
    v_result:=jsonb_build_object('id',v_res.id);

  elsif p_action='reserve_release' then
    if v_reason is null then raise exception 'workshop_reason_required'; end if;
    update public.component_reservations set status='released',closed_at=now(),closed_by=v_actor,close_reason=v_reason where id=(p_payload->>'reservationId')::uuid and status='active' returning id into v_id;
    if v_id is null then raise exception 'fase2_reservation_missing'; end if;
    v_result:=jsonb_build_object('id',v_id);

  elsif p_action='request_create' then
    -- Convierte faltantes en una solicitud (borrador). No crea inventario, compras ni pagos.
    if jsonb_typeof(p_payload->'lines')<>'array' or jsonb_array_length(p_payload->'lines') not between 1 and 50 then raise exception 'fase2_invalid_request'; end if;
    insert into public.part_purchase_requests(plan_id,lot_id,notes,requested_by)
    values(nullif(p_payload->>'planId','')::uuid,coalesce(nullif(p_payload->>'lotId','')::uuid,(select lot_id from public.config_plans where id=nullif(p_payload->>'planId','')::uuid)),nullif(btrim(p_payload->>'notes'),''),v_actor) returning * into v_req;
    for v_x in select * from jsonb_array_elements(p_payload->'lines') loop
      insert into public.part_purchase_request_lines(request_id,group_key,kind,attrs,quantity,unit_cost_cop,cost_source,supplier_id)
      values(v_req.id,v_x->>'groupKey',split_part(v_x->>'groupKey','|',1),coalesce(v_x->'attrs','{}'),(v_x->>'quantity')::int,nullif(v_x->>'unitCost','')::bigint,case when nullif(v_x->>'unitCost','') is null then null else nullif(nullif(v_x->>'costSource',''),'pending_quote') end,nullif(v_x->>'supplierId','')::uuid);
    end loop;
    select sum(quantity*unit_cost_cop), bool_or(unit_cost_cop is null) into v_budget, v_incomplete from public.part_purchase_request_lines where request_id=v_req.id;
    update public.part_purchase_requests set budget_cop=v_budget,incomplete_budget=v_incomplete where id=v_req.id;
    insert into public.part_purchase_request_events(request_id,to_status,note,actor_id) values(v_req.id,'draft','Creada desde faltantes',v_actor);
    v_result:=jsonb_build_object('id',v_req.id,'number',v_req.request_number,'budget',v_budget,'incomplete',v_incomplete);

  elsif p_action in ('request_submit','request_status','request_receive_line') then
    select * into v_req from public.part_purchase_requests where id=(p_payload->>'requestId')::uuid for update;
    if not found then raise exception 'fase2_request_missing'; end if;
    if p_action='request_submit' then
      if v_req.status<>'draft' then raise exception 'fase2_request_invalid_status'; end if;
      v_status:='pending_approval';
    elsif p_action='request_status' then
      -- Aprobar, iniciar compra o cancelar: solo el administrador. Aprobar no crea inventario ni registra capital.
      if not v_admin then raise exception 'erp_forbidden'; end if;
      v_status:=p_payload->>'status';
      if not ((v_req.status='pending_approval' and v_status in ('approved','cancelled','draft')) or (v_req.status='approved' and v_status in ('in_progress','cancelled'))
        or (v_req.status in ('in_progress','partial') and v_status='cancelled') or (v_req.status='draft' and v_status='cancelled')) then raise exception 'fase2_request_invalid_status'; end if;
      if v_status='cancelled' and v_reason is null then raise exception 'workshop_reason_required'; end if;
      -- Compatibilidad sin verificar: la compra definitiva no se aprueba salvo aceptación explícita del administrador con motivo.
      if v_status='approved' and exists(select 1 from public.part_purchase_request_lines l where l.request_id=v_req.id
          and (split_part(l.group_key,'|',2)='?' or split_part(l.group_key,'|',3)='?'
            or (v_req.plan_id is not null and exists(select 1 from jsonb_array_elements(public.erp_plan_summary(v_req.plan_id)->'groups') g where g->>'groupKey'=l.group_key and (g->>'compatibilityPending')::boolean)))) then
        if coalesce((p_payload->>'acceptUnverified')::boolean,false) and v_reason is not null then
          update public.part_purchase_requests set unverified_accepted_reason=v_reason,unverified_accepted_by=v_actor where id=v_req.id;
        else raise exception 'fase2_request_unverified'; end if;
      end if;
    else -- request_receive_line: vincula una pieza ya recibida físicamente (component_receive) con la línea.
      if v_req.status not in ('approved','in_progress','partial') then raise exception 'fase2_request_invalid_status'; end if;
      select * into v_line from public.part_purchase_request_lines where id=(p_payload->>'lineId')::uuid and request_id=v_req.id for update;
      if not found then raise exception 'fase2_line_missing'; end if;
      select * into v_comp from public.product_units where id=(p_payload->>'componentId')::uuid for update;
      if not found or v_comp.asset_kind<>v_line.kind then raise exception 'fase2_component_not_matching'; end if;
      if v_line.received_qty>=v_line.quantity then raise exception 'fase2_line_complete'; end if;
      insert into public.part_purchase_receipts(line_id,component_id,received_by) values(v_line.id,v_comp.id,v_actor);
      update public.part_purchase_request_lines set received_qty=received_qty+1 where id=v_line.id;
      if coalesce((p_payload->>'reserve')::boolean,true) and v_req.plan_id is not null and public.erp_component_matches(v_comp,v_line.group_key)
        and not exists(select 1 from public.component_reservations where component_id=v_comp.id and status='active') then
        insert into public.component_reservations(component_id,plan_id,group_key,created_by) values(v_comp.id,v_req.plan_id,v_line.group_key,v_actor);
      end if;
      v_status:=case when (select bool_and(received_qty>=quantity) from public.part_purchase_request_lines where request_id=v_req.id) then 'received' else 'partial' end;
    end if;
    update public.part_purchase_requests set status=v_status,approved_by=case when v_status='approved' then v_actor else approved_by end,approved_at=case when v_status='approved' then now() else approved_at end,updated_at=now() where id=v_req.id;
    insert into public.part_purchase_request_events(request_id,from_status,to_status,note,data,actor_id) values(v_req.id,v_req.status,v_status,v_reason,jsonb_strip_nulls(jsonb_build_object('lineId',p_payload->>'lineId','componentId',p_payload->>'componentId')),v_actor);
    v_result:=jsonb_build_object('id',v_req.id,'status',v_status);

  elsif p_action='capital_entry' then
    if not v_admin then raise exception 'erp_forbidden'; end if;
    if p_payload->>'kind' not in ('budget','financing_request','capital_contribution','own_cash','purchase_made','payment_made') then raise exception 'fase2_invalid_request'; end if;
    insert into public.lot_capital_entries(lot_id,plan_id,request_id,kind,amount_cop,note,reversal_of,actor_id)
    values(nullif(p_payload->>'lotId','')::uuid,nullif(p_payload->>'planId','')::uuid,nullif(p_payload->>'requestId','')::uuid,p_payload->>'kind',(p_payload->>'amount')::bigint,nullif(btrim(p_payload->>'note'),''),nullif(p_payload->>'reversalOf','')::uuid,v_actor) returning id into v_id;
    v_result:=jsonb_build_object('id',v_id);

  elsif p_action in ('import_preview','import_decide') then
    if p_action='import_preview' then
      if not coalesce((select import_enabled from public.erp_fase2_settings),false) then raise exception 'fase2_import_disabled'; end if;
      v_x:=p_payload->'report';
      if jsonb_typeof(v_x)<>'object' or v_x->>'schema'<>'sistetecni.diagnostic/1' or jsonb_typeof(v_x->'results')<>'array' then raise exception 'fase2_import_invalid'; end if;
      select * into v_unit from public.product_units where id=(p_payload->>'unitId')::uuid;
      if not found then raise exception 'workshop_unit_missing'; end if;
      if exists(select 1 from public.workshop_diagnostic_imports where sha256=encode(sha256(convert_to(v_x::text,'UTF8')),'hex')) then raise exception 'fase2_import_duplicate'; end if;
      insert into public.workshop_diagnostic_imports(unit_id,schema_version,sha256,report,discrepancies,created_by)
      values(v_unit.id,v_x->>'schema',encode(sha256(convert_to(v_x::text,'UTF8')),'hex'),v_x,
        (select coalesce(jsonb_agg(d),'[]') from (
          select jsonb_build_object('type','unit_mismatch','report',v_x->'unit'->>'code','erp',v_unit.unit_code) d where v_x->'unit'->>'code' is distinct from v_unit.unit_code
          union all select jsonb_build_object('type','serial_mismatch','report',v_x->'unit'->>'serial','erp',v_unit.serial_number) where v_x->'unit'->>'serial' is not null and v_x->'unit'->>'serial' is distinct from v_unit.serial_number
          union all select jsonb_build_object('type','unknown_test','test',r->>'test') from jsonb_array_elements(v_x->'results') r where not exists(select 1 from public.workshop_test_definitions t where t.code=r->>'test' and t.active)
          union all select jsonb_build_object('type','invalid_result','test',r->>'test') from jsonb_array_elements(v_x->'results') r where r->>'result' not in ('passed','failed','pending','not_applicable','unable')) q),v_actor) returning * into v_imp;
      v_result:=jsonb_build_object('id',v_imp.id,'discrepancies',v_imp.discrepancies);
    else
      select * into v_imp from public.workshop_diagnostic_imports where id=(p_payload->>'importId')::uuid for update;
      if not found or v_imp.status<>'preview' then raise exception 'fase2_import_missing'; end if;
      if p_payload->>'decision'='reject' then
        update public.workshop_diagnostic_imports set status='rejected',decided_by=v_actor,decided_at=now(),note=v_reason where id=v_imp.id;
      else
        -- Informe de otro equipo: solo con corrección autorizada del administrador. Nunca aprueba el diagnóstico.
        if exists(select 1 from jsonb_array_elements(v_imp.discrepancies) d where d->>'type' in ('unit_mismatch','invalid_result')) and not (v_admin and v_reason is not null) then raise exception 'fase2_import_mismatch'; end if;
        select * into v_diag from public.workshop_diagnoses where unit_id=v_imp.unit_id and status='in_progress' for update;
        if not found then raise exception 'fase2_diagnosis_missing'; end if;
        insert into public.workshop_test_results(diagnosis_id,unit_id,test_code,result,measured_value,measured_unit,note,method,source,software_version,import_id,reviewed_by,actor_id)
        select v_diag.id,v_imp.unit_id,r->>'test',r->>'result',nullif(r->>'value','')::numeric,nullif(r->>'unit',''),nullif(r->>'note',''),nullif(r->>'method',''),'imported',v_imp.report->'software'->>'version',v_imp.id,v_actor,v_actor
        from jsonb_array_elements(v_imp.report->'results') r
        where exists(select 1 from public.workshop_test_definitions t where t.code=r->>'test' and t.active) and r->>'result' in ('passed','failed','pending','not_applicable','unable');
        get diagnostics v_n=row_count;
        update public.workshop_diagnostic_imports set status='applied',diagnosis_id=v_diag.id,decided_by=v_actor,decided_at=now(),note=v_reason where id=v_imp.id;
        perform public.erp_fase2_event(v_imp.unit_id,'fase2.import_apply','{}',jsonb_build_object('importId',v_imp.id,'results',v_n),v_reason,p_key);
      end if;
      v_result:=jsonb_build_object('id',v_imp.id);
    end if;

  elsif p_action='fase2_finish' then
    select * into v_unit from public.product_units where id=(p_payload->>'unitId')::uuid for update;
    if not found or v_unit.asset_kind<>'computer' then raise exception 'workshop_unit_missing'; end if;
    if exists(select 1 from public.workshop_fase2_completions where unit_id=v_unit.id and reopened_at is null) then raise exception 'fase2_already_completed'; end if;
    v_missing:='{}';
    if not exists(select 1 from public.workshop_diagnoses where unit_id=v_unit.id and status='approved') then v_missing:=array_append(v_missing,'diagnosis_not_approved'); end if;
    if exists(select 1 from public.workshop_diagnoses where unit_id=v_unit.id and status='in_progress') then v_missing:=array_append(v_missing,'diagnosis_in_progress'); end if;
    if exists(select 1 from public.workshop_faults where unit_id=v_unit.id and status<>'solved' and (blocking or severity='critical')) then v_missing:=array_append(v_missing,'blocking_faults'); end if;
    if exists(select 1 from public.workshop_faults where unit_id=v_unit.id and status='verification_pending') then v_missing:=array_append(v_missing,'corrective_not_verified'); end if;
    if exists(select 1 from public.workshop_temp_changes where unit_id=v_unit.id and closed_at is null) then v_missing:=array_append(v_missing,'temp_changes_open'); end if;
    select max(created_at) into v_last from public.workshop_events where unit_id=v_unit.id and event_type='component_move';
    if v_last is not null and not exists(select 1 from public.workshop_diagnoses where unit_id=v_unit.id and status='approved' and closed_at>v_last) then v_missing:=array_append(v_missing,'hardware_not_reverified'); end if;
    select pu.target_id into v_id from public.config_plan_units pu where pu.unit_id=v_unit.id and pu.status='planned';
    if v_id is null then v_missing:=array_append(v_missing,'no_configuration');
    else
      v_needs:=public.erp_plan_unit_needs(v_unit.id,v_id);
      if exists(select 1 from jsonb_array_elements(v_needs->'needs') x where x->>'kind' in ('ram','storage')) or exists(select 1 from jsonb_array_elements(v_needs->'remove') x) or jsonb_array_length(coalesce(v_needs->'blocked','[]'))>0 then v_missing:=array_append(v_missing,'configuration_not_installed'); end if;
      if exists(select 1 from jsonb_array_elements(v_needs->'needs') x where x->>'kind' not in ('ram','storage')) and not (v_admin and v_reason is not null and coalesce((p_payload->>'authorizePending')::boolean,false)) then v_missing:=array_append(v_missing,'other_parts_pending'); end if;
    end if;
    if exists(select 1 from public.workshop_faults where unit_id=v_unit.id and status<>'solved') and length(coalesce(v_reason,''))<3 then v_missing:=array_append(v_missing,'open_faults_need_note'); end if;
    v_loc:=nullif(p_payload->>'locationId','')::uuid;
    if v_loc is null or not exists(select 1 from public.workshop_locations where id=v_loc and active) then v_missing:=array_append(v_missing,'destination_required'); end if;
    if cardinality(v_missing)>0 then raise exception 'fase2_finish_blocked:%',array_to_string(v_missing,','); end if;
    insert into public.workshop_fase2_completions(unit_id,completed_by,location_id,checklist,note)
    values(v_unit.id,v_actor,v_loc,jsonb_build_object('needs',v_needs,'cost',public.erp_unit_updated_cost(v_unit.id),'openFaults',(select count(*) from public.workshop_faults where unit_id=v_unit.id and status<>'solved')),v_reason);
    update public.config_plan_units set status='completed',closed_at=now() where unit_id=v_unit.id and status='planned';
    update public.product_units set location_id=v_loc,workshop_phase=case when workshop_phase in ('reception','diagnosis','technical','repair') then 'aesthetic' else workshop_phase end where id=v_unit.id;
    perform public.erp_fase2_event(v_unit.id,'fase2.finish',jsonb_build_object('locationId',v_unit.location_id,'phase',v_unit.workshop_phase),jsonb_build_object('locationId',v_loc,'stage','completed','label','FASE 2 completada — Listo para alistamiento'),v_reason,p_key);
    v_result:=jsonb_build_object('unitId',v_unit.id,'stage','completed');

  elsif p_action='fase2_reopen' then
    if not v_admin or v_reason is null then raise exception 'erp_forbidden'; end if;
    update public.workshop_fase2_completions set reopened_by=v_actor,reopened_at=now(),reopen_reason=v_reason where unit_id=(p_payload->>'unitId')::uuid and reopened_at is null returning id into v_id;
    if v_id is null then raise exception 'fase2_not_completed'; end if;
    perform public.erp_fase2_event((p_payload->>'unitId')::uuid,'fase2.reopen','{}',jsonb_build_object('completionId',v_id),v_reason,p_key);
    v_result:=jsonb_build_object('id',v_id);

  else
    raise exception 'fase2_unknown_action';
  end if;

  insert into public.workshop_operations(id,actor_id,action,payload,result) values(p_key,v_actor,'plan.'||p_action,p_payload,v_result);
  return v_result;
end $$;

do $$ declare f text; begin
  foreach f in array array['erp_sale_cost_adjust(jsonb,uuid)','erp_sale_cost_basis(uuid[])','erp_hardware_profile(uuid)','erp_hardware_profile_save(jsonb,uuid)','erp_unit_photo_add_context(uuid,text,text,integer,text,text)'] loop
    execute format('revoke all on function public.%s from public,anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  foreach f in array array['erp_sale_cost_snapshot()','erp_model_key(text,text,text)','erp_storage_port_of(jsonb)','erp_group_purchases(text)','erp_plan_unit_needs(uuid,uuid)',
      'erp_component_matches(public.product_units,text)','erp_group_cost(uuid,text)','erp_fase2_stage(uuid)'] loop
    execute format('revoke all on function public.%s from public,anon,authenticated', f);
  end loop;
end $$;

commit;
notify pgrst, 'reload schema';
