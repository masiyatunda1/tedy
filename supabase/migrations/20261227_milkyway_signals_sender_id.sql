begin;

alter table public.mw_signals
  add column if not exists sender_id uuid references auth.users(id) on delete cascade;
alter table public.mw_signals
  alter column sender_id set default auth.uid();

update public.mw_signals
set sender_id = user_id
where sender_id is null;

alter table public.mw_signals
  alter column sender_id set not null;

drop policy if exists mw_signals_insert_own on public.mw_signals;
create policy mw_signals_insert_own on public.mw_signals
  for insert to authenticated
  with check (
    sender_id::text = (select auth.uid())::text
    and user_id::text = (select auth.uid())::text
    and exists (select 1 from public.mw_posts p where p.id = mw_signals.post_id)
  );
grant insert on public.mw_signals to authenticated;

notify pgrst, 'reload schema';
commit;
