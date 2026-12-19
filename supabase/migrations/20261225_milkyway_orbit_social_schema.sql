-- Repair the Orbit comments, likes and saved-post tables used by the web and API clients.
begin;

create extension if not exists pgcrypto;

create table if not exists public.mw_echoes (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.mw_posts(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  author_name text not null default 'MilkyWay',
  body text not null default '',
  created_at timestamptz not null default now()
);
alter table public.mw_echoes add column if not exists id uuid default gen_random_uuid();
alter table public.mw_echoes add column if not exists post_id uuid references public.mw_posts(id) on delete cascade;
alter table public.mw_echoes add column if not exists user_id uuid default auth.uid() references auth.users(id) on delete cascade;
alter table public.mw_echoes add column if not exists author_name text not null default 'MilkyWay';
alter table public.mw_echoes add column if not exists body text not null default '';
alter table public.mw_echoes add column if not exists created_at timestamptz not null default now();
update public.mw_echoes set id = gen_random_uuid() where id is null;
with duplicates as (
  select ctid, row_number() over (partition by id order by created_at nulls last, ctid) as duplicate_number
  from public.mw_echoes
  where id is not null
)
update public.mw_echoes as echo
set id = gen_random_uuid()
from duplicates
where echo.ctid = duplicates.ctid and duplicates.duplicate_number > 1;
alter table public.mw_echoes alter column id set default gen_random_uuid();
alter table public.mw_echoes alter column id set not null;
create unique index if not exists mw_echoes_id_key on public.mw_echoes (id);
create index if not exists mw_echoes_post_created_idx on public.mw_echoes (post_id, created_at desc);

create table if not exists public.mw_signals (
  post_id uuid not null references public.mw_posts(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind text not null default 'light',
  created_at timestamptz not null default now()
);
alter table public.mw_signals add column if not exists post_id uuid references public.mw_posts(id) on delete cascade;
alter table public.mw_signals add column if not exists user_id uuid default auth.uid() references auth.users(id) on delete cascade;
alter table public.mw_signals add column if not exists kind text not null default 'light';
alter table public.mw_signals add column if not exists created_at timestamptz not null default now();
delete from public.mw_signals as older
using public.mw_signals as newer
where older.ctid < newer.ctid
  and older.post_id = newer.post_id
  and older.user_id = newer.user_id
  and older.kind = newer.kind;
create unique index if not exists mw_signals_post_user_kind_key on public.mw_signals (post_id, user_id, kind);
create index if not exists mw_signals_post_kind_idx on public.mw_signals (post_id, kind);

create table if not exists public.mw_saves (
  post_id uuid not null references public.mw_posts(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.mw_saves add column if not exists post_id uuid references public.mw_posts(id) on delete cascade;
alter table public.mw_saves add column if not exists user_id uuid default auth.uid() references auth.users(id) on delete cascade;
alter table public.mw_saves add column if not exists created_at timestamptz not null default now();
delete from public.mw_saves as older
using public.mw_saves as newer
where older.ctid < newer.ctid
  and older.post_id = newer.post_id
  and older.user_id = newer.user_id;
create unique index if not exists mw_saves_post_user_key on public.mw_saves (post_id, user_id);
create index if not exists mw_saves_user_idx on public.mw_saves (user_id, created_at desc);

do $$
declare existing_policy record;
begin
  for existing_policy in
    select tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename in ('mw_echoes', 'mw_signals', 'mw_saves')
  loop
    execute format('drop policy if exists %I on public.%I', existing_policy.policyname, existing_policy.tablename);
  end loop;
end
$$;

alter table public.mw_echoes enable row level security;
create policy mw_echoes_select_visible on public.mw_echoes
  for select to anon, authenticated
  using (exists (select 1 from public.mw_posts p where p.id = mw_echoes.post_id));
create policy mw_echoes_insert_own on public.mw_echoes
  for insert to authenticated
  with check (
    user_id::text = (select auth.uid())::text
    and exists (select 1 from public.mw_posts p where p.id = mw_echoes.post_id)
  );
grant select on public.mw_echoes to anon, authenticated;
grant insert on public.mw_echoes to authenticated;

alter table public.mw_signals enable row level security;
create policy mw_signals_select_visible on public.mw_signals
  for select to anon, authenticated
  using (exists (select 1 from public.mw_posts p where p.id = mw_signals.post_id));
create policy mw_signals_insert_own on public.mw_signals
  for insert to authenticated
  with check (
    user_id::text = (select auth.uid())::text
    and exists (select 1 from public.mw_posts p where p.id = mw_signals.post_id)
  );
create policy mw_signals_delete_own on public.mw_signals
  for delete to authenticated
  using (user_id::text = (select auth.uid())::text);
grant select on public.mw_signals to anon, authenticated;
grant insert, delete on public.mw_signals to authenticated;

alter table public.mw_saves enable row level security;
create policy mw_saves_select_own on public.mw_saves
  for select to authenticated using (user_id::text = (select auth.uid())::text);
create policy mw_saves_insert_own on public.mw_saves
  for insert to authenticated with check (user_id::text = (select auth.uid())::text);
create policy mw_saves_update_own on public.mw_saves
  for update to authenticated
  using (user_id::text = (select auth.uid())::text)
  with check (user_id::text = (select auth.uid())::text);
create policy mw_saves_delete_own on public.mw_saves
  for delete to authenticated using (user_id::text = (select auth.uid())::text);
revoke all on public.mw_saves from anon;
grant select, insert, update, delete on public.mw_saves to authenticated;

notify pgrst, 'reload schema';
commit;
