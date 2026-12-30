-- Recepción (2026-12-30): marcas y modelos se eligen de una lista que se va alimentando. Solo el administrador agrega,
-- corrige o quita (quitar = deja de salir en el menú; nada se borra). Cada modelo guarda lo que es igual en todas sus
-- máquinas (tipo de equipo y pantalla) para autorrellenar la recepción. Procesador, RAM, disco y estado no se guardan aquí.
begin;

create table if not exists public.equipment_brands (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 60),
  name_norm text generated always as (lower(btrim(regexp_replace(name,'\s+',' ','g')))) stored unique,
  active boolean not null default true,
  created_by uuid references public.profiles(id), created_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id), updated_at timestamptz not null default now()
);
create table if not exists public.equipment_models (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references public.equipment_brands(id),
  name text not null check (length(btrim(name)) between 1 and 100),
  name_norm text generated always as (lower(btrim(regexp_replace(name,'\s+',' ','g')))) stored,
  device_type text check (device_type is null or device_type in ('laptop','desktop')),
  screen_inches numeric check (screen_inches is null or screen_inches between 5 and 100),
  screen_type text check (screen_type is null or screen_type in ('standard','slim','small','special','external')),
  active boolean not null default true,
  created_by uuid references public.profiles(id), created_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id), updated_at timestamptz not null default now(),
  unique (brand_id, name_norm)
);
create table if not exists public.equipment_catalog_events (
  id uuid primary key default gen_random_uuid(),
  entity text not null check (entity in ('brand','model')), ref_id uuid not null, action text not null,
  before_data jsonb, after_data jsonb, reason text,
  actor_id uuid references public.profiles(id), created_at timestamptz not null default now(), session_id text, station text
);
do $$ declare t text; begin
  foreach t in array array['equipment_brands','equipment_models','equipment_catalog_events'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
  end loop;
end $$;
drop trigger if exists equipment_catalog_events_immutable on public.equipment_catalog_events;
create trigger equipment_catalog_events_immutable before update or delete on public.equipment_catalog_events for each row execute function public.erp_workshop_immutable();
drop trigger if exists equipment_catalog_events_station on public.equipment_catalog_events;
create trigger equipment_catalog_events_station before insert on public.equipment_catalog_events for each row execute function public.erp_stamp_station();

-- Lista inicial: marcas comerciales comunes.
insert into public.equipment_brands(name)
select b from unnest(array['Acer','Alienware','Apple','Asus','Compaq','Compumax','Dell','Gateway','HP','Huawei','Janus','Lanix','Lenovo','LG','Microsoft','MSI','Razer','Samsung','Sony','Toshiba','Xiaomi']) b
on conflict (name_norm) do nothing;

-- Lo ya recibido entra a la lista: marcas y modelos escritos en recepciones, con el tipo y la pantalla de la recepción más reciente.
insert into public.equipment_brands(name)
select distinct on (lower(btrim(regexp_replace(r.snapshot->>'brand','\s+',' ','g')))) btrim(regexp_replace(r.snapshot->>'brand','\s+',' ','g'))
from public.workshop_receipts r join public.product_units u on u.id=r.unit_id and u.asset_kind='computer'
where length(btrim(coalesce(r.snapshot->>'brand','')))>0
on conflict (name_norm) do nothing;
insert into public.equipment_models(brand_id,name,device_type,screen_inches,screen_type)
select distinct on (b.id, lower(btrim(regexp_replace(r.snapshot->>'model','\s+',' ','g'))))
  b.id, btrim(regexp_replace(r.snapshot->>'model','\s+',' ','g')),
  coalesce(nullif(r.snapshot->>'deviceType',''), case when r.snapshot->>'screenType'='external' then 'desktop' when r.snapshot->>'screenType' in ('standard','slim','small','special') then 'laptop' end),
  case when jsonb_typeof(r.snapshot->'screenInches')='number' then (r.snapshot->>'screenInches')::numeric end,
  nullif(nullif(r.snapshot->>'screenType',''),'unknown')
from public.workshop_receipts r join public.product_units u on u.id=r.unit_id and u.asset_kind='computer'
join public.equipment_brands b on b.name_norm=lower(btrim(regexp_replace(r.snapshot->>'brand','\s+',' ','g')))
where length(btrim(coalesce(r.snapshot->>'model','')))>0
order by b.id, lower(btrim(regexp_replace(r.snapshot->>'model','\s+',' ','g'))), r.created_at desc
on conflict (brand_id,name_norm) do nothing;

-- Lectura: marcas y modelos activos (el administrador también ve los quitados y lo escrito fuera de la lista).
create or replace function public.erp_equipment_catalog() returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_admin boolean:=public.erp_has_permission('users.manage');
begin
  perform public.erp_assert_permission('inventory.read');
  return jsonb_build_object('isAdmin',v_admin,
    'brands',coalesce((select jsonb_agg(jsonb_build_object('id',b.id,'name',b.name,'active',b.active,
        'models',coalesce((select jsonb_agg(jsonb_build_object('id',m.id,'name',m.name,'active',m.active,'deviceType',m.device_type,'screenInches',m.screen_inches,'screenType',m.screen_type) order by m.name_norm)
          from public.equipment_models m where m.brand_id=b.id and (m.active or v_admin)),'[]')) order by b.name_norm)
      from public.equipment_brands b where b.active or v_admin),'[]'),
    'unlisted',case when v_admin then coalesce((select jsonb_agg(jsonb_build_object('brand',x.brand,'model',x.model,'units',x.n) order by x.n desc, x.brand, x.model) from (
        select min(btrim(r.snapshot->>'brand')) brand, min(btrim(r.snapshot->>'model')) model, count(distinct r.unit_id) n
        from public.workshop_receipts r join public.product_units u on u.id=r.unit_id and u.asset_kind='computer'
        where length(btrim(coalesce(r.snapshot->>'brand','')))>0
          and not exists(select 1 from public.equipment_brands b join public.equipment_models m on m.brand_id=b.id and m.active
            where b.active and b.name_norm=lower(btrim(regexp_replace(r.snapshot->>'brand','\s+',' ','g'))) and m.name_norm=lower(btrim(regexp_replace(coalesce(r.snapshot->>'model',''),'\s+',' ','g'))))
        group by lower(btrim(regexp_replace(r.snapshot->>'brand','\s+',' ','g'))), lower(btrim(regexp_replace(coalesce(r.snapshot->>'model',''),'\s+',' ','g')))) x),'[]') end);
end $$;

-- Cambios: solo el administrador (users.manage). Idempotente por clave; cada cambio queda en el historial.
create or replace function public.erp_equipment_catalog_command(p_action text, p_payload jsonb, p_key uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_actor uuid:=auth.uid(); v_prev public.workshop_operations%rowtype; v_result jsonb; v_b public.equipment_brands%rowtype; v_m public.equipment_models%rowtype;
  v_name text:=btrim(regexp_replace(coalesce(p_payload->>'name',''),'\s+',' ','g')); v_reason text:=nullif(btrim(p_payload->>'reason'),''); v_before jsonb; v_brand uuid;
begin
  perform public.erp_assert_permission('users.manage');
  if p_key is null or p_payload is null or jsonb_typeof(p_payload)<>'object' then raise exception 'catalog_invalid_request'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_key::text,719));
  select * into v_prev from public.workshop_operations where id=p_key;
  if found then
    if v_prev.actor_id<>v_actor or v_prev.action<>'catalog.'||p_action or v_prev.payload<>p_payload then raise exception 'workshop_idempotency_conflict'; end if;
    return v_prev.result;
  end if;
  if p_payload ? 'deviceType' and nullif(p_payload->>'deviceType','') is not null and p_payload->>'deviceType' not in ('laptop','desktop') then raise exception 'catalog_invalid_request'; end if;
  if p_payload ? 'screenType' and nullif(p_payload->>'screenType','') is not null and p_payload->>'screenType' not in ('standard','slim','small','special','external') then raise exception 'catalog_invalid_request'; end if;

  if p_action='brand_add' then
    if length(v_name) not between 1 and 60 then raise exception 'catalog_name_required'; end if;
    select * into v_b from public.equipment_brands where name_norm=lower(v_name);
    if found then
      if v_b.active then raise exception 'catalog_brand_exists'; end if;
      update public.equipment_brands set active=true,updated_by=v_actor,updated_at=now() where id=v_b.id returning * into v_b;
    else
      insert into public.equipment_brands(name,created_by,updated_by) values(v_name,v_actor,v_actor) returning * into v_b;
    end if;
    insert into public.equipment_catalog_events(entity,ref_id,action,after_data,reason,actor_id) values('brand',v_b.id,'add',to_jsonb(v_b),v_reason,v_actor);
    v_result:=jsonb_build_object('id',v_b.id,'name',v_b.name);

  elsif p_action='brand_update' then
    select * into v_b from public.equipment_brands where id=(p_payload->>'id')::uuid for update;
    if not found then raise exception 'catalog_missing'; end if;
    v_before:=to_jsonb(v_b);
    if p_payload ? 'name' then
      if length(v_name) not between 1 and 60 then raise exception 'catalog_name_required'; end if;
      if exists(select 1 from public.equipment_brands where name_norm=lower(v_name) and id<>v_b.id) then raise exception 'catalog_brand_exists'; end if;
    end if;
    update public.equipment_brands set name=case when p_payload ? 'name' then v_name else name end,active=coalesce((p_payload->>'active')::boolean,active),updated_by=v_actor,updated_at=now()
    where id=v_b.id returning * into v_b;
    insert into public.equipment_catalog_events(entity,ref_id,action,before_data,after_data,reason,actor_id) values('brand',v_b.id,'update',v_before,to_jsonb(v_b),v_reason,v_actor);
    v_result:=jsonb_build_object('id',v_b.id,'name',v_b.name,'active',v_b.active);

  elsif p_action='model_add' then
    if length(v_name) not between 1 and 100 then raise exception 'catalog_name_required'; end if;
    v_brand:=nullif(p_payload->>'brandId','')::uuid;
    if v_brand is null or not exists(select 1 from public.equipment_brands where id=v_brand and active) then raise exception 'catalog_brand_missing'; end if;
    select * into v_m from public.equipment_models where brand_id=v_brand and name_norm=lower(v_name);
    if found and v_m.active then raise exception 'catalog_model_exists'; end if;
    if found then
      update public.equipment_models set active=true,device_type=coalesce(nullif(p_payload->>'deviceType',''),device_type),screen_inches=coalesce(nullif(p_payload->>'screenInches','')::numeric,screen_inches),
        screen_type=coalesce(nullif(p_payload->>'screenType',''),screen_type),updated_by=v_actor,updated_at=now() where id=v_m.id returning * into v_m;
    else
      insert into public.equipment_models(brand_id,name,device_type,screen_inches,screen_type,created_by,updated_by)
      values(v_brand,v_name,nullif(p_payload->>'deviceType',''),nullif(p_payload->>'screenInches','')::numeric,nullif(p_payload->>'screenType',''),v_actor,v_actor) returning * into v_m;
    end if;
    insert into public.equipment_catalog_events(entity,ref_id,action,after_data,reason,actor_id) values('model',v_m.id,'add',to_jsonb(v_m),v_reason,v_actor);
    v_result:=jsonb_build_object('id',v_m.id,'name',v_m.name);

  elsif p_action='model_update' then
    select * into v_m from public.equipment_models where id=(p_payload->>'id')::uuid for update;
    if not found then raise exception 'catalog_missing'; end if;
    v_before:=to_jsonb(v_m);
    if p_payload ? 'name' then
      if length(v_name) not between 1 and 100 then raise exception 'catalog_name_required'; end if;
      if exists(select 1 from public.equipment_models where brand_id=v_m.brand_id and name_norm=lower(v_name) and id<>v_m.id) then raise exception 'catalog_model_exists'; end if;
    end if;
    update public.equipment_models set name=case when p_payload ? 'name' then v_name else name end,
      device_type=case when p_payload ? 'deviceType' then nullif(p_payload->>'deviceType','') else device_type end,
      screen_inches=case when p_payload ? 'screenInches' then nullif(p_payload->>'screenInches','')::numeric else screen_inches end,
      screen_type=case when p_payload ? 'screenType' then nullif(p_payload->>'screenType','') else screen_type end,
      active=coalesce((p_payload->>'active')::boolean,active),updated_by=v_actor,updated_at=now()
    where id=v_m.id returning * into v_m;
    insert into public.equipment_catalog_events(entity,ref_id,action,before_data,after_data,reason,actor_id) values('model',v_m.id,'update',v_before,to_jsonb(v_m),v_reason,v_actor);
    v_result:=jsonb_build_object('id',v_m.id,'name',v_m.name,'active',v_m.active);
  else
    raise exception 'catalog_invalid_request';
  end if;
  insert into public.workshop_operations(id,actor_id,action,payload,result) values(p_key,v_actor,'catalog.'||p_action,p_payload,v_result);
  return v_result;
end $$;

-- Los modelos de la lista también se sugieren en «Para qué equipo» de los repuestos.
create or replace function public.erp_known_models() returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  perform public.erp_assert_permission('inventory.read');
  return coalesce((select jsonb_agg(m order by m) from (
    select distinct on (public.erp_model_norm(x)) btrim(regexp_replace(x,'\s+',' ','g')) m
    from (select concat_ws(' ',nullif(btrim(r.snapshot->>'brand'),''),nullif(btrim(r.snapshot->>'model'),'')) x
          from public.workshop_receipts r join public.product_units u on u.id=r.unit_id where u.asset_kind='computer'
          union all
          select b.name||' '||m.name from public.equipment_models m join public.equipment_brands b on b.id=m.brand_id where m.active and b.active) s
    where x<>'' order by public.erp_model_norm(x), x) d),'[]');
end $$;

do $$ declare f text; begin
  foreach f in array array['erp_equipment_catalog()','erp_equipment_catalog_command(text,jsonb,uuid)','erp_known_models()'] loop
    execute format('revoke all on function public.%s from public,anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

commit;
