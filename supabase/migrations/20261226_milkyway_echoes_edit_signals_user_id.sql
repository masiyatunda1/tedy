begin;

alter table public.mw_signals
  add column if not exists user_id uuid default auth.uid() references auth.users(id) on delete cascade;
alter table public.mw_signals
  alter column user_id set default auth.uid();

alter table public.mw_echoes enable row level security;
drop policy if exists mw_echoes_update_own on public.mw_echoes;
create policy mw_echoes_update_own on public.mw_echoes
  for update to authenticated
  using (user_id::text = (select auth.uid())::text)
  with check (user_id::text = (select auth.uid())::text);
drop policy if exists mw_echoes_delete_own on public.mw_echoes;
create policy mw_echoes_delete_own on public.mw_echoes
  for delete to authenticated
  using (user_id::text = (select auth.uid())::text);
grant update (body), delete on public.mw_echoes to authenticated;

notify pgrst, 'reload schema';
commit;
