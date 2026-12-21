// Masiyatunda public pages (home, media, Sanaa, careers, admin). QUNDA has its own worker under /qunda/.
importScripts('/sw-cache.js');
self.MWCache.install({
  prefix: 'masiyatunda-',
  version: 'v19',
  precache: ['/', '/manifest.webmanifest', '/placeholder.svg', '/img/masiyatunda-logo-96.webp', '/img/masiyatunda-logo-192.webp', '/img/hero-placeholder.webp', '/slides/33886-720.webp', '/site-appearance.js', '/site-appearance.css', '/qunda/media-images.js', '/qunda/theme.css', '/qunda/release.css', '/qunda/themes.css?v=2', '/qunda/mw-dialog.css', '/qunda/live-themes.css?v=2', '/qunda/mw-dialog.js'],
  // QUNDA pages are left to the QUNDA worker; the old site cache name is cleared.
  inScope: (address, request) => request.mode === 'navigate'
    ? address.pathname !== '/' && !address.pathname.startsWith('/qunda/')
    : !new URL(request.referrer || self.location.href).pathname.startsWith('/qunda/'),
  legacy: [key => key === 'milkyway-v28-5-e2e-key-publish-retry'],
});
