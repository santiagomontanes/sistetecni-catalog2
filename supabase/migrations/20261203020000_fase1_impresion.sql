-- FASE 1 · Trabajos de impresión de etiquetas: quién generó cada hoja, qué contenía (códigos y líneas) y su estado de impresión
-- (PDF generado → enviado a imprimir → confirmado o fallido). El navegador no puede saber si el papel salió bien: la confirmación
-- es manual. Distinto de los lotes de compra. Aditiva: tabla y funciones nuevas.
-- Rollback: drop function erp_label_print_job_record/mark/list; la tabla puede quedarse.
begin;

create table if not exists public.label_print_jobs (
  id uuid primary key default gen_random_uuid(),
  requested_by uuid not null references public.profiles(id),
  lines jsonb not null check (jsonb_typeof(lines)='array' and octet_length(lines::text)<=20000),
  codes text[] not null check (cardinality(codes) between 1 and 1000),
  sheet jsonb check (sheet is null or (jsonb_typeof(sheet)='object' and octet_length(sheet::text)<=4000)),
  label_count integer not null check (label_count between 1 and 1000),
  reserved integer not null default 0 check (reserved>=0),
  status text not null default 'generated' check (status in('generated','requested','confirmed','failed')),
  pdf_at timestamptz not null default now(),
  requested_at timestamptz, confirmed_at timestamptz, failed_at timestamptz,
  closed_by uuid references public.profiles(id), note text check (note is null or length(note)<=500)
);
create index if not exists label_print_jobs_time on public.label_print_jobs(pdf_at desc);
alter table public.label_print_jobs enable row level security;
revoke all on table public.label_print_jobs from anon, authenticated;

create or replace function public.erp_label_print_job_record(p_lines jsonb, p_codes text[], p_sheet jsonb, p_reserved integer)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_id uuid;
begin
  perform public.erp_assert_permission('inventory.read');
  if exists(select 1 from unnest(p_codes) c where c !~ '^(STU(SB|BT|[DMCBPWRFTO])?-[0-9]{4,}|UBI:[A-Z0-9_-]{1,32})$') then raise exception 'print_job_invalid'; end if;
  insert into public.label_print_jobs(requested_by,lines,codes,sheet,label_count,reserved) values(auth.uid(),coalesce(p_lines,'[]'),p_codes,p_sheet,cardinality(p_codes),coalesce(p_reserved,0)) returning id into v_id;
  return v_id;
end $$;

-- Pasos: requested (se envió a la impresora), confirmed (salió bien), failed (salió mal: se reimprime con los mismos códigos).
create or replace function public.erp_label_print_job_mark(p_id uuid, p_step text, p_note text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare j public.label_print_jobs%rowtype;
begin
  perform public.erp_assert_permission('inventory.read');
  select * into j from public.label_print_jobs where id=p_id for update;
  if not found then raise exception 'print_job_missing'; end if;
  if j.requested_by<>auth.uid() then perform public.erp_assert_permission('users.manage'); end if;
  if p_step='requested' and j.status in('generated','requested') then update public.label_print_jobs set status='requested',requested_at=coalesce(requested_at,now()) where id=p_id;
  elsif p_step='confirmed' and j.status in('generated','requested','failed') then update public.label_print_jobs set status='confirmed',confirmed_at=now(),closed_by=auth.uid(),note=nullif(btrim(p_note),'') where id=p_id;
  elsif p_step='failed' and j.status in('generated','requested') then
    if p_note is null or length(btrim(p_note))<3 then raise exception 'workshop_reason_required'; end if;
    update public.label_print_jobs set status='failed',failed_at=now(),closed_by=auth.uid(),note=btrim(p_note) where id=p_id;
  else raise exception 'print_job_invalid_step'; end if;
  select * into j from public.label_print_jobs where id=p_id;
  return jsonb_build_object('id',j.id,'status',j.status);
end $$;

create or replace function public.erp_label_print_jobs(p_limit integer default 15)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  perform public.erp_assert_permission('inventory.read');
  return coalesce((select jsonb_agg(jsonb_build_object('id',j.id,'status',j.status,'labelCount',j.label_count,'reserved',j.reserved,'lines',j.lines,'first',j.codes[1],'last',j.codes[cardinality(j.codes)],
      'pdfAt',j.pdf_at,'requestedAt',j.requested_at,'confirmedAt',j.confirmed_at,'failedAt',j.failed_at,'note',j.note,'mine',j.requested_by=auth.uid(),
      'by',(select coalesce(p.display_name,p.email) from public.profiles p where p.id=j.requested_by)) order by j.pdf_at desc)
    from (select * from public.label_print_jobs where requested_by=auth.uid() or public.erp_has_permission('users.manage') order by pdf_at desc limit least(greatest(coalesce(p_limit,15),1),50)) j),'[]'::jsonb);
end $$;

do $$ declare f text; begin
  foreach f in array array['erp_label_print_job_record(jsonb,text[],jsonb,integer)','erp_label_print_job_mark(uuid,text,text)','erp_label_print_jobs(integer)'] loop
    execute format('revoke all on function public.%s from public,anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

commit;
notify pgrst, 'reload schema';
