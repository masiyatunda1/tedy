(() => {
  const DEFAULT_SITE_APPEARANCE = 'galaxy-3d-dynamic';
  const STORAGE_KEY = 'masiyatunda_site_appearance';
  const appearances = new Set([DEFAULT_SITE_APPEARANCE, 'light-glass']);
  const root = document.documentElement;

  const normalizeAppearance = value => appearances.has(value) ? value : DEFAULT_SITE_APPEARANCE;
  const readAppearance = () => {
    try {
      return normalizeAppearance(window.localStorage.getItem(STORAGE_KEY));
    } catch (error) {
      console.warn('Site appearance preference is unavailable in this browser.', error);
      return DEFAULT_SITE_APPEARANCE;
    }
  };
  const syncControls = appearance => {
    document.querySelectorAll('[data-site-appearance-selector]').forEach(select => {
      select.value = appearance;
    });
  };
  const applyAppearance = appearance => {
    const selected = normalizeAppearance(appearance);
    root.dataset.siteAppearance = selected;
    root.style.colorScheme = selected === 'light-glass' ? 'light' : 'dark';
    const themeColor = document.querySelector('meta[name="theme-color"]');
    if (themeColor) themeColor.content = selected === 'light-glass' ? '#eaf2ff' : '#080b1c';
    syncControls(selected);
  };

  applyAppearance(readAppearance());

  document.addEventListener('change', event => {
    if (!(event.target instanceof HTMLSelectElement) || !event.target.matches('[data-site-appearance-selector]')) return;
    const selected = normalizeAppearance(event.target.value);
    applyAppearance(selected);
    try {
      window.localStorage.setItem(STORAGE_KEY, selected);
    } catch (error) {
      console.warn('Site appearance preference could not be saved in this browser.', error);
    }
  });

  window.addEventListener('storage', event => {
    if (event.key === STORAGE_KEY) applyAppearance(event.newValue);
  });

  window.addEventListener('pageshow', () => applyAppearance(readAppearance()));
})();
