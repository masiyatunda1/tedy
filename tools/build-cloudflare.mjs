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
const configuredApkDownloadUrl = process.env.APK_DOWNLOAD_URL?.trim() || '';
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
  validateApkBytes(apkBytes);
}

function validateApkBytes(apkBytes) {
  if (apkBytes.length < 1024 * 1024 || apkBytes[0] !== 0x50 || apkBytes[1] !== 0x4b) {
    throw new Error('QUNDA APK is missing, truncated, or not a ZIP-based APK.');
  }
  if (apkBytes.length > maxBytes) throw new Error('QUNDA APK exceeds the Cloudflare Pages per-file limit.');
}

if (configuredApkDownloadUrl && configuredQundaReleaseBaseUrl) {
  throw new Error('Configure only one APK source: APK_DOWNLOAD_URL or QUNDA_RELEASE_BASE_URL.');
}

if (configuredApkDownloadUrl) {
  let apkAddress;
  try { apkAddress = new URL(configuredApkDownloadUrl); }
  catch { throw new Error('APK_DOWNLOAD_URL must be a valid HTTPS URL.'); }
  if (apkAddress.protocol !== 'https:' || !apkAddress.hostname || apkAddress.username || apkAddress.password || apkAddress.hash) {
    throw new Error('APK_DOWNLOAD_URL must be an HTTPS URL without credentials or fragment.');
  }
  let apkResponse;
  try {
    apkResponse = await fetch(apkAddress, { signal: AbortSignal.timeout(30_000) });
  } catch {
    console.warn('APK_DOWNLOAD_URL could not be reached; the site will show the unavailable-download message.');
  }
  if (apkResponse) {
    if (!apkResponse.ok) {
      console.warn(`APK_DOWNLOAD_URL returned HTTP ${apkResponse.status}; the site will show the unavailable-download message.`);
    } else {
      try {
        const finalAddress = new URL(apkResponse.url);
        if (finalAddress.protocol !== 'https:' || finalAddress.username || finalAddress.password) {
          throw new Error('The configured APK URL redirected to an invalid target.');
        }
        const contentLength = Number(apkResponse.headers.get('content-length'));
        if (Number.isFinite(contentLength) && contentLength > maxBytes) {
          throw new Error('QUNDA APK exceeds the Cloudflare Pages per-file limit.');
        }
        const remoteApkBytes = Buffer.from(await apkResponse.arrayBuffer());
        validateApkBytes(remoteApkBytes);
        sourceApkBytes = remoteApkBytes;
      } catch (error) {
        console.warn(`APK_DOWNLOAD_URL did not provide a publishable APK (${error.message}); the site will show the unavailable-download message.`);
      }
    }
  }
} else if (configuredQundaReleaseBaseUrl) {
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
} else if (existsSync(sourceApkPath)) {
  sourceApkBytes = readFileSync(sourceApkPath);
  if (existsSync(sourceVersionPath)) {
    release = JSON.parse(readFileSync(sourceVersionPath, 'utf8'));
    validateRelease(release, sourceApkBytes);
  } else {
    validateApkBytes(sourceApkBytes);
  }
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

for (const file of ['index.html', 'sw.js', 'sw-cache.js', 'manifest.webmanifest', 'placeholder.svg', 'masiyatunda-modern.css', 'site-appearance.css', 'site-appearance.js', 'careers.html', 'media.html', 'sanaa.html', 'admin.html', 'privacy.html', 'account-deletion.html', 'qunda-apk.html', 'robots.txt', 'sitemap.xml']) {
  if (existsSync(join(root, file))) cpSync(join(root, file), join(out, file));
}
for (const file of ['masiyatunda-modern.css', 'site-appearance.css', 'site-appearance.js']) {
  if (!existsSync(join(out, file))) throw new Error(`The root website asset was not copied into the Cloudflare build: ${file}`);
}
const rootHomepage = readFileSync(join(out, 'index.html'), 'utf8');
if (/<(?:link|script)\b[^>]*(?:href|src)=["']\/qunda\/[^"']+\.(?:css|js)(?:\?[^"']*)?["']/i.test(rootHomepage)) {
  throw new Error('The root website must not load QUNDA application CSS or JavaScript.');
}
if ((rootHomepage.match(/<a\b[^>]*href=["']\/qunda\/["']/gi) || []).length !== 1) {
  throw new Error('The root website must contain exactly one QUNDA app link.');
}
if (!rootHomepage.includes('href="/qunda-apk.html"')
  || !/href=["']\/qunda\/["']/i.test(rootHomepage)
  || /github\.com\/[^"']+\/releases\//i.test(rootHomepage)) {
  throw new Error('The root website must use the APK status page and browser-app fallback, not a GitHub release URL.');
}
if (existsSync(join(root, '.well-known'))) cpSync(join(root, '.well-known'), join(out, '.well-known'), { recursive: true });
for (const folder of ['img', 'slides', 'qunda']) {
  if (existsSync(join(root, folder))) cpSync(join(root, folder), join(out, folder), { recursive: true, filter });
}
const qundaAppAssets = [
  'qunda/index.html',
  'qunda/sw.js',
  'qunda/manifest.json',
  'qunda/splash.css',
  'qunda/splash.js',
  'qunda/app/app.css',
  'qunda/app/main.js',
  'qunda/brand/qunda-icon.webp',
  'qunda/brand/qunda-lockup.webp',
];
for (const file of qundaAppAssets) {
  if (!existsSync(join(out, file)) || !statSync(join(out, file)).isFile()) {
    throw new Error(`QUNDA app shell asset is missing from the Cloudflare build: ${file}`);
  }
}
const qundaHtml = readFileSync(join(out, 'qunda', 'index.html'), 'utf8');
for (const asset of ['splash.css', 'splash.js', 'app/app.css', 'app/main.js', 'manifest.json']) {
  if (!qundaHtml.includes(asset)) throw new Error(`QUNDA app shell does not reference its expected asset: ${asset}`);
}

const appVersion = { buildId, updatedAt: new Date().toISOString() };
writeFileSync(join(out, 'qunda', 'app', 'app-version.json'), `${JSON.stringify(appVersion, null, 2)}\n`);
const workerPath = join(out, 'qunda', 'sw.js');
const workerSource = readFileSync(workerPath, 'utf8');
if (!workerSource.includes("const CACHE='qunda-v273-brand';")) {
  throw new Error('The QUNDA service worker cache version must be explicitly updated when the app shell changes.');
}

{
  const appIndex = join(out, 'qunda', 'index.html');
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

const apkPage = join(out, 'qunda-apk.html');
const apkPageSource = readFileSync(apkPage, 'utf8');
if (!/"softwareVersion":\s*"[^"]*"/.test(apkPageSource)
  || !/<strong>Latest version<\/strong><span>[^<]*/.test(apkPageSource)
  || !/<p class="notice" id="apkStatus"[^>]*>[\s\S]*?href="\/qunda\/"/.test(apkPageSource)
  || /github\.com\/[^"']+\/releases\//i.test(apkPageSource)) {
  throw new Error('The QUNDA APK download page is missing version metadata fields.');
}
if (sourceApkBytes) {
  // Publish the stable URL and, when release metadata exists, an immutable versioned URL.
  const downloads = join(out, 'qunda', 'download');
  writeFileSync(join(downloads, 'QUNDA.apk'), sourceApkBytes);
  const outputApkSha256 = createHash('sha256').update(readFileSync(join(downloads, 'QUNDA.apk'))).digest('hex');
  if (outputApkSha256 !== sourceApkSha256) {
    throw new Error('Cloudflare output QUNDA APK does not match the release APK.');
  }
  const versionName = release?.versionName || 'Available';
  const apkPageHtml = apkPageSource
    .replace(/"softwareVersion":\s*"[^"]*"/, `"softwareVersion":${JSON.stringify(versionName)}`)
    .replace(/(<strong>Latest version<\/strong><span>)[^<]*/, `$1${release ? `${release.versionName} (version code ${release.versionCode})` : 'Available'}`)
    .replace(/<p class="notice" id="apkStatus"[^>]*>[\s\S]*?<\/p>/, '<a class="download" href="/qunda/download/QUNDA.apk" download="QUNDA.apk" type="application/vnd.android.package-archive">Download QUNDA APK</a>');
  if (apkPageHtml === apkPageSource) throw new Error('Could not configure the verified APK download page.');
  writeFileSync(apkPage, apkPageHtml);
  if (release) {
    const versionedApk = `QUNDA-${release.versionCode}.apk`;
    writeFileSync(join(downloads, versionedApk), sourceApkBytes);
    const versionedApkUrl = `/qunda/download/${versionedApk}`;
    writeFileSync(join(downloads, 'version.json'), `${JSON.stringify({ ...release, url: versionedApkUrl, apk: versionedApkUrl }, null, 2)}\n`);
  }
  const homePagePath = join(out, 'index.html');
  const homePage = readFileSync(homePagePath, 'utf8');
  const downloadHomePage = homePage.replace(
    'id="appDownload" href="/qunda-apk.html"',
    'id="appDownload" href="/qunda/download/QUNDA.apk" download="QUNDA.apk"',
  );
  if (downloadHomePage === homePage) throw new Error('Could not configure the homepage APK download button.');
  writeFileSync(homePagePath, downloadHomePage);
} else {
  const apkPageHtml = apkPageSource
    .replace(/"softwareVersion":\s*"[^"]*"/, '"softwareVersion":"Not published"')
    .replace(/(<strong>Latest version<\/strong><span>)[^<]*/, '$1Not published');
  writeFileSync(apkPage, apkPageHtml);
  console.log('No verified QUNDA APK is available; building the site with download-unavailable status.');
}

// Legacy account paths open the primary QUNDA app.
const redirectRules = [
  '/account.html /qunda/ 301',
  '/account /qunda/ 301',
  '/portal.html / 301',
  '/portal / 301',
  '',
].join('\n');
if (/^\/(?:qunda\/?)?\s+/mi.test(redirectRules)) {
  throw new Error('Cloudflare redirects must not shadow the root or /qunda/ app entry.');
}
writeFileSync(join(out, '_redirects'), redirectRules);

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
${sourceApkBytes ? `/qunda/download/QUNDA.apk
  Content-Type: application/vnd.android.package-archive
  Content-Disposition: attachment; filename="QUNDA.apk"
  Accept-Ranges: bytes
  Cache-Control: public, max-age=0, must-revalidate, no-transform` : ''}${release ? `
/qunda/download/QUNDA-${release.versionCode}.apk
  Content-Type: application/vnd.android.package-archive
  Content-Disposition: attachment; filename="QUNDA-${release.versionCode}.apk"
  Accept-Ranges: bytes
  Cache-Control: public, max-age=31536000, immutable, no-transform` : ''}
`);
console.log(`${process.env.NETLIFY === 'true' ? 'Netlify' : 'Cloudflare Pages'} build written to dist/.`);
