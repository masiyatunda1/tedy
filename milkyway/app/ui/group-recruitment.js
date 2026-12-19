import { auth, supabase } from '../core/net.js';
import {
  loadOwnGroupJoinRequest, submitGroupJoinRequest,
} from '../data/groups.js';
import { Sheet } from './sheet.js';
import { h, icon, toast } from './dom.js';

const requestStatus = value => ['pending', 'approved', 'rejected'].includes(value) ? value : '';
const statusText = value => ({
  pending: 'Pending',
  approved: 'Approved',
  rejected: 'Rejected',
}[value] || 'No request yet');

export function groupInviteCard(group) {
  const avatar = h('span', { class: 'orbit-group-ad-avatar', 'aria-hidden': 'true' });
  const useAvatarFallback = () => {
    avatar.replaceChildren(h('span', { html: icon.guests }));
  };
  if (group.avatar_url) {
    const image = h('img', { src: group.avatar_url, alt: '', loading: 'lazy', decoding: 'async' });
    image.addEventListener('error', () => {
      image.remove();
      useAvatarFallback();
    }, { once: true });
    avatar.append(image);
  } else {
    useAvatarFallback();
  }

  const mode = group.join_mode === 'request_approval' ? 'Approval Required' : 'Public';
  const card = h('article', { class: 'orbit-group-ad-card' },
    h('span', { class: 'orbit-group-ad-badge' }, 'GROUP INVITE'),
    h('header', { class: 'orbit-group-ad-heading' },
      avatar,
      h('div', { class: 'orbit-group-ad-identity' },
        h('h2', {}, group.name || 'MilkyWay group'),
        h('p', { class: 'orbit-group-ad-category' }, group.category || 'Community'))),
    h('div', { class: 'orbit-group-ad-facts' },
      h('span', { class: 'orbit-group-ad-members' }, `${new Intl.NumberFormat().format(group.member_count)} members`),
      h('span', { class: 'orbit-group-ad-privacy' }, mode)),
    h('p', { class: 'orbit-group-ad-description' }, group.description),
    Array.isArray(group.tags) && group.tags.length ? h('div', { class: 'orbit-group-ad-tags', 'aria-label': 'Group tags' },
      ...group.tags.map(tag => h('span', { class: 'orbit-group-ad-tag' }, tag))) : null,
    group.request_status ? h('span', {
      class: `orbit-group-request-status is-${group.request_status}`,
      'aria-live': 'polite',
    }, statusText(group.request_status)) : null,
    h('button', {
      class: 'orbit-group-ad-cta',
      type: 'button',
      'data-act': 'group-request',
      'aria-label': `Request to join ${group.name || 'group'}`,
    }, group.request_status ? statusText(group.request_status) : 'Request to Join'));
  return card;
}

export class GroupJoinRequestSheet {
  constructor() {
    this.group = null;
    this.request = null;
    this.channel = null;
    this.token = 0;
    this.sheet = new Sheet({
      title: 'Request to Join',
      className: 'group-join-request-sheet',
      autoFocus: false,
      onClose: () => this.#cleanup(),
    });
    this.status = h('span', {
      class: 'orbit-group-request-status',
      role: 'status',
      'aria-live': 'polite',
    }, 'Loading request status…');
    this.note = h('textarea', {
      class: 'field orbit-group-request-note',
      maxlength: '1000',
      placeholder: 'Add a short note (optional)',
      'aria-label': 'Optional note',
    });
    this.feedback = h('p', { class: 'muted orbit-group-request-feedback', role: 'status', 'aria-live': 'polite' });
    this.submit = h('button', {
      class: 'pill-btn hot orbit-group-request-submit',
      type: 'button',
      disabled: true,
      onclick: () => { void this.#submit(); },
    }, 'Submit request');
    this.sheet.body.append(
      h('p', { class: 'orbit-group-request-intro' }, 'Send a request to join this group.'),
      this.status,
      h('label', { class: 'group-field orbit-group-request-label' },
        h('span', {}, 'Note (optional)'), this.note),
      this.feedback,
      this.submit);
  }

  async open(group) {
    if (!group?.id || !auth.userId) return;
    this.#cleanup();
    const token = ++this.token;
    this.group = group;
    this.request = null;
    this.note.value = '';
    this.note.disabled = false;
    this.feedback.textContent = '';
    this.#paintStatus('');
    this.submit.disabled = true;
    this.sheet.title = `Join ${group.name || 'group'}`;
    this.sheet.open();
    try {
      this.request = await loadOwnGroupJoinRequest(group.id);
      if (token !== this.token || !this.sheet.isOpen) return;
      if (this.request?.message) this.note.value = this.request.message;
      this.#paintStatus(this.request?.status || '');
      this.note.disabled = Boolean(this.request);
      this.submit.disabled = Boolean(this.request);
      await this.#subscribe(token);
    } catch (error) {
      if (token !== this.token) return;
      console.error('[group-join] Request status could not be loaded.', error);
      this.feedback.textContent = 'Could not load your request status. Please try again.';
      this.submit.disabled = true;
    }
  }

  #paintStatus(value) {
    const status = requestStatus(value);
    this.status.className = `orbit-group-request-status${status ? ` is-${status}` : ''}`;
    this.status.textContent = statusText(status);
  }

  async #subscribe(token) {
    const client = await supabase();
    if (token !== this.token || !this.sheet.isOpen) return;
    this.channel = client.channel(`mw-group-join-request:${auth.userId}:${token}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'group_join_requests',
        filter: `applicant_id=eq.${auth.userId}`,
      }, payload => {
        const row = payload.new;
        if (String(row?.post_id || '') !== String(this.group?.id || '')) return;
        this.request = { ...(this.request || {}), ...row };
        this.#paintStatus(row.status);
        this.note.disabled = true;
        this.submit.disabled = true;
      })
      .subscribe(state => {
        if (state === 'CHANNEL_ERROR' || state === 'TIMED_OUT') {
          console.warn('[group-join] Live request status updates are unavailable.', state);
        }
      });
  }

  async #submit() {
    const group = this.group;
    if (!group?.id || this.request || this.submit.disabled) return;
    this.submit.disabled = true;
    this.feedback.textContent = 'Submitting…';
    try {
      const request = await submitGroupJoinRequest(group.id, this.note.value.trim());
      this.request = request;
      this.#paintStatus(request.status);
      this.note.disabled = true;
      this.feedback.textContent = request.status === 'approved'
        ? 'You are now a member of this group.'
        : 'Your request has been sent to the group admins.';
      toast(request.status === 'approved' ? 'You joined the group.' : 'Join request sent.');
    } catch (error) {
      console.error('[group-join] Request could not be submitted.', error);
      this.feedback.textContent = error?.message || 'Your request could not be submitted. Please try again.';
      this.submit.disabled = false;
    }
  }

  #cleanup() {
    this.token += 1;
    const channel = this.channel;
    this.channel = null;
    if (channel) {
      void supabase().then(client => client.removeChannel(channel)).catch(error => {
        console.warn('[group-join] Live status subscription cleanup failed.', error);
      });
    }
  }
}
