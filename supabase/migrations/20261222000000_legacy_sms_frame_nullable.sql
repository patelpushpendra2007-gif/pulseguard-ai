-- 20261203000000 renames sms_frame_52b_b64 to sms_frame_64b_b64 only when the new column does
-- not exist yet. A database that already had both kept the old column as NOT NULL, and since
-- the app no longer writes it, every signed-in SOS failed to save its incident:
--   null value in column "sms_frame_52b_b64" of relation "incidents"
-- Keep any old data, but stop requiring the column.
do $$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'incidents'
      and column_name = 'sms_frame_52b_b64'
  ) then
    alter table public.incidents alter column sms_frame_52b_b64 drop not null;
  end if;
end
$$;
