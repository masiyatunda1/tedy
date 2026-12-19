begin;

-- Direct UUID-to-UUID delete policy. The text/uuid mismatch is avoided rather than cast implicitly.
drop policy if exists mw_posts_delete on public.mw_posts;
create policy mw_posts_delete
on public.mw_posts
for delete
to authenticated
using (author_id = auth.uid());

-- Owner-only RPC gives the app one exact uuid signature and avoids ambiguous PostgREST delete filters.
create or replace function public.mw_delete_post(p_post uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end;

  delete from public.mw_posts
  where id = p_post
    and author_id = auth.uid();

  return found;
end;
$$;

revoke all on function public.mw_delete_post(uuid) from public, anon;
grant execute on function public.mw_delete_post(uuid) to authenticated;

-- Hardening for installations where a legacy trigger compared text and uuid dynamically.
create or replace function public.mw_cleanup_post_children()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  child_table text;
  child_type text;
begin
  foreach child_table in array array[
    'mw_signals', 'mw_saves', 'mw_echoes', 'mw_post_files',
    'mw_post_watermarks', 'mw_post_audience', 'mw_post_extras',
    'mw_comment_extras', 'mw_reposts', 'mw_post_notifications',
    'mw_post_views', 'mw_creator_pins'
  ] loop
    if pg_catalog.to_regclass('public.' || child_table) is not null then
      select pg_catalog.format_type(attribute.atttypid, attribute.atttypmod)
      into child_type
      from pg_catalog.pg_attribute attribute
      where attribute.attrelid = ('public.' || child_table)::regclass
        and attribute.attname = 'post_id'
        and attribute.attnum > 0
        and not attribute.attisdropped;

      if child_type is not null then
        if child_type in ('text', 'character varying', 'character') then
          execute 'delete from public.' || child_table || ' where post_id = $1::text' using old.id;
        elsif child_type = 'uuid' then
          execute 'delete from public.' || child_table || ' where post_id = $1::uuid' using old.id;
        else
          execute 'delete from public.' || child_table || ' where post_id::text = $1::text' using old.id;
        end if;
      end if;
    end if;
  end loop;
  return old;
end;
$$;

revoke all on function public.mw_cleanup_post_children() from public, anon, authenticated;
drop trigger if exists mw_posts_cleanup_children on public.mw_posts;
create trigger mw_posts_cleanup_children
before delete on public.mw_posts
for each row execute function public.mw_cleanup_post_children();

commit;
notify pgrst, 'reload schema';
