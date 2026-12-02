-- FASE 1 · Buscar por número: al escribir solo «98», lista todas las etiquetas vigentes con ese número
-- (computador STU-000098, RAM STUM-0098, disco STUD-0098…) para elegir cuál. Solo lectura. Aditiva.
-- Rollback: drop function public.erp_label_candidates(text).
begin;

create or replace function public.erp_label_candidates(p_number text)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare n text := ltrim(btrim(coalesce(p_number,'')), '0');
begin
  perform public.erp_assert_permission('inventory.read');
  if n !~ '^[0-9]{1,12}$' then raise exception 'label_number_invalid'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('code',x.code,'kind',x.kind,'state',x.state,'unitCode',x.unit_code) order by (x.state='assigned') desc, x.code)
    from (
      select q.code, q.kind, q.state, u.unit_code
      from public.workshop_qr_labels q
      left join public.product_units u on u.id=q.unit_id
      where q.state<>'void'
        and (q.code ~ ('^STU-0*'||n||'$') or q.code ~ ('^STU(D|M|SB|C|B|P|W|BT|R|F|T|O)-0*'||n||'$'))
      order by q.code
      limit 20
    ) x
  ), '[]'::jsonb);
end $$;

revoke all on function public.erp_label_candidates(text) from public, anon;
grant execute on function public.erp_label_candidates(text) to authenticated;

commit;
notify pgrst, 'reload schema';
