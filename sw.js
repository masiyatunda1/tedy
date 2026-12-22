// Masiyatunda site pages (home, media, Sanaa, careers, admin). QUNDA app has its own worker under /qunda/.
importScripts('/sw-cache.js');
self.MWCache.install({
  prefix: 'masiyatunda-site-',
  version: 'v20',
  skipWaiting: true,
  precache: ['/manifest.webmanifest', '/placeholder.svg', '/img/qunda-icon.webp', '/img/qunda-lockup.webp', '/site-appearance.js', '/site-appearance.css', '/masiyatunda-modern.css', '/qunda/media-images.js', '/qunda/theme.css', '/qunda/release.css', '/qunda/themes.css?v=2', '/qunda/mw-dialog.css', '/qunda/live-themes.css?v=2', '/qunda/mw-dialog.js'],
  // Keep the root shell network-first and leave the app's own service worker scopes alone.
  inScope: address => address.pathname !== '/'
    && address.pathname !== '/qunda'
    && !address.pathname.startsWith('/qunda/')
    && !address.pathname.startsWith('/milkyway/'),
  legacy: [
    key => key.startsWith('masiyatunda-') && !key.startsWith('masiyatunda-site-'),
    key => key === 'milkyway-v28-5-e2e-key-publish-retry',
  ],
});
