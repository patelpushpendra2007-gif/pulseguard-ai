-- Responder sign-up requires administrator approval.
--
-- The 2 km dispatch migration (20261203010000) granted the 'responder' role straight
-- from sign-up metadata. Responders can read every alert, including citizens' medical
-- profiles and emergency contacts, so anyone who ticked "Responder" on the sign-up
-- form could read that data. This migration restores the intended model:
--   * every new account starts as 'citizen';
--   * a responder application is stored with status 'pending' along with the
--     credentials the applicant entered;
--   * an administrator approves or rejects it with
--     select public.review_responder_application('<user uuid>', true);
--
-- Existing accounts are NOT demoted automatically. Review them with:
--   select id, email, role, responder_tier, nmc_registration_id, bls_certification_id
--   from public.profiles where role = 'responder';
-- and demote any you have not verified:
--   update public.profiles set role = 'citizen', is_available = false where id = '<uuid>';

alter table public.profiles
  add column if not exists responder_application_status text not null default 'none';

alter table public.profiles
  drop constraint if exists profiles_responder_application_status_check;
alter table public.profiles
  add constraint profiles_responder_application_status_check
  check (responder_application_status in ('none', 'pending', 'approved', 'rejected'));

update public.profiles
set responder_application_status = 'approved'
where role = 'responder' and responder_application_status = 'none';

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  applied_as_responder boolean;
  requested_tier text;
begin
  applied_as_responder := new.raw_user_meta_data ->> 'role' = 'responder';
  requested_tier := case
    when applied_as_responder
      and new.raw_user_meta_data ->> 'responder_tier' in ('TIER_A_NMC', 'TIER_B_BLS')
      then new.raw_user_meta_data ->> 'responder_tier'
    else null
  end;

  insert into public.profiles (
    id, email, full_name, role, responder_application_status, responder_tier,
    nmc_registration_id, abdm_hpr_id, bls_certification_id, specialty
  )
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(
      nullif(left(new.raw_user_meta_data ->> 'full_name', 120), ''),
      split_part(coalesce(new.email, 'User'), '@', 1)
    ),
    'citizen',
    case when applied_as_responder then 'pending' else 'none' end,
    requested_tier,
    case when requested_tier = 'TIER_A_NMC'
      then nullif(left(new.raw_user_meta_data ->> 'nmc_registration_id', 64), '') else null end,
    case when requested_tier = 'TIER_A_NMC'
      then nullif(left(new.raw_user_meta_data ->> 'abdm_hpr_id', 64), '') else null end,
    case when requested_tier = 'TIER_B_BLS'
      then nullif(left(new.raw_user_meta_data ->> 'bls_certification_id', 64), '') else null end,
    case when applied_as_responder
      then nullif(left(new.raw_user_meta_data ->> 'specialty', 120), '') else null end
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

-- Users may not approve their own application.
create or replace function public.prevent_profile_role_escalation()
returns trigger
language plpgsql
as $$
begin
  if auth.role() = 'authenticated' and public.get_my_role() is distinct from 'admin' then
    if new.role is distinct from old.role
      or new.responder_application_status is distinct from old.responder_application_status
      or new.responder_tier is distinct from old.responder_tier
      or new.nmc_registration_id is distinct from old.nmc_registration_id
      or new.abdm_hpr_id is distinct from old.abdm_hpr_id
      or new.bls_certification_id is distinct from old.bls_certification_id
      or new.specialty is distinct from old.specialty then
      raise exception 'Role and responder credentials can only be provisioned by an administrator.';
    end if;
    if old.role <> 'responder' and new.is_available then
      raise exception 'Only responder accounts can enable responder availability.';
    end if;
  end if;
  return new;
end;
$$;

-- Administrator review: approve (true) or reject (false) a pending application.
create or replace function public.review_responder_application(target_user uuid, approve boolean)
returns public.profiles
language plpgsql
security definer
set search_path = public
as $$
declare
  result public.profiles;
begin
  if public.get_my_role() is distinct from 'admin' then
    raise exception 'Only administrators can review responder applications.';
  end if;

  update public.profiles
  set
    role = case when approve then 'responder' else role end,
    responder_application_status = case when approve then 'approved' else 'rejected' end,
    is_available = case when approve then is_available else false end
  where id = target_user
    and responder_application_status = 'pending'
  returning * into result;

  if result.id is null then
    raise exception 'No pending responder application for this user.';
  end if;
  return result;
end;
$$;

revoke all on function public.review_responder_application(uuid, boolean) from public, anon;
grant execute on function public.review_responder_application(uuid, boolean) to authenticated;
