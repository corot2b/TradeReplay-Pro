// Runs before the page is drawn (a plain script in <head>, not a module): the saved light/dark
// theme and the user's theme colors, saved by js/theme.js, so the first paint already has them.
// A file of its own because the page's Content-Security-Policy allows no inline scripts.
// Android's native WebView fits this desktop layout using its overview mode.
if (window.__TRADEREPLAY_DESKTOP_VIEW__) {
  document.querySelector('meta[name="viewport"]').content = 'width=1440, user-scalable=no, viewport-fit=cover';
}

try {
  const t = JSON.parse(localStorage.getItem('tradereplay.theme'));
  const mode = t === 'light' ? 'light' : 'dark';
  if (mode === 'light') document.documentElement.dataset.theme = 'light';
  else document.documentElement.style.backgroundColor = '#000000';
  const p = JSON.parse(localStorage.getItem('tradereplay.paint'));
  if (p && p.v === 8 && p.mode === mode) for (const k in p.vars) document.documentElement.style.setProperty(k, p.vars[k]);
} catch {}
