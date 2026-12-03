-- Task 1: Citizen-to-responder 2 km emergency alert dispatch.
create extension if not exists pgcrypto;

create table if not exists public.responders (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  type text not null check (type in ('hospital', 'police', 'ambulance', 'doctor')),
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  phone text,
  is_available boolean not null default true,
  updated_at timestamptz not null default now()
);

create index if not exists idx_responders_available_location
  on public.responders (is_available, lat, lng);

create table if not exists public.alerts (
  id uuid primary key default gen_random_uuid(),
  citizen_id text not null,
  citizen_name text not null,
  emergency_type text not null,
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  radius_km double precision not null default 2.0 check (radius_km > 0 and radius_km <= 50),
  status text not null default 'active',
  medical_profile jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_alerts_citizen_created
  on public.alerts (citizen_id, created_at desc);
create index if not exists idx_alerts_status_created
  on public.alerts (status, created_at desc);

create table if not exists public.alert_dispatches (
  id uuid primary key default gen_random_uuid(),
  alert_id uuid not null references public.alerts(id) on delete cascade,
  responder_id uuid not null references public.responders(id) on delete cascade,
  distance_km double precision not null check (distance_km >= 0),
  status text not null default 'notified',
  notified_at timestamptz not null default now(),
  responded_at timestamptz,
  unique (alert_id, responder_id)
);

create index if not exists idx_alert_dispatches_responder_status
  on public.alert_dispatches (responder_id, status, notified_at desc);
create index if not exists idx_alert_dispatches_alert
  on public.alert_dispatches (alert_id);

alter table public.responders enable row level security;
alter table public.alerts enable row level security;
alter table public.alert_dispatches enable row level security;

drop policy if exists "responders_read_available" on public.responders;
create policy "responders_read_available"
  on public.responders for select to anon, authenticated
  using (is_available or auth.role() = 'authenticated');

drop policy if exists "alerts_read_own_or_responder_or_demo" on public.alerts;
create policy "alerts_read_own_or_responder_or_demo"
  on public.alerts for select to anon, authenticated
  using (
    (auth.role() in ('anon', 'authenticated') and citizen_id like 'demo:%')
    or citizen_id = auth.uid()::text
    or exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.role in ('responder', 'dispatcher', 'admin')
    )
  );

drop policy if exists "alerts_insert_own_or_demo" on public.alerts;
create policy "alerts_insert_own_or_demo"
  on public.alerts for insert to anon, authenticated
  with check (
    (auth.role() in ('anon', 'authenticated') and citizen_id like 'demo:%')
    or citizen_id = auth.uid()::text
  );

drop policy if exists "alerts_update_own_or_responder_or_demo" on public.alerts;
create policy "alerts_update_own_or_responder_or_demo"
  on public.alerts for update to anon, authenticated
  using (
    (auth.role() in ('anon', 'authenticated') and citizen_id like 'demo:%')
    or citizen_id = auth.uid()::text
    or exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.role in ('responder', 'dispatcher', 'admin')
    )
  )
  with check (
    (auth.role() in ('anon', 'authenticated') and citizen_id like 'demo:%')
    or citizen_id = auth.uid()::text
    or exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.role in ('responder', 'dispatcher', 'admin')
    )
  );

drop policy if exists "dispatches_read_related_or_responder_or_demo" on public.alert_dispatches;
create policy "dispatches_read_related_or_responder_or_demo"
  on public.alert_dispatches for select to anon, authenticated
  using (
    exists (
      select 1 from public.alerts a
      where a.id = alert_dispatches.alert_id
        and (
          (auth.role() in ('anon', 'authenticated') and a.citizen_id like 'demo:%')
          or a.citizen_id = auth.uid()::text
          or exists (
            select 1 from public.profiles p
            where p.id = auth.uid() and p.role in ('responder', 'dispatcher', 'admin')
          )
        )
    )
  );

drop policy if exists "dispatches_insert_related_or_demo" on public.alert_dispatches;
create policy "dispatches_insert_related_or_demo"
  on public.alert_dispatches for insert to anon, authenticated
  with check (
    exists (
      select 1 from public.alerts a
      where a.id = alert_dispatches.alert_id
        and (
          (auth.role() in ('anon', 'authenticated') and a.citizen_id like 'demo:%')
          or a.citizen_id = auth.uid()::text
          or exists (
            select 1 from public.profiles p
            where p.id = auth.uid() and p.role in ('responder', 'dispatcher', 'admin')
          )
        )
    )
  );

drop policy if exists "dispatches_update_related_or_demo" on public.alert_dispatches;
create policy "dispatches_update_related_or_demo"
  on public.alert_dispatches for update to anon, authenticated
  using (
    exists (
      select 1 from public.alerts a
      where a.id = alert_dispatches.alert_id
        and (
          (auth.role() in ('anon', 'authenticated') and a.citizen_id like 'demo:%')
          or a.citizen_id = auth.uid()::text
          or exists (
            select 1 from public.profiles p
            where p.id = auth.uid() and p.role in ('responder', 'dispatcher', 'admin')
          )
        )
    )
  )
  with check (
    exists (
      select 1 from public.alerts a
      where a.id = alert_dispatches.alert_id
        and (
          (auth.role() in ('anon', 'authenticated') and a.citizen_id like 'demo:%')
          or a.citizen_id = auth.uid()::text
          or exists (
            select 1 from public.profiles p
            where p.id = auth.uid() and p.role in ('responder', 'dispatcher', 'admin')
          )
        )
    )
  );

grant select on public.responders to anon, authenticated;
grant select, insert, update on public.alerts to anon, authenticated;
grant select, insert, update on public.alert_dispatches to anon, authenticated;

-- Existing installations created every new profile with the citizen role,
-- ignoring the explicitly selected responder role in auth metadata.
create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  requested_role text;
  requested_tier text;
begin
  requested_role := case
    when new.raw_user_meta_data ->> 'role' = 'responder' then 'responder'
    else 'citizen'
  end;
  requested_tier := case
    when new.raw_user_meta_data ->> 'responder_tier' in ('TIER_A_NMC', 'TIER_B_BLS')
      then new.raw_user_meta_data ->> 'responder_tier'
    else null
  end;

  insert into public.profiles (
    id, email, full_name, role, responder_tier, nmc_registration_id,
    abdm_hpr_id, bls_certification_id, specialty
  )
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'full_name', split_part(coalesce(new.email, 'User'), '@', 1)),
    requested_role,
    case when requested_role = 'responder' then requested_tier else null end,
    case when requested_tier = 'TIER_A_NMC'
      then nullif(new.raw_user_meta_data ->> 'nmc_registration_id', '') else null end,
    case when requested_tier = 'TIER_A_NMC'
      then nullif(new.raw_user_meta_data ->> 'abdm_hpr_id', '') else null end,
    case when requested_tier = 'TIER_B_BLS'
      then nullif(new.raw_user_meta_data ->> 'bls_certification_id', '') else null end,
    case when requested_role = 'responder'
      then nullif(new.raw_user_meta_data ->> 'specialty', '') else null end
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

update public.profiles p
set
  role = 'responder',
  responder_tier = case
    when u.raw_user_meta_data ->> 'responder_tier' in ('TIER_A_NMC', 'TIER_B_BLS')
      then u.raw_user_meta_data ->> 'responder_tier'
    else null
  end,
  nmc_registration_id = case
    when u.raw_user_meta_data ->> 'responder_tier' = 'TIER_A_NMC'
      then nullif(u.raw_user_meta_data ->> 'nmc_registration_id', '')
    else null
  end,
  abdm_hpr_id = case
    when u.raw_user_meta_data ->> 'responder_tier' = 'TIER_A_NMC'
      then nullif(u.raw_user_meta_data ->> 'abdm_hpr_id', '')
    else null
  end,
  bls_certification_id = case
    when u.raw_user_meta_data ->> 'responder_tier' = 'TIER_B_BLS'
      then nullif(u.raw_user_meta_data ->> 'bls_certification_id', '')
    else null
  end,
  specialty = nullif(u.raw_user_meta_data ->> 'specialty', '')
from auth.users u
where p.id = u.id
  and p.role = 'citizen'
  and u.raw_user_meta_data ->> 'role' = 'responder';

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'alerts'
    ) then
      alter publication supabase_realtime add table public.alerts;
    end if;
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'alert_dispatches'
    ) then
      alter publication supabase_realtime add table public.alert_dispatches;
    end if;
  end if;
exception
  when duplicate_object or undefined_object then null;
end;
$$;
