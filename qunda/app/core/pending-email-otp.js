import { normalizeAuthEmail } from './auth-errors.js';

const STORAGE_KEY = 'mw_pending_email_otp';

export function getPendingEmailOtp() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const pending = JSON.parse(raw);
    const email = normalizeAuthEmail(pending?.email);
    if (!email.includes('@') || !pending || typeof pending !== 'object') {
      localStorage.removeItem(STORAGE_KEY);
      return null;
    }
    return {
      email,
      fullName: String(pending.fullName || '').slice(0, 80),
      username: String(pending.username || '').slice(0, 20),
      phone: String(pending.phone || '').slice(0, 16),
      userId: String(pending.userId || ''),
      resendAvailableAt: Number(pending.resendAvailableAt) || 0,
    };
  } catch (error) {
    console.warn('[auth] pending email verification state could not be read', error);
    return null;
  }
}

export function savePendingEmailOtp(value) {
  const pending = {
    email: normalizeAuthEmail(value?.email),
    fullName: String(value?.fullName || '').slice(0, 80),
    username: String(value?.username || '').slice(0, 20),
    phone: String(value?.phone || '').replace(/\D/g, '').slice(0, 15),
    userId: String(value?.userId || ''),
    resendAvailableAt: Number(value?.resendAvailableAt) || 0,
  };
  if (!pending.email.includes('@') || !pending.username || !pending.phone) {
    throw new Error('Pending email verification details are incomplete.');
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(pending));
  } catch (error) {
    console.error('[auth] pending email verification state could not be saved', error);
    throw new Error('Email verification could not be started on this device. Enable local storage and try again.');
  }
  return pending;
}

export function updatePendingEmailOtp(patch) {
  const pending = getPendingEmailOtp();
  if (!pending) throw new Error('There is no pending email verification.');
  return savePendingEmailOtp({ ...pending, ...patch });
}

export function clearPendingEmailOtp() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (error) {
    console.error('[auth] pending email verification state could not be cleared', error);
    throw new Error('Email verification state could not be cleared on this device.');
  }
}

export function emailOtpRequired(user) {
  const pending = getPendingEmailOtp();
  if (!pending) return false;
  const email = normalizeAuthEmail(user?.email);
  return !email || email === pending.email;
}
