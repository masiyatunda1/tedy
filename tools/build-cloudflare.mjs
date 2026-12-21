// Builds the static site for Cloudflare Pages into dist/. Mirrors what server.js exposes: only public web assets,
// never SQL, notes, sources or tooling. The /api routes are served by functions/api/_middleware.js.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist');
const blocked = /\.(sql|bak|md|txt|map|gradle|java|ts)$/i;
const maxBytes = 25 * 1024 * 1024; // Cloudflare Pages per-file limit
const configuredSupabaseUrl = process.env.VITE_SUPABASE_URL?.trim() || process.env.SUPABASE_URL?.trim() || '';
const configuredSupabaseAnonKey = process.env.VITE_SUPABASE_ANON_KEY?.trim() || '';
const configuredQundaReleaseBaseUrl = process.env.QUNDA_RELEASE_BASE_URL?.trim() || '';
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

const sourceDownloads = join(root, 'qunda', 'download');
const sourceVersionPath = join(sourceDownloads, 'version.json');
const sourceApkPath = join(sourceDownloads, 'QUNDA.apk');
let release = null;
let sourceApkBytes = null;

function validateRelease(metadata, apkBytes) {
  if (!Number.isInteger(metadata?.versionCode) || metadata.versionCode <= 0
    || typeof metadata.versionName !== 'string'
    || !/^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$/.test(metadata.versionName)) {
    throw new Error('The QUNDA APK release metadata is invalid.');
  }
  if (apkBytes.length < 1024 * 1024 || apkBytes[0] !== 0x50 || apkBytes[1] !== 0x4b) {
    throw new Error('QUNDA APK is missing, truncated, or not a ZIP-based APK.');
  }
  if (apkBytes.length > maxBytes) throw new Error('QUNDA APK exceeds the Cloudflare Pages per-file limit.');
}

if (configuredQundaReleaseBaseUrl) {
  let releaseBase;
  try { releaseBase = new URL(configuredQundaReleaseBaseUrl); }
  catch { throw new Error('QUNDA_RELEASE_BASE_URL must be a valid HTTPS URL.'); }
  if (releaseBase.protocol !== 'https:' || !releaseBase.hostname || releaseBase.username || releaseBase.password || releaseBase.search || releaseBase.hash) {
    throw new Error('QUNDA_RELEASE_BASE_URL must be an HTTPS URL without credentials, query, or fragment.');
  }
  if (!releaseBase.pathname.endsWith('/')) releaseBase.pathname += '/';

  try {
    const metadataResponse = await fetch(new URL('version.json', releaseBase), { signal: AbortSignal.timeout(30_000) });
    if (!metadataResponse.ok) throw new Error(`HTTP ${metadataResponse.status}`);
    const remoteRelease = await metadataResponse.json();
    const apkResponse = await fetch(new URL('QUNDA.apk', releaseBase), { signal: AbortSignal.timeout(30_000) });
    if (!apkResponse.ok) throw new Error(`APK HTTP ${apkResponse.status}`);
    const remoteApkBytes = Buffer.from(await apkResponse.arrayBuffer());
    validateRelease(remoteRelease, remoteApkBytes);
    release = remoteRelease;
    sourceApkBytes = remoteApkBytes;
  } catch (error) {
    console.warn(`QUNDA release download unavailable; continuing the web build: ${error.message}`);
  }
} else if (existsSync(sourceVersionPath) && existsSync(sourceApkPath)) {
  release = JSON.parse(readFileSync(sourceVersionPath, 'utf8'));
  sourceApkBytes = readFileSync(sourceApkPath);
  validateRelease(release, sourceApkBytes);
}

const sourceApkSha256 = sourceApkBytes && createHash('sha256').update(sourceApkBytes).digest('hex');

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const filter = source => {
  if (blocked.test(source)) return false;
  const downloadsPath = `${sourceDownloads}${sep}`;
  const lowerSource = source.toLowerCase();
  if (lowerSource.startsWith(downloadsPath.toLowerCase())
    && (lowerSource.endsWith('.apk') || lowerSource.endsWith(`${sep}version.json`))) return false;
  const info = statSync(source);
  if (info.isFile() && info.size > maxBytes) { console.warn(`Skipped ${source} (over 25 MB).`); return false; }
  return true;
};

for (const file of ['index.html', '404.html', 'sw.js', 'sw-cache.js', 'manifest.webmanifest', 'site-appearance.css', 'site-appearance.js', 'masiyatunda-modern.css', 'placeholder.svg', 'careers.html', 'media.html', 'sanaa.html', 'admin.html', 'privacy.html', 'account-deletion.html', 'qunda-apk.html', 'robots.txt', 'sitemap.xml']) {
  if (existsSync(join(root, file))) cpSync(join(root, file), join(out, file));
}
if (existsSync(join(root, '.well-known'))) cpSync(join(root, '.well-known'), join(out, '.well-known'), { recursive: true });
for (const folder of ['img', 'slides', 'qunda']) {
  if (existsSync(join(root, folder))) cpSync(join(root, folder), join(out, folder), { recursive: true, filter });
}

const appVersion = { buildId, updatedAt: new Date().toISOString() };
writeFileSync(join(out, 'qunda', 'app', 'app-version.json'), `${JSON.stringify(appVersion, null, 2)}\n`);
const workerPath = join(out, 'qunda', 'sw.js');
const workerSource = readFileSync(workerPath, 'utf8');
if (!workerSource.includes("const CACHE='qunda-v274-brand';")) {
  throw new Error('The QUNDA service worker cache version must be explicitly updated when the app shell changes.');
}
const rootWorkerSource = readFileSync(join(out, 'sw.js'), 'utf8');
if (!rootWorkerSource.includes("version: 'v20'")) {
  throw new Error('The root service worker cache version must be updated with the current site shell.');
}
const appIndexPath = join(out, 'qunda', 'index.html');
const appIndexSource = readFileSync(appIndexPath, 'utf8');
if (!appIndexSource.includes('href="app/app.css?v=46"')) {
  throw new Error('The QUNDA app shell stylesheet and service worker versions are out of sync.');
}

{
  const html = readFileSync(appIndexPath, 'utf8');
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
  writeFileSync(appIndexPath, html.replace('<!-- Optional provider overrides', `${injection}<!-- Optional provider overrides`));
}

const apkPage = join(out, 'qunda-apk.html');
const apkPageSource = readFileSync(apkPage, 'utf8');
if (!/"softwareVersion":\s*"[^"]*"/.test(apkPageSource)
  || !/<strong>Latest version<\/strong><span>[^<]*/.test(apkPageSource)) {
  throw new Error('The QUNDA APK download page is missing version metadata fields.');
}
if (release) {
  // Publish one stable QUNDA URL and one immutable versioned URL for resumable downloads.
  const downloads = join(out, 'qunda', 'download');
  writeFileSync(join(downloads, 'QUNDA.apk'), sourceApkBytes);
  const outputApkSha256 = createHash('sha256').update(readFileSync(join(downloads, 'QUNDA.apk'))).digest('hex');
  if (outputApkSha256 !== sourceApkSha256) {
    throw new Error('Cloudflare output QUNDA APK does not match the release APK.');
  }
  const versionedApk = `QUNDA-${release.versionCode}.apk`;
  writeFileSync(join(downloads, versionedApk), sourceApkBytes);
  const versionedApkUrl = `/qunda/download/${versionedApk}`;
  const stableApkUrl = '/qunda/download/QUNDA.apk';
  writeFileSync(join(downloads, 'version.json'), `${JSON.stringify({
    ...release,
    url: versionedApkUrl,
    apk: versionedApkUrl,
    download_url: stableApkUrl,
  }, null, 2)}\n`);
  const publishedApkPage = apkPageSource
    .replace(/("softwareVersion":\s*)"[^"]*"/, `$1${JSON.stringify(release.versionName)}`)
    .replace(/("softwareVersion":\s*"[^"]*",)/, `$1\n    "downloadUrl": ${JSON.stringify(stableApkUrl)},`)
    .replace('<p class="notice">The signed QUNDA APK has not been published yet.</p>',
      `<a class="download" href="${stableApkUrl}" download="QUNDA.apk" type="application/vnd.android.package-archive">Download QUNDA APK</a>`)
    .replace(/(<strong>Latest version<\/strong><span>)[^<]*/, `$1${release.versionName} (version code ${release.versionCode})`);
  if (!/"downloadUrl":\s*"\/qunda\/download\/QUNDA\.apk"/.test(publishedApkPage)
    || !publishedApkPage.includes(`href="${stableApkUrl}"`)) {
    throw new Error('The published QUNDA APK page does not link to the validated local release asset.');
  }
  writeFileSync(apkPage, publishedApkPage);
} else {
  if (/downloadUrl|releases\/latest\/download\/QUNDA\.apk|class="download"/.test(apkPageSource)) {
    throw new Error('The unpublished QUNDA APK page still contains a download URL.');
  }
  console.log('No QUNDA release configured; building the web site without APK files.');
}

const homePage = join(out, 'index.html');
let homeHtml = readFileSync(homePage, 'utf8');
let homeDownloadFound = false;
homeHtml = homeHtml.replace(/<a class="app-dl" id="appDownload"[\s\S]*?<\/a>/, anchor => {
  homeDownloadFound = true;
  const href = release ? '/qunda/download/QUNDA.apk' : '/qunda-apk.html';
  if (!/href="[^"]*"/.test(anchor)) throw new Error('The QUNDA APK toolbar link has no href attribute.');
  let updated = anchor.replace(/href="[^"]*"/, `href="${href}"`).replace(/\sdownload="[^"]*"/, '');
  if (!release) return updated;
  updated = updated
    .replace('aria-label="QUNDA APK availability"', 'aria-label="Download QUNDA APK"')
    .replace('title="QUNDA APK availability"', 'title="Download QUNDA APK"');
  return updated.replace('<a ', '<a download="QUNDA.apk" ');
});
if (!homeDownloadFound) throw new Error('The QUNDA APK toolbar link was not found in the root page.');
if (!release && /id="appDownload"[^>]*download=/.test(homeHtml)) {
  throw new Error('The unpublished QUNDA APK toolbar link must not download the informational page as an APK.');
}
writeFileSync(homePage, homeHtml);

cpSync(join(root, '_redirects'), join(out, '_redirects'));
const builtRedirects = readFileSync(join(out, '_redirects'), 'utf8');
if (!/^\/ \/qunda\/ 200$/m.test(builtRedirects)) throw new Error('The root must be a 200 rewrite to /qunda/.');
for (const legacyRule of [
  '/milkyway-apk.html /qunda-apk.html 301',
  '/milkyway/download/QUNDA.apk /qunda/download/QUNDA.apk 301',
  '/milkyway/download/version.json /qunda/download/version.json 301',
  '/milkyway / 301',
  '/milkyway/ / 301',
  '/milkyway/* / 301',
]) {
  if (!builtRedirects.split(/\r?\n/).includes(legacyRule)) {
    throw new Error(`Missing legacy redirect rule: ${legacyRule}`);
  }
}
if (!existsSync(join(out, '404.html'))) throw new Error('Cloudflare Pages requires a top-level 404.html to disable SPA fallback for missing assets.');
const builtDownloads = join(out, 'qunda', 'download');
if (release) {
  if (!existsSync(join(builtDownloads, 'QUNDA.apk')) || !existsSync(join(builtDownloads, 'version.json'))) {
    throw new Error('A configured QUNDA release must publish both the APK and version metadata.');
  }
} else if (existsSync(join(builtDownloads, 'QUNDA.apk')) || existsSync(join(builtDownloads, 'version.json'))) {
  throw new Error('An unpublished QUNDA release must not leave HTML or stale APK metadata at download URLs.');
}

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
/qunda/app/*
  Cache-Control: public, max-age=0, must-revalidate
/qunda/download/version.json
  Cache-Control: no-cache
/qunda/app/app-version.json
  Cache-Control: no-store
${release ? `/qunda/download/QUNDA.apk
  Content-Type: application/vnd.android.package-archive
  Content-Disposition: attachment; filename="QUNDA.apk"
  Accept-Ranges: bytes
  Cache-Control: public, max-age=0, must-revalidate, no-transform
/qunda/download/QUNDA-${release.versionCode}.apk
  Content-Type: application/vnd.android.package-archive
  Content-Disposition: attachment; filename="QUNDA-${release.versionCode}.apk"
  Accept-Ranges: bytes
  Cache-Control: public, max-age=31536000, immutable, no-transform` : ''}
`);
console.log(`${process.env.NETLIFY === 'true' ? 'Netlify' : 'Cloudflare Pages'} build written to dist/.`);
