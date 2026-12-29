/* Rebel Hounds MC - site-wide page zoom control
   Scales the entire page up/down for readability and remembers the choice. */
(function () {
  'use strict';

  var KEY = 'rhmc_page_zoom';
  var MIN = 50, MAX = 200, STEP = 10, DEFAULT = 100;

  function clamp(z) { return Math.max(MIN, Math.min(MAX, z)); }

  function getZoom() {
    try {
      var v = parseInt(localStorage.getItem(KEY), 10);
      if (!isNaN(v)) return clamp(v);
    } catch (e) {}
    return DEFAULT;
  }

  function setZoom(z) {
    z = clamp(z);
    try { localStorage.setItem(KEY, String(z)); } catch (e) {}
    apply(z);
  }

  function apply(z) {
    var root = document.documentElement;
    // CSS zoom reflows content and scales everything, like browser zoom.
    root.style.zoom = (z / 100);
    root.setAttribute('data-page-zoom', z);
    // Zooming can leak a few px of horizontal overflow (wide widgets like the
    // ticker). Clip it so it never adds a horizontal scrollbar. "clip" keeps
    // vertical scroll and nested scroll containers intact.
    root.style.overflowX = z > 100 ? 'clip' : '';
    var label = document.getElementById('pzValue');
    if (label) label.textContent = z + '%';
    // Keep the control itself a constant, readable size as the page scales.
    var wrap = document.getElementById('pageZoom');
    if (wrap) wrap.style.zoom = (100 / z);
  }

  var STYLE = [
    '#pageZoom{position:fixed;left:16px;bottom:16px;z-index:99999;display:flex;',
    'align-items:center;gap:4px;background:rgba(18,18,18,0.92);border:1px solid #2a2a2a;',
    'border-radius:24px;padding:6px 10px;box-shadow:0 6px 22px rgba(0,0,0,0.45);',
    'font-family:inherit;user-select:none;}',
    '#pageZoom .pz-btn{width:32px;height:32px;display:grid;place-items:center;',
    'background:transparent;color:#e8e8e8;border:1px solid #333;border-radius:50%;',
    'cursor:pointer;font-size:13px;font-weight:700;line-height:1;transition:background .15s ease,border-color .15s ease;}',
    '#pageZoom .pz-btn:hover{background:#2c2c2c;border-color:#c0392b;}',
    '#pageZoom .pz-btn:focus-visible{outline:2px solid #c0392b;outline-offset:2px;}',
    '#pageZoom .pz-value{min-width:52px;text-align:center;color:#e8e8e8;',
    'font-size:13px;font-variant-numeric:tabular-nums;letter-spacing:.3px;}',
    '#pageZoom .pz-reset{font-size:15px;}',
    '@media (max-width:600px){#pageZoom{left:12px;bottom:12px;transform:scale(0.92);transform-origin:left bottom;}}'
  ].join('');

  function build() {
    if (document.getElementById('pageZoom')) return;

    var style = document.createElement('style');
    style.textContent = STYLE;
    document.head.appendChild(style);

    var wrap = document.createElement('div');
    wrap.id = 'pageZoom';
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', 'Page zoom');
    wrap.innerHTML =
      '<button type="button" class="pz-btn" data-pz="out" aria-label="Zoom out" title="Zoom out">A&minus;</button>' +
      '<span class="pz-value" id="pzValue">' + getZoom() + '%</span>' +
      '<button type="button" class="pz-btn" data-pz="in" aria-label="Zoom in" title="Zoom in">A+</button>' +
      '<button type="button" class="pz-btn pz-reset" data-pz="reset" aria-label="Reset zoom" title="Reset zoom">&#8634;</button>';
    document.body.appendChild(wrap);

    wrap.addEventListener('click', function (e) {
      var b = e.target.closest('[data-pz]');
      if (!b) return;
      var action = b.getAttribute('data-pz');
      if (action === 'in') setZoom(getZoom() + STEP);
      else if (action === 'out') setZoom(getZoom() - STEP);
      else if (action === 'reset') setZoom(DEFAULT);
    });
  }

  function init() {
    build();
    apply(getZoom());
  }

  // Apply the saved zoom right away to avoid a flash of unscaled content.
  apply(getZoom());
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
