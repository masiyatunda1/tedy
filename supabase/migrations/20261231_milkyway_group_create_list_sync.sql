-- Keep the advanced group RPC aligned with the tables used by the group list and chat APIs.
begin;

alter table public.mw_dm_groups
  add column if not exists caption text not null default '',
  add column if not exists description text not null default '',
  add column if not exists avatar_url text not null default '',
  add column if not exists join_mode text not null default 'invite_only',
  add column if not exists members_can_invite boolean not null default true;

alter table public.mw_dm_group_members
  add column if not exists join_status text not null default 'active',
  add column if not exists invited_by uuid references auth.users(id) on delete set null;

create or replace function public.mw_group_create_advanced(
  p_name text, p_caption text, p_description text, p_avatar_url text,
  p_join_mode text, p_members_can_invite boolean, p_members uuid[]
) returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := auth.uid();
  gid uuid;
  group_name text := btrim(coalesce(p_name, ''));
  mode text := coalesce(p_join_mode, 'invite_only');
  avatar text := btrim(coalesce(p_avatar_url, ''));
begin
  if me is null then raise exception 'Sign in first.' using errcode = '28000'; end if;
  if char_length(group_name) < 1 or char_length(group_name) > 70 then
    raise exception 'Group name must be 1-70 characters.' using errcode = '22023';
  end if;
  if mode not in ('open', 'request_approval', 'invite_only') then
    raise exception 'Invalid join mode.' using errcode = '22023';
  end if;
  if avatar <> '' and avatar !~* '^https://[^[:space:]]+$' then
    raise exception 'Group avatar must be an HTTPS URL.' using errcode = '22023';
  end if;

  insert into public.mw_dm_groups (
    name, caption, description, avatar_url, join_mode, members_can_invite, created_by
  )
  values (
    group_name, left(btrim(coalesce(p_caption, '')), 120),
    left(btrim(coalesce(p_description, '')), 1000), avatar, mode,
    coalesce(p_members_can_invite, true), me
  )
  returning id into gid;

  insert into public.mw_dm_group_members (group_id, user_id, role, join_status)
  values (gid, me, 'admin', 'active')
  on conflict (group_id, user_id) do update
    set role = 'admin', join_status = 'active', invited_by = null;

  insert into public.mw_dm_group_members (group_id, user_id, role, join_status, invited_by)
  select gid, u.id, 'member',
    case when mode = 'invite_only' then 'invited' else 'active' end, me
  from auth.users u
  where u.id = any(coalesce(p_members, '{}'::uuid[]))
    and u.id <> me
    and not exists (
      select 1 from public.mw_blocks b
      where (b.blocker_id = me and b.blocked_id = u.id)
         or (b.blocker_id = u.id and b.blocked_id = me)
    )
  limit 255
  on conflict do nothing;

  return gid;
end
$$;

revoke all on function public.mw_group_create_advanced(
  text, text, text, text, text, boolean, uuid[]
) from public, anon;
grant execute on function public.mw_group_create_advanced(
  text, text, text, text, text, boolean, uuid[]
) to authenticated;

notify pgrst, 'reload schema';
commit;
