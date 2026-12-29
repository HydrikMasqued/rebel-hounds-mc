/* ===== Rebel Hounds MC - Club Dossier =====
 * Fictional FiveM roleplay relationship dossier.
 *
 * Data is shared between authorized club members through the site's
 * existing store (api-store.php?key=dossier): any signed-in member can
 * read, officers and above can edit - the same rules as the other
 * portal sections. A localStorage copy keeps the page usable between
 * syncs and resolves conflicts by newest update.
 */
(function () {
  'use strict';

  var DOC_KEY = 'dossier';
  var LS_KEY = 'rhmc_dossier_data';
  var MOTION_KEY = 'rhmc_dossier_motion';
  var CORE_ID = 'rebel-hounds-core';

  var defaultSettings = {
    clubName: 'Rebel Hounds MC',
    shortMark: 'RH',
    subtitle: 'Club Dossier',
    accentColor: '#c0392b',
    currency: 'USD',
    entityTypes: ['Organization', 'Business', 'Person'],
    relationshipTypes: ['Business', 'Alliance', 'Conflict/War', 'Affiliated', 'Other'],
    customFields: []
  };

  var coreEntry = {
    id: CORE_ID,
    type: 'organization',
    name: 'Rebel Hounds MC',
    role: 'Core organization',
    status: 'Active',
    contact: '',
    notes: '',
    customFields: {},
    core: true
  };

  var state = null;
  var activeView = 'network';
  var selectedId = null;
  var editingId = null;
  var editingLinkId = null;
  var zoom = 100;
  var toastTimer = null;
  var NODE_W = 232;
  var NODE_H = 106;

  /* ---------- helpers ---------- */
  function $(s, root) { return (root || document).querySelector(s); }
  function $$(s, root) { return Array.prototype.slice.call((root || document).querySelectorAll(s)); }

  function esc(value) {
    var d = document.createElement('div');
    d.textContent = String(value == null ? '' : value);
    return d.innerHTML;
  }

  function escAttr(value) {
    return esc(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function slugify(value) {
    return String(value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'custom';
  }

  function uid(prefix) {
    var rnd = (window.crypto && crypto.randomUUID)
      ? crypto.randomUUID()
      : Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    return prefix + '-' + rnd;
  }

  function canEdit() {
    return (typeof hasRole === 'function') ? hasRole('officer') : false;
  }

  function typeLabel(type) {
    var all = (state.settings.entityTypes || []).concat(defaultSettings.entityTypes);
    for (var i = 0; i < all.length; i++) if (slugify(all[i]) === type) return all[i];
    return String(type || 'Other');
  }

  function typeMark(type) {
    if (type === 'business') return 'BIZ';
    if (type === 'person') return 'PPL';
    return 'ORG';
  }

  function kindClass(kind) {
    var k = slugify(kind);
    return ['business', 'alliance', 'conflict-war', 'affiliated'].indexOf(k) > -1 ? k : 'other';
  }

  function relationLabel(kind) {
    var all = (state.settings.relationshipTypes || []).concat(defaultSettings.relationshipTypes);
    for (var i = 0; i < all.length; i++) if (slugify(all[i]) === kind) return all[i];
    return String(kind || 'Other');
  }

  function money(n) {
    var value = Number(n) || 0;
    if (state.settings.currency === 'GTC') {
      return 'GTC ' + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    try {
      return new Intl.NumberFormat('en-US', { style: 'currency', currency: state.settings.currency || 'USD', maximumFractionDigits: 2 }).format(value);
    } catch (e) {
      return '$' + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
  }

  function prettyDate(v) {
    if (!v) return '';
    try { return new Date(v + 'T12:00:00').toLocaleDateString(); } catch (e) { return String(v); }
  }

  function entityById(id) {
    for (var i = 0; i < state.entities.length; i++) if (state.entities[i].id === id) return state.entities[i];
    return null;
  }

  function uniqueLabels(value, fallback) {
    var raw = Array.isArray(value) ? value : String(value || '').split(',');
    var out = [];
    var seen = {};
    raw.forEach(function (item) {
      var label = String(item || '').trim();
      var key = slugify(label);
      if (!label || seen[key]) return;
      seen[key] = true;
      out.push(label);
    });
    return out.length ? out.slice(0, 12) : fallback.slice();
  }

  function uniqueFields(value) {
    var raw = Array.isArray(value) ? value : String(value || '').split(',');
    var out = [];
    var seen = {};
    raw.forEach(function (item) {
      var label = String(item || '').trim();
      var key = label.toLowerCase();
      if (!label || seen[key]) return;
      seen[key] = true;
      out.push(label);
    });
    return out.slice(0, 12);
  }

  /* ---------- persistence (site store + local cache) ---------- */
  function readLocal() {
    try {
      var p = JSON.parse(localStorage.getItem(LS_KEY));
      if (!p) return null;
      if (p && p.data && typeof p.updated === 'number') return p;
      return { updated: 0, data: p };
    } catch (e) { return null; }
  }

  function isEmptyDoc(data) {
    if (!data) return true;
    var ents = (data.entities || []).filter(function (e) { return e && e.id !== CORE_ID; });
    return ents.length === 0 && (data.links || []).length === 0;
  }

  function writeLocal(env) {
    try {
      // Safety net: keep the previous (different) record before overwriting so a
      // bad sync can never silently destroy entries - it can be restored.
      var prev = readLocal();
      if (prev && !isEmptyDoc(prev.data) && JSON.stringify(prev.data) !== JSON.stringify(env.data)) {
        try { localStorage.setItem(LS_KEY + '_backup', JSON.stringify(prev)); } catch (e) {}
      }
      localStorage.setItem(LS_KEY, JSON.stringify(env));
      return true;
    } catch (e) { return false; }
  }

  function pullServer(cb) {
    fetch('api-store.php?key=' + DOC_KEY + '&t=' + Date.now())
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) { cb(d && !d.empty ? d : null, true); })
      .catch(function () { cb(null, false); });
  }

  function pushServer(env, cb) {
    fetch('api-store.php?key=' + DOC_KEY, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updated: env.updated, data: env.data })
    })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) { cb(!!(d && d.success)); })
      .catch(function () { cb(false); });
  }

  function setSaveStatus(text, cls) {
    var el = $('#dsSaveStatus');
    if (!el) return;
    el.textContent = text;
    el.className = 'ds-save-status' + (cls ? ' ' + cls : '');
  }

  function save(explicit) {
    var env;
    try {
      env = { updated: Date.now(), data: state };
      localStorage.setItem(LS_KEY, JSON.stringify(env));
    } catch (e) {
      setSaveStatus('Storage full - not saved', 'warn');
      toast('Browser storage is full - changes were not saved.');
      return false;
    }
    setSaveStatus('Saved', 'ok');
    pushServer(env, function (ok) {
      if (ok) { setSaveStatus('Saved', 'ok'); }
      else {
        setSaveStatus('Saved in this browser', 'warn');
        if (explicit) toast('Saved in this browser, but the club record did not update.');
        else if (window.console) console.warn('[dossier] server sync failed, will retry on next change');
      }
    });
    return true;
  }

  function normalize(data) {
    var out = data && typeof data === 'object' ? data : {};
    out.settings = Object.assign({}, defaultSettings, out.settings || {});
    out.settings.entityTypes = uniqueLabels(out.settings.entityTypes, defaultSettings.entityTypes);
    out.settings.relationshipTypes = uniqueLabels(out.settings.relationshipTypes, defaultSettings.relationshipTypes);
    out.settings.customFields = uniqueFields(out.settings.customFields);
    if (!/^#[0-9a-f]{6}$/i.test(out.settings.accentColor)) out.settings.accentColor = defaultSettings.accentColor;
    if (!Array.isArray(out.entities)) out.entities = [];
    if (!Array.isArray(out.links)) out.links = [];
    out.entities = out.entities.filter(function (e) { return e && typeof e.name === 'string'; }).map(function (e) {
      return {
        id: String(e.id || uid('entry')),
        type: slugify(e.type || 'organization'),
        name: String(e.name),
        role: String(e.role || ''),
        status: String(e.status || 'Active'),
        contact: String(e.contact || ''),
        notes: String(e.notes || ''),
        customFields: (e.customFields && typeof e.customFields === 'object') ? e.customFields : {},
        core: !!e.core
      };
    });
    if (!out.entities.some(function (e) { return e.id === CORE_ID; })) out.entities.unshift(coreEntry);
    var ids = {};
    out.entities.forEach(function (e) { ids[e.id] = true; });
    out.links = out.links.filter(function (l) {
      return l && ids[l.from] && ids[l.to] && l.from !== l.to;
    }).map(function (l) {
      return {
        id: String(l.id || uid('link')),
        from: String(l.from),
        to: String(l.to),
        kind: slugify(l.kind || 'other'),
        label: String(l.label || ''),
        amount: (l.amount === '' || l.amount == null) ? '' : String(l.amount),
        date: String(l.date || ''),
        notes: String(l.notes || '')
      };
    });
    return out;
  }

  function adopt(doc) {
    state = normalize(doc);
    applySettings();
    renderAll();
    centerMap();
    if (selectedId && entityById(selectedId)) showDetails(selectedId);
    else { selectedId = null; $('#dsDetail').classList.add('hidden'); }
  }

  function load() {
    var local = readLocal();
    pullServer(function (server, fetchOk) {
      var localHas = !!(local && !isEmptyDoc(local.data));
      var serverHas = !!(server && !isEmptyDoc(server.data));
      if (server && local) {
        // Never let an empty record clobber real entries: prefer the side
        // that actually has content, whatever its timestamp.
        if (localHas && !serverHas) { adopt(local.data); pushServer(local, function () {}); }
        else if (serverHas && !localHas) { writeLocal(server); adopt(server.data); }
        else if (server.updated >= local.updated) { writeLocal(server); adopt(server.data); }
        else { adopt(local.data); pushServer(local, function () {}); }
      } else if (server) {
        writeLocal(server); adopt(server.data);
      } else if (local) {
        adopt(local.data);
        // Only push back if we actually reached the server - never overwrite a
        // record we couldn't read (it might hold newer entries).
        if (fetchOk) pushServer(local, function () {});
      } else {
        var seed = { entities: [coreEntry], links: [], settings: Object.assign({}, defaultSettings) };
        adopt(seed);
        if (fetchOk) save(false);
      }
    });
  }

  /* ---------- settings / appearance ---------- */
  function motionEnabled() {
    try { return localStorage.getItem(MOTION_KEY) !== 'off'; } catch (e) { return true; }
  }

  function applySettings() {
    var s = state.settings;
    var app = $('#dsApp');
    app.style.setProperty('--ds-accent', s.accentColor);
    app.dataset.motion = motionEnabled() ? 'on' : 'off';
    var mark = $('#dsMark'); if (mark) mark.textContent = s.shortMark || 'RH';
    var nameEl = $('#dsClubName'); if (nameEl) nameEl.textContent = s.clubName || defaultSettings.clubName;
    var subEl = $('#dsSubtitle'); if (subEl) subEl.textContent = s.subtitle || defaultSettings.subtitle;
    renderLegend();
  }

  function renderLegend() {
    $('#dsLegend').innerHTML = state.settings.relationshipTypes.map(function (label) {
      return '<span class="ds-legend-item"><i class="ds-legend-dot ' + kindClass(label) + '"></i>' + esc(label) + '</span>';
    }).join('');
  }

  function notify(message) {
    var t = $('#dsToast');
    t.textContent = message;
    t.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2600);
  }
  var toast = notify;

  /* ---------- stats ---------- */
  function renderStats() {
    var revenue = 0, losses = 0;
    state.links.forEach(function (l) {
      var a = Number(l.amount) || 0;
      if (a > 0) revenue += a; else losses += -a;
    });
    $('#dsStatEntries').textContent = state.entities.length;
    $('#dsStatLinks').textContent = state.links.length;
    $('#dsStatRevenue').textContent = money(revenue);
    $('#dsStatLosses').textContent = money(losses);
    $('#dsStatNet').textContent = money(revenue - losses);
    $('#dsMapCount').textContent = state.entities.length + (state.entities.length === 1 ? ' entry' : ' entries');
    $('#dsDirectoryTotal').textContent = state.entities.length + (state.entities.length === 1 ? ' entry' : ' entries');
    $('#dsLedgerTotal').textContent = state.links.length + (state.links.length === 1 ? ' connection' : ' connections');
    $('#dsLedgerSummary').innerHTML =
      '<span>Revenue <b class="pos">' + esc(money(revenue)) + '</b></span>' +
      '<span>Losses <b class="neg">' + esc(money(losses)) + '</b></span>' +
      '<span>Net <b>' + esc(money(revenue - losses)) + '</b></span>';
  }

  /* ---------- relationship map ---------- */
  // Approximate the node's rounded card as an ellipse and return how far
  // a line from its center exits the card edge toward (ux, uy).
  function nodeEdgeRadius(ux, uy) {
    var hw = NODE_W / 2, hh = NODE_H / 2;
    return 1 / Math.sqrt((ux * ux) / (hw * hw) + (uy * uy) / (hh * hh));
  }

  // Concentric layout: the core organization sits at the center of the
  // canvas and each ring of connected entries radiates out around it.
  function layoutPositions() {
    var vp = $('#dsMapViewport');
    var w = Math.max(vp.clientWidth, 900);
    var h = Math.max(vp.clientHeight, 620);

    var adjacency = {};
    state.links.forEach(function (l) {
      if (!adjacency[l.from]) adjacency[l.from] = [];
      if (!adjacency[l.to]) adjacency[l.to] = [];
      if (adjacency[l.from].indexOf(l.to) < 0) adjacency[l.from].push(l.to);
      if (adjacency[l.to].indexOf(l.from) < 0) adjacency[l.to].push(l.from);
    });

    // Ring distance from the core; loose entries join the first ring.
    var depth = new Map();
    depth.set(CORE_ID, 0);
    var queue = [CORE_ID];
    while (queue.length) {
      var current = queue.shift();
      (adjacency[current] || []).forEach(function (n) {
        if (!depth.has(n)) { depth.set(n, depth.get(current) + 1); queue.push(n); }
      });
    }
    var rings = {};
    state.entities.forEach(function (item) {
      if (item.id === CORE_ID) return;
      var d = depth.has(item.id) ? depth.get(item.id) : 1;
      if (!rings[d]) rings[d] = [];
      rings[d].push(item);
    });

    // Radius per ring: far enough out that neighbouring cards never touch.
    var NODE_GAP = NODE_W + 46;
    var radius = { 0: 0 };
    Object.keys(rings).map(Number).sort(function (a, b) { return a - b; }).forEach(function (d) {
      var n = rings[d].length;
      var needed = n > 2 ? NODE_GAP / (2 * Math.sin(Math.PI / n)) : NODE_GAP;
      radius[d] = Math.max(320 + (d - 1) * 260, needed);
    });

    var maxR = 320;
    Object.keys(radius).forEach(function (k) { maxR = Math.max(maxR, radius[k]); });
    // When the map is empty (only the core seed), fit the canvas to the
    // viewport so the onboarding message is centered without scrollbars.
    var hasRings = Object.keys(rings).length > 0;
    var W = hasRings ? Math.max(w, 2 * (maxR + NODE_W / 2 + 70)) : w;
    var H = hasRings ? Math.max(h, 2 * (maxR + NODE_H / 2 + 70)) : h;
    var cx = W / 2, cy = H / 2;

    var positions = new Map();
    positions.set(CORE_ID, { x: cx - NODE_W / 2, y: cy - NODE_H / 2 });

    function anchorAngle(item, ringIndex) {
      var links = adjacency[item.id] || [];
      for (var i = 0; i < links.length; i++) {
        if ((depth.get(links[i]) || 0) < ringIndex) {
          var p = positions.get(links[i]);
          if (p) return Math.atan2(p.y + NODE_H / 2 - cy, p.x + NODE_W / 2 - cx);
        }
      }
      return 0;
    }

    Object.keys(rings).map(Number).sort(function (a, b) { return a - b; }).forEach(function (d) {
      var items = rings[d].slice();
      // Keep branches together: order each ring by the direction of the
      // link back toward the core so related entries sit side by side.
      if (d >= 2 && items.length > 1) {
        items.sort(function (a, b) { return anchorAngle(a, d) - anchorAngle(b, d); });
      }
      var step = (Math.PI * 2) / items.length;
      items.forEach(function (item, i) {
        var angle = -Math.PI / 2 + i * step;
        positions.set(item.id, {
          x: cx + Math.cos(angle) * radius[d] - NODE_W / 2,
          y: cy + Math.sin(angle) * radius[d] - NODE_H / 2
        });
      });
    });

    return { positions: positions, width: W, height: H, coreX: cx, coreY: cy };
  }

  function renderNetwork() {
    var canvas = $('#dsMapCanvas');
    var layer = $('#dsNodes');
    var svg = $('#dsEdges');
    var layout = layoutPositions();
    var positions = layout.positions;

    canvas.style.width = layout.width + 'px';
    canvas.style.height = layout.height + 'px';
    canvas.style.transform = 'scale(' + (zoom / 100) + ')';
    $('#dsZoomLabel').textContent = zoom + '%';
    var isEmptyMap = state.entities.length <= 1;
    $('#dsMapEmpty').classList.toggle('hidden', !isEmptyMap);
    layer.classList.toggle('hidden', isEmptyMap);

    svg.setAttribute('viewBox', '0 0 ' + layout.width + ' ' + layout.height);
    svg.setAttribute('width', layout.width);
    svg.setAttribute('height', layout.height);

    var edges = state.links.map(function (link) {
      var a = positions.get(link.from), b = positions.get(link.to);
      if (!a || !b) return '';
      var acx = a.x + NODE_W / 2, acy = a.y + NODE_H / 2;
      var bcx = b.x + NODE_W / 2, bcy = b.y + NODE_H / 2;
      var vx = bcx - acx, vy = bcy - acy;
      var dist = Math.sqrt(vx * vx + vy * vy) || 1;
      var ux = vx / dist, uy = vy / dist;
      var x1 = acx + ux * nodeEdgeRadius(ux, uy), y1 = acy + uy * nodeEdgeRadius(ux, uy);
      var x2 = bcx - ux * nodeEdgeRadius(ux, uy), y2 = bcy - uy * nodeEdgeRadius(ux, uy);
      var mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      var bow = 22;
      mx += -uy * bow; my += ux * bow;
      var d = 'M ' + x1 + ' ' + y1 + ' Q ' + mx + ' ' + my + ', ' + x2 + ' ' + y2;
      var relation = link.label || relationLabel(link.kind);
      var amount = (link.amount !== '' && link.amount != null) ? money(link.amount) : '';
      var plateW = Math.max(62, relation.length * 8.4);
      var label = esc(relation);
      return '<g>' +
        '<path class="ds-edge-hit" data-link-id="' + escAttr(link.id) + '" d="' + d + '"/>' +
        '<path class="ds-edge-line ' + kindClass(link.kind) + '" pathLength="1000" d="' + d + '"/>' +
        '<rect class="ds-edge-plate" x="' + (mx - plateW / 2) + '" y="' + (my - 13) + '" width="' + plateW + '" height="22" rx="3"/>' +
        '<text class="ds-edge-label" x="' + mx + '" y="' + (my + 3) + '" text-anchor="middle">' + label + '</text>' +
        (amount ? '<text class="ds-edge-value" x="' + mx + '" y="' + (my + 26) + '" text-anchor="middle">' + esc(amount) + '</text>' : '') +
        '<rect class="ds-edge-hit ds-edge-hit-area" data-link-id="' + escAttr(link.id) + '" x="' + (mx - plateW / 2 - 8) + '" y="' + (my - 18) + '" width="' + (plateW + 16) + '" height="' + (amount ? 52 : 32) + '" rx="4"/>' +
        '</g>';
    }).join('');
    svg.innerHTML = edges;

    // Clicking a connection line (or its label) opens the connection editor.
    $$('#dsEdges [data-link-id]').forEach(function (hit) {
      hit.addEventListener('click', function () {
        if (canEdit()) openLink(null, hit.getAttribute('data-link-id'));
      });
    });

    layer.innerHTML = '';
    state.entities.forEach(function (entity) {
      var p = positions.get(entity.id);
      if (!p) return;
      var node = document.createElement('button');
      node.type = 'button';
      node.className = 'ds-node ' + (['business', 'person'].indexOf(entity.type) > -1 ? entity.type : 'other') +
        (entity.core ? ' ds-node-core' : '') + (selectedId === entity.id ? ' selected' : '');
      node.style.setProperty('--node-index', layer.children.length);
      node.style.left = p.x + 'px';
      node.style.top = p.y + 'px';
      node.setAttribute('aria-label', entity.name + ', ' + typeLabel(entity.type));
      node.innerHTML =
        '<span class="ds-node-top">' +
        '<span class="ds-node-mark" aria-hidden="true">' + typeMark(entity.type) + '</span>' +
        '<span class="ds-node-kind">' + esc(entity.core ? 'Club' : typeLabel(entity.type)) + '</span>' +
        '<i class="ds-node-dot' + (entity.status === 'Inactive' ? ' inactive' : '') + '"></i>' +
        '</span>' +
        '<span class="ds-node-name">' + esc(entity.name) + '</span>' +
        '<span class="ds-node-caption">' + esc(entity.role || entity.status || 'No details added.') + '</span>';
      node.addEventListener('click', function () { showDetails(entity.id); });
      layer.appendChild(node);
    });
  }

  /* ---------- directory ---------- */
  function renderDirectory() {
    var q = ($('#dsSearch').value || '').trim().toLowerCase();
    var rows = state.entities.filter(function (e) {
      return !q || (e.name + ' ' + typeLabel(e.type) + ' ' + e.role + ' ' + e.contact + ' ' + e.notes).toLowerCase().indexOf(q) > -1;
    });
    $('#dsDirectoryBody').innerHTML = rows.map(function (e) {
      var linkCount = state.links.filter(function (l) { return l.from === e.id || l.to === e.id; }).length;
      return '<tr>' +
        '<td><span class="ds-name-cell"><i class="ds-node-mark" aria-hidden="true">' + typeMark(e.type) + '</i>' + esc(e.name) + '</span></td>' +
        '<td><span class="ds-type-badge">' + esc(e.core ? 'Club' : typeLabel(e.type)) + '</span></td>' +
        '<td>' + esc(e.role || e.status) + '</td>' +
        '<td>' + esc(e.status || 'Active') + '</td>' +
        '<td>' + esc(e.contact || '-') + '</td>' +
        '<td>' + linkCount + '</td>' +
        '<td><button type="button" class="ds-open-btn" data-open="' + escAttr(e.id) + '" aria-label="View details for ' + escAttr(e.name) + '" title="View details">&#8599;</button></td>' +
        '</tr>';
    }).join('');
    $('#dsDirectoryEmpty').classList.toggle('hidden', rows.length > 0);
    $$('#dsDirectoryBody [data-open]').forEach(function (btn) {
      btn.addEventListener('click', function () { showDetails(btn.getAttribute('data-open')); });
    });
  }

  /* ---------- ledger ---------- */
  function renderLedger() {
    $('#dsLedgerList').innerHTML = state.links.map(function (link) {
      var from = entityById(link.from), to = entityById(link.to);
      if (!from || !to) return '';
      var amount = (link.amount !== '' && link.amount != null)
        ? '<div class="ds-amount ' + (Number(link.amount) < 0 ? 'negative' : 'positive') + '">' + esc(money(link.amount)) + '</div>'
        : '<div class="ds-amount">-</div>';
      var when = link.date ? prettyDate(link.date) : 'No date recorded.';
      return '<div class="ds-ledger-row">' +
        '<div class="ds-pair">' + esc(from.name) + '<span>&#8596;</span>' + esc(to.name) + '</div>' +
        '<span class="ds-chip ' + kindClass(link.kind) + '">' + esc(link.label || relationLabel(link.kind)) + '</span>' +
        amount +
        '<div class="ds-ledger-notes">' + esc(link.notes || when) + (link.notes && link.date ? '<br>' + esc(when) : '') + '</div>' +
        (canEdit()
          ? '<div class="ds-row-actions">' +
            '<button type="button" class="ds-open-btn" data-edit-link="' + escAttr(link.id) + '" aria-label="Edit connection" title="Edit">&#9998;</button>' +
            '<button type="button" class="ds-open-btn" data-del-link="' + escAttr(link.id) + '" aria-label="Remove connection" title="Remove">&#10005;</button>' +
            '</div>'
          : '<div></div>') +
        '</div>';
    }).join('');
    $('#dsLedgerEmpty').classList.toggle('hidden', state.links.length > 0);

    $$('#dsLedgerList [data-edit-link]').forEach(function (btn) {
      btn.addEventListener('click', function () { openLink(null, btn.getAttribute('data-edit-link')); });
    });
    $$('#dsLedgerList [data-del-link]').forEach(function (btn) {
      btn.addEventListener('click', function () { removeLink(btn.getAttribute('data-del-link')); });
    });
  }

  function renderAll() {
    renderStats();
    renderNetwork();
    renderDirectory();
    renderLedger();
  }

  /* ---------- detail drawer ---------- */
  function showDetails(id) {
    var entity = entityById(id);
    if (!entity) return;
    selectedId = id;
    renderNetwork();

    var links = state.links.filter(function (l) { return l.from === id || l.to === id; });
    var custom = Object.keys(entity.customFields || {}).filter(function (k) {
      return String(entity.customFields[k]).trim();
    }).map(function (k) {
      return '<div class="ds-detail-section"><div class="ds-detail-label">' + esc(k) + '</div><div class="ds-detail-value">' + esc(entity.customFields[k]) + '</div></div>';
    }).join('');

    var conn = links.length
      ? links.map(function (l) {
          var other = entityById(l.from === id ? l.to : l.from);
          var amount = (l.amount !== '' && l.amount != null) ? '  -  ' + money(l.amount) : '';
          return '<div class="ds-link-card"><div class="ds-link-card-main"><strong>' + esc(other ? other.name : 'Unknown') + '</strong>' +
            '<small>' + esc(l.label || relationLabel(l.kind)) + esc(amount) +
            (l.notes ? '<br>' + esc(l.notes) : '') + '</small></div>' +
            (canEdit()
              ? '<div class="ds-link-card-actions">' +
                  '<button type="button" class="ds-open-btn" data-edit-link="' + escAttr(l.id) + '" aria-label="Edit connection" title="Edit connection">&#9998;</button>' +
                  '<button type="button" class="ds-open-btn" data-del-link="' + escAttr(l.id) + '" aria-label="Remove connection" title="Remove connection">&#10005;</button>' +
                '</div>'
              : '') +
            '</div>';
        }).join('')
      : '<div class="ds-detail-value">No connections recorded.</div>';

    $('#dsDetailContent').innerHTML =
      '<div class="ds-detail-type">' + esc(entity.core ? 'Core Organization' : typeLabel(entity.type)) + '</div>' +
      '<h2 class="ds-detail-title">' + esc(entity.name) + '</h2>' +
      '<div class="ds-detail-sub">' + esc(entity.role || entity.status) + '</div>' +
      '<div class="ds-detail-section"><div class="ds-detail-label">Status</div><div class="ds-detail-value">' + esc(entity.status || 'Active') + '</div></div>' +
      (entity.contact ? '<div class="ds-detail-section"><div class="ds-detail-label">Contact (RP)</div><div class="ds-detail-value">' + esc(entity.contact) + '</div></div>' : '') +
      (entity.notes ? '<div class="ds-detail-section"><div class="ds-detail-label">Notes</div><div class="ds-detail-value">' + esc(entity.notes) + '</div></div>' : '') +
      custom +
      '<div class="ds-detail-section"><div class="ds-detail-label">Connections - ' + links.length + '</div>' + conn + '</div>' +
      '<div class="ds-detail-actions">' +
      (canEdit() && !entity.core
        ? '<button type="button" class="btn btn-outline btn-sm" id="dsDetailEdit">Edit entry</button>' +
          '<button type="button" class="btn btn-outline btn-sm" id="dsDetailRemove">Remove entry</button>'
        : '') +
      (canEdit() ? '<button type="button" class="btn btn-primary btn-sm" id="dsDetailConnect">Add connection</button>' : '') +
      '</div>';

    $('#dsDetail').classList.remove('hidden');
    $('#dsDetailEdit') && $('#dsDetailEdit').addEventListener('click', function () { openEntry(entity); });
    $('#dsDetailRemove') && $('#dsDetailRemove').addEventListener('click', function () { removeEntity(entity.id); });
    $('#dsDetailConnect') && $('#dsDetailConnect').addEventListener('click', function () { openLink(entity.id); });
    $$('#dsDetailContent [data-edit-link]').forEach(function (btn) {
      btn.addEventListener('click', function () { openLink(null, btn.getAttribute('data-edit-link')); });
    });
    $$('#dsDetailContent [data-del-link]').forEach(function (btn) {
      btn.addEventListener('click', function () { removeLink(btn.getAttribute('data-del-link')); });
    });
  }

  /* ---------- entry dialog ---------- */
  function renderTypePicker(selected) {
    $('#dsTypePicker').innerHTML = state.settings.entityTypes.map(function (label) {
      var id = slugify(label);
      return '<button type="button" class="ds-type-option' + (id === selected ? ' selected' : '') + '" data-type="' + escAttr(id) + '">' + esc(label) + '</button>';
    }).join('');
    $$('#dsTypePicker [data-type]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        $$('#dsTypePicker [data-type]').forEach(function (b) { b.classList.remove('selected'); });
        btn.classList.add('selected');
        $('#dsEntryType').value = btn.getAttribute('data-type');
      });
    });
  }

  function openEntry(entity) {
    if (!state) return;
    editingId = entity ? entity.id : null;
    $('#dsEntryTitle').textContent = entity ? 'Edit entry' : 'Add entry';
    $('#dsEntrySave').textContent = entity ? 'Save changes' : 'Add to dossier';
    var type = entity ? entity.type : 'organization';
    $('#dsEntryType').value = type;
    renderTypePicker(type);
    $('#dsEntryName').value = entity ? entity.name : '';
    $('#dsEntryRole').value = entity ? entity.role : '';
    $('#dsEntryStatus').value = entity ? (entity.status || 'Active') : 'Active';
    $('#dsEntryContact').value = entity ? entity.contact : '';
    $('#dsEntryNotes').value = entity ? entity.notes : '';
    $('#dsCustomFields').innerHTML = state.settings.customFields.map(function (label, i) {
      var value = entity && entity.customFields ? (entity.customFields[label] || '') : '';
      return '<label class="ds-field" for="dsCustom' + i + '">' + esc(label) + '</label>' +
        '<input class="ds-input" id="dsCustom' + i + '" data-field="' + escAttr(label) + '" maxlength="200" value="' + escAttr(value) + '" placeholder="Enter ' + escAttr(label.toLowerCase()) + '.">';
    }).join('');
    $('#dsEntryDialog').showModal();
    $('#dsEntryName').focus();
  }

  function removeEntity(id) {
    var entity = entityById(id);
    if (!entity || entity.core) return;
    if (!confirm('Remove "' + entity.name + '" and its connections from this dossier?')) return;
    state.entities = state.entities.filter(function (e) { return e.id !== id; });
    state.links = state.links.filter(function (l) { return l.from !== id && l.to !== id; });
    selectedId = null;
    $('#dsDetail').classList.add('hidden');
    save(true);
    renderAll();
    notify('Entry removed.');
  }

  /* ---------- connection dialog ---------- */
  function openLink(fromId, linkId) {
    if (!state) return;
    if (state.entities.length < 2 && !linkId) {
      notify('Add another entry before creating a connection.');
      return;
    }
    editingLinkId = linkId || null;
    var link = linkId ? state.links.filter(function (l) { return l.id === linkId; })[0] : null;
    $('#dsLinkTitle').textContent = link ? 'Edit connection' : 'Add connection';
    var options = state.entities.map(function (e) {
      return '<option value="' + escAttr(e.id) + '">' + esc(e.name) + '</option>';
    }).join('');
    $('#dsLinkFrom').innerHTML = options;
    $('#dsLinkTo').innerHTML = options;
    $('#dsLinkKind').innerHTML = state.settings.relationshipTypes.map(function (label) {
      return '<option value="' + escAttr(slugify(label)) + '">' + esc(label) + '</option>';
    }).join('');
    if (link) {
      $('#dsLinkFrom').value = link.from;
      $('#dsLinkTo').value = link.to;
      $('#dsLinkKind').value = link.kind;
      $('#dsLinkLabel').value = link.label;
      $('#dsLinkAmount').value = link.amount;
      $('#dsLinkDate').value = link.date;
      $('#dsLinkNotes').value = link.notes;
    } else {
      $('#dsLinkFrom').value = fromId || state.entities[0].id;
      $('#dsLinkTo').value = (state.entities.filter(function (e) { return e.id !== (fromId || state.entities[0].id); })[0] || state.entities[0]).id;
      $('#dsLinkKind').value = state.settings.relationshipTypes.some(function (l) { return slugify(l) === 'business'; }) ? 'business' : slugify(state.settings.relationshipTypes[0]);
      $('#dsLinkLabel').value = '';
      $('#dsLinkAmount').value = '';
      $('#dsLinkDate').value = '';
      $('#dsLinkNotes').value = '';
    }
    $('#dsLinkDialog').showModal();
  }

  // Re-render the open detail drawer so connection edits reflect immediately.
  function refreshDetail() {
    if (selectedId && !$('#dsDetail').classList.contains('hidden')) showDetails(selectedId);
  }

  function removeLink(id) {
    if (!confirm('Remove this connection from the ledger?')) return;
    state.links = state.links.filter(function (l) { return l.id !== id; });
    save(true);
    renderAll();
    refreshDetail();
    notify('Connection removed.');
  }

  /* ---------- settings dialog ---------- */
  function openSettings() {
    if (!state) return;
    var s = state.settings;
    $('#dsSetName').value = s.clubName;
    $('#dsSetMark').value = s.shortMark;
    $('#dsSetSubtitle').value = s.subtitle;
    $('#dsSetAccent').value = s.accentColor;
    $('#dsSetCurrency').value = s.currency;
    $('#dsSetMotion').checked = motionEnabled();
    $('#dsSetEntryTypes').value = s.entityTypes.join(', ');
    $('#dsSetRelTypes').value = s.relationshipTypes.join(', ');
    $('#dsSetCustomFields').value = s.customFields.join(', ');
    $('#dsSettingsDialog').showModal();
  }

  /* ---------- import / export ---------- */
  function exportBackup() {
    if (!state) return;
    var payload = {
      app: 'Rebel Hounds Club Dossier',
      version: 1,
      exportedAt: new Date().toISOString(),
      entities: state.entities,
      links: state.links,
      settings: state.settings
    };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'club-dossier-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    notify('Dossier exported.');
  }

  function importBackup(file) {
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var parsed = JSON.parse(reader.result);
        if (!parsed || !Array.isArray(parsed.entities) || !Array.isArray(parsed.links)) throw new Error('bad');
        adopt({ entities: parsed.entities, links: parsed.links, settings: parsed.settings || {} });
        save(true);
        notify('Dossier imported.');
      } catch (e) {
        notify('That file is not a valid dossier backup.');
      }
    };
    reader.readAsText(file);
  }

  /* ---------- views ---------- */
  function setView(view) {
    activeView = view;
    $$('.ds-tab').forEach(function (tab) {
      tab.setAttribute('aria-selected', tab.getAttribute('data-view') === view ? 'true' : 'false');
    });
    $('#dsNetworkPanel').classList.toggle('hidden', view !== 'network');
    $('#dsDirectoryPanel').classList.toggle('hidden', view !== 'entities');
    $('#dsLedgerPanel').classList.toggle('hidden', view !== 'ledger');
    $('#dsDetail').classList.add('hidden');
    if (view === 'network') renderNetwork();
  }

  /* ---------- events ---------- */
  $('#dsEntryForm').addEventListener('submit', function (event) {
    event.preventDefault();
    var name = $('#dsEntryName').value.trim();
    if (!name) return;
    var customFields = {};
    $$('#dsCustomFields [data-field]').forEach(function (input) {
      if (input.value.trim()) customFields[input.getAttribute('data-field')] = input.value.trim();
    });
    var item = {
      id: editingId || uid('entry'),
      type: $('#dsEntryType').value,
      name: name,
      role: $('#dsEntryRole').value.trim(),
      status: $('#dsEntryStatus').value,
      contact: $('#dsEntryContact').value.trim(),
      notes: $('#dsEntryNotes').value.trim(),
      customFields: customFields
    };
    if (editingId) {
      state.entities = state.entities.map(function (e) {
        return e.id === editingId ? Object.assign({}, e, item, { core: e.core }) : e;
      });
    } else {
      state.entities.push(item);
    }
    $('#dsEntryDialog').close();
    save(true);
    renderAll();
    notify(editingId ? 'Entry updated.' : 'Entry added to the map.');
    if (selectedId) showDetails(selectedId);
  });

  $('#dsLinkForm').addEventListener('submit', function (event) {
    event.preventDefault();
    var from = $('#dsLinkFrom').value, to = $('#dsLinkTo').value;
    if (!from || !to || from === to) { notify('Choose two different entries.'); return; }
    var payload = {
      from: from,
      to: to,
      kind: $('#dsLinkKind').value,
      label: $('#dsLinkLabel').value.trim(),
      amount: $('#dsLinkAmount').value,
      date: $('#dsLinkDate').value,
      notes: $('#dsLinkNotes').value.trim()
    };
    if (editingLinkId) {
      state.links = state.links.map(function (l) {
        return l.id === editingLinkId ? Object.assign({}, l, payload) : l;
      });
    } else {
      payload.id = uid('link');
      state.links.push(payload);
    }
    $('#dsLinkDialog').close();
    save(true);
    renderAll();
    refreshDetail();
    notify(editingLinkId ? 'Connection updated.' : 'Connection added to the ledger.');
  });

  $('#dsSettingsForm').addEventListener('submit', function (event) {
    event.preventDefault();
    state.settings.clubName = $('#dsSetName').value.trim() || defaultSettings.clubName;
    state.settings.shortMark = $('#dsSetMark').value.trim().slice(0, 4) || 'RH';
    state.settings.subtitle = $('#dsSetSubtitle').value.trim() || defaultSettings.subtitle;
    state.settings.accentColor = $('#dsSetAccent').value || defaultSettings.accentColor;
    state.settings.currency = $('#dsSetCurrency').value || 'USD';
    state.settings.entityTypes = uniqueLabels($('#dsSetEntryTypes').value, defaultSettings.entityTypes);
    state.settings.relationshipTypes = uniqueLabels($('#dsSetRelTypes').value, defaultSettings.relationshipTypes);
    state.settings.customFields = uniqueFields($('#dsSetCustomFields').value);
    try { localStorage.setItem(MOTION_KEY, $('#dsSetMotion').checked ? 'on' : 'off'); } catch (e) {}
    applySettings();
    $('#dsSettingsDialog').close();
    save(true);
    renderAll();
    notify('Settings saved.');
  });

  $('#dsAddEntryBtn').addEventListener('click', function () { openEntry(null); });
  $('#dsEmptyAddBtn').addEventListener('click', function () { openEntry(null); });
  $('#dsAddLinkBtn').addEventListener('click', function () { openLink(selectedId || ''); });
  $('#dsSettingsBtn').addEventListener('click', openSettings);
  $('#dsExportBtn').addEventListener('click', exportBackup);
  $('#dsImportBtn').addEventListener('click', function () { $('#dsImportFile').click(); });
  $('#dsImportFile').addEventListener('change', function (event) {
    var file = event.target.files && event.target.files[0];
    if (file) importBackup(file);
    event.target.value = '';
  });

  $$('.ds-tab').forEach(function (tab) {
    tab.addEventListener('click', function () { setView(tab.getAttribute('data-view')); });
  });

  $$('.ds-modal [data-close]').forEach(function (btn) {
    btn.addEventListener('click', function () { btn.closest('dialog').close(); });
  });

  $('#dsCloseDetail').addEventListener('click', function () {
    selectedId = null;
    $('#dsDetail').classList.add('hidden');
    renderNetwork();
  });

  $('#dsSearch').addEventListener('input', function () {
    if ($('#dsSearch').value.trim() && activeView !== 'entities') setView('entities');
    renderDirectory();
  });

  $('#dsZoomIn').addEventListener('click', function () { zoom = Math.min(150, zoom + 10); renderNetwork(); });
  $('#dsZoomOut').addEventListener('click', function () { zoom = Math.max(50, zoom - 10); renderNetwork(); });
  $('#dsZoomFit').addEventListener('click', function () {
    zoom = 100;
    renderNetwork();
    centerMap();
  });

  // Scroll the viewport so the core node sits in the middle of the window.
  function centerMap() {
    var vp = $('#dsMapViewport');
    function apply() {
      var left = Math.max(0, (vp.scrollWidth - vp.clientWidth) / 2);
      var top = Math.max(0, (vp.scrollHeight - vp.clientHeight) / 2);
      if (vp.scrollTo) vp.scrollTo({ left: left, top: top, behavior: motionEnabled() ? 'smooth' : 'auto' });
      else { vp.scrollLeft = left; vp.scrollTop = top; }
    }
    apply();
    // Re-center once more after layout settles so late styles/fonts don't
    // leave the core node off-center.
    requestAnimationFrame(function () { setTimeout(apply, 120); });
  }

  // Drag to pan the map.
  (function () {
    var vp = $('#dsMapViewport');
    var dragging = false, sx = 0, sy = 0, sl = 0, st = 0;
    vp.addEventListener('mousedown', function (e) {
      if (e.target.closest('.ds-node') || e.target.closest('.ds-edge-hit')) return;
      dragging = true;
      vp.classList.add('ds-dragging');
      sx = e.clientX; sy = e.clientY; sl = vp.scrollLeft; st = vp.scrollTop;
    });
    window.addEventListener('mousemove', function (e) {
      if (!dragging) return;
      vp.scrollLeft = sl - (e.clientX - sx);
      vp.scrollTop = st - (e.clientY - sy);
    });
    window.addEventListener('mouseup', function () {
      dragging = false;
      vp.classList.remove('ds-dragging');
    });
    // Keyboard panning for accessibility.
    vp.addEventListener('keydown', function (e) {
      var step = 60;
      if (e.key === 'ArrowLeft') { vp.scrollLeft -= step; e.preventDefault(); }
      else if (e.key === 'ArrowRight') { vp.scrollLeft += step; e.preventDefault(); }
      else if (e.key === 'ArrowUp') { vp.scrollTop -= step; e.preventDefault(); }
      else if (e.key === 'ArrowDown') { vp.scrollTop += step; e.preventDefault(); }
    });
  })();

  window.addEventListener('resize', function () {
    if (activeView === 'network') renderNetwork();
  });

  // Re-render once the portal reveals itself (layout needs real sizes).
  window.addEventListener('patchAuthChange', function (e) {
    if (e.detail && e.detail.authed) {
      $('#dsOfficerHint').classList.toggle('hidden', canEdit());
      renderAll();
    }
  });

  /* ---------- boot ---------- */
  $('#dsOfficerHint').classList.toggle('hidden', canEdit());
  load();
})();
