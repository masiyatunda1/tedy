import { auth, authCallbackRedirectTo, supabase } from '../core/net.js';
import { bus } from '../core/events.js';
import { t } from '../core/i18n.js';
import {
  clearPendingEmailOtp, getPendingEmailOtp, updatePendingEmailOtp,
} from '../core/pending-email-otp.js';
import { Sheet } from './sheet.js';
import { h, toast } from './dom.js';
import { authErrorMessage, normalizeAuthEmail } from '../core/auth-errors.js';
import { ensureUserProfile } from '../data/profiles.js';

const RESEND_COOLDOWN_MS = 60_000;
const isEmailConfirmed = user => Boolean(user?.email_confirmed_at || user?.confirmed_at);

export class EmailOtpSheet {
  constructor() {
    this.sheet = new Sheet({
      title: t('verifyEmailTitle'),
      className: 'auth-sheet email-otp-sheet',
      dismissible: false,
    });
    this.state = null;
    this.client = null;
    this.busy = false;
    this.finalizing = null;
    this.timer = 0;
    this.copy = h('p', { class: 'auth-subtitle' });
    this.address = h('strong', { class: 'email-otp-address' });
    this.code = h('input', {
      class: 'field email-otp-code',
      type: 'text',
      name: 'email-otp-code',
      inputmode: 'numeric',
      autocomplete: 'one-time-code',
      maxlength: 6,
      pattern: '[0-9]{6}',
      required: true,
      'aria-label': t('emailOtpCode'),
      placeholder: '000000',
    });
    this.message = h('p', { class: 'auth-message', role: 'status', 'aria-live': 'polite' });
    this.verifyButton = h('button', {
      class: 'pill-btn hot wide auth-submit', type: 'submit',
    }, t('verifyEmail'));
    this.resendButton = h('button', {
      class: 'link email-otp-resend', type: 'button',
      onclick: () => this.#resend(),
    }, t('resendEmailOtp'));
    this.anotherEmailButton = h('button', {
      class: 'link email-otp-another', type: 'button',
      onclick: () => this.#useAnotherEmail(),
    }, t('useAnotherEmailSignOut'));
    this.form = h('form', {
      class: 'stack auth-form email-otp-form',
      novalidate: true,
      onsubmit: event => {
        event.preventDefault();
        void this.#verifyCode(this.code.value);
      },
    },
    this.copy,
    h('div', { class: 'auth-field-wrap' }, h('label', {
      class: 'auth-label', for: 'mw-email-otp-code',
    }, t('emailOtpCode')), this.code),
    this.verifyButton,
    this.message,
    this.resendButton,
    this.anotherEmailButton);
    this.code.id = 'mw-email-otp-code';
    this.sheet.body.append(this.address, this.form);
    this.code.addEventListener('input', () => {
      const digits = this.code.value.replace(/\D/g, '').slice(0, 6);
      if (this.code.value !== digits) this.code.value = digits;
      if (digits.length === 6 && !this.busy) queueMicrotask(() => this.form.requestSubmit());
    });
    this.code.addEventListener('change', () => {
      if (this.code.value.replace(/\D/g, '').length === 6 && !this.busy) this.form.requestSubmit();
    });
    this.code.addEventListener('paste', event => {
      const digits = String(event.clipboardData?.getData('text') || '').match(/\d{6}/)?.[0];
      if (!digits) return;
      event.preventDefault();
      this.code.value = digits;
      this.form.requestSubmit();
    });
    bus.on('auth', () => {
      const user = auth.user;
      if (!this.sheet.isOpen || !this.state || !isEmailConfirmed(user)
        || normalizeAuthEmail(user.email) !== this.state.email) return;
      void this.#finishVerified(user).catch(error => {
        console.error('[auth] verified profile could not be completed', error);
        this.message.textContent = authErrorMessage(error);
      });
    });
  }

  async open({ message = '' } = {}) {
    if (this.sheet.isOpen && this.state) {
      if (message) this.message.textContent = String(message);
      return true;
    }
    const pending = getPendingEmailOtp();
    if (!pending) return false;
    this.state = pending;
    this.address.textContent = pending.email;
    this.copy.textContent = t('emailOtpInstructions');
    this.message.textContent = String(message || '');
    this.code.value = '';
    this.#startCooldown();
    this.sheet.open();
    void this.#initialize();
    return true;
  }

  close() {
    clearInterval(this.timer);
    this.timer = 0;
    this.state = null;
    this.sheet.close();
  }

  async #initialize() {
    const state = this.state;
    if (!state) return;
    try {
      this.client = await supabase();
      const { data, error } = await this.client.auth.getSession();
      if (error) throw error;
      const user = data?.session?.user || auth.user;
      if (user?.email && normalizeAuthEmail(user.email) === state.email && isEmailConfirmed(user)) {
        this.#cleanCallbackUrl();
        await this.#finishVerified(user);
        return;
      }
      if (this.state?.email === state.email) await this.#handleLinkCallback();
    } catch (error) {
      console.warn('[auth] email verification initialization failed', {
        code: error?.code || error?.error_code || '',
        status: error?.status || 0,
      });
      if (!this.message.textContent) this.message.textContent = authErrorMessage(error);
    }
  }

  async #handleLinkCallback() {
    const state = this.state;
    if (!state) return;
    const query = new URLSearchParams(location.search);
    const hash = new URLSearchParams(location.hash.replace(/^#/, ''));
    const accessToken = query.get('access_token') || hash.get('access_token');
    const refreshToken = query.get('refresh_token') || hash.get('refresh_token');
    if (accessToken && refreshToken) {
      const { data, error } = await this.client.auth.getUser(accessToken);
      const user = data?.user;
      if (!error && user?.email && normalizeAuthEmail(user.email) === state.email && isEmailConfirmed(user)) {
        const session = await this.client.auth.setSession({
          access_token: accessToken,
          refresh_token: refreshToken,
        });
        if (session.error) throw session.error;
        this.#cleanCallbackUrl();
        await this.#finishVerified(session.data?.user || user);
        return;
      }
    }
    const tokenHash = query.get('token_hash') || hash.get('token_hash');
    const type = query.get('type') || hash.get('type');
    if (!tokenHash || !['signup', 'email'].includes(type)) return;
    const email = normalizeAuthEmail(query.get('email') || hash.get('email') || state.email);
    if (email !== state.email) return;
    await this.#verifyTokenHash(tokenHash, type);
    this.#cleanCallbackUrl();
  }

  #cleanCallbackUrl() {
    const url = new URL(location.href);
    for (const key of ['access_token', 'refresh_token', 'token_hash', 'type', 'email', 'expires_in', 'token_type', 'code']) {
      url.searchParams.delete(key);
    }
    const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
    for (const key of ['access_token', 'refresh_token', 'token_hash', 'type', 'email', 'expires_in', 'token_type', 'code']) {
      hash.delete(key);
    }
    const hashValue = hash.toString();
    history.replaceState(null, '', url.pathname + (url.search ? url.search : '') + (hashValue ? `#${hashValue}` : ''));
  }

  async #verifyTokenHash(tokenHash, type) {
    const { data, error } = await this.client.auth.verifyOtp({ token_hash: tokenHash, type });
    if (error) {
      const fallbackType = type === 'signup' ? 'email' : 'signup';
      const fallback = await this.client.auth.verifyOtp({ token_hash: tokenHash, type: fallbackType });
      if (fallback.error) throw fallback.error;
      await this.#finishVerified(fallback.data?.user || fallback.data?.session?.user);
      return;
    }
    await this.#finishVerified(data?.user || data?.session?.user);
  }

  async #verifyCode(value) {
    if (this.busy) return;
    const token = String(value || '').replace(/\D/g, '').slice(0, 6);
    if (token.length !== 6) {
      this.message.textContent = t('emailOtpInvalidCode');
      this.code.focus();
      return;
    }
    this.busy = true;
    this.#setBusy(true);
    this.message.textContent = t('loading');
    try {
      this.client ||= await supabase();
      let result = await this.client.auth.verifyOtp({ email: this.state.email, token, type: 'signup' });
      if (result.error) {
        const fallback = await this.client.auth.verifyOtp({ email: this.state.email, token, type: 'email' });
        if (fallback.error) throw fallback.error;
        result = fallback;
      }
      await this.#finishVerified(result.data?.user || result.data?.session?.user);
    } catch (error) {
      console.warn('[auth] email OTP verification failed', {
        code: error?.code || error?.error_code || '',
        status: error?.status || 0,
      });
      this.message.textContent = authErrorMessage(error) || t('emailOtpInvalidCode');
      this.code.select();
    } finally {
      this.busy = false;
      this.#setBusy(false);
    }
  }

  async #finishVerified(user) {
    if (this.finalizing) return this.finalizing;
    const state = this.state;
    if (!state) return;
    this.finalizing = (async () => {
      if (!user?.id || !isEmailConfirmed(user)
        || normalizeAuthEmail(user.email) !== state?.email) {
        throw new Error(t('emailOtpVerificationPending'));
      }
      this.client ||= await supabase();
      await ensureUserProfile(this.client, user, {
        displayName: state.fullName,
        username: state.username,
      });
      clearPendingEmailOtp();
      this.state = null;
      this.message.textContent = '';
      this.close();
      toast(t('emailOtpVerified'));
      bus.emit('auth', auth.user);
    })();
    try { await this.finalizing; }
    finally { this.finalizing = null; }
  }

  async #resend() {
    if (this.busy || Date.now() < (this.state?.resendAvailableAt || 0)) return;
    this.busy = true;
    this.#setBusy(true);
    this.message.textContent = t('loading');
    try {
      this.state = updatePendingEmailOtp({ resendAvailableAt: Date.now() + RESEND_COOLDOWN_MS });
      this.#startCooldown();
      this.client ||= await supabase();
      const { error } = await this.client.auth.resend({
        type: 'signup',
        email: this.state.email,
        options: { emailRedirectTo: authCallbackRedirectTo() },
      });
      if (error) throw error;
      this.message.textContent = t('emailOtpResent');
    } catch (error) {
      console.warn('[auth] email OTP could not be resent', {
        code: error?.code || error?.error_code || '',
        status: error?.status || 0,
      });
      this.message.textContent = String(error?.message || authErrorMessage(error));
    } finally {
      this.busy = false;
      this.#setBusy(false);
      this.#renderCooldown();
    }
  }

  async #useAnotherEmail() {
    this.anotherEmailButton.disabled = true;
    try {
      this.client ||= await supabase();
      const { error } = await this.client.auth.signOut();
      if (error) throw error;
      clearPendingEmailOtp();
      this.state = null;
      this.close();
      bus.emit('auth', null);
      dispatchEvent(new CustomEvent('mw:email-otp-use-another-email'));
    } catch (error) {
      console.warn('[auth] pending email signup could not be signed out', {
        code: error?.code || error?.error_code || '',
        status: error?.status || 0,
      });
      this.message.textContent = authErrorMessage(error);
    } finally {
      this.anotherEmailButton.disabled = false;
    }
  }

  #startCooldown() {
    clearInterval(this.timer);
    this.#renderCooldown();
    if (!this.state?.resendAvailableAt) return;
    this.timer = setInterval(() => this.#renderCooldown(), 1000);
  }

  #renderCooldown() {
    const seconds = Math.ceil(((this.state?.resendAvailableAt || 0) - Date.now()) / 1000);
    this.resendButton.disabled = this.busy || seconds > 0;
    this.resendButton.textContent = seconds > 0
      ? t('emailOtpResendCountdown').replace('{seconds}', String(seconds))
      : t('resendEmailOtp');
    if (seconds <= 0) {
      clearInterval(this.timer);
      this.timer = 0;
    }
  }

  #setBusy(busy) {
    this.verifyButton.disabled = busy;
    this.resendButton.disabled = busy || Date.now() < (this.state?.resendAvailableAt || 0);
    this.anotherEmailButton.disabled = busy;
    this.code.disabled = busy;
  }
}
