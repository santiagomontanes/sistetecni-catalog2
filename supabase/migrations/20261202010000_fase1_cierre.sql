-- FASE 1 · Cierre: reservas físicas de etiquetas, fotos opcionales en el borrador, costos del lote (manual, equitativo
-- revisable y pendiente) y cola de lecturas del celular. Aditiva: columnas nuevas, una tabla, funciones nuevas o reemplazadas.
-- Rollback: restaurar erp_workshop_command de 20261201030000, erp_station_link de 20261031020000, erp_reception_draft_cancel(text,text)
-- y erp_auction_lot_stats de las migraciones anteriores. Las columnas y tablas nuevas pueden quedarse.
begin;

-- 1. Reserva temporal vs. etiqueta física ---------------------------------------------------------------------------
-- physical_at: la etiqueta ya está pegada en el equipo o ya salió una pieza de él. Desde ahí la reserva no vence, nadie más
-- puede usar esa etiqueta y cancelar exige al administrador y anular la etiqueta de forma explícita.
alter table public.workshop_reception_drafts add column if not exists physical_at timestamptz;
alter table public.workshop_reception_drafts add column if not exists physical_reason text check (physical_reason is null or length(physical_reason)<=300);

create table if not exists public.workshop_draft_photos (
  id uuid primary key default gen_random_uuid(),
  draft_id uuid not null references public.workshop_reception_drafts(id) on delete restrict,
  path text not null unique check (path ~ '^drafts/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp)$'),
  mime text not null check (mime in('image/jpeg','image/png','image/webp')),
  bytes integer not null check (bytes>0 and bytes<=5242880),
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  unit_photo_id uuid references public.erp_unit_photos(id),
  purged_at timestamptz
);
create index if not exists workshop_draft_photos_draft on public.workshop_draft_photos(draft_id);
alter table public.workshop_draft_photos enable row level security;
revoke all on table public.workshop_draft_photos from anon, authenticated;

create or replace function public.erp_reception_draft_json(d public.workshop_reception_drafts, p_with_payload boolean)
returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
  select jsonb_build_object('id',d.id,'qrCode',d.qr_code,'status',d.status,'version',d.version,'ownerId',d.owner_id,
    'ownerName',(select coalesce(p.display_name,p.email,'otro usuario') from public.profiles p where p.id=d.owner_id),
    'createdAt',d.created_at,'updatedAt',d.updated_at,'expiresAt',d.expires_at,'mine',d.owner_id=auth.uid(),
    'physical',d.physical_at is not null,'physicalAt',d.physical_at,'physicalReason',d.physical_reason,
    'parts',(select count(*) from public.product_units u where u.component_attributes->>'fromReceptionQr'=d.qr_code and u.installed_in_unit_id is null),
    'photos',(select count(*) from public.workshop_draft_photos p where p.draft_id=d.id),
    'summary',jsonb_build_object('brand',d.payload#>>'{f,brand}','model',d.payload#>>'{f,model}','lot',d.payload#>>'{f,lot}'))
    ||case when p_with_payload then jsonb_build_object('payload',d.payload) else '{}'::jsonb end;
$$;
revoke all on function public.erp_reception_draft_json(public.workshop_reception_drafts,boolean) from public,anon,authenticated;


-- Guardar: una reserva física ajena nunca se toma, aunque esté inactiva.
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
    if d.expires_at>now() or d.physical_at is not null then raise exception 'workshop_qr_reserved'; end if;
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

-- El dueño declara que la etiqueta ya quedó pegada en el equipo.
create or replace function public.erp_reception_draft_mark_physical(p_qr text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare d public.workshop_reception_drafts%rowtype;
begin
  perform public.erp_assert_permission('inventory.manage');
  update public.workshop_reception_drafts set physical_at=coalesce(physical_at,now()),physical_reason=coalesce(physical_reason,'Etiqueta pegada en el equipo')
    where qr_code=upper(btrim(p_qr)) and status='open' and owner_id=auth.uid() returning * into d;
  if not found then raise exception 'workshop_draft_missing'; end if;
  insert into public.audit_events(actor_type,actor_ref,channel,operation,entity_type,entity_id,metadata)
    values('web_admin',auth.uid()::text,'web','workshop.draft_physical','workshop_reception_draft',d.id,jsonb_build_object('qr',d.qr_code));
  return public.erp_reception_draft_json(d,false);
end $$;

-- Cancelar: una reserva temporal la cancela su dueño (o el administrador) con motivo y libera la etiqueta.
-- Una etiqueta física solo la cancela el administrador y debe anularla (void): nunca vuelve a quedar libre para otro equipo.
-- Las piezas ya retiradas y registradas siguen en inventario con su origen; nada se revierte.
drop function if exists public.erp_reception_draft_cancel(text,text);
create or replace function public.erp_reception_draft_cancel(p_qr text, p_reason text, p_void_label boolean default false)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_actor uuid:=auth.uid(); d public.workshop_reception_drafts%rowtype;
begin
  perform public.erp_assert_permission('inventory.manage');
  if p_reason is null or length(btrim(p_reason))<3 then raise exception 'workshop_reason_required'; end if;
  select * into d from public.workshop_reception_drafts where qr_code=upper(btrim(p_qr)) and status='open' for update;
  if not found then raise exception 'workshop_draft_missing'; end if;
  if d.owner_id<>v_actor or d.physical_at is not null then perform public.erp_assert_permission('users.manage'); end if;
  if d.physical_at is not null and not coalesce(p_void_label,false) then raise exception 'workshop_draft_physical'; end if;
  update public.workshop_reception_drafts set status='cancelled',closed_at=now(),closed_by=v_actor,close_reason=btrim(p_reason) where id=d.id returning * into d;
  if coalesce(p_void_label,false) then
    update public.workshop_qr_labels set state='void',void_reason=left('Borrador cancelado: '||btrim(p_reason),500) where id=d.label_id and state='free';
  end if;
  insert into public.audit_events(actor_type,actor_ref,channel,operation,entity_type,entity_id,metadata)
    values('web_admin',v_actor::text,'web','workshop.draft_cancel','workshop_reception_draft',d.id,jsonb_build_object('qr',d.qr_code,'reason',btrim(p_reason),'voidLabel',coalesce(p_void_label,false),'physical',d.physical_at is not null));
  return public.erp_reception_draft_json(d,false);
end $$;

-- Traspaso explícito (administrador): otra persona continúa el borrador de una etiqueta física o de alguien ausente.
create or replace function public.erp_reception_draft_transfer(p_qr text, p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare d public.workshop_reception_drafts%rowtype; v_before uuid;
begin
  perform public.erp_assert_permission('users.manage');
  if p_reason is null or length(btrim(p_reason))<3 then raise exception 'workshop_reason_required'; end if;
  select * into d from public.workshop_reception_drafts where qr_code=upper(btrim(p_qr)) and status='open' for update;
  if not found then raise exception 'workshop_draft_missing'; end if;
  v_before:=d.owner_id;
  update public.workshop_reception_drafts set owner_id=auth.uid(),version=version+1,updated_at=now(),expires_at=now()+interval '8 hours' where id=d.id returning * into d;
  insert into public.audit_events(actor_type,actor_ref,channel,operation,entity_type,entity_id,metadata)
    values('web_admin',auth.uid()::text,'web','workshop.draft_transfer','workshop_reception_draft',d.id,jsonb_build_object('qr',d.qr_code,'from',v_before,'reason',btrim(p_reason)));
  return public.erp_reception_draft_json(d,true);
end $$;

-- Fotos del borrador: solo el dueño del borrador abierto de esa etiqueta. El servidor sube el archivo antes de registrar.
create or replace function public.erp_draft_photo_add(p_qr text, p_path text, p_mime text, p_bytes integer)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare d public.workshop_reception_drafts%rowtype; v_id uuid;
begin
  perform public.erp_assert_permission('inventory.manage');
  select * into d from public.workshop_reception_drafts where qr_code=upper(btrim(p_qr)) and status='open' and owner_id=auth.uid() for update;
  if not found then raise exception 'workshop_draft_required'; end if;
  if p_path !~ ('^drafts/'||d.id::text||'/[0-9a-f-]{36}\.(jpg|png|webp)$') then raise exception 'invalid_photo_path'; end if;
  if not exists(select 1 from storage.objects where bucket_id='workshop-private' and name=p_path) then raise exception 'photo_upload_missing'; end if;
  if (select count(*) from public.workshop_draft_photos where draft_id=d.id)>=30 then raise exception 'workshop_draft_photos_limit'; end if;
  insert into public.workshop_draft_photos(draft_id,path,mime,bytes,created_by) values(d.id,p_path,p_mime,p_bytes,auth.uid()) returning id into v_id;
  return v_id;
end $$;
create or replace function public.erp_draft_photos(p_qr text)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  perform public.erp_assert_permission('inventory.read');
  return coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'path',p.path,'createdAt',p.created_at) order by p.created_at) from public.workshop_draft_photos p
    join public.workshop_reception_drafts d on d.id=p.draft_id where d.qr_code=upper(btrim(p_qr)) and d.status='open' and d.owner_id=auth.uid()),'[]'::jsonb);
end $$;
-- Quitar una foto antes de confirmar: devuelve la ruta para borrar el archivo.
create or replace function public.erp_draft_photo_remove(p_id uuid)
returns text language plpgsql security definer set search_path=public,pg_temp as $$
declare v_path text;
begin
  perform public.erp_assert_permission('inventory.manage');
  delete from public.workshop_draft_photos p using public.workshop_reception_drafts d
    where p.id=p_id and d.id=p.draft_id and d.status='open' and d.owner_id=auth.uid() and p.unit_photo_id is null returning p.path into v_path;
  if v_path is null then raise exception 'workshop_draft_photo_missing'; end if;
  return v_path;
end $$;
-- Archivos de borradores cerrados sin recepción (cancelados o vencidos): el servidor los borra y marca purged_at. Sin huérfanos.
create or replace function public.erp_draft_photos_to_purge()
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  perform public.erp_assert_permission('inventory.manage');
  return coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'path',p.path)) from (select p.* from public.workshop_draft_photos p join public.workshop_reception_drafts d on d.id=p.draft_id
    where d.status in('cancelled','expired') and p.unit_photo_id is null and p.purged_at is null limit 200) p),'[]'::jsonb);
end $$;
create or replace function public.erp_draft_photos_mark_purged(p_ids uuid[])
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare n integer;
begin
  perform public.erp_assert_permission('inventory.manage');
  update public.workshop_draft_photos p set purged_at=now() from public.workshop_reception_drafts d
    where p.id=any(p_ids) and d.id=p.draft_id and d.status in('cancelled','expired') and p.unit_photo_id is null and p.purged_at is null;
  get diagnostics n=row_count; return n;
end $$;

-- 2. Costos del lote --------------------------------------------------------------------------------------------------
drop function if exists public.erp_auction_lot_stats(uuid[]);
create or replace function public.erp_auction_lot_stats(p_lot_ids uuid[])
returns table(lot_id uuid, computers integer, components integer, assigned_cop text, pending_cost integer, zero_cost integer, difference_cop text, computers_defined integer, computers_pending integer)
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
    (l.total_price_cop+l.extra_costs_cop-coalesce(sum(u.acquisition_cost_cop),0))::text,
    count(u.id) filter(where u.asset_kind='computer' and u.acquisition_cost_cop is not null)::integer,
    count(u.id) filter(where u.asset_kind='computer' and u.acquisition_cost_cop is null)::integer
  from public.auction_lots l left join public.product_units u on u.auction_lot_id=l.id
  where l.id=any(p_lot_ids) group by l.id;
end $$;
revoke all on function public.erp_auction_lot_stats(uuid[]) from public,anon;
grant execute on function public.erp_auction_lot_stats(uuid[]) to authenticated;

-- Plan de reparto equitativo: el saldo del lote (total + gastos − costos ya asignados fuera del reparto) se divide en pesos
-- enteros; el residuo se suma de a $1 a los primeros equipos por código, para que la suma sea exacta. No escribe nada.
create or replace function public.erp_auction_lot_equal_plan(p_lot uuid, p_scope text)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare l public.auction_lots%rowtype; v_amount bigint; v_n integer; v_base bigint; v_rest bigint;
begin
  perform public.erp_assert_permission('users.manage');
  if p_scope not in('pending','all') then raise exception 'auction_invalid_request'; end if;
  select * into l from public.auction_lots where id=p_lot;
  if not found then raise exception 'auction_lot_missing'; end if;
  select count(*) into v_n from public.product_units u where u.auction_lot_id=p_lot and u.asset_kind='computer' and u.purchase_id is null and u.status not in('sold','retired')
    and (p_scope='all' or u.acquisition_cost_cop is null);
  if v_n=0 then raise exception 'auction_cost_no_targets'; end if;
  select l.total_price_cop+l.extra_costs_cop-coalesce(sum(u.acquisition_cost_cop),0) into v_amount from public.product_units u
    where u.auction_lot_id=p_lot and not (u.asset_kind='computer' and u.purchase_id is null and u.status not in('sold','retired') and (p_scope='all' or u.acquisition_cost_cop is null));
  v_amount:=coalesce(v_amount,l.total_price_cop+l.extra_costs_cop);
  if v_amount<0 then raise exception 'auction_cost_negative'; end if;
  v_base:=v_amount/v_n; v_rest:=v_amount%v_n;
  return jsonb_build_object('lotId',p_lot,'scope',p_scope,'amountCop',v_amount::text,'units',(select jsonb_agg(jsonb_build_object('unitId',id,'unitCode',unit_code,
      'currentCop',acquisition_cost_cop::text,'costCop',(v_base+case when rn<=v_rest then 1 else 0 end)::text) order by unit_code) from (
    select u.id,u.unit_code,u.acquisition_cost_cop,row_number() over(order by u.unit_code) rn from public.product_units u where u.auction_lot_id=p_lot and u.asset_kind='computer'
      and u.purchase_id is null and u.status not in('sold','retired') and (p_scope='all' or u.acquisition_cost_cop is null)) t));
end $$;
revoke all on function public.erp_auction_lot_equal_plan(uuid,text) from public,anon;
grant execute on function public.erp_auction_lot_equal_plan(uuid,text) to authenticated;

-- Aplicar costos del lote. modo «manual»: valores por unidad (nulo = pendiente). modo «equal»: el plan revisado; si el lote
-- cambió desde la vista previa se rechaza. Un costo ya confirmado solo se reemplaza con overwrite=true (administrador, con motivo).
-- Cada cambio queda en workshop_events (antes/después) y un resumen en auction_lot_events. No toca cost_entries.
create or replace function public.erp_auction_lot_costs(p_lot uuid, p_payload jsonb, p_key uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_actor uuid:=auth.uid(); l public.auction_lots%rowtype; e public.auction_lot_events%rowtype; u public.product_units%rowtype;
  v_reason text:=nullif(btrim(p_payload->>'reason'),''); v_item jsonb; v_cost bigint; v_plan jsonb; v_items jsonb; v_changed integer:=0; v_overwrite boolean:=coalesce((p_payload->>'overwrite')::boolean,false);
begin
  perform public.erp_assert_permission('users.manage');
  if p_key is null or p_payload is null or jsonb_typeof(p_payload)<>'object' or octet_length(p_payload::text)>40000
     or p_payload->>'mode' not in('manual','equal') or exists(select 1 from jsonb_object_keys(p_payload) k where k<>all(array['mode','units','scope','overwrite','reason'])) then raise exception 'auction_invalid_request'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_key::text,737));
  select * into e from public.auction_lot_events where operation_id=p_key;
  if found then
    if e.payload<>p_payload or e.actor_id<>v_actor or e.lot_id<>p_lot then raise exception 'auction_idempotency_conflict'; end if;
    return e.after_data;
  end if;
  if v_reason is null or length(v_reason)<3 then raise exception 'auction_reason_required'; end if;
  select * into l from public.auction_lots where id=p_lot for update;
  if not found then raise exception 'auction_lot_missing'; end if;
  if p_payload->>'mode'='equal' then
    v_plan:=public.erp_auction_lot_equal_plan(p_lot,coalesce(p_payload->>'scope','pending'));
    -- Lo que el operador revisó debe ser exactamente lo que se aplica.
    if (select coalesce(jsonb_agg(jsonb_build_object('unitId',x->>'unitId','costCop',x->>'costCop') order by x->>'unitId'),'[]') from jsonb_array_elements(v_plan->'units') x)
       is distinct from (select coalesce(jsonb_agg(jsonb_build_object('unitId',x->>'unitId','costCop',x->>'costCop') order by x->>'unitId'),'[]') from jsonb_array_elements(coalesce(p_payload->'units','[]')) x)
      then raise exception 'auction_cost_plan_changed'; end if;
    v_items:=v_plan->'units';
  else
    v_items:=p_payload->'units';
    if jsonb_typeof(v_items)<>'array' or jsonb_array_length(v_items) not between 1 and 200 then raise exception 'auction_invalid_request'; end if;
  end if;
  for v_item in select value from jsonb_array_elements(v_items) loop
    select * into u from public.product_units where id=(v_item->>'unitId')::uuid for update;
    if not found or u.auction_lot_id is distinct from p_lot then raise exception 'auction_cost_unit_invalid'; end if;
    if u.purchase_id is not null then raise exception 'workshop_cost_owned_by_purchase'; end if;
    if u.status in('sold','retired') then raise exception 'auction_cost_unit_locked'; end if;
    if nullif(v_item->>'costCop','') is not null and (v_item->>'costCop') !~ '^\d{1,12}$' then raise exception 'auction_invalid_request'; end if;
    v_cost:=nullif(v_item->>'costCop','')::bigint;
    continue when v_cost is not distinct from u.acquisition_cost_cop;
    if u.acquisition_cost_cop is not null and not v_overwrite then raise exception 'auction_cost_overwrite_required'; end if;
    update public.product_units set acquisition_cost_cop=v_cost where id=u.id;
    insert into public.workshop_events(unit_id,event_type,before_data,after_data,reason,operation_id,actor_id)
      values(u.id,'cost_assign',jsonb_build_object('acquisition_cost_cop',u.acquisition_cost_cop),jsonb_build_object('acquisition_cost_cop',v_cost,'lotId',p_lot,'mode',p_payload->>'mode'),v_reason,p_key,v_actor);
    v_changed:=v_changed+1;
  end loop;
  insert into public.auction_lot_events(lot_id,operation_id,before_data,after_data,payload,reason,actor_id)
    values(p_lot,p_key,jsonb_build_object('mode',p_payload->>'mode'),jsonb_build_object('mode',p_payload->>'mode','changed',v_changed,'units',v_items),p_payload,v_reason,v_actor);
  insert into public.audit_events(actor_type,actor_ref,channel,operation,entity_type,entity_id,metadata)
    values('web_admin',v_actor::text,'web','auction_lot.costs','auction_lot',p_lot,jsonb_build_object('operationId',p_key,'mode',p_payload->>'mode','changed',v_changed));
  return jsonb_build_object('mode',p_payload->>'mode','changed',v_changed,'units',v_items);
end $$;
revoke all on function public.erp_auction_lot_costs(uuid,jsonb,uuid) from public,anon;
grant execute on function public.erp_auction_lot_costs(uuid,jsonb,uuid) to authenticated;

-- 3. Vínculo celular–computador ---------------------------------------------------------------------------------------
alter table public.erp_station_links add column if not exists recent_scans jsonb not null default '[]'::jsonb;
create or replace function public.erp_station_link(p_action text,p_payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=public,extensions,pg_temp as $$
declare v public.erp_station_links%rowtype; v_token text; v_code text; v_session text:=auth.jwt()->>'session_id'; v_unit uuid;
begin
 perform public.erp_assert_permission('inventory.read');
 if not exists(select 1 from public.erp_workshop_settings where enabled) then raise exception 'workshop_disabled'; end if;
 if nullif(v_session,'') is null then raise exception 'authenticated_session_required' using errcode='42501'; end if;
 if p_action='create' then
  if (select count(*) from public.erp_station_links where owner_id=auth.uid() and revoked_at is null and expires_at>now())>=10 then raise exception 'too_many_active_links'; end if;
  v_token:=encode(gen_random_bytes(32),'hex'); for i in 1..30 loop
   v_code:=lpad(((get_byte(gen_random_bytes(4),0)*16777216::bigint+get_byte(gen_random_bytes(4),1)*65536+get_byte(gen_random_bytes(4),2)*256+get_byte(gen_random_bytes(4),3)) % 100000)::text,5,'0');
   exit when not exists(select 1 from public.erp_station_links where code_hash=encode(digest(v_code,'sha256'),'hex') and revoked_at is null and mobile_session is null and pair_until>now());
   v_code:=null;
  end loop;
  if v_code is null then raise exception 'link_code_unavailable'; end if;
  insert into public.erp_station_links(owner_id,station,desktop_session,desktop_hash,code_hash)
   values(auth.uid(),btrim(p_payload->>'station'),v_session,encode(digest(v_token,'sha256'),'hex'),encode(digest(v_code,'sha256'),'hex')) returning * into v;
  return jsonb_build_object('id',v.id,'token',v_token,'code',v_code,'pairUntil',v.pair_until,'expiresAt',v.expires_at);
 elsif p_action='join' then
  select * into v from public.erp_station_links where code_hash=encode(digest(upper(btrim(p_payload->>'code')),'sha256'),'hex') and owner_id=auth.uid() and revoked_at is null and mobile_session is null and pair_until>now() and expires_at>now() order by created_at desc limit 1 for update;
  if not found or v.owner_id<>auth.uid() or v.revoked_at is not null or v.pair_until<=now() or v.expires_at<=now() or v.mobile_session is not null then raise exception 'link_invalid_or_expired' using errcode='42501'; end if;
  v_token:=encode(gen_random_bytes(32),'hex');
  update public.erp_station_links set mobile_session=v_session,mobile_hash=encode(digest(v_token,'sha256'),'hex'),revision=revision+1 where id=v.id;
  return jsonb_build_object('id',v.id,'token',v_token,'expiresAt',v.expires_at);
 end if;
 select * into v from public.erp_station_links where id=(p_payload->>'id')::uuid for update;
 if not found or v.owner_id<>auth.uid() or v.revoked_at is not null or v.expires_at<=now() or not coalesce((
  (v.desktop_session=v_session and v.desktop_hash=encode(digest(p_payload->>'token','sha256'),'hex')) or
  (v.mobile_session=v_session and v.mobile_hash=encode(digest(p_payload->>'token','sha256'),'hex'))
 ),false) then raise exception 'link_invalid_or_expired' using errcode='42501'; end if;
 if p_action='select' then
  v_unit:=(p_payload->>'unitId')::uuid;
  if not exists(select 1 from public.product_units where id=v_unit) then raise exception 'unit_not_found'; end if;
  update public.erp_station_links set unit_id=v_unit,revision=revision+1 where id=v.id returning * into v;
 elsif p_action='scan' then
  if v.mobile_session is null then raise exception 'link_not_paired'; end if;
  if length(btrim(p_payload->>'value')) not between 1 and 300 or btrim(p_payload->>'value') ~ '[[:cntrl:]]' then raise exception 'scan_invalid'; end if;
  -- Cola de las últimas 20 lecturas: dos lecturas seguidas (equipo y luego ubicación) llegan las dos, en orden.
  -- Un reintento con el mismo scanId no se registra dos veces.
  if nullif(p_payload->>'scanId','') is not null and exists(select 1 from jsonb_array_elements(v.recent_scans) s where s->>'id'=p_payload->>'scanId') then
    null;
  else
    update public.erp_station_links set last_scan=btrim(p_payload->>'value'),last_scan_seq=last_scan_seq+1,last_scan_at=now(),revision=revision+1,
      recent_scans=(select coalesce(jsonb_agg(x order by (x->>'seq')::bigint),'[]'::jsonb) from (
        select x from jsonb_array_elements(recent_scans||jsonb_build_object('seq',last_scan_seq+1,'value',btrim(p_payload->>'value'),'id',nullif(p_payload->>'scanId',''),'at',now())) x
        order by (x->>'seq')::bigint desc limit 20) t)
    where id=v.id returning * into v;
  end if;
 elsif p_action='revoke' then
  update public.erp_station_links set revoked_at=now() where id=v.id;
  return jsonb_build_object('revoked',true);
 elsif p_action<>'read' then raise exception 'invalid_action'; end if;
 return jsonb_build_object('id',v.id,'station',v.station,'unitId',v.unit_id,'paired',v.mobile_session is not null,
  'scan',v.last_scan,'scanSeq',v.last_scan_seq,'scans',v.recent_scans,'role',case when v.desktop_session=v_session then 'desktop' else 'mobile' end,
  'revision',v.revision,'unitVersion',(select row_version from public.product_units where id=v.unit_id),'expiresAt',v.expires_at);
end $$;
revoke all on function public.erp_station_link(text,jsonb) from public,anon;
grant execute on function public.erp_station_link(text,jsonb) to authenticated;

-- 4. Comando del taller (reserva física, fotos del borrador) -----------------------------------------------------------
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

commit;
notify pgrst, 'reload schema';
