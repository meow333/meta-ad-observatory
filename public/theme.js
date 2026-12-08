(() => {
  const key = 'omnibuz:meta:theme';
  const media = matchMedia('(prefers-color-scheme: dark)');
  const read = () => { try { return localStorage.getItem(key); } catch { return null; } };
  let preference = read();
  const preferred = () => ['light', 'dark'].includes(preference) ? preference : media.matches ? 'dark' : 'light';
  function apply(theme, suppress = false) {
    let override;
    if (suppress) {
      override = document.createElement('style');
      override.textContent = '*,*::before,*::after{transition:none!important}';
      document.head.append(override);
    }
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0d1420' : '#f7f9fc');
    const button = document.getElementById('theme-toggle');
    if (button) {
      button.setAttribute('aria-pressed', String(theme === 'dark'));
      button.title = `Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`;
      document.getElementById('theme-label').textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
    }
    if (override) {
      void document.body.offsetHeight;
      requestAnimationFrame(() => requestAnimationFrame(() => override.remove()));
    }
  }
  // Run before the stylesheet and first paint to avoid a light flash in dark mode.
  apply(preferred());
  document.addEventListener('DOMContentLoaded', () => {
    apply(preferred());
    document.getElementById('theme-toggle').addEventListener('click', () => {
      preference = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(key, preference); } catch { /* the toggle still works without storage */ }
      apply(preference, true);
    });
  });
  media.addEventListener('change', () => { if (!['light', 'dark'].includes(preference)) apply(preferred(), true); });
  window.addEventListener('storage', event => {
    if (event.key === key) { preference = read(); apply(preferred(), true); }
  });
})();
