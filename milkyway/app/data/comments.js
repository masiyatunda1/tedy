// Post comments ("echoes"): cached per post, optimistic posting, queued when offline.
import { rest, auth, isMissingColumn, isMissingTable, supabase } from '../core/net.js';
import { resource, perform, registerOp } from '../core/sync.js';

const SELECT = 'id,user_id,author_name,body,created_at';
const normalize = rows => (Array.isArray(rows) ? rows : []).map(row => ({
  id: row.id, userId: row.user_id, name: row.author_name || 'MilkyWay',
  body: row.body || '', at: row.created_at,
}));

export const comments = postId => resource(`comments:${postId}`, async () => {
  const query = fields => rest(`mw_echoes?post_id=eq.${postId}&select=${fields}&order=created_at.desc&limit=100`);
  try {
    return normalize(await query(SELECT));
  } catch (error) {
    if (isMissingColumn(error, 'author_name')) {
      console.warn('[comments] author_name is missing; loading comments without it', error);
      return normalize(await query('id,user_id,body,created_at'));
    }
    if (isMissingTable(error, 'mw_echoes')) {
      console.warn('[comments] mw_echoes is unavailable; showing an empty comments list', error);
      return [];
    }
    throw error;
  }
}, { maxAge: 20_000 });

registerOp('comment', op => rest('mw_echoes?on_conflict=id', {
  method: 'POST', prefer: 'resolution=ignore-duplicates,return=minimal',
  body: { id: op.id, post_id: op.post, user_id: op.user, author_name: op.name, body: op.body },
}));

export async function addComment(postId, body) {
  const item = { id: crypto.randomUUID(), userId: auth.userId, name: auth.name, body, at: new Date().toISOString(), pending: true };
  const list = comments(postId);
  list.mutate(current => [item, ...(current || [])]);
  const result = await perform('comment', { id: item.id, post: postId, user: auth.userId, name: auth.name, body });
  if (result === 'sent') list.mutate(current => (current || []).map(entry => (entry.id === item.id ? { ...entry, pending: false } : entry)));
  return result;
}

export async function editComment(postId, commentId, body) {
  const userId = auth.userId;
  const text = String(body || '').trim();
  if (!userId) throw Object.assign(new Error('Sign in first.'), { status: 401 });
  if (!text) throw new Error('A comment cannot be empty.');

  const sb = await supabase();
  const { data, error } = await sb.from('mw_echoes').update({ body: text })
    .eq('id', commentId).eq('user_id', userId).select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('This comment is no longer available.');

  comments(postId).mutate(current => (current || []).map(item => (
    String(item.id) === String(commentId) ? { ...item, body: text } : item
  )));
}

export async function deleteComment(postId, commentId) {
  const userId = auth.userId;
  if (!userId) throw Object.assign(new Error('Sign in first.'), { status: 401 });

  const sb = await supabase();
  const { data, error } = await sb.from('mw_echoes').delete()
    .eq('id', commentId).eq('user_id', userId).select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('This comment is no longer available.');

  comments(postId).mutate(current => (current || []).filter(item => String(item.id) !== String(commentId)));
}
