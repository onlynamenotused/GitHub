-- PM kit part search also covers the Warehousing parts list (po_parts), e.g. ML015-Z-K1-1 which isn't on the Mimaki price list.
-- A Warehousing part shows only when its code isn't already in part_prices; its sell price is the kit price, cost as cost.
CREATE OR REPLACE FUNCTION public.kit_part_search(q text, models text[] DEFAULT '{}'::text[], lim integer DEFAULT 40)
 RETURNS SETOF part_prices LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  with m as (select coalesce(array_agg(public.kit_norm(x)) filter (where public.kit_norm(x) <> ''), '{}') ms from unnest(coalesce(models,'{}')) x),
  s as (select coalesce(trim(q),'') t, coalesce(array_remove(regexp_split_to_array(lower(coalesce(trim(q),'')), '\s+'), ''), '{}') w),
  allp as (
    select p.brand, p.pn, p.name, p.models, p.cost, p.rrp, p.source, p.updated_at from public.part_prices p
    union all
    select w.brand, w.code, w.descr, coalesce(w.models,'{}'), w.cost, nullif(w.sell,0), 'Warehousing', w.updated_at from public.po_parts w
     where not exists (select 1 from public.part_prices p where upper(p.pn) = upper(w.code)))
  select p.brand, p.pn, p.name, p.models, p.cost, p.rrp, p.source, p.updated_at from allp p, m, s
   where public.is_staff()
     and (s.t = '' or not exists (select 1 from unnest(s.w) x where lower(p.pn || ' ' || coalesce(p.name,'')) not like '%' || x || '%'))
     and (s.t <> '' or exists (select 1 from unnest(p.models) pm, unnest(m.ms) km where public.kit_norm(pm) like '%' || km || '%' or km like '%' || public.kit_norm(pm) || '%'))
   order by
     case when s.t = '' then 0 when lower(p.pn) = lower(s.t) then 0 when lower(p.pn) like lower(s.t) || '%' then 1
          when lower(p.pn) like '%' || lower(s.t) || '%' then 2 when lower(coalesce(p.name,'')) like lower(s.t) || '%' then 3 else 4 end,
     (exists (select 1 from unnest(p.models) pm, unnest(m.ms) km where public.kit_norm(pm) like '%' || km || '%' or km like '%' || public.kit_norm(pm) || '%')) desc, p.pn
   limit greatest(1, least(coalesce(lim,40), 200))
$function$;
