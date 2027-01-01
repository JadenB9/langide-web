// Runs before first paint. Same rules as the rest of the site: a saved choice
// in localStorage `theme`, else dark; light sets data-theme.
(function () {
  var saved = null;
  try { saved = localStorage.getItem('theme'); } catch (e) { /* storage off */ }
  if (saved === 'light') document.documentElement.setAttribute('data-theme', 'light');
  else document.documentElement.removeAttribute('data-theme');
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', saved === 'light' ? '#f2f1ef' : '#181a1b');
})();
