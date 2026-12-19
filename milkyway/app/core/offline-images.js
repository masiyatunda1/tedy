import { config } from '../config.js';

const DATABASE = 'mw-offline-images-v1';
const STORE = 'images';
const NATIVE_DIRECTORY = 'offline-images';
const NATIVE_INDEX = `${NATIVE_DIRECTORY}/index.json`;
const NATIVE_MAX_BYTES = 128 * 1024 * 1024;
const WEB_MAX_BYTES = 96 * 1024 * 1024;
const MAX_IMAGE_BYTES = 24 * 1024 * 1024;
const MAX_IMAGES = 300;
const WEB_CACHE = 'mw-offline-viewed-images-v1';
const VIDEO_CACHE = 'mw-offline-viewed-videos-v1';
const MAX_VIDEO_BYTES = 180 * 1024 * 1024;
const MAX_VIDEOS = 24;
const MIME_EXTENSIONS = new Map([
  ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'], ['image/gif', 'gif'],
  ['image/avif', 'avif'], ['image/bmp', 'bmp'], ['image/heic', 'heic'], ['image/heif', 'heif'],
  ['image/tiff', 'tiff'], ['image/svg+xml', 'svg'],
]);

let databasePromise;
let nativeIndexPromise;
let nativeQueue = Promise.resolve();
const pendingSaves = new Map();
const savedUrls = new Set();
const objectUrls = new Map();

function isPublicImageUrl(value) {
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol)) return false;
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(url.hostname)) return false;
    if (/\/storage\/v1\/object\/sign\//i.test(url.pathname)) return false;
    if (url.origin === config.supabase.url && !url.pathname.startsWith('/storage/v1/object/public/')) return false;
    return !['token', 'access_token', 'signature', 'sig'].some(key => url.searchParams.has(key));
  } catch {
    return false;
  }
}

function nativeFilesystem() {
  try {
    const capacitor = window.Capacitor;
    if (!capacitor?.isNativePlatform?.()) return null;
    const filesystem = capacitor.Plugins?.Filesystem || capacitor.registerPlugin?.('Filesystem');
    return filesystem ? { capacitor, filesystem } : null;
  } catch (error) {
    console.warn('[offline-images] native filesystem plugin is unavailable', error);
    return null;
  }
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Offline image cache request failed.'));
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error || new Error('Offline image cache transaction failed.'));
    transaction.onabort = () => reject(transaction.error || new Error('Offline image cache transaction was aborted.'));
  });
}

function openDatabase() {
  if (!('indexedDB' in window)) return Promise.resolve(null);
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'url' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Could not open offline image storage.'));
      request.onblocked = () => reject(new Error('Offline image storage upgrade is blocked.'));
    }).catch(error => {
      databasePromise = null;
      throw error;
    });
  }
  return databasePromise;
}

async function dataUrlToBase64(blob) {
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Could not read the image for offline storage.'));
    reader.readAsDataURL(blob);
  });
  const separator = dataUrl.indexOf(',');
  if (separator < 0) throw new Error('The image could not be encoded for offline storage.');
  return dataUrl.slice(separator + 1);
}

async function readNativeIndex(filesystem) {
  if (!nativeIndexPromise) {
    nativeIndexPromise = filesystem.readFile({
      path: NATIVE_INDEX, directory: 'DATA', encoding: 'utf8',
    }).then(({ data }) => {
      const parsed = JSON.parse(data);
      return parsed?.version === 1 && Array.isArray(parsed.items) ? parsed.items : [];
    }).catch(error => {
      if (!/not found|does not exist|no such file|os-plug-file-0008/i.test(String(error?.message || error?.code || ''))) {
        console.warn('[offline-images] native index could not be read', error);
      }
      return [];
    });
  }
  return nativeIndexPromise;
}

async function writeNativeIndex(filesystem, items) {
  await filesystem.writeFile({
    path: NATIVE_INDEX,
    directory: 'DATA',
    recursive: true,
    encoding: 'utf8',
    data: JSON.stringify({ version: 1, items }),
  });
  nativeIndexPromise = Promise.resolve(items);
}

function enqueueNative(task) {
  const result = nativeQueue.then(task, task);
  nativeQueue = result.catch(() => {});
  return result;
}

async function saveNativeImage(runtime, url, blob, extension) {
  const path = `${NATIVE_DIRECTORY}/${await hashUrl(url)}.${extension}`;
  await runtime.filesystem.writeFile({
    path, directory: 'DATA', recursive: true, encoding: 'base64', data: await dataUrlToBase64(blob),
  });
  await enqueueNative(async () => {
    const previous = await readNativeIndex(runtime.filesystem);
    const items = previous.filter(item => item.url !== url);
    items.push({ url, path, size: blob.size, touched: Date.now() });
    items.sort((a, b) => a.touched - b.touched);
    let bytes = items.reduce((total, item) => total + item.size, 0);
    const evicted = [];
    while (items.length > MAX_IMAGES || bytes > NATIVE_MAX_BYTES) {
      const oldest = items.shift();
      if (!oldest) break;
      bytes -= oldest.size;
      evicted.push(oldest.path);
    }
    await writeNativeIndex(runtime.filesystem, items);
    for (const oldPath of evicted) {
      try { await runtime.filesystem.deleteFile({ path: oldPath, directory: 'DATA' }); }
      catch (error) { console.warn('[offline-images] an expired native image could not be removed', error); }
    }
  });
}

async function getNativeImage(runtime, url) {
  const items = await readNativeIndex(runtime.filesystem);
  const item = items.find(entry => entry.url === url);
  if (!item) return '';
  try {
    const { uri } = await runtime.filesystem.getUri({ path: item.path, directory: 'DATA' });
    void enqueueNative(async () => {
      const current = await readNativeIndex(runtime.filesystem);
      const updated = current.map(entry => entry.url === url ? { ...entry, touched: Date.now() } : entry);
      await writeNativeIndex(runtime.filesystem, updated);
    })
      .catch(error => console.warn('[offline-images] native image access time could not be updated', error));
    return runtime.capacitor.convertFileSrc(uri);
  } catch (error) {
    console.warn('[offline-images] a saved native image could not be opened', error);
    return '';
  }
}

async function saveWebImage(url, blob) {
  const db = await openDatabase().catch(error => {
    console.warn('[offline-images] IndexedDB is unavailable; using Cache Storage', error);
    return null;
  });
  if (db) {
    const transaction = db.transaction(STORE, 'readwrite');
    const store = transaction.objectStore(STORE);
    store.put({ url, blob, size: blob.size, touched: Date.now(), type: blob.type });
    const request = store.getAll();
    request.onsuccess = () => {
      const records = request.result.sort((a, b) => a.touched - b.touched);
      let bytes = records.reduce((total, record) => total + record.size, 0);
      while (records.length > MAX_IMAGES || bytes > WEB_MAX_BYTES) {
        const oldest = records.shift();
        if (!oldest) break;
        bytes -= oldest.size;
        store.delete(oldest.url);
      }
    };
    await transactionDone(transaction);
    return;
  }
  if (!('caches' in window)) return;
  const cache = await caches.open(WEB_CACHE);
  await cache.put(url, new Response(blob, {
    headers: { 'Content-Type': blob.type, 'x-mw-cache-size': String(blob.size) },
  }));
  const keys = await cache.keys();
  let bytes = 0;
  for (const key of keys) {
    const response = await cache.match(key);
    bytes += Number(response?.headers.get('x-mw-cache-size')) || 0;
  }
  while (keys.length > MAX_IMAGES || bytes > WEB_MAX_BYTES) {
    const oldest = keys.shift();
    if (!oldest) break;
    const response = await cache.match(oldest);
    bytes -= Number(response?.headers.get('x-mw-cache-size')) || 0;
    await cache.delete(oldest);
  }
}

async function getWebImage(url) {
  const db = await openDatabase().catch(error => {
    console.warn('[offline-images] IndexedDB lookup failed; trying Cache Storage', error);
    return null;
  });
  if (db) {
    const read = db.transaction(STORE, 'readonly');
    const record = await requestResult(read.objectStore(STORE).get(url));
    await transactionDone(read);
    if (record?.blob) {
      const touch = db.transaction(STORE, 'readwrite');
      touch.objectStore(STORE).put({ ...record, touched: Date.now() });
      await transactionDone(touch);
      let objectUrl = objectUrls.get(url);
      if (!objectUrl) {
        objectUrl = URL.createObjectURL(record.blob);
        objectUrls.set(url, objectUrl);
        while (objectUrls.size > 64) {
          const [oldUrl, oldObjectUrl] = objectUrls.entries().next().value;
          URL.revokeObjectURL(oldObjectUrl);
          objectUrls.delete(oldUrl);
        }
      }
      return objectUrl;
    }
  }
  if ('caches' in window) {
    const response = await caches.open(WEB_CACHE).then(cache => cache.match(url));
    if (response?.ok) {
      const blob = await response.blob();
      if (blob.size) return objectUrlFor(url, blob);
    }
  }
  return '';
}

function objectUrlFor(url, blob) {
  let objectUrl = objectUrls.get(url);
  if (!objectUrl) {
    objectUrl = URL.createObjectURL(blob);
    objectUrls.set(url, objectUrl);
    while (objectUrls.size > 64) {
      const [oldUrl, oldObjectUrl] = objectUrls.entries().next().value;
      URL.revokeObjectURL(oldObjectUrl);
      objectUrls.delete(oldUrl);
    }
  }
  return objectUrl;
}

async function hashUrl(value) {
  const bytes = new TextEncoder().encode(value);
  if (globalThis.crypto?.subtle?.digest) {
    const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
    return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  }
  let first = 2166136261;
  let second = 2246822519;
  for (const byte of bytes) {
    first = Math.imul(first ^ byte, 16777619);
    second = Math.imul(second ^ byte, 3266489917);
  }
  return `${(first >>> 0).toString(16)}${(second >>> 0).toString(16)}`;
}

export async function offlineImageSource(url) {
  if (!isPublicImageUrl(url)) return '';
  const runtime = nativeFilesystem();
  if (runtime) {
    try {
      const saved = await getNativeImage(runtime, url);
      if (saved) return saved;
    } catch (error) {
      console.warn('[offline-images] native image lookup failed', error);
    }
  }
  try { return await getWebImage(url); }
  catch (error) {
    console.warn('[offline-images] web image lookup failed', error);
    return '';
  }
}

export async function offlineVideoSource(url) {
  if (!/^https?:\/\//i.test(String(url || ''))) return '';
  if (!('caches' in window)) return '';
  try {
    const cache = await caches.open(VIDEO_CACHE);
    const response = await cache.match(url);
    if (!response?.ok) return '';
    const blob = await response.blob();
    if (!blob.size) return '';
    let objectUrl = objectUrls.get(url);
    if (!objectUrl) {
      objectUrl = URL.createObjectURL(blob);
      objectUrls.set(url, objectUrl);
    }
    return objectUrl;
  } catch (error) {
    console.warn('[offline-images] cached video lookup failed', error);
    return '';
  }
}

export function saveViewedVideo(url) {
  if (!/^https?:\/\//i.test(String(url || '')) || pendingSaves.has(url)) {
    return pendingSaves.get(url) || Promise.resolve();
  }
  const task = (async () => {
    if (await offlineVideoSource(url)) return;
    if ('caches' in window) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 45_000);
      try {
        const response = await fetch(url, { cache: 'force-cache', credentials: 'omit', signal: controller.signal });
        if (!response.ok) return;
        const blob = await response.blob();
        if (!blob.size || blob.size > MAX_VIDEO_BYTES) return;
        const cache = await caches.open(VIDEO_CACHE);
        await cache.put(url, new Response(blob, {
          headers: { 'Content-Type': blob.type || 'video/mp4', 'x-mw-cache-size': String(blob.size) },
        }));
        const keys = await cache.keys();
        let bytes = 0;
        for (const key of keys) {
          const response = await cache.match(key);
          bytes += Number(response?.headers.get('x-mw-cache-size')) || 0;
        }
        while (keys.length > MAX_VIDEOS || bytes > MAX_VIDEO_BYTES) {
          const oldest = keys.shift();
          if (!oldest) break;
          const response = await cache.match(oldest);
          bytes -= Number(response?.headers.get('x-mw-cache-size')) || 0;
          await cache.delete(oldest);
        }
      } finally {
        clearTimeout(timer);
      }
    }
  })().catch(error => {
    if (navigator.onLine !== false) console.warn('[offline-images] viewed video could not be cached', error);
  }).finally(() => pendingSaves.delete(url));
  pendingSaves.set(url, task);
  return task;
}

export function saveViewedImage(url) {
  if (!isPublicImageUrl(url) || savedUrls.has(url) || pendingSaves.has(url)) {
    return pendingSaves.get(url) || Promise.resolve();
  }
  const task = (async () => {
    if (await offlineImageSource(url)) {
      savedUrls.add(url);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await fetch(url, { cache: 'force-cache', credentials: 'omit', signal: controller.signal });
      if (!response.ok) return;
      const blob = await response.blob();
      const type = String(response.headers.get('content-type') || blob.type).toLowerCase().split(';', 1)[0].trim();
      const extension = MIME_EXTENSIONS.get(type);
      if (!extension || !blob.size || blob.size > MAX_IMAGE_BYTES) return;
      const image = blob.type === type ? blob : new Blob([blob], { type });
      const runtime = nativeFilesystem();
      if (runtime) {
        try {
          await saveNativeImage(runtime, url, image, extension);
          savedUrls.add(url);
          return;
        } catch (error) {
          console.warn('[offline-images] native image could not be persisted; using browser storage', error);
        }
      }
      await saveWebImage(url, image);
      savedUrls.add(url);
    } finally {
      clearTimeout(timer);
    }
  })().catch(error => console.warn('[offline-images] viewed image could not be saved', error))
    .finally(() => pendingSaves.delete(url));
  pendingSaves.set(url, task);
  return task;
}
