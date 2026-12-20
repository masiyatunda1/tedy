// Builds the static site for Cloudflare Pages into dist/. Mirrors what server.js exposes: only public web assets,
// never SQL, notes, sources or tooling. The /api routes are served by functions/api/_middleware.js.
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist');
const blocked = /\.(sql|bak|md|txt|map|gradle|java|ts)$/i;
const maxBytes = 25 * 1024 * 1024; // Cloudflare Pages per-file limit
const configuredSupabaseUrl = process.env.VITE_SUPABASE_URL?.trim() || process.env.SUPABASE_URL?.trim() || '';
const configuredSupabaseAnonKey = process.env.VITE_SUPABASE_ANON_KEY?.trim() || '';
let buildSupabaseUrl = '';
const buildId = String(process.env.CF_PAGES_COMMIT_SHA || process.env.BUILD_VERSION || Date.now().toString(36))
  .trim().replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 80);

if (!buildId) throw new Error('Could not determine a valid deployment version.');

if (configuredSupabaseUrl) {
  let address;
  try { address = new URL(configuredSupabaseUrl); }
  catch { throw new Error('Invalid VITE_SUPABASE_URL or SUPABASE_URL; provide a plain HTTPS origin without quotes or brackets.'); }
  if (address.protocol !== 'https:' || !address.hostname || address.username || address.password || address.pathname !== '/' || address.search || address.hash) {
    throw new Error('Invalid VITE_SUPABASE_URL or SUPABASE_URL; expected an HTTPS origin without credentials, path, query, or fragment.');
  }
  buildSupabaseUrl = address.origin;
}

const sourceDownloads = join(root, 'milkyway', 'download');
const sourceVersionPath = join(sourceDownloads, 'version.json');
const sourceApkPath = join(sourceDownloads, 'QUNDA.apk');
if (!existsSync(sourceVersionPath) || !existsSync(sourceApkPath)) {
  throw new Error('A signed QUNDA APK and version.json are required before building Cloudflare Pages.');
}
const release = JSON.parse(readFileSync(sourceVersionPath, 'utf8'));
if (!Number.isInteger(release.versionCode)
  || typeof release.versionName !== 'string'
  || !/^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$/.test(release.versionName)) {
  throw new Error('The QUNDA APK release metadata is invalid.');
}
const sourceApkBytes = readFileSync(sourceApkPath);
if (sourceApkBytes.length < 1024 * 1024 || sourceApkBytes[0] !== 0x50 || sourceApkBytes[1] !== 0x4b) {
  throw new Error('milkyway/download/QUNDA.apk is missing, truncated, or not a ZIP-based APK.');
}
if (sourceApkBytes.length > maxBytes) throw new Error('QUNDA APK exceeds the Cloudflare Pages per-file limit.');
const sourceApkSha256 = createHash('sha256').update(sourceApkBytes).digest('hex');

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const filter = source => {
  if (blocked.test(source)) return false;
  const downloadsPath = `${sourceDownloads}${sep}`;
  if (source.toLowerCase().startsWith(downloadsPath.toLowerCase()) && source.toLowerCase().endsWith('.apk')) return false;
  const info = statSync(source);
  if (info.isFile() && info.size > maxBytes) { console.warn(`Skipped ${source} (over 25 MB).`); return false; }
  return true;
};

for (const file of ['index.html', 'sw.js', 'sw-cache.js', 'manifest.webmanifest', 'placeholder.svg', 'careers.html', 'media.html', 'sanaa.html', 'admin.html', 'privacy.html', 'account-deletion.html', 'milkyway-apk.html', 'robots.txt', 'sitemap.xml']) {
  if (existsSync(join(root, file))) cpSync(join(root, file), join(out, file));
}
if (existsSync(join(root, '.well-known'))) cpSync(join(root, '.well-known'), join(out, '.well-known'), { recursive: true });
for (const folder of ['img', 'slides', 'milkyway']) {
  if (existsSync(join(root, folder))) cpSync(join(root, folder), join(out, folder), { recursive: true, filter });
}

const appVersion = { buildId, updatedAt: new Date().toISOString() };
writeFileSync(join(out, 'milkyway', 'app', 'app-version.json'), `${JSON.stringify(appVersion, null, 2)}\n`);
const workerPath = join(out, 'milkyway', 'sw.js');
const workerSource = readFileSync(workerPath, 'utf8');
if (!workerSource.includes("const CACHE='milkyway-v273-qunda-brand';")) {
  throw new Error('The QUNDA service worker cache version must be explicitly updated when the app shell changes.');
}

{
  const appIndex = join(out, 'milkyway', 'index.html');
  const html = readFileSync(appIndex, 'utf8');
  const config = JSON.stringify(buildSupabaseUrl).replace(/</g, '\\u003c');
  const anonKey = JSON.stringify(configuredSupabaseAnonKey).replace(/</g, '\\u003c');
  const deployment = JSON.stringify(buildId).replace(/</g, '\\u003c');
  const supabaseOverrides = [
    ...(buildSupabaseUrl ? [`url:${config}`] : []),
    ...(configuredSupabaseAnonKey ? [`anonKey:${anonKey}`] : []),
  ];
  const supabaseConfig = supabaseOverrides.length
    ? `supabase:{...((window.MW_CONFIG||{}).supabase||{}),${supabaseOverrides.join(',')}},`
    : '';
  const injection = `<script>window.MW_CONFIG={...(window.MW_CONFIG||{}),deploymentId:${deployment},${supabaseConfig}};</script>\n`;
  writeFileSync(appIndex, html.replace('<!-- Optional provider overrides', `${injection}<!-- Optional provider overrides`));
}

// Publish one stable QUNDA URL and one immutable versioned URL for resumable downloads.
const downloads = join(out, 'milkyway', 'download');
const apkPath = sourceApkPath;
copyFileSync(apkPath, join(downloads, 'QUNDA.apk'));
const outputApkSha256 = createHash('sha256').update(readFileSync(join(downloads, 'QUNDA.apk'))).digest('hex');
if (outputApkSha256 !== sourceApkSha256) {
  throw new Error('Cloudflare output QUNDA APK does not match the signed release APK.');
}
const apkPage = join(out, 'milkyway-apk.html');
const apkPageSource = readFileSync(apkPage, 'utf8');
if (!/"softwareVersion":\s*"[^"]*"/.test(apkPageSource)
  || !/<strong>Latest version<\/strong><span>[^<]*/.test(apkPageSource)) {
  throw new Error('The QUNDA APK download page is missing version metadata fields.');
}
const apkPageHtml = apkPageSource
  .replace(/"softwareVersion":\s*"[^"]*"/, `"softwareVersion":${JSON.stringify(release.versionName)}`)
  .replace(/(<strong>Latest version<\/strong><span>)[^<]*/, `$1${release.versionName} (version code ${release.versionCode})`);
writeFileSync(apkPage, apkPageHtml);
const versionedApk = `QUNDA-${release.versionCode}.apk`;
copyFileSync(apkPath, join(downloads, versionedApk));
const versionedApkUrl = `/milkyway/download/${versionedApk}`;
writeFileSync(join(downloads, 'version.json'), `${JSON.stringify({ ...release, url: versionedApkUrl, apk: versionedApkUrl }, null, 2)}\n`);

// Pages from the old MilkyWay app were removed. Saved links, bookmarks and old notifications that still
// point at them open the new app instead of an error page.
writeFileSync(join(out, '_redirects'), [
  '/milkyway/classic.html /milkyway/ 301',
  '/milkyway/classic /milkyway/ 301',
  '/milkyway/classic/* /milkyway/ 301',
  '/account.html /milkyway/ 301',
  '/account /milkyway/ 301',
  '/portal.html / 301',
  '/portal / 301',
  '',
].join('\n'));

// Same response headers server.js sets. LIVE needs the camera and microphone on this origin.
writeFileSync(join(out, '_headers'), `/*
  Permissions-Policy: camera=(self), microphone=(self), autoplay=(self), fullscreen=(self), geolocation=()
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
/*.html
  Cache-Control: no-cache
/sw.js
  Cache-Control: no-cache
/sw-cache.js
  Cache-Control: no-cache
/*.webmanifest
  Cache-Control: no-cache
/milkyway/app/*
  Cache-Control: public, max-age=0, must-revalidate
/milkyway/download/version.json
  Cache-Control: no-cache
/milkyway/app/app-version.json
  Cache-Control: no-store
/MilkyWay.apk
  Content-Type: application/vnd.android.package-archive
  Content-Disposition: attachment; filename="MilkyWay.apk"
  Accept-Ranges: bytes
  Cache-Control: no-cache, no-transform
/milkyway/download/MilkyWay.apk
  Content-Type: application/vnd.android.package-archive
  Content-Disposition: attachment; filename="MilkyWay.apk"
  Accept-Ranges: bytes
  Cache-Control: public, max-age=0, must-revalidate, no-transform
/milkyway/download/MilkyWay-*.apk
  Content-Type: application/vnd.android.package-archive
  Content-Disposition: attachment; filename="MilkyWay.apk"
  Accept-Ranges: bytes
  Cache-Control: public, max-age=31536000, immutable, no-transform
`);
console.log(`${process.env.NETLIFY === 'true' ? 'Netlify' : 'Cloudflare Pages'} build written to dist/.`);
