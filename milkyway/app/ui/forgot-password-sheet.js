import { t } from '../core/i18n.js';
import { markPasswordRecoveryPending, passwordRecoveryRedirectTo, supabase } from '../core/net.js';
import { normalizeAuthEmail } from '../core/auth-errors.js';
import { Sheet } from './sheet.js';
import { h } from './dom.js';

function inboxLink(email) {
  const recipient = encodeURIComponent(email).replace(/%40/gi, '@');
  return `mailto:${recipient}?subject=${encodeURIComponent(t('resetEmailTitle'))}`;
}

export class ForgotPasswordSheet {
  constructor() {
    this.sheet = new Sheet({ title: t('resetEmailTitle'), className: 'password-reset-sheet' });
    this.email = h('input', {
      id: 'mw-password-reset-email',
      class: 'field',
      type: 'email',
      autocomplete: 'email',
      inputmode: 'email',
      autocapitalize: 'none',
      required: true,
      'aria-label': t('email'),
    });
    this.copy = h('p', { class: 'password-reset-copy' }, t('passwordResetQuestion'));
    this.status = h('p', { class: 'password-reset-status', role: 'status', 'aria-live': 'polite' });
    this.emailWrap = h('div', { class: 'auth-field-wrap' },
      h('label', { class: 'auth-label', for: this.email.id }, t('email')),
      this.email);
    this.confirmButton = h('button', {
      class: 'pill-btn hot wide',
      type: 'button',
      onclick: event => {
        event.preventDefault();
        event.stopPropagation();
        this.#send();
      },
    }, t('confirm'));
    this.resendButton = h('button', {
      class: 'pill-btn hot wide',
      type: 'button',
      hidden: true,
      onclick: () => this.#send(),
    }, t('resendPasswordReset'));
    this.openEmailButton = h('a', {
      class: 'pill-btn wide password-reset-open-email',
      href: 'mailto:',
      hidden: true,
    }, t('openEmailInbox'));
    this.closeButton = h('button', {
      class: 'pill-btn',
      type: 'button',
      onclick: () => this.sheet.close(),
    }, t('cancel'));
    this.form = h('form', {
      class: 'stack password-reset-form',
      novalidate: true,
      onsubmit: event => {
        event.preventDefault();
        event.stopPropagation();
      },
    },
    this.copy,
    this.emailWrap,
    h('p', { class: 'password-reset-device-hint', hidden: true }, t('passwordRecoveryDeviceHint')),
    this.status,
    h('div', { class: 'password-reset-actions' },
      this.confirmButton,
      this.resendButton,
      this.openEmailButton,
      this.closeButton));
    this.deviceHint = this.form.querySelector('.password-reset-device-hint');
    this.actions = this.form.querySelector('.password-reset-actions');
    this.sheet.body.append(this.form);
    this.sending = false;
  }

  open(email = '') {
    if (this.sending) return;
    this.email.value = String(email || '').trim();
    this.email.removeAttribute('aria-invalid');
    this.copy.textContent = t('passwordResetQuestion');
    this.emailWrap.hidden = false;
    this.status.textContent = '';
    this.deviceHint.hidden = true;
    this.resendButton.hidden = true;
    this.openEmailButton.hidden = true;
    this.confirmButton.hidden = false;
    this.confirmButton.disabled = false;
    this.closeButton.textContent = t('cancel');
    this.sheet.open();
  }

  async #send() {
    if (this.sending) return;
    this.email.removeAttribute('aria-invalid');
    if (!this.email.checkValidity()) {
      this.email.setAttribute('aria-invalid', 'true');
      this.email.reportValidity();
      return;
    }

    this.sending = true;
    const email = normalizeAuthEmail(this.email.value);
    this.confirmButton.disabled = true;
    this.resendButton.disabled = true;
    this.status.textContent = t('loading');
    try {
      const sb = await supabase();
      const { error } = await sb.auth.resetPasswordForEmail(email, {
        redirectTo: passwordRecoveryRedirectTo(),
      });
      if (error) throw error;

      markPasswordRecoveryPending();
      this.email.value = email;
      this.copy.textContent = t('passwordRecoverySent').replace('{email}', email);
      this.emailWrap.hidden = true;
      this.confirmButton.hidden = true;
      this.resendButton.hidden = false;
      this.resendButton.disabled = false;
      this.openEmailButton.href = inboxLink(email);
      this.openEmailButton.hidden = false;
      this.deviceHint.hidden = false;
      this.closeButton.textContent = t('close');
      this.status.textContent = '';
    } catch (error) {
      console.error('[auth] password reset email could not be sent', error);
      this.status.textContent = String(error?.message || t('passwordResetSendFailed'));
    } finally {
      this.sending = false;
      this.confirmButton.disabled = false;
      this.resendButton.disabled = false;
    }
  }
}
