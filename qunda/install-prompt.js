(() => {
  const INSTALL_FLAG = 'mw_app_installed';
  const userAgent = navigator.userAgent || '';
  const platform = (navigator.userAgentData?.platform || navigator.platform || '').toLowerCase();
  const isIOS = /iphone|ipad|ipod/i.test(userAgent)
    || (platform === 'macintel' && Number(navigator.maxTouchPoints) > 1);
  const isAndroid = /android/i.test(userAgent) || platform.includes('android');
  const isDesktop = !isIOS && !isAndroid && (
    /windows|mac|linux|chrome os/.test(platform)
    || /windows nt|macintosh|mac os x|x11;.*linux|cros/i.test(userAgent)
  );
  const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches === true
    || navigator.standalone === true;
  let installedInSession = false;
  let deferredPrompt = null;
  let installButton = null;
  let installGuide = null;
  let installGuideSheet = null;

  const isInstalled = () => {
    if (installedInSession || isStandalone()) return true;
    try {
      return window.localStorage.getItem(INSTALL_FLAG) === '1';
    } catch (error) {
      console.warn('[install] Installed state is unavailable in this browser.', error);
      return false;
    }
  };

  const closeGuide = (restoreFocus = true) => {
    if (!installGuide || installGuide.hidden) return;
    installGuide.hidden = true;
    installButton?.setAttribute('aria-expanded', 'false');
    if (restoreFocus && !installButton.hidden) installButton.focus();
  };

  const updateVisibility = () => {
    if (!installButton) return;
    if (isInstalled()) {
      closeGuide(false);
      installButton.hidden = true;
      return;
    }
    installButton.hidden = !(isIOS || (isDesktop && deferredPrompt));
  };

  const markInstalled = () => {
    installedInSession = true;
    deferredPrompt = null;
    try {
      window.localStorage.setItem(INSTALL_FLAG, '1');
    } catch (error) {
      console.warn('[install] Installed state could not be saved in this browser.', error);
    }
    closeGuide(false);
    updateVisibility();
  };

  const openGuide = () => {
    if (!installGuide || isInstalled()) {
      updateVisibility();
      return;
    }
    installGuide.hidden = false;
    installButton.setAttribute('aria-expanded', 'true');
    installGuideSheet.focus();
  };

  const promptInstall = async () => {
    const prompt = deferredPrompt;
    if (!prompt || !isDesktop || isInstalled()) {
      updateVisibility();
      return;
    }
    deferredPrompt = null;
    updateVisibility();
    try {
      await prompt.prompt();
      const choice = await prompt.userChoice;
      if (choice?.outcome === 'accepted') markInstalled();
      else updateVisibility();
    } catch (error) {
      console.warn('[install] The browser install prompt could not be opened.', error);
      updateVisibility();
    }
  };

  const initialize = () => {
    installButton = document.getElementById('installAppButton');
    installGuide = document.getElementById('installGuide');
    installGuideSheet = installGuide?.querySelector('.install-guide-sheet');
    if (!installButton || !installGuide || !installGuideSheet) {
      console.error('[install] Install UI could not be initialized because its elements are missing.');
      return;
    }

    installButton.addEventListener('click', () => {
      if (isIOS) openGuide();
      else if (isDesktop) void promptInstall();
    });
    installGuide.addEventListener('click', event => {
      if (event.target.closest?.('[data-install-guide-done]')) markInstalled();
      else if (event.target.closest?.('[data-install-guide-dismiss]')) closeGuide();
    });
    installGuide.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeGuide();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = [...installGuideSheet.querySelectorAll('button:not([disabled])')];
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });
    updateVisibility();
  };

  window.addEventListener('beforeinstallprompt', event => {
    if (!isDesktop) return;
    event.preventDefault();
    if (isInstalled()) {
      updateVisibility();
      return;
    }
    deferredPrompt = event;
    updateVisibility();
  });
  window.addEventListener('appinstalled', markInstalled);
  window.addEventListener('storage', event => {
    if (event.key !== INSTALL_FLAG) return;
    installedInSession = event.newValue === '1';
    updateVisibility();
  });
  const displayMode = window.matchMedia?.('(display-mode: standalone)');
  displayMode?.addEventListener?.('change', updateVisibility);
  window.addEventListener('pageshow', updateVisibility);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize, { once: true });
  } else {
    initialize();
  }
})();
