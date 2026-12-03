do $$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'incidents'
      and column_name = 'sms_frame_52b_b64'
  ) and not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'incidents'
      and column_name = 'sms_frame_64b_b64'
  ) then
    alter table public.incidents rename column sms_frame_52b_b64 to sms_frame_64b_b64;
  end if;
end
$$;
