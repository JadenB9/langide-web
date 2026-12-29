// Runs before first paint. Same rules as the rest of the site: a saved choice
// in localStorage `theme`, else dark; light sets data-theme.
(function () {
  var saved = null;
  try { saved = localStorage.getItem('theme'); } catch (e) { /* storage off */ }
  var black = false;
  try { black = localStorage.getItem('shade') === 'black'; } catch (e) { /* storage off */ }
  if (black) document.documentElement.setAttribute('data-shade', 'black');
  if (saved === 'light') document.documentElement.setAttribute('data-theme', 'light');
  else document.documentElement.removeAttribute('data-theme');
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', saved === 'light' ? '#ffffff' : black ? '#0a0a0a' : '#181a1b');
})();
