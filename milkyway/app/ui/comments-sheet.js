// Comments sheet for a post: cached list paints instantly, posting is optimistic and queued offline.
import { t } from '../core/i18n.js';
import { auth } from '../core/net.js';
import { bus } from '../core/events.js';
import { comments, addComment, editComment, deleteComment } from '../data/comments.js';
import { actions } from '../data/feed.js';
import { Sheet } from './sheet.js';
import { h, ago, toast } from './dom.js';

export class CommentsSheet {
  constructor({ requireLogin }) {
    this.requireLogin = requireLogin;
    this.sheet = new Sheet({ title: t('comments'), className: 'comments-sheet', onClose: () => this.#stop() });
    this.list = h('div', { class: 'comment-list' });
    this.input = h('input', { class: 'field', type: 'text', maxlength: '1000', placeholder: t('addComment'), enterkeyhint: 'send', 'aria-label': t('addComment') });
    this.form = h('form', { class: 'comment-form', onsubmit: event => this.#submit(event) }, this.input, h('button', { class: 'pill-btn', type: 'submit' }, t('send')));
    this.sheet.body.append(this.list, this.form);
    this.items = [];
  }

  open(post) {
    this.post = post;
    this.#stop();
    this.editingId = null;
    this.list.replaceChildren(h('p', { class: 'muted center' }, t('loading')));
    this.sheet.title = `${t('comments')} · ${post.comments || 0}`;
    const source = comments(post.id);
    this.off = source.subscribe(items => this.#render(items));
    this.offAuth = bus.on('auth', () => this.#render(this.items));
    source.load().then(value => { if (value === undefined) source.refresh().then(items => !items && this.#render([])); });
    this.sheet.open();
  }

  #stop() {
    this.off?.();
    this.off = null;
    this.offAuth?.();
    this.offAuth = null;
  }

  #render(items) {
    this.items = items || [];
    if (!this.items.length) { this.list.replaceChildren(h('p', { class: 'muted center' }, t('noComments'))); return; }
    const fragment = document.createDocumentFragment();
    for (const item of this.items) {
      const isOwner = Boolean(auth.userId && !item.pending && String(item.userId) === String(auth.userId));
      const content = h('div', { class: 'comment-content' }, h('b', {}, item.name));
      if (this.editingId === item.id && isOwner) {
        const editor = h('textarea', { class: 'field', maxlength: '1000', required: true, 'aria-label': t('editComment') }, item.body);
        const save = h('button', { class: 'pill-btn hot', type: 'submit' }, t('save'));
        const form = h('form', {
          class: 'comment-edit-form',
          onsubmit: event => this.#saveEdit(event, item, editor, save),
        }, editor, h('div', { class: 'comment-actions' },
          save,
          h('button', { class: 'link comment-action', type: 'button', onclick: () => this.#cancelEdit() }, t('cancel'))));
        content.append(form);
      } else {
        content.append(h('p', {}, item.body), h('small', { class: 'muted' }, ago(item.at)));
        if (isOwner) {
          content.append(h('div', { class: 'comment-actions' },
            h('button', { class: 'link comment-action', type: 'button', onclick: () => this.#startEdit(item) }, t('editComment')),
            h('button', { class: 'link comment-action', type: 'button', onclick: () => this.#delete(item) }, t('deleteComment'))));
        }
      }
      fragment.append(h('div', { class: `comment${item.pending ? ' pending' : ''}` },
        h('span', { class: 'avatar', style: '--s:32px' }, (item.name || 'M')[0].toUpperCase()), content));
    }
    this.list.replaceChildren(fragment);
  }

  #startEdit(item) {
    if (!auth.userId || String(item.userId) !== String(auth.userId) || item.pending) return;
    this.editingId = item.id;
    this.#render(this.items);
    this.list.querySelector('textarea')?.focus();
  }

  #cancelEdit() {
    this.editingId = null;
    this.#render(this.items);
  }

  async #saveEdit(event, item, editor, save) {
    event.preventDefault();
    const body = editor.value.trim();
    if (!body) { editor.focus(); return; }
    save.disabled = true;
    try {
      await editComment(this.post.id, item.id, body);
      this.editingId = null;
      this.#render(this.items);
    } catch (error) {
      toast(error.message);
      save.disabled = false;
    }
  }

  async #delete(item) {
    if (!window.confirm(`${t('deleteComment')}?`)) return;
    try {
      await deleteComment(this.post.id, item.id);
      actions.commentRemoved(this.post.id);
    } catch (error) { toast(error.message); }
  }

  async #submit(event) {
    event.preventDefault();
    const body = this.input.value.trim();
    if (!body || !this.requireLogin()) return;
    this.input.value = '';
    try {
      const result = await addComment(this.post.id, body);
      actions.commentAdded(this.post.id);
      if (result === 'queued') toast(t('queued'));
    } catch (error) { toast(error.message); }
  }
}
