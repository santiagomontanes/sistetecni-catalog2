-- Taller · etapa 3: piezas de cambio (batería, pantalla, teclado).
-- En el diagnóstico se marca la pieza «para cambiar». Queda pendiente y NO detiene el paso 4: la configuración final se
-- puede terminar mientras llega. Su costo entra al equipo solo cuando se compra e instala (instalación directa, sin repetir
-- el diagnóstico ni devolver el equipo a técnico). Una prueba obligatoria con falla cubierta por una pieza de cambio pendiente
-- no impide aprobar el diagnóstico. Las pendientes se ven como alerta y en «Piezas que faltan».
begin;

-- 1. Piezas de cambio ------------------------------------------------------------------------------------------------
create table if not exists public.unit_swap_parts (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references public.product_units(id),
  kind text not null check (kind in ('battery','screen','keyboard')),
  for_model text not null check (length(btrim(for_model)) between 2 and 120),
  note text check (note is null or length(note)<=500),
  source text not null default 'diagnosis' check (source in ('diagnosis','configuration')),
  status text not null default 'pending' check (status in ('pending','installed','cancelled')),
  component_id uuid references public.product_units(id),
  created_by uuid not null references public.profiles(id), created_at timestamptz not null default now(),
  resolved_by uuid references public.profiles(id), resolved_at timestamptz, resolve_note text check (resolve_note is null or length(resolve_note)<=500),
  session_id text, station text,
  check ((status='pending')=(resolved_at is null)),
  check ((status='installed')=(component_id is not null))
);
create unique index if not exists unit_swap_parts_one_pending on public.unit_swap_parts(unit_id,kind) where status='pending';
alter table public.unit_swap_parts enable row level security;
revoke all on table public.unit_swap_parts from anon, authenticated;
drop trigger if exists unit_swap_parts_station on public.unit_swap_parts;
create trigger unit_swap_parts_station before insert on public.unit_swap_parts for each row execute function public.erp_stamp_station();

-- Necesidades de las piezas de cambio pendientes (marcadas «swap»: no detienen el paso 4).
create or replace function public.erp_unit_swap_needs(p_unit uuid) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('kind',s.kind,'tech',s.for_model,'form','-','gb',null,'quantity',1,
    'groupKey',s.kind||'|'||coalesce(nullif(public.erp_model_norm(s.for_model),''),'?'),'compatibilityPending',false,'swap',true,'swapId',s.id) order by s.created_at),'[]')
  from public.unit_swap_parts s where s.unit_id=p_unit and s.status='pending';
$$;

-- Prueba → tipo de pieza de cambio que la cubre.
create or replace function public.erp_swap_kind_for_test(p_code text) returns text
language sql immutable set search_path=public,pg_temp as $$
  select case when p_code in ('screen','brightness','dead_pixels','screen_lines') then 'screen' when p_code='keyboard' then 'keyboard' when p_code like 'battery%' then 'battery' end;
$$;

-- 2. Cálculo de piezas, coincidencia, etapa, necesidades automáticas (copias de la etapa 2 con las piezas de cambio) --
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

  if t.battery_required and prof->>'hasBattery'<>'yes' and not exists(select 1 from public.unit_swap_parts s where s.unit_id=p_unit and s.kind='battery' and s.status='pending') then
    v_out:=v_out||jsonb_build_object('kind','battery','tech',concat_ws(' ',prof->>'brand',prof->>'model'),'form','-','gb',null,'quantity',1,
      'groupKey','battery|'||coalesce(nullif(public.erp_model_norm(concat_ws(' ',prof->>'brand',prof->>'model')),''),'?'),'compatibilityPending',true,'swap',true);
  end if;
  v_out:=v_out||public.erp_unit_swap_needs(p_unit);
  return jsonb_build_object('needs',v_out,'keep',v_keep,'remove',v_remove,'blocked',v_blocked,'profile',prof,
    'hardware',case when h.unit_id is null then null else jsonb_build_object('ramSlots',h.ram_slots,'ramMaxTotalGb',h.ram_max_total_gb,'ramVerification',h.ram_verification,'storagePorts',h.storage_ports,'storageVerification',h.storage_verification) end);
end $$;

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
      when 'battery' then public.erp_model_norm(coalesce(nullif(p_unit.component_attributes->>'forModel',''),p_unit.component_attributes->>'notes'))=split_part(p_group,'|',2)
      when 'screen' then public.erp_model_norm(coalesce(nullif(p_unit.component_attributes->>'forModel',''),p_unit.component_attributes->>'notes'))=split_part(p_group,'|',2)
      when 'keyboard' then public.erp_model_norm(coalesce(nullif(p_unit.component_attributes->>'forModel',''),p_unit.component_attributes->>'notes'))=split_part(p_group,'|',2)
      else false end;
$$;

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
  -- Configuración vigente: plan manual, personalización del equipo o la del producto (etapa 2).
  n:=public.erp_unit_effective_needs(p_unit);
  if n is null then return 'config_pending'; end if;
  -- Piezas de cambio (batería, pantalla, teclado): no detienen la configuración final (etapa 3).
  n:=jsonb_set(n,'{needs}',coalesce((select jsonb_agg(x) from jsonb_array_elements(n->'needs') x where not coalesce((x->>'swap')::boolean,false)),'[]'));
  select * into pu from public.config_plan_units where unit_id=p_unit and status='planned';
  if jsonb_array_length(coalesce(n->'blocked','[]'))>0 then return 'config_pending'; end if;
  if jsonb_array_length(n->'needs')=0 and jsonb_array_length(n->'remove')=0 then
    if exists(select 1 from public.workshop_diagnoses x where x.unit_id=p_unit and x.status='approved'
        and x.closed_at>coalesce((select max(e.created_at) from public.workshop_events e where e.unit_id=p_unit and e.event_type='component_move'),'-infinity')) then return 'hardware_verified'; end if;
    return 'final_verification_pending';
  end if;
  if exists(select 1 from public.component_reservations where unit_id=p_unit and plan_id=pu.plan_id and status='consumed') then return 'assembly_in_progress'; end if;
  select count(*) into v_res from public.component_reservations where unit_id=p_unit and status='active';
  if v_res=0 and pu.plan_id is null then return 'components_pending'; end if;
  if v_res=0 then return case when exists(select 1 from public.config_plans where id=pu.plan_id and status='approved') then 'components_pending' else 'config_planned' end; end if;
  if v_res>=jsonb_array_length(n->'needs') then return 'components_reserved'; end if;
  return 'components_pending';
end $$;

create or replace function public.erp_auto_needs() returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_units jsonb; v_groups jsonb; v_fin boolean:=public.erp_has_permission('profitability.view'); v_without integer;
begin
  perform public.erp_assert_permission('inventory.read');
  with base as (
    select u.id, u.unit_code, u.product_id, public.erp_unit_effective_target(u.id) e, public.erp_fase2_stage(u.id)='completed' done,
      exists(select 1 from public.unit_swap_parts s where s.unit_id=u.id and s.status='pending') swaps
    from public.product_units u where u.asset_kind='computer' and u.status not in ('sold','retired')
      and (public.erp_fase2_stage(u.id)<>'completed' or exists(select 1 from public.unit_swap_parts s where s.unit_id=u.id and s.status='pending')))
  select coalesce(jsonb_agg(jsonb_build_object('unitId',b.id,'code',b.unit_code,'productId',b.product_id,'productTitle',(select title from public.products where id=b.product_id),
      'source',b.e->>'source','reason',b.e->>'reason','spec',b.e->'spec','needs',n->'needs','blocked',coalesce(n->'blocked','[]'),'remove',n->'remove','profile',n->'profile') order by b.unit_code)
      filter (where (b.e->>'source' in ('product','unit') and not b.done) or (b.swaps and b.e->>'source' is distinct from 'plan')),'[]'),
    count(*) filter (where b.e->>'source' is null and not b.done)
  into v_units, v_without
  from base b cross join lateral (select case when b.e->>'source' in ('product','unit') and not b.done then public.erp_needs_for_target(b.id,b.e->'spec')
    else jsonb_build_object('needs',public.erp_unit_swap_needs(b.id),'blocked','[]'::jsonb,'remove','[]'::jsonb,'profile',public.erp_unit_profile(b.id)) end n) x;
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

-- 3. Aprobar el diagnóstico: una falla cubierta por una pieza de cambio pendiente no lo impide ----------------------
create or replace function public.erp_fase2_missing_required(p_diag uuid) returns text[]
language sql stable security definer set search_path=public,pg_temp as $$
  select coalesce(array_agg(d.code order by d.sort),'{}')
  from public.workshop_diagnoses g
  join public.workshop_test_definitions d on d.active and d.required and public.erp_fase2_device_type(g.unit_id)=any(d.applies_to)
    and (g.kind='diagnosis' or d.code in ('power_on','boot','ram_detect','ram_test','storage_detect','storage_function','stability'))
  left join public.erp_fase2_current_results(g.id) c on c.test_code=d.code
  where g.id=p_diag and not (c.result='passed' or (c.result='not_applicable' and length(btrim(coalesce(c.note,'')))>=3)
    or (c.result='failed' and exists(select 1 from public.unit_swap_parts s where s.unit_id=g.unit_id and s.status='pending' and s.kind=public.erp_swap_kind_for_test(d.code))));
$$;

-- 4. Alertas: se agregan las piezas de cambio pendientes ------------------------------------------------------------
create or replace function public.erp_fase2_alerts(p_unit uuid) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
  select jsonb_build_object(
    'openFaults',(select count(*) from public.workshop_faults where unit_id=p_unit and status<>'solved'),
    'criticalFaults',(select count(*) from public.workshop_faults where unit_id=p_unit and status<>'solved' and (severity='critical' or blocking)),
    'faults',coalesce((select jsonb_agg(jsonb_build_object('id',id,'description',description,'status',status,'severity',severity) order by created_at desc) from (select * from public.workshop_faults where unit_id=p_unit and status<>'solved' order by created_at desc limit 5) f),'[]'),
    'toolsInstalled',(select count(*) from public.workshop_temp_changes where unit_id=p_unit and closed_at is null and change_kind='tool_installed'),
    'ownRemoved',(select count(*) from public.workshop_temp_changes where unit_id=p_unit and closed_at is null and change_kind='own_removed'),
    'swapParts',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'kind',s.kind,'forModel',s.for_model,'note',s.note,'source',s.source,'createdAt',s.created_at,
        'by',(select coalesce(p.display_name,p.email) from public.profiles p where p.id=s.created_by)) order by s.created_at) from public.unit_swap_parts s where s.unit_id=p_unit and s.status='pending'),'[]'));
$$;

-- Historial de piezas de cambio de un equipo (pendientes, instaladas y canceladas).
create or replace function public.erp_unit_swap_parts(p_unit uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  perform public.erp_assert_permission('inventory.read');
  return coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'kind',s.kind,'forModel',s.for_model,'note',s.note,'source',s.source,'status',s.status,'createdAt',s.created_at,
      'by',(select coalesce(p.display_name,p.email) from public.profiles p where p.id=s.created_by),'station',s.station,
      'resolvedAt',s.resolved_at,'resolvedBy',(select coalesce(p.display_name,p.email) from public.profiles p where p.id=s.resolved_by),'resolveNote',s.resolve_note,
      'componentCode',(select unit_code from public.product_units c where c.id=s.component_id),
      'cost',case when public.erp_has_permission('profitability.view') then (select amount_cop from public.cost_entries e join public.product_units c on c.component_cost_entry_id=e.id where c.id=s.component_id) end)
    order by (s.status<>'pending'), s.created_at desc) from public.unit_swap_parts s where s.unit_id=p_unit),'[]');
end $$;

-- 5. Comandos: marcar, cancelar e instalar una pieza de cambio -------------------------------------------------------
create or replace function public.erp_swap_command(p_action text, p_payload jsonb, p_key uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_actor uuid:=auth.uid(); v_prev public.workshop_operations%rowtype; v_result jsonb:='{}';
  v_unit public.product_units%rowtype; v_comp public.product_units%rowtype; v_swap public.unit_swap_parts%rowtype;
  v_reason text:=nullif(btrim(p_payload->>'reason'),''); v_note text:=nullif(btrim(p_payload->>'note'),''); v_model text; v_cost uuid; v_id uuid;
begin
  perform public.erp_assert_permission('inventory.manage');
  if p_key is null or p_payload is null or jsonb_typeof(p_payload)<>'object' or octet_length(p_payload::text)>20000 then raise exception 'fase2_invalid_request'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_key::text,719));
  select * into v_prev from public.workshop_operations where id=p_key;
  if found then
    if v_prev.actor_id<>v_actor or v_prev.action<>'swap.'||p_action or v_prev.payload<>p_payload then raise exception 'workshop_idempotency_conflict'; end if;
    return v_prev.result;
  end if;
  if not coalesce((select enabled from public.erp_workshop_settings limit 1),false) then raise exception 'workshop_disabled'; end if;
  perform set_config('erp.workshop_write','on',true);
  perform set_config('erp.fase2_write','on',true);

  if p_action='swap_add' then
    select * into v_unit from public.product_units where id=(p_payload->>'unitId')::uuid for update;
    if not found or v_unit.asset_kind<>'computer' or v_unit.status in ('sold','retired') then raise exception 'workshop_unit_missing'; end if;
    if coalesce(p_payload->>'kind','') not in ('battery','screen','keyboard') then raise exception 'fase2_invalid_request'; end if;
    v_model:=btrim(regexp_replace(coalesce(nullif(btrim(p_payload->>'forModel'),''),
      concat_ws(' ',public.erp_unit_profile(v_unit.id)->>'brand',public.erp_unit_profile(v_unit.id)->>'model')),'\s+',' ','g'));
    if length(v_model)<2 then raise exception 'swap_model_required'; end if;
    if exists(select 1 from public.unit_swap_parts where unit_id=v_unit.id and kind=p_payload->>'kind' and status='pending') then raise exception 'swap_already_pending'; end if;
    insert into public.unit_swap_parts(unit_id,kind,for_model,note,created_by) values(v_unit.id,p_payload->>'kind',left(v_model,120),left(v_note,500),v_actor) returning id into v_id;
    perform public.erp_fase2_event(v_unit.id,'fase2.swap_add','{}',jsonb_build_object('swapId',v_id,'kind',p_payload->>'kind','forModel',v_model),v_note,p_key);
    v_result:=jsonb_build_object('id',v_id);

  elsif p_action in ('swap_cancel','swap_install') then
    select * into v_swap from public.unit_swap_parts where id=(p_payload->>'swapId')::uuid for update;
    if not found then raise exception 'swap_missing'; end if;
    if v_swap.status<>'pending' then raise exception 'swap_not_pending'; end if;
    select * into v_unit from public.product_units where id=v_swap.unit_id for update;
    if v_unit.status in ('sold','retired') then raise exception 'workshop_unit_missing'; end if;

    if p_action='swap_cancel' then
      if length(coalesce(v_reason,''))<3 then raise exception 'workshop_reason_required'; end if;
      update public.unit_swap_parts set status='cancelled',resolved_by=v_actor,resolved_at=now(),resolve_note=left(v_reason,500) where id=v_swap.id;
      perform public.erp_fase2_event(v_unit.id,'fase2.swap_cancel',jsonb_build_object('swapId',v_swap.id,'status','pending'),jsonb_build_object('status','cancelled','kind',v_swap.kind),v_reason,p_key);
      v_result:=jsonb_build_object('id',v_swap.id,'status','cancelled');
    else
      select * into v_comp from public.product_units where upper(unit_code)=upper(btrim(coalesce(p_payload->>'componentCode',''))) or id=nullif(p_payload->>'componentId','')::uuid for update limit 1;
      if not found or v_comp.asset_kind='computer' then raise exception 'workshop_component_missing'; end if;
      if v_comp.asset_kind<>v_swap.kind then raise exception 'swap_kind_mismatch'; end if;
      if v_comp.installed_in_unit_id is not null or v_comp.operational_use<>'stock' or v_comp.status in ('sold','retired') then raise exception 'workshop_component_unavailable'; end if;
      if v_comp.component_condition is distinct from 'functional' then raise exception 'swap_component_not_tested'; end if;
      if exists(select 1 from public.component_reservations r where r.component_id=v_comp.id and r.status='active' and r.unit_id is distinct from v_unit.id) then raise exception 'fase2_component_reserved'; end if;
      if coalesce(nullif(v_comp.component_attributes->>'forModel',''),'')<>'' and public.erp_model_norm(v_comp.component_attributes->>'forModel')<>public.erp_model_norm(v_swap.for_model)
         and length(coalesce(v_reason,''))<3 then raise exception 'swap_model_mismatch'; end if;
      -- El costo de la pieza pasa al equipo una sola vez (igual que «Instalar componente»).
      v_cost:=null;
      if coalesce(v_comp.acquisition_cost_cop,0)>0 then
        insert into public.cost_entries(cost_number,entry_kind,category,product_unit_id,description,amount_cop,reference_type,reference_id,created_by)
        values('CST-'||lpad(nextval('public.cost_entry_number_seq')::text,6,'0'),'cost','spare_part',v_unit.id,'Pieza de cambio '||v_comp.unit_code,v_comp.acquisition_cost_cop,'workshop_component',v_comp.id,v_actor) returning id into v_cost;
      end if;
      update public.product_units set installed_in_unit_id=v_unit.id,location_id=v_unit.location_id,component_cost_entry_id=v_cost where id=v_comp.id;
      update public.component_reservations set status='consumed',closed_by=v_actor,closed_at=now(),close_reason='Pieza de cambio instalada' where component_id=v_comp.id and status='active';
      insert into public.inventory_movements(unit_id,product_id,movement_type,from_status,to_status,created_by,reason,metadata)
      values(v_comp.id,v_comp.product_id,'adjustment',v_comp.status,v_comp.status,v_actor,coalesce(v_reason,'Pieza de cambio instalada'),
        jsonb_build_object('direction','install','computerId',v_unit.id,'swapId',v_swap.id,'fromLocation',v_comp.location_id,'operationId',p_key));
      update public.unit_swap_parts set status='installed',component_id=v_comp.id,resolved_by=v_actor,resolved_at=now(),resolve_note=left(coalesce(v_reason,v_note),500) where id=v_swap.id;
      perform public.erp_fase2_event(v_unit.id,'fase2.swap_install',jsonb_build_object('swapId',v_swap.id,'status','pending'),
        jsonb_build_object('status','installed','kind',v_swap.kind,'componentId',v_comp.id,'component',v_comp.unit_code,'costEntryId',v_cost,'amount',v_comp.acquisition_cost_cop),coalesce(v_reason,v_note),p_key);
      v_result:=jsonb_build_object('id',v_swap.id,'status','installed','component',v_comp.unit_code);
    end if;
  else
    raise exception 'fase2_unknown_action';
  end if;

  insert into public.workshop_operations(id,actor_id,action,payload,result) values(p_key,v_actor,'swap.'||p_action,p_payload,v_result);
  return v_result;
end $$;

-- 6. Terminar la configuración final: las piezas de cambio pendientes no la detienen (copia de la etapa 2) ----------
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
    v_needs:=public.erp_unit_effective_needs(v_unit.id);
    if v_needs is null then v_missing:=array_append(v_missing,'no_configuration');
    else
      if exists(select 1 from jsonb_array_elements(v_needs->'needs') x where x->>'kind' in ('ram','storage')) or exists(select 1 from jsonb_array_elements(v_needs->'remove') x) or jsonb_array_length(coalesce(v_needs->'blocked','[]'))>0 then v_missing:=array_append(v_missing,'configuration_not_installed'); end if;
      if exists(select 1 from jsonb_array_elements(v_needs->'needs') x where x->>'kind' not in ('ram','storage') and not coalesce((x->>'swap')::boolean,false)) and not (v_admin and v_reason is not null and coalesce((p_payload->>'authorizePending')::boolean,false)) then v_missing:=array_append(v_missing,'other_parts_pending'); end if;
    end if;
    if exists(select 1 from public.workshop_faults where unit_id=v_unit.id and status<>'solved') and length(coalesce(v_reason,''))<3 then v_missing:=array_append(v_missing,'open_faults_need_note'); end if;
    v_loc:=nullif(p_payload->>'locationId','')::uuid;
    if v_loc is null or not exists(select 1 from public.workshop_locations where id=v_loc and active) then v_missing:=array_append(v_missing,'destination_required'); end if;
    if cardinality(v_missing)>0 then raise exception 'fase2_finish_blocked:%',array_to_string(v_missing,','); end if;
    -- La batería que pide la configuración y aún no está queda como pieza de cambio pendiente (alerta), sin detener el cierre.
    insert into public.unit_swap_parts(unit_id,kind,for_model,note,source,created_by)
      select v_unit.id,'battery',x->>'tech','La configuración final pide batería','configuration',v_actor
      from jsonb_array_elements(v_needs->'needs') x
      where x->>'kind'='battery' and coalesce(nullif(btrim(x->>'tech'),''),'')<>'' and not exists(select 1 from public.unit_swap_parts s where s.unit_id=v_unit.id and s.kind='battery' and s.status='pending')
      limit 1;
    insert into public.workshop_fase2_completions(unit_id,completed_by,location_id,checklist,note)
    values(v_unit.id,v_actor,v_loc,jsonb_build_object('needs',v_needs,'cost',public.erp_unit_updated_cost(v_unit.id),'openFaults',(select count(*) from public.workshop_faults where unit_id=v_unit.id and status<>'solved'),
      'pendingSwaps',(select coalesce(jsonb_agg(jsonb_build_object('kind',kind,'forModel',for_model)),'[]') from public.unit_swap_parts where unit_id=v_unit.id and status='pending')),v_reason);
    update public.config_plan_units set status='completed',closed_at=now() where unit_id=v_unit.id and status='planned';
    update public.product_units set location_id=v_loc,workshop_phase=case when workshop_phase in ('reception','diagnosis','technical','repair') then 'aesthetic' else workshop_phase end where id=v_unit.id;
    perform public.erp_fase2_event(v_unit.id,'fase2.finish',jsonb_build_object('locationId',v_unit.location_id,'phase',v_unit.workshop_phase),jsonb_build_object('locationId',v_loc,'stage','completed','label','Configuración final terminada — listo para el paso 5'),v_reason,p_key);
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
  foreach f in array array['erp_swap_command(text,jsonb,uuid)','erp_unit_swap_parts(uuid)'] loop
    execute format('revoke all on function public.%s from public,anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  foreach f in array array['erp_unit_swap_needs(uuid)','erp_swap_kind_for_test(text)','erp_needs_for_target(uuid,jsonb)','erp_component_matches(public.product_units,text)',
      'erp_fase2_stage(uuid)','erp_fase2_missing_required(uuid)','erp_fase2_alerts(uuid)'] loop
    execute format('revoke all on function public.%s from public,anon,authenticated', f);
  end loop;
  execute 'revoke all on function public.erp_auto_needs() from public,anon';
  execute 'grant execute on function public.erp_auto_needs() to authenticated';
  execute 'revoke all on function public.erp_plan_command(text,jsonb,uuid) from public,anon';
  execute 'grant execute on function public.erp_plan_command(text,jsonb,uuid) to authenticated';
end $$;

commit;
