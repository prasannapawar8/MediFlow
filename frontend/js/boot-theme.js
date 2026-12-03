/*
 * Classic (non-module) script loaded synchronously in <head>: applies the saved / preferred
 * theme before first paint so there is no flash. Lives in a file (not inline) because the
 * server's Content-Security-Policy is `script-src 'self'`.
 */
(function () {
  try {
    var t = localStorage.getItem('mediflow_theme');
    if (!t) t = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', t);
    var h = location.hash;
    if (h.indexOf('#/display') === 0) {
      document.documentElement.classList.add('boot-display');
      // The board keeps its own theme (dark unless chosen otherwise on the board).
      if (localStorage.getItem('mediflow_display_theme') === 'light') document.documentElement.classList.add('boot-display-light');
    }
    // Full-screen auth screens: hide the shell before first paint too.
    if (/^#\/(login|signup|setup|change-password)(\?|$|\/)/.test(h)) document.documentElement.classList.add('boot-auth');
  } catch (e) {}
})();
