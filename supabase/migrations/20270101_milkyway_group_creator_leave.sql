begin;

create or replace function public.mw_group_leave(p_group uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  group_exists boolean;
  is_member boolean;
  was_admin boolean;
  was_creator boolean;
  successor uuid;
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;

  select exists (
    select 1 from public.mw_dm_groups where id = p_group
  ), exists (
    select 1 from public.mw_dm_groups where id = p_group and created_by = me
  ) into group_exists, was_creator;
  if not group_exists then raise exception 'Group not found.' using errcode = 'P0002'; end if;

  select exists (
    select 1 from public.mw_dm_group_members
    where group_id = p_group and user_id = me
      and (join_status in ('active', 'approved') or role in ('admin', 'owner'))
  ), exists (
    select 1 from public.mw_dm_group_members
    where group_id = p_group and user_id = me
      and role in ('admin', 'co_admin', 'owner')
      and (join_status in ('active', 'approved') or role in ('admin', 'owner'))
  ) into is_member, was_admin;

  if not is_member and not was_creator then
    raise exception 'You are not in this group.' using errcode = '42501';
  end if;

  delete from public.mw_dm_group_members where group_id = p_group and user_id = me;

  if was_creator then
    select user_id into successor
    from public.mw_dm_group_members
    where group_id = p_group
      and (join_status in ('active', 'approved') or role in ('admin', 'owner'))
    order by case when role in ('admin', 'co_admin', 'owner') then 0 else 1 end, joined_at, user_id
    limit 1;
  elsif was_admin and not exists (
    select 1 from public.mw_dm_group_members
    where group_id = p_group
      and join_status in ('active', 'approved')
      and role in ('admin', 'owner')
  ) then
    select user_id into successor
    from public.mw_dm_group_members
    where group_id = p_group
      and (join_status in ('active', 'approved') or role in ('admin', 'owner'))
    order by joined_at, user_id
    limit 1;
  end if;

  if successor is not null then
    update public.mw_dm_group_members set role = 'admin'
    where group_id = p_group and user_id = successor;
    if was_creator then
      update public.mw_dm_groups set created_by = successor where id = p_group;
    end if;
  end if;

  if not exists (
    select 1 from public.mw_dm_group_members
    where group_id = p_group
      and (join_status in ('active', 'approved') or role in ('admin', 'owner'))
  ) then
    delete from public.mw_dm_groups where id = p_group;
  end if;
end
$$;

revoke all on function public.mw_group_leave(uuid) from public, anon;
grant execute on function public.mw_group_leave(uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
