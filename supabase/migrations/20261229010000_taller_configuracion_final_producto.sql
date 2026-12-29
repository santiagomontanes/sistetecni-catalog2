-- Taller · etapa 2: configuración final en el producto comercial (desde la recepción), personalización por equipo
-- (pedido del cliente, solo lo que se puede cambiar: RAM, disco, batería) y cálculo automático de piezas que faltan.
-- La RAM «virtual» es solo un dato comercial (memoria virtual de Windows): no entra en ranuras ni compras.
-- El cálculo de piezas es el mismo de los planes: erp_plan_unit_needs pasa a ser un envoltorio de erp_needs_for_target.
begin;

-- 1. Configuración final por producto y personalización por equipo --------------------------------------------------
create table if not exists public.product_target_configs (
  product_id uuid primary key references public.products(id),
  ram_physical_gb integer check (ram_physical_gb is null or ram_physical_gb between 1 and 512),
  ram_virtual_gb integer check (ram_virtual_gb is null or ram_virtual_gb between 0 and 512),
  storage_gb integer check (storage_gb is null or storage_gb between 16 and 32768),
  storage_type text check (storage_type is null or storage_type in ('SSD','HDD')),
  storage_interface text check (storage_interface is null or storage_interface in ('SATA','NVMe','M2_SATA')),
  battery_required boolean not null default false,
  notes text check (notes is null or length(notes)<=500),
  row_version integer not null default 1,
  updated_by uuid references public.profiles(id), updated_at timestamptz not null default now()
);
create table if not exists public.unit_target_overrides (
  unit_id uuid primary key references public.product_units(id),
  ram_physical_gb integer check (ram_physical_gb is null or ram_physical_gb between 1 and 512),
  ram_virtual_gb integer check (ram_virtual_gb is null or ram_virtual_gb between 0 and 512),
  storage_gb integer check (storage_gb is null or storage_gb between 16 and 32768),
  storage_type text check (storage_type is null or storage_type in ('SSD','HDD')),
  storage_interface text check (storage_interface is null or storage_interface in ('SATA','NVMe','M2_SATA')),
  battery_required boolean not null default false,
  reason text not null check (length(reason) between 3 and 500),
  active boolean not null default true,
  row_version integer not null default 1,
  updated_by uuid references public.profiles(id), updated_at timestamptz not null default now()
);
create table if not exists public.target_config_events (
  id uuid primary key default gen_random_uuid(),
  scope text not null check (scope in ('product','unit')), ref_id uuid not null,
  before_data jsonb, after_data jsonb, reason text,
  actor_id uuid not null references public.profiles(id), created_at timestamptz not null default now(), session_id text, station text
);
do $$ declare t text; begin
  foreach t in array array['product_target_configs','unit_target_overrides','target_config_events'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
  end loop;
end $$;
drop trigger if exists target_config_events_immutable on public.target_config_events;
create trigger target_config_events_immutable before update or delete on public.target_config_events for each row execute function public.erp_workshop_immutable();
drop trigger if exists target_config_events_station on public.target_config_events;
create trigger target_config_events_station before insert on public.target_config_events for each row execute function public.erp_stamp_station();

-- 2. Cálculo de piezas para una especificación cualquiera (mismo cuerpo que los planes) ------------------------------
create or replace function public.erp_needs_for_target(p_unit uuid, p_spec jsonb) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare t public.config_plan_targets%rowtype; h public.unit_hardware_profiles%rowtype; prof jsonb;
  v_out jsonb:='[]'; v_keep jsonb:='[]'; v_remove jsonb:='[]'; v_blocked jsonb:='[]';
  v_form text; v_tech text; v_sold numeric; v_rem numeric; v_cnt integer; v_slots integer; v_maxper integer; v_need integer; v_full integer; v_mods integer[]; k integer; m integer;
  v_pending boolean; v_st jsonb; v_iface text; v_port jsonb; v_rmods jsonb; v_ok boolean;
begin
  t:=jsonb_populate_record(null::public.config_plan_targets,p_spec);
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
create or replace function public.erp_plan_unit_needs(p_unit uuid, p_target uuid) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
  select public.erp_needs_for_target(p_unit,(select to_jsonb(t) from public.config_plan_targets t where t.id=p_target));
$$;

-- 3. Especificación (con las columnas de config_plan_targets) y configuración vigente de un equipo -------------------
create or replace function public.erp_target_spec(p_ram integer, p_storage integer, p_type text, p_iface text, p_battery boolean) returns jsonb
language sql immutable as $$
  select jsonb_build_object('ram_total_gb',p_ram,'storage_gb',p_storage,'storage_type',p_type,'storage_interface',p_iface,'battery_required',coalesce(p_battery,false));
$$;

-- Vigente: un plan manual activo manda; si no, la personalización activa del equipo; si no, la del producto.
create or replace function public.erp_unit_effective_target(p_unit uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare u public.product_units%rowtype; o public.unit_target_overrides%rowtype; c public.product_target_configs%rowtype; v_pu public.config_plan_units%rowtype;
begin
  select * into u from public.product_units where id=p_unit;
  select * into v_pu from public.config_plan_units where unit_id=p_unit and status='planned';
  if found then return jsonb_build_object('source','plan','planId',v_pu.plan_id,'planName',(select name from public.config_plans where id=v_pu.plan_id),
    'targetName',(select name from public.config_plan_targets where id=v_pu.target_id),'spec',(select to_jsonb(t) from public.config_plan_targets t where t.id=v_pu.target_id)); end if;
  select * into o from public.unit_target_overrides where unit_id=p_unit and active;
  if found then return jsonb_build_object('source','unit','reason',o.reason,'ramVirtualGb',o.ram_virtual_gb,
    'spec',public.erp_target_spec(o.ram_physical_gb,o.storage_gb,o.storage_type,o.storage_interface,o.battery_required)); end if;
  select * into c from public.product_target_configs where product_id=u.product_id;
  if found and (c.ram_physical_gb is not null or c.storage_gb is not null or c.battery_required) then
    return jsonb_build_object('source','product','ramVirtualGb',c.ram_virtual_gb,
      'spec',public.erp_target_spec(c.ram_physical_gb,c.storage_gb,c.storage_type,c.storage_interface,c.battery_required)); end if;
  return jsonb_build_object('source',null,'spec',null);
end $$;

create or replace function public.erp_target_config_row(p jsonb) returns jsonb
language sql immutable as $$
  select case when p is null then null else jsonb_build_object('ramPhysicalGb',p->'ram_physical_gb','ramVirtualGb',p->'ram_virtual_gb','storageGb',p->'storage_gb','storageType',p->'storage_type',
    'storageInterface',p->'storage_interface','batteryRequired',p->'battery_required','notes',p->'notes','reason',p->'reason','active',p->'active','version',p->'row_version','updatedAt',p->'updated_at') end;
$$;

-- 4. Lecturas --------------------------------------------------------------------------------------------------------
create or replace function public.erp_product_target(p_product uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  perform public.erp_assert_permission('inventory.read');
  return jsonb_build_object('productId',p_product,'title',(select title from public.products where id=p_product),
    'config',public.erp_target_config_row((select to_jsonb(c) from public.product_target_configs c where c.product_id=p_product)));
end $$;

create or replace function public.erp_unit_target(p_unit uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare u public.product_units%rowtype; e jsonb;
begin
  perform public.erp_assert_permission('inventory.read');
  select * into u from public.product_units where id=p_unit and asset_kind='computer';
  if not found then raise exception 'workshop_unit_missing'; end if;
  e:=public.erp_unit_effective_target(p_unit);
  return jsonb_build_object('unitId',p_unit,'productId',u.product_id,'productTitle',(select title from public.products where id=u.product_id),
    'product',public.erp_target_config_row((select to_jsonb(c) from public.product_target_configs c where c.product_id=u.product_id)),
    'override',public.erp_target_config_row((select to_jsonb(o) from public.unit_target_overrides o where o.unit_id=p_unit)),
    'effective',e,
    'result',case when jsonb_typeof(e->'spec')='object' then public.erp_needs_for_target(p_unit,e->'spec') end);
end $$;

-- Necesidades automáticas: equipos sin vender, sin terminar la configuración final y sin plan manual activo.
create or replace function public.erp_auto_needs() returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_units jsonb; v_groups jsonb; v_fin boolean:=public.erp_has_permission('profitability.view'); v_without integer;
begin
  perform public.erp_assert_permission('inventory.read');
  with base as (
    select u.id, u.unit_code, u.product_id, public.erp_unit_effective_target(u.id) e
    from public.product_units u where u.asset_kind='computer' and u.status not in ('sold','retired') and public.erp_fase2_stage(u.id)<>'completed')
  select coalesce(jsonb_agg(jsonb_build_object('unitId',b.id,'code',b.unit_code,'productId',b.product_id,'productTitle',(select title from public.products where id=b.product_id),
      'source',b.e->>'source','reason',b.e->>'reason','spec',b.e->'spec','needs',n->'needs','blocked',coalesce(n->'blocked','[]'),'remove',n->'remove','profile',n->'profile') order by b.unit_code)
      filter (where b.e->>'source' in ('product','unit')),'[]'),
    count(*) filter (where b.e->>'source' is null)
  into v_units, v_without
  from base b cross join lateral (select case when b.e->>'source' in ('product','unit') then public.erp_needs_for_target(b.id,b.e->'spec') end n) x;
  with need as (
    select x->>'groupKey' g, x->>'kind' kind, x->>'tech' tech, x->>'form' form, x->>'gb' gb, sum((x->>'quantity')::int) q, bool_or((x->>'compatibilityPending')::boolean) pend
    from jsonb_array_elements(v_units) u cross join lateral jsonb_array_elements(u->'needs') x group by 1,2,3,4,5),
  calc as (
    select n.*,
      (select count(*) from public.product_units c where public.erp_component_matches(c,n.g) and not exists(select 1 from public.component_reservations r where r.component_id=c.id and r.status='active')) available,
      (select coalesce(sum(l.quantity-l.received_qty),0) from public.part_purchase_request_lines l join public.part_purchase_requests q on q.id=l.request_id
         where l.group_key=n.g and q.status in ('approved','in_progress','partial') and q.plan_id is null) pending_purchase,
      public.erp_group_cost(null,n.g) cost
    from need n)
  select coalesce(jsonb_agg(jsonb_build_object('groupKey',g,'kind',kind,'tech',tech,'form',form,'gb',gb,'required',q,'compatibilityPending',pend,
      'available',available,'pendingPurchase',pending_purchase,'shortageNow',greatest(q-available,0),'shortageProjected',greatest(q-available-pending_purchase,0),
      'unitCost',case when v_fin then cost->'unitCost' end,'costSource',cost->>'source',
      'capital',case when v_fin and cost->>'unitCost' is not null then greatest(q-available,0)*(cost->>'unitCost')::bigint end) order by kind,g),'[]') into v_groups from calc;
  return jsonb_build_object('units',v_units,'groups',v_groups,'withoutTarget',v_without,
    'capitalRequired',case when v_fin then (select coalesce(sum((g->>'capital')::bigint),0) from jsonb_array_elements(v_groups) g) end,
    'capitalIncomplete',exists(select 1 from jsonb_array_elements(v_groups) g where (g->>'shortageNow')::int>0 and g->>'costSource'='pending_quote'));
end $$;

-- 5. Guardar: configuración del producto, personalización del equipo o quitar la personalización ---------------------
create or replace function public.erp_target_config_save(p_payload jsonb, p_key uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_prev public.workshop_operations%rowtype; v_scope text:=p_payload->>'scope'; v_id uuid; v_before jsonb; v_after jsonb; v_reason text:=nullif(btrim(coalesce(p_payload->>'reason','')),'');
  v_ram integer; v_virt integer; v_sto integer; v_type text:=nullif(p_payload->>'storageType',''); v_iface text:=nullif(p_payload->>'storageInterface','');
  v_bat boolean:=coalesce((p_payload->>'batteryRequired')::boolean,false); v_found boolean;
  c public.product_target_configs%rowtype; o public.unit_target_overrides%rowtype;
begin
  perform public.erp_assert_permission('inventory.manage');
  select * into v_prev from public.workshop_operations where id=p_key;
  if found then return v_prev.result; end if;
  begin
    v_id:=(p_payload->>'id')::uuid; v_ram:=nullif(p_payload->>'ramPhysicalGb','')::int; v_virt:=nullif(p_payload->>'ramVirtualGb','')::int; v_sto:=nullif(p_payload->>'storageGb','')::int;
  exception when others then raise exception 'fase2_invalid_request'; end;
  if v_scope='product' then
    if not exists(select 1 from public.products where id=v_id) then raise exception 'fase2_product_missing'; end if;
    select * into c from public.product_target_configs where product_id=v_id for update; v_found:=found;
    if v_found and (p_payload->>'version')::integer is distinct from c.row_version then raise exception 'workshop_version_conflict'; end if;
    v_before:=case when v_found then to_jsonb(c) end;
    insert into public.product_target_configs(product_id,ram_physical_gb,ram_virtual_gb,storage_gb,storage_type,storage_interface,battery_required,notes,updated_by,updated_at)
    values(v_id,v_ram,v_virt,v_sto,v_type,v_iface,v_bat,nullif(btrim(p_payload->>'notes'),''),auth.uid(),now())
    on conflict (product_id) do update set ram_physical_gb=excluded.ram_physical_gb,ram_virtual_gb=excluded.ram_virtual_gb,storage_gb=excluded.storage_gb,storage_type=excluded.storage_type,
      storage_interface=excluded.storage_interface,battery_required=excluded.battery_required,notes=excluded.notes,updated_by=auth.uid(),updated_at=now(),row_version=product_target_configs.row_version+1
    returning * into c;
    v_after:=to_jsonb(c);
  elsif v_scope in ('unit','unit_clear') then
    if not exists(select 1 from public.product_units where id=v_id and asset_kind='computer') then raise exception 'workshop_unit_missing'; end if;
    if v_reason is null or length(v_reason)<3 then raise exception 'workshop_reason_required'; end if;
    select * into o from public.unit_target_overrides where unit_id=v_id for update; v_found:=found;
    if v_found and (p_payload->>'version')::integer is distinct from o.row_version then raise exception 'workshop_version_conflict'; end if;
    v_before:=case when v_found then to_jsonb(o) end;
    if v_scope='unit_clear' then
      if not v_found or not o.active then raise exception 'fase2_override_missing'; end if;
      update public.unit_target_overrides set active=false,updated_by=auth.uid(),updated_at=now(),row_version=row_version+1 where unit_id=v_id returning * into o;
    else
      insert into public.unit_target_overrides(unit_id,ram_physical_gb,ram_virtual_gb,storage_gb,storage_type,storage_interface,battery_required,reason,active,updated_by,updated_at)
      values(v_id,v_ram,v_virt,v_sto,v_type,v_iface,v_bat,v_reason,true,auth.uid(),now())
      on conflict (unit_id) do update set ram_physical_gb=excluded.ram_physical_gb,ram_virtual_gb=excluded.ram_virtual_gb,storage_gb=excluded.storage_gb,storage_type=excluded.storage_type,
        storage_interface=excluded.storage_interface,battery_required=excluded.battery_required,reason=excluded.reason,active=true,updated_by=auth.uid(),updated_at=now(),row_version=unit_target_overrides.row_version+1
      returning * into o;
    end if;
    v_after:=to_jsonb(o);
  else
    raise exception 'fase2_invalid_request';
  end if;
  insert into public.target_config_events(scope,ref_id,before_data,after_data,reason,actor_id) values(case when v_scope='product' then 'product' else 'unit' end,v_id,v_before,v_after,v_reason,auth.uid());
  insert into public.workshop_operations(id,actor_id,action,payload,result) values(p_key,auth.uid(),'target.'||v_scope,p_payload,jsonb_build_object('id',v_id,'version',(v_after->>'row_version')::int));
  return jsonb_build_object('id',v_id,'version',(v_after->>'row_version')::int);
end $$;

do $$ declare f text; begin
  foreach f in array array['erp_product_target(uuid)','erp_unit_target(uuid)','erp_auto_needs()','erp_target_config_save(jsonb,uuid)'] loop
    execute format('revoke all on function public.%s from public,anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  foreach f in array array['erp_needs_for_target(uuid,jsonb)','erp_plan_unit_needs(uuid,uuid)','erp_target_spec(integer,integer,text,text,boolean)','erp_unit_effective_target(uuid)','erp_target_config_row(jsonb)'] loop
    execute format('revoke all on function public.%s from public,anon,authenticated', f);
  end loop;
end $$;

commit;
notify pgrst, 'reload schema';
