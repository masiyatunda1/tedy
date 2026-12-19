// Sign-in sheet (email + password through supabase-js, loaded only when this opens).
import { t, lang, languages, setLanguage } from '../core/i18n.js';
import { auth, authCallbackRedirectTo, beginGoogleOAuth, supabase } from '../core/net.js';
import { authErrorMessage, isDuplicateEmailError, normalizeAuthEmail } from '../core/auth-errors.js';
import { bus } from '../core/events.js';
import { Sheet } from './sheet.js';
import { h, icon, toast } from './dom.js';
import { displayNameFromEmail, registrationIdentity, uniqueUsername } from '../data/usernames.js';
import { ensureUserProfile } from '../data/profiles.js';
import { EmailActionSheet } from './email-action-sheet.js';
import { ForgotPasswordSheet } from './forgot-password-sheet.js';
import { clearPendingEmailOtp, savePendingEmailOtp, updatePendingEmailOtp } from '../core/pending-email-otp.js';

let nextAuthNoticeId = 0;
const EMAIL_OTP_COOLDOWN_MS = 60_000;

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

function authError(error) {
  return authErrorMessage(error);
}

function isEmailAlreadyConfirmedError(error) {
  const code = String(error?.code || error?.error_code || '').toLowerCase();
  const message = String(error?.message || '');
  return ['email_already_confirmed', 'email_confirmed', 'email_exists'].includes(code)
    || /email(?: address)? already confirmed|email already verified|user already registered/i.test(message);
}

function fieldError(input) {
  if (input.validity.valueMissing) {
    return t('authFieldRequired').replace('{field}', input.getAttribute('aria-label') || t('authThisField'));
  }
  if (input.validity.typeMismatch) return t('authInvalidEmail');
  if (input.validity.tooShort) return t('passwordRule');
  if (input.type === 'tel' && !phoneDigitsValid(input.value)) return t('whatsappNumberRule');
  if (input.validity.patternMismatch) return t('usernameRule');
  return '';
}

const normalizePhoneDigits = value => String(value || '').replace(/\D/g, '');
const phoneDigitsValid = value => {
  const raw = String(value || '').trim();
  const digits = normalizePhoneDigits(raw);
  const compact = raw.replace(/[\s().-]/g, '');
  return /^\+?[1-9][0-9]*$/.test(compact) && digits.length >= 8 && digits.length <= 15;
};

class AuthNoticeSheet {
  constructor() {
    this.sheet = new Sheet({ title: t('authNoticeTitle'), className: 'auth-notice-sheet' });
    this.sheet.heading.id = `mw-auth-notice-title-${++nextAuthNoticeId}`;
    this.sheet.panel.setAttribute('aria-labelledby', this.sheet.heading.id);
    this.copy = h('p', { class: 'auth-notice-copy', role: 'alert', 'aria-live': 'assertive' });
    this.copy.id = `mw-auth-notice-copy-${nextAuthNoticeId}`;
    this.sheet.panel.setAttribute('aria-describedby', this.copy.id);
    this.hint = h('p', { class: 'auth-notice-hint' }, t('authNoticeHint'));
    this.acceptButton = h('button', {
      class: 'pill-btn hot wide auth-notice-accept', type: 'button',
      onclick: () => this.choose(true),
    }, t('authTryAgain'));
    this.cancelButton = h('button', {
      class: 'pill-btn auth-notice-cancel', type: 'button',
      onclick: () => this.choose(false),
    }, t('cancel'));
    this.sheet.body.append(
      this.copy,
      this.hint,
      h('div', { class: 'auth-notice-actions' }, this.acceptButton, this.cancelButton),
    );
    this.onAccept = null;
  }

  open(message, { onAccept, acceptLabel = 'authTryAgain' } = {}) {
    this.copy.textContent = String(message || t('authGenericError'));
    this.hint.textContent = t('authNoticeHint');
    this.acceptButton.textContent = t(acceptLabel);
    this.cancelButton.textContent = t('cancel');
    this.onAccept = onAccept || null;
    this.sheet.open();
  }

  choose(accept) {
    const callback = this.onAccept;
    this.onAccept = null;
    this.sheet.close();
    if (accept) callback?.();
  }
}

export class AuthSheet {
  constructor() {
    this.sheet = new Sheet({ title: t('signIn'), className: 'auth-sheet' });
    const username = h('input', {
      id: 'auth-username', class: 'field', type: 'text', autocomplete: 'username', autocapitalize: 'none',
      placeholder: t('usernamePlaceholder'), 'aria-label': t('username'), maxlength: 20,
    });
    const email = h('input', {
      id: 'auth-email', class: 'field', type: 'email', autocomplete: 'email', inputmode: 'email', autocapitalize: 'none',
      placeholder: t('emailPlaceholder'),
      'aria-label': t('email'), required: true,
    });
    const phone = h('input', {
      id: 'auth-phone', class: 'field', type: 'tel', autocomplete: 'tel', inputmode: 'tel',
      placeholder: t('whatsappNumberPlaceholder'), 'aria-label': t('whatsappNumber'), maxlength: 24,
      pattern: '\\+?[1-9][0-9\\s().-]*[0-9]',
    });
    const password = h('input', {
      id: 'auth-password', class: 'field', type: 'password', autocomplete: 'current-password',
      placeholder: t('passwordPlaceholder'), 'aria-label': t('password'), required: true,
    });
    const usernameWrap = h('div', { class: 'auth-field-wrap', hidden: true },
      h('label', { class: 'auth-label', for: username.id }, t('username')), username);
    const usernameSuggestions = h('div', {
      class: 'auth-username-suggestions', hidden: true, role: 'group', 'aria-label': 'Username suggestions',
    });
    const emailWrap = h('div', { class: 'auth-field-wrap' },
      h('label', { class: 'auth-label', for: email.id }, t('email')), email);
    const phoneWrap = h('div', { class: 'auth-field-wrap', hidden: true },
      h('label', { class: 'auth-label', for: phone.id }, t('whatsappNumber')), phone);
    const passwordWrap = h('div', { class: 'auth-field-wrap' },
      h('label', { class: 'auth-label', for: password.id }, t('password')), passwordControl(password));
    const usernameError = h('span', { class: 'auth-field-error', id: 'auth-username-error', 'aria-live': 'polite' });
    const emailError = h('span', { class: 'auth-field-error', id: 'auth-email-error', 'aria-live': 'polite' });
    const phoneError = h('span', { class: 'auth-field-error', id: 'auth-phone-error', 'aria-live': 'polite' });
    const passwordError = h('span', { class: 'auth-field-error', id: 'auth-password-error', 'aria-live': 'polite' });
    username.setAttribute('aria-describedby', usernameError.id);
    email.setAttribute('aria-describedby', emailError.id);
    phone.setAttribute('aria-describedby', phoneError.id);
    password.setAttribute('aria-describedby', passwordError.id);
    usernameWrap.append(usernameSuggestions, usernameError);
    emailWrap.append(emailError);
    phoneWrap.append(phoneError);
    passwordWrap.append(passwordError);
    const subtitle = h('p', { class: 'auth-subtitle' }, t('authSignInSubtitle'));
    const message = h('p', { class: 'auth-message', role: 'status', 'aria-live': 'polite' });
    const submit = h('button', { class: 'pill-btn hot wide auth-submit', type: 'submit' }, t('signIn'));
    const signupProgress = h('div', { class: 'auth-signup-progress', hidden: true, 'aria-hidden': 'true' },
      h('span'), h('span'));
    const signupBack = h('button', {
      class: 'link auth-signup-back', type: 'button', hidden: true,
    }, t('authBack'));
    const signInMode = h('button', {
      class: 'auth-mode-button is-active', type: 'button', 'aria-pressed': 'true',
    }, t('authModeSignIn'));
    const signUpMode = h('button', {
      class: 'auth-mode-button', type: 'button', 'aria-pressed': 'false',
    }, t('authModeSignUp'));
    const modeSwitcher = h('div', {
      class: 'auth-mode-switcher', role: 'group', 'aria-label': t('authModeLabel'),
    }, signInMode, signUpMode);
    const policyLink = h('a', { class: 'link center', href: '/privacy.html' }, t('privacyPolicy'));
    const authDivider = h('div', { class: 'auth-divider', 'aria-hidden': 'true' }, h('span'), h('b', {}, t('or')), h('span'));
    const emailActionSheet = new EmailActionSheet();
    const forgotPasswordSheet = new ForgotPasswordSheet();
    const authNoticeSheet = new AuthNoticeSheet();
    const showAuthNotice = (notice, onAccept, acceptLabel = 'authTryAgain') => {
      message.textContent = '';
      authNoticeSheet.open(notice, { onAccept, acceptLabel });
    };
    const openPendingSignupOtp = async () => {
      try {
        const sb = await supabase();
        updatePendingEmailOtp({ resendAvailableAt: Date.now() + EMAIL_OTP_COOLDOWN_MS });
        const { error } = await sb.auth.resend({
          type: 'signup',
          email: normalizeAuthEmail(email.value),
          options: { emailRedirectTo: authCallbackRedirectTo() },
        });
        if (error) throw error;
        password.value = '';
        this.sheet.close();
        dispatchEvent(new CustomEvent('mw:email-otp-required'));
      } catch (error) {
        if (isEmailAlreadyConfirmedError(error)) {
          try { clearPendingEmailOtp(); }
          catch (clearError) { console.error('[auth] confirmed-email pending state could not be cleared', clearError); }
          showAuthNotice(t('authEmailAlreadyRegistered'), () => {
            setMode('signin');
            password.focus();
          }, 'authModeSignIn');
          return;
        }
        password.value = '';
        this.sheet.close();
        dispatchEvent(new CustomEvent('mw:email-otp-required', {
          detail: { message: String(error?.message || authError(error)) },
        }));
      }
    };
    let submittedEmail = '';
    const close = h('button', {
      class: 'auth-close', type: 'button', 'aria-label': t('close'), title: t('close'),
      onclick: () => this.sheet.close(),
    }, h('span', { html: icon.close }));
    const forgotPassword = h('button', {
      class: 'link auth-forgot', type: 'button',
      onclick: event => {
        event.preventDefault();
        event.stopPropagation();
        if (!forgotPasswordSheet.sheet.isOpen) forgotPasswordSheet.open(email.value);
      },
    }, t('forgotPassword'));
    const magicLink = h('button', {
      class: 'link auth-forgot', type: 'button',
      onclick: async () => {
        if (!validate(email)) {
          showAuthNotice(emailError.textContent, () => email.focus());
          return;
        }
        magicLink.disabled = true;
        message.textContent = t('loading');
        try {
          const sb = await supabase();
          submittedEmail = normalizeAuthEmail(email.value);
          const { error } = await sb.auth.signInWithOtp({
            email: submittedEmail,
            options: { emailRedirectTo: authCallbackRedirectTo(), shouldCreateUser: false },
          });
          if (error) throw error;
          message.textContent = '';
          emailActionSheet.open({ email: submittedEmail, kind: 'magic' });
        } catch (error) {
          showAuthNotice(authError(error), () => magicLink.click());
        } finally {
          magicLink.disabled = false;
        }
      },
    }, t('emailSignInLink'));
    const google = h('button', {
      class: 'auth-google',
      type: 'button',
      onclick: async () => {
        google.disabled = true;
        message.textContent = t('loading');
        try {
          await beginGoogleOAuth();
          if (window.Capacitor?.isNativePlatform?.()) {
            google.disabled = false;
            message.textContent = '';
          }
        } catch (error) {
          google.disabled = false;
          showAuthNotice(authError(error), () => google.click());
        }
      },
    }, h('span', { class: 'auth-google-mark', 'aria-hidden': 'true' }, 'G'), t('continueWithGoogle'));
    bus.on('auth', () => {
      if (!auth.signedIn()) return;
      google.disabled = false;
      message.textContent = '';
      this.sheet.close();
    });
    let mode = 'signin';
    let signupStep = 1;
    const fieldErrors = new Map([
      [username, usernameError], [email, emailError], [phone, phoneError], [password, passwordError],
    ]);
    const validate = input => {
      const error = fieldErrors.get(input);
      if (!error) return input.checkValidity();
      const text = fieldError(input);
      error.textContent = text;
      input.toggleAttribute('aria-invalid', Boolean(text));
      return !text;
    };
    const renderUsernameSuggestions = suggestions => {
      usernameSuggestions.replaceChildren(...suggestions.map(value => h('button', {
        class: 'link auth-username-suggestion', type: 'button',
        'aria-label': `Use username ${value}`,
        onclick: () => {
          username.value = value;
          username.removeAttribute('aria-invalid');
          usernameError.textContent = '';
          usernameSuggestions.replaceChildren();
          usernameSuggestions.hidden = true;
          message.textContent = '';
          username.focus();
        },
      }, `@${value}`)));
      usernameSuggestions.hidden = suggestions.length === 0;
    };
    const showUsernameSuggestions = (suggestions, reason) => {
      username.setAttribute('aria-invalid', 'true');
      const error = t(reason === 'reserved' ? 'usernameReserved'
        : reason === 'invalid' ? 'usernameRule' : 'usernameTaken');
      usernameError.textContent = error;
      renderUsernameSuggestions(suggestions);
      message.textContent = '';
      showAuthNotice(error, () => username.focus());
    };
    const setSignupStep = step => {
      signupStep = step === 2 ? 2 : 1;
      const stepTwo = mode === 'signup' && signupStep === 2;
      signupProgress.hidden = mode !== 'signup';
      signupProgress.setAttribute('aria-hidden', String(mode !== 'signup'));
      signupProgress.children[0].classList.toggle('is-active', signupStep === 1);
      signupProgress.children[1].classList.toggle('is-active', signupStep === 2);
      signupBack.hidden = !stepTwo;
      modeSwitcher.hidden = stepTwo;
      usernameWrap.hidden = !stepTwo;
      phoneWrap.hidden = !stepTwo;
      emailWrap.hidden = stepTwo;
      passwordWrap.hidden = stepTwo;
      username.required = stepTwo;
      phone.required = stepTwo;
      email.required = !stepTwo;
      password.required = !stepTwo;
      password.minLength = mode === 'signup' && !stepTwo ? 8 : 0;
      forgotPassword.hidden = mode === 'signup';
      forgotPassword.disabled = mode === 'signup';
      magicLink.hidden = mode === 'signup';
      magicLink.disabled = mode === 'signup';
      google.hidden = stepTwo;
      authDivider.hidden = stepTwo;
      policyLink.hidden = stepTwo;
      submit.textContent = mode === 'signup'
        ? t(stepTwo ? 'createAccount' : 'authContinue')
        : t('signIn');
      submit.dataset.signupStep = String(signupStep);
      subtitle.textContent = t(mode === 'signup'
        ? stepTwo ? 'authSignUpStepTwoSubtitle' : 'authSignUpStepOneSubtitle'
        : 'authSignInSubtitle');
    };
    for (const input of fieldErrors.keys()) {
      input.addEventListener('blur', () => validate(input));
      input.addEventListener('input', () => {
        if (input.getAttribute('aria-invalid') === 'true') validate(input);
        if (input === phone) {
          phoneError.textContent = '';
          phone.removeAttribute('aria-invalid');
        }
        if (input === username) {
          usernameSuggestions.replaceChildren();
          usernameSuggestions.hidden = true;
        }
      });
    }
    const setMode = next => {
      mode = next;
      const creating = mode === 'signup';
      this.sheet.title = creating ? t('createAccount') : t('signIn');
      modeSwitcher.setAttribute('aria-label', t('authModeLabel'));
      signInMode.textContent = t('authModeSignIn');
      signUpMode.textContent = t('authModeSignUp');
      signInMode.setAttribute('aria-pressed', String(!creating));
      signUpMode.setAttribute('aria-pressed', String(creating));
      signInMode.classList.toggle('is-active', !creating);
      signUpMode.classList.toggle('is-active', creating);
      form.dataset.mode = mode;
      setSignupStep(1);
      usernameSuggestions.replaceChildren();
      usernameSuggestions.hidden = true;
      username.value = '';
      phone.value = '';
      password.autocomplete = creating ? 'new-password' : 'current-password';
      password.minLength = creating ? 8 : 0;
      password.placeholder = t(creating ? 'newPasswordPlaceholder' : 'passwordPlaceholder');
      message.textContent = '';
      for (const input of fieldErrors.keys()) {
        input.removeAttribute('aria-invalid');
        fieldErrors.get(input).textContent = '';
      }
    };
    this.setMode = setMode;
    this.prefillEmail = value => {
      if (!value) return;
      email.value = normalizeAuthEmail(value);
      email.removeAttribute('aria-invalid');
      emailError.textContent = '';
    };
    signInMode.addEventListener('click', () => setMode('signin'));
    signUpMode.addEventListener('click', () => setMode('signup'));
    signupBack.addEventListener('click', () => setSignupStep(1));
    email.addEventListener('input', () => {
      if (mode === 'signup' && signupStep === 2) setSignupStep(1);
    });
    const form = h('form', {
      class: 'stack auth-form',
      'data-mode': mode,
      novalidate: true,
      onsubmit: async event => {
        event.preventDefault();
        const firstStep = mode === 'signup' && signupStep === 1;
        const fields = firstStep ? [email, password]
          : mode === 'signup' ? [username, phone, email, password] : [email, password];
        const invalid = fields.filter(input => !validate(input));
        if (invalid.length) {
          const invalidField = invalid[0];
          const error = fieldErrors.get(invalidField)?.textContent || fieldError(invalidField);
          showAuthNotice(error, () => invalidField.focus());
          return;
        }
        submit.disabled = true;
        signInMode.disabled = true;
        signUpMode.disabled = true;
        google.disabled = true;
        forgotPassword.disabled = true;
        magicLink.disabled = true;
        submit.dataset.loading = 'true';
        message.textContent = t('loading');
        if (firstStep) {
          try {
            const sb = await supabase();
            const normalizedEmail = normalizeAuthEmail(email.value);
            username.value = await uniqueUsername(sb, normalizedEmail.split('@')[0], { email: normalizedEmail });
            setSignupStep(2);
            message.textContent = '';
            username.focus();
          } catch (error) {
            console.warn('[auth] signup username suggestion failed', {
              code: error?.code || error?.error_code || '',
              status: error?.status || 0,
            });
            showAuthNotice(authError(error), () => form.requestSubmit());
          } finally {
            submit.disabled = false;
            signInMode.disabled = false;
            signUpMode.disabled = false;
            google.disabled = false;
            forgotPassword.disabled = mode === 'signup';
            magicLink.disabled = mode === 'signup';
            delete submit.dataset.loading;
          }
          return;
        }
        try {
          const sb = await supabase();
          let result;
          let identity = null;
          const normalizedEmail = normalizeAuthEmail(email.value);
          if (mode === 'signup') {
            const phoneDigits = normalizePhoneDigits(phone.value);
            const normalizedPhone = `+${phoneDigits}`;
            identity = await registrationIdentity(sb, {
              email: normalizedEmail,
              requestedUsername: username.value,
              requestedDisplayName: displayNameFromEmail(normalizeAuthEmail(email.value)),
              suggestConflicts: true,
            });
            if (identity.suggestions?.length) {
              showUsernameSuggestions(identity.suggestions, identity.suggestionReason);
              return;
            }
            renderUsernameSuggestions([]);
            savePendingEmailOtp({
              email: normalizedEmail,
              fullName: identity.displayName,
              username: identity.username,
              phone: phoneDigits,
              resendAvailableAt: Date.now() + EMAIL_OTP_COOLDOWN_MS,
            });
            result = await sb.auth.signUp({
              email: normalizedEmail,
              password: password.value,
              options: {
                emailRedirectTo: authCallbackRedirectTo(),
                data: {
                  username: identity.username,
                  full_name: identity.displayName,
                  display_name: identity.displayName,
                  name: identity.displayName,
                  username_auto_generated: identity.usernameAutoGenerated,
                  mw_phone: normalizedPhone,
                  whatsapp_phone: normalizedPhone,
                  phone_digits: phoneDigits,
                },
              },
            });
          } else {
            result = await sb.auth.signInWithPassword({ email: normalizedEmail, password: password.value });
          }
          const { data, error } = result;
          if (error) throw error;
          if (mode === 'signup' && data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
            if (data.user.email_confirmed_at || data.user.confirmed_at) {
              clearPendingEmailOtp();
              showAuthNotice(t('authEmailAlreadyRegistered'), () => {
                setMode('signin');
                password.focus();
              }, 'authModeSignIn');
              return;
            }
            await openPendingSignupOtp();
            return;
          }
          if (mode === 'signup') {
            if (!data.user?.id || !identity) throw new Error(t('authGenericError'));
            savePendingEmailOtp({
              email: normalizedEmail,
              fullName: identity.displayName,
              username: identity.username,
              phone: normalizePhoneDigits(phone.value),
              userId: data.user.id,
              resendAvailableAt: Date.now() + EMAIL_OTP_COOLDOWN_MS,
            });
            password.value = '';
            phone.value = '';
            if (data.user.email_confirmed_at || data.user.confirmed_at) {
              if (data.session) await ensureUserProfile(sb, data.user, identity);
              clearPendingEmailOtp();
              message.textContent = '';
              this.sheet.close();
              toast(t('accountCreated'));
              return;
            }
            this.sheet.close();
            dispatchEvent(new CustomEvent('mw:email-otp-required'));
            return;
          }
          password.value = '';
          message.textContent = '';
          this.sheet.close();
          toast(mode === 'signup' ? t('accountCreated') : '✓');
        } catch (error) {
          console.warn('[auth] signup or sign-in failed', {
            code: error?.code || error?.error_code || '',
            status: error?.status || 0,
          });
          const detail = String([error?.message, error?.details, error?.hint]
            .filter(value => typeof value === 'string' && value.trim()).join(' ') || authError(error))
            .replace(/\b(?:null|undefined)\b/gi, '').replace(/\s+/g, ' ').trim();
          const phoneConflict = mode === 'signup' && (
            error?.constraint === 'mw_account_private_phone_idx'
            || /mw_phone_already_registered|mw_account_private_phone_idx|phone.{0,30}already registered/i.test(detail)
          );
          if (phoneConflict || (mode === 'signup' && /database error saving new user/i.test(detail))) {
            try { clearPendingEmailOtp(); }
            catch (clearError) { console.error('[auth] rejected signup pending state could not be cleared', clearError); }
            phoneError.textContent = t(phoneConflict ? 'authPhoneAlreadyRegistered' : 'authPhoneCouldNotBeVerified');
            phone.setAttribute('aria-invalid', 'true');
            showAuthNotice(phoneError.textContent, () => phone.focus());
            return;
          }
          if (mode === 'signup' && (isDuplicateEmailError(error)
            || String(error?.code || error?.error_code || '').toLowerCase() === 'email_not_confirmed'
            || /email not confirmed|email address.*not confirmed/i.test(detail))) {
            await openPendingSignupOtp();
            return;
          }
          toast(detail || authError(error));
          showAuthNotice(authError(error), () => {
            if (isDuplicateEmailError(error)) {
              try { clearPendingEmailOtp(); }
              catch (clearError) { console.error('[auth] duplicate-email pending state could not be cleared', clearError); }
              setMode('signin');
              password.focus();
            } else form.requestSubmit();
          }, isDuplicateEmailError(error) ? 'authModeSignIn' : 'authTryAgain');
        } finally {
          submit.disabled = false;
          signInMode.disabled = false;
          signUpMode.disabled = false;
          google.disabled = false;
          forgotPassword.disabled = mode === 'signup';
          magicLink.disabled = mode === 'signup';
          delete submit.dataset.loading;
        }
      },
    },
    signupProgress,
    modeSwitcher,
    signupBack,
    subtitle,
    usernameWrap,
    phoneWrap,
    emailWrap,
    passwordWrap,
    forgotPassword,
    magicLink,
    submit,
    message,
    authDivider,
    google,
    policyLink);
    this.sheet.panel.append(close);
    const languageSheet = new Sheet({ title: t('language'), className: 'language-sheet' });
    const languageButton = h('button', {
      class: 'auth-language-button', type: 'button', 'aria-haspopup': 'dialog',
      onclick: () => languageSheet.open(),
    }, h('span', { 'aria-hidden': 'true' }, '🌐'),
    h('span', { 'data-language-name': true }, languages.find(item => item.code === lang)?.name || 'English'),
    h('span', { class: 'auth-language-chevron', 'aria-hidden': 'true' }, '⌄'));
    languageSheet.body.classList.add('language-options');
    for (const item of languages) {
      languageSheet.body.append(h('button', {
        class: 'language-option',
        type: 'button',
        'data-lang-choice': item.code,
        'aria-pressed': String(item.code === lang),
        onclick: () => setLanguage(item.code),
      }, h('span', {}, item.name), h('span', { class: 'language-option-check', 'aria-hidden': 'true' }, item.code === lang ? '✓' : '')));
    }
    this.sheet.body.append(form, languageButton);
  }
  open(mode = 'signin', { email = '' } = {}) {
    this.setMode(mode === 'signup' ? 'signup' : 'signin');
    this.prefillEmail(email);
    this.sheet.open();
  }
}
