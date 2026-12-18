/* ==========================================================================
   GARP v2.1 Frontend — Unified SSE Multi-Order State Engine
   Alternatif A Mobile Layout · Zero-Leak SSE · Persistent Light/Dark Routes
   ========================================================================== */
(() => {
  'use strict';

  const ACTIVE_STATUSES = new Set(['prepare', 'allocated', 'ontheway']);
  const STATUS_LABEL = {
    prepare: 'Disiapkan',
    allocated: 'Ke resto',
    ontheway: 'Melaju',
    completed: 'Tiba',
    delivered: 'Tiba',
    cancelled: 'Batal',
    expired: 'Kedaluwarsa',
  };

  const ORDER_COLORS = [
    '#009e52', // Emerald
    '#2563eb', // Ocean Blue
    '#d97706', // Amber
    '#0891b2', // Teal
    '#ea580c', // Tangerine
    '#dc2626', // Coral Red
  ];

  const MAP_STYLES = {
    light: 'https://tiles.openfreemap.org/styles/positron',
    dark: 'https://tiles.openfreemap.org/styles/dark',
  };

  /* ---------- Application State (Single Source of Truth) ---------- */
  const state = {
    orders: new Map(),
    stats: null,
    selectedId: null,
    page: 'map',
    filter: 'all',
    search: '',
    orderPage: 1,
    theme: document.documentElement.getAttribute('data-theme') || 'light',
    sseConnected: false,
    drawerOrderId: null,
    initialBoundsFitted: false,
    sheetCollapsed: window.innerWidth <= 900,
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  /* ---------- Utilities & WIB Formatting ---------- */
  const wibTimeFmt = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const wibDateTimeFmt = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const wibFullDateFmt = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });

  function fmtWibTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '—' : `${wibTimeFmt.format(d)} WIB`;
  }

  function fmtWibDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '—' : wibDateTimeFmt.format(d);
  }

  function fmtEta(sec) {
    if (sec == null || !Number.isFinite(sec)) return '—';
    if (sec <= 0) return 'Tiba';
    if (sec < 60) return `${Math.round(sec)} dtk`;
    return `${Math.round(sec / 60)} mnt`;
  }

  function fmtEtaShort(sec) {
    if (sec == null || !Number.isFinite(sec)) return '—';
    if (sec <= 0) return 'Tiba';
    if (sec < 60) return `${Math.round(sec)}d`;
    return `${Math.round(sec / 60)}m`;
  }

  function rupiah(n) {
    return 'Rp ' + Number(n || 0).toLocaleString('id-ID');
  }

  function esc(str) {
    return String(str ?? '').replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  function isActiveOrder(o) {
    return o && ACTIVE_STATUSES.has(o.status);
  }

  function sortedOrders() {
    return [...state.orders.values()].sort((a, b) =>
      String(b.created_at || '').localeCompare(String(a.created_at || ''))
    );
  }

  function activeOrders() {
    return sortedOrders().filter(isActiveOrder);
  }

  function colorForOrder(id) {
    const actives = activeOrders();
    const idx = actives.findIndex((o) => o.id === id);
    if (idx >= 0) return ORDER_COLORS[idx % ORDER_COLORS.length];
    let hash = 0;
    const s = String(id || '');
    for (let i = 0; i < s.length; i++) hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
    return ORDER_COLORS[hash % ORDER_COLORS.length];
  }

  function toast(message, type = 'ok') {
    const stack = $('#toast-stack');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    stack.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(6px)';
      el.style.transition = 'opacity 0.2s, transform 0.2s';
      setTimeout(() => el.remove(), 220);
    }, 3200);
  }

  /* ---------- API Client ---------- */
  async function apiRequest(path, options = {}) {
    const res = await fetch(path, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch {}
    if (!res.ok) {
      throw new Error(data?.error || `HTTP ${res.status}`);
    }
    return data;
  }

  /* ---------- Theme Management (Fixes disappearing route paths on switch!) ---------- */
  function applyTheme(theme, { persist = true } = {}) {
    state.theme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', state.theme);
    if (persist) {
      try { localStorage.setItem('garp-theme', state.theme); } catch {}
    }

    if (map && mapLoadedTheme !== state.theme) {
      mapLoadedTheme = state.theme;
      mapStyleReady = false;
      // CRITICAL: diff: false forces MapLibre v4 to cleanly reload the target style
      // and fire style.load reliably so custom GeoJSON route layers are always restored.
      map.setStyle(MAP_STYLES[state.theme], { diff: false });
    }

    if (state.page === 'analytics') {
      renderAnalytics();
    }
  }

  function toggleTheme() {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark');
  }

  $('#btn-theme').addEventListener('click', toggleTheme);
  $('#btn-map-theme').addEventListener('click', toggleTheme);

  /* ---------- Unified SSE Connection (1 Stream for ALL Orders) ---------- */
  let sseSource = null;
  let sseReconnectTimer = null;
  let sseBackoffMs = 1000;

  function setConnectionStatus(status) {
    state.sseConnected = status === 'connected';
    const pill = $('#conn-pill');
    const label = $('#conn-label');
    pill.classList.remove('connected', 'offline');
    if (status === 'connected') {
      pill.classList.add('connected');
      label.textContent = 'Live';
    } else if (status === 'offline') {
      pill.classList.add('offline');
      label.textContent = 'Menyambung…';
    } else {
      label.textContent = 'Menghubungkan…';
    }
  }

  function connectStream() {
    if (sseSource) {
      try { sseSource.close(); } catch {}
      sseSource = null;
    }
    if (sseReconnectTimer) {
      clearTimeout(sseReconnectTimer);
      sseReconnectTimer = null;
    }

    setConnectionStatus('connecting');
    const es = new EventSource('/api/stream');
    sseSource = es;

    es.onopen = () => {
      sseBackoffMs = 1000;
      setConnectionStatus('connected');
    };

    es.addEventListener('snapshot', (ev) => {
      try {
        const snap = JSON.parse(ev.data);
        state.orders.clear();
        for (const o of snap.orders || []) {
          state.orders.set(o.id, o);
        }
        state.stats = snap.stats || null;
        reconcileSelection();
        renderAll({ fitInitial: !state.initialBoundsFitted });
      } catch (e) {
        console.error('[sse snapshot]', e);
      }
    });

    es.addEventListener('order', (ev) => {
      try {
        const order = JSON.parse(ev.data);
        const prev = state.orders.get(order.id);
        state.orders.set(order.id, order);

        if (prev && isActiveOrder(prev) && !isActiveOrder(order)) {
          toast(`${order.merchant || 'Pesanan'}: ${STATUS_LABEL[order.status] || order.status}`);
        }

        reconcileSelection();
        renderHeaderBadges();
        renderMapState();
        if (state.page === 'orders') renderOrdersList();
        if (state.drawerOrderId === order.id) openDetailDrawer(order.id, { fetchFresh: false });
      } catch (e) {
        console.error('[sse order]', e);
      }
    });

    es.addEventListener('stats', (ev) => {
      try {
        state.stats = JSON.parse(ev.data);
        if (state.page === 'analytics') renderAnalytics();
      } catch {}
    });

    es.addEventListener('removed', (ev) => {
      try {
        const { id } = JSON.parse(ev.data);
        state.orders.delete(id);
        if (state.selectedId === id) state.selectedId = null;
        if (state.drawerOrderId === id) closeDetailDrawer();
        reconcileSelection();
        renderAll();
      } catch {}
    });

    es.onerror = () => {
      setConnectionStatus('offline');
      try { es.close(); } catch {}
      if (sseSource === es) sseSource = null;

      const delay = sseBackoffMs;
      sseBackoffMs = Math.min(sseBackoffMs * 2, 15000);
      sseReconnectTimer = setTimeout(() => {
        fetchSnapshotFallback();
        connectStream();
      }, delay);
    };
  }

  async function fetchSnapshotFallback() {
    try {
      const [orders, stats] = await Promise.all([
        apiRequest('/api/orders'),
        apiRequest('/api/stats'),
      ]);
      state.orders.clear();
      for (const o of orders) state.orders.set(o.id, o);
      state.stats = stats;
      reconcileSelection();
      renderAll();
    } catch {}
  }

  function reconcileSelection() {
    const actives = activeOrders();
    if (actives.length === 0) {
      state.selectedId = null;
      return;
    }
    const current = state.selectedId ? state.orders.get(state.selectedId) : null;
    if (!current || !isActiveOrder(current)) {
      state.selectedId = actives[0].id;
    }
  }

  /* ==========================================================================
     MAPLIBRE MULTI-ORDER MAP ENGINE
     ========================================================================== */
  let map = null;
  let mapStyleReady = false;
  let mapLoadedTheme = null;
  const driverMarkers = new Map();
  const pickupMarkers = new Map();
  const destMarkers = new Map();

  function ensureRoutesRestored() {
    if (!map) return;
    if (!map.isStyleLoaded()) return;
    mapStyleReady = true;
    setupRouteLayers();
    renderMapRoutes();
  }

  function hasWebGL() {
    try {
      const probe = document.createElement('canvas');
      return !!(
        window.WebGLRenderingContext &&
        (probe.getContext('webgl') || probe.getContext('experimental-webgl'))
      );
    } catch {
      return false;
    }
  }

  // Shows a readable message inside the map stage instead of silent white screen.
  function showMapFallback(message) {
    const stage = $('.map-stage');
    if (!stage) return;
    let box = $('#map-fallback');
    if (!box) {
      box = document.createElement('div');
      box.id = 'map-fallback';
      box.className = 'map-fallback';
      box.innerHTML =
        '<div class="map-fallback-card">' +
        '<strong>Peta tidak tersedia</strong>' +
        '<p id="map-fallback-msg"></p>' +
        '<button class="btn-secondary sm" id="map-fallback-retry" type="button">Muat ulang</button>' +
        '</div>';
      stage.appendChild(box);
      box.querySelector('#map-fallback-retry').addEventListener('click', () => location.reload());
    }
    box.querySelector('#map-fallback-msg').textContent = message;
    box.classList.remove('hidden');
  }

  function initMap() {
    if (map) return;
    if (typeof maplibregl === 'undefined') {
      showMapFallback('Pustaka peta gagal dimuat. Pastikan file /vendor/maplibre-gl.js ada di server GARP.');
      return;
    }
    if (!hasWebGL()) {
      showMapFallback('WebGL tidak tersedia di perangkat ini, jadi peta tidak bisa digambar. Daftar Pesanan tetap berfungsi.');
      return;
    }

    mapLoadedTheme = state.theme;
    map = new maplibregl.Map({
      container: 'bigmap',
      style: MAP_STYLES[state.theme],
      center: [106.8166, -6.2245],
      zoom: 13.2,
      attributionControl: { compact: true },
    });

    // A failed style/tile fetch used to leave the canvas blank white with no explanation.
    map.on('error', (ev) => {
      const msg = String((ev && ev.error && ev.error.message) || '');
      if (/webgl|style|Failed to fetch|NetworkError|404/i.test(msg)) {
        showMapFallback('Peta tidak bisa dimuat. Cek koneksi internet perangkat lalu cuba lagi.');
      }
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
    map.dragRotate.disable();
    map.touchZoomRotate.disableRotation();

    map.on('style.load', () => {
      mapStyleReady = true;
      setupRouteLayers();
      renderMapRoutes();
    });

    // Redundant safety hooks so route paths NEVER vanish after a Light/Dark switch
    map.on('styledata', () => {
      if (map.isStyleLoaded() && (!map.getSource('routes-bg') || !map.getSource('routes-selected'))) {
        ensureRoutesRestored();
      }
    });

    map.on('idle', () => {
      if ((!map.getSource('routes-bg') || !map.getSource('routes-selected')) && activeOrders().length > 0) {
        ensureRoutesRestored();
      }
    });

    map.on('load', () => {
      mapStyleReady = true;
      setupRouteLayers();
      renderMapState();
      if (!state.initialBoundsFitted && activeOrders().length > 0) {
        fitAllActive({ duration: 600 });
        state.initialBoundsFitted = true;
      }
    });
  }

  function setupRouteLayers() {
    if (!map || !mapStyleReady) return;
    const emptyFc = { type: 'FeatureCollection', features: [] };

    if (!map.getSource('routes-bg')) {
      map.addSource('routes-bg', { type: 'geojson', data: emptyFc });
    }
    if (!map.getLayer('routes-bg-line')) {
      map.addLayer({
        id: 'routes-bg-line',
        type: 'line',
        source: 'routes-bg',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': 3.5,
          'line-opacity': 0.4,
        },
      });
    }

    if (!map.getSource('routes-selected')) {
      map.addSource('routes-selected', { type: 'geojson', data: emptyFc });
    }
    if (!map.getLayer('routes-sel-casing')) {
      map.addLayer({
        id: 'routes-sel-casing',
        type: 'line',
        source: 'routes-selected',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': state.theme === 'dark' ? '#0d1117' : '#ffffff',
          'line-width': 8,
          'line-opacity': 0.8,
        },
      });
    }
    if (!map.getLayer('routes-sel-line')) {
      map.addLayer({
        id: 'routes-sel-line',
        type: 'line',
        source: 'routes-selected',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': 4.5,
          'line-opacity': 0.96,
        },
      });
    }
  }

  function buildRouteFeatures(order, baseColor) {
    const pts = Array.isArray(order.route) && order.route.length > 1
      ? order.route.map(([lat, lng]) => [lng, lat])
      : (order.driver_lat != null && order.dest_lat != null
          ? [[order.driver_lng, order.driver_lat], [order.dest_lng, order.dest_lat]]
          : null);

    if (!pts || pts.length < 2) return [];

    if (Array.isArray(order.traffic) && order.traffic.length === pts.length - 1) {
      const features = [];
      let segStart = 0;
      let curTraffic = order.traffic[0];
      for (let i = 1; i <= order.traffic.length; i++) {
        if (i === order.traffic.length || order.traffic[i] !== curTraffic) {
          features.push({
            type: 'Feature',
            properties: {
              id: order.id,
              color: curTraffic === 1 ? '#f59e0b' : baseColor,
            },
            geometry: {
              type: 'LineString',
              coordinates: pts.slice(segStart, i + 1),
            },
          });
          segStart = i;
          curTraffic = order.traffic[i];
        }
      }
      return features;
    }

    return [{
      type: 'Feature',
      properties: { id: order.id, color: baseColor },
      geometry: { type: 'LineString', coordinates: pts },
    }];
  }

  function renderMapRoutes() {
    if (!map || !mapStyleReady) return;
    if (!map.getSource('routes-bg') || !map.getSource('routes-selected')) {
      setupRouteLayers();
    }

    const actives = activeOrders();
    const bgFeatures = [];
    const selFeatures = [];

    for (const o of actives) {
      const color = colorForOrder(o.id);
      if (o.id === state.selectedId) {
        selFeatures.push(...buildRouteFeatures(o, color));
      } else {
        const pts = Array.isArray(o.route) && o.route.length > 1
          ? o.route.map(([lat, lng]) => [lng, lat])
          : (o.driver_lat != null && o.dest_lat != null
              ? [[o.driver_lng, o.driver_lat], [o.dest_lng, o.dest_lat]]
              : null);
        if (pts && pts.length >= 2) {
          bgFeatures.push({
            type: 'Feature',
            properties: { id: o.id, color },
            geometry: { type: 'LineString', coordinates: pts },
          });
        }
      }
    }

    map.getSource('routes-bg')?.setData({ type: 'FeatureCollection', features: bgFeatures });
    map.getSource('routes-selected')?.setData({ type: 'FeatureCollection', features: selFeatures });
  }

  function syncMarkersMap(store, desiredEntries, createEl, updateEl) {
    const keepIds = new Set(desiredEntries.map(([id]) => id));
    for (const [id, marker] of store.entries()) {
      if (!keepIds.has(id)) {
        marker.remove();
        store.delete(id);
      }
    }
    for (const [id, lngLat, payload] of desiredEntries) {
      let marker = store.get(id);
      if (!marker) {
        const el = createEl(id, payload);
        marker = new maplibregl.Marker({ element: el, anchor: 'center' })
          .setLngLat(lngLat)
          .addTo(map);
        store.set(id, marker);
      } else {
        marker.setLngLat(lngLat);
        updateEl(marker.getElement(), payload);
      }
    }
  }

  function renderMapMarkers() {
    if (!map) return;
    const actives = activeOrders();

    const driverEntries = actives
      .filter((o) => o.driver_lat != null && o.driver_lng != null)
      .map((o) => [
        o.id,
        [o.driver_lng, o.driver_lat],
        { order: o, color: colorForOrder(o.id), selected: o.id === state.selectedId },
      ]);

    syncMarkersMap(
      driverMarkers,
      driverEntries,
      (id, { order, color, selected }) => {
        const wrap = document.createElement('div');
        wrap.className = `driver-marker ${selected ? 'selected' : ''}`;
        wrap.style.setProperty('--pin-color', color);
        wrap.innerHTML = `
          <div class="driver-pin">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="5.5" cy="17.5" r="2.5"/><circle cx="18.5" cy="17.5" r="2.5"/>
              <path d="M8 17.5h6l2-7h-4l-1.5 3H7"/><path d="M14 7h2.5l1.5 3.5"/>
            </svg>
          </div>
          <div class="driver-label">${esc(order.merchant || 'Driver')}</div>
        `;
        wrap.addEventListener('click', (e) => {
          e.stopPropagation();
          selectOrder(id, { fly: true });
        });
        return wrap;
      },
      (el, { order, color, selected }) => {
        el.className = `driver-marker ${selected ? 'selected' : ''}`;
        el.style.setProperty('--pin-color', color);
        el.style.zIndex = selected ? '5' : '2';
        const lbl = el.querySelector('.driver-label');
        if (lbl) lbl.textContent = order.merchant || 'Driver';
      }
    );

    const sel = state.selectedId ? state.orders.get(state.selectedId) : null;
    const selActive = sel && isActiveOrder(sel);
    const selColor = selActive ? colorForOrder(sel.id) : '#009e52';

    const pickupEntries =
      selActive && sel.pickup_lat != null && sel.pickup_lng != null
        ? [[sel.id, [sel.pickup_lng, sel.pickup_lat], { title: sel.merchant || 'Restoran', color: selColor }]]
        : [];

    syncMarkersMap(
      pickupMarkers,
      pickupEntries,
      (_id, { title, color }) => {
        const el = document.createElement('div');
        el.className = 'poi-marker';
        el.style.setProperty('--poi-color', color);
        el.title = `Resto: ${title}`;
        el.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M3 10h18M5 10v9h14v-9M4 10l2-5h12l2 5"/></svg>';
        return el;
      },
      (el, { title, color }) => {
        el.style.setProperty('--poi-color', color);
        el.title = `Resto: ${title}`;
      }
    );

    const destEntries =
      selActive && sel.dest_lat != null && sel.dest_lng != null
        ? [[sel.id, [sel.dest_lng, sel.dest_lat], { title: sel.dest_text || 'Tujuan', color: selColor }]]
        : [];

    syncMarkersMap(
      destMarkers,
      destEntries,
      (_id, { title, color }) => {
        const el = document.createElement('div');
        el.className = 'poi-marker';
        el.style.setProperty('--poi-color', color);
        el.title = `Tujuan: ${title}`;
        el.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M3 11l9-7 9 7v9a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1v-9z"/></svg>';
        return el;
      },
      (el, { title, color }) => {
        el.style.setProperty('--poi-color', color);
        el.title = `Tujuan: ${title}`;
      }
    );
  }

  function fitBoundsForPoints(pts, { maxZoom = 16, duration = 650 } = {}) {
    if (!map || !pts.length) return;
    const bounds = pts.reduce(
      (b, coord) => b.extend(coord),
      new maplibregl.LngLatBounds(pts[0], pts[0])
    );
    const isMobile = window.innerWidth <= 900;
    map.fitBounds(bounds, {
      padding: isMobile
        ? { top: 72, bottom: state.sheetCollapsed ? 130 : 280, left: 36, right: 36 }
        : { top: 76, bottom: 80, left: 400, right: 64 },
      maxZoom,
      duration,
    });
  }

  function fitOrder(order, opts = {}) {
    if (!order) return;
    const pts = [];
    if (order.driver_lat != null && order.driver_lng != null) pts.push([order.driver_lng, order.driver_lat]);
    if (order.dest_lat != null && order.dest_lng != null) pts.push([order.dest_lng, order.dest_lat]);
    if (order.pickup_lat != null && order.pickup_lng != null) pts.push([order.pickup_lng, order.pickup_lat]);
    if (Array.isArray(order.route)) {
      for (const [lat, lng] of order.route) pts.push([lng, lat]);
    }
    fitBoundsForPoints(pts, { maxZoom: 16.5, ...opts });
  }

  function fitAllActive(opts = {}) {
    const actives = activeOrders();
    const pts = [];
    for (const o of actives) {
      if (o.driver_lat != null && o.driver_lng != null) pts.push([o.driver_lng, o.driver_lat]);
      if (o.dest_lat != null && o.dest_lng != null) pts.push([o.dest_lng, o.dest_lat]);
      if (Array.isArray(o.route)) {
        for (const [lat, lng] of o.route) pts.push([lng, lat]);
      }
    }
    fitBoundsForPoints(pts, { maxZoom: actives.length > 1 ? 15.2 : 16, ...opts });
  }

  function selectOrder(id, { fly = true } = {}) {
    const order = state.orders.get(id);
    if (!order) return;
    state.selectedId = id;
    renderMapState();
    if (fly && isActiveOrder(order)) {
      fitOrder(order);
    }
  }

  /* ---------- Render Active Switcher & Floating Mini Sheet ---------- */
  function syncSheetCollapseClass() {
    const card = $('#inspector-card');
    const isMobile = window.innerWidth <= 900;
    card.classList.toggle('collapsed', isMobile ? state.sheetCollapsed : false);
  }

  function renderActiveSwitcher() {
    const actives = activeOrders();
    const wrap = $('#active-switcher');
    const fitBtn = $('#btn-fit-all');
    const empty = $('#map-empty');

    empty.classList.toggle('hidden', actives.length > 0);
    fitBtn.classList.toggle('hidden', actives.length === 0);

    if (actives.length === 0) {
      wrap.innerHTML = '';
      return;
    }

    wrap.innerHTML = actives.map((o) => {
      const color = colorForOrder(o.id);
      const selected = o.id === state.selectedId;
      return `
        <button class="order-chip ${selected ? 'selected' : ''}" data-select-id="${esc(o.id)}" style="--chip-color:${color}" type="button" role="tab" aria-selected="${selected}">
          <span class="chip-dot"></span>
          <span class="chip-name">${esc(o.merchant || 'Pesanan Grab')}</span>
          ${o.multi_stop ? '<span class="chip-multi" title="Double order">2×</span>' : ''}
          <span class="chip-eta">${esc(fmtEtaShort(o.eta_seconds))}</span>
        </button>
      `;
    }).join('');

    wrap.querySelectorAll('.order-chip').forEach((btn) => {
      btn.addEventListener('click', () => selectOrder(btn.dataset.selectId, { fly: true }));
    });
  }

  function renderInspectorCard() {
    const card = $('#inspector-card');
    const order = state.selectedId ? state.orders.get(state.selectedId) : null;

    if (!order || !isActiveOrder(order)) {
      card.classList.add('hidden');
      return;
    }

    card.classList.remove('hidden');
    syncSheetCollapseClass();
    const color = colorForOrder(order.id);

    $('#ic-color-dot').style.background = color;
    $('#ic-merchant').textContent = order.merchant || 'Menunggu data merchant…';
    $('#ic-sub').textContent = [order.driver_name, order.driver_plate].filter(Boolean).join(' · ') || 'Mencari driver…';

    const badge = $('#ic-badge');
    badge.textContent = STATUS_LABEL[order.status] || order.status;
    badge.className = `status-pill ${order.status}`;

    const img = $('#ic-photo');
    const scooter = $('#ic-scooter');
    if (order.driver_photo) {
      if (img.src !== order.driver_photo) img.src = order.driver_photo;
      img.classList.remove('hidden');
      scooter.classList.add('hidden');
      img.onerror = () => {
        img.classList.add('hidden');
        scooter.classList.remove('hidden');
      };
    } else {
      img.classList.add('hidden');
      scooter.classList.remove('hidden');
    }

    const msgEl = $('#ic-status-msg');
    if (order.status_message) {
      msgEl.textContent = order.status_message;
      msgEl.classList.remove('hidden');
    } else {
      msgEl.classList.add('hidden');
    }

    $('#ic-eta').textContent = fmtEta(order.eta_seconds);
    $('#ic-caveat').classList.toggle('hidden', !(order.multi_stop && order.eta_seconds > 0));

    const pct = Math.min(100, Math.max(0, Math.round(order.progress ?? 0)));
    const bar = $('#ic-progress');
    bar.style.width = `${pct}%`;
    bar.style.background = color;

    const ratingStr = order.driver_rating ? ` ★ ${Number(order.driver_rating).toFixed(1)}` : '';
    $('#ic-driver').textContent = order.driver_name ? `${order.driver_name}${ratingStr}` : 'Mencari driver…';
    $('#ic-vehicle').textContent = order.driver_vehicle || '—';
    $('#ic-plate').textContent = order.driver_plate || '—';
    $('#ic-created').textContent = fmtWibTime(order.created_at);
    const destEl = $('#ic-dest');
    destEl.textContent = order.dest_text || '—';
    destEl.title = order.dest_text || '';

    const grabLink = $('#ic-open-grab');
    grabLink.href = order.link || '#';
    grabLink.classList.toggle('hidden', !order.link);
  }

  function renderMapState() {
    renderActiveSwitcher();
    renderInspectorCard();
    renderMapMarkers();
    renderMapRoutes();
  }

  function renderHeaderBadges() {
    const count = activeOrders().length;
    const navBadge = $('#nav-active-badge');
    const mobBadge = $('#mob-active-badge');
    navBadge.textContent = String(count);
    mobBadge.textContent = String(count);
    navBadge.classList.toggle('hidden', count === 0);
    mobBadge.classList.toggle('hidden', count === 0);
  }

  /* ==========================================================================
     PAGE 2: ORDERS COMPACT LIST (Zero Horizontal Scroll on Mobile)
     ========================================================================== */
  const PAGE_SIZE = 15;

  function filteredOrders() {
    const q = state.search.toLowerCase().trim();
    return sortedOrders().filter((o) => {
      if (state.filter === 'active' && !isActiveOrder(o)) return false;
      if (state.filter === 'completed' && !['completed', 'delivered'].includes(o.status)) return false;
      if (state.filter === 'cancelled' && !['cancelled', 'expired'].includes(o.status)) return false;
      if (q) {
        const hay = `${o.merchant || ''} ${o.booking_code || ''} ${o.driver_name || ''} ${o.dest_text || ''} ${o.id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderOrdersList() {
    const list = filteredOrders();
    const total = list.length;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (state.orderPage > pages) state.orderPage = pages;

    const slice = list.slice((state.orderPage - 1) * PAGE_SIZE, state.orderPage * PAGE_SIZE);
    $('#orders-subtitle').textContent = `${state.orders.size} total · ${activeOrders().length} aktif`;

    const container = $('#orders-list');
    const empty = $('#orders-empty');
    const pager = $('#orders-pager');

    empty.classList.toggle('hidden', slice.length > 0);
    pager.classList.toggle('hidden', total <= PAGE_SIZE);

    container.innerHTML = slice.map((o) => {
      const active = isActiveOrder(o);
      const color = active ? colorForOrder(o.id) : null;
      const statusText = STATUS_LABEL[o.status] || o.status;
      const etaChip = active && o.eta_seconds != null ? ` · ${fmtEtaShort(o.eta_seconds)}` : '';
      const compactInfo = [fmtWibDateTime(o.created_at), o.driver_name || o.booking_code].filter(Boolean).join(' · ');

      return `
        <div class="order-row" role="listitem" data-open-id="${esc(o.id)}">
          <!-- Line 1 (Mobile) / Column 1 (Desktop) -->
          <div class="or-main">
            <div class="or-top-line">
              <div class="or-title">
                ${color ? `<span class="ic-color-dot" style="background:${color}"></span>` : ''}
                <span class="or-name">${esc(o.merchant || 'Menunggu data…')}</span>
              </div>
              <span class="status-pill mobile-only ${esc(o.status)}">${esc(statusText + etaChip)}</span>
            </div>
            <div class="or-sub mono or-desktop-only">${esc(o.booking_code || o.id)}</div>
          </div>

          <!-- Desktop-only Columns -->
          <div class="or-status or-desktop-only">
            <span class="status-pill ${esc(o.status)}">${esc(statusText)}</span>
            ${active && o.eta_seconds != null ? `<span class="or-eta mono">${esc(fmtEtaShort(o.eta_seconds))}</span>` : ''}
          </div>
          <div class="or-driver or-desktop-only">${esc(o.driver_name || '—')}</div>
          <div class="or-time mono or-desktop-only">${esc(fmtWibDateTime(o.created_at))}</div>
          <div class="or-actions or-desktop-only">
            ${active ? `<button class="btn-secondary sm" data-map-id="${esc(o.id)}" type="button">Peta</button>` : ''}
            <button class="btn-ghost sm" data-detail-id="${esc(o.id)}" type="button">Detail</button>
            <button class="btn-ghost sm" data-del-id="${esc(o.id)}" type="button" title="Hapus" aria-label="Hapus">✕</button>
          </div>

          <!-- Line 2 (Mobile-only compact metadata + mini buttons) -->
          <div class="or-mobile-meta">
            <span class="or-mobile-info mono">${esc(compactInfo)}</span>
            <div class="or-mobile-btns">
              ${active ? `<button class="btn-secondary sm" data-map-id="${esc(o.id)}" type="button">Peta</button>` : ''}
              <button class="btn-ghost sm" data-del-id="${esc(o.id)}" type="button" aria-label="Hapus">✕</button>
            </div>
          </div>
        </div>
      `;
    }).join('');

    container.querySelectorAll('.order-row[data-open-id]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        openDetailDrawer(row.dataset.openId);
      });
    });
    container.querySelectorAll('[data-map-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setPage('map');
        selectOrder(btn.dataset.mapId, { fly: true });
      });
    });
    container.querySelectorAll('[data-detail-id]').forEach((btn) => {
      btn.addEventListener('click', () => openDetailDrawer(btn.dataset.detailId));
    });
    container.querySelectorAll('[data-del-id]').forEach((btn) => {
      btn.addEventListener('click', () => handleDeleteOrder(btn.dataset.delId));
    });

    if (total > PAGE_SIZE) {
      const start = (state.orderPage - 1) * PAGE_SIZE + 1;
      const end = Math.min(total, state.orderPage * PAGE_SIZE);
      $('#pager-info').textContent = `${start}–${end} / ${total}`;
      const btns = $('#pager-btns');
      btns.innerHTML = `
        <button class="pager-btn" id="pg-prev" ${state.orderPage <= 1 ? 'disabled' : ''}>‹</button>
        <span class="pager-btn active mono">${state.orderPage}/${pages}</span>
        <button class="pager-btn" id="pg-next" ${state.orderPage >= pages ? 'disabled' : ''}>›</button>
      `;
      $('#pg-prev')?.addEventListener('click', () => { state.orderPage--; renderOrdersList(); });
      $('#pg-next')?.addEventListener('click', () => { state.orderPage++; renderOrdersList(); });
    }
  }

  /* ==========================================================================
     PAGE 3: ANALYTICS (WIB + Theme-Synced Chart.js)
     ========================================================================== */
  let dailyChart = null;

  function buildLast30Days(dailyMap) {
    const out = [];
    const now = new Date();
    const wibDayFmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit',
    });
    const labelFmt = new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short',
    });

    for (let i = 29; i >= 0; i--) {
      const d = new Date(now.getTime() - i * 86400000);
      const key = wibDayFmt.format(d);
      out.push({ key, label: labelFmt.format(d), count: (dailyMap && dailyMap[key]) || 0 });
    }
    return out;
  }

  function renderAnalytics() {
    const s = state.stats;
    if (!s) return;

    $('#kpi-today').textContent = String(s.today_count ?? 0);
    $('#kpi-today-date').textContent = s.today
      ? wibFullDateFmt.format(new Date(`${s.today}T00:00:00+07:00`))
      : 'Hari ini (WIB)';
    $('#kpi-active').textContent = String(s.active ?? 0);
    $('#kpi-total').textContent = String(s.total ?? 0);
    $('#kpi-completed').textContent = `${s.completed ?? 0} selesai`;
    $('#kpi-cancelled').textContent = `${s.cancelled ?? 0} batal`;
    $('#kpi-value').textContent = rupiah(s.value);
    const avgEtaStr = s.avg_eta_seconds ? fmtEta(s.avg_eta_seconds) : '—';
    $('#kpi-avg-eta').textContent = avgEtaStr;
    $('#kpi-avg-eta-pill').textContent = `ETA ${avgEtaStr}`;

    const series = buildLast30Days(s.daily);
    const sum30 = series.reduce((acc, d) => acc + d.count, 0);
    const peak = series.reduce((best, d) => (d.count > (best?.count ?? -1) ? d : best), null);
    $('#daily-note').textContent = peak && peak.count > 0
      ? `${sum30} pesanan dalam 30 hari · puncak ${peak.label} (${peak.count})`
      : `${sum30} pesanan dalam 30 hari terakhir`;

    const cs = getComputedStyle(document.documentElement);
    const accent = cs.getPropertyValue('--accent').trim();
    const muted = cs.getPropertyValue('--text-muted').trim();
    const border = cs.getPropertyValue('--border').trim();
    const surface = cs.getPropertyValue('--surface').trim();
    const text = cs.getPropertyValue('--text').trim();

    if (typeof Chart !== 'undefined') {
      if (dailyChart) dailyChart.destroy();
      dailyChart = new Chart($('#chart-daily'), {
        type: 'bar',
        data: {
          labels: series.map((d) => d.label),
          datasets: [{
            data: series.map((d) => d.count),
            backgroundColor: accent,
            borderRadius: 5,
            maxBarThickness: 18,
          }],
        },
        options: {
          maintainAspectRatio: false,
          animation: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              displayColors: false,
              backgroundColor: surface,
              titleColor: text,
              bodyColor: text,
              borderColor: border,
              borderWidth: 1,
              padding: 10,
              callbacks: { label: (ctx) => `${ctx.parsed.y} pesanan` },
            },
          },
          scales: {
            y: {
              beginAtZero: true,
              ticks: { color: muted, precision: 0, font: { family: 'JetBrains Mono', size: 11 } },
              grid: { color: border },
              border: { display: false },
            },
            x: {
              ticks: {
                color: muted,
                maxRotation: 0,
                autoSkip: true,
                maxTicksLimit: 7,
                font: { family: 'Plus Jakarta Sans', size: 11 },
              },
              grid: { display: false },
              border: { display: false },
            },
          },
        },
      });
    }

    const topEl = $('#top-merchants');
    const top = (s.top_merchants || []).slice(0, 5);
    if (!top.length) {
      topEl.innerHTML = '<li class="rank-empty">Belum ada data merchant.</li>';
    } else {
      const max = top[0].count || 1;
      topEl.innerHTML = top.map((m, i) => `
        <li class="rank-row">
          <span class="rank-num">${i + 1}</span>
          <span class="rank-name" title="${esc(m.name)}">${esc(m.name)}</span>
          <span class="rank-bar"><i style="width:${Math.round((m.count / max) * 100)}%"></i></span>
          <span class="rank-count">${m.count}×</span>
        </li>
      `).join('');
    }

    const distEl = $('#status-dist');
    const bd = s.status_breakdown || {};
    const rows = [
      { key: 'ontheway', label: 'Melaju', color: accent },
      { key: 'prepare', label: 'Disiapkan', color: '#d97706' },
      { key: 'completed', label: 'Selesai', color: '#2563eb' },
      { key: 'cancelled', label: 'Batal', color: '#dc2626' },
      { key: 'expired', label: 'Expired', color: '#6b7280' },
    ];
    const totalAll = Math.max(1, s.total || 0);
    distEl.innerHTML = rows.map((r) => {
      const n = bd[r.key] || 0;
      const pct = Math.round((n / totalAll) * 100);
      return `
        <div class="dist-row">
          <span class="dist-label">${r.label}</span>
          <span class="dist-bar"><i style="width:${pct}%;background:${r.color}"></i></span>
          <span class="dist-val">${n}</span>
        </div>
      `;
    }).join('');
  }

  /* ==========================================================================
     PAGE 4: ADD LINK
     ========================================================================== */
  const GRAB_URL_PREVIEW_RE = /https:\/\/(?:app\.grab\.com\/(?:s\/[A-Za-z0-9_-]+|open\?[^\s<>()]+)|sharelocation\.grab\.com\/o\/[A-Za-z0-9]+)/gi;

  function updateDetectedUrls() {
    const text = $('#add-input').value;
    const matches = [...new Set((text.match(GRAB_URL_PREVIEW_RE) || []).map((u) => u.replace(/[).,!'"\]}>]+$/g, '')))];
    const box = $('#detected-urls');
    if (!matches.length) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    box.classList.remove('hidden');
    box.innerHTML = matches.map((u) => `<span class="url-chip">✓ ${esc(u.replace(/^https:\/\//, ''))}</span>`).join('');
  }

  $('#add-input').addEventListener('input', updateDetectedUrls);

  $('#btn-add-paste').addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        $('#add-input').value = text;
        updateDetectedUrls();
      }
    } catch {
      toast('Izinkan akses clipboard atau tempel manual', 'err');
    }
  });

  $('#add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('#add-input').value.trim();
    const fb = $('#add-feedback');
    const btn = $('#btn-submit-add');
    const lbl = $('#add-btn-text');

    if (!input) {
      fb.textContent = 'Tempel share link Grab terlebih dahulu.';
      fb.className = 'form-feedback err';
      return;
    }

    btn.disabled = true;
    lbl.textContent = 'Menghubungkan ke Grab…';
    fb.className = 'form-feedback hidden';

    try {
      const res = await apiRequest('/api/orders', {
        method: 'POST',
        body: JSON.stringify({ link: input }),
      });

      const created = Array.isArray(res.orders) ? res.orders : [res];
      for (const o of created) state.orders.set(o.id, o);

      $('#add-input').value = '';
      updateDetectedUrls();

      const first = created[0];
      fb.textContent = created.length > 1
        ? `${created.length} pesanan berhasil ditambahkan.`
        : `Pesanan "${first.merchant || first.id}" mulai dipantau!`;
      fb.className = 'form-feedback ok';

      if (first) {
        state.selectedId = first.id;
        setPage('map');
        renderAll();
        if (isActiveOrder(first)) {
          setTimeout(() => fitOrder(first), 120);
        }
      }
      toast(created.length > 1 ? `${created.length} pesanan ditambahkan` : 'Pesanan ditambahkan');
    } catch (err) {
      fb.textContent = err.message || 'Gagal memproses link Grab.';
      fb.className = 'form-feedback err';
    } finally {
      btn.disabled = false;
      lbl.textContent = 'Pantau pesanan';
    }
  });

  /* ==========================================================================
     ORDER DETAIL DRAWER
     ========================================================================== */
  async function openDetailDrawer(id, { fetchFresh = true } = {}) {
    state.drawerOrderId = id;
    $('#detail-backdrop').classList.remove('hidden');

    const order = state.orders.get(id);
    if (order) renderDrawerContents(order);

    if (fetchFresh) {
      try {
        const fresh = await apiRequest(`/api/orders/${encodeURIComponent(id)}`);
        state.orders.set(fresh.id, fresh);
        if (state.drawerOrderId === id) renderDrawerContents(fresh);
      } catch {}
    }
  }

  function renderDrawerContents(o) {
    $('#drawer-code').textContent = o.booking_code || o.id;
    $('#drawer-title').textContent = o.merchant || 'Detail Pesanan';

    const eventsHtml = Array.isArray(o.events) && o.events.length
      ? `<ul class="timeline">${o.events.map((ev) => `
          <li>
            <span class="tl-time">${esc(fmtWibTime(ev.ts))}</span>
            <span>${esc(ev.text)}</span>
          </li>`).join('')}</ul>`
      : '<p class="te-sub">Belum ada riwayat kejadian.</p>';

    $('#drawer-body').innerHTML = `
      <div class="drawer-section">
        <h4>Status</h4>
        <div class="kv-list">
          <div class="kv-row"><span class="kv-k">Keadaan</span><span class="kv-v"><span class="status-pill ${esc(o.status)}">${esc(STATUS_LABEL[o.status] || o.status)}</span></span></div>
          ${o.status_message ? `<div class="kv-row"><span class="kv-k">Pesan</span><span class="kv-v">${esc(o.status_message)}</span></div>` : ''}
          <div class="kv-row"><span class="kv-k">Estimasi tiba</span><span class="kv-v mono">${esc(fmtEta(o.eta_seconds))}</span></div>
          ${o.multi_stop ? '<div class="kv-row"><span class="kv-k">Pengantaran</span><span class="kv-v" style="color:var(--amber)">Double order (multi-stop)</span></div>' : ''}
        </div>
      </div>

      <div class="drawer-section">
        <h4>Driver & Kendaraan</h4>
        <div class="kv-list">
          <div class="kv-row"><span class="kv-k">Nama</span><span class="kv-v">${esc(o.driver_name || '—')}${o.driver_rating ? ` ★ ${Number(o.driver_rating).toFixed(1)}` : ''}</span></div>
          <div class="kv-row"><span class="kv-k">Kendaraan</span><span class="kv-v">${esc(o.driver_vehicle || '—')}</span></div>
          <div class="kv-row"><span class="kv-k">Plat nomor</span><span class="kv-v mono">${esc(o.driver_plate || '—')}</span></div>
          <div class="kv-row"><span class="kv-k">Tujuan</span><span class="kv-v">${esc(o.dest_text || '—')}</span></div>
        </div>
      </div>

      <div class="drawer-section">
        <h4>Waktu (WIB)</h4>
        <div class="kv-list">
          <div class="kv-row"><span class="kv-k">Masuk</span><span class="kv-v mono">${esc(fmtWibDateTime(o.created_at))}</span></div>
          <div class="kv-row"><span class="kv-k">Diperbarui</span><span class="kv-v mono">${esc(fmtWibDateTime(o.updated_at))}</span></div>
          ${o.complete_time ? `<div class="kv-row"><span class="kv-k">Selesai</span><span class="kv-v mono">${esc(fmtWibDateTime(o.complete_time))}</span></div>` : ''}
        </div>
      </div>

      <div class="drawer-section">
        <h4>Log Aktivitas</h4>
        ${eventsHtml}
      </div>
    `;

    const active = isActiveOrder(o);
    $('#drawer-foot').innerHTML = `
      <button class="btn-danger sm" id="dr-delete" type="button">Hapus</button>
      <div style="display:flex;gap:8px">
        ${o.link ? `<a class="btn-secondary sm" href="${esc(o.link)}" target="_blank" rel="noopener noreferrer">Buka Grab</a>` : ''}
        ${active ? `<button class="btn-primary sm" id="dr-focus" type="button">Lihat di Peta</button>` : ''}
      </div>
    `;

    $('#dr-delete')?.addEventListener('click', () => handleDeleteOrder(o.id));
    $('#dr-focus')?.addEventListener('click', () => {
      closeDetailDrawer();
      setPage('map');
      selectOrder(o.id, { fly: true });
    });
  }

  function closeDetailDrawer() {
    state.drawerOrderId = null;
    $('#detail-backdrop').classList.add('hidden');
  }

  $('#drawer-close').addEventListener('click', closeDetailDrawer);
  $('#detail-backdrop').addEventListener('click', (e) => {
    if (e.target === $('#detail-backdrop')) closeDetailDrawer();
  });

  async function handleDeleteOrder(id) {
    try {
      await apiRequest(`/api/orders/${encodeURIComponent(id)}`, { method: 'DELETE' });
      state.orders.delete(id);
      if (state.selectedId === id) state.selectedId = null;
      if (state.drawerOrderId === id) closeDetailDrawer();
      reconcileSelection();
      renderAll();
      toast('Pesanan dihapus');
    } catch (err) {
      toast(err.message || 'Gagal menghapus pesanan', 'err');
    }
  }

  /* ==========================================================================
     NAVIGATION & INTERACTIONS
     ========================================================================== */
  function setPage(page) {
    state.page = page;
    document.body.classList.toggle('page-is-map', page === 'map');
    $$('.page').forEach((el) => el.classList.toggle('active', el.id === `page-${page}`));
    $$('.nav-tab, .mobilebar button').forEach((btn) =>
      btn.classList.toggle('active', btn.dataset.page === page)
    );

    if (page === 'map') {
      setTimeout(() => {
        initMap();
        if (map) map.resize();
        renderMapState();
      }, 40);
    } else if (page === 'orders') {
      renderOrdersList();
    } else if (page === 'analytics') {
      setTimeout(renderAnalytics, 30);
    } else if (page === 'add') {
      setTimeout(() => $('#add-input')?.focus(), 50);
    }
  }

  function renderAll({ fitInitial = false } = {}) {
    renderHeaderBadges();
    renderMapState();
    if (state.page === 'orders') renderOrdersList();
    if (state.page === 'analytics') renderAnalytics();
    if (fitInitial && map && activeOrders().length > 0) {
      fitAllActive({ duration: 600 });
      state.initialBoundsFitted = true;
    }
  }

  $$('.nav-tab, .mobilebar button').forEach((btn) => {
    btn.addEventListener('click', () => setPage(btn.dataset.page));
  });
  $('#btn-brand').addEventListener('click', () => setPage('map'));
  $('#btn-quick-add').addEventListener('click', () => setPage('add'));
  $('#btn-empty-add').addEventListener('click', () => setPage('add'));
  $('#btn-orders-add').addEventListener('click', () => setPage('add'));
  $('#btn-fit-all').addEventListener('click', () => fitAllActive());

  // Mini Sheet expand/collapse toggle on mobile
  function toggleSheet() {
    if (window.innerWidth > 900) return;
    state.sheetCollapsed = !state.sheetCollapsed;
    syncSheetCollapseClass();
  }
  $('#ic-toggle').addEventListener('click', (e) => { e.stopPropagation(); toggleSheet(); });
  $('#ic-handle').addEventListener('click', toggleSheet);
  $('#ic-head').addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    toggleSheet();
  });
  window.addEventListener('resize', () => {
    syncSheetCollapseClass();
    if (map && state.page === 'map') map.resize();
  });

  $('#ic-more').addEventListener('click', () => {
    if (state.selectedId) openDetailDrawer(state.selectedId);
  });
  $('#ic-refresh').addEventListener('click', async () => {
    if (!state.selectedId) return;
    const btn = $('#ic-refresh');
    btn.disabled = true;
    try {
      const updated = await apiRequest(`/api/orders/${encodeURIComponent(state.selectedId)}/refresh`, { method: 'POST' });
      state.orders.set(updated.id, updated);
      renderMapState();
      toast('Data diperbarui');
    } catch (err) {
      toast(err.message || 'Gagal memperbarui', 'err');
    } finally {
      btn.disabled = false;
    }
  });

  $$('#status-filters .pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filter = btn.dataset.filter;
      state.orderPage = 1;
      $$('#status-filters .pill').forEach((p) => p.classList.toggle('active', p === btn));
      renderOrdersList();
    });
  });
  $('#order-search').addEventListener('input', (e) => {
    state.search = e.target.value;
    state.orderPage = 1;
    renderOrdersList();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.drawerOrderId) closeDetailDrawer();
  });

  // Android WebView Native Bridge Integration
  function initAndroidBridgeControls() {
    const hasNativeSettings = typeof window.AndroidBridge?.openSettings === 'function';
    if (!hasNativeSettings) return;
    const mapBtn = $('#btn-map-android-settings');
    const topBtn = $('#btn-top-android-settings');
    mapBtn.classList.remove('hidden');
    topBtn.classList.remove('hidden');
    const openNative = () => {
      try { window.AndroidBridge.openSettings(); } catch {}
    };
    mapBtn.addEventListener('click', openNative);
    topBtn.addEventListener('click', openNative);
  }

  async function consumeSharedLink() {
    let link = null;
    try { link = window.AndroidBridge?.consumeSharedLink?.() || null; } catch {}
    if (!link) link = window.__GARP_SHARED_LINK || null;
    if (!link) return;
    window.__GARP_SHARED_LINK = null;
    try {
      const res = await apiRequest('/api/orders', {
        method: 'POST',
        body: JSON.stringify({ link }),
      });
      const created = Array.isArray(res.orders) ? res.orders : [res];
      for (const o of created) state.orders.set(o.id, o);
      const first = created[0];
      if (first) {
        state.selectedId = first.id;
        setPage('map');
        renderAll();
        if (isActiveOrder(first)) fitOrder(first);
      }
      toast('Link Grab ditambahkan');
    } catch (err) {
      setPage('add');
      $('#add-input').value = link;
      updateDetectedUrls();
      toast(err.message || 'Gagal menambah link otomatis', 'err');
    }
  }
  window.addEventListener('garp-shared-link', consumeSharedLink);

  // Boot
  initAndroidBridgeControls();
  initMap();
  connectStream();
  consumeSharedLink();

  // Tell the native wrapper the page actually painted. MainActivity shows its
  // retry card if this signal never arrives, so a broken deploy can no longer
  // present as a silent white screen.
  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.pageReady === 'function') {
      window.AndroidBridge.pageReady();
    }
  } catch {}
})();
