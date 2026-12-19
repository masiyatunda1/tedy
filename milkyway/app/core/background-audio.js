const mediaElements = new Set();
const externalMedia = new Set();
const audioRooms = new Map();
const audioContexts = new Set();
let appInactive = document.visibilityState === 'hidden';
let stopTimer = 0;
let nativePlugin;
let nativePluginResolved = false;
let syncQueue = Promise.resolve();
let lastNativeState = '';

function isMediaElement(value) {
  return value?.tagName === 'AUDIO' || value?.tagName === 'VIDEO';
}

function nativeAudioPlugin() {
  if (nativePluginResolved) return nativePlugin;
  nativePluginResolved = true;
  const capacitor = globalThis.Capacitor;
  if (!capacitor?.isNativePlatform?.()) return null;
  nativePlugin = capacitor.Plugins?.MilkyWayNative || capacitor.registerPlugin?.('MilkyWayNative') || null;
  return nativePlugin;
}

function currentState() {
  return {
    mediaActive: mediaElements.size > 0 || externalMedia.size > 0 || audioRooms.size > 0,
    microphoneActive: [...audioRooms.values()].some(room => room.microphoneActive),
  };
}

function syncNativeAudio(force = false) {
  const plugin = nativeAudioPlugin();
  if (!plugin?.syncBackgroundAudio) return;
  const state = currentState();
  const signature = `${state.mediaActive}:${state.microphoneActive}`;
  if (!force && signature === lastNativeState) return;
  lastNativeState = signature;
  syncQueue = syncQueue.catch(() => {}).then(() => plugin.syncBackgroundAudio(state)).catch(error => {
    if (lastNativeState === signature) lastNativeState = '';
    console.warn('[audio] Android background audio service could not be updated', error);
  });
}

function scheduleNativeSync() {
  clearTimeout(stopTimer);
  const state = currentState();
  if (state.mediaActive || state.microphoneActive) {
    syncNativeAudio();
    return;
  }
  stopTimer = setTimeout(() => syncNativeAudio(), 1200);
}

function onMediaPlay(event) {
  if (!isMediaElement(event.target)) return;
  mediaElements.add(event.target);
  scheduleNativeSync();
}

function onMediaPause(event) {
  if (!isMediaElement(event.target)) return;
  if (!appInactive || event.target.ended) mediaElements.delete(event.target);
  scheduleNativeSync();
}

function onMediaFinished(event) {
  if (!isMediaElement(event.target)) return;
  mediaElements.delete(event.target);
  scheduleNativeSync();
}

export function setBackgroundMediaActive(key, active) {
  if (!key) return;
  if (active) externalMedia.add(String(key));
  else externalMedia.delete(String(key));
  scheduleNativeSync();
}

export function setBackgroundRoomState(key, { active, microphoneActive = false, resume = null } = {}) {
  if (!key) return;
  const id = String(key);
  if (active) audioRooms.set(id, { microphoneActive: Boolean(microphoneActive), resume });
  else audioRooms.delete(id);
  scheduleNativeSync();
}

export function registerBackgroundAudioContext(context) {
  if (!context?.resume) return () => {};
  audioContexts.add(context);
  const onStateChange = () => {
    if (context.state === 'closed') audioContexts.delete(context);
    else if (context.state === 'suspended' && !appInactive) {
      context.resume().catch(error => console.warn('[audio] AudioContext could not resume', error));
    }
  };
  context.addEventListener?.('statechange', onStateChange);
  return () => {
    audioContexts.delete(context);
    context.removeEventListener?.('statechange', onStateChange);
  };
}

export function setBackgroundAppActive(active) {
  appInactive = !active;
  if (active) resumeBackgroundAudio();
  else scheduleNativeSync();
}

export function resumeBackgroundAudio() {
  if (document.visibilityState === 'visible') appInactive = false;
  for (const context of audioContexts) {
    if (context.state === 'suspended') {
      context.resume().catch(error => console.warn('[audio] AudioContext could not resume', error));
    } else if (context.state === 'closed') audioContexts.delete(context);
  }
  for (const element of mediaElements) {
    if (!element.ended && element.paused) {
      element.play().catch(error => {
        if (error?.name !== 'NotAllowedError') console.warn('[audio] Background media could not resume', error);
      });
    }
  }
  for (const room of audioRooms.values()) {
    try {
      const resumed = room.resume?.();
      resumed?.catch?.(error => console.warn('[audio] LiveKit audio could not resume', error));
    } catch (error) {
      console.warn('[audio] LiveKit audio could not resume', error);
    }
  }
  syncNativeAudio(true);
}

document.addEventListener('play', onMediaPlay, true);
document.addEventListener('playing', onMediaPlay, true);
document.addEventListener('pause', onMediaPause, true);
document.addEventListener('ended', onMediaFinished, true);
document.addEventListener('emptied', onMediaFinished, true);
document.addEventListener('visibilitychange', () => {
  setBackgroundAppActive(document.visibilityState === 'visible');
});
window.addEventListener('blur', () => setBackgroundAppActive(false));
window.addEventListener('focus', () => {
  if (document.visibilityState === 'visible') setBackgroundAppActive(true);
});
window.addEventListener('pagehide', () => setBackgroundAppActive(false));
window.addEventListener('pageshow', () => setBackgroundAppActive(true));
