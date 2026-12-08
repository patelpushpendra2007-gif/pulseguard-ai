-- Let review_responder_application() run from the Supabase SQL Editor.
--
-- The SQL Editor connects directly to Postgres without a user JWT, so auth.uid()
-- and get_my_role() are null and the admin check in 20261208000000 always failed.
-- A request with no JWT role can only come from a direct database connection
-- (anon and authenticated API calls always carry one), so treat it as trusted.

create or replace function public.review_responder_application(target_user uuid, approve boolean)
returns public.profiles
language plpgsql
security definer
set search_path = public
as $$
declare
  result public.profiles;
begin
  if auth.role() is not null
    and auth.role() <> 'service_role'
    and public.get_my_role() is distinct from 'admin' then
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
