begin;

do $$
begin
  if not exists (
    select 1
    from pg_index as index_info
    join pg_attribute as follower_column
      on follower_column.attrelid = index_info.indrelid
      and follower_column.attname = 'follower_id'
      and not follower_column.attisdropped
    join pg_attribute as following_column
      on following_column.attrelid = index_info.indrelid
      and following_column.attname = 'following_id'
      and not following_column.attisdropped
    where index_info.indrelid = 'public.mw_follows'::regclass
      and index_info.indisunique
      and index_info.indisvalid
      and index_info.indpred is null
      and index_info.indnkeyatts = 2
      and (
        (index_info.indkey[0] = follower_column.attnum and index_info.indkey[1] = following_column.attnum)
        or (index_info.indkey[0] = following_column.attnum and index_info.indkey[1] = follower_column.attnum)
      )
  ) then
    create unique index mw_follows_pair_upsert_key on public.mw_follows (follower_id, following_id);
  end if;

  if not exists (
    select 1
    from pg_index as index_info
    join pg_attribute as column_info
      on column_info.attrelid = index_info.indrelid
      and column_info.attname = 'id'
      and not column_info.attisdropped
    where index_info.indrelid = 'public.mw_profiles'::regclass
      and index_info.indisunique
      and index_info.indisvalid
      and index_info.indpred is null
      and index_info.indnkeyatts = 1
      and index_info.indkey[0] = column_info.attnum
  ) then
    create unique index mw_profiles_id_upsert_key on public.mw_profiles (id);
  end if;
end
$$;

notify pgrst, 'reload schema';
commit;
