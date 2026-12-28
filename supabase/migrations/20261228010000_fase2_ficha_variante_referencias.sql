-- FASE 2 · ficha técnica: la variante del modelo se guarda (antes se perdía al recargar y un nuevo guardado la borraba)
-- y el administrador puede retirar una referencia de modelo equivocada, con motivo y constancia. Nada se borra:
-- la referencia retirada queda en la tabla marcada como retirada y el retiro queda en su propio historial inmutable.
begin;

-- 1. Variante guardada en la ficha ----------------------------------------------------------------------------------
alter table public.unit_hardware_profiles add column if not exists variant text check (variant is null or length(variant)<=80);
-- Recupera la variante de las fichas ya guardadas a partir de su clave (marca|modelo|variante).
update public.unit_hardware_profiles set variant=nullif(split_part(model_key,'|',3),'')
  where variant is null and model_key is not null and nullif(split_part(model_key,'|',3),'') is not null;

-- 2. Retiro auditado de referencias ---------------------------------------------------------------------------------
alter table public.hardware_model_references add column if not exists retired_at timestamptz;
alter table public.hardware_model_references add column if not exists retired_by uuid references public.profiles(id);
alter table public.hardware_model_references add column if not exists retire_reason text check (retire_reason is null or length(retire_reason)<=1000);
create table if not exists public.hardware_model_reference_events (
  id uuid primary key default gen_random_uuid(),
  model_key text not null, action text not null check (action in ('retire')),
  before_data jsonb not null, reason text not null check (length(reason) between 3 and 1000),
  actor_id uuid not null references public.profiles(id), created_at timestamptz not null default now(), session_id text, station text
);
alter table public.hardware_model_reference_events enable row level security;
revoke all on table public.hardware_model_reference_events from anon, authenticated;
drop trigger if exists hardware_model_reference_events_immutable on public.hardware_model_reference_events;
create trigger hardware_model_reference_events_immutable before update or delete on public.hardware_model_reference_events for each row execute function public.erp_workshop_immutable();
drop trigger if exists hardware_model_reference_events_station on public.hardware_model_reference_events;
create trigger hardware_model_reference_events_station before insert on public.hardware_model_reference_events for each row execute function public.erp_stamp_station();

-- 3. Lectura de la ficha: la clave sale siempre de la marca y el modelo vigentes (si se corrigió la recepción, la ficha
--    ya apunta al modelo correcto) más la variante guardada. Una referencia retirada no se sugiere.
create or replace function public.erp_hardware_profile(p_unit uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare h public.unit_hardware_profiles%rowtype; prof jsonb; v_key text; v_ref public.hardware_model_references%rowtype;
begin
  perform public.erp_assert_permission('inventory.read');
  select * into h from public.unit_hardware_profiles where unit_id=p_unit;
  prof:=public.erp_unit_profile(p_unit);
  v_key:=coalesce(public.erp_model_key(prof->>'brand',prof->>'model',h.variant),h.model_key);
  select * into v_ref from public.hardware_model_references where model_key=v_key and retired_at is null;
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

-- 4. Guardar la ficha: igual que antes, más la variante. Volver a compartir una referencia retirada la reactiva.
create or replace function public.erp_hardware_profile_save(p_payload jsonb, p_key uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_unit uuid:=(p_payload->>'unitId')::uuid; h public.unit_hardware_profiles%rowtype; v_before jsonb; v_prev public.workshop_operations%rowtype; v_port jsonb; v_key text; prof jsonb;
  v_variant text:=nullif(btrim(regexp_replace(coalesce(p_payload->>'variant',''),'\s+',' ','g')),'');
begin
  perform public.erp_assert_permission('inventory.manage');
  select * into v_prev from public.workshop_operations where id=p_key;
  if found then return v_prev.result; end if;
  if not exists(select 1 from public.product_units where id=v_unit and asset_kind='computer') then raise exception 'workshop_unit_missing'; end if;
  if v_variant is not null and (length(v_variant)>80 or position('|' in v_variant)>0) then raise exception 'fase2_variant_invalid'; end if;
  for v_port in select * from jsonb_array_elements(coalesce(p_payload->'storagePorts','[]')) loop
    if v_port->>'type' not in ('sata25','m2_sata','m2_nvme','m2_sata_nvme','msata','unknown') then raise exception 'fase2_port_invalid'; end if;
  end loop;
  select * into h from public.unit_hardware_profiles where unit_id=v_unit for update;
  if found and (p_payload->>'version')::integer is distinct from h.row_version then raise exception 'workshop_version_conflict'; end if;
  v_before:=case when found then to_jsonb(h) end;
  prof:=public.erp_unit_profile(v_unit);
  v_key:=coalesce(public.erp_model_key(prof->>'brand',prof->>'model',v_variant),h.model_key);
  insert into public.unit_hardware_profiles(unit_id,ram_tech,ram_soldered_gb,ram_slots,ram_max_per_slot_gb,ram_max_total_gb,ram_restrictions,ram_verification,
    storage_ports,storage_integrated,storage_restrictions,storage_verification,notes,model_key,variant,updated_by,updated_at)
  values(v_unit,nullif(p_payload->>'ramTech',''),nullif(p_payload->>'ramSolderedGb','')::numeric,nullif(p_payload->>'ramSlots','')::int,nullif(p_payload->>'ramMaxPerSlotGb','')::int,
    nullif(p_payload->>'ramMaxTotalGb','')::int,nullif(btrim(p_payload->>'ramRestrictions'),''),coalesce(nullif(p_payload->>'ramVerification',''),'unknown'),
    coalesce(p_payload->'storagePorts','[]'),coalesce((p_payload->>'storageIntegrated')::boolean,false),nullif(btrim(p_payload->>'storageRestrictions'),''),
    coalesce(nullif(p_payload->>'storageVerification',''),'unknown'),nullif(btrim(p_payload->>'notes'),''),v_key,v_variant,auth.uid(),now())
  on conflict (unit_id) do update set ram_tech=excluded.ram_tech,ram_soldered_gb=excluded.ram_soldered_gb,ram_slots=excluded.ram_slots,ram_max_per_slot_gb=excluded.ram_max_per_slot_gb,
    ram_max_total_gb=excluded.ram_max_total_gb,ram_restrictions=excluded.ram_restrictions,ram_verification=excluded.ram_verification,storage_ports=excluded.storage_ports,
    storage_integrated=excluded.storage_integrated,storage_restrictions=excluded.storage_restrictions,storage_verification=excluded.storage_verification,notes=excluded.notes,
    model_key=excluded.model_key,variant=excluded.variant,updated_by=auth.uid(),updated_at=now(),row_version=unit_hardware_profiles.row_version+1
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
    on conflict (model_key) do update set data=excluded.data,source_unit_id=excluded.source_unit_id,verified_by=excluded.verified_by,verified_at=now(),
      retired_at=null,retired_by=null,retire_reason=null;
  end if;
  insert into public.workshop_operations(id,actor_id,action,payload,result) values(p_key,auth.uid(),'hardware.profile_save',p_payload,jsonb_build_object('unitId',v_unit,'version',h.row_version));
  return jsonb_build_object('unitId',v_unit,'version',h.row_version);
end $$;

-- 5. Lista de referencias (administrador): vigentes y retiradas, con cuántos equipos usan cada clave.
create or replace function public.erp_hardware_references() returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  perform public.erp_assert_permission('users.manage');
  return coalesce((select jsonb_agg(jsonb_build_object('modelKey',r.model_key,'data',r.data,'verifiedAt',r.verified_at,
      'verifiedBy',(select coalesce(display_name,email) from public.profiles where id=r.verified_by),
      'fromUnit',(select unit_code from public.product_units where id=r.source_unit_id),
      'units',(select count(*) from public.unit_hardware_profiles h where h.model_key=r.model_key),
      'retiredAt',r.retired_at,'retiredBy',(select coalesce(display_name,email) from public.profiles where id=r.retired_by),'retireReason',r.retire_reason)
    order by r.retired_at is not null, r.model_key) from public.hardware_model_references r),'[]');
end $$;

-- 6. Retirar una referencia (administrador, con motivo). No toca la ficha de ningún equipo.
create or replace function public.erp_hardware_reference_retire(p_payload jsonb, p_key uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare r public.hardware_model_references%rowtype; v_prev public.workshop_operations%rowtype; v_reason text:=btrim(coalesce(p_payload->>'reason',''));
begin
  perform public.erp_assert_permission('users.manage');
  select * into v_prev from public.workshop_operations where id=p_key;
  if found then return v_prev.result; end if;
  if length(v_reason)<3 then raise exception 'workshop_reason_required'; end if;
  select * into r from public.hardware_model_references where model_key=p_payload->>'modelKey' for update;
  if not found then raise exception 'fase2_reference_missing'; end if;
  if r.retired_at is not null then raise exception 'fase2_reference_retired'; end if;
  insert into public.hardware_model_reference_events(model_key,action,before_data,reason,actor_id) values(r.model_key,'retire',to_jsonb(r),v_reason,auth.uid());
  update public.hardware_model_references set retired_at=now(),retired_by=auth.uid(),retire_reason=v_reason where model_key=r.model_key;
  insert into public.workshop_operations(id,actor_id,action,payload,result) values(p_key,auth.uid(),'hardware.reference_retire',p_payload,jsonb_build_object('modelKey',r.model_key));
  return jsonb_build_object('modelKey',r.model_key);
end $$;

do $$ declare f text; begin
  foreach f in array array['erp_hardware_profile(uuid)','erp_hardware_profile_save(jsonb,uuid)','erp_hardware_references()','erp_hardware_reference_retire(jsonb,uuid)'] loop
    execute format('revoke all on function public.%s from public,anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

commit;
notify pgrst, 'reload schema';
