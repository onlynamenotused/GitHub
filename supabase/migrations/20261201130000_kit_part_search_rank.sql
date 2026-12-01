-- PM kit part search: exact part number first, then part numbers starting with the search, then any part number match,
-- then name matches; every word of the search must match. Model-matching parts still come first among equals.
CREATE OR REPLACE FUNCTION public.kit_part_search(q text, models text[] DEFAULT '{}'::text[], lim integer DEFAULT 40)
 RETURNS SETOF part_prices LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  with m as (select coalesce(array_agg(public.kit_norm(x)) filter (where public.kit_norm(x) <> ''), '{}') ms from unnest(coalesce(models,'{}')) x),
  s as (select coalesce(trim(q),'') t, coalesce(array_remove(regexp_split_to_array(lower(coalesce(trim(q),'')), '\s+'), ''), '{}') w)
  select p.* from public.part_prices p, m, s
   where public.is_staff()
     and (s.t = '' or not exists (select 1 from unnest(s.w) x where lower(p.pn || ' ' || coalesce(p.name,'')) not like '%' || x || '%'))
     and (s.t <> '' or exists (select 1 from unnest(p.models) pm, unnest(m.ms) km where public.kit_norm(pm) like '%' || km || '%' or km like '%' || public.kit_norm(pm) || '%'))
   order by
     case when s.t = '' then 0 when lower(p.pn) = lower(s.t) then 0 when lower(p.pn) like lower(s.t) || '%' then 1
          when lower(p.pn) like '%' || lower(s.t) || '%' then 2 when lower(coalesce(p.name,'')) like lower(s.t) || '%' then 3 else 4 end,
     (exists (select 1 from unnest(p.models) pm, unnest(m.ms) km where public.kit_norm(pm) like '%' || km || '%' or km like '%' || public.kit_norm(pm) || '%')) desc, p.pn
   limit greatest(1, least(coalesce(lim,40), 200))
$function$;
