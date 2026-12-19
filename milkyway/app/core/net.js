// Network + session layer.
//  - The signed-in session is read synchronously from localStorage at startup (same key supabase-js uses, so the
//    site pages and this shell share one login). No network call is needed to know who the user is.
//  - supabase-js is only loaded when idle or when a token must be refreshed / realtime is needed.
//  - api() and rest() are thin fetch wrappers with timeouts, auth, one retry after a token refresh,
//    and online/offline tracking that the sync engine listens to.
import { config } from '../config.js';

// Older Android WebViews / iOS < 16 have no AbortSignal.timeout / AbortSignal.any; without them every request
// failed before it was sent ("AbortSignal.timeout is not a function"). Small polyfills keep timeouts working.
if (typeof AbortSignal !== 'undefined') {
  if (typeof AbortSignal.timeout !== 'function') {
    AbortSignal.timeout = ms => {
      const controller = new AbortController();
      setTimeout(() => {
        let reason;
        try { reason = new DOMException('The request timed out.', 'TimeoutError'); } catch { reason = Object.assign(new Error('The request timed out.'), { name: 'TimeoutError' }); }
        controller.abort(reason);
      }, ms);
      return controller.signal;
    };
  }
  if (typeof AbortSignal.any !== 'function') {
    AbortSignal.any = signals => {
      const controller = new AbortController();
      for (const signal of signals) {
        if (signal.aborted) { controller.abort(signal.reason); break; }
        signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true });
      }
      return controller.signal;
    };
  }
}
import { bus, idle } from './events.js';
import { loadSupabase } from './sdk.js';
import { emailOtpRequired } from './pending-email-otp.js';

export const AUTHENTICATION_REQUIRED_EVENT = 'mw:authentication-required';

export const isMissingTable = (error, table) => {
  const name = String(table || '').trim().toLowerCase();
  const message = String(error?.message || '').toLowerCase();
  return Boolean(name && message.includes(name)
    && (/could not find the table|schema cache|does not exist/i.test(message)
      || ['42P01', 'PGRST205'].includes(String(error?.code || ''))));
};

export const isMissingColumn = (error, column) => {
  const name = String(column || '').trim().toLowerCase();
  const message = `${error?.message || ''} ${error?.details || ''}`.toLowerCase();
  return Boolean(name && message.includes(name)
    && (['42703', 'PGRST204', 'PGRST100'].includes(String(error?.code || ''))
      || /schema cache|does not exist|could not find.*column/i.test(message)));
};

const projectRef = new URL(config.supabase.url).hostname.split('.')[0];
const SESSION_KEY = `sb-${projectRef}-auth-token`;
const PASSWORD_RECOVERY_PENDING_KEY = 'mw_password_recovery_pending';
const PASSWORD_RECOVERY_PENDING_TTL = 24 * 60 * 60 * 1000;
const NATIVE_OAUTH_CALLBACK = 'com.masiyatunda.milkyway://auth/callback';
let passwordRecoveryNotified = false;
const receivedNativeOAuthCallbacks = new Set();

function notifyPasswordRecovery() {
  if (passwordRecoveryNotified) return;
  passwordRecoveryNotified = true;
  clearPasswordRecoveryPending();
  dispatchEvent(new Event('mw:password-recovery'));
}

function hasPendingPasswordRecovery() {
  try {
    const savedAt = localStorage.getItem(PASSWORD_RECOVERY_PENDING_KEY);
    if (!savedAt) return false;
    const requestedAt = Number(savedAt);
    const pending = Number.isFinite(requestedAt) && requestedAt <= Date.now()
      && Date.now() - requestedAt <= PASSWORD_RECOVERY_PENDING_TTL;
    if (!pending) localStorage.removeItem(PASSWORD_RECOVERY_PENDING_KEY);
    return pending;
  } catch (error) {
    console.warn('[auth] password recovery state could not be read', error);
    return false;
  }
}

export function markPasswordRecoveryPending() {
  try {
    localStorage.setItem(PASSWORD_RECOVERY_PENDING_KEY, String(Date.now()));
  } catch (error) {
    console.warn('[auth] password recovery state could not be saved', error);
  }
}

export function clearPasswordRecoveryPending() {
  try {
    localStorage.removeItem(PASSWORD_RECOVERY_PENDING_KEY);
  } catch (error) {
    console.warn('[auth] password recovery state could not be cleared', error);
  }
}

function locationHasOAuthCallback(address = location) {
  const query = new URLSearchParams(address.search);
  const hash = new URLSearchParams(String(address.hash || '').replace(/^#/, ''));
  return query.has('code') || query.has('error') || hash.has('access_token')
    || query.has('error_description') || hash.has('refresh_token') || hash.has('error') || hash.has('error_description');
}

function callbackErrorDetail(address = location) {
  const query = new URLSearchParams(address.search);
  const hash = new URLSearchParams(String(address.hash || '').replace(/^#/, ''));
  const code = query.get('error') || hash.get('error') || '';
  const message = query.get('error_description') || hash.get('error_description') || code;
  return message ? { message, code } : null;
}

function nativeOAuthBridge() {
  const capacitor = globalThis.Capacitor;
  if (!capacitor?.isNativePlatform?.()) return null;
  return capacitor.Plugins?.MilkyWayNative || capacitor.registerPlugin?.('MilkyWayNative') || null;
}

function isPasswordRecoveryAppLink(address) {
  const hash = new URLSearchParams(address.hash.replace(/^#/, ''));
  const isRecoveryCallback = address.searchParams.get('flow') === 'recovery'
    || address.searchParams.get('type') === 'recovery'
    || hash.get('type') === 'recovery'
    || (address.searchParams.has('code') && hasPendingPasswordRecovery());
  const hasCallbackData = address.searchParams.has('code')
    || hash.has('access_token')
    || address.searchParams.has('error')
    || address.searchParams.has('error_description')
    || hash.has('error')
    || hash.has('error_description');
  return address.protocol === 'https:'
    && address.hostname === 'www.masiyatunda.com'
    && (address.pathname === '/milkyway/' || address.pathname === '/milkyway')
    && isRecoveryCallback
    && hasCallbackData;
}

async function completeNativeOAuthCallback(value) {
  let address;
  try { address = new URL(String(value || '')); }
  catch { throw new Error('The Android sign-in callback URL is invalid.'); }
  const isCustomSchemeCallback = address.protocol === 'com.masiyatunda.milkyway:'
    && address.host === 'auth' && address.pathname === '/callback';
  const isRecoveryAppLink = isPasswordRecoveryAppLink(address);
  if (!isCustomSchemeCallback && !isRecoveryAppLink) {
    throw new Error('The Android sign-in callback URL is not recognized.');
  }

  const query = address.searchParams;
  const hash = new URLSearchParams(address.hash.replace(/^#/, ''));
  const recoveringPassword = isRecoveryAppLink || query.get('flow') === 'recovery';
  console.info('[auth] Auth callback arrived', {
    platform: 'android',
    hasCode: query.has('code'),
    hasAccessToken: hash.has('access_token'),
    hasRefreshToken: hash.has('refresh_token'),
  });
  const callbackError = query.get('error_description') || query.get('error')
    || hash.get('error_description') || hash.get('error');
  if (callbackError) {
    throw Object.assign(new Error(callbackError), { code: query.get('error') || hash.get('error') || '' });
  }

  const sb = await supabase();
  if (query.has('code')) {
    const { data, error } = await sb.auth.exchangeCodeForSession(query.get('code'));
    if (error) throw error;
    updateSession(data?.session || null, 'OAUTH_CALLBACK');
    console.info('[auth] Android callback code exchanged', { signedIn: Boolean(data?.session?.user?.id) });
    if (recoveringPassword && data?.session?.user?.id) notifyPasswordRecovery();
    return;
  }

  const accessToken = hash.get('access_token');
  const refreshToken = hash.get('refresh_token');
  if (accessToken && refreshToken) {
    const { data, error } = await sb.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
    if (error) throw error;
    updateSession(data?.session || null, 'OAUTH_CALLBACK');
    console.info('[auth] Android callback tokens stored', { signedIn: Boolean(data?.session?.user?.id) });
    if (data?.session?.user?.id && (recoveringPassword || hash.get('type') === 'recovery')) notifyPasswordRecovery();
    return;
  }
  throw new Error('The Android sign-in callback did not contain an authorization code.');
}

function receiveNativeOAuthCallback(value) {
  const callbackUrl = typeof value === 'string' ? value : value?.url;
  if (!callbackUrl) return false;
  let address;
  try { address = new URL(callbackUrl); }
  catch { return false; }
  const isCustomSchemeCallback = address.protocol === 'com.masiyatunda.milkyway:'
    && address.host === 'auth' && address.pathname === '/callback';
  if (!isCustomSchemeCallback && !isPasswordRecoveryAppLink(address)) return false;
  if (receivedNativeOAuthCallbacks.has(callbackUrl)) return true;
  receivedNativeOAuthCallbacks.add(callbackUrl);
  void completeNativeOAuthCallback(callbackUrl).catch(error => {
    console.error('[auth] Android auth callback could not be completed', error);
    dispatchEvent(new CustomEvent('mw:auth-callback-error', {
      detail: { message: error?.message || '', code: error?.code || '', status: error?.status || 0 },
    }));
  });
  return true;
}
globalThis.__handleNativeAuthCallback = receiveNativeOAuthCallback;

const webOAuthCallback = !nativeOAuthBridge() && locationHasOAuthCallback();
const webPasswordRecoveryCallback = !nativeOAuthBridge()
  && (new URLSearchParams(location.search).get('flow') === 'recovery'
    || new URLSearchParams(location.search).get('type') === 'recovery'
    || new URLSearchParams(location.hash.replace(/^#/, '')).get('type') === 'recovery'
    || (new URLSearchParams(location.search).has('code') && hasPendingPasswordRecovery()));
if (webOAuthCallback) {
  const query = new URLSearchParams(location.search);
  const hash = new URLSearchParams(location.hash.replace(/^#/, ''));
  console.info('[auth] OAuth callback arrived', {
    platform: 'web',
    origin: location.origin,
    hasCode: query.has('code'),
    hasAccessToken: hash.has('access_token'),
    hasRefreshToken: hash.has('refresh_token'),
  });
}

addEventListener('mw:oauth-callback', event => {
  receiveNativeOAuthCallback(event.detail?.url || event.detail);
});

const nativeBridge = nativeOAuthBridge();
if (nativeBridge?.getOAuthCallback) {
  nativeBridge.getOAuthCallback()
    .then(result => { if (result?.url) receiveNativeOAuthCallback(result.url); })
    .catch(error => console.error('[auth] Could not read the Android sign-in callback', error));
}

function readStoredSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw);
    const session = value?.currentSession || value;
    return session?.access_token && session?.user?.id ? session : null;
  } catch { return null; }
}

let session = readStoredSession();
let client = null;
let clientPromise = null;

function isGoogleOAuthUser(user) {
  const metadata = user?.app_metadata || {};
  return metadata.provider === 'google'
    || (Array.isArray(metadata.providers) && metadata.providers.includes('google'));
}

function updateSession(next, event) {
  const beforeId = session?.user?.id || null;
  const beforeAuthorized = auth.signedIn();
  session = next || null;
  const userId = session?.user?.id || null;
  const identityChanged = userId !== beforeId;
  if (identityChanged) console.info('[auth] session identity changed', { previousUserId: beforeId, userId, event });
  if (identityChanged || auth.signedIn() !== beforeAuthorized || event === 'SIGNED_OUT' || event === 'SIGNED_IN') {
    bus.emit('auth', auth.user);
  }
}

export const auth = {
  get user() { return session?.user || null; },
  get userId() { return session?.user?.id || null; },
  hasSession: () => Boolean(session?.user?.id),
  get googleAuthenticated() { return isGoogleOAuthUser(session?.user); },
  get name() {
    const meta = session?.user?.user_metadata || {};
    return meta.display_name || meta.full_name || session?.user?.email?.split('@')[0] || 'Guest';
  },
  signedIn: () => Boolean(session?.user?.id && session?.access_token && !emailOtpRequired(session.user)),
};

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function requestAddress(input) {
  if (typeof input === 'string' || input instanceof URL) return new URL(input, location.origin);
  if (typeof Request !== 'undefined' && input instanceof Request) return new URL(input.url);
  return new URL(String(input), location.origin);
}

function isProtectedMutation(address, method) {
  if (!MUTATING_METHODS.has(String(method || 'GET').toUpperCase())) return false;
  if (address.origin === location.origin && address.pathname.startsWith('/api/')) return true;
  if (address.origin !== new URL(config.supabase.url).origin) return false;
  if (address.pathname === '/rest/v1/mw_profiles') return false;
  return address.pathname.startsWith('/rest/v1/')
    || address.pathname.startsWith('/storage/v1/object/')
    || address.pathname.startsWith('/functions/v1/');
}

function enforceAuthenticatedMutation(input, method) {
  const address = requestAddress(input);
  if (!isProtectedMutation(address, method) || auth.signedIn()) return;
  if (emailOtpRequired(auth.user)) dispatchEvent(new CustomEvent('mw:email-otp-required'));
  else dispatchEvent(new CustomEvent(AUTHENTICATION_REQUIRED_EVENT, {
    detail: { reason: 'signin', path: address.pathname },
  }));
  const error = new Error('Sign in or create an account to continue.');
  error.name = 'AuthenticationRequiredError';
  error.status = 401;
  error.code = 'AUTHENTICATION_REQUIRED';
  throw error;
}

/** The shared supabase-js client (lazy). Keeps `session` in sync and announces auth changes. */
export function supabase() {
  if (client) return Promise.resolve(client);
  clientPromise ||= loadSupabase().then(sdk => {
    const createdClient = sdk.createClient(config.supabase.url, config.supabase.anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storage: window.localStorage,
      },
      global: { fetch: supabaseFetch },
      realtime: { params: { eventsPerSecond: 20 } },
    });
    client = createdClient;
    createdClient.auth.onAuthStateChange((event, next) => {
      console.info('[auth] onAuthStateChange', {
        event,
        userId: next?.user?.id || null,
        signedIn: Boolean(next?.user?.id && next?.access_token),
      });
      // Preserve the synchronously read session until Supabase resolves its initial session.
      if (next || event !== 'INITIAL_SESSION' || !session) updateSession(next, event);
      if (event === 'PASSWORD_RECOVERY' && next?.user?.id) notifyPasswordRecovery();
    });
    console.info('[auth] getSession starting', { origin: location.origin });
    return createdClient.auth.getSession().then(({ data, error }) => {
      const callbackError = callbackErrorDetail();
      if (callbackError) {
        console.warn('[auth] callback returned an error', callbackError);
        dispatchEvent(new CustomEvent('mw:auth-callback-error', { detail: callbackError }));
      }
      if (error) {
        console.error('[auth] getSession failed', error);
        return createdClient;
      }
      updateSession(data?.session || null, 'GET_SESSION');
      console.info('[auth] getSession completed', {
        signedIn: auth.signedIn(),
        userId: auth.userId,
        sdkReturnedSession: Boolean(data?.session?.user?.id),
      });
      if (webPasswordRecoveryCallback && auth.signedIn()) notifyPasswordRecovery();
      return createdClient;
    });
  }).catch(error => { clientPromise = null; throw error; });
  return clientPromise;
}

export function passwordRecoveryRedirectTo() {
  return new URL('/milkyway/?flow=recovery', 'https://www.masiyatunda.com').href;
}

export function authCallbackRedirectTo() {
  return nativeOAuthBridge()
    ? NATIVE_OAUTH_CALLBACK
    : new URL('/milkyway/', location.origin).href;
}

export async function beginGoogleOAuth() {
  const sb = await supabase();
  const bridge = nativeOAuthBridge();
  const redirectTo = bridge ? NATIVE_OAUTH_CALLBACK : new URL('/milkyway/', location.origin).href;
  console.info('[auth] Google OAuth starting', {
    platform: bridge ? 'android' : 'web',
    redirectTo,
  });
  const { data, error } = await sb.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo,
      queryParams: { prompt: 'select_account' },
      ...(bridge ? { skipBrowserRedirect: true } : {}),
    },
  });
  if (error) throw error;
  if (!bridge) return;
  if (!data?.url) throw new Error('Google sign-in did not return an authorization URL.');
  const authorizationUrl = new URL(data.url);
  if (authorizationUrl.protocol !== 'https:'
    || authorizationUrl.origin !== new URL(config.supabase.url).origin
    || authorizationUrl.pathname !== '/auth/v1/authorize'
    || authorizationUrl.searchParams.get('provider') !== 'google'
    || authorizationUrl.searchParams.get('redirect_to') !== redirectTo) {
    throw new Error('Google sign-in returned an unrecognized authorization URL.');
  }
  if (typeof bridge.openGoogleAuthTab !== 'function') {
    throw new Error('In-app Google sign-in is unavailable in this app version.');
  }
  console.info('[auth] Opening Google sign-in in an in-app tab');
  await bridge.openGoogleAuthTab({ url: authorizationUrl.href });
}

// Other tabs signing in/out.
addEventListener('storage', event => {
  if (event.key !== SESSION_KEY) return;
  updateSession(readStoredSession());
});

/** A valid access token, refreshing through supabase-js only when the stored one is about to expire. */
export async function accessToken({ force = false } = {}) {
  if (!session) return null;
  const now = Math.floor(Date.now() / 1000);
  if (!force && session.expires_at && session.expires_at - now > 60) return session.access_token;
  try {
    const sb = await supabase();
    const result = force ? await sb.auth.refreshSession() : await sb.auth.getSession();
    if (!result.error) {
      updateSession(result.data?.session || null);
    } else if (force && result.error.status === 400 && /invalid.?grant|refresh token/i.test(result.error.message || '')) {
      try { await sb.auth.signOut({ scope: 'local' }); }
      finally { updateSession(null); }
    } else throw result.error;
  } catch (error) {
    if (!isNetworkError(error)) throw error;
  }
  return session?.access_token || null;
}

// ---- Connectivity ---------------------------------------------------------------------------------------------
let online = navigator.onLine !== false;
const setOnline = value => {
  const next = value && navigator.onLine !== false;
  if (next === online) return;
  online = next;
  bus.emit(next ? 'online' : 'offline');
};
addEventListener('online', () => setOnline(true));
addEventListener('offline', () => setOnline(false));
export const isOnline = () => online && navigator.onLine !== false;

const NETWORK_ERROR = /failed to fetch|fetch failed|networkerror|load failed|network request failed|timeout|timed out|aborted|signal is aborted/i;
export const isNetworkError = error => error?.name === 'TimeoutError' || error?.name === 'AbortError' || error?.name === 'NetworkError' || NETWORK_ERROR.test(String(error?.message || ''));
const isConnectivityError = error => error?.name !== 'TimeoutError' && error?.name !== 'AbortError'
  && (error?.name === 'NetworkError' || /failed to fetch|fetch failed|networkerror|load failed|network request failed/i.test(String(error?.message || '')));
const RETRYABLE_READ_METHODS = new Set(['GET', 'HEAD']);
const RETRYABLE_SERVER_STATUSES = new Set([502, 503, 504]);
const READ_RETRY_DELAY_MS = 300;
const cancelledRequestError = () => {
  try { return new DOMException('The request was cancelled.', 'AbortError'); }
  catch { return Object.assign(new Error('The request was cancelled.'), { name: 'AbortError' }); }
};

function waitBeforeRetry(signal) {
  if (signal?.aborted) return Promise.reject(signal.reason || cancelledRequestError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, READ_RETRY_DELAY_MS);
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(signal.reason || cancelledRequestError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function supabaseFetch(input, init = {}) {
  const method = init.method || (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET');
  enforceAuthenticatedMutation(input, method);
  const retryableRead = RETRYABLE_READ_METHODS.has(String(method).toUpperCase())
    && requestAddress(input).pathname.startsWith('/rest/v1/');
  for (let attempt = 0; ; attempt++) {
    const timeoutSignal = retryableRead ? AbortSignal.timeout(12_000) : null;
    const signal = timeoutSignal
      ? init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal
      : init.signal;
    try {
      const response = await fetch(input, { ...init, ...(signal ? { signal } : {}), cache: 'no-store' });
      setOnline(true);
      return response;
    } catch (error) {
      if (init.signal?.aborted) throw error;
      if (retryableRead && attempt < 1 && isNetworkError(error)) {
        await waitBeforeRetry(init.signal);
        continue;
      }
      if (isConnectivityError(error)) setOnline(false);
      throw error;
    }
  }
}

export class HttpError extends Error {
  constructor(status, message, metadata = {}) {
    super(message);
    this.status = status;
    this.code = metadata.code || '';
    this.details = metadata.details || '';
    this.hint = metadata.hint || '';
  }
}

async function send(url, options = {}, retried = false, networkRetries = 0) {
  const { method = 'GET', body, headers = {}, timeout = 10000, authed = true, signal, cache } = options;
  enforceAuthenticatedMutation(url, method);
  const token = authed ? await accessToken() : null;
  const init = {
    method,
    headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
  };
  if (cache) init.cache = cache;
  if (token) init.headers.Authorization = `Bearer ${token}`;
  let response;
  try { response = await fetch(url, init); }
  catch (error) {
    if (signal?.aborted) throw error; // cancelled by the caller on purpose
    if (!isNetworkError(error)) throw error;
    if (RETRYABLE_READ_METHODS.has(String(method).toUpperCase()) && networkRetries < 1) {
      await waitBeforeRetry(signal);
      return send(url, options, retried, networkRetries + 1);
    }
    if (isConnectivityError(error)) setOnline(false);
    throw error;
  }
  setOnline(true);
  if (response.status === 401 && token && !retried) {
    await accessToken({ force: true });
    return send(url, options, true, networkRetries);
  }
  const type = response.headers.get('content-type') || '';
  const data = /json/.test(type) ? await response.json().catch(() => null) : null;
  if (!response.ok) {
    const message = [data?.message || data?.error, data?.details, data?.hint].filter(Boolean).join(' — ');
    if (RETRYABLE_READ_METHODS.has(String(method).toUpperCase())
      && RETRYABLE_SERVER_STATUSES.has(response.status) && networkRetries < 1) {
      await waitBeforeRetry(signal);
      return send(url, options, retried, networkRetries + 1);
    }
    throw new HttpError(response.status, message || `HTTP ${response.status}`, data || {});
  }
  // A static host answering an API route with its HTML page is "unavailable", not success.
  if (data === null && /html/.test(type)) throw new HttpError(502, 'Service returned an invalid response.');
  return data;
}

/** Site API (/api/…). */
export const api = (path, options) => send(path, options);

/** Supabase PostgREST, as the signed-in user. rest('mw_signals', { method:'POST', body:{…} }) */
export const rest = (path, { prefer = 'return=minimal', ...options } = {}) =>
  send(`${config.supabase.url}/rest/v1/${path}`, { ...options, headers: { apikey: config.supabase.anonKey, Prefer: prefer, ...(options.headers || {}) } });

// Warm supabase-js once the app is idle (token refresh + realtime later cost nothing on the critical path).
if (session) idle(() => supabase().catch(() => {}), 4000);
if (webOAuthCallback || webPasswordRecoveryCallback) {
  supabase().catch(error => console.error('[auth] Auth callback session initialization failed', error));
}
