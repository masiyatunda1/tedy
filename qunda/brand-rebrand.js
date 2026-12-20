(() => {
  const nativeApp = typeof globalThis.Capacitor?.isNativePlatform === 'function'
    && globalThis.Capacitor.isNativePlatform();
  if (!nativeApp && !location.pathname.startsWith('/milkyway/')) return;

  const replaceBrandText = (value) => String(value)
    .replace(/Milky\s*Way|MilkyWay|M1Q/gi, 'QUNDA')
    .replace(/MilkyWay — (?:Freedom\. Truth\. Light\.|Uhuru\. Ukweli\. Nuru\.|Liberté\. Vérité\. Lumière\.|Libertad\. Verdad\. Luz\.|Liberdade\. Verdade\. Luz\.|Freiheit\. Wahrheit\. Licht\.|Свобода\. Истина\. Свет\.|自由、真理与光明。|自由。真実。光。)/gi, 'QUNDA — FREEDOM. TRUTH. ONE VOICE.')
    .replace(/Freedom\.\s*Truth\.\s*Light\./gi, 'FREEDOM. TRUTH. ONE VOICE.');

  const rebrandNode = (node) => {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.matches('script, style, textarea')) return;

    if (node.hasAttribute('alt')) node.alt = replaceBrandText(node.alt);
    if (node.hasAttribute('aria-label')) node.setAttribute('aria-label', replaceBrandText(node.getAttribute('aria-label')));
    if (node.hasAttribute('title')) node.setAttribute('title', replaceBrandText(node.getAttribute('title')));
    if (node.hasAttribute('placeholder')) node.setAttribute('placeholder', replaceBrandText(node.getAttribute('placeholder')));
    if (node.tagName === 'META' && node.hasAttribute('content')) {
      node.setAttribute('content', replaceBrandText(node.getAttribute('content')));
    }

    if (node.tagName === 'IMG') {
      const src = node.getAttribute('src') || '';
      if (/milkyway|m1q/i.test(src)) {
        const isIcon = /(?:icon|logo|favicon)/i.test(src);
        node.setAttribute('src', isIcon ? 'brand/qunda-icon.webp' : 'brand/qunda-lockup.webp');
      }
    }
  };

  const walk = (root) => {
    if (!root) return;
    if (root.nodeType === Node.TEXT_NODE) {
      if (root.parentElement && !root.parentElement.closest('script, style, textarea')) {
        root.nodeValue = replaceBrandText(root.nodeValue);
      }
      return;
    }
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return;
    rebrandNode(root.nodeType === Node.ELEMENT_NODE ? root : document.documentElement);
    for (const node of root.querySelectorAll ? root.querySelectorAll('*') : []) rebrandNode(node);
    for (const node of root.querySelectorAll ? root.querySelectorAll('*') : []) {
      for (const child of node.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) child.nodeValue = replaceBrandText(child.nodeValue);
      }
    }
  };

  const run = () => {
    document.title = replaceBrandText(document.title);
    walk(document);
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run, { once: true });
  else run();

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === 'characterData') {
        mutation.target.nodeValue = replaceBrandText(mutation.target.nodeValue);
      }
      for (const node of mutation.addedNodes) walk(node);
    }
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['alt', 'aria-label', 'title', 'placeholder', 'content', 'src']
  });
})();
