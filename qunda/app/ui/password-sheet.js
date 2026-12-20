import { t } from '../core/i18n.js';
import { auth, clearPasswordRecoveryPending, supabase } from '../core/net.js';
import { Sheet } from './sheet.js';
import { h, icon } from './dom.js';

function passwordControl(input) {
  const toggle = h('button', {
    class: 'auth-password-toggle',
    type: 'button',
    'aria-label': t('showPassword'),
    'aria-pressed': 'false',
    onclick: () => {
      const visible = input.type === 'password';
      input.type = visible ? 'text' : 'password';
      toggle.setAttribute('aria-label', t(visible ? 'hidePassword' : 'showPassword'));
      toggle.setAttribute('aria-pressed', String(visible));
    },
  }, h('span', { html: icon.eye }));
  return h('div', { class: 'auth-password-field' }, input, toggle);
}

function hidePassword(input) {
  input.type = 'password';
  const toggle = input.parentElement.querySelector('button');
  toggle?.setAttribute('aria-label', t('showPassword'));
  toggle?.setAttribute('aria-pressed', 'false');
}

export class PasswordSheet {
  constructor() {
    this.sheet = new Sheet({ title: t('changePassword'), className: 'password-sheet' });
    this.password = h('input', {
      id: 'mw-new-password',
      class: 'field',
      type: 'password',
      autocomplete: 'new-password',
      minlength: '8',
      required: true,
      'aria-label': t('newPassword'),
    });
    this.confirmation = h('input', {
      id: 'mw-confirm-password',
      class: 'field',
      type: 'password',
      autocomplete: 'new-password',
      minlength: '8',
      required: true,
      'aria-label': t('confirmPassword'),
    });
    this.hint = h('p', { class: 'password-sheet-hint', hidden: true }, t('passwordRecoveryReady'));
    this.message = h('p', { class: 'password-sheet-message', role: 'status', 'aria-live': 'polite' });
    this.saveButton = h('button', { class: 'pill-btn hot', type: 'submit' }, t('save'));
    const cancelButton = h('button', {
      class: 'pill-btn',
      type: 'button',
      onclick: () => this.sheet.close(),
    }, t('cancel'));
    this.passwordLabel = h('label', { class: 'auth-label', for: this.password.id }, t('newPassword'));
    this.passwordWrap = h('div', { class: 'auth-field-wrap' },
      this.passwordLabel,
      passwordControl(this.password));
    this.confirmationLabel = h('label', { class: 'auth-label', for: this.confirmation.id }, t('confirmPassword'));
    this.confirmationWrap = h('div', { class: 'auth-field-wrap' },
      this.confirmationLabel,
      passwordControl(this.confirmation));
    this.actions = h('div', { class: 'password-sheet-actions' }, this.saveButton, cancelButton);
    this.form = h('form', {
      class: 'stack password-form',
      novalidate: true,
      onsubmit: event => this.#save(event),
    },
    this.hint,
    this.passwordWrap,
    this.confirmationWrap,
    this.message,
    this.actions);
    this.sheet.body.append(this.form);
    this.recovery = false;
    this.password.addEventListener('input', () => this.#validatePasswords());
    this.confirmation.addEventListener('input', () => this.#validatePasswords());
  }

  open({ recovery = false } = {}) {
    this.recovery = recovery;
    this.sheet.title = t(recovery ? 'setNewPassword' : 'changePassword');
    this.password.value = '';
    this.confirmation.value = '';
    this.password.minLength = recovery ? 6 : 8;
    this.confirmation.minLength = recovery ? 6 : 8;
    this.password.placeholder = t(recovery ? 'passwordRecoveryPlaceholder' : 'newPasswordPlaceholder');
    this.passwordLabel.textContent = t(recovery ? 'passwordRecoveryNewLabel' : 'newPassword');
    this.password.setAttribute('aria-label', this.passwordLabel.textContent);
    this.confirmationLabel.textContent = t(recovery ? 'passwordRecoveryConfirm' : 'confirmPassword');
    this.confirmation.setAttribute('aria-label', this.confirmationLabel.textContent);
    this.saveButton.textContent = t('save');
    hidePassword(this.password);
    hidePassword(this.confirmation);
    this.password.removeAttribute('aria-invalid');
    this.confirmation.removeAttribute('aria-invalid');
    this.message.textContent = '';
    this.message.classList.remove('is-success');
    this.hint.hidden = !recovery;
    this.passwordWrap.hidden = false;
    this.confirmationWrap.hidden = false;
    this.actions.hidden = false;
    this.saveButton.disabled = false;
    this.sheet.open();
  }

  #validatePasswords() {
    this.password.removeAttribute('aria-invalid');
    this.confirmation.removeAttribute('aria-invalid');
    this.message.classList.remove('is-success');

    if (this.password.value.length < (this.recovery ? 6 : 8)) {
      this.password.setAttribute('aria-invalid', 'true');
      this.message.textContent = t(this.recovery ? 'passwordRecoveryRule' : 'passwordRule');
      return false;
    }
    if (this.password.value !== this.confirmation.value) {
      this.confirmation.setAttribute('aria-invalid', 'true');
      this.message.textContent = t('passwordMismatch');
      return false;
    }
    this.message.textContent = '';
    return true;
  }

  async #save(event) {
    event.preventDefault();
    if (!this.#validatePasswords()) {
      (this.password.getAttribute('aria-invalid') ? this.password : this.confirmation).focus();
      return;
    }
    if (!auth.signedIn()) {
      this.message.textContent = t('passwordSessionRequired');
      return;
    }

    this.saveButton.disabled = true;
    this.message.textContent = t('loading');
    let passwordUpdated = false;
    try {
      const sb = await supabase();
      const { error } = await sb.auth.updateUser({ password: this.password.value });
      if (error) throw error;
      passwordUpdated = true;
      if (this.recovery) {
        const email = auth.user?.email || '';
        clearPasswordRecoveryPending();
        cleanRecoveryUrl();
        this.password.value = '';
        this.confirmation.value = '';
        this.sheet.close();
        try {
          const { error: signOutError } = await sb.auth.signOut({ scope: 'local' });
          if (signOutError) throw signOutError;
        } catch (error) {
          console.error('[auth] password updated but sign-out failed', error);
        }
        dispatchEvent(new CustomEvent('mw:password-recovery-complete', { detail: { email } }));
        return;
      }
      this.password.value = '';
      this.confirmation.value = '';
      hidePassword(this.password);
      hidePassword(this.confirmation);
      this.message.textContent = t('passwordChanged');
      this.message.classList.add('is-success');
    } catch (error) {
      console.error(passwordUpdated ? '[auth] password updated but sign-out failed' : '[auth] password update failed', error);
      this.message.textContent = t(passwordUpdated ? 'passwordRecoverySignOutFailed' : 'passwordUpdateFailed');
    } finally {
      this.saveButton.disabled = false;
    }
  }
}

function cleanRecoveryUrl() {
  const url = new URL(window.location.href);
  for (const key of ['code', 'type', 'flow', 'error', 'error_code', 'error_description', 'token_hash']) {
    url.searchParams.delete(key);
  }
  const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
  for (const key of ['access_token', 'refresh_token', 'expires_at', 'expires_in', 'token_type', 'type', 'error', 'error_code', 'error_description']) {
    hash.delete(key);
  }
  url.hash = hash.toString();
  history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
}

let sharedSheet;
export function openPasswordSheet(options) {
  sharedSheet ||= new PasswordSheet();
  sharedSheet.open(options);
  return sharedSheet;
}
