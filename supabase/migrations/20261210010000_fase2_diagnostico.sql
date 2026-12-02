-- FASE 2 · Herramientas de prueba, configuración temporal, diagnóstico manual, importación futura y averías.
-- Aditiva: columnas nuevas con valor por defecto, tablas nuevas (RLS sin acceso directo) y funciones nuevas.
-- No redefine erp_workshop_command ni erp_workshop_read. Historial en workshop_events (fase2.*) y tablas de solo agregar.
-- Rollback: drop de las funciones erp_fase2_*; las tablas y columnas pueden quedarse (no afectan a la FASE 1).
begin;

-- 1. Ubicaciones con propósito (configurable por el administrador; nada fijo en el código).
alter table public.workshop_locations add column if not exists purposes text[];
alter table public.workshop_locations drop constraint if exists workshop_locations_purposes_check;
alter table public.workshop_locations add constraint workshop_locations_purposes_check check (purposes is null or (cardinality(purposes) between 1 and 8
  and purposes <@ array['fase2_pending','diagnosis_station','corrective','warehouse','parts_pending','verification','ready_for_prep','tool_storage']));

-- 2. Uso operativo: una herramienta de prueba es una pieza del inventario existente que no se instala ni se vende.
alter table public.product_units add column if not exists operational_use text not null default 'stock';
alter table public.product_units drop constraint if exists product_units_operational_use_check;
alter table public.product_units add constraint product_units_operational_use_check check (operational_use in ('stock','diagnostic_tool'));
create index if not exists product_units_tools on public.product_units(operational_use) where operational_use='diagnostic_tool';

create or replace function public.erp_tool_guard() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if new.operational_use='diagnostic_tool' then
    if new.asset_kind='computer' then raise exception 'fase2_tool_must_be_component'; end if;
    if new.installed_in_unit_id is not null then raise exception 'fase2_tool_not_installable'; end if;
    if new.status in ('available','reserved','sold') or new.product_id is not null then raise exception 'fase2_tool_not_commercial'; end if;
  end if;
  if tg_op='UPDATE' and new.operational_use is distinct from old.operational_use and current_setting('erp.fase2_write',true) is distinct from 'on' then
    raise exception 'fase2_use_command';
  end if;
  if tg_op='INSERT' and new.operational_use<>'stock' and current_setting('erp.fase2_write',true) is distinct from 'on' then raise exception 'fase2_use_command'; end if;
  return new;
end $$;
drop trigger if exists product_units_tool_guard on public.product_units;
create trigger product_units_tool_guard before insert or update on public.product_units for each row execute function public.erp_tool_guard();

-- 3. Diagnósticos (uno activo por equipo, con responsable).
create table if not exists public.workshop_diagnoses (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references public.product_units(id),
  kind text not null default 'diagnosis' check (kind in ('diagnosis','final_verification')),
  status text not null default 'in_progress' check (status in ('in_progress','approved','rejected','cancelled')),
  power_result text not null default 'pending' check (power_result in ('yes','no','no_boot','intermittent','pending')),
  holder_id uuid not null references public.profiles(id),
  started_by uuid not null references public.profiles(id), started_at timestamptz not null default now(),
  location_id uuid references public.workshop_locations(id),
  session_id text, station text,
  closed_by uuid references public.profiles(id), closed_at timestamptz,
  close_note text check (close_note is null or length(close_note)<=2000),
  updated_at timestamptz not null default now()
);
create unique index if not exists workshop_diagnoses_one_active on public.workshop_diagnoses(unit_id) where status='in_progress';
create index if not exists workshop_diagnoses_unit on public.workshop_diagnoses(unit_id, started_at desc);

-- 4. Catálogo administrable de pruebas.
create table if not exists public.workshop_test_definitions (
  code text primary key check (code ~ '^[a-z0-9_]{2,40}$'),
  category text not null check (length(btrim(category)) between 2 and 60),
  label text not null check (length(btrim(label)) between 2 and 120),
  required boolean not null default false,
  active boolean not null default true,
  applies_to text[] not null default array['laptop','desktop'] check (cardinality(applies_to)>=1 and applies_to <@ array['laptop','desktop']),
  value_unit text check (value_unit is null or length(value_unit)<=20),
  sort integer not null default 100,
  updated_by uuid references public.profiles(id), updated_at timestamptz not null default now()
);
insert into public.workshop_test_definitions(code,category,label,required,applies_to,value_unit,sort) values
  ('power_on','Identificación y funcionamiento general','Encendido',true,'{laptop,desktop}',null,10),
  ('boot','Identificación y funcionamiento general','Arranque del sistema',true,'{laptop,desktop}',null,20),
  ('cpu','Identificación y funcionamiento general','Procesador',true,'{laptop,desktop}',null,30),
  ('ram_detect','Identificación y funcionamiento general','Reconocimiento de memoria RAM',true,'{laptop,desktop}','GB',40),
  ('stability','Identificación y funcionamiento general','Estabilidad general',true,'{laptop,desktop}',null,50),
  ('bios','Identificación y funcionamiento general','BIOS y posibles bloqueos',true,'{laptop,desktop}',null,60),
  ('screen','Pantalla y elementos físicos','Funcionamiento de pantalla',true,'{laptop}',null,110),
  ('brightness','Pantalla y elementos físicos','Brillo',false,'{laptop}',null,120),
  ('dead_pixels','Pantalla y elementos físicos','Píxeles defectuosos',false,'{laptop}',null,130),
  ('screen_lines','Pantalla y elementos físicos','Líneas o manchas',false,'{laptop}',null,140),
  ('keyboard','Pantalla y elementos físicos','Teclado',true,'{laptop}',null,150),
  ('touchpad','Pantalla y elementos físicos','Touchpad',true,'{laptop}',null,160),
  ('hinges','Pantalla y elementos físicos','Bisagras',false,'{laptop}',null,170),
  ('buttons','Pantalla y elementos físicos','Botones físicos',false,'{laptop,desktop}',null,180),
  ('wifi','Conectividad','Wi‑Fi',true,'{laptop,desktop}',null,210),
  ('bluetooth','Conectividad','Bluetooth',false,'{laptop,desktop}',null,220),
  ('ethernet','Conectividad','Ethernet',false,'{laptop,desktop}',null,230),
  ('usb_ports','Conectividad','Puertos USB',true,'{laptop,desktop}',null,240),
  ('usb_c','Conectividad','USB‑C',false,'{laptop,desktop}',null,250),
  ('hdmi','Conectividad','HDMI',false,'{laptop,desktop}',null,260),
  ('video_out','Conectividad','DisplayPort u otras salidas de video',false,'{laptop,desktop}',null,270),
  ('card_reader','Conectividad','Lector de tarjetas',false,'{laptop,desktop}',null,280),
  ('camera','Audio y video','Cámara',false,'{laptop}',null,310),
  ('microphone','Audio y video','Micrófono',false,'{laptop}',null,320),
  ('speakers','Audio y video','Parlantes',true,'{laptop}',null,330),
  ('headphones','Audio y video','Salida de audífonos',false,'{laptop,desktop}',null,340),
  ('charge_port','Alimentación','Puerto de carga',true,'{laptop}',null,410),
  ('charger_detect','Alimentación','Reconocimiento de cargador',true,'{laptop}',null,420),
  ('battery_detect','Alimentación','Detección de batería',false,'{laptop}',null,430),
  ('battery_charge','Alimentación','Carga de batería',false,'{laptop}',null,440),
  ('battery_runtime','Alimentación','Funcionamiento sin alimentación externa',false,'{laptop}','min',450),
  ('battery_health','Alimentación','Estado funcional de batería',false,'{laptop}','%',460),
  ('ram_test','Hardware y estabilidad','Memoria RAM',true,'{laptop,desktop}',null,510),
  ('storage_detect','Hardware y estabilidad','Detección de almacenamiento',true,'{laptop,desktop}','GB',520),
  ('storage_function','Hardware y estabilidad','Funcionamiento del almacenamiento evaluado',true,'{laptop,desktop}','%',530),
  ('gpu','Hardware y estabilidad','Tarjeta gráfica',false,'{laptop,desktop}',null,540),
  ('cooling','Hardware y estabilidad','Refrigeración',false,'{laptop,desktop}',null,550),
  ('fan','Hardware y estabilidad','Ventilador',true,'{laptop,desktop}',null,560),
  ('temperatures','Hardware y estabilidad','Temperaturas',true,'{laptop,desktop}','°C',570),
  ('stress_stability','Hardware y estabilidad','Estabilidad durante las pruebas',false,'{laptop,desktop}','min',580)
on conflict (code) do nothing;

-- 5. Importaciones del futuro software (desactivadas hasta que exista; ver doc 27).
create table if not exists public.workshop_diagnostic_imports (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references public.product_units(id),
  diagnosis_id uuid references public.workshop_diagnoses(id),
  schema_version text not null, sha256 text not null unique check (sha256 ~ '^[0-9a-f]{64}$'),
  report jsonb not null check (jsonb_typeof(report)='object' and octet_length(report::text)<=200000),
  status text not null default 'preview' check (status in ('preview','applied','rejected')),
  discrepancies jsonb not null default '[]',
  created_by uuid not null references public.profiles(id), created_at timestamptz not null default now(),
  decided_by uuid references public.profiles(id), decided_at timestamptz, note text check (note is null or length(note)<=1000)
);

-- 6. Resultados: un solo modelo para manual, importado y automatizado. Solo agregar; vale el último por prueba.
create table if not exists public.workshop_test_results (
  id uuid primary key default gen_random_uuid(),
  diagnosis_id uuid not null references public.workshop_diagnoses(id),
  unit_id uuid not null references public.product_units(id),
  test_code text not null references public.workshop_test_definitions(code),
  result text not null check (result in ('passed','failed','pending','not_applicable','unable')),
  measured_value numeric check (measured_value is null or abs(measured_value)<1e12),
  measured_unit text check (measured_unit is null or length(measured_unit)<=20),
  note text check (note is null or length(note)<=2000),
  method text check (method is null or length(method)<=200),
  source text not null default 'manual' check (source in ('manual','imported','automated')),
  software_version text check (software_version is null or length(software_version)<=60),
  import_id uuid references public.workshop_diagnostic_imports(id),
  reviewed_by uuid references public.profiles(id),
  actor_id uuid not null references public.profiles(id), created_at timestamptz not null default now(),
  session_id text, station text,
  check (source='manual' or import_id is not null or source='automated')
);
create index if not exists workshop_test_results_diag on public.workshop_test_results(diagnosis_id, test_code, created_at desc);

-- 7. Configuración temporal: herramientas instaladas y piezas propias retiradas durante las pruebas.
create table if not exists public.workshop_temp_changes (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references public.product_units(id),
  item_id uuid not null references public.product_units(id),
  change_kind text not null check (change_kind in ('tool_installed','own_removed')),
  diagnosis_id uuid references public.workshop_diagnoses(id),
  custody_location_id uuid references public.workshop_locations(id),
  opened_by uuid not null references public.profiles(id), opened_at timestamptz not null default now(),
  session_id text, station text,
  closed_by uuid references public.profiles(id), closed_at timestamptz,
  close_kind text check (close_kind in ('returned','reinstalled')),
  close_note text check (close_note is null or length(close_note)<=1000),
  check ((closed_at is null and close_kind is null) or (closed_at is not null and close_kind is not null)),
  check (unit_id<>item_id)
);
create unique index if not exists workshop_temp_changes_one_open on public.workshop_temp_changes(item_id) where closed_at is null;
create index if not exists workshop_temp_changes_unit on public.workshop_temp_changes(unit_id) where closed_at is null;

-- 8. Averías individuales con historial; «solucionada» solo después de verificar.
create table if not exists public.workshop_faults (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references public.product_units(id),
  diagnosis_id uuid references public.workshop_diagnoses(id),
  test_code text references public.workshop_test_definitions(code),
  category text not null check (length(btrim(category)) between 2 and 60),
  description text not null check (length(btrim(description)) between 3 and 2000),
  severity text not null default 'medium' check (severity in ('low','medium','high','critical')),
  blocking boolean not null default true,
  possible_solution text check (possible_solution is null or length(possible_solution)<=2000),
  parts_needed text check (parts_needed is null or length(parts_needed)<=1000),
  cause text check (cause is null or length(cause)<=2000),
  status text not null default 'detected' check (status in ('detected','solution_pending','parts_pending','authorization_pending','corrective_pending','in_repair','verification_pending','solved')),
  created_by uuid not null references public.profiles(id), created_at timestamptz not null default now(),
  session_id text, station text,
  solved_by uuid references public.profiles(id), solved_at timestamptz,
  row_version integer not null default 1,
  check ((status='solved')=(solved_at is not null))
);
create index if not exists workshop_faults_open on public.workshop_faults(unit_id) where status<>'solved';
create table if not exists public.workshop_fault_events (
  id uuid primary key default gen_random_uuid(),
  fault_id uuid not null references public.workshop_faults(id),
  unit_id uuid not null references public.product_units(id),
  action text not null check (action in ('created','updated','corrective','verified','verify_failed','reopened','escalated')),
  from_status text, to_status text,
  note text check (note is null or length(note)<=4000),
  data jsonb not null default '{}' check (jsonb_typeof(data)='object' and octet_length(data::text)<=20000),
  cost_entry_id uuid references public.cost_entries(id),
  actor_id uuid not null references public.profiles(id), created_at timestamptz not null default now(),
  session_id text, station text
);
create index if not exists workshop_fault_events_fault on public.workshop_fault_events(fault_id, created_at);

-- 9. Ajustes de la FASE 2 (importador desactivado).
create table if not exists public.erp_fase2_settings (
  id boolean primary key default true check (id),
  import_enabled boolean not null default false,
  updated_by uuid references public.profiles(id), updated_at timestamptz not null default now()
);
insert into public.erp_fase2_settings(id) values(true) on conflict do nothing;

-- Seguridad: sin acceso directo; todo por funciones con permisos.
do $$ declare t text; begin
  foreach t in array array['workshop_diagnoses','workshop_test_definitions','workshop_diagnostic_imports','workshop_test_results','workshop_temp_changes','workshop_faults','workshop_fault_events','erp_fase2_settings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
  end loop;
end $$;

-- Estación y sesión validadas en el servidor; historial de solo agregar.
do $$ declare t text; begin
  foreach t in array array['workshop_diagnoses','workshop_test_results','workshop_temp_changes','workshop_faults','workshop_fault_events'] loop
    execute format('drop trigger if exists %I on public.%I', t||'_station', t);
    execute format('create trigger %I before insert on public.%I for each row execute function public.erp_stamp_station()', t||'_station', t);
  end loop;
  foreach t in array array['workshop_test_results','workshop_fault_events'] loop
    execute format('drop trigger if exists %I on public.%I', t||'_immutable', t);
    execute format('create trigger %I before update or delete on public.%I for each row execute function public.erp_workshop_immutable()', t||'_immutable', t);
  end loop;
end $$;

-- Tipo de equipo para el catálogo: «Externa (torre o escritorio)» = escritorio.
create or replace function public.erp_fase2_device_type(p_unit uuid) returns text
language sql stable security definer set search_path=public,pg_temp as $$
  select case when (select r.snapshot->>'screenType' from public.workshop_receipts r where r.unit_id=p_unit order by r.created_at desc limit 1)='external' then 'desktop' else 'laptop' end;
$$;

create or replace function public.erp_fase2_event(p_unit uuid, p_type text, p_before jsonb, p_after jsonb, p_reason text, p_op uuid) returns void
language sql security definer set search_path=public,pg_temp as $$
  insert into public.workshop_events(unit_id,event_type,before_data,after_data,reason,operation_id,actor_id)
  values(p_unit,p_type,coalesce(p_before,'{}'),coalesce(p_after,'{}'),p_reason,p_op,auth.uid());
$$;

-- Último resultado por prueba de un diagnóstico.
create or replace function public.erp_fase2_current_results(p_diag uuid)
returns table(test_code text, result text, measured_value numeric, measured_unit text, note text, method text, source text, created_at timestamptz, actor_id uuid)
language sql stable security definer set search_path=public,pg_temp as $$
  select distinct on (r.test_code) r.test_code,r.result,r.measured_value,r.measured_unit,r.note,r.method,r.source,r.created_at,r.actor_id
  from public.workshop_test_results r where r.diagnosis_id=p_diag order by r.test_code, r.created_at desc, r.id desc;
$$;

-- Pruebas obligatorias aplicables que impiden aprobar (pendientes, fallidas, sin hacer o «no aplica» sin justificación).
create or replace function public.erp_fase2_missing_required(p_diag uuid) returns text[]
language sql stable security definer set search_path=public,pg_temp as $$
  select coalesce(array_agg(d.code order by d.sort),'{}')
  from public.workshop_diagnoses g
  join public.workshop_test_definitions d on d.active and d.required and public.erp_fase2_device_type(g.unit_id)=any(d.applies_to)
  left join public.erp_fase2_current_results(g.id) c on c.test_code=d.code
  where g.id=p_diag and not (c.result='passed' or (c.result='not_applicable' and length(btrim(coalesce(c.note,'')))>=3));
$$;

create or replace function public.erp_fase2_command(p_action text, p_payload jsonb, p_key uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_actor uuid:=auth.uid(); v_prev public.workshop_operations%rowtype; v_result jsonb:='{}';
  v_unit public.product_units%rowtype; v_item public.product_units%rowtype; v_diag public.workshop_diagnoses%rowtype;
  v_fault public.workshop_faults%rowtype; v_change public.workshop_temp_changes%rowtype;
  v_id uuid; v_r jsonb; v_reason text:=nullif(btrim(p_payload->>'reason'),''); v_note text:=nullif(btrim(p_payload->>'note'),'');
  v_admin boolean; v_status text; v_cost uuid; v_n integer; v_missing text[]; v_amount bigint; v_type text;
begin
  perform public.erp_assert_permission('inventory.manage');
  if p_key is null or p_payload is null or jsonb_typeof(p_payload)<>'object' or octet_length(p_payload::text)>60000 then raise exception 'fase2_invalid_request'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_key::text,719));
  select * into v_prev from public.workshop_operations where id=p_key;
  if found then
    if v_prev.actor_id<>v_actor or v_prev.action<>'fase2.'||p_action or v_prev.payload<>p_payload then raise exception 'workshop_idempotency_conflict'; end if;
    return v_prev.result;
  end if;
  if not coalesce((select enabled from public.erp_workshop_settings limit 1),false) then raise exception 'workshop_disabled'; end if;
  v_admin:=public.erp_has_permission('users.manage');
  perform set_config('erp.workshop_write','on',true);
  perform set_config('erp.fase2_write','on',true);

  if p_action='location_purposes' then
    if not v_admin then raise exception 'erp_forbidden'; end if;
    update public.workshop_locations set purposes=case when jsonb_array_length(coalesce(p_payload->'purposes','[]'))=0 then null
      else array(select distinct jsonb_array_elements_text(p_payload->'purposes')) end
    where id=(p_payload->>'locationId')::uuid returning id into v_id;
    if v_id is null then raise exception 'workshop_location_missing'; end if;
    v_result:=jsonb_build_object('id',v_id);

  elsif p_action='tool_mark' then
    -- Convertir una pieza suelta en herramienta de prueba (o devolverla al inventario). Solo administrador.
    if not v_admin then raise exception 'erp_forbidden'; end if;
    if v_reason is null then raise exception 'workshop_reason_required'; end if;
    select * into v_item from public.product_units where id=(p_payload->>'componentId')::uuid for update;
    if not found or v_item.asset_kind='computer' then raise exception 'fase2_tool_must_be_component'; end if;
    if v_item.installed_in_unit_id is not null then raise exception 'fase2_tool_installed_part'; end if;
    if v_item.status in ('sold','retired') then raise exception 'fase2_tool_unavailable'; end if;
    if exists(select 1 from public.workshop_temp_changes where item_id=v_item.id and closed_at is null) then raise exception 'fase2_tool_in_use'; end if;
    v_type:=case when coalesce((p_payload->>'tool')::boolean,true) then 'diagnostic_tool' else 'stock' end;
    if v_type='diagnostic_tool' and to_regclass('public.component_reservations') is not null then
      execute 'select count(*) from public.component_reservations where component_id=$1 and status=''active''' into v_n using v_item.id;
      if v_n>0 then raise exception 'fase2_component_reserved'; end if;
    end if;
    update public.product_units set operational_use=v_type where id=v_item.id;
    perform public.erp_fase2_event(v_item.id,'fase2.tool_mark',jsonb_build_object('use',v_item.operational_use),jsonb_build_object('use',v_type),v_reason,p_key);
    v_result:=jsonb_build_object('id',v_item.id,'use',v_type);

  elsif p_action='tool_condition' then
    if v_reason is null then raise exception 'workshop_reason_required'; end if;
    select * into v_item from public.product_units where id=(p_payload->>'toolId')::uuid and operational_use='diagnostic_tool' for update;
    if not found then raise exception 'fase2_tool_missing'; end if;
    if p_payload->>'condition' not in ('functional','defective','untested') then raise exception 'fase2_invalid_request'; end if;
    update public.product_units set component_condition=p_payload->>'condition' where id=v_item.id;
    perform public.erp_fase2_event(v_item.id,'fase2.tool_condition',jsonb_build_object('condition',v_item.component_condition),jsonb_build_object('condition',p_payload->>'condition'),v_reason,p_key);
    v_result:=jsonb_build_object('id',v_item.id);

  elsif p_action='diagnosis_start' then
    select * into v_unit from public.product_units where id=(p_payload->>'unitId')::uuid for update;
    if not found or v_unit.asset_kind<>'computer' or not v_unit.workshop_managed then raise exception 'workshop_unit_missing'; end if;
    if v_unit.status in ('sold','retired') then raise exception 'fase2_unit_closed'; end if;
    v_type:=coalesce(p_payload->>'kind','diagnosis');
    if v_type not in ('diagnosis','final_verification') then raise exception 'fase2_invalid_request'; end if;
    select * into v_diag from public.workshop_diagnoses where unit_id=v_unit.id and status='in_progress' for update;
    if found then
      if v_diag.holder_id=v_actor then v_result:=jsonb_build_object('id',v_diag.id,'resumed',true);
      elsif coalesce((p_payload->>'takeover')::boolean,false) then
        if v_reason is null then raise exception 'workshop_reason_required'; end if;
        update public.workshop_diagnoses set holder_id=v_actor,updated_at=now() where id=v_diag.id;
        perform public.erp_fase2_event(v_unit.id,'fase2.diagnosis_takeover',jsonb_build_object('holder',v_diag.holder_id),jsonb_build_object('holder',v_actor),v_reason,p_key);
        v_result:=jsonb_build_object('id',v_diag.id,'resumed',true,'takenOver',true);
      else
        raise exception 'fase2_diagnosis_held:%',(select coalesce(display_name,email) from public.profiles where id=v_diag.holder_id);
      end if;
    else
      insert into public.workshop_diagnoses(unit_id,kind,holder_id,started_by,location_id) values(v_unit.id,v_type,v_actor,v_actor,v_unit.location_id) returning * into v_diag;
      if v_unit.workshop_phase in ('reception') then update public.product_units set workshop_phase='diagnosis' where id=v_unit.id; end if;
      perform public.erp_fase2_event(v_unit.id,'fase2.diagnosis_start','{}',jsonb_build_object('diagnosisId',v_diag.id,'kind',v_type,'locationId',v_unit.location_id),null,p_key);
      v_result:=jsonb_build_object('id',v_diag.id,'resumed',false);
    end if;

  elsif p_action in ('power','results','tool_install','own_remove','diagnosis_close') then
    select * into v_diag from public.workshop_diagnoses where id=(p_payload->>'diagnosisId')::uuid for update;
    if not found then raise exception 'fase2_diagnosis_missing'; end if;
    if v_diag.status<>'in_progress' then raise exception 'fase2_diagnosis_closed'; end if;
    if v_diag.holder_id<>v_actor and not v_admin then raise exception 'fase2_diagnosis_not_holder'; end if;
    select * into v_unit from public.product_units where id=v_diag.unit_id for update;

    if p_action='power' then
      if p_payload->>'result' not in ('yes','no','no_boot','intermittent','pending') then raise exception 'fase2_invalid_request'; end if;
      update public.workshop_diagnoses set power_result=p_payload->>'result',updated_at=now() where id=v_diag.id;
      insert into public.workshop_test_results(diagnosis_id,unit_id,test_code,result,note,actor_id)
      values(v_diag.id,v_unit.id,'power_on',case p_payload->>'result' when 'yes' then 'passed' when 'pending' then 'pending' else 'failed' end,
        concat_ws(' · ',case p_payload->>'result' when 'no_boot' then 'Enciende, pero no inicia' when 'intermittent' then 'Enciende de forma intermitente' end,v_note),v_actor);
      perform public.erp_fase2_event(v_unit.id,'fase2.power',jsonb_build_object('power',v_diag.power_result),jsonb_build_object('power',p_payload->>'result','checks',p_payload->'checks'),v_note,p_key);
      v_result:=jsonb_build_object('id',v_diag.id,'power',p_payload->>'result');

    elsif p_action='results' then
      if jsonb_typeof(p_payload->'results')<>'array' or jsonb_array_length(p_payload->'results') not between 1 and 60 then raise exception 'fase2_invalid_request'; end if;
      v_n:=0;
      for v_r in select * from jsonb_array_elements(p_payload->'results') loop
        if not exists(select 1 from public.workshop_test_definitions where code=v_r->>'test' and active) then raise exception 'fase2_test_unknown:%',v_r->>'test'; end if;
        if v_r->>'result' not in ('passed','failed','pending','not_applicable','unable') then raise exception 'fase2_invalid_request'; end if;
        if v_r->>'result'='not_applicable' and length(btrim(coalesce(v_r->>'note','')))<3 then raise exception 'fase2_na_requires_note'; end if;
        insert into public.workshop_test_results(diagnosis_id,unit_id,test_code,result,measured_value,measured_unit,note,method,actor_id)
        values(v_diag.id,v_unit.id,v_r->>'test',v_r->>'result',nullif(v_r->>'value','')::numeric,nullif(btrim(v_r->>'unit'),''),nullif(btrim(v_r->>'note'),''),nullif(btrim(v_r->>'method'),''),v_actor);
        v_n:=v_n+1;
      end loop;
      update public.workshop_diagnoses set updated_at=now() where id=v_diag.id;
      v_result:=jsonb_build_object('id',v_diag.id,'saved',v_n);

    elsif p_action='tool_install' then
      select * into v_item from public.product_units where id=(p_payload->>'toolId')::uuid for update;
      if not found or v_item.operational_use<>'diagnostic_tool' then raise exception 'fase2_tool_missing'; end if;
      if v_item.component_condition='defective' then raise exception 'fase2_tool_defective'; end if;
      select * into v_change from public.workshop_temp_changes where item_id=v_item.id and closed_at is null;
      if found then raise exception 'fase2_tool_in_use:%',(select unit_code from public.product_units where id=v_change.unit_id); end if;
      insert into public.workshop_temp_changes(unit_id,item_id,change_kind,diagnosis_id,opened_by) values(v_unit.id,v_item.id,'tool_installed',v_diag.id,v_actor) returning * into v_change;
      perform public.erp_fase2_event(v_unit.id,'fase2.tool_install','{}',jsonb_build_object('toolId',v_item.id,'tool',v_item.unit_code,'changeId',v_change.id),null,p_key);
      v_result:=jsonb_build_object('changeId',v_change.id);

    elsif p_action='own_remove' then
      select * into v_item from public.product_units where id=(p_payload->>'componentId')::uuid for update;
      if not found or v_item.installed_in_unit_id is distinct from v_unit.id then raise exception 'fase2_component_not_in_unit'; end if;
      if coalesce(v_item.component_attributes->>'installation','') in ('soldered','integrated') then raise exception 'fase2_component_fixed'; end if;
      if exists(select 1 from public.workshop_temp_changes where item_id=v_item.id and closed_at is null) then raise exception 'fase2_component_already_out'; end if;
      if (p_payload->>'custodyLocationId') is null then raise exception 'fase2_custody_required'; end if;
      insert into public.workshop_temp_changes(unit_id,item_id,change_kind,diagnosis_id,custody_location_id,opened_by)
      values(v_unit.id,v_item.id,'own_removed',v_diag.id,(p_payload->>'custodyLocationId')::uuid,v_actor) returning * into v_change;
      perform public.erp_fase2_event(v_unit.id,'fase2.own_remove','{}',jsonb_build_object('componentId',v_item.id,'component',v_item.unit_code,'custodyLocationId',p_payload->>'custodyLocationId','changeId',v_change.id),v_note,p_key);
      v_result:=jsonb_build_object('changeId',v_change.id);

    else -- diagnosis_close
      v_status:=p_payload->>'outcome';
      if v_status not in ('approved','rejected','cancelled') then raise exception 'fase2_invalid_request'; end if;
      if exists(select 1 from public.workshop_temp_changes where unit_id=v_unit.id and closed_at is null) then raise exception 'fase2_temp_changes_open'; end if;
      if v_status='approved' then
        if v_diag.power_result<>'yes' then raise exception 'fase2_power_not_ok'; end if;
        v_missing:=public.erp_fase2_missing_required(v_diag.id);
        if cardinality(v_missing)>0 then raise exception 'fase2_required_tests_pending:%',array_to_string(v_missing,','); end if;
        if exists(select 1 from public.workshop_faults where unit_id=v_unit.id and status<>'solved' and blocking) then raise exception 'fase2_blocking_faults'; end if;
      elsif v_status='rejected' then
        if not exists(select 1 from public.workshop_faults where unit_id=v_unit.id and status<>'solved') then raise exception 'fase2_reject_requires_fault'; end if;
      elsif v_note is null then raise exception 'workshop_reason_required';
      end if;
      update public.workshop_diagnoses set status=v_status,closed_by=v_actor,closed_at=now(),close_note=v_note,updated_at=now() where id=v_diag.id;
      perform public.erp_fase2_event(v_unit.id,'fase2.diagnosis_close',jsonb_build_object('status','in_progress'),jsonb_build_object('status',v_status,'diagnosisId',v_diag.id,'kind',v_diag.kind),v_note,p_key);
      v_result:=jsonb_build_object('id',v_diag.id,'status',v_status);
    end if;

  elsif p_action='temp_close' then
    select * into v_change from public.workshop_temp_changes where id=(p_payload->>'changeId')::uuid for update;
    if not found then raise exception 'fase2_change_missing'; end if;
    if v_change.closed_at is not null then raise exception 'fase2_change_closed'; end if;
    update public.workshop_temp_changes set closed_by=v_actor,closed_at=now(),close_kind=case change_kind when 'tool_installed' then 'returned' else 'reinstalled' end,close_note=v_note where id=v_change.id;
    if v_change.change_kind='tool_installed' and p_payload->>'condition' in ('functional','defective') then
      update public.product_units set component_condition=p_payload->>'condition' where id=v_change.item_id;
    end if;
    perform public.erp_fase2_event(v_change.unit_id,case v_change.change_kind when 'tool_installed' then 'fase2.tool_return' else 'fase2.own_reinstall' end,
      jsonb_build_object('changeId',v_change.id),jsonb_build_object('itemId',v_change.item_id,'condition',p_payload->>'condition'),v_note,p_key);
    v_result:=jsonb_build_object('id',v_change.id);

  elsif p_action='fault_create' then
    select * into v_unit from public.product_units where id=(p_payload->>'unitId')::uuid for update;
    if not found or v_unit.asset_kind<>'computer' then raise exception 'workshop_unit_missing'; end if;
    if length(btrim(coalesce(p_payload->>'description','')))<3 then raise exception 'fase2_fault_description_required'; end if;
    insert into public.workshop_faults(unit_id,diagnosis_id,test_code,category,description,severity,blocking,possible_solution,parts_needed,status,created_by)
    values(v_unit.id,nullif(p_payload->>'diagnosisId','')::uuid,nullif(p_payload->>'test',''),coalesce(nullif(btrim(p_payload->>'category'),''),'General'),btrim(p_payload->>'description'),
      coalesce(p_payload->>'severity','medium'),coalesce((p_payload->>'blocking')::boolean,true),nullif(btrim(p_payload->>'possibleSolution'),''),nullif(btrim(p_payload->>'partsNeeded'),''),
      case when nullif(btrim(p_payload->>'possibleSolution'),'') is null then 'solution_pending' else 'corrective_pending' end,v_actor) returning * into v_fault;
    insert into public.workshop_fault_events(fault_id,unit_id,action,to_status,note,actor_id) values(v_fault.id,v_unit.id,'created',v_fault.status,v_fault.description,v_actor);
    perform public.erp_fase2_event(v_unit.id,'fase2.fault_create','{}',jsonb_build_object('faultId',v_fault.id,'severity',v_fault.severity,'description',v_fault.description),null,p_key);
    v_result:=jsonb_build_object('id',v_fault.id,'status',v_fault.status);

  elsif p_action in ('fault_update','fault_corrective','fault_verify','fault_reopen','fault_escalate') then
    select * into v_fault from public.workshop_faults where id=(p_payload->>'faultId')::uuid for update;
    if not found then raise exception 'fase2_fault_missing'; end if;
    if (p_payload->>'version')::integer is distinct from v_fault.row_version then raise exception 'workshop_version_conflict'; end if;

    if p_action='fault_update' then
      v_status:=coalesce(p_payload->>'status',v_fault.status);
      if v_fault.status='solved' then raise exception 'fase2_fault_solved_use_reopen'; end if;
      if v_status in ('solved','verification_pending') and v_status<>v_fault.status then raise exception 'fase2_fault_status_requires_flow'; end if;
      if v_status not in ('detected','solution_pending','parts_pending','authorization_pending','corrective_pending','in_repair','verification_pending') then raise exception 'fase2_invalid_request'; end if;
      update public.workshop_faults set status=v_status,
        severity=coalesce(p_payload->>'severity',severity), blocking=coalesce((p_payload->>'blocking')::boolean,blocking),
        possible_solution=coalesce(nullif(btrim(p_payload->>'possibleSolution'),''),possible_solution),
        parts_needed=coalesce(nullif(btrim(p_payload->>'partsNeeded'),''),parts_needed),
        cause=coalesce(nullif(btrim(p_payload->>'cause'),''),cause), row_version=row_version+1 where id=v_fault.id;
      insert into public.workshop_fault_events(fault_id,unit_id,action,from_status,to_status,note,data,actor_id)
      values(v_fault.id,v_fault.unit_id,'updated',v_fault.status,v_status,v_note,jsonb_strip_nulls(jsonb_build_object('severity',p_payload->>'severity','blocking',p_payload->'blocking','possibleSolution',p_payload->>'possibleSolution','partsNeeded',p_payload->>'partsNeeded','cause',p_payload->>'cause')),v_actor);

    elsif p_action='fault_escalate' then
      -- No puede solucionarlo: queda pendiente de correctivo para el encargado, con lo comprobado y el motivo.
      if v_fault.status='solved' then raise exception 'fase2_fault_solved_use_reopen'; end if;
      if v_reason is null then raise exception 'workshop_reason_required'; end if;
      v_status:=case when nullif(btrim(p_payload->>'partsNeeded'),'') is not null then 'parts_pending' else 'corrective_pending' end;
      update public.workshop_faults set status=v_status,possible_solution=coalesce(nullif(btrim(p_payload->>'possibleSolution'),''),possible_solution),
        parts_needed=coalesce(nullif(btrim(p_payload->>'partsNeeded'),''),parts_needed),row_version=row_version+1 where id=v_fault.id;
      insert into public.workshop_fault_events(fault_id,unit_id,action,from_status,to_status,note,data,actor_id)
      values(v_fault.id,v_fault.unit_id,'escalated',v_fault.status,v_status,v_reason,jsonb_strip_nulls(jsonb_build_object('checks',p_payload->>'checks','locationId',p_payload->>'locationId')),v_actor);
      perform public.erp_fase2_event(v_fault.unit_id,'fase2.fault_escalate','{}',jsonb_build_object('faultId',v_fault.id,'status',v_status),v_reason,p_key);

    elsif p_action='fault_corrective' then
      if v_fault.status='solved' then raise exception 'fase2_fault_solved_use_reopen'; end if;
      if length(btrim(coalesce(p_payload->>'procedure','')))<3 then raise exception 'fase2_procedure_required'; end if;
      v_amount:=nullif(p_payload->>'costCop','')::bigint; v_cost:=null;
      if v_amount is not null and v_amount<0 then raise exception 'fase2_invalid_request'; end if;
      if v_amount>0 then
        insert into public.cost_entries(cost_number,entry_kind,category,product_unit_id,description,amount_cop,incurred_at,reference_type,reference_id,created_by)
        values('CST-'||lpad(nextval('public.cost_entry_number_seq')::text,6,'0'),'cost','repair',v_fault.unit_id,'Correctivo: '||left(btrim(p_payload->>'procedure'),200),v_amount,now(),'workshop_fault',v_fault.id,v_actor)
        returning id into v_cost;
      end if;
      update public.workshop_faults set status='verification_pending',cause=coalesce(nullif(btrim(p_payload->>'cause'),''),cause),row_version=row_version+1 where id=v_fault.id;
      insert into public.workshop_fault_events(fault_id,unit_id,action,from_status,to_status,note,data,cost_entry_id,actor_id)
      values(v_fault.id,v_fault.unit_id,'corrective',v_fault.status,'verification_pending',btrim(p_payload->>'procedure'),
        jsonb_strip_nulls(jsonb_build_object('cause',p_payload->>'cause','minutes',p_payload->'minutes','components',p_payload->'components','costCop',v_amount)),v_cost,v_actor);
      perform public.erp_fase2_event(v_fault.unit_id,'fase2.fault_corrective','{}',jsonb_build_object('faultId',v_fault.id,'costEntryId',v_cost),btrim(p_payload->>'procedure'),p_key);

    elsif p_action='fault_verify' then
      if v_fault.status<>'verification_pending' then raise exception 'fase2_fault_not_pending_verification'; end if;
      if length(btrim(coalesce(v_note,'')))<3 then raise exception 'workshop_reason_required'; end if;
      v_status:=case when coalesce((p_payload->>'passed')::boolean,false) then 'solved' else 'corrective_pending' end;
      update public.workshop_faults set status=v_status,solved_by=case when v_status='solved' then v_actor end,solved_at=case when v_status='solved' then now() end,row_version=row_version+1 where id=v_fault.id;
      insert into public.workshop_fault_events(fault_id,unit_id,action,from_status,to_status,note,data,actor_id)
      values(v_fault.id,v_fault.unit_id,case when v_status='solved' then 'verified' else 'verify_failed' end,'verification_pending',v_status,v_note,jsonb_strip_nulls(jsonb_build_object('retest',p_payload->'retest')),v_actor);
      perform public.erp_fase2_event(v_fault.unit_id,'fase2.fault_verify','{}',jsonb_build_object('faultId',v_fault.id,'status',v_status),v_note,p_key);

    else -- fault_reopen
      if v_fault.status<>'solved' then raise exception 'fase2_fault_not_solved'; end if;
      if v_reason is null then raise exception 'workshop_reason_required'; end if;
      update public.workshop_faults set status='detected',solved_by=null,solved_at=null,row_version=row_version+1 where id=v_fault.id;
      insert into public.workshop_fault_events(fault_id,unit_id,action,from_status,to_status,note,actor_id) values(v_fault.id,v_fault.unit_id,'reopened','solved','detected',v_reason,v_actor);
      perform public.erp_fase2_event(v_fault.unit_id,'fase2.fault_reopen','{}',jsonb_build_object('faultId',v_fault.id),v_reason,p_key);
    end if;
    select * into v_fault from public.workshop_faults where id=v_fault.id;
    v_result:=jsonb_build_object('id',v_fault.id,'status',v_fault.status,'version',v_fault.row_version);

  elsif p_action='test_definition' then
    if not v_admin then raise exception 'erp_forbidden'; end if;
    insert into public.workshop_test_definitions(code,category,label,required,active,applies_to,value_unit,sort,updated_by,updated_at)
    values(p_payload->>'code',btrim(p_payload->>'category'),btrim(p_payload->>'label'),coalesce((p_payload->>'required')::boolean,false),coalesce((p_payload->>'active')::boolean,true),
      coalesce(array(select jsonb_array_elements_text(p_payload->'appliesTo')),array['laptop','desktop']),nullif(btrim(p_payload->>'unit'),''),coalesce((p_payload->>'sort')::integer,100),v_actor,now())
    on conflict (code) do update set category=excluded.category,label=excluded.label,required=excluded.required,active=excluded.active,applies_to=excluded.applies_to,
      value_unit=excluded.value_unit,sort=excluded.sort,updated_by=v_actor,updated_at=now();
    v_result:=jsonb_build_object('code',p_payload->>'code');

  else
    raise exception 'fase2_unknown_action';
  end if;

  insert into public.workshop_operations(id,actor_id,action,payload,result) values(p_key,v_actor,'fase2.'||p_action,p_payload,v_result);
  return v_result;
end $$;

-- Lectura de la FASE 2 de un equipo: diagnóstico activo y último, resultados vigentes, catálogo aplicable,
-- configuración temporal, averías con historial y alertas. Costos solo con profitability.view (doc 26).
create or replace function public.erp_fase2_read(p_unit uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_active uuid; v_last uuid; v_type text;
begin
  perform public.erp_assert_permission('inventory.read');
  if not exists(select 1 from public.product_units where id=p_unit and asset_kind='computer') then raise exception 'workshop_unit_missing'; end if;
  select id into v_active from public.workshop_diagnoses where unit_id=p_unit and status='in_progress';
  select id into v_last from public.workshop_diagnoses where unit_id=p_unit order by started_at desc limit 1;
  v_type:=public.erp_fase2_device_type(p_unit);
  return jsonb_build_object(
    'deviceType',v_type,
    'diagnosis',(select to_jsonb(d)||jsonb_build_object('holder',(select coalesce(p.display_name,p.email) from public.profiles p where p.id=d.holder_id),'mine',d.holder_id=auth.uid(),
        'missingRequired',public.erp_fase2_missing_required(d.id)) from public.workshop_diagnoses d where d.id=coalesce(v_active,v_last)),
    'results',coalesce((select jsonb_agg(to_jsonb(c)) from public.erp_fase2_current_results(coalesce(v_active,v_last)) c),'[]'),
    'tests',coalesce((select jsonb_agg(to_jsonb(t) order by t.sort) from public.workshop_test_definitions t where t.active and v_type=any(t.applies_to)),'[]'),
    'diagnoses',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'kind',d.kind,'status',d.status,'power',d.power_result,'startedAt',d.started_at,'closedAt',d.closed_at,'note',d.close_note) order by d.started_at desc) from public.workshop_diagnoses d where d.unit_id=p_unit),'[]'),
    'temp',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'kind',c.change_kind,'itemId',c.item_id,'code',u.unit_code,'itemKind',u.asset_kind,'attrs',u.component_attributes,
        'custody',(select name from public.workshop_locations l where l.id=c.custody_location_id),'openedAt',c.opened_at,'by',(select coalesce(p.display_name,p.email) from public.profiles p where p.id=c.opened_by),'station',c.station) order by c.opened_at)
      from public.workshop_temp_changes c join public.product_units u on u.id=c.item_id where c.unit_id=p_unit and c.closed_at is null),'[]'),
    'faults',coalesce((select jsonb_agg(to_jsonb(f)||jsonb_build_object('events',(select coalesce(jsonb_agg(jsonb_build_object('action',e.action,'from',e.from_status,'to',e.to_status,'note',e.note,'data',e.data,'at',e.created_at,'station',e.station,
        'by',(select coalesce(p.display_name,p.email) from public.profiles p where p.id=e.actor_id)) order by e.created_at),'[]') from public.workshop_fault_events e where e.fault_id=f.id)) order by (f.status='solved'), f.created_at desc)
      from public.workshop_faults f where f.unit_id=p_unit),'[]'),
    'alerts',public.erp_fase2_alerts(p_unit)
  );
end $$;

-- Alertas resumidas para escaneos, ficha, localizador y paneles.
create or replace function public.erp_fase2_alerts(p_unit uuid) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
  select jsonb_build_object(
    'openFaults',(select count(*) from public.workshop_faults where unit_id=p_unit and status<>'solved'),
    'criticalFaults',(select count(*) from public.workshop_faults where unit_id=p_unit and status<>'solved' and (severity='critical' or blocking)),
    'faults',coalesce((select jsonb_agg(jsonb_build_object('id',id,'description',description,'status',status,'severity',severity) order by created_at desc) from (select * from public.workshop_faults where unit_id=p_unit and status<>'solved' order by created_at desc limit 5) f),'[]'),
    'toolsInstalled',(select count(*) from public.workshop_temp_changes where unit_id=p_unit and closed_at is null and change_kind='tool_installed'),
    'ownRemoved',(select count(*) from public.workshop_temp_changes where unit_id=p_unit and closed_at is null and change_kind='own_removed'));
$$;

-- Herramientas de prueba con su estado (para la estación y el panel).
create or replace function public.erp_fase2_tools()
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  perform public.erp_assert_permission('inventory.read');
  return coalesce((select jsonb_agg(jsonb_build_object('id',u.id,'code',u.unit_code,'kind',u.asset_kind,'attrs',u.component_attributes,'condition',u.component_condition,
      'location',(select name from public.workshop_locations l where l.id=u.location_id),
      'inUse',(select jsonb_build_object('changeId',c.id,'unitId',c.unit_id,'unitCode',(select unit_code from public.product_units x where x.id=c.unit_id),'since',c.opened_at,'station',c.station,
          'by',(select coalesce(p.display_name,p.email) from public.profiles p where p.id=c.opened_by)) from public.workshop_temp_changes c where c.item_id=u.id and c.closed_at is null))
    order by u.asset_kind,u.unit_code) from public.product_units u where u.operational_use='diagnostic_tool' and u.status<>'retired'),'[]');
end $$;

create or replace function public.erp_fase2_settings_set(p_import_enabled boolean) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  perform public.erp_assert_permission('users.manage');
  update public.erp_fase2_settings set import_enabled=p_import_enabled,updated_by=auth.uid(),updated_at=now();
end $$;

do $$ declare f text; begin
  foreach f in array array['erp_fase2_command(text,jsonb,uuid)','erp_fase2_read(uuid)','erp_fase2_tools()','erp_fase2_settings_set(boolean)'] loop
    execute format('revoke all on function public.%s from public,anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  foreach f in array array['erp_fase2_device_type(uuid)','erp_fase2_event(uuid,text,jsonb,jsonb,text,uuid)','erp_fase2_current_results(uuid)','erp_fase2_missing_required(uuid)','erp_fase2_alerts(uuid)','erp_tool_guard()'] loop
    execute format('revoke all on function public.%s from public,anon,authenticated', f);
  end loop;
end $$;

commit;
notify pgrst, 'reload schema';
