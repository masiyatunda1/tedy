begin;

-- Make post ownership comparison UUID-to-UUID. This prevents text = uuid operator errors.
drop policy if exists mw_posts_delete on public.mw_posts;
create policy mw_posts_delete
on public.mw_posts
for delete
to authenticated
using (author_id = (select auth.uid()));

-- Legacy schemas may have child post_id columns stored as text. Cast the filter value
-- to the actual column type instead of allowing PostgreSQL to compare text with uuid.
create or replace function public.mw_cleanup_post_children()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  table_name text;
  column_type text;
begin
  foreach table_name in array array[
    'mw_signals', 'mw_saves', 'mw_echoes', 'mw_post_files',
    'mw_post_watermarks', 'mw_post_audience', 'mw_post_extras',
    'mw_comment_extras', 'mw_reposts', 'mw_post_notifications',
    'mw_post_views', 'mw_creator_pins', 'mw_echoes'
  ] loop
    if pg_catalog.to_regclass('public.' || table_name) is not null
      and pg_catalog.to_regclass('public.' || table_name)::oid is not null
    then
      select pg_catalog.format_type(a.atttypid, a.atttypmod)
      into column_type
      from pg_catalog.pg_attribute a
      where a.attrelid = ('public.' || table_name)::regclass
        and a.attname = 'post_id'
        and a.attnum > 0
        and not a.attisdropped;

      if column_type is not null then
        if column_type in ('text', 'character varying', 'character') then
          execute 'delete from public.' || table_name || ' where post_id = $1::text' using old.id;
        elsif column_type = 'uuid' then
          execute 'delete from public.' || table_name || ' where post_id = $1' using old.id;
        else
          execute 'delete from public.' || table_name
            || ' where post_id::text = $1::text' using old.id;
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
