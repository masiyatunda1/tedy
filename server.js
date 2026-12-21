import express from 'express';
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { postShareResponse } from './api/_lib/post-share.js';
import { logError, requestId as getRequestId } from './api/_lib/observability.js';

const root = dirname(fileURLToPath(import.meta.url));
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use((request, response, next) => {
  request.requestId = getRequestId(request);
  response.setHeader('X-Request-Id', request.requestId);
  next();
});
// LIVE needs the microphone and camera on this origin; other powerful features stay off.
app.use((_request, response, next) => {
  response.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), autoplay=(self), fullscreen=(self), geolocation=()');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.get('/healthz', (_request, response) => response.type('text/plain').send('ok'));

// Each file in api/ exports a (request, response) handler and is served at /api/<file name>.
const apiRoot = join(root, 'api');
const handlers = new Map();
if (existsSync(apiRoot)) {
  for (const file of readdirSync(apiRoot).filter(name => name.endsWith('.js'))) {
    handlers.set(file.slice(0, -3), (await import(pathToFileURL(join(apiRoot, file)))).default);
  }
}
app.use('/api', express.json({ limit: '16kb' }));
app.all('/api/:name', async (request, response) => {
  const handler = handlers.get(request.params.name);
  if (!handler) return response.status(404).json({ error: 'Not found.' });
  try { await handler(request, response); }
  catch (error) {
    logError('api.unhandled', error, { requestId: request.requestId, route: request.params.name, method: request.method });
    if (!response.headersSent) response.status(500).json({ error: 'Service unavailable.', requestId: request.requestId });
  }
});
// Body-parser failures (bad JSON, oversize) must stay JSON so the client never receives an HTML error page.
app.use('/api', (error, _request, response, next) => {
  if (response.headersSent) return next(error);
  const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 500 ? error.status : 500;
  response.status(status).json({ error: status === 413 ? 'Request too large.' : status === 500 ? 'Service unavailable.' : 'Invalid request body.' });
});
app.use('/api', (_request, response) => response.status(404).json({ error: 'Not found.' }));

// Only public web assets are exposed; sources, SQL, notes and tooling are never served.
const blocked = /\.(sql|bak|md|txt|map|gradle|java)$/i;
for (const file of ['robots.txt', 'sitemap.xml']) {
  app.get(`/${file}`, (_request, response) => response.sendFile(join(root, file), { headers: { 'Cache-Control': 'no-cache' } }));
}
app.use((request, response, next) => blocked.test(request.path) ? response.sendStatus(404) : next());

const noCache = (response, path) => { if (/(^|[\\/])sw(-cache)?\.js$|\.webmanifest$|\.html$/.test(path)) response.setHeader('Cache-Control', 'no-cache'); };
const options = { index: false, dotfiles: 'ignore', setHeaders: noCache, maxAge: '1h' };
const apkHeaders = { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Disposition': 'attachment; filename="QUNDA.apk"', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache, no-transform' };
for (const file of ['sw.js', 'sw-cache.js', 'manifest.webmanifest', 'placeholder.svg', 'careers.html', 'media.html', 'sanaa.html', 'admin.html', 'privacy.html', 'account-deletion.html', 'qunda-apk.html']) {
  app.get(`/${file}`, (_request, response) => response.sendFile(join(root, file), { headers: /\.(js|webmanifest|html)$/.test(file) ? { 'Cache-Control': 'no-cache' } : {} }));
}
for (const folder of ['img', 'slides']) app.use(`/${folder}`, express.static(join(root, folder), options));
const qUndaApk = join(root, 'qunda', 'download', 'QUNDA.apk');
const isApkArchive = path => {
  const descriptor = openSync(path, 'r');
  try {
    const signature = Buffer.alloc(2);
    return readSync(descriptor, signature, 0, signature.length, 0) === signature.length
      && signature[0] === 0x50 && signature[1] === 0x4b;
  } finally {
    closeSync(descriptor);
  }
};
const hasPublishedApk = path => {
  if (!existsSync(path)) return false;
  const info = statSync(path);
  return info.isFile() && info.size >= 1024 * 1024 && isApkArchive(path);
};
app.get('/qunda/download/QUNDA.apk', (_request, response) => {
  if (!hasPublishedApk(qUndaApk)) {
    return response.status(404).type('text/plain').send('QUNDA APK is not published.');
  }
  return response.sendFile(qUndaApk, { headers: apkHeaders });
});
const qUndaVersion = join(root, 'qunda', 'download', 'version.json');
const sendReleaseMetadata = (_request, response) => {
  if (!hasPublishedApk(qUndaApk) || !existsSync(qUndaVersion) || !statSync(qUndaVersion).isFile()) {
    return response.status(404).type('text/plain').send('QUNDA release metadata is not published.');
  }
  response.setHeader('Cache-Control', 'no-cache');
  return response.sendFile(qUndaVersion);
};
app.get(['/qunda/download/version.json', '/download/version.json'], sendReleaseMetadata);
app.get('/download/QUNDA.apk', (_request, response) => {
  if (!hasPublishedApk(qUndaApk)) {
    return response.status(404).type('text/plain').send('QUNDA APK is not published.');
  }
  return response.sendFile(qUndaApk, { headers: apkHeaders });
});
app.get('/share/:postId', async (request, response) => {
  try {
    const url = `${request.protocol}://${request.get('host')}${request.originalUrl}`;
    const page = await postShareResponse(url, request.params.postId, request.get('user-agent') || '');
    response.status(page.status);
    page.headers.forEach((value, name) => response.setHeader(name, value));
    response.send(await page.text());
  } catch (error) {
    console.error('[post-share] Could not render post preview.', error);
    if (!response.headersSent) response.status(503).type('text/plain').send('Post preview unavailable.');
  }
});
app.get('/masiyatunda-modern.css', (_request, response) => {
  const stylesheet = join(root, 'masiyatunda-modern.css');
  if (!existsSync(stylesheet)) return response.status(404).type('text/plain').send('Not found.');
  response.setHeader('Content-Type', 'text/css; charset=utf-8');
  response.setHeader('Cache-Control', 'no-cache');
  response.sendFile(stylesheet);
});
app.use('/download', express.static(join(root, 'qunda', 'download'), { ...options, setHeaders(response, path) {
  noCache(response, path);
  if (/\.apk$/i.test(path)) for (const [name, value] of Object.entries(apkHeaders)) response.setHeader(name, value);
} }));
app.use('/qunda', express.static(join(root, 'qunda'), { ...options, index: 'index.html' }));
app.get('/milkyway-apk.html', (_request, response) => response.redirect(301, '/qunda-apk.html'));
app.get('/milkyway/download/QUNDA.apk', (_request, response) => response.redirect(301, '/qunda/download/QUNDA.apk'));
app.get('/milkyway/download/version.json', (_request, response) => response.redirect(301, '/qunda/download/version.json'));
app.get(['/milkyway', '/milkyway/'], (_request, response) => response.redirect(301, '/'));
app.get('/milkyway/*', (_request, response) => response.redirect(301, '/'));
app.get('/', (_request, response) => response.sendFile(join(root, 'qunda', 'index.html'), { headers: { 'Cache-Control': 'no-cache' } }));

const staticAsset = /\.(?:apk|avif|css|gif|ico|jpe?g|js|json|mjs|otf|png|svg|ttf|webmanifest|webp|woff2?)$/i;
app.use((request, response, next) => staticAsset.test(request.path)
  ? response.status(404).type('text/plain').send('Not found.')
  : next());
app.use((_request, response) => response.status(404).type('text/plain').send('Not found'));

const port = Number(process.env.PORT) || 3000;
// Surface misconfiguration at boot; GET /api/qunda-health runs the full live check.
const configured = (...names) => names.map(name => (process.env[name] || '').trim()).find(Boolean) || '';
const startupUrl = configured('SUPABASE_URL', 'VITE_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL');
if (startupUrl && !/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(startupUrl)) console.warn('SUPABASE_URL is not a valid https://<project>.supabase.co address.');
if (!configured('SUPABASE_ANON_KEY', 'SUPABASE_PUBLISHABLE_KEY', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY')) console.warn('SUPABASE_ANON_KEY is not set; server API routes rely on the key sent by the browser.');
if (/^sb_secret_/.test(configured('SUPABASE_ANON_KEY')) || /service_role/i.test(configured('SUPABASE_ANON_KEY'))) console.warn('SUPABASE_ANON_KEY looks like a secret key. Use the publishable key only.');
app.listen(port, '0.0.0.0', () => console.log(`QUNDA is listening on port ${port}`));
