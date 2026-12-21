// Masiyatunda site pages (home, media, Sanaa, careers, admin). MilkyWay has its own worker under /milkyway/.
importScripts('/sw-cache.js');
self.MWCache.install({
  prefix: 'masiyatunda-',
  version: 'v18',
  precache: ['/manifest.webmanifest', '/placeholder.svg', '/img/masiyatunda-logo-96.webp', '/img/masiyatunda-logo-192.webp', '/img/hero-placeholder.webp', '/slides/33886-720.webp', '/site-appearance.js', '/site-appearance.css', '/masiyatunda-modern.css', '/milkyway/media-images.js', '/milkyway/theme.css', '/milkyway/release.css', '/milkyway/themes.css?v=2', '/milkyway/mw-dialog.css', '/milkyway/live-themes.css?v=2', '/milkyway/mw-dialog.js'],
  // Keep the root shell network-first and leave the app's own service worker scopes alone.
  inScope: (address, request) => {
    const pathname = request.mode === 'navigate'
      ? address.pathname
      : new URL(request.referrer || self.location.href).pathname;
    return !(request.mode === 'navigate' && pathname === '/')
      && !pathname.startsWith('/qunda/')
      && !pathname.startsWith('/milkyway/');
  },
  legacy: [key => key === 'milkyway-v28-5-e2e-key-publish-retry'],
});
