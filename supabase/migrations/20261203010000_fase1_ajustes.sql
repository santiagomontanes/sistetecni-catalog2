-- FASE 1 · Ajustes finales: estación y sesión en cada evento, restricciones opcionales de ubicación, soportes del lote y
-- costos de despiece como capa de valoración (sin asientos contables; ver docs/erp/23-costos-despiece.md).
-- Aditiva: columnas nulas, tablas nuevas con RLS, funciones y triggers nuevos. No reescribe filas existentes: los eventos
-- históricos quedan sin estación (no se inventa).
-- Rollback: drop de los triggers workshop_events_station, auction_lot_events_station, inventory_movements_station,
-- product_units_location_rules, product_units_cost_guard; las columnas y tablas nuevas pueden quedarse.
begin;

-- 1. Estación y sesión de trabajo en cada evento ---------------------------------------------------------------------
-- Se toman del token (sesión) y del vínculo celular–estación vigente de ESE usuario y ESA sesión. Sin vínculo válido: nulos.
alter table public.workshop_events add column if not exists session_id text;
alter table public.workshop_events add column if not exists station_link_id uuid;
alter table public.workshop_events add column if not exists station text;
alter table public.auction_lot_events add column if not exists session_id text;
alter table public.auction_lot_events add column if not exists station text;

create or replace function public.erp_current_station()
returns table(session_id text, station_link_id uuid, station text)
language sql stable security definer set search_path=public,pg_temp as $$
  select s.sid, l.id, l.station
  from (select nullif(auth.jwt()->>'session_id','') sid) s
  left join lateral (select id,station from public.erp_station_links l where s.sid is not null and l.owner_id=auth.uid() and l.revoked_at is null
    and l.expires_at>now() and s.sid in(l.desktop_session,l.mobile_session) order by l.created_at desc limit 1) l on true;
$$;
revoke all on function public.erp_current_station() from public,anon,authenticated;

create or replace function public.erp_stamp_station() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare c record;
begin
  select * into c from public.erp_current_station();
  if tg_table_name='inventory_movements' then
    if c.session_id is not null then
      new.metadata:=coalesce(new.metadata,'{}'::jsonb)||jsonb_strip_nulls(jsonb_build_object('sessionId',c.session_id,'station',c.station,'stationLinkId',c.station_link_id));
    end if;
  elsif tg_table_name='workshop_events' then
    new.session_id:=coalesce(new.session_id,c.session_id); new.station_link_id:=coalesce(new.station_link_id,c.station_link_id); new.station:=coalesce(new.station,c.station);
  else
    new.session_id:=coalesce(new.session_id,c.session_id); new.station:=coalesce(new.station,c.station);
  end if;
  return new;
end $$;
revoke all on function public.erp_stamp_station() from public,anon,authenticated;
drop trigger if exists workshop_events_station on public.workshop_events;
create trigger workshop_events_station before insert on public.workshop_events for each row execute function public.erp_stamp_station();
drop trigger if exists auction_lot_events_station on public.auction_lot_events;
create trigger auction_lot_events_station before insert on public.auction_lot_events for each row execute function public.erp_stamp_station();
drop trigger if exists inventory_movements_station on public.inventory_movements;
create trigger inventory_movements_station before insert on public.inventory_movements for each row execute function public.erp_stamp_station();

-- 2. Restricciones opcionales de ubicación ---------------------------------------------------------------------------
-- allowed_kinds nulo = sin restricción (como hasta ahora). Solo se valida al poner algo en la ubicación: lo que ya estaba se respeta,
-- y las piezas instaladas no cuentan (su ubicación es la del equipo).
alter table public.workshop_locations add column if not exists allowed_kinds text[];
do $$ begin
  if not exists(select 1 from pg_constraint where conname='workshop_locations_allowed_kinds_check') then
    alter table public.workshop_locations add constraint workshop_locations_allowed_kinds_check check (allowed_kinds is null or (cardinality(allowed_kinds) between 1 and 13
      and allowed_kinds <@ array['computer','ram','storage','charger','battery','screen','mouse','case','keyboard','usb','wifi','bluetooth','other']::text[]));
  end if;
end $$;

create or replace function public.erp_location_rules_guard() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_allowed text[];
begin
  if new.location_id is null or new.installed_in_unit_id is not null then return new; end if;
  if tg_op='UPDATE' and new.location_id is not distinct from old.location_id and new.installed_in_unit_id is not distinct from old.installed_in_unit_id then return new; end if;
  select allowed_kinds into v_allowed from public.workshop_locations where id=new.location_id;
  if v_allowed is not null and not (new.asset_kind=any(v_allowed)) then raise exception 'workshop_location_kind_not_allowed'; end if;
  return new;
end $$;
revoke all on function public.erp_location_rules_guard() from public,anon,authenticated;
drop trigger if exists product_units_location_rules on public.product_units;
create trigger product_units_location_rules before insert or update of location_id,installed_in_unit_id on public.product_units for each row execute function public.erp_location_rules_guard();

create or replace function public.erp_workshop_location_rules(p_id uuid, p_kinds text[], p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare l public.workshop_locations%rowtype; v_after text[];
begin
  perform public.erp_assert_permission('users.manage');
  if p_reason is null or length(btrim(p_reason))<3 then raise exception 'workshop_reason_required'; end if;
  select * into l from public.workshop_locations where id=p_id for update;
  if not found then raise exception 'workshop_location_missing'; end if;
  v_after:=case when p_kinds is null or cardinality(p_kinds)=0 then null else (select array_agg(distinct k order by k) from unnest(p_kinds) k) end;
  begin update public.workshop_locations set allowed_kinds=v_after where id=p_id;
  exception when check_violation then raise exception 'workshop_location_kinds_invalid'; end;
  insert into public.audit_events(actor_type,actor_ref,channel,operation,entity_type,entity_id,metadata)
    values('web_admin',auth.uid()::text,'web','workshop.location_rules','workshop_location',p_id,jsonb_build_object('before',l.allowed_kinds,'after',v_after,'reason',btrim(p_reason)));
  return jsonb_build_object('id',p_id,'allowedKinds',v_after);
end $$;
revoke all on function public.erp_workshop_location_rules(uuid,text[],text) from public,anon;
grant execute on function public.erp_workshop_location_rules(uuid,text[],text) to authenticated;

-- 3. Soportes del lote (facturas, comprobantes, actas de remate) -----------------------------------------------------
-- Opcionales. Bucket privado propio (PDF o imagen, 10 MB); solo el servidor sube archivos. Quitar uno deja el registro con motivo.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
  values('lot-documents','lot-documents',false,10485760,array['application/pdf','image/jpeg','image/png','image/webp']) on conflict(id) do nothing;
create table if not exists public.auction_lot_documents (
  id uuid primary key default gen_random_uuid(),
  lot_id uuid not null references public.auction_lots(id) on delete restrict,
  path text not null unique check (path ~ '^lots/[0-9a-f-]{36}/[0-9a-f-]{36}\.(pdf|jpg|png|webp)$'),
  file_name text not null check (length(btrim(file_name)) between 1 and 200),
  doc_kind text not null check (doc_kind in('invoice','receipt','auction','other')),
  mime text not null check (mime in('application/pdf','image/jpeg','image/png','image/webp')),
  bytes integer not null check (bytes>0 and bytes<=10485760),
  notes text check (notes is null or length(notes)<=500),
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  removed_at timestamptz, removed_by uuid references public.profiles(id), removed_reason text
);
create index if not exists auction_lot_documents_lot on public.auction_lot_documents(lot_id,created_at);
alter table public.auction_lot_documents enable row level security;
revoke all on table public.auction_lot_documents from anon, authenticated;

create or replace function public.erp_lot_document_add(p_lot uuid, p_path text, p_name text, p_kind text, p_mime text, p_bytes integer, p_notes text)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid;
begin
  perform public.erp_assert_permission('users.manage');
  if not exists(select 1 from public.auction_lots where id=p_lot) then raise exception 'auction_lot_missing'; end if;
  if p_path !~ ('^lots/'||p_lot::text||'/[0-9a-f-]{36}\.(pdf|jpg|png|webp)$') then raise exception 'invalid_document_path'; end if;
  if not exists(select 1 from storage.objects where bucket_id='lot-documents' and name=p_path) then raise exception 'document_upload_missing'; end if;
  insert into public.auction_lot_documents(lot_id,path,file_name,doc_kind,mime,bytes,notes,created_by)
    values(p_lot,p_path,btrim(p_name),p_kind,p_mime,p_bytes,nullif(btrim(p_notes),''),auth.uid()) returning id into v_id;
  insert into public.audit_events(actor_type,actor_ref,channel,operation,entity_type,entity_id,metadata)
    values('web_admin',auth.uid()::text,'web','auction_lot.document_add','auction_lot',p_lot,jsonb_build_object('documentId',v_id,'kind',p_kind));
  return v_id;
end $$;
create or replace function public.erp_lot_documents(p_lot uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  perform public.erp_assert_permission('users.manage');
  return coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'path',d.path,'fileName',d.file_name,'kind',d.doc_kind,'mime',d.mime,'bytes',d.bytes,'notes',d.notes,'createdAt',d.created_at,
    'createdBy',(select coalesce(p.display_name,p.email) from public.profiles p where p.id=d.created_by)) order by d.created_at)
    from public.auction_lot_documents d where d.lot_id=p_lot and d.removed_at is null),'[]'::jsonb);
end $$;
create or replace function public.erp_lot_document_remove(p_id uuid, p_reason text)
returns text language plpgsql security definer set search_path=public,pg_temp as $$
declare d public.auction_lot_documents%rowtype;
begin
  perform public.erp_assert_permission('users.manage');
  if p_reason is null or length(btrim(p_reason))<3 then raise exception 'auction_reason_required'; end if;
  update public.auction_lot_documents set removed_at=now(),removed_by=auth.uid(),removed_reason=btrim(p_reason) where id=p_id and removed_at is null returning * into d;
  if not found then raise exception 'document_missing'; end if;
  insert into public.audit_events(actor_type,actor_ref,channel,operation,entity_type,entity_id,metadata)
    values('web_admin',auth.uid()::text,'web','auction_lot.document_remove','auction_lot',d.lot_id,jsonb_build_object('documentId',d.id,'reason',btrim(p_reason)));
  return d.path;
end $$;

-- 4. Costos de despiece (capa de valoración) -------------------------------------------------------------------------
alter table public.product_units add column if not exists allocated_cost_cop bigint;
do $$ begin
  if not exists(select 1 from pg_constraint where conname='product_units_allocated_cost_range') then
    alter table public.product_units add constraint product_units_allocated_cost_range check (allocated_cost_cop is null or allocated_cost_cop between 0 and 999999999999);
  end if;
end $$;
create table if not exists public.unit_cost_allocations (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in('allocation','reversal')),
  source_unit_id uuid not null references public.product_units(id) on delete restrict,
  target_unit_id uuid not null references public.product_units(id) on delete restrict,
  amount_cop bigint not null check (amount_cop between 1 and 999999999999),
  reversal_of uuid unique references public.unit_cost_allocations(id),
  source_historic_cop bigint not null,
  source_residual_before bigint not null, source_residual_after bigint not null,
  target_before bigint, target_after bigint,
  reason text not null check (length(btrim(reason)) between 3 and 1000),
  operation_id uuid not null unique,
  actor_id uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  constraint unit_cost_allocations_reversal_link check ((kind='reversal')=(reversal_of is not null))
);
create index if not exists unit_cost_allocations_source on public.unit_cost_allocations(source_unit_id,created_at);
create index if not exists unit_cost_allocations_target on public.unit_cost_allocations(target_unit_id,created_at);
alter table public.unit_cost_allocations enable row level security;
revoke all on table public.unit_cost_allocations from anon, authenticated;
drop trigger if exists workshop_immutable on public.unit_cost_allocations;
create trigger workshop_immutable before update or delete on public.unit_cost_allocations for each row execute function public.erp_workshop_immutable();

-- Vigentes: asignaciones sin reverso.
create or replace function public.erp_cost_transferred_out(p_source uuid) returns bigint
language sql stable security definer set search_path=public,pg_temp as $$
  select coalesce(sum(a.amount_cop),0)::bigint from public.unit_cost_allocations a
  where a.source_unit_id=p_source and a.kind='allocation' and not exists(select 1 from public.unit_cost_allocations r where r.reversal_of=a.id);
$$;
revoke all on function public.erp_cost_transferred_out(uuid) from public,anon,authenticated;

-- allocated_cost_cop solo cambia por las funciones de despiece; el costo histórico no puede quedar por debajo de lo transferido.
create or replace function public.erp_cost_allocation_guard() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if new.allocated_cost_cop is distinct from old.allocated_cost_cop and current_setting('erp.cost_allocation',true) is distinct from 'on' then raise exception 'cost_allocation_use_function'; end if;
  if new.acquisition_cost_cop is distinct from old.acquisition_cost_cop and public.erp_cost_transferred_out(new.id)>0
     and (new.acquisition_cost_cop is null or new.acquisition_cost_cop<public.erp_cost_transferred_out(new.id)) then raise exception 'cost_allocation_exceeds_historic'; end if;
  return new;
end $$;
revoke all on function public.erp_cost_allocation_guard() from public,anon,authenticated;
drop trigger if exists product_units_cost_guard on public.product_units;
create trigger product_units_cost_guard before update of allocated_cost_cop,acquisition_cost_cop on public.product_units for each row execute function public.erp_cost_allocation_guard();

-- ¿La pieza salió de ese equipo? Instalada en él, retirada en su recepción o retirada después desde él.
create or replace function public.erp_component_came_from(p_component uuid, p_source uuid) returns boolean
language sql stable security definer set search_path=public,pg_temp as $$
  select exists(select 1 from public.product_units where id=p_component and installed_in_unit_id=p_source)
    or exists(select 1 from public.workshop_events e where e.unit_id=p_component and e.event_type='reception_removal' and e.after_data->>'fromComputerId'=p_source::text)
    or exists(select 1 from public.workshop_events e where e.unit_id=p_source and e.event_type='component_move' and e.after_data->>'componentId'=p_component::text and e.after_data->>'direction'='remove');
$$;
revoke all on function public.erp_component_came_from(uuid,uuid) from public,anon,authenticated;

create or replace function public.erp_unit_cost_allocate(p_payload jsonb, p_key uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_actor uuid:=auth.uid(); prev public.unit_cost_allocations%rowtype; s public.product_units%rowtype; t public.product_units%rowtype; orig public.unit_cost_allocations%rowtype;
  v_amount bigint; v_out bigint; v_reason text:=nullif(btrim(p_payload->>'reason'),''); v_row public.unit_cost_allocations%rowtype; v_rev boolean:=nullif(p_payload->>'reverseId','') is not null;
begin
  perform public.erp_assert_permission('users.manage');
  if p_key is null or p_payload is null or jsonb_typeof(p_payload)<>'object' or exists(select 1 from jsonb_object_keys(p_payload) k where k<>all(array['sourceId','targetId','amountCop','reason','reverseId'])) then raise exception 'cost_allocation_invalid'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_key::text,739));
  select * into prev from public.unit_cost_allocations where operation_id=p_key;
  if found then
    if prev.actor_id<>v_actor then raise exception 'cost_allocation_idempotency_conflict'; end if;
    return to_jsonb(prev);
  end if;
  if v_reason is null or length(v_reason)<3 then raise exception 'workshop_reason_required'; end if;
  if v_rev then
    select * into orig from public.unit_cost_allocations where id=(p_payload->>'reverseId')::uuid and kind='allocation';
    if not found or exists(select 1 from public.unit_cost_allocations where reversal_of=orig.id) then raise exception 'cost_allocation_not_active'; end if;
    perform 1 from public.product_units where id in(orig.source_unit_id,orig.target_unit_id) order by id for update;
    select * into s from public.product_units where id=orig.source_unit_id; select * into t from public.product_units where id=orig.target_unit_id;
    v_amount:=orig.amount_cop;
  else
    -- Orden estable de bloqueo: dos administradores no reparten el mismo saldo a la vez.
    perform 1 from public.product_units where id in((p_payload->>'sourceId')::uuid,(p_payload->>'targetId')::uuid) order by id for update;
    select * into s from public.product_units where id=(p_payload->>'sourceId')::uuid;
    select * into t from public.product_units where id=(p_payload->>'targetId')::uuid;
    if s.id is null or t.id is null or s.asset_kind<>'computer' or t.asset_kind='computer' then raise exception 'cost_allocation_invalid'; end if;
    if s.acquisition_cost_cop is null then raise exception 'cost_allocation_source_cost_unknown'; end if;
    if s.status in('sold','retired') or t.status in('sold','retired') then raise exception 'cost_allocation_unit_locked'; end if;
    if t.purchase_id is not null or coalesce(t.acquisition_cost_cop,0)>0 then raise exception 'cost_allocation_target_has_own_cost'; end if;
    if not public.erp_component_came_from(t.id,s.id) then raise exception 'cost_allocation_not_from_source'; end if;
    if t.allocated_cost_cop is not null then raise exception 'cost_allocation_already_assigned'; end if;
    if (p_payload->>'amountCop') !~ '^[1-9][0-9]{0,11}$' then raise exception 'cost_allocation_invalid'; end if;
    v_amount:=(p_payload->>'amountCop')::bigint;
  end if;
  v_out:=public.erp_cost_transferred_out(s.id);
  if not v_rev and v_out+v_amount>s.acquisition_cost_cop then raise exception 'cost_allocation_exceeds_available'; end if;
  perform set_config('erp.cost_allocation','on',true);
  perform set_config('erp.workshop_write','on',true);
  insert into public.unit_cost_allocations(kind,source_unit_id,target_unit_id,amount_cop,reversal_of,source_historic_cop,source_residual_before,source_residual_after,target_before,target_after,reason,operation_id,actor_id)
    values(case when v_rev then 'reversal' else 'allocation' end,s.id,t.id,v_amount,case when v_rev then orig.id end,s.acquisition_cost_cop,
      s.acquisition_cost_cop-v_out,s.acquisition_cost_cop-v_out+case when v_rev then v_amount else -v_amount end,
      t.allocated_cost_cop,case when v_rev then null else v_amount end,v_reason,p_key,v_actor) returning * into v_row;
  update public.product_units set allocated_cost_cop=case when v_row.source_residual_after=s.acquisition_cost_cop then null else v_row.source_residual_after end where id=s.id;
  update public.product_units set allocated_cost_cop=v_row.target_after where id=t.id;
  insert into public.workshop_events(unit_id,event_type,before_data,after_data,reason,operation_id,actor_id) values
    (s.id,case when v_rev then 'cost_transfer_reversed' else 'cost_transfer_out' end,jsonb_build_object('residualCop',v_row.source_residual_before),jsonb_build_object('residualCop',v_row.source_residual_after,'componentId',t.id,'amountCop',v_amount,'allocationId',v_row.id),v_reason,p_key,v_actor),
    (t.id,case when v_rev then 'cost_transfer_reversed' else 'cost_transfer_in' end,jsonb_build_object('allocatedCop',v_row.target_before),jsonb_build_object('allocatedCop',v_row.target_after,'sourceId',s.id,'amountCop',v_amount,'allocationId',v_row.id),v_reason,p_key,v_actor);
  perform set_config('erp.workshop_write','off',true); perform set_config('erp.cost_allocation','off',true);
  return to_jsonb(v_row);
end $$;
revoke all on function public.erp_unit_cost_allocate(jsonb,uuid) from public,anon;
grant execute on function public.erp_unit_cost_allocate(jsonb,uuid) to authenticated;

-- Vista de costos de un equipo o pieza: histórico, transferido, residual, piezas recuperadas con su estado y el libro.
create or replace function public.erp_unit_costs(p_unit uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare u public.product_units%rowtype;
begin
  perform public.erp_assert_permission('inventory.read');
  select * into u from public.product_units where id=p_unit;
  if not found then raise exception 'workshop_unit_missing'; end if;
  return jsonb_build_object('unitId',u.id,'assetKind',u.asset_kind,'historicCop',u.acquisition_cost_cop::text,'allocatedCop',u.allocated_cost_cop::text,
    'transferredOutCop',case when u.asset_kind='computer' then public.erp_cost_transferred_out(u.id)::text end,
    'residualCop',case when u.asset_kind='computer' and u.acquisition_cost_cop is not null then (u.acquisition_cost_cop-public.erp_cost_transferred_out(u.id))::text end,
    'recovered',case when u.asset_kind='computer' then coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'unitCode',c.unit_code,'kind',c.asset_kind,'installed',c.installed_in_unit_id=u.id,
        'allocatedCop',c.allocated_cost_cop::text,'eligible',c.purchase_id is null and coalesce(c.acquisition_cost_cop,0)=0 and c.status not in('sold','retired')) order by c.unit_code)
      from public.product_units c where c.asset_kind<>'computer' and public.erp_component_came_from(c.id,u.id)),'[]'::jsonb) end,
    'ledger',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'kind',a.kind,'sourceId',a.source_unit_id,'targetId',a.target_unit_id,
        'targetCode',(select unit_code from public.product_units where id=a.target_unit_id),'sourceCode',(select unit_code from public.product_units where id=a.source_unit_id),
        'amountCop',a.amount_cop::text,'residualBefore',a.source_residual_before::text,'residualAfter',a.source_residual_after::text,'reason',a.reason,'createdAt',a.created_at,
        'actor',(select coalesce(p.display_name,p.email) from public.profiles p where p.id=a.actor_id),'reversed',exists(select 1 from public.unit_cost_allocations r where r.reversal_of=a.id)) order by a.created_at)
      from public.unit_cost_allocations a where a.source_unit_id=u.id or a.target_unit_id=u.id),'[]'::jsonb));
end $$;

do $$ declare f text; begin
  foreach f in array array['erp_lot_document_add(uuid,text,text,text,text,integer,text)','erp_lot_documents(uuid)','erp_lot_document_remove(uuid,text)','erp_unit_costs(uuid)'] loop
    execute format('revoke all on function public.%s from public,anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

commit;
notify pgrst, 'reload schema';
