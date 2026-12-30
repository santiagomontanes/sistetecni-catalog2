-- Taller · un solo camino para las piezas de cambio y bloqueo de venta:
-- 1. «Cambiar» una batería, pantalla o teclado en «Verificar las piezas de la recepción» crea la pieza de cambio pendiente.
--    Resolverla por cualquiera de los dos lados (Reparación o «Piezas de cambio») deja resueltos ambos. Al instalar desde
--    «Piezas de cambio», la pieza vieja registrada sale del equipo y queda guardada donde se indique.
-- 2. Una pieza de cambio pendiente impide dejar el equipo disponible, reservarlo o venderlo (igual que un cambio pendiente
--    de la revisión). No detiene el paso 4.
-- 3. «Piezas que faltan» lista sus solicitudes de compra (sin plan).
begin;

alter table public.unit_swap_parts add column if not exists replaces_component_id uuid references public.product_units(id);
alter table public.unit_swap_parts add column if not exists review_target text check (review_target is null or length(review_target)<=200);
alter table public.unit_swap_parts drop constraint if exists unit_swap_parts_source_check;
alter table public.unit_swap_parts add constraint unit_swap_parts_source_check check (source in ('diagnosis','configuration','reception_review'));

-- Bloqueo de venta: cambios pendientes de la revisión + piezas de cambio pendientes.
create or replace function public.erp_workshop_pending_parts(p_unit uuid) returns integer
language sql stable security definer set search_path=public,pg_temp as $$
  select (select count(*)::integer from (select distinct on(target) verdict from public.workshop_part_reviews where unit_id=p_unit order by target,created_at desc,id desc) x where verdict='replace')
       + (select count(*)::integer from public.unit_swap_parts s where s.unit_id=p_unit and s.status='pending'
            and not exists(select 1 from (select distinct on(target) target,verdict from public.workshop_part_reviews where unit_id=p_unit order by target,created_at desc,id desc) r where r.target=s.review_target and r.verdict='replace'));
$$;
revoke all on function public.erp_workshop_pending_parts(uuid) from public,anon,authenticated;

-- Sincronía revisión de piezas → piezas de cambio.
create or replace function public.erp_part_review_sync_swap() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_actor uuid:=coalesce(new.actor_id,auth.uid()); v_model text; v_sw public.unit_swap_parts%rowtype;
begin
  if new.kind not in ('battery','screen','keyboard') then return new; end if;
  if new.verdict='replace' then
    select * into v_sw from public.unit_swap_parts where unit_id=new.unit_id and kind=new.kind and status='pending';
    if found then
      update public.unit_swap_parts set review_target=coalesce(review_target,new.target),replaces_component_id=coalesce(replaces_component_id,new.component_id) where id=v_sw.id;
    elsif v_actor is not null and exists(select 1 from public.product_units where id=new.unit_id and status not in ('sold','retired')) then
      v_model:=btrim(regexp_replace(concat_ws(' ',public.erp_unit_profile(new.unit_id)->>'brand',public.erp_unit_profile(new.unit_id)->>'model'),'\s+',' ','g'));
      insert into public.unit_swap_parts(unit_id,kind,for_model,note,source,created_by,replaces_component_id,review_target)
      values(new.unit_id,new.kind,left(case when length(v_model)>=2 then v_model else 'Modelo sin registrar' end,120),left(new.note,500),'reception_review',v_actor,new.component_id,new.target);
    end if;
  elsif new.verdict in ('confirmed','corrected') then
    update public.unit_swap_parts set status='cancelled',resolved_by=v_actor,resolved_at=now(),resolve_note='La revisión de la pieza ya no pide cambio'
    where unit_id=new.unit_id and review_target=new.target and status='pending';
  elsif new.verdict='replaced' then
    if new.replacement_id is not null then
      update public.unit_swap_parts set status='installed',component_id=new.replacement_id,resolved_by=v_actor,resolved_at=now(),resolve_note='Resuelta en Reparación'
      where unit_id=new.unit_id and review_target=new.target and status='pending';
    else
      update public.unit_swap_parts set status='cancelled',resolved_by=v_actor,resolved_at=now(),resolve_note='Resuelta en Reparación'
      where unit_id=new.unit_id and review_target=new.target and status='pending';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.erp_part_review_sync_swap() from public,anon,authenticated;
drop trigger if exists workshop_part_reviews_sync_swap on public.workshop_part_reviews;
create trigger workshop_part_reviews_sync_swap after insert on public.workshop_part_reviews for each row execute function public.erp_part_review_sync_swap();

-- Cambios ya anotados en la revisión (antes de este cambio) para batería, pantalla y teclado: pasan a piezas de cambio.
insert into public.unit_swap_parts(unit_id,kind,for_model,note,source,created_by,replaces_component_id,review_target)
select r.unit_id,r.kind,
  left(coalesce(nullif(btrim(regexp_replace(concat_ws(' ',public.erp_unit_profile(r.unit_id)->>'brand',public.erp_unit_profile(r.unit_id)->>'model'),'\s+',' ','g')),''),'Modelo sin registrar'),120),
  left(r.note,500),'reception_review',r.actor_id,r.component_id,r.target
from (select distinct on(unit_id,target) * from public.workshop_part_reviews order by unit_id,target,created_at desc,id desc) r
join public.product_units u on u.id=r.unit_id and u.status not in ('sold','retired')
where r.verdict='replace' and r.kind in ('battery','screen','keyboard') and r.actor_id is not null
  and not exists(select 1 from public.unit_swap_parts s where s.unit_id=r.unit_id and s.kind=r.kind and s.status='pending')
  and r.created_at=(select max(x.created_at) from public.workshop_part_reviews x where x.unit_id=r.unit_id and x.kind=r.kind and x.verdict='replace');

create or replace function public.erp_fase2_alerts(p_unit uuid) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
  select jsonb_build_object(
    'openFaults',(select count(*) from public.workshop_faults where unit_id=p_unit and status<>'solved'),
    'criticalFaults',(select count(*) from public.workshop_faults where unit_id=p_unit and status<>'solved' and (severity='critical' or blocking)),
    'faults',coalesce((select jsonb_agg(jsonb_build_object('id',id,'description',description,'status',status,'severity',severity) order by created_at desc) from (select * from public.workshop_faults where unit_id=p_unit and status<>'solved' order by created_at desc limit 5) f),'[]'),
    'toolsInstalled',(select count(*) from public.workshop_temp_changes where unit_id=p_unit and closed_at is null and change_kind='tool_installed'),
    'ownRemoved',(select count(*) from public.workshop_temp_changes where unit_id=p_unit and closed_at is null and change_kind='own_removed'),
    'swapParts',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'kind',s.kind,'forModel',s.for_model,'note',s.note,'source',s.source,'createdAt',s.created_at,'replacesCode',(select unit_code from public.product_units c where c.id=s.replaces_component_id and c.installed_in_unit_id=s.unit_id),
        'by',(select coalesce(p.display_name,p.email) from public.profiles p where p.id=s.created_by)) order by s.created_at) from public.unit_swap_parts s where s.unit_id=p_unit and s.status='pending'),'[]'));
$$;

create or replace function public.erp_unit_swap_parts(p_unit uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  perform public.erp_assert_permission('inventory.read');
  return coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'kind',s.kind,'forModel',s.for_model,'note',s.note,'source',s.source,'status',s.status,'createdAt',s.created_at,'replacesCode',(select unit_code from public.product_units c where c.id=s.replaces_component_id and (s.status<>'pending' or c.installed_in_unit_id=s.unit_id)),
      'by',(select coalesce(p.display_name,p.email) from public.profiles p where p.id=s.created_by),'station',s.station,
      'resolvedAt',s.resolved_at,'resolvedBy',(select coalesce(p.display_name,p.email) from public.profiles p where p.id=s.resolved_by),'resolveNote',s.resolve_note,
      'componentCode',(select unit_code from public.product_units c where c.id=s.component_id),
      'cost',case when public.erp_has_permission('profitability.view') then (select amount_cop from public.cost_entries e join public.product_units c on c.component_cost_entry_id=e.id where c.id=s.component_id) end)
    order by (s.status<>'pending'), s.created_at desc) from public.unit_swap_parts s where s.unit_id=p_unit),'[]');
end $$;

create or replace function public.erp_swap_command(p_action text, p_payload jsonb, p_key uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_actor uuid:=auth.uid(); v_prev public.workshop_operations%rowtype; v_result jsonb:='{}';
  v_unit public.product_units%rowtype; v_comp public.product_units%rowtype; v_swap public.unit_swap_parts%rowtype;
  v_reason text:=nullif(btrim(p_payload->>'reason'),''); v_note text:=nullif(btrim(p_payload->>'note'),''); v_model text; v_cost uuid; v_id uuid; v_old public.product_units%rowtype; v_old_cost public.cost_entries%rowtype; v_oldloc uuid;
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
      if v_swap.review_target is not null and v_swap.review_target not like 'new:%' then
        insert into public.workshop_part_reviews(unit_id,target,kind,component_id,verdict,note,observed,operation_id,actor_id)
        values(v_unit.id,v_swap.review_target,v_swap.kind,v_swap.replaces_component_id,'confirmed','Ya no se cambia: '||left(v_reason,900),'{}'::jsonb,p_key,v_actor);
      end if;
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
      -- La pieza vieja registrada (de la recepción) sale del equipo y queda guardada donde se indique.
      if v_swap.replaces_component_id is not null then
        select * into v_old from public.product_units where id=v_swap.replaces_component_id for update;
        if found and v_old.installed_in_unit_id=v_unit.id then
          v_oldloc:=nullif(p_payload->>'oldLocationId','')::uuid;
          if v_oldloc is null or not exists(select 1 from public.workshop_locations where id=v_oldloc and active) then raise exception 'swap_old_location_required'; end if;
          if v_old.component_cost_entry_id is not null then
            select * into v_old_cost from public.cost_entries where id=v_old.component_cost_entry_id;
            insert into public.cost_entries(cost_number,entry_kind,category,product_unit_id,description,amount_cop,reference_type,reference_id,reversal_of_id,created_by)
            values('CST-'||lpad(nextval('public.cost_entry_number_seq')::text,6,'0'),'reversal',v_old_cost.category,v_unit.id,'Retiro por pieza de cambio '||v_old.unit_code,-v_old_cost.amount_cop,v_old_cost.reference_type,v_old_cost.reference_id,v_old_cost.id,v_actor);
          end if;
          update public.product_units set installed_in_unit_id=null,location_id=v_oldloc,component_condition=coalesce(nullif(p_payload->>'oldCondition',''),'defective'),component_cost_entry_id=null where id=v_old.id;
          insert into public.inventory_movements(unit_id,product_id,movement_type,from_status,to_status,created_by,reason,metadata)
          values(v_old.id,v_old.product_id,'adjustment',v_old.status,v_old.status,v_actor,'Retirada al instalar la pieza de cambio '||v_comp.unit_code,
            jsonb_build_object('direction','remove','computerId',v_unit.id,'swapId',v_swap.id,'toLocation',v_oldloc,'operationId',p_key));
        end if;
      end if;
      update public.unit_swap_parts set status='installed',component_id=v_comp.id,resolved_by=v_actor,resolved_at=now(),resolve_note=left(coalesce(v_reason,v_note),500) where id=v_swap.id;
      -- Un solo camino: la revisión de piezas de la recepción queda «cambiada» con este repuesto.
      if v_swap.review_target is not null then
        insert into public.workshop_part_reviews(unit_id,target,kind,component_id,verdict,note,observed,replacement_id,operation_id,actor_id)
        values(v_unit.id,v_swap.review_target,v_swap.kind,v_swap.replaces_component_id,'replaced','Instalada desde «Piezas de cambio»','{}'::jsonb,v_comp.id,p_key,v_actor);
      end if;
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
    -- Solicitudes de compra hechas desde «Piezas que faltan» (sin plan).
    'requests',coalesce((select jsonb_agg(jsonb_build_object('id',q.id,'number',q.request_number,'status',q.status,'budget',case when v_fin then q.budget_cop end,'incomplete',q.incomplete_budget,'requestedAt',q.requested_at,
        'lines',(select jsonb_agg(jsonb_build_object('id',l.id,'groupKey',l.group_key,'quantity',l.quantity,'received',l.received_qty,'unitCost',case when v_fin then l.unit_cost_cop end,'source',l.cost_source) order by l.group_key) from public.part_purchase_request_lines l where l.request_id=q.id)) order by q.requested_at desc)
      from public.part_purchase_requests q where q.plan_id is null and (q.status not in ('received','cancelled') or q.requested_at>now()-interval '30 days')),'[]'),
    'capitalRequired',case when v_fin then (select coalesce(sum((g->>'capital')::bigint),0) from jsonb_array_elements(v_groups) g) end,
    'capitalIncomplete',exists(select 1 from jsonb_array_elements(v_groups) g where (g->>'shortageNow')::int>0 and g->>'costSource'='pending_quote'));
end $$;

do $$ declare f text; begin
  foreach f in array array['erp_swap_command(text,jsonb,uuid)','erp_unit_swap_parts(uuid)','erp_auto_needs()'] loop
    execute format('revoke all on function public.%s from public,anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  execute 'revoke all on function public.erp_fase2_alerts(uuid) from public,anon,authenticated';
end $$;

commit;
