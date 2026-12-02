-- FASE 2 · Localizador, planificación individual y por lote, cálculo de faltantes, reservas, solicitudes de compra,
-- seguimiento de capital, costo actualizado, importación futura de diagnósticos y cierre de la FASE 2.
-- Aditiva. No crea asientos contables nuevos: los gastos siguen en cost_entries y las transferencias en unit_cost_allocations.
-- Rollback: drop de las funciones nuevas y del disparador product_units_reservation_guard; las tablas pueden quedarse.
begin;

alter table public.workshop_temp_changes drop constraint if exists workshop_temp_changes_close_kind_check;
alter table public.workshop_temp_changes add constraint workshop_temp_changes_close_kind_check check (close_kind in ('returned','reinstalled','definitive_removal'));

-- 1. Planes de configuración (individual: lot_id nulo y un solo equipo; lote: lot_id).
create table if not exists public.config_plans (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 2 and 120),
  lot_id uuid references public.auction_lots(id),
  status text not null default 'draft' check (status in ('draft','approved','cancelled','completed')),
  version integer not null default 1,
  notes text check (notes is null or length(notes)<=2000),
  created_by uuid not null references public.profiles(id), created_at timestamptz not null default now(),
  approved_by uuid references public.profiles(id), approved_at timestamptz, updated_at timestamptz not null default now()
);
create table if not exists public.config_plan_targets (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.config_plans(id),
  name text not null check (length(btrim(name)) between 1 and 120),
  ram_total_gb integer check (ram_total_gb is null or ram_total_gb between 1 and 512),
  storage_gb integer check (storage_gb is null or storage_gb between 16 and 32768),
  storage_type text check (storage_type is null or storage_type in ('SSD','HDD')),
  storage_interface text check (storage_interface is null or storage_interface in ('SATA','NVMe','M2_SATA')),
  battery_required boolean not null default false,
  other_parts text check (other_parts is null or length(other_parts)<=500),
  product_id uuid references public.products(id),
  quantity integer check (quantity is null or quantity between 1 and 1000),
  active boolean not null default true
);
create table if not exists public.config_plan_units (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.config_plans(id),
  target_id uuid not null references public.config_plan_targets(id),
  unit_id uuid not null references public.product_units(id),
  status text not null default 'planned' check (status in ('planned','released','completed')),
  added_by uuid not null references public.profiles(id), added_at timestamptz not null default now(),
  closed_at timestamptz
);
create unique index if not exists config_plan_units_one_active on public.config_plan_units(unit_id) where status='planned';
create table if not exists public.config_plan_versions (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.config_plans(id),
  version integer not null, action text not null, data jsonb not null default '{}',
  reason text, actor_id uuid not null references public.profiles(id), created_at timestamptz not null default now()
);
-- Precio de referencia de un grupo (cotización o manual). Sin precio = pendiente de cotizar, nunca 0.
create table if not exists public.config_plan_prices (
  plan_id uuid not null references public.config_plans(id),
  group_key text not null check (length(group_key)<=200),
  unit_cost_cop bigint not null check (unit_cost_cop between 1 and 999999999),
  source text not null check (source in ('quote','manual')),
  supplier_id uuid references public.suppliers(id),
  note text check (note is null or length(note)<=500),
  updated_by uuid not null references public.profiles(id), updated_at timestamptz not null default now(),
  primary key (plan_id, group_key)
);

-- 2. Reservas: una pieza, una reserva activa. No transfiere costo; instalar la consume.
create table if not exists public.component_reservations (
  id uuid primary key default gen_random_uuid(),
  component_id uuid not null references public.product_units(id),
  plan_id uuid not null references public.config_plans(id),
  unit_id uuid references public.product_units(id),
  group_key text not null,
  status text not null default 'active' check (status in ('active','released','consumed')),
  created_by uuid not null references public.profiles(id), created_at timestamptz not null default now(),
  closed_by uuid references public.profiles(id), closed_at timestamptz, close_reason text
);
create unique index if not exists component_reservations_one_active on public.component_reservations(component_id) where status='active';
create index if not exists component_reservations_plan on public.component_reservations(plan_id) where status='active';

-- 3. Solicitudes de compra de piezas (no son compras reales: no crean inventario ni pagos).
create sequence if not exists public.part_request_number_seq;
create table if not exists public.part_purchase_requests (
  id uuid primary key default gen_random_uuid(),
  request_number text not null unique default ('SOL-'||lpad(nextval('public.part_request_number_seq')::text,6,'0')),
  plan_id uuid references public.config_plans(id),
  lot_id uuid references public.auction_lots(id),
  status text not null default 'draft' check (status in ('draft','pending_approval','approved','in_progress','partial','received','cancelled')),
  budget_cop bigint check (budget_cop is null or budget_cop>=0),
  incomplete_budget boolean not null default false,
  notes text check (notes is null or length(notes)<=2000),
  requested_by uuid not null references public.profiles(id), requested_at timestamptz not null default now(),
  approved_by uuid references public.profiles(id), approved_at timestamptz, updated_at timestamptz not null default now()
);
create table if not exists public.part_purchase_request_lines (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.part_purchase_requests(id),
  group_key text not null, kind text not null, attrs jsonb not null default '{}',
  quantity integer not null check (quantity between 1 and 1000),
  unit_cost_cop bigint check (unit_cost_cop is null or unit_cost_cop>0),
  cost_source text check (cost_source is null or cost_source in ('last_purchase','average','quote','manual')),
  supplier_id uuid references public.suppliers(id),
  received_qty integer not null default 0 check (received_qty>=0)
);
create table if not exists public.part_purchase_receipts (
  line_id uuid not null references public.part_purchase_request_lines(id),
  component_id uuid not null unique references public.product_units(id),
  received_by uuid not null references public.profiles(id), received_at timestamptz not null default now(),
  primary key (line_id, component_id)
);
create table if not exists public.part_purchase_request_events (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.part_purchase_requests(id),
  from_status text, to_status text, note text, data jsonb not null default '{}',
  actor_id uuid not null references public.profiles(id), created_at timestamptz not null default now()
);

-- 4. Seguimiento de capital (operativo, sin asientos contables). Solo el administrador registra.
create table if not exists public.lot_capital_entries (
  id uuid primary key default gen_random_uuid(),
  lot_id uuid references public.auction_lots(id),
  plan_id uuid references public.config_plans(id),
  request_id uuid references public.part_purchase_requests(id),
  kind text not null check (kind in ('budget','financing_request','capital_contribution','own_cash','purchase_made','payment_made')),
  amount_cop bigint not null check (amount_cop>0),
  note text check (note is null or length(note)<=1000),
  reversal_of uuid unique references public.lot_capital_entries(id),
  actor_id uuid not null references public.profiles(id), created_at timestamptz not null default now(),
  check (lot_id is not null or plan_id is not null or request_id is not null)
);

-- 5. Cierre de la FASE 2.
create table if not exists public.workshop_fase2_completions (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references public.product_units(id),
  completed_by uuid not null references public.profiles(id), completed_at timestamptz not null default now(),
  location_id uuid not null references public.workshop_locations(id),
  checklist jsonb not null, note text,
  reopened_by uuid references public.profiles(id), reopened_at timestamptz, reopen_reason text,
  session_id text, station text
);
create unique index if not exists workshop_fase2_completions_open on public.workshop_fase2_completions(unit_id) where reopened_at is null;

do $$ declare t text; begin
  foreach t in array array['config_plans','config_plan_targets','config_plan_units','config_plan_versions','config_plan_prices','component_reservations','part_purchase_requests','part_purchase_request_lines','part_purchase_receipts','part_purchase_request_events','lot_capital_entries','workshop_fase2_completions'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
  end loop;
  foreach t in array array['config_plan_versions','part_purchase_request_events','lot_capital_entries'] loop
    execute format('drop trigger if exists %I on public.%I', t||'_immutable', t);
    execute format('create trigger %I before update or delete on public.%I for each row execute function public.erp_workshop_immutable()', t||'_immutable', t);
  end loop;
end $$;
drop trigger if exists workshop_fase2_completions_station on public.workshop_fase2_completions;
create trigger workshop_fase2_completions_station before insert on public.workshop_fase2_completions for each row execute function public.erp_stamp_station();

-- 6. Instalar una pieza consume su reserva; una pieza reservada para otro equipo o plan no se instala.
-- Un retiro definitivo de una pieza que estaba fuera temporalmente cierra ese movimiento temporal.
create or replace function public.erp_reservation_guard() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare r public.component_reservations%rowtype;
begin
  if new.installed_in_unit_id is not null and new.installed_in_unit_id is distinct from old.installed_in_unit_id then
    select * into r from public.component_reservations where component_id=new.id and status='active' for update;
    if found then
      if (r.unit_id is not null and r.unit_id<>new.installed_in_unit_id)
        or (r.unit_id is null and not exists(select 1 from public.config_plan_units pu where pu.plan_id=r.plan_id and pu.unit_id=new.installed_in_unit_id and pu.status='planned')) then
        raise exception 'fase2_component_reserved_other';
      end if;
      update public.component_reservations set status='consumed',closed_at=now(),closed_by=auth.uid(),close_reason='Instalada' where id=r.id;
    end if;
  end if;
  if old.installed_in_unit_id is not null and new.installed_in_unit_id is null then
    update public.workshop_temp_changes set closed_at=now(),closed_by=auth.uid(),close_kind='definitive_removal',close_note='Retiro definitivo'
    where item_id=new.id and closed_at is null and change_kind='own_removed';
    update public.component_reservations set status='released',closed_at=now(),closed_by=auth.uid(),close_reason='Retirada del equipo'
    where component_id=new.id and status='active' and unit_id=old.installed_in_unit_id;
  end if;
  if new.operational_use='diagnostic_tool' or new.status in ('sold','retired') or new.component_condition='defective' then
    update public.component_reservations set status='released',closed_at=now(),closed_by=auth.uid(),close_reason='Ya no disponible'
    where component_id=new.id and status='active';
  end if;
  return new;
end $$;
drop trigger if exists product_units_reservation_guard on public.product_units;
create trigger product_units_reservation_guard before update on public.product_units for each row execute function public.erp_reservation_guard();

-- 7. Datos técnicos resumidos de un equipo (recepción + configuración permanente).
create or replace function public.erp_unit_profile(p_unit uuid) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
  with r as (select snapshot s from public.workshop_receipts where unit_id=p_unit order by created_at desc limit 1),
  cpu as (select case when (select s->'cpu'->>'status' from r)='identified' then (select jsonb_build_object('manufacturer',c.manufacturer,'family',c.family,'model',c.model,'generation',c.generation) from public.workshop_cpu_catalog c where c.id=((select s->'cpu'->>'catalogId' from r))::uuid)
    when (select s->'cpu'->>'status' from r)='partial' then jsonb_build_object('manufacturer',(select s->'cpu'->>'manufacturer' from r),'family',(select s->'cpu'->>'family' from r),'generation',(select (s->'cpu'->>'generation')::int from r))
    else null end j),
  parts as (select * from public.product_units where installed_in_unit_id=p_unit and coalesce(component_condition,'untested')<>'defective')
  select jsonb_build_object(
    'brand',coalesce((select s->>'brand' from r),(select p.brand from public.products p join public.product_units u on u.product_id=p.id where u.id=p_unit)),
    'model',coalesce((select s->>'model' from r),(select p.model from public.products p join public.product_units u on u.product_id=p.id where u.id=p_unit)),
    'cpu',(select j from cpu),
    'deviceType',public.erp_fase2_device_type(p_unit),
    'ramGb',(select coalesce(sum((component_attributes->>'capacityGb')::numeric),0) from parts where asset_kind='ram'),
    'ramSolderedGb',(select coalesce(sum((component_attributes->>'capacityGb')::numeric),0) from parts where asset_kind='ram' and component_attributes->>'installation'='soldered'),
    'ramTech',(select max(component_attributes->>'generation') from parts where asset_kind='ram'),
    'ramModules',coalesce((select jsonb_agg(jsonb_build_object('id',id,'code',unit_code,'gb',(component_attributes->>'capacityGb')::numeric,'tech',component_attributes->>'generation','installation',component_attributes->>'installation') order by unit_code) from parts where asset_kind='ram'),'[]'),
    'storage',coalesce((select jsonb_agg(jsonb_build_object('id',id,'code',unit_code,'gb',(component_attributes->>'capacityGb')::numeric,'type',component_attributes->>'technology','interface',component_attributes->>'interface','installation',component_attributes->>'installation') order by unit_code) from parts where asset_kind='storage'),'[]'),
    'storageGb',(select coalesce(sum((component_attributes->>'capacityGb')::numeric),0) from parts where asset_kind='storage'),
    'hasBattery',case when exists(select 1 from parts where asset_kind='battery') then 'yes' else coalesce((select s->>'hasBattery' from r),'unknown') end,
    'battery',(select u.final_battery from public.product_units u where u.id=p_unit));
$$;

-- 8. Necesidades de un equipo frente a un objetivo. Distingue capacidad total y módulo a instalar.
create or replace function public.erp_ram_modules(p_need integer) returns integer[]
language plpgsql immutable as $$
declare v integer:=p_need; m integer; out integer[]:='{}';
begin
  if p_need<=0 then return out; end if;
  foreach m in array array[64,32,16,8,4,2,1] loop
    while v>=m and cardinality(out)<4 loop out:=out||m; v:=v-m; end loop;
  end loop;
  return out;
end $$;

create or replace function public.erp_plan_unit_needs(p_unit uuid, p_target uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare t public.config_plan_targets%rowtype; prof jsonb; v_out jsonb:='[]'; v_fixed numeric; v_removable numeric; v_need integer; v_tech text; v_form text; m integer;
  v_keep jsonb:='[]'; v_remove jsonb:='[]'; v_st jsonb; v_iface text; v_pending boolean;
begin
  select * into t from public.config_plan_targets where id=p_target;
  prof:=public.erp_unit_profile(p_unit);
  v_form:=case when prof->>'deviceType'='desktop' then 'DIMM' else 'SODIMM' end;
  v_tech:=prof->>'ramTech';
  -- RAM: la soldada y la extraíble que se conserva cuentan; solo se pide la diferencia.
  if t.ram_total_gb is not null then
    v_fixed:=(prof->>'ramSolderedGb')::numeric; v_removable:=(prof->>'ramGb')::numeric - v_fixed;
    if v_fixed+v_removable>=t.ram_total_gb then
      v_keep:=v_keep||coalesce(prof->'ramModules','[]');
    else
      v_need:=(t.ram_total_gb-v_fixed-v_removable)::integer;
      v_pending:=v_tech is null;
      -- Si la diferencia no es un módulo estándar, se reemplazan los extraíbles por módulos que completen el total.
      if v_removable>0 and cardinality(public.erp_ram_modules(v_need))>1 then
        v_need:=(t.ram_total_gb-v_fixed)::integer;
        v_remove:=v_remove||coalesce((select jsonb_agg(x) from jsonb_array_elements(prof->'ramModules') x where x->>'installation' is distinct from 'soldered'),'[]');
      else
        v_keep:=v_keep||coalesce(prof->'ramModules','[]');
      end if;
      foreach m in array public.erp_ram_modules(v_need) loop
        v_out:=v_out||jsonb_build_object('kind','ram','tech',coalesce(v_tech,'?'),'form',v_form,'gb',m,'quantity',1,
          'groupKey','ram|'||coalesce(v_tech,'?')||'|'||v_form||'|'||m,'compatibilityPending',v_pending or cardinality(public.erp_ram_modules(v_need))>1);
      end loop;
    end if;
  end if;
  -- Almacenamiento: se conserva un disco que ya cumple; si no, se pide uno y el actual se retira.
  if t.storage_gb is not null then
    select x into v_st from jsonb_array_elements(prof->'storage') x
      where (x->>'gb')::numeric>=t.storage_gb and (t.storage_type is null or x->>'type'=t.storage_type)
        and (t.storage_interface is null or (t.storage_interface='M2_SATA' and x->>'interface'='SATA') or x->>'interface'=t.storage_interface) limit 1;
    if v_st is not null then v_keep:=v_keep||jsonb_build_array(v_st);
    else
      v_iface:=coalesce(t.storage_interface,(select x->>'interface' from jsonb_array_elements(prof->'storage') x where x->>'interface' in ('SATA','NVMe') limit 1));
      v_remove:=v_remove||coalesce((select jsonb_agg(x) from jsonb_array_elements(prof->'storage') x where x->>'installation' is distinct from 'soldered' and x->>'installation' is distinct from 'integrated'),'[]');
      v_out:=v_out||jsonb_build_object('kind','storage','tech',coalesce(t.storage_type,'SSD'),'form',coalesce(v_iface,'?'),'gb',t.storage_gb,'quantity',1,
        'groupKey','storage|'||coalesce(t.storage_type,'SSD')||'|'||coalesce(v_iface,'?')||'|'||t.storage_gb,'compatibilityPending',v_iface is null);
    end if;
  end if;
  if t.battery_required and prof->>'hasBattery'<>'yes' then
    v_out:=v_out||jsonb_build_object('kind','battery','tech',concat_ws(' ',prof->>'brand',prof->>'model'),'form','-','gb',null,'quantity',1,
      'groupKey','battery|'||coalesce(lower(concat_ws(' ',prof->>'brand',prof->>'model')),'?'),'compatibilityPending',true);
  end if;
  return jsonb_build_object('needs',v_out,'keep',v_keep,'remove',v_remove,'profile',prof);
end $$;

-- Pieza disponible para un grupo: funcional, suelta, del inventario (no herramienta), no vendida ni retirada.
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
        and (split_part(p_group,'|',3)='?' or coalesce(p_unit.component_attributes->>'interface','?')=case split_part(p_group,'|',3) when 'M2_SATA' then 'SATA' else split_part(p_group,'|',3) end)
        and (p_unit.component_attributes->>'capacityGb')::numeric=split_part(p_group,'|',4)::numeric
      when 'battery' then lower(coalesce(p_unit.component_attributes->>'notes',''))=split_part(p_group,'|',2)
      else false end;
$$;

-- Estimación de costo por grupo: cotización/manual del plan > último costo de compra > promedio histórico. Sin dato = null.
create or replace function public.erp_group_cost(p_plan uuid, p_group text) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
  select coalesce(
    (select jsonb_build_object('unitCost',unit_cost_cop,'source',source) from public.config_plan_prices where plan_id=p_plan and group_key=p_group),
    (select jsonb_build_object('unitCost',u.acquisition_cost_cop,'source','last_purchase') from public.product_units u
       where u.acquisition_cost_cop>0 and u.asset_kind=split_part(p_group,'|',1)
         and public.erp_component_matches(u::public.product_units,p_group) is not null
         and (u.component_attributes->>'capacityGb')::numeric is not distinct from nullif(split_part(p_group,'|',4),'')::numeric
         and coalesce(u.component_attributes->>'generation',u.component_attributes->>'technology','?') in (split_part(p_group,'|',2))
       order by u.created_at desc limit 1),
    jsonb_build_object('unitCost',null,'source','pending_quote'));
$$;

-- 9. Resumen de un plan: equipos, necesidades, grupos consolidados y capital. Solo lectura.
create or replace function public.erp_plan_summary(p_plan uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare p public.config_plans%rowtype; v_units jsonb; v_groups jsonb; v_fin boolean:=public.erp_has_permission('profitability.view');
begin
  perform public.erp_assert_permission('inventory.read');
  select * into p from public.config_plans where id=p_plan;
  if not found then raise exception 'fase2_plan_missing'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('planUnitId',pu.id,'unitId',u.id,'code',u.unit_code,'targetId',pu.target_id,'target',t.name,'status',pu.status,
      'stage',public.erp_fase2_stage(u.id),'needs',n->'needs','keep',n->'keep','remove',n->'remove','profile',n->'profile',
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
      'unitCost',case when v_fin then cost->'unitCost' end,'costSource',cost->>'source',
      'capital',case when v_fin and cost->>'unitCost' is not null then greatest(q-reserved-available,0)*(cost->>'unitCost')::bigint end) order by kind,g),'[]') into v_groups from calc;

  return jsonb_build_object('plan',to_jsonb(p),
    'targets',coalesce((select jsonb_agg(to_jsonb(t)||jsonb_build_object('assigned',(select count(*) from public.config_plan_units pu where pu.target_id=t.id and pu.status in ('planned','completed')),
        'completed',(select count(*) from public.config_plan_units pu where pu.target_id=t.id and pu.status='completed'),
        'productStock',(select count(*) from public.product_units u where u.product_id=t.product_id and u.status='available'),
        'productTitle',(select title from public.products pr where pr.id=t.product_id)) order by t.name) from public.config_plan_targets t where t.plan_id=p.id and t.active),'[]'),
    'units',v_units,'groups',v_groups,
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

-- 10. Costo actualizado de un equipo (una sola fuente: adquisición, transferencias y cost_entries).
create or replace function public.erp_unit_updated_cost(p_unit uuid) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
  with u as (select * from public.product_units where id=p_unit),
  out_alloc as (select coalesce(sum(a.amount_cop),0) v from public.unit_cost_allocations a where a.source_unit_id=p_unit and a.kind='allocation'
      and not exists(select 1 from public.unit_cost_allocations r where r.reversal_of=a.id)
      and not exists(select 1 from public.product_units c where c.id=a.target_unit_id and c.installed_in_unit_id=p_unit)),
  parts as (select coalesce(sum(amount_cop),0) v from public.cost_entries where product_unit_id=p_unit and category='spare_part'),
  recovered as (select coalesce(sum(c.allocated_cost_cop),0) v, count(*) filter (where c.allocated_cost_cop is null) pending from public.product_units c
      where c.installed_in_unit_id=p_unit and exists(select 1 from public.unit_cost_allocations a where a.target_unit_id=c.id and a.source_unit_id<>p_unit)),
  recovered_pending as (select count(*) n from public.product_units c where c.installed_in_unit_id=p_unit and c.acquisition_cost_cop is null and c.allocated_cost_cop is null
      and c.component_cost_entry_id is null and exists(select 1 from public.workshop_events e where e.unit_id=p_unit and e.event_type='component_move' and e.after_data->>'componentId'=c.id::text)),
  direct as (select coalesce(sum(amount_cop),0) v from public.cost_entries where product_unit_id=p_unit and category in ('repair','labor','upgrade','accessory','other'))
  select jsonb_build_object('historic',(select acquisition_cost_cop from u),'transferredOut',(select v from out_alloc),'installedParts',(select v from parts)+(select v from recovered),
    'directCosts',(select v from direct),
    'updated',case when (select acquisition_cost_cop from u) is null then null else (select acquisition_cost_cop from u)-(select v from out_alloc)+(select v from parts)+(select v from recovered)+(select v from direct) end,
    'provisional',(select acquisition_cost_cop is null from u) or (select pending from recovered)>0 or (select n from recovered_pending)>0,
    'pending',jsonb_strip_nulls(jsonb_build_object('historic',case when (select acquisition_cost_cop from u) is null then true end,
      'recoveredParts',nullif((select pending from recovered),0),'partsWithoutCost',nullif((select n from recovered_pending),0))));
$$;

-- 11. Capital de un lote o plan (operativo).
create or replace function public.erp_capital_summary(p_lot uuid, p_plan uuid) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
  with e as (select kind, sum(amount_cop) filter (where reversal_of is null) - coalesce(sum(amount_cop) filter (where reversal_of is not null),0) v
    from public.lot_capital_entries where (p_lot is not null and lot_id=p_lot) or (p_plan is not null and plan_id=p_plan) group by kind),
  lot_units as (select id from public.product_units where p_lot is not null and auction_lot_id=p_lot and asset_kind='computer')
  select jsonb_build_object(
    'initial',(select coalesce(total_price_cop,0)+coalesce(extra_costs_cop,0) from public.auction_lots where id=p_lot),
    'correctives',(select coalesce(sum(amount_cop),0) from public.cost_entries where category in ('repair','labor') and product_unit_id in (select id from lot_units)),
    'reservedPartsValue',(select coalesce(sum(coalesce(c.acquisition_cost_cop,c.allocated_cost_cop,0)),0) from public.component_reservations r join public.product_units c on c.id=r.component_id where r.status='active' and r.plan_id=p_plan),
    'approvedBudget',(select coalesce(sum(budget_cop),0) from public.part_purchase_requests where plan_id=p_plan and status in ('approved','in_progress','partial','received')),
    'budget',(select v from e where kind='budget'),'financingRequested',(select v from e where kind='financing_request'),
    'contributed',(select v from e where kind='capital_contribution'),'ownCash',(select v from e where kind='own_cash'),
    'purchasesMade',(select v from e where kind='purchase_made'),'paymentsMade',(select v from e where kind='payment_made'));
$$;

-- 12. Etapa derivada de la FASE 2 (no es un campo único: se calcula de diagnóstico, averías, plan, reservas y cierre).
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

-- La verificación final después de instalar repite solo las pruebas de hardware afectadas.
create or replace function public.erp_fase2_missing_required(p_diag uuid) returns text[]
language sql stable security definer set search_path=public,pg_temp as $$
  select coalesce(array_agg(d.code order by d.sort),'{}')
  from public.workshop_diagnoses g
  join public.workshop_test_definitions d on d.active and d.required and public.erp_fase2_device_type(g.unit_id)=any(d.applies_to)
    and (g.kind='diagnosis' or d.code in ('power_on','boot','ram_detect','ram_test','storage_detect','storage_function','stability'))
  left join public.erp_fase2_current_results(g.id) c on c.test_code=d.code
  where g.id=p_diag and not (c.result='passed' or (c.result='not_applicable' and length(btrim(coalesce(c.note,'')))>=3));
$$;
revoke all on function public.erp_fase2_missing_required(uuid) from public,anon,authenticated;

-- 13. Comandos de planificación, reservas, compras, capital, importación y cierre.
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
      if exists(select 1 from jsonb_array_elements(v_needs->'needs') x where x->>'kind' in ('ram','storage')) or exists(select 1 from jsonb_array_elements(v_needs->'remove') x) then v_missing:=array_append(v_missing,'configuration_not_installed'); end if;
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

-- 14. Localizador general (equipos). Filtros combinables, paginado de 50.
create or replace function public.erp_unit_locator(p_filters jsonb, p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare f jsonb:=coalesce(p_filters,'{}'); v_q text:=nullif(btrim(f->>'q'),'');
begin
  perform public.erp_assert_permission('inventory.read');
  return (with base as (
      select u.*, public.erp_unit_profile(u.id) prof,
        (select l.lot_number from public.auction_lots l where l.id=u.auction_lot_id) lot_number,
        (select name from public.workshop_locations l where l.id=u.location_id) location_name,
        (select title from public.products p where p.id=u.product_id) product_title
      from public.product_units u
      where u.asset_kind='computer'
        and (v_q is null or u.unit_code ilike '%'||v_q||'%' or coalesce(u.serial_number,'') ilike '%'||v_q||'%'
             or exists(select 1 from public.workshop_receipts r where r.unit_id=u.id and (r.snapshot->>'model' ilike '%'||v_q||'%' or r.snapshot->>'brand' ilike '%'||v_q||'%')))
        and (f->>'lotId' is null or u.auction_lot_id=(f->>'lotId')::uuid)
        and (f->>'productId' is null or u.product_id=(f->>'productId')::uuid)
        and (f->>'locationId' is null or u.location_id in (with recursive t as (select id from public.workshop_locations where id=(f->>'locationId')::uuid union all select l.id from public.workshop_locations l join t on l.parent_id=t.id) select id from t))
        and (f->>'phase' is null or u.workshop_phase=f->>'phase')
        and (f->>'status' is null or u.status=f->>'status')
        and (f->>'hasFaults' is null or (exists(select 1 from public.workshop_faults x where x.unit_id=u.id and x.status<>'solved'))=(f->>'hasFaults')::boolean)
        and (f->>'fault' is null or exists(select 1 from public.workshop_faults x where x.unit_id=u.id and x.status<>'solved' and (x.description ilike '%'||(f->>'fault')||'%' or x.category ilike '%'||(f->>'fault')||'%')))
        and (f->>'pendingWork' is null or exists(select 1 from public.workshop_receipts r where r.unit_id=u.id and jsonb_array_length(coalesce(r.snapshot->'pendingWork','[]'))>0))
    ), filtered as (
      select b.*, public.erp_fase2_stage(b.id) stage from base b
      where (f->>'brand' is null or b.prof->>'brand' ilike '%'||(f->>'brand')||'%')
        and (f->>'model' is null or b.prof->>'model' ilike '%'||(f->>'model')||'%')
        and (f->>'cpu' is null or concat_ws(' ',b.prof->'cpu'->>'manufacturer',b.prof->'cpu'->>'family',b.prof->'cpu'->>'model') ilike '%'||(f->>'cpu')||'%')
        and (f->>'cpuGeneration' is null or b.prof->'cpu'->>'generation'=f->>'cpuGeneration')
        and (f->>'ramGb' is null or (b.prof->>'ramGb')::numeric=(f->>'ramGb')::numeric)
        and (f->>'ramTech' is null or b.prof->>'ramTech'=f->>'ramTech')
        and (f->>'storageGb' is null or exists(select 1 from jsonb_array_elements(b.prof->'storage') s where (s->>'gb')::numeric=(f->>'storageGb')::numeric))
        and (f->>'storageType' is null or exists(select 1 from jsonb_array_elements(b.prof->'storage') s where s->>'type'=f->>'storageType' or s->>'interface'=f->>'storageType'))
        and (f->>'battery' is null or b.prof->>'hasBattery'=f->>'battery')
    )
    select jsonb_build_object('total',(select count(*) from filtered),'offset',coalesce(p_offset,0),
      'items',coalesce((select jsonb_agg(jsonb_build_object('id',x.id,'code',x.unit_code,'serial',x.serial_number,'brand',x.prof->>'brand','model',x.prof->>'model','cpu',x.prof->'cpu',
          'ramGb',x.prof->'ramGb','ramTech',x.prof->>'ramTech','storage',x.prof->'storage','battery',x.prof->>'hasBattery','location',x.location_name,'lot',x.lot_number,'product',x.product_title,
          'phase',x.workshop_phase,'stage',x.stage,'status',x.status,'forSale',x.status='available','alerts',public.erp_fase2_alerts(x.id)) order by x.received_at desc nulls last, x.id)
        from (select * from filtered order by received_at desc nulls last, id limit 50 offset greatest(coalesce(p_offset,0),0)) x),'[]')));
end $$;

-- 15. Piezas del inventario (sin herramientas) con procedencia, reserva y costo según permisos.
create or replace function public.erp_component_locator(p_filters jsonb, p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare f jsonb:=coalesce(p_filters,'{}'); v_fin boolean:=public.erp_has_permission('profitability.view');
begin
  perform public.erp_assert_permission('inventory.read');
  return (with c as (
    select u.* from public.product_units u
    where u.asset_kind<>'computer' and u.operational_use='stock' and u.status not in ('sold','retired')
      and (f->>'kind' is null or u.asset_kind=f->>'kind')
      and (f->>'q' is null or u.unit_code ilike '%'||(f->>'q')||'%' or u.component_attributes::text ilike '%'||(f->>'q')||'%')
      and (f->>'gb' is null or (u.component_attributes->>'capacityGb')::numeric=(f->>'gb')::numeric)
      and (f->>'tech' is null or u.component_attributes->>'generation'=f->>'tech' or u.component_attributes->>'technology'=f->>'tech' or u.component_attributes->>'interface'=f->>'tech')
      and (f->>'condition' is null or u.component_condition=f->>'condition')
      and (coalesce((f->>'loose')::boolean,false)=false or u.installed_in_unit_id is null))
    select jsonb_build_object('total',(select count(*) from c),
      'items',coalesce((select jsonb_agg(jsonb_build_object('id',x.id,'code',x.unit_code,'kind',x.asset_kind,'attrs',x.component_attributes,'condition',x.component_condition,'status',x.status,
          'installedIn',(select unit_code from public.product_units p where p.id=x.installed_in_unit_id),
          'location',(select name from public.workshop_locations l where l.id=x.location_id),
          'origin',(select p.unit_code from public.workshop_events e join public.product_units p on p.id=e.unit_id where e.event_type in ('reception_removal','component_move') and (e.after_data->>'componentId'=x.id::text) order by e.created_at limit 1),
          'reservation',(select jsonb_build_object('planId',r.plan_id,'unitCode',(select unit_code from public.product_units p where p.id=r.unit_id)) from public.component_reservations r where r.component_id=x.id and r.status='active'),
          'cost',case when v_fin then coalesce(x.acquisition_cost_cop,x.allocated_cost_cop) end) order by x.asset_kind,x.unit_code)
        from (select * from c order by asset_kind,unit_code limit 50 offset greatest(coalesce(p_offset,0),0)) x),'[]')));
end $$;

-- 16. Panel de la FASE 2 (conteos reales, sin datos ficticios).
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
      'pendingList',coalesce((select jsonb_agg(jsonb_build_object('id',id,'code',unit_code,'stage',stage,'location',(select name from public.workshop_locations l where l.id=units.location_id),'alerts',public.erp_fase2_alerts(id)) order by unit_code)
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

do $$ declare f text; begin
  foreach f in array array['erp_plan_command(text,jsonb,uuid)','erp_plan_summary(uuid)','erp_unit_locator(jsonb,integer)','erp_component_locator(jsonb,integer)','erp_fase2_dashboard(jsonb)'] loop
    execute format('revoke all on function public.%s from public,anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  foreach f in array array['erp_reservation_guard()','erp_unit_profile(uuid)','erp_ram_modules(integer)','erp_plan_unit_needs(uuid,uuid)','erp_component_matches(public.product_units,text)','erp_group_cost(uuid,text)',
      'erp_unit_updated_cost(uuid)','erp_capital_summary(uuid,uuid)','erp_fase2_stage(uuid)'] loop
    execute format('revoke all on function public.%s from public,anon,authenticated', f);
  end loop;
end $$;

-- Lista de planes (con avance) y lotes disponibles para planificar.
create or replace function public.erp_plans_list() returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  perform public.erp_assert_permission('inventory.read');
  return jsonb_build_object(
    'plans',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'status',p.status,'lotId',p.lot_id,'lot',(select lot_number from public.auction_lots l where l.id=p.lot_id),
        'units',(select count(*) from public.config_plan_units u where u.plan_id=p.id and u.status in ('planned','completed')),
        'completed',(select count(*) from public.config_plan_units u where u.plan_id=p.id and u.status='completed'),'updatedAt',p.updated_at) order by p.updated_at desc)
      from public.config_plans p where p.status<>'cancelled'),'[]'),
    'lots',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'number',l.lot_number,'supplier',l.supplier_name,'purchasedOn',l.purchased_on,
        'units',(select count(*) from public.product_units u where u.auction_lot_id=l.id and u.asset_kind='computer')) order by l.created_at desc)
      from public.auction_lots l where exists(select 1 from public.product_units u where u.auction_lot_id=l.id and u.asset_kind='computer')),'[]'));
end $$;
revoke all on function public.erp_plans_list() from public,anon;
grant execute on function public.erp_plans_list() to authenticated;

-- Costo actualizado visible solo con profitability.view.
create or replace function public.erp_unit_cost_view(p_unit uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  perform public.erp_assert_permission('profitability.view');
  return public.erp_unit_updated_cost(p_unit);
end $$;
revoke all on function public.erp_unit_cost_view(uuid) from public,anon;
grant execute on function public.erp_unit_cost_view(uuid) to authenticated;

commit;
notify pgrst, 'reload schema';
