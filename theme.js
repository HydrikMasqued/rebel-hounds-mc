/* ===== Rebel Hounds MC - seasonal site theme =====
 * Reads the public site settings and applies the active holiday theme:
 *   Christmas  - falling snow, red/green accents
 *   Halloween  - drifting bats and leaves, orange/purple accents
 * The owner toggles this in the portal Owner panel -> Settings.
 * Self-contained: injects its own styles and particles, touches nothing
 * else, and quietly does nothing when the theme is off or settings are
 * unreachable.
 */
(function () {
  'use strict';

  var MODES = ['christmas', 'halloween'];
  var current = null;

  function injectStyle(id, css) {
    var el = document.getElementById(id);
    if (el) el.remove();
    var s = document.createElement('style');
    s.id = id;
    s.textContent = css;
    document.head.appendChild(s);
  }

  var BASE_CSS = [
    '@keyframes rhmc-fall {',
    '  0% { transform: translateY(-6vh) translateX(0) rotate(0deg); }',
    '  100% { transform: translateY(112vh) translateX(var(--rhmc-drift, 4vw)) rotate(var(--rhmc-spin, 360deg)); }',
    '}',
    '.rhmc-fx-layer { position: fixed; inset: 0; overflow: hidden; pointer-events: none; z-index: 9000; }',
    '.rhmc-fx-layer span { position: fixed; top: -6vh; will-change: transform; animation: rhmc-fall linear infinite; }'
  ].join('\n');

  var THEME_CSS = {
    christmas: [
      'html[data-theme="christmas"] { --primary: #c62828; }',
      'html[data-theme="christmas"] .navbar { box-shadow: 0 2px 0 #1e7b3c, 0 6px 22px rgba(198, 40, 40, 0.22); }',
      'html[data-theme="christmas"] .accent { color: #2ecc71; }',
      'html[data-theme="christmas"] .btn-primary:hover { background: #1e7b3c; border-color: #1e7b3c; }',
      'html[data-theme="christmas"] .section-title { text-shadow: 0 0 26px rgba(46, 125, 50, 0.35); }',
      'html[data-theme="christmas"] ::selection { background: rgba(46, 125, 50, 0.55); }'
    ].join('\n'),
    halloween: [
      'html[data-theme="halloween"] { --primary: #e65100; }',
      'html[data-theme="halloween"] .navbar { box-shadow: 0 2px 0 #7b1fa2, 0 6px 22px rgba(123, 31, 162, 0.28); }',
      'html[data-theme="halloween"] .accent { color: #ff7518; }',
      'html[data-theme="halloween"] .btn-primary:hover { background: #7b1fa2; border-color: #7b1fa2; }',
      'html[data-theme="halloween"] .section-title { text-shadow: 0 0 26px rgba(230, 81, 0, 0.35); }',
      'html[data-theme="halloween"] ::selection { background: rgba(123, 31, 162, 0.55); }'
    ].join('\n')
  };

  function clearFx() {
    var layer = document.querySelector('.rhmc-fx-layer');
    if (layer) layer.remove();
  }

  function spawnFx(mode) {
    clearFx();
    var conf = mode === 'christmas'
      ? { chars: ['\u2744', '\u2022', '\u2744'], count: 42, colors: ['#ffffff', '#e8f4ff', '#fff7d6'] }
      : { chars: ['\uD83E\uDD87', '\uD83C\uDF42', '\uD83C\uDF83'], count: 26, colors: ['#e65100', '#8e44ad', '#f57c00'] };
    var layer = document.createElement('div');
    layer.className = 'rhmc-fx-layer';
    layer.setAttribute('aria-hidden', 'true');
    for (var i = 0; i < conf.count; i++) {
      var s = document.createElement('span');
      s.textContent = conf.chars[i % conf.chars.length];
      s.style.left = (Math.random() * 100) + 'vw';
      s.style.fontSize = (8 + Math.random() * 16) + 'px';
      s.style.color = conf.colors[i % conf.colors.length];
      s.style.opacity = String(0.35 + Math.random() * 0.55);
      s.style.animationDuration = (7 + Math.random() * 11) + 's';
      s.style.animationDelay = '-' + (Math.random() * 18) + 's';
      s.style.setProperty('--rhmc-drift', (Math.random() * 16 - 8) + 'vw');
      s.style.setProperty('--rhmc-spin', Math.round(Math.random() * 720 - 360) + 'deg');
      s.style.filter = 'drop-shadow(0 0 6px rgba(0, 0, 0, 0.35))';
      layer.appendChild(s);
    }
    document.body.appendChild(layer);
  }

  function apply(mode) {
    if (mode === current) return;
    current = mode;
    if (MODES.indexOf(mode) === -1) {
      document.documentElement.removeAttribute('data-theme');
      clearFx();
      var style = document.getElementById('rhmcThemeStyle');
      if (style) style.remove();
      return;
    }
    document.documentElement.setAttribute('data-theme', mode);
    injectStyle('rhmcThemeStyle', BASE_CSS + '\n' + THEME_CSS[mode]);
    if (document.body) spawnFx(mode);
    else document.addEventListener('DOMContentLoaded', function () { spawnFx(mode); });
  }

  // Owner panel previews a theme right after saving it.
  window.__rhmcApplyTheme = function (mode) {
    current = null; // force re-apply
    apply(mode);
  };

  // Paint instantly from the last known mode, then confirm with the server.
  try {
    var cached = localStorage.getItem('rhmc_theme_mode');
    if (cached) apply(cached);
  } catch (e) {}

  fetch('api-admin.php?action=settings', { cache: 'no-store' })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      var mode = (d && d.theme && d.theme.mode) ? d.theme.mode : 'none';
      apply(mode);
      try { localStorage.setItem('rhmc_theme_mode', mode); } catch (e) {}
    })
    .catch(function () { /* keep whatever is cached */ });
})();
