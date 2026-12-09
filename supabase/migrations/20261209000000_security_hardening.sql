-- Security and integrity hardening (2026-12-09 audit).
--
-- 1. Function hygiene flagged by the Supabase advisors.
-- 2. Citizens could write any UUID into incidents.responder_id and so unlock that user's
--    whole profile row through profiles_select_policy. Responder fields are now set only by
--    the responder claiming the incident (or by dispatch staff).
-- 3. incidents.email_notified is set only by the server, so the notify endpoint cannot be
--    replayed as an email relay.
-- 4. Demo ("demo:%") alerts can no longer be inserted directly with the public anon key,
--    and alert/dispatch updates by anyone but dispatch staff may change status only.
-- 5. safeword_hash is readable only by the profile owner.
-- 6. Status CHECK constraints and an idempotency key for offline-queued SOS inserts.

-- ---------------------------------------------------------------------------
-- 1. Function hygiene
-- ---------------------------------------------------------------------------
alter function public.set_updated_at() set search_path = public;
alter function public.prevent_profile_role_escalation() set search_path = public;

-- Only meant to run as the auth.users insert trigger; triggers do not need EXECUTE.
revoke execute on function public.handle_new_auth_user() from public, anon, authenticated;

create index if not exists idx_hardware_nodes_owner_id on public.hardware_nodes (owner_id);
create index if not exists idx_incidents_hardware_node_id on public.incidents (hardware_node_id);

-- ---------------------------------------------------------------------------
-- 2 + 3. Incident write guard
-- ---------------------------------------------------------------------------
alter table public.incidents add column if not exists client_ref text;
create unique index if not exists idx_incidents_client_ref on public.incidents (client_ref);

create or replace function public.guard_incident_write()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  my_role text;
  me record;
begin
  -- Service role, SQL Editor and server routes are trusted; anon has no incident access.
  if auth.role() is distinct from 'authenticated' then
    return new;
  end if;
  my_role := public.get_my_role();
  if my_role in ('dispatcher', 'admin') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.responder_id is not null
      or new.responder_name is not null
      or new.responder_tier is not null
      or new.responder_credential_id is not null
      or new.responder_lat is not null
      or new.responder_lng is not null
      or new.accepted_at is not null
      or new.email_notified then
      raise exception 'Responder assignment and notification fields are set by the dispatch system.';
    end if;
    return new;
  end if;

  if new.email_notified is distinct from old.email_notified then
    raise exception 'email_notified is set by the server.';
  end if;
  if new.victim_id is distinct from old.victim_id then
    raise exception 'The victim of an incident cannot be changed.';
  end if;

  if new.responder_id is distinct from old.responder_id then
    if not (old.responder_id is null and new.responder_id = auth.uid() and my_role = 'responder') then
      raise exception 'Only a verified responder can claim an unassigned incident, and only for themselves.';
    end if;
    -- Stamp the claim with the responder's own verified identity, not client-supplied text.
    select full_name, responder_tier, nmc_registration_id, bls_certification_id
      into me
      from public.profiles
      where id = auth.uid();
    new.responder_name := me.full_name;
    new.responder_tier := me.responder_tier;
    new.responder_credential_id := case me.responder_tier
      when 'TIER_A_NMC' then me.nmc_registration_id
      when 'TIER_B_BLS' then me.bls_certification_id
    end;
  elsif new.responder_name is distinct from old.responder_name
    or new.responder_tier is distinct from old.responder_tier
    or new.responder_credential_id is distinct from old.responder_credential_id
    or new.accepted_at is distinct from old.accepted_at then
    raise exception 'Responder identity on an incident cannot be edited.';
  elsif auth.uid() is distinct from old.responder_id
    and (new.responder_lat is distinct from old.responder_lat
      or new.responder_lng is distinct from old.responder_lng
      or new.responder_updated_at is distinct from old.responder_updated_at) then
    raise exception 'Only the assigned responder can update the responder location.';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_incidents_guard_write on public.incidents;
create trigger trg_incidents_guard_write
  before insert or update on public.incidents
  for each row execute function public.guard_incident_write();

-- ---------------------------------------------------------------------------
-- 4. Alerts and dispatches
-- ---------------------------------------------------------------------------
-- Demo alerts are created by /api/alerts/trigger with the service role; nobody needs to
-- insert them through the public API.
drop policy if exists "alerts_insert_own_or_demo" on public.alerts;
create policy "alerts_insert_own"
  on public.alerts
  for insert
  to authenticated
  with check (citizen_id = (select auth.uid())::text);

drop policy if exists "dispatches_insert_related_or_demo" on public.alert_dispatches;
create policy "dispatches_insert_own_alert_or_staff"
  on public.alert_dispatches
  for insert
  to authenticated
  with check (
    exists (
      select 1 from public.alerts a
      where a.id = alert_dispatches.alert_id
        and a.citizen_id = (select auth.uid())::text
    )
    or public.get_my_role() in ('dispatcher', 'admin')
  );

revoke insert on public.alerts, public.alert_dispatches from anon;

-- Demo rows never carry real medical data.
update public.alerts set medical_profile = '{}'::jsonb
where citizen_id like 'demo:%' and medical_profile is distinct from '{}'::jsonb;

create or replace function public.guard_alert_update()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') not in ('anon', 'authenticated') then
    return new;
  end if;
  if auth.role() = 'authenticated' and public.get_my_role() in ('dispatcher', 'admin') then
    return new;
  end if;
  if (to_jsonb(new) - 'status') is distinct from (to_jsonb(old) - 'status') then
    raise exception 'Only the status of an alert can be changed.';
  end if;
  if old.status in ('resolved', 'cancelled') and new.status is distinct from old.status then
    raise exception 'This alert is already %.', old.status;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_alerts_guard_update on public.alerts;
create trigger trg_alerts_guard_update
  before update on public.alerts
  for each row execute function public.guard_alert_update();

create or replace function public.guard_dispatch_update()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') not in ('anon', 'authenticated') then
    return new;
  end if;
  if auth.role() = 'authenticated' and public.get_my_role() in ('dispatcher', 'admin') then
    return new;
  end if;
  if (to_jsonb(new) - 'status' - 'responded_at') is distinct from (to_jsonb(old) - 'status' - 'responded_at') then
    raise exception 'Only the status of a dispatch can be changed.';
  end if;
  if old.status in ('resolved', 'cancelled') and new.status is distinct from old.status then
    raise exception 'This dispatch is already %.', old.status;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_alert_dispatches_guard_update on public.alert_dispatches;
create trigger trg_alert_dispatches_guard_update
  before update on public.alert_dispatches
  for each row execute function public.guard_dispatch_update();

-- ---------------------------------------------------------------------------
-- 5. safeword_hash is readable only by its owner
-- ---------------------------------------------------------------------------
-- Responders and dispatch staff may read a victim's profile, but never the safeword hash
-- (it is an unsalted SHA-256 of a short phrase). Column privileges hide it from every
-- API role (see 20261209010000_hide_safeword_hash.sql, applied once the app selects explicit
-- columns); the owner reads it through get_my_safeword_hash().
create or replace function public.get_my_safeword_hash()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select safeword_hash from public.profiles where id = auth.uid();
$$;

revoke execute on function public.get_my_safeword_hash() from public, anon;
grant execute on function public.get_my_safeword_hash() to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Status constraints
-- ---------------------------------------------------------------------------
alter table public.alerts drop constraint if exists alerts_status_check;
alter table public.alerts add constraint alerts_status_check
  check (status in ('active', 'notified', 'accepted', 'en_route', 'resolved', 'cancelled'));

alter table public.alert_dispatches drop constraint if exists alert_dispatches_status_check;
alter table public.alert_dispatches add constraint alert_dispatches_status_check
  check (status in ('notified', 'accepted', 'en_route', 'resolved', 'cancelled'));
