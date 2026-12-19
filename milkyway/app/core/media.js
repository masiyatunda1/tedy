import { offlineImageSource, saveViewedImage } from './offline-images.js';

/** Orbit media uses the canonical storage URL returned by its feed source. */
export function image(url) {
  return typeof url === 'string' ? url : '';
}

/** Points an <img> at its canonical URL and reports a single failed load to its owner. */
export function setImage(img, url, width = 720, { quality = 72, onFail } = {}) {
  const source = image(url);
  const requestId = (imageRequests.get(img) || 0) + 1;
  imageRequests.set(img, requestId);
  if (!source) {
    img.onload = null;
    img.onerror = null;
    img.removeAttribute('src');
    return;
  }
  let loaded = false;
  let usingCache = false;
  let cacheAttempted = false;
  const assign = (next, cached) => {
    if (imageRequests.get(img) !== requestId) return;
    usingCache = cached;
    img.src = next;
    if (!cached) void saveViewedImage(source);
  };
  img.onload = () => {
    if (imageRequests.get(img) !== requestId) return;
    loaded = true;
    if (!usingCache) void saveViewedImage(source);
  };
  img.onerror = async () => {
    if (usingCache) {
      usingCache = false;
      assign(source, false);
      return;
    }
    if (cacheAttempted) { onFail?.(); return; }
    cacheAttempted = true;
    try {
      const cached = await offlineImageSource(source);
      if (cached) assign(cached, true);
      else if (imageRequests.get(img) === requestId) onFail?.();
    } catch (error) {
      console.warn('[media] offline image fallback failed', error);
      if (imageRequests.get(img) === requestId) onFail?.();
    }
  };
  if (navigator.onLine === false) {
    img.removeAttribute('src');
    void offlineImageSource(source).then(cached => {
      if (imageRequests.get(img) !== requestId) return;
      cacheAttempted = true;
      assign(cached || source, Boolean(cached));
    }).catch(error => {
      console.warn('[media] offline image lookup failed', error);
      cacheAttempted = true;
      assign(source, false);
    });
  } else {
    assign(source, false);
    void offlineImageSource(source).then(cached => {
      if (cached && !loaded) {
        cacheAttempted = true;
        assign(cached, true);
      }
    }).catch(error => console.warn('[media] offline image lookup failed', error));
  }
}

const imageRequests = new WeakMap();
export const TRANSPARENT_VIDEO_POSTER = 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=';

/** Poster for an uploaded video (the composer saves "<video>.poster.jpg" next to Supabase uploads). */
export function poster(videoUrl, width) {
  if (typeof videoUrl !== 'string' || !videoUrl) return '';
  try {
    const address = new URL(videoUrl);
    if (!address.pathname.includes('/storage/v1/object/public/')) return '';
    address.pathname += '.poster.jpg';
    return address.href;
  } catch {
    return '';
  }
}

const videoThumbnailCache = new Map();
const pendingVideoThumbnails = new Map();

/** Extracts a small frame for video surfaces when no uploaded poster is available. */
export function extractVideoThumbnail(videoUrl) {
  if (!videoUrl || !/^https?:\/\//i.test(videoUrl)) return Promise.resolve('');
  if (videoThumbnailCache.has(videoUrl)) return Promise.resolve(videoThumbnailCache.get(videoUrl));
  if (pendingVideoThumbnails.has(videoUrl)) return pendingVideoThumbnails.get(videoUrl);

  const task = new Promise((resolve, reject) => {
    const video = document.createElement('video');
    const canvas = document.createElement('canvas');
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener('loadedmetadata', seek);
      video.removeEventListener('loadeddata', capture);
      video.removeEventListener('seeked', capture);
      video.removeEventListener('error', fail);
      video.removeAttribute('src');
      video.load();
    };
    const fail = () => { cleanup(); reject(new Error('Could not decode video thumbnail.')); };
    const capture = () => {
      try {
        const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
        const context = canvas.getContext('2d');
        if (!context || !video.videoWidth || !video.videoHeight) throw new Error('Video frame is unavailable.');
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const frame = canvas.toDataURL('image/jpeg', 0.72);
        cleanup();
        resolve(frame);
      } catch (error) {
        cleanup();
        reject(error);
      }
    };
    const seek = () => {
      if (Number.isFinite(video.duration) && video.duration > 0.1) {
        video.addEventListener('seeked', capture, { once: true });
        video.currentTime = Math.min(0.2, video.duration / 2);
      } else if (video.readyState >= 2) capture();
      else video.addEventListener('loadeddata', capture, { once: true });
    };

    video.crossOrigin = 'anonymous';
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.addEventListener('loadedmetadata', seek, { once: true });
    video.addEventListener('error', fail, { once: true });
    timer = setTimeout(fail, 7000);
    video.src = videoUrl;
    video.load();
  }).then(frame => {
    if (frame) {
      videoThumbnailCache.set(videoUrl, frame);
      if (videoThumbnailCache.size > 60) videoThumbnailCache.delete(videoThumbnailCache.keys().next().value);
    }
    return frame;
  }).catch(error => {
    console.warn('[media] video thumbnail extraction unavailable', error);
    return '';
  }).finally(() => pendingVideoThumbnails.delete(videoUrl));

  pendingVideoThumbnails.set(videoUrl, task);
  return task;
}

const VIDEO_FILE = /\.(mp4|m4v|mov|webm|ogv|3gp|3g2|mkv|avi|mpg|mpeg|mpe|m2v|ts|mts|m2ts|flv|wmv|asf)(\?|#|$)/i;
/** 'video' | 'image' | 'text' for a feed post ({ media: { url, type } }) or a mw_posts row (media_url, media_type). */
export function mediaKind(post) {
  const url = String(post?.media?.url || post?.media_url || '');
  const type = String(post?.media?.type || post?.media_type || '').toLowerCase();
  if (!url) return 'text';
  if (type.startsWith('video') || VIDEO_FILE.test(url)) return 'video';
  return 'image';
}

export const initials = name => (String(name || 'M').trim()[0] || 'M').toUpperCase();
