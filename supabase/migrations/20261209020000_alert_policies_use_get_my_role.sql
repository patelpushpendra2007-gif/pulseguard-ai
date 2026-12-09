-- The alerts / alert_dispatches policies looked up the caller's role by reading
-- public.profiles directly. Policies run with the caller's privileges, so once anon lost
-- SELECT on profiles (20261209010000_hide_safeword_hash.sql) every anon read of demo alerts
-- failed with "permission denied for table profiles". Use the SECURITY DEFINER helper
-- get_my_role() instead, which also avoids a per-row profiles lookup.

drop policy if exists "alerts_read_own_or_responder_or_demo" on public.alerts;
create policy "alerts_read_own_or_responder_or_demo"
  on public.alerts
  for select
  to anon, authenticated
  using (
    citizen_id like 'demo:%'
    or citizen_id = (select auth.uid())::text
    or (select public.get_my_role()) in ('responder', 'dispatcher', 'admin')
  );

drop policy if exists "alerts_update_own_or_responder_or_demo" on public.alerts;
create policy "alerts_update_own_or_responder_or_demo"
  on public.alerts
  for update
  to anon, authenticated
  using (
    citizen_id like 'demo:%'
    or citizen_id = (select auth.uid())::text
    or (select public.get_my_role()) in ('responder', 'dispatcher', 'admin')
  )
  with check (
    citizen_id like 'demo:%'
    or citizen_id = (select auth.uid())::text
    or (select public.get_my_role()) in ('responder', 'dispatcher', 'admin')
  );

drop policy if exists "dispatches_read_related_or_responder_or_demo" on public.alert_dispatches;
create policy "dispatches_read_related_or_responder_or_demo"
  on public.alert_dispatches
  for select
  to anon, authenticated
  using (
    (select public.get_my_role()) in ('responder', 'dispatcher', 'admin')
    or exists (
      select 1 from public.alerts a
      where a.id = alert_dispatches.alert_id
        and (a.citizen_id like 'demo:%' or a.citizen_id = (select auth.uid())::text)
    )
  );

drop policy if exists "dispatches_update_related_or_demo" on public.alert_dispatches;
create policy "dispatches_update_related_or_demo"
  on public.alert_dispatches
  for update
  to anon, authenticated
  using (
    (select public.get_my_role()) in ('responder', 'dispatcher', 'admin')
    or exists (
      select 1 from public.alerts a
      where a.id = alert_dispatches.alert_id
        and (a.citizen_id like 'demo:%' or a.citizen_id = (select auth.uid())::text)
    )
  )
  with check (
    (select public.get_my_role()) in ('responder', 'dispatcher', 'admin')
    or exists (
      select 1 from public.alerts a
      where a.id = alert_dispatches.alert_id
        and (a.citizen_id like 'demo:%' or a.citizen_id = (select auth.uid())::text)
    )
  );
