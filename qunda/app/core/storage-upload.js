export function uploadStorageObject({
  supabaseUrl,
  anonKey,
  token,
  bucket,
  path,
  file,
  contentType,
  cacheControl,
  timeout = 180_000,
  onProgress,
}) {
  const encodedPath = path.split('/').map(segment => encodeURIComponent(segment)).join('/');
  const url = `${supabaseUrl.replace(/\/+$/, '')}/storage/v1/object/${encodeURIComponent(bucket)}/${encodedPath}`;
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', url, true);
    request.timeout = timeout;
    request.responseType = 'text';
    request.setRequestHeader('apikey', anonKey);
    request.setRequestHeader('Authorization', `Bearer ${token}`);
    request.setRequestHeader('Content-Type', contentType);
    if (cacheControl) {
      const value = /^\d+$/.test(String(cacheControl)) ? `max-age=${cacheControl}` : cacheControl;
      request.setRequestHeader('Cache-Control', value);
    }
    request.setRequestHeader('x-upsert', 'false');
    request.upload.addEventListener('progress', event => {
      if (event.lengthComputable && event.total > 0) {
        onProgress?.(Math.min(100, Math.round(event.loaded / event.total * 100)));
      }
    });
    request.addEventListener('load', () => {
      if (request.status >= 200 && request.status < 300) { resolve(); return; }
      let payload;
      try { payload = JSON.parse(request.responseText); } catch { payload = null; }
      reject(Object.assign(new Error(payload?.message || payload?.error || `Storage upload failed (HTTP ${request.status}).`), {
        statusCode: request.status,
        code: payload?.code || '',
        details: payload?.details || '',
      }));
    }, { once: true });
    request.addEventListener('error', () => reject(new Error('Network request failed during media upload.')), { once: true });
    request.addEventListener('timeout', () => reject(new Error('Media upload timed out.')), { once: true });
    request.addEventListener('abort', () => reject(Object.assign(new Error('Media upload was cancelled.'), { name: 'AbortError' })), { once: true });
    request.send(file);
  });
}
