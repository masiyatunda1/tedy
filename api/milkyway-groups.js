import { route, ApiError, requireUuid, eq, isUuid } from './_lib/supa.js';

const text = (value, max) => String(value ?? '').trim().slice(0, max);
const groupName = value => {
  const name = text(value, 70);
  if (!name) throw new ApiError(400, 'Group name is required.');
  return name;
};
const groupJoinMode = value => {
  const mode = value == null || value === '' ? 'invite_only' : String(value);
  if (!['open', 'request_approval', 'invite_only'].includes(mode)) throw new ApiError(400, 'Invalid group join mode.');
  return mode;
};
const uuidList = (value, max = 255) => {
  const list = Array.isArray(value) ? value : [];
  return [...new Set(list.filter(isUuid).map(id => id.toLowerCase()))].slice(0, max);
};
const groupId = (body, query) => requireUuid(String(body.group || body.id || query.id || query.group || ''), 'group');
const missingGroupColumn = (error, column) => error?.status === 400
  && new RegExp(`\\b${column}\\b`, 'i').test(String(error.message || ''))
  && /(does not exist|schema cache|could not find)/i.test(String(error.message || ''));
const missingOptionalColumn = (error, column) => [400, 404].includes(error?.status)
  && new RegExp(`\\b${column}\\b`, 'i').test(String(error.message || ''))
  && /(does not exist|schema cache|could not find)/i.test(String(error.message || ''));
const unavailableGroupTable = (error, table) => [400, 404].includes(error?.status)
  && new RegExp(`(?:public\\.)?${table}\\b`, 'i').test(String(error.message || ''))
  && /(does not exist|schema cache|could not find|not found)/i.test(String(error.message || ''));
const inaccessibleGroupTable = (error, table) => error?.status === 403 || unavailableGroupTable(error, table);
const activeMember = (member, group, userId) => ['active', 'approved'].includes(String(member?.join_status || '').toLowerCase())
  || ['admin', 'owner'].includes(String(member?.role || '').toLowerCase())
  || group?.created_by === userId;
const groupAdmin = (member, group, userId) => group?.created_by === userId
  || (['admin', 'co_admin', 'owner'].includes(String(member?.role || '').toLowerCase())
    && (['active', 'approved'].includes(String(member?.join_status || '').toLowerCase())
      || ['admin', 'co_admin', 'owner'].includes(String(member?.role || '').toLowerCase())));

async function groupAuthorization(ctx, group) {
  const [groups, members] = await Promise.all([
    ctx.rest(`mw_dm_groups?select=id,created_by&id=${eq(group)}&limit=1`),
    ctx.rest(`mw_dm_group_members?select=role&group_id=${eq(group)}&user_id=${eq(ctx.user.id)}&limit=1`),
  ]);
  return { group: groups?.[0], member: members?.[0] };
}

async function listGroupMemberships(ctx) {
  const filters = `user_id=${eq(ctx.user.id)}&limit=500`;
  const optionalColumns = new Set(['caption', 'avatar_url', 'join_mode', 'created_by']);
  let includeJoinStatus = true;
  while (true) {
    const groupColumns = ['id', 'name', ...optionalColumns, 'created_at'];
    const memberColumns = ['role', ...(includeJoinStatus ? ['join_status'] : []), 'joined_at'];
    const select = `${memberColumns.join(',')},mw_dm_groups(${groupColumns.join(',')})`;
    try {
      const rows = await ctx.rest(`mw_dm_group_members?select=${select}&${filters}`);
      return (rows || []).map(row => ({ ...row, join_status: row.join_status || 'active' }));
    } catch (error) {
      if (includeJoinStatus && missingGroupColumn(error, 'join_status')) {
        includeJoinStatus = false;
        console.warn('[groups] mw_dm_group_members.join_status is unavailable; treating legacy memberships as active');
        continue;
      }
      const missing = [...optionalColumns].find(column => missingGroupColumn(error, column));
      if (!missing) throw error;
      optionalColumns.delete(missing);
      console.warn(`[groups] mw_dm_groups.${missing} is unavailable; loading groups without it`);
    }
  }
}

async function listCreatedGroups(ctx) {
  const optionalColumns = new Set(['caption', 'avatar_url', 'join_mode']);
  while (true) {
    const columns = ['id', 'name', ...optionalColumns, 'created_by', 'created_at'];
    try {
      return await ctx.rest(`mw_dm_groups?select=${columns.join(',')}&created_by=${eq(ctx.user.id)}&order=created_at.desc&limit=500`);
    } catch (error) {
      const missing = [...optionalColumns].find(column => missingGroupColumn(error, column));
      if (!missing) throw error;
      optionalColumns.delete(missing);
      console.warn(`[groups] mw_dm_groups.${missing} is unavailable; loading created groups without it`);
    }
  }
}

async function listPublicCreatedGroups(ctx) {
  for (const ownerColumn of ['created_by', 'creator_id', 'owner_id', 'user_id']) {
    const optionalColumns = new Set(['caption', 'avatar_url', 'join_mode', 'description', 'members_can_invite', 'created_at']);
    while (true) {
      const columns = ['id', 'name', ownerColumn, ...optionalColumns];
      const order = optionalColumns.has('created_at') ? '&order=created_at.desc' : '';
      try {
        const groups = await ctx.rest(
          `groups?select=${columns.join(',')}&${ownerColumn}=${eq(ctx.user.id)}${order}&limit=500`,
        );
        return { groups: groups || [], ownerColumn };
      } catch (error) {
        const missing = [...optionalColumns].find(column => missingOptionalColumn(error, column));
        if (missing) {
          optionalColumns.delete(missing);
          continue;
        }
        if (missingOptionalColumn(error, ownerColumn)) break;
        if (inaccessibleGroupTable(error, 'groups')) {
          console.warn('[groups] public.groups is unavailable to the group list', error.message);
          return { groups: [], ownerColumn: null };
        }
        throw error;
      }
    }
  }
  console.warn('[groups] public.groups has no supported creator column; creator-owned groups cannot be listed');
  return { groups: [], ownerColumn: null };
}

async function queryPublicMembers(ctx, filter) {
  const optionalColumns = new Set(['role', 'join_status', 'joined_at']);
  while (true) {
    const columns = ['group_id', 'user_id', ...optionalColumns];
    try {
      return await ctx.rest(`group_members?select=${columns.join(',')}&${filter}&limit=500`) || [];
    } catch (error) {
      const missing = [...optionalColumns].find(column => missingOptionalColumn(error, column));
      if (missing) {
        optionalColumns.delete(missing);
        continue;
      }
      if (unavailableGroupTable(error, 'group_members')) {
        console.warn('[groups] public.group_members is unavailable to the group list', error.message);
        return [];
      }
      if (missingOptionalColumn(error, 'group_id') || missingOptionalColumn(error, 'user_id')) {
        console.warn('[groups] public.group_members is missing its group_id or user_id column', error.message);
        return [];
      }
      throw error;
    }
  }
}

async function listPublicMemberships(ctx) {
  return queryPublicMembers(ctx, `user_id=${eq(ctx.user.id)}`);
}

async function loadPublicGroupMembers(ctx, id) {
  return queryPublicMembers(ctx, `group_id=${eq(id)}`);
}

async function listPublicGroupsById(ctx, ids, ownerColumn) {
  if (!ids.length) return [];
  const optionalColumns = new Set([
    'caption', 'description', 'avatar_url', 'join_mode', 'members_can_invite', 'created_at',
    'created_by', 'creator_id', 'owner_id', 'user_id',
  ]);
  if (ownerColumn) optionalColumns.add(ownerColumn);
  while (true) {
    const columns = ['id', 'name', ...optionalColumns];
    try {
      const filter = `in.(${ids.join(',')})`;
      return await ctx.rest(`groups?select=${columns.join(',')}&id=${filter}&limit=500`) || [];
    } catch (error) {
      const missing = [...optionalColumns].find(column => missingOptionalColumn(error, column));
      if (missing) {
        optionalColumns.delete(missing);
        continue;
      }
      if (unavailableGroupTable(error, 'groups')) {
        console.warn('[groups] public.groups is unavailable to the group list', error.message);
        return [];
      }
      throw error;
    }
  }
}

async function loadPublicGroup(ctx, id) {
  const groups = await listPublicGroupsById(ctx, [id], null);
  return groups[0] || null;
}

async function findMwGroup(ctx, id) {
  try {
    const groups = await ctx.rest(`mw_dm_groups?select=id&id=${eq(id)}&limit=1`);
    return groups?.[0] || null;
  } catch (error) {
    if (unavailableGroupTable(error, 'mw_dm_groups')) return null;
    throw error;
  }
}

const publicGroupCreator = group => group?.created_by || group?.creator_id || group?.owner_id || group?.user_id || '';
const publicGroupAdmin = (group, members, userId) => publicGroupCreator(group) === userId
  || members.some(member => member.user_id === userId
    && ['admin', 'co_admin', 'owner'].includes(String(member.role || '').toLowerCase())
    && ['active', 'approved', ''].includes(String(member.join_status || '').toLowerCase()));

async function loadPublicGroupState(ctx, id) {
  const [group, members] = await Promise.all([
    loadPublicGroup(ctx, id),
    loadPublicGroupMembers(ctx, id),
  ]);
  if (!group) throw new ApiError(404, 'Group not found.');
  const createdBy = publicGroupCreator(group);
  const normalizedGroup = {
    ...group,
    created_by: createdBy,
    source: 'public.groups',
    source_owner_column: ['created_by', 'creator_id', 'owner_id', 'user_id'].find(column => group[column]) || '',
    caption: group.caption || '',
    description: group.description || '',
    avatar_url: group.avatar_url || '',
    join_mode: String(group.join_mode || 'invite_only').toLowerCase(),
    members_can_invite: group.members_can_invite !== false,
  };
  const normalizedMembers = members.map(member => ({
    ...member,
    role: String(member.role || 'member').toLowerCase(),
    join_status: String(member.join_status || 'active').toLowerCase(),
  }));
  if (createdBy && !normalizedMembers.some(member => member.user_id === createdBy)) {
    normalizedMembers.unshift({ user_id: createdBy, role: 'admin', join_status: 'active' });
  }
  return { group: normalizedGroup, members: normalizedMembers };
}

async function loadPublicGroupAccess(ctx, id) {
  const { group, members } = await loadPublicGroupState(ctx, id);
  const createdBy = group.created_by;
  const mine = members.find(member => member.user_id === ctx.user.id);
  if (!mine && createdBy !== ctx.user.id
    && !['open', 'request_approval'].includes(group.join_mode)) {
    throw new ApiError(404, 'Group not found.');
  }
  return {
    group: {
      ...group,
      role: mine?.role || (createdBy === ctx.user.id ? 'owner' : ''),
      join_status: mine?.join_status || (createdBy === ctx.user.id ? 'approved' : ''),
    },
    members,
  };
}

async function publicOnlyGroup(ctx, id) {
  if (await findMwGroup(ctx, id)) return null;
  return loadPublicGroupAccess(ctx, id);
}

async function publicGroupStateIfPresent(ctx, id) {
  try {
    return await loadPublicGroupState(ctx, id);
  } catch (error) {
    if (error?.status === 404) return null;
    throw error;
  }
}

async function leavePublicGroup(ctx, id, state, preferredSuccessorId = '') {
  const { group, members } = state;
  const userId = ctx.user.id;
  const creator = group.created_by === userId;
  const current = members.find(member => member.user_id === userId);
  if (!creator && (!current || !['active', 'approved'].includes(current.join_status))) {
    throw new ApiError(404, 'Group membership not found.');
  }

  if (creator) {
    const activeMembers = members.filter(member => member.user_id !== userId
      && (['active', 'approved'].includes(member.join_status)
        || ['admin', 'owner'].includes(member.role)));
    activeMembers.sort((a, b) => {
      const adminOrder = Number(!['admin', 'owner'].includes(a.role)) - Number(!['admin', 'owner'].includes(b.role));
      return adminOrder || String(a.joined_at || '').localeCompare(String(b.joined_at || ''))
        || String(a.user_id).localeCompare(String(b.user_id));
    });
    const successor = activeMembers.find(member => member.user_id === preferredSuccessorId) || activeMembers[0];
    if (!successor) throw new ApiError(400, 'You are the last active member. Delete the group instead of leaving it.');
    const ownerColumn = group.source_owner_column;
    if (!ownerColumn) throw new ApiError(400, 'Group ownership cannot be transferred because its creator column is unavailable.');

    if (!['admin', 'owner'].includes(successor.role)) {
      const promoted = await ctx.rest(`group_members?group_id=${eq(id)}&user_id=${eq(successor.user_id)}`, {
        method: 'PATCH', body: { role: 'admin' }, returning: true,
      });
      if (!promoted?.length) throw new ApiError(409, 'The next group admin could not be selected.');
    }
    const transferred = await ctx.rest(`groups?id=${eq(id)}`, {
      method: 'PATCH', body: { [ownerColumn]: successor.user_id }, returning: true,
    });
    if (!transferred?.length) throw new ApiError(409, 'Group ownership could not be transferred.');
  }

  const removed = await ctx.rest(`group_members?group_id=${eq(id)}&user_id=${eq(userId)}`, {
    method: 'DELETE', returning: true,
  });
  if (!creator && !removed?.length) throw new ApiError(404, 'Group membership not found.');
}

function mapPublicGroup(group, member, ownerColumn, userId) {
  const createdBy = group.created_by || group.creator_id || group.owner_id || group.user_id
    || (ownerColumn && group[ownerColumn]) || '';
  const isCreator = createdBy === userId;
  const role = member?.role || (isCreator ? 'owner' : 'member');
  const joinStatus = member?.join_status || (isCreator ? 'approved' : 'active');
  return {
    id: group.id,
    name: group.name,
    caption: group.caption || '',
    description: group.description || '',
    avatar_url: group.avatar_url || '',
    join_mode: String(group.join_mode || 'invite_only').toLowerCase(),
    members_can_invite: group.members_can_invite !== false,
    created_by: createdBy,
    role: String(role).toLowerCase(),
    join_status: String(joinStatus).toLowerCase(),
    created_at: group.created_at,
    is_active: isCreator || ['active', 'approved'].includes(String(joinStatus).toLowerCase())
      || ['admin', 'owner'].includes(String(role).toLowerCase()),
  };
}

async function listPublicGroups(ctx) {
  const [{ groups: created, ownerColumn }, memberships] = await Promise.all([
    listPublicCreatedGroups(ctx),
    listPublicMemberships(ctx).catch(error => {
      if (error?.status === 403) {
        console.warn('[groups] public.group_members is not readable for this user', error.message);
        return [];
      }
      throw error;
    }),
  ]);
  const membershipByGroup = new Map(
    memberships.filter(member => isUuid(member.group_id)).map(member => [member.group_id, member]),
  );
  const createdById = new Map(
    created.filter(group => isUuid(group.id)).map(group => [group.id, group]),
  );
  const missingIds = [...membershipByGroup.keys()].filter(id => !createdById.has(id));
  const joined = await listPublicGroupsById(ctx, missingIds, ownerColumn).catch(error => {
    if (error?.status === 403) {
      console.warn('[groups] public.groups member rows are not readable for this user', error.message);
      return [];
    }
    throw error;
  });
  const groups = new Map(createdById);
  for (const group of joined) {
    if (isUuid(group.id)) groups.set(group.id, group);
  }
  return [...groups.values()].map(group => mapPublicGroup(
    group, membershipByGroup.get(group.id), ownerColumn, ctx.user.id,
  ));
}

async function loadGroupMembers(ctx, id) {
  let includeJoinStatus = true;
  let includeInvitedBy = true;
  while (true) {
    const columns = [
      'user_id', 'role', ...(includeJoinStatus ? ['join_status'] : []), 'joined_at',
      ...(includeInvitedBy ? ['invited_by'] : []),
    ];
    try {
      const members = await ctx.rest(`mw_dm_group_members?select=${columns.join(',')}&group_id=${eq(id)}&order=joined_at.asc&limit=500`);
      return (members || []).map(member => ({ ...member, join_status: member.join_status || 'active' }));
    } catch (error) {
      if (includeJoinStatus && missingGroupColumn(error, 'join_status')) {
        includeJoinStatus = false;
        console.warn('[groups] mw_dm_group_members.join_status is unavailable; treating legacy memberships as active');
        continue;
      }
      if (includeInvitedBy && missingGroupColumn(error, 'invited_by')) {
        includeInvitedBy = false;
        console.warn('[groups] mw_dm_group_members.invited_by is unavailable; loading legacy memberships without it');
        continue;
      }
      throw error;
    }
  }
}

async function loadGroup(ctx, id) {
  const optionalColumns = new Set([
    'caption', 'description', 'avatar_url', 'join_mode', 'members_can_invite', 'created_by', 'created_at',
  ]);
  while (true) {
    const columns = ['id', 'name', ...optionalColumns];
    try {
      return await ctx.rest(`mw_dm_groups?select=${columns.join(',')}&id=${eq(id)}&limit=1`);
    } catch (error) {
      const missing = [...optionalColumns].find(column => missingGroupColumn(error, column));
      if (!missing) throw error;
      optionalColumns.delete(missing);
      console.warn(`[groups] mw_dm_groups.${missing} is unavailable; loading group without it`);
    }
  }
}

async function discoverGroups(ctx, filter) {
  const optionalColumns = new Set(['caption']);
  while (true) {
    const columns = ['id', 'name', ...optionalColumns, 'avatar_url', 'join_mode', 'created_at'];
    try {
      return await ctx.rest(`mw_dm_groups?select=${columns.join(',')}&join_mode=in.(open,request_approval)${filter}&order=created_at.desc&limit=50`);
    } catch (error) {
      const missing = [...optionalColumns].find(column => missingGroupColumn(error, column));
      if (!missing) throw error;
      optionalColumns.delete(missing);
      console.warn(`[groups] mw_dm_groups.${missing} is unavailable; discovering groups without it`);
    }
  }
}

export default route({
  list: async ({ ctx }) => {
    const [publicGroups, rows, created] = await Promise.all([
      listPublicGroups(ctx),
      listGroupMemberships(ctx).catch(error => {
        if (inaccessibleGroupTable(error, 'mw_dm_group_members') || inaccessibleGroupTable(error, 'mw_dm_groups')) {
          console.warn('[groups] mw_dm group tables are unavailable to the group list', error.message);
          return [];
        }
        throw error;
      }),
      listCreatedGroups(ctx).catch(error => {
        if (inaccessibleGroupTable(error, 'mw_dm_groups')) {
          console.warn('[groups] mw_dm_groups is unavailable to the group list', error.message);
          return [];
        }
        throw error;
      }),
    ]);
    const groupsById = new Map((publicGroups || []).map(group => [group.id, group]));
    for (const [id, group] of (rows || [])
      .filter(row => row.mw_dm_groups)
      .map(row => {
        const group = row.mw_dm_groups;
        const member = { role: row.role, join_status: row.join_status || '' };
        return [group.id, {
          id: group.id, name: group.name, caption: group.caption || '',
          avatar_url: group.avatar_url || '', join_mode: group.join_mode || 'invite_only',
          created_by: group.created_by || '', role: row.role, join_status: row.join_status || '',
          created_at: group.created_at,
          is_active: activeMember(member, group, ctx.user.id),
        }];
      })) groupsById.set(id, group);
    for (const group of created || []) {
      if (!groupsById.has(group.id)) groupsById.set(group.id, {
        ...group, caption: group.caption || '', avatar_url: group.avatar_url || '',
        join_mode: group.join_mode || 'invite_only', role: 'owner', join_status: 'approved',
        is_active: true,
      });
    }
    const groups = [...groupsById.values()]
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    return { groups };
  },

  discover: async ({ ctx, query }) => {
    const search = text(query.q, 50).replace(/[%*,()"\\]/g, '');
    const filter = search ? `&name=ilike.${encodeURIComponent(`*${search}*`)}` : '';
    const rows = await discoverGroups(ctx, filter);
    return { groups: (rows || []).map(group => ({ ...group, caption: group.caption || '' })) };
  },

  group: async ({ ctx, query, body }) => {
    const id = groupId(body, query);
    if (!await findMwGroup(ctx, id)) return loadPublicGroupAccess(ctx, id);
    const [groups, memberRows, blocked] = await Promise.all([
      loadGroup(ctx, id),
      loadGroupMembers(ctx, id).catch(error => {
        if (unavailableGroupTable(error, 'mw_dm_group_members')) return [];
        throw error;
      }),
      ctx.rest(`mw_dm_group_blocks?select=user_id,created_at&group_id=${eq(id)}&limit=500`).catch(error => {
        if (error.status === 403 || unavailableGroupTable(error, 'mw_dm_group_blocks')) return [];
        throw error;
      }),
    ]);
    const group = groups?.[0];
    const members = [...(memberRows || [])];
    if (group?.created_by && !members.some(member => member.user_id === group.created_by)) {
      members.unshift({ user_id: group.created_by, role: 'admin', join_status: 'active' });
    }
    const mine = (members || []).find(member => member.user_id === ctx.user.id);
    if (!group || (!mine && group.created_by !== ctx.user.id
      && !['open', 'request_approval'].includes(group.join_mode))) throw new ApiError(404, 'Group not found.');
    return {
      group: {
        ...group, caption: group.caption || '', description: group.description || '',
        avatar_url: group.avatar_url || '', join_mode: group.join_mode || 'invite_only',
        members_can_invite: group.members_can_invite !== false,
        role: mine?.role || (group.created_by === ctx.user.id ? 'owner' : ''),
        join_status: mine?.join_status || (group.created_by === ctx.user.id ? 'approved' : ''),
      },
      members, blocked: blocked || [],
    };
  },

  create: async ({ ctx, body }) => {
    const result = await ctx.rpc('mw_group_create_advanced', {
      p_name: groupName(body.name),
      p_caption: text(body.caption, 120),
      p_description: text(body.description, 1000),
      p_avatar_url: text(body.avatarUrl, 1000),
      p_join_mode: groupJoinMode(body.joinMode),
      p_members_can_invite: body.membersCanInvite !== false,
      p_members: uuidList(body.members),
    });
    let group;
    if (typeof result === 'string' && isUuid(result)) {
      const groups = await loadGroup(ctx, result);
      group = groups?.[0] || { id: result, name: groupName(body.name) };
    } else if (result && typeof result === 'object' && !Array.isArray(result) && isUuid(result.id)) {
      group = result;
    } else {
      throw new ApiError(502, 'Group creation returned invalid group data.');
    }
    return { group: { ...group, caption: group.caption || '', description: group.description || '', role: 'admin' } };
  },

  update: async ({ ctx, body, query }) => {
    const id = groupId(body, query);
    const [publicState, nativeGroup] = await Promise.all([
      publicGroupStateIfPresent(ctx, id),
      findMwGroup(ctx, id),
    ]);
    const name = groupName(body.name);
    const caption = text(body.caption, 120);
    const description = text(body.description, 1000);
    const avatarUrl = text(body.avatarUrl, 1000);
    const joinMode = groupJoinMode(body.joinMode);
    const membersCanInvite = body.membersCanInvite !== false;
    if (!publicState && !nativeGroup) throw new ApiError(404, 'Group not found.');
    if (publicState && !publicGroupAdmin(publicState.group, publicState.members, ctx.user.id)) {
      throw new ApiError(403, 'Only group admins can change group settings.');
    }
    if (nativeGroup) {
      const access = await groupAuthorization(ctx, id);
      if (!access.group || !groupAdmin(access.member, access.group, ctx.user.id)) {
        throw new ApiError(403, 'Only group admins can change group settings.');
      }
      await ctx.rpc('mw_group_update_settings', {
        p_group: id, p_name: name, p_caption: caption, p_description: description,
        p_avatar_url: avatarUrl, p_join_mode: joinMode, p_members_can_invite: membersCanInvite,
      });
    }
    if (publicState) {
      const rows = await ctx.rest(`groups?id=${eq(id)}`, {
        method: 'PATCH',
        body: {
          name, caption, description, avatar_url: avatarUrl,
          join_mode: joinMode, members_can_invite: membersCanInvite,
        },
        returning: true,
      });
      if (!rows?.length) throw new ApiError(403, 'Group settings could not be updated.');
    }
    return { ok: true };
  },

  'add-member': async ({ ctx, body, query }) => {
    const id = groupId(body, query);
    const publicGroup = await publicOnlyGroup(ctx, id);
    const userIds = uuidList(body.userIds || body.members).filter(userId => userId !== ctx.user.id);
    let added;
    if (publicGroup) {
      const { group, members } = publicGroup;
      const current = members.find(member => member.user_id === ctx.user.id);
      const isAdmin = publicGroupAdmin(group, members, ctx.user.id);
      const canInvite = isAdmin || (group.members_can_invite
        && current && ['active', 'approved'].includes(String(current.join_status || '').toLowerCase()));
      if (!canInvite) throw new ApiError(403, 'You cannot invite members to this group.');
      const existing = new Set(members.map(member => member.user_id));
      const invitees = userIds.filter(userId => !existing.has(userId));
      if (invitees.length) {
        const status = group.join_mode === 'invite_only' ? 'invited' : 'active';
        const inserted = await ctx.rest('group_members?on_conflict=group_id,user_id', {
          method: 'POST',
          body: invitees.map(userId => ({
            group_id: id, user_id: userId, role: 'member', join_status: status,
          })),
          returning: true,
          prefer: 'resolution=ignore-duplicates',
        });
        added = inserted?.length ?? invitees.length;
      } else {
        added = 0;
      }
    } else {
      added = await ctx.rpc('mw_group_add_members', { p_group: id, p_users: userIds });
    }
    return { added: Number(added) || 0 };
  },

  'set-role': async ({ ctx, body, query }) => {
    const role = String(body.role || '');
    if (!['admin', 'co_admin', 'member'].includes(role)) throw new ApiError(400, 'Invalid role.');
    const id = groupId(body, query);
    const userId = requireUuid(body.userId, 'user');
    const publicGroup = await publicOnlyGroup(ctx, id);
    if (publicGroup) {
      const { group, members } = publicGroup;
      const creator = group.created_by === ctx.user.id;
      if (!publicGroupAdmin(group, members, ctx.user.id)) throw new ApiError(403, 'Only group admins can change member roles.');
      const target = members.find(member => member.user_id === userId);
      if (!target) throw new ApiError(404, 'Group member not found.');
      if (userId === group.created_by && role !== 'admin') {
        throw new ApiError(403, 'The creator must remain an admin.');
      }
      if ((role !== 'member' || ['admin', 'co_admin', 'owner'].includes(String(target.role || '').toLowerCase())) && !creator) {
        throw new ApiError(403, 'Only the group creator can change administrator roles.');
      }
      if (userId === group.created_by && role !== 'admin') {
        throw new ApiError(403, 'The creator must remain the primary admin.');
      }
      const rows = await ctx.rest(`group_members?group_id=${eq(id)}&user_id=${eq(userId)}`, {
        method: 'PATCH', body: { role }, returning: true,
      });
      if (!rows?.length) throw new ApiError(404, 'Group member not found.');
    } else {
      await ctx.rpc('mw_group_set_role', { p_group: id, p_user: userId, p_role: role });
    }
    return { ok: true };
  },

  join: async ({ ctx, body, query }) => {
    const id = groupId(body, query);
    const existingMwGroup = await findMwGroup(ctx, id);
    if (!existingMwGroup) {
      const { group, members } = await loadPublicGroupState(ctx, id);
      const current = members.find(member => member.user_id === ctx.user.id);
      if (current && ['active', 'approved'].includes(String(current.join_status || '').toLowerCase())) {
        return { status: current.join_status || 'active' };
      }
      let status;
      if (current?.join_status === 'invited') status = 'active';
      else if (group.join_mode === 'open') status = 'active';
      else if (group.join_mode === 'request_approval') status = 'pending';
      else throw new ApiError(403, 'This group is invite-only.');
      const bodyRow = { group_id: id, user_id: ctx.user.id, role: 'member', join_status: status };
      const rows = await ctx.rest('group_members?on_conflict=group_id,user_id', {
        method: 'POST', body: bodyRow, returning: true, prefer: 'resolution=merge-duplicates',
      });
      if (!rows?.length) throw new ApiError(403, 'The group membership could not be updated.');
      return { status: String(rows[0].join_status || status).toLowerCase() };
    }
    const status = await ctx.rpc('mw_group_join', { p_group: id });
    return { status };
  },

  'decide-request': async ({ ctx, body, query }) => {
    const id = groupId(body, query);
    const userId = requireUuid(body.userId, 'user');
    const publicGroup = await publicOnlyGroup(ctx, id);
    if (publicGroup) {
      if (!publicGroupAdmin(publicGroup.group, publicGroup.members, ctx.user.id)) {
        throw new ApiError(403, 'Only group admins can review join requests.');
      }
      const request = publicGroup.members.find(member => member.user_id === userId && member.join_status === 'pending');
      if (!request) throw new ApiError(404, 'Join request not found.');
      if (body.approve === true) {
        const rows = await ctx.rest(`group_members?group_id=${eq(id)}&user_id=${eq(userId)}`, {
          method: 'PATCH', body: { join_status: 'active' }, returning: true,
        });
        if (!rows?.length) throw new ApiError(404, 'Join request not found.');
      } else {
        const removed = await ctx.rest(`group_members?group_id=${eq(id)}&user_id=${eq(userId)}`, {
          method: 'DELETE', returning: true,
        });
        if (!removed?.length) throw new ApiError(404, 'Join request not found.');
      }
    } else {
      await ctx.rpc('mw_group_join_request_decide', {
        p_group: id, p_user: userId, p_approve: body.approve === true,
      });
    }
    return { ok: true };
  },

  'remove-member': async ({ ctx, body, query }) => {
    const id = groupId(body, query);
    const userId = requireUuid(body.userId, 'user');
    const publicGroup = await publicOnlyGroup(ctx, id);
    if (publicGroup) {
      if (!publicGroupAdmin(publicGroup.group, publicGroup.members, ctx.user.id)) {
        throw new ApiError(403, 'Only group admins can remove members.');
      }
      if (body.block === true) {
        throw new ApiError(400, 'Blocking members is unavailable for groups stored in public.groups.');
      }
      const target = publicGroup.members.find(member => member.user_id === userId);
      if (!target) throw new ApiError(404, 'Group member not found.');
      if (userId === publicGroup.group.created_by) throw new ApiError(400, 'The group creator cannot be removed.');
      if (['admin', 'co_admin', 'owner'].includes(target.role) && ctx.user.id !== publicGroup.group.created_by) {
        throw new ApiError(403, 'Only the group creator can remove another admin.');
      }
      const removed = await ctx.rest(`group_members?group_id=${eq(id)}&user_id=${eq(userId)}`, {
        method: 'DELETE', returning: true,
      });
      if (!removed?.length) throw new ApiError(404, 'Group member not found.');
    } else {
      await ctx.rpc('mw_group_remove_member', { p_group: id, p_user: userId, p_block: body.block === true });
    }
    return { ok: true };
  },

  unblock: async ({ ctx, body, query }) => {
    const id = groupId(body, query);
    if (await publicOnlyGroup(ctx, id)) {
      throw new ApiError(400, 'Blocking members is unavailable for groups stored in public.groups.');
    }
    await ctx.rpc('mw_group_unblock', { p_group: id, p_user: requireUuid(body.userId, 'user') });
    return { ok: true };
  },

  leave: async ({ ctx, body, query }) => {
    const id = groupId(body, query);
    const [publicState, nativeGroup] = await Promise.all([
      publicGroupStateIfPresent(ctx, id),
      findMwGroup(ctx, id),
    ]);
    if (nativeGroup) {
      const access = await groupAuthorization(ctx, id);
      if (access.member || access.group?.created_by === ctx.user.id) {
        await ctx.rpc('mw_group_leave', { p_group: id });
      } else if (!publicState) {
        throw new ApiError(404, 'Group membership not found.');
      }
    }
    if (publicState) {
      let nativeSuccessorId = '';
      if (nativeGroup) {
        const rows = await ctx.rest(`mw_dm_groups?select=created_by&id=${eq(id)}&limit=1`);
        nativeSuccessorId = rows?.[0]?.created_by || '';
      }
      await leavePublicGroup(ctx, id, publicState, nativeSuccessorId);
    }
    if (!nativeGroup && !publicState) {
      throw new ApiError(404, 'Group not found.');
    }
    return { ok: true };
  },

  delete: async ({ ctx, body, query }) => {
    const group = groupId(body, query);
    const [publicState, nativeGroup] = await Promise.all([
      publicGroupStateIfPresent(ctx, group),
      findMwGroup(ctx, group),
    ]);
    if (!publicState && !nativeGroup) throw new ApiError(404, 'Group not found.');

    let canManagePublic = false;
    if (publicState) {
      canManagePublic = publicGroupAdmin(publicState.group, publicState.members, ctx.user.id);
    }
    let canManageNative = false;
    if (nativeGroup) {
      const access = await groupAuthorization(ctx, group);
      canManageNative = Boolean(access.group && groupAdmin(access.member, access.group, ctx.user.id));
    }
    if ((publicState && !canManagePublic) || (nativeGroup && !canManageNative)) {
      throw new ApiError(403, 'Only group admins or the creator can delete the group.');
    }

    if (nativeGroup) {
      await ctx.rpc('mw_group_delete', { p_group: group });
    }
    if (publicState) {
      await ctx.rest(`group_members?group_id=${eq(group)}`, { method: 'DELETE' });
      const deleted = await ctx.rest(`groups?id=${eq(group)}`, { method: 'DELETE', returning: true });
      if (!deleted?.length) throw new ApiError(404, 'Group row was not deleted; it may already be gone or access was denied.');
    }
    return { ok: true };
  },

  'clear-messages': async ({ ctx, body, query }) => {
    const group = groupId(body, query);
    if (await publicOnlyGroup(ctx, group)) {
      throw new ApiError(400, 'Messages are not stored for this public group.');
    }
    const access = await groupAuthorization(ctx, group);
    if (!access.group || !groupAdmin(access.member, access.group, ctx.user.id)) {
      throw new ApiError(403, 'Only group admins or the creator can clear messages.');
    }
    await ctx.rest(`mw_dm_group_messages?group_id=${eq(group)}`, { method: 'DELETE' });
    return { ok: true };
  },

  send: async ({ ctx, body }) => {
    const group = requireUuid(String(body.group || ''), 'group');
    if (!await findMwGroup(ctx, group)) {
      await loadPublicGroupAccess(ctx, group);
      throw new ApiError(400, 'Messaging is not available until this group is connected to the group chat tables.');
    }
    const message = String(body.body ?? '').trim();
    if (!message || message.length > 4000) throw new ApiError(400, 'Message must be 1-4000 characters.');
    const messageType = String(body.messageType || 'text');
    if (!['text', 'image', 'video', 'audio', 'voice_note', 'video_note'].includes(messageType)) {
      throw new ApiError(400, 'Unsupported message type.');
    }
    if (body.viewOnce === true) throw new ApiError(400, 'Use the one-view message action for self-destructing media.');
    const mediaUrl = text(body.mediaUrl, 2000);
    const mediaType = text(body.mediaType, 100);
    if (messageType !== 'text' && (!mediaUrl.startsWith('https://') || !/^(image|video|audio)\/[a-z0-9.+-]+$/i.test(mediaType))) {
      throw new ApiError(400, 'Media attachment is invalid.');
    }
    const metadata = body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata) ? body.metadata : {};
    const row = {
      group_id: group, sender_id: ctx.user.id, body: message,
      message_type: messageType, media_url: mediaUrl, media_type: mediaType, media_metadata: metadata,
    };
    if (isUuid(body.id)) row.id = body.id;
    // A retried send with the same client id is ignored rather than duplicated.
    const rows = await ctx.rest('mw_dm_group_messages?on_conflict=id', { method: 'POST', body: row, returning: true });
    return { message: rows?.[0] || { ...row, created_at: new Date().toISOString() } };
  },

  walkie: async ({ ctx, body }) => {
    const group = requireUuid(String(body.group || ''), 'group');
    const id = requireUuid(String(body.id || ''), 'message');
    const mediaType = String(body.mediaType || '').split(';', 1)[0].trim().toLowerCase();
    const duration = Number(body.duration);
    if (!['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/aac', 'audio/wav'].includes(mediaType)) {
      throw new ApiError(400, 'Unsupported Walkie-Talkie audio type.');
    }
    if (!Number.isInteger(duration) || duration < 1 || duration > 180) {
      throw new ApiError(400, 'Walkie-Talkie duration must be between 1 and 180 seconds.');
    }
    const storagePath = `${group}/${ctx.user.id}/${id}`;
    if (body.storagePath !== storagePath) throw new ApiError(400, 'Invalid Walkie-Talkie upload path.');
    await requireActiveGroupMember(ctx, group);
    const row = {
      id, group_id: group, sender_id: ctx.user.id, body: 'Walkie-Talkie transmission',
      message_type: 'voice_note', media_url: '', media_type: mediaType,
      media_metadata: { walkie: true, storage_path: storagePath, duration }, duration,
    };
    const rows = await ctx.rest('mw_dm_group_messages?on_conflict=id', {
      method: 'POST', body: row, returning: true,
    });
    return { message: rows?.[0] || { ...row, created_at: new Date().toISOString() } };
  },

  'walkie-history': async ({ ctx, query, body }) => {
    const group = groupId(body, query);
    await requireActiveGroupMember(ctx, group);
    const walkieFilter = encodeURIComponent('media_metadata->>walkie');
    const rows = await ctx.rest(
      `mw_dm_group_messages?select=id,group_id,sender_id,body,created_at,message_type,media_url,media_type,media_metadata,duration&group_id=${eq(group)}&message_type=eq.voice_note&${walkieFilter}=eq.true&order=created_at.desc&limit=100`,
    );
    const messages = (rows || []).filter(row => row.media_metadata?.storage_path === `${group}/${row.sender_id}/${row.id}`);
    return { messages };
  },

  messages: async ({ ctx, query, body }) => {
    const group = groupId(body, query);
    if (!await findMwGroup(ctx, group)) {
      const { group: publicGroup, members } = await loadPublicGroupAccess(ctx, group);
      const mine = members.find(member => member.user_id === ctx.user.id);
      if (publicGroup.created_by !== ctx.user.id
        && !['active', 'approved'].includes(String(mine?.join_status || '').toLowerCase())) {
        throw new ApiError(403, 'Join the group before reading its messages.');
      }
      return { messages: [] };
    }
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 100, 1), 200);
    let includeEditedAt = true;
    let rows;
    while (true) {
      const columns = [
        'id', 'sender_id', 'body', 'created_at',
        ...(includeEditedAt ? ['edited_at'] : []),
        'message_type', 'media_url', 'media_type', 'media_metadata', 'duration', 'view_once', 'viewed_at',
      ];
      try {
        rows = await ctx.rest(`mw_dm_group_messages?select=${columns.join(',')}&group_id=${eq(group)}&order=created_at.desc&limit=${limit}`);
        break;
      } catch (error) {
        if (includeEditedAt && missingOptionalColumn(error, 'edited_at')) {
          includeEditedAt = false;
          console.warn('[groups] mw_dm_group_messages.edited_at is unavailable; loading legacy messages without it');
          continue;
        }
        throw error;
      }
    }
    return { messages: rows || [] };
  },

  'delete-message': async ({ ctx, body }) => {
    const id = requireUuid(String(body.id || ''), 'message');
    const rows = await ctx.rest(`mw_dm_group_messages?select=id,group_id,sender_id&id=${eq(id)}&limit=1`);
    const message = rows?.[0];
    if (!message) return { ok: true };
    if (body.group && requireUuid(String(body.group), 'group') !== message.group_id) {
      throw new ApiError(400, 'Message does not belong to this group.');
    }
    const access = await groupAuthorization(ctx, message.group_id);
    if (message.sender_id !== ctx.user.id && (!access.group || !groupAdmin(access.member, access.group, ctx.user.id))) {
      throw new ApiError(403, 'Only the sender or a group admin can delete this message.');
    }
    await ctx.rest(`mw_dm_group_messages?id=${eq(id)}&group_id=${eq(message.group_id)}`, { method: 'DELETE' });
    return { ok: true };
  },
});
