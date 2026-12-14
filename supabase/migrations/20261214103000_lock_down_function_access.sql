-- Security tidy-up (14 Dec 2026): stop visitors who aren't signed in from calling functions they never need,
-- and pin search_path on the nine functions the Supabase linter flagged.
-- Still callable without signing in (public pages need them): vector_signup, count_view, bridge_key_ok,
-- catalogue_kits, email_signin_meta, and the permission helpers used inside RLS policies / views.

-- 1. Trigger functions: never called directly (Postgres doesn't check EXECUTE when a trigger fires).
do $$
declare f text;
begin
  foreach f in array array[
    'public.auth_user_name_meta()', 'public.email_theme_new_login()', 'public.machines_relink_files()',
    'public.po_orders_draft_only_delete()', 'public.portal_access_name_sync()', 'public.portal_access_provision()',
    'public.service_kits_price()', 'public.touch_updated_at()', 'public.warranty_returns_from_request()',
    'public.rls_auto_enable()'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- 2. Signed-in only: revoke from visitors, keep for signed-in users and the system.
do $$
declare f text;
begin
  foreach f in array array[
    'public.staff_kit_tool(jsonb)', 'public.vendor_return_update(bigint, text, text)', 'public.report_jobs()',
    'public.has_flute_access()', 'public.has_log_review()', 'public.has_radio_access()', 'public.has_reports_access()',
    'public.has_warranty_returns()', 'public.is_apps_only()', 'public.is_supervisor()', 'public.is_vector_lead()',
    'public.supervises_machine(text)', 'public.my_catalogue_brands()', 'public.my_kb_only()',
    'public.kit_part_search(text, text[], integer)'
  ] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end $$;

-- 3. Internal catalogue jobs: system only.
do $$
declare f text;
begin
  foreach f in array array['fbw.catalogue_parse(text)', 'fbw.catalogue_refresh(boolean)', 'fbw.catalogue_maybe_refresh()'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- 4. Fixed search_path on the nine flagged functions.
alter function public.current_email() set search_path = public, extensions;
alter function public.touch_updated_at() set search_path = public, extensions;
alter function public.norm_serial(text) set search_path = public, extensions;
alter function public.kit_norm(text) set search_path = public, extensions;
alter function public.po_orders_draft_only_delete() set search_path = public, extensions;
alter function public.kit_labour_rate() set search_path = public, extensions;
alter function public.kit_parts_total(jsonb) set search_path = public, extensions;
alter function public.service_kits_price() set search_path = public, extensions;
alter function fbw.sl_clean(text) set search_path = fbw, public, extensions;
