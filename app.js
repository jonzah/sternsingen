(() => {
  'use strict';

  const CFG = window.APP_CONFIG;
  const STORAGE = {
    token: 'sg_token_v1',
    group: 'sg_group_v1',
    note: 'sg_note_v1',
    deviceId: 'sg_device_id_v1',
    queue: 'sg_queue_v1',
    wakeLock: 'sg_wakelock_v1',
    demoHouses: 'sg_demo_houses_v1',
    demoPlaces: 'sg_demo_places_v1',
    demoClaims: 'sg_demo_claims_v1'
  };

  const state = {
    demoMode: false,
    supabase: null,
    token: null,
    groupName: null,
    deviceNote: '',
    deviceId: null,
    wakeLockEnabled: true,
    wakeLockSentinel: null,

    map: null,
    mapReady: false,
    usedFallbackStyle: false,
    buildingsLoaded: false,

    areas: [],               // Feature array from gebiete.geojson
    areaMap: new Map(),      // areaId -> area props + bounds
    buildings: [],           // Feature array from buildings.geojson
    buildingMap: new Map(),  // houseId -> { areaId, addr }
    areaTotals: new Map(),   // areaId -> total building count
    totalBuildings: 0,

    houseStatus: new Map(),  // houseId -> { visited, groupName, updatedAt }
    claims: new Map(),       // areaId -> { groupName, color, updatedAt }
    places: new Map(),       // placeId -> { id, title, note, timeWindow, assignedGroup, lat, lng, done, updatedAt }
    locations: [],           // Array of active device rows from server

    queue: [],               // Offline mutation queue
    flushing: false,
    syncing: false,
    syncTimer: null,
    lastSyncAt: null,
    serverOffsetMs: 0,
    statusMode: 'connecting', // 'live' | 'offline' | 'error' | 'demo'
    statusDetail: 'Verbinde…',

    gpsActive: false,
    gpsWatchId: null,
    gpsHeartbeatTimer: null,
    lastGpsPos: null,        // { lat, lng, accuracy, ts }
    lastSentPos: null,       // { lat, lng, ts }

    specialMarkers: new Map(),
    personMarkers: new Map(),

    pickerActive: false,
    editingPlaceId: null,
    selectedAreaId: null,
    selectedPlaceId: null,
    sortAreasByOpen: false,
    pendingConfirmAction: null,
    toastTimer: null,
    toastActionFn: null,

    pendingGroupSelection: null,
    zentraleSeed: null
  };

  // ---------- Helpers ----------
  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function genId(prefix) {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return `${prefix}_${window.crypto.randomUUID()}`;
    }
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }

  function serverNowIso() {
    return new Date(Date.now() + state.serverOffsetMs).toISOString();
  }

  function isConfigured() {
    return (
      CFG.SUPABASE_URL &&
      CFG.SUPABASE_ANON_KEY &&
      !CFG.SUPABASE_URL.includes('HIER-SUPABASE') &&
      !CFG.SUPABASE_ANON_KEY.includes('HIER-SUPABASE')
    );
  }

  function getGroupColor(groupName) {
    const found = CFG.GROUPS.find((g) => g.name.toLowerCase() === (groupName || '').toLowerCase());
    if (found) return found.color;
    let hash = 0;
    const s = groupName || 'Gruppe';
    for (let i = 0; i < s.length; i++) {
      hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
    }
    return CFG.EXTRA_COLORS[hash % CFG.EXTRA_COLORS.length];
  }

  function shortGroupName(name) {
    return (name || 'Gruppe').replace(/^Gruppe\s+/i, '').trim() || name;
  }

  function haversineMeters(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const toRad = Math.PI / 180;
    const dLat = (lat2 - lat1) * toRad;
    const dLng = (lng2 - lng1) * toRad;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function formatAgo(msOrIso) {
    if (!msOrIso) return '';
    const ts = typeof msOrIso === 'number' ? msOrIso : Date.parse(msOrIso);
    const diffSec = Math.max(0, Math.round((Date.now() + state.serverOffsetMs - ts) / 1000));
    if (diffSec < 60) return `vor ${diffSec} s`;
    const mins = Math.floor(diffSec / 60);
    return `vor ${mins} min`;
  }

  function showToast(text, actionLabel = null, actionFn = null, durationMs = 4200) {
    const el = $('toast');
    $('toast-text').textContent = text;
    const btn = $('toast-action');
    if (actionLabel && typeof actionFn === 'function') {
      btn.textContent = actionLabel;
      btn.classList.remove('hidden');
      state.toastActionFn = actionFn;
    } else {
      btn.classList.add('hidden');
      state.toastActionFn = null;
    }
    el.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      el.classList.add('hidden');
      state.toastActionFn = null;
    }, durationMs);
  }

  function hideToast() {
    $('toast').classList.add('hidden');
    state.toastActionFn = null;
    clearTimeout(state.toastTimer);
  }

  function closeAllSheets() {
    $('modal-backdrop').classList.add('hidden');
    ['sheet-group', 'sheet-area', 'sheet-confirm', 'sheet-place-detail', 'sheet-place-form', 'sheet-menu'].forEach((id) => {
      $(id).classList.add('hidden');
    });
  }

  function openSheet(id) {
    closeAllSheets();
    $('modal-backdrop').classList.remove('hidden');
    $(id).classList.remove('hidden');
  }

  function openConfirm({ title, body, okText = 'Ja, zurücksetzen', onConfirm }) {
    $('confirm-title').textContent = title;
    $('confirm-body').textContent = body;
    $('confirm-ok-btn').textContent = okText;
    state.pendingConfirmAction = onConfirm;
    openSheet('sheet-confirm');
  }

  // ---------- Storage & Queue ----------
  function initDeviceAndPrefs() {
    let devId = localStorage.getItem(STORAGE.deviceId);
    if (!devId) {
      devId = genId('dev');
      localStorage.setItem(STORAGE.deviceId, devId);
    }
    state.deviceId = devId;
    state.groupName = localStorage.getItem(STORAGE.group) || null;
    state.deviceNote = localStorage.getItem(STORAGE.note) || '';
    const wl = localStorage.getItem(STORAGE.wakeLock);
    state.wakeLockEnabled = wl === null ? true : wl === '1';
    $('toggle-wakelock').checked = state.wakeLockEnabled;

    try {
      const savedQ = JSON.parse(localStorage.getItem(STORAGE.queue) || '[]');
      state.queue = Array.isArray(savedQ) ? savedQ : [];
    } catch {
      state.queue = [];
    }
  }

  function saveQueue() {
    try {
      localStorage.setItem(STORAGE.queue, JSON.stringify(state.queue));
    } catch {
      // Speicher voll – ignorieren
    }
    updateSyncPill();
  }

  function enqueueMutation(key, type, payload) {
    const updatedAt = payload.updatedAt || serverNowIso();
    const item = { key, type, payload: { ...payload, updatedAt } };
    // Deduplizieren: gleicher Key wird durch neueren Eintrag ersetzt
    state.queue = state.queue.filter((q) => q.key !== key);
    state.queue.push(item);
    saveQueue();
    if (state.demoMode) {
      saveDemoState();
      state.queue = [];
      saveQueue();
      return;
    }
    flushQueue();
  }

  function saveDemoState() {
    try {
      const hObj = {};
      state.houseStatus.forEach((v, k) => { hObj[k] = v; });
      localStorage.setItem(STORAGE.demoHouses, JSON.stringify(hObj));
      localStorage.setItem(STORAGE.demoPlaces, JSON.stringify(Array.from(state.places.values())));
      const cObj = {};
      state.claims.forEach((v, k) => { cObj[k] = v; });
      localStorage.setItem(STORAGE.demoClaims, JSON.stringify(cObj));
    } catch {}
  }

  function loadDemoState() {
    state.houseStatus.clear();
    state.places.clear();
    state.claims.clear();
    try {
      const hObj = JSON.parse(localStorage.getItem(STORAGE.demoHouses) || '{}');
      Object.entries(hObj).forEach(([k, v]) => state.houseStatus.set(k, v));
      const pArr = JSON.parse(localStorage.getItem(STORAGE.demoPlaces) || '[]');
      pArr.forEach((p) => state.places.set(p.id, p));
      const cObj = JSON.parse(localStorage.getItem(STORAGE.demoClaims) || '{}');
      Object.entries(cObj).forEach(([k, v]) => state.claims.set(k, v));
    } catch {}
    if (state.places.size === 0 && state.zentraleSeed) {
      state.places.set(state.zentraleSeed.id, {
        id: state.zentraleSeed.id,
        title: state.zentraleSeed.title,
        note: state.zentraleSeed.note || 'Startpunkt / Zentrale',
        timeWindow: '',
        assignedGroup: '',
        lat: state.zentraleSeed.lat,
        lng: state.zentraleSeed.lng,
        done: false,
        updatedAt: serverNowIso()
      });
    }
  }

  // ---------- URL & Token Handling ----------
  function extractTokenFromUrl() {
    // 1. Bevorzugt: Hash-Fragment (#token=...) – wird nie an Server gesendet
    const hash = window.location.hash || '';
    const hashMatch = hash.match(/(?:^|[#&])token=([^&]+)/i);
    if (hashMatch) {
      return decodeURIComponent(hashMatch[1]).trim();
    }
    // 2. Fallback: Query-String (?token=...) -> direkt in Hash umschreiben
    const params = new URLSearchParams(window.location.search);
    const qTok = params.get('token');
    if (qTok) {
      const cleanTok = qTok.trim();
      const newUrl = `${window.location.pathname}#token=${encodeURIComponent(cleanTok)}`;
      window.history.replaceState(null, '', newUrl);
      return cleanTok;
    }
    return null;
  }

  async function verifyToken(token) {
    if (!state.supabase) return { ok: false, reason: 'not_configured' };
    try {
      const { data, error } = await state.supabase.rpc('check_token', { p_token: token });
      if (error) {
        if (error.code === '28000' || String(error.message).toLowerCase().includes('unauthorized')) {
          return { ok: false, reason: 'invalid' };
        }
        return { ok: false, reason: 'network', error };
      }
      return { ok: Boolean(data), reason: data ? 'ok' : 'invalid' };
    } catch (err) {
      return { ok: false, reason: 'network', error: err };
    }
  }

  function showTokenGate(message, isError = false, allowPreview = false) {
    $('screen-token').classList.remove('hidden');
    $('token-msg').textContent = message;
    const errEl = $('token-error');
    if (isError) {
      errEl.textContent = isError;
      errEl.classList.remove('hidden');
    } else {
      errEl.classList.add('hidden');
    }
    if (allowPreview) {
      $('btn-preview-mode').classList.remove('hidden');
    } else {
      $('btn-preview-mode').classList.add('hidden');
    }
  }

  // ---------- GeoJSON Data Loading ----------
  function computeGeometryBounds(geom, bounds) {
    const walk = (coords) => {
      if (typeof coords[0] === 'number' && typeof coords[1] === 'number') {
        bounds.extend([coords[0], coords[1]]);
      } else {
        coords.forEach(walk);
      }
    };
    walk(geom.coordinates);
  }

  async function loadLocalData() {
    const [gebRes, bldRes, zenRes] = await Promise.allSettled([
      fetch('./data/gebiete.geojson').then((r) => r.json()),
      fetch('./data/buildings.geojson').then((r) => r.json()),
      fetch('./data/zentrale.json').then((r) => r.json())
    ]);

    if (zenRes.status === 'fulfilled' && zenRes.value) {
      state.zentraleSeed = zenRes.value;
    }

    if (gebRes.status === 'fulfilled' && gebRes.value && Array.isArray(gebRes.value.features)) {
      state.areas = gebRes.value.features;
      state.areaMap.clear();
      state.areas.forEach((f) => {
        const p = f.properties;
        const b = new maplibregl.LngLatBounds();
        computeGeometryBounds(f.geometry, b);
        state.areaMap.set(p.id, { ...p, bounds: b });
        state.areaTotals.set(p.id, 0);
      });
    }

    if (bldRes.status === 'fulfilled' && bldRes.value && Array.isArray(bldRes.value.features)) {
      state.buildings = bldRes.value.features;
      state.buildingMap.clear();
      state.areaTotals.forEach((_, k) => state.areaTotals.set(k, 0));
      let countInAreas = 0;
      state.buildings.forEach((f) => {
        const p = f.properties || {};
        if (!p.id) return;
        state.buildingMap.set(p.id, { areaId: p.a || null, addr: p.t || '' });
        if (p.a && state.areaTotals.has(p.a)) {
          state.areaTotals.set(p.a, state.areaTotals.get(p.a) + 1);
          countInAreas += 1;
        }
      });
      state.totalBuildings = countInAreas;
      state.buildingsLoaded = state.buildings.length > 0;
    }

    if (!state.buildingsLoaded) {
      $('setup-warning-banner').classList.remove('hidden');
    } else {
      $('setup-warning-banner').classList.add('hidden');
    }
  }

  // ---------- Map Initialization ----------
  function buildFallbackRasterStyle() {
    return {
      version: 8,
      glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
      sources: {
        carto: {
          type: 'raster',
          tiles: CFG.MAP_FALLBACK_TILES,
          tileSize: 256,
          attribution: '© OpenStreetMap · CARTO'
        }
      },
      layers: [
        { id: 'carto-base', type: 'raster', source: 'carto' }
      ]
    };
  }

  function initMap() {
    return new Promise((resolve) => {
      state.map = new maplibregl.Map({
        container: 'map',
        style: CFG.MAP_STYLE_PRIMARY,
        center: CFG.DEFAULT_CENTER,
        zoom: CFG.DEFAULT_ZOOM,
        maxZoom: 20,
        minZoom: 11,
        attributionControl: true
      });

      state.map.addControl(new maplibregl.NavigationControl({ showCompass: true, showZoom: false }), 'top-right');

      let resolved = false;
      const onReady = () => {
        state.mapReady = true;
        addAppLayers();
        updateAllVisuals();
        if (!resolved) {
          resolved = true;
          fitGerlingenBounds(false);
          resolve();
        }
      };

      const fallbackTimer = setTimeout(() => {
        if (!state.mapReady && !state.usedFallbackStyle) {
          state.usedFallbackStyle = true;
          console.warn('Wechsle auf Fallback-Rasterkarte (CARTO)');
          state.map.setStyle(buildFallbackRasterStyle());
        }
      }, 6500);

      state.map.on('style.load', () => {
        clearTimeout(fallbackTimer);
        onReady();
      });

      state.map.on('error', (e) => {
        if (!state.mapReady && !state.usedFallbackStyle && e && e.error) {
          state.usedFallbackStyle = true;
          clearTimeout(fallbackTimer);
          console.warn('Fehler beim Laden des Kartenstils – nutze Fallback', e.error);
          state.map.setStyle(buildFallbackRasterStyle());
        }
      });

      state.map.on('zoomend', updateZoomHint);
      state.map.on('click', handleMapClick);
    });
  }

  function addAppLayers() {
    const map = state.map;
    if (!map) return;

    // 1. Gebiete
    if (!map.getSource('gebiete')) {
      map.addSource('gebiete', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: state.areas }
      });
    }
    if (!map.getLayer('gebiete-fill')) {
      map.addLayer({
        id: 'gebiete-fill',
        type: 'fill',
        source: 'gebiete',
        paint: {
          'fill-color': ['get', 'color'],
          'fill-opacity': [
            'interpolate', ['linear'], ['zoom'],
            12, 0.22,
            15, 0.16,
            15.6, 0.05,
            18, 0.03
          ]
        }
      });
    }
    if (!map.getLayer('gebiete-line')) {
      map.addLayer({
        id: 'gebiete-line',
        type: 'line',
        source: 'gebiete',
        paint: {
          'line-color': ['get', 'color'],
          'line-width': [
            'interpolate', ['linear'], ['zoom'],
            12, 2.2,
            16, 3.2
          ],
          'line-opacity': 0.9
        }
      });
    }

    // 2. Gebäude (promoteId: 'id' für superschnelles setFeatureState)
    if (!map.getSource('buildings')) {
      map.addSource('buildings', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: state.buildings },
        promoteId: 'id'
      });
    }
    if (!map.getLayer('buildings-fill')) {
      map.addLayer({
        id: 'buildings-fill',
        type: 'fill',
        source: 'buildings',
        minzoom: 14.5,
        paint: {
          'fill-color': [
            'case',
            ['boolean', ['feature-state', 'visited'], false], '#10b981',
            '#f59e0b'
          ],
          'fill-opacity': [
            'interpolate', ['linear'], ['zoom'],
            14.5, 0.0,
            15.1, ['case', ['boolean', ['feature-state', 'visited'], false], 0.34, 0.56],
            18,   ['case', ['boolean', ['feature-state', 'visited'], false], 0.40, 0.64]
          ]
        }
      });
    }
    if (!map.getLayer('buildings-line')) {
      map.addLayer({
        id: 'buildings-line',
        type: 'line',
        source: 'buildings',
        minzoom: 15.0,
        paint: {
          'line-color': [
            'case',
            ['boolean', ['feature-state', 'pending'], false], '#1d4ed8',
            ['boolean', ['feature-state', 'visited'], false], '#047857',
            '#92400e'
          ],
          'line-width': [
            'case',
            ['boolean', ['feature-state', 'pending'], false], 2.6,
            1.1
          ],
          'line-opacity': 0.85
        }
      });
    }

    // 3. Gebiets-Beschriftungen (nur bis Detail-Zoom sichtbar, damit Häuser frei bleiben)
    if (!map.getSource('gebiete-labels')) {
      map.addSource('gebiete-labels', {
        type: 'geojson',
        data: buildAreaLabelsGeoJson()
      });
    }
    if (!map.getLayer('gebiete-labels-layer')) {
      map.addLayer({
        id: 'gebiete-labels-layer',
        type: 'symbol',
        source: 'gebiete-labels',
        maxzoom: 16.3,
        layout: {
          'text-field': ['get', 'label'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 12, 10.5, 14.5, 12.5],
          'text-anchor': 'center',
          'text-justify': 'center',
          'text-allow-overlap': false,
          'text-padding': 4,
          'text-font': ['Noto Sans Bold']
        },
        paint: {
          'text-color': '#0f172a',
          'text-halo-color': '#ffffff',
          'text-halo-width': 2.2
        }
      });
    }

    syncAllBuildingFeatureStates();
    updateZoomHint();
  }

  function fitGerlingenBounds(animate = true) {
    if (!state.map || state.areas.length === 0) return;
    const totalBounds = new maplibregl.LngLatBounds();
    state.areaMap.forEach((a) => totalBounds.extend(a.bounds));
    state.map.fitBounds(totalBounds, {
      padding: { top: 105, bottom: 96, left: 22, right: 22 },
      duration: animate ? 650 : 0,
      maxZoom: 15
    });
  }

  function updateZoomHint() {
    if (!state.map || !state.buildingsLoaded) {
      $('zoom-hint').classList.add('hidden');
      return;
    }
    const z = state.map.getZoom();
    if (z < CFG.BUILDING_MIN_ZOOM && !state.pickerActive) {
      $('zoom-hint').classList.remove('hidden');
    } else {
      $('zoom-hint').classList.add('hidden');
    }
  }

  function getPendingHouseSet() {
    const s = new Set();
    state.queue.forEach((q) => {
      if (q.type === 'set_house_status') s.add(q.payload.houseId);
    });
    return s;
  }

  function syncHouseFeatureState(houseId, pendingSet = null) {
    if (!state.mapReady || !state.map.getSource('buildings')) return;
    if (!state.buildingMap.has(houseId)) return;
    const hs = state.houseStatus.get(houseId);
    const pending = pendingSet ? pendingSet.has(houseId) : state.queue.some((q) => q.type === 'set_house_status' && q.payload.houseId === houseId);
    state.map.setFeatureState(
      { source: 'buildings', id: houseId },
      { visited: Boolean(hs && hs.visited), pending }
    );
  }

  function syncAllBuildingFeatureStates() {
    if (!state.mapReady || !state.map.getSource('buildings')) return;
    const pendingSet = getPendingHouseSet();
    state.buildingMap.forEach((_, houseId) => {
      syncHouseFeatureState(houseId, pendingSet);
    });
  }

  function computeProgress() {
    const perAreaVisited = new Map();
    state.areaTotals.forEach((_, k) => perAreaVisited.set(k, 0));
    let totalVisited = 0;
    state.houseStatus.forEach((st, houseId) => {
      if (!st || !st.visited) return;
      const meta = state.buildingMap.get(houseId);
      if (meta && meta.areaId && perAreaVisited.has(meta.areaId)) {
        perAreaVisited.set(meta.areaId, perAreaVisited.get(meta.areaId) + 1);
        totalVisited += 1;
      }
    });
    return { perAreaVisited, totalVisited };
  }

  function buildAreaLabelsGeoJson() {
    const { perAreaVisited } = computeProgress();
    const features = state.areas.map((f) => {
      const p = f.properties;
      const total = state.areaTotals.get(p.id) || 0;
      const visited = perAreaVisited.get(p.id) || 0;
      const pct = total > 0 ? Math.round((visited / total) * 100) : 0;
      const claim = state.claims.get(p.id);
      let label = p.name;
      if (total > 0) label += `\n${visited}/${total} (${pct}%)`;
      if (claim && claim.groupName) label += `\n● ${shortGroupName(claim.groupName)}`;
      return {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [p.label_lng, p.label_lat] },
        properties: { id: p.id, label }
      };
    });
    return { type: 'FeatureCollection', features };
  }

  function updateAreaLabels() {
    if (!state.mapReady || !state.map.getSource('gebiete-labels')) return;
    state.map.getSource('gebiete-labels').setData(buildAreaLabelsGeoJson());
  }

  function updateHudProgress() {
    const { totalVisited } = computeProgress();
    const total = state.totalBuildings;
    const pct = total > 0 ? Math.round((totalVisited / total) * 100) : 0;
    $('total-pct').textContent = `${pct} %`;
    $('total-counts').textContent = `${totalVisited.toLocaleString('de-DE')} / ${total.toLocaleString('de-DE')} Häuser`;
    $('total-progress-fill').style.width = `${pct}%`;

    const placesArr = Array.from(state.places.values());
    const donePlaces = placesArr.filter((p) => p.done).length;
    $('places-counts').textContent = `${donePlaces}/${placesArr.length}`;

    if (state.groupName) {
      $('group-chip-label').textContent = shortGroupName(state.groupName);
      $('group-chip-dot').style.background = getGroupColor(state.groupName);
    }
    $('info-group-name').textContent = state.groupName || '–';
    $('info-device-note').textContent = state.deviceNote || '–';
    $('info-queue-count').textContent = String(state.queue.length);
  }

  function updateSyncPill() {
    const pill = $('sync-pill');
    const txt = $('sync-text');
    pill.classList.remove('status-live', 'status-offline', 'status-error');

    if (state.demoMode) {
      pill.classList.add('status-offline');
      txt.textContent = 'Vorschau-Modus (lokal)';
      return;
    }

    const qCount = state.queue.length;
    if (qCount > 0 && (state.statusMode === 'offline' || !navigator.onLine)) {
      pill.classList.add('status-offline');
      txt.textContent = `Offline · ${qCount} warten`;
    } else if (state.statusMode === 'error') {
      pill.classList.add('status-error');
      txt.textContent = state.statusDetail || 'Verbindungsfehler';
    } else if (state.statusMode === 'offline' || !navigator.onLine) {
      pill.classList.add('status-offline');
      txt.textContent = qCount > 0 ? `Offline · ${qCount} warten` : 'Offline';
    } else if (qCount > 0) {
      pill.classList.add('status-offline');
      txt.textContent = `Sende ${qCount}…`;
    } else {
      pill.classList.add('status-live');
      const ago = state.lastSyncAt ? formatAgo(state.lastSyncAt) : 'jetzt';
      txt.textContent = `Live · ${ago}`;
    }
  }

  // ---------- Markers: Special Places & Live Devices ----------
  function renderSpecialMarkers() {
    if (!state.map) return;
    const activeIds = new Set();

    state.places.forEach((place) => {
      activeIds.add(place.id);
      let entry = state.specialMarkers.get(place.id);
      const cls = `marker-special ${place.done ? 'done' : 'open'}`;
      const iconText = place.done ? '✓' : '★';
      const titleText = place.title || 'Sonderort';

      if (!entry) {
        const el = document.createElement('div');
        el.className = cls;
        el.innerHTML = `<div class="marker-special-pin">${iconText}</div><div class="marker-special-label"></div>`;
        el.querySelector('.marker-special-label').textContent = titleText;
        el.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (state.pickerActive) return;
          openPlaceDetail(place.id);
        });
        const marker = new maplibregl.Marker({ element: el, anchor: 'bottom' })
          .setLngLat([place.lng, place.lat])
          .addTo(state.map);
        state.specialMarkers.set(place.id, { marker, el });
      } else {
        entry.el.classList.add('marker-special');
        entry.el.classList.toggle('done', Boolean(place.done));
        entry.el.classList.toggle('open', !place.done);
        entry.el.querySelector('.marker-special-pin').textContent = iconText;
        entry.el.querySelector('.marker-special-label').textContent = titleText;
        entry.marker.setLngLat([place.lng, place.lat]);
      }
    });

    state.specialMarkers.forEach((entry, id) => {
      if (!activeIds.has(id)) {
        entry.marker.remove();
        state.specialMarkers.delete(id);
      }
    });
  }

  function computeLabeledLocations() {
    const byGroup = new Map();
    const maxAgeMs = CFG.LOCATION_MAX_AGE_MIN * 60 * 1000;
    const nowServer = Date.now() + state.serverOffsetMs;

    state.locations.forEach((loc) => {
      const updatedMs = Date.parse(loc.t || loc.updated_at || 0);
      if (nowServer - updatedMs > maxAgeMs) return;
      const g = loc.g || 'Gruppe';
      if (!byGroup.has(g)) byGroup.set(g, []);
      byGroup.get(g).push(loc);
    });

    const out = [];
    byGroup.forEach((arr, g) => {
      // Deterministisch nach device_id sortieren -> gleiche Nummerierung auf allen Handys
      arr.sort((a, b) => String(a.d).localeCompare(String(b.d)));
      arr.forEach((loc, idx) => {
        const base = `${shortGroupName(g)} ${idx + 1}`;
        const label = loc.n ? `${base} · ${loc.n}` : base;
        out.push({
          deviceId: loc.d,
          groupName: g,
          color: loc.c || getGroupColor(g),
          label,
          note: loc.n || '',
          lat: loc.lat,
          lng: loc.lng,
          acc: loc.acc,
          updatedAt: loc.t || loc.updated_at,
          isSelf: loc.d === state.deviceId
        });
      });
    });
    return out;
  }

  function renderPersonMarkers() {
    if (!state.map) return;
    const list = computeLabeledLocations();
    const activeIds = new Set();

    list.forEach((loc) => {
      activeIds.add(loc.deviceId);
      let entry = state.personMarkers.get(loc.deviceId);
      const cls = `marker-person ${loc.isSelf ? 'self' : ''}`;
      const labelTxt = loc.isSelf ? `${loc.label} (Du)` : loc.label;

      if (!entry) {
        const el = document.createElement('div');
        el.className = cls;
        el.innerHTML = `<div class="marker-person-dot"></div><div class="marker-person-label"></div>`;
        el.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (state.pickerActive) return;
          const accTxt = loc.acc ? ` · ±${Math.round(loc.acc)} m` : '';
          showToast(`${labelTxt} (${loc.groupName}) · ${formatAgo(loc.updatedAt)}${accTxt}`, null, null, 3500);
        });
        const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
          .setLngLat([loc.lng, loc.lat])
          .addTo(state.map);
        state.personMarkers.set(loc.deviceId, { marker, el });
        entry = state.personMarkers.get(loc.deviceId);
      }

      entry.el.classList.add('marker-person');
      entry.el.classList.toggle('self', Boolean(loc.isSelf));
      entry.el.querySelector('.marker-person-dot').style.background = loc.color;
      entry.el.querySelector('.marker-person-dot').style.background = loc.color;
      const lblEl = entry.el.querySelector('.marker-person-label');
      lblEl.style.background = loc.color;
      lblEl.textContent = labelTxt;
      entry.marker.setLngLat([loc.lng, loc.lat]);
    });

    state.personMarkers.forEach((entry, id) => {
      if (!activeIds.has(id)) {
        entry.marker.remove();
        state.personMarkers.delete(id);
      }
    });

    $('info-live-count').textContent = String(list.length);
    const liveContainer = $('live-pins-list');
    if (list.length === 0) {
      liveContainer.innerHTML = '<span class="muted-text">Gerade teilt niemand einen Standort.</span>';
    } else {
      liveContainer.innerHTML = list.map((l) => `
        <span class="live-chip">
          <span class="group-dot" style="background:${escapeHtml(l.color)}"></span>
          ${escapeHtml(l.label)}${l.isSelf ? ' (Du)' : ''} · ${escapeHtml(formatAgo(l.updatedAt))}
        </span>
      `).join('');
    }
  }

  function updateAllVisuals() {
    updateHudProgress();
    updateAreaLabels();
    syncAllBuildingFeatureStates();
    renderSpecialMarkers();
    renderPersonMarkers();
    updateSyncPill();
    if (!$('sheet-menu').classList.contains('hidden')) {
      renderAreasList();
      renderPlacesList();
    }
  }

  // ---------- Map Click Handling ----------
  function handleMapClick(e) {
    if (state.pickerActive) {
      state.map.easeTo({ center: e.lngLat, duration: 250 });
      return;
    }
    const z = state.map.getZoom();

    // 1. Im Detail-Zoom: Haus antippen (mit ±7px Toleranz für kalte Finger!)
    if (z >= CFG.BUILDING_MIN_ZOOM && state.buildingsLoaded && state.map.getLayer('buildings-fill')) {
      const tol = 7;
      const bbox = [
        [e.point.x - tol, e.point.y - tol],
        [e.point.x + tol, e.point.y + tol]
      ];
      const hits = state.map.queryRenderedFeatures(bbox, { layers: ['buildings-fill'] });
      if (hits.length > 0) {
        // Exakter Treffer auf dem Klickpunkt bevorzugen
        const exact = state.map.queryRenderedFeatures(e.point, { layers: ['buildings-fill'] });
        const target = exact.length > 0 ? exact[0] : hits[0];
        const houseId = target.properties && target.properties.id;
        if (houseId) {
          handleHouseTap(houseId);
        }
      }
      return;
    }

    // 2. Im Übersichts-Zoom: Gebiet antippen -> Gebiets-Sheet öffnen
    if (state.map.getLayer('gebiete-fill')) {
      const hits = state.map.queryRenderedFeatures(e.point, { layers: ['gebiete-fill'] });
      if (hits.length > 0 && hits[0].properties && hits[0].properties.id) {
        openAreaSheet(hits[0].properties.id);
      }
    }
  }

  function handleHouseTap(houseId) {
    if (!state.groupName) {
      openGroupPicker(false);
      return;
    }
    const meta = state.buildingMap.get(houseId) || {};
    const cur = state.houseStatus.get(houseId);
    const isVisited = Boolean(cur && cur.visited);
    const label = meta.addr ? meta.addr : 'Haus';

    if (!isVisited) {
      // 1-Tap: Offen -> Besucht (mit Rückgängig-Toast)
      setHouseStatusLocalAndQueue(houseId, true);
      if (navigator.vibrate) navigator.vibrate(25);
      showToast(`${label}: Besucht ✓`, 'Rückgängig', () => {
        setHouseStatusLocalAndQueue(houseId, false);
        hideToast();
      }, 5000);
    } else {
      // Sicherheit: Besucht -> Offen nur nach Bestätigung
      const byGroup = cur && cur.groupName ? ` (markiert von ${cur.groupName})` : '';
      openConfirm({
        title: 'Auf „Offen“ zurücksetzen?',
        body: `Möchtest du „${label}“${byGroup} wirklich wieder als Offen markieren?`,
        okText: 'Ja, auf Offen setzen',
        onConfirm: () => {
          setHouseStatusLocalAndQueue(houseId, false);
          showToast(`${label}: wieder Offen`, null, null, 2500);
        }
      });
    }
  }

  function setHouseStatusLocalAndQueue(houseId, visited) {
    const updatedAt = serverNowIso();
    state.houseStatus.set(houseId, {
      visited,
      groupName: state.groupName || 'Gruppe',
      updatedAt
    });
    enqueueMutation(`house:${houseId}`, 'set_house_status', {
      houseId,
      visited,
      groupName: state.groupName || 'Gruppe',
      updatedAt
    });
    syncHouseFeatureState(houseId);
    updateHudProgress();
    updateAreaLabels();
  }

  // ---------- Area Sheet & Claiming ----------
  function openAreaSheet(areaId) {
    const area = state.areaMap.get(areaId);
    if (!area) return;
    state.selectedAreaId = areaId;
    const { perAreaVisited } = computeProgress();
    const total = state.areaTotals.get(areaId) || 0;
    const visited = perAreaVisited.get(areaId) || 0;
    const pct = total > 0 ? Math.round((visited / total) * 100) : 0;
    const claim = state.claims.get(areaId);

    $('area-color-dot').style.background = area.color;
    $('area-title').textContent = area.name;
    $('area-pct').textContent = `${pct} %`;
    $('area-counts').textContent = `${visited} / ${total} Häuser besucht`;
    $('area-progress-fill').style.width = `${pct}%`;

    const claimBtn = $('area-claim-btn');
    if (claim && claim.groupName) {
      $('area-claim-info').textContent = `Aktiv hier: ${claim.groupName}`;
      if (claim.groupName === state.groupName) {
        claimBtn.textContent = 'Gebiets-Übernahme freigeben';
      } else {
        claimBtn.textContent = `Wir übernehmen (${claim.groupName} ablösen)`;
      }
    } else {
      $('area-claim-info').textContent = 'Aktuell noch keine Gruppe hier gemeldet';
      claimBtn.textContent = 'Wir übernehmen dieses Gebiet';
    }

    openSheet('sheet-area');
  }

  function toggleAreaClaim(areaId) {
    if (!state.groupName) {
      openGroupPicker(false);
      return;
    }
    const existing = state.claims.get(areaId);
    const releasing = existing && existing.groupName === state.groupName;
    const newGroup = releasing ? '' : state.groupName;
    const color = releasing ? '' : getGroupColor(state.groupName);
    const updatedAt = serverNowIso();

    if (releasing) {
      state.claims.delete(areaId);
    } else {
      state.claims.set(areaId, { groupName: newGroup, color, updatedAt });
    }
    enqueueMutation(`area:${areaId}`, 'claim_area', { areaId, groupName: newGroup, color, updatedAt });
    updateAreaLabels();
    openAreaSheet(areaId);
    showToast(releasing ? 'Gebiet freigegeben' : `${state.areaMap.get(areaId).name} übernommen`, null, null, 2500);
  }

  // ---------- Special Places ----------
  function populateGroupSelect(selected = '') {
    const sel = $('pf-group');
    const names = new Set(CFG.GROUPS.map((g) => g.name));
    if (state.groupName) names.add(state.groupName);
    if (selected) names.add(selected);
    let html = '<option value="">– Alle / noch offen –</option>';
    names.forEach((n) => {
      const s = n === selected ? ' selected' : '';
      html += `<option value="${escapeHtml(n)}"${s}>${escapeHtml(n)}</option>`;
    });
    sel.innerHTML = html;
  }

  function startPlacePicker() {
    closeAllSheets();
    state.pickerActive = true;
    state.editingPlaceId = null;
    $('place-picker-overlay').classList.remove('hidden');
    $('bottom-bar').classList.add('hidden');
    $('top-hud').classList.add('hidden');
    $('picker-search-results').classList.add('hidden');
    $('picker-search-input').value = '';
  }

  function stopPlacePicker() {
    state.pickerActive = false;
    $('place-picker-overlay').classList.add('hidden');
    $('bottom-bar').classList.remove('hidden');
    $('top-hud').classList.remove('hidden');
    updateZoomHint();
  }

  async function searchGerlingenAddress() {
    const q = $('picker-search-input').value.trim();
    if (!q) return;
    const resEl = $('picker-search-results');
    resEl.classList.remove('hidden');
    resEl.innerHTML = '<div class="picker-result-item">Suche…</div>';
    try {
      const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q + ' Gerlingen')}&limit=5&lang=de&bbox=${CFG.SEARCH_BBOX}`;
      const resp = await fetch(url);
      const json = await resp.json();
      const feats = json.features || [];
      if (feats.length === 0) {
        resEl.innerHTML = '<div class="picker-result-item">Nichts gefunden – bitte Karte manuell schieben.</div>';
        return;
      }
      resEl.innerHTML = '';
      feats.forEach((f) => {
        const p = f.properties || {};
        const line = [p.name, [p.street, p.housenumber].filter(Boolean).join(' '), p.city].filter(Boolean).join(', ');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'picker-result-item';
        btn.textContent = line || 'Treffer';
        btn.addEventListener('click', () => {
          const [lng, lat] = f.geometry.coordinates;
          state.map.flyTo({ center: [lng, lat], zoom: 17.5, duration: 500 });
          resEl.classList.add('hidden');
        });
        resEl.appendChild(btn);
      });
    } catch {
      resEl.innerHTML = '<div class="picker-result-item">Adresssuche offline – Karte bitte manuell schieben.</div>';
    }
  }

  function openPlaceForm(place = null, coords = null) {
    state.editingPlaceId = place ? place.id : null;
    state.editingPlaceCoords = place ? { lat: place.lat, lng: place.lng } : coords;
    $('place-form-title').textContent = place ? 'Sonderstandort bearbeiten' : 'Neuer Sonderstandort';
    $('pf-title').value = place ? place.title : '';
    $('pf-time').value = place ? (place.timeWindow || '') : '';
    $('pf-note').value = place ? (place.note || '') : '';
    populateGroupSelect(place ? (place.assignedGroup || '') : '');
    openSheet('sheet-place-form');
  }

  function savePlaceForm(ev) {
    ev.preventDefault();
    const title = $('pf-title').value.trim();
    if (!title) return;
    const isEdit = Boolean(state.editingPlaceId);
    const existing = isEdit ? state.places.get(state.editingPlaceId) : null;
    const id = isEdit ? existing.id : genId('poi');
    const coords = state.editingPlaceCoords || { lat: 48.798, lng: 9.062 };
    const placeObj = {
      id,
      title,
      timeWindow: $('pf-time').value.trim(),
      note: $('pf-note').value.trim(),
      assignedGroup: $('pf-group').value,
      lat: Number(coords.lat.toFixed(6)),
      lng: Number(coords.lng.toFixed(6)),
      done: existing ? Boolean(existing.done) : false,
      updatedAt: serverNowIso()
    };

    state.places.set(id, placeObj);
    enqueueMutation(`place:${id}`, 'upsert_special_place', placeObj);
    renderSpecialMarkers();
    updateHudProgress();
    closeAllSheets();
    showToast(isEdit ? 'Sonderstandort aktualisiert' : `★ „${title}“ gespeichert`, null, null, 3000);
  }

  function openPlaceDetail(placeId) {
    const place = state.places.get(placeId);
    if (!place) return;
    state.selectedPlaceId = placeId;
    const iconEl = $('place-status-icon');
    iconEl.textContent = place.done ? '✓' : '★';
    iconEl.classList.toggle('done', Boolean(place.done));
    $('place-detail-title').textContent = place.title;

    const lines = [];
    lines.push(`<div><strong>Status:</strong> ${place.done ? 'Erledigt ✓' : 'Offen (Pflichtort)'}</div>`);
    if (place.timeWindow) lines.push(`<div><strong>Zeitfenster:</strong> ${escapeHtml(place.timeWindow)}</div>`);
    if (place.assignedGroup) lines.push(`<div><strong>Gruppe:</strong> ${escapeHtml(place.assignedGroup)}</div>`);
    if (place.note) lines.push(`<div><strong>Hinweis:</strong> ${escapeHtml(place.note)}</div>`);
    $('place-detail-meta').innerHTML = lines.join('');

    const toggleBtn = $('place-toggle-done-btn');
    if (place.done) {
      toggleBtn.textContent = 'Wieder auf „Offen“ setzen';
      toggleBtn.className = 'btn-secondary btn-lg';
    } else {
      toggleBtn.textContent = 'Als erledigt abhaken ✓';
      toggleBtn.className = 'btn-success btn-lg';
    }
    openSheet('sheet-place-detail');
  }

  function togglePlaceDone(placeId) {
    const place = state.places.get(placeId);
    if (!place) return;
    const doFlip = (newDone) => {
      const updated = { ...place, done: newDone, updatedAt: serverNowIso() };
      state.places.set(placeId, updated);
      enqueueMutation(`place:${placeId}`, 'upsert_special_place', updated);
      renderSpecialMarkers();
      updateHudProgress();
      closeAllSheets();
      showToast(newDone ? `★ „${place.title}“ erledigt ✓` : `★ „${place.title}“ wieder offen`, null, null, 3000);
    };

    if (!place.done) {
      doFlip(true);
    } else {
      openConfirm({
        title: 'Sonderstandort zurücksetzen?',
        body: `Möchtest du „${place.title}“ wirklich wieder auf Offen setzen?`,
        okText: 'Ja, auf Offen setzen',
        onConfirm: () => doFlip(false)
      });
    }
  }

  function deletePlaceWithConfirm(placeId) {
    const place = state.places.get(placeId);
    if (!place) return;
    openConfirm({
      title: 'Sonderstandort löschen?',
      body: `Soll „${place.title}“ wirklich dauerhaft für alle Gruppen gelöscht werden?`,
      okText: 'Ja, löschen',
      onConfirm: () => {
        state.places.delete(placeId);
        enqueueMutation(`place:${placeId}`, 'delete_special_place', { id: placeId, updatedAt: serverNowIso() });
        renderSpecialMarkers();
        updateHudProgress();
        showToast(`„${place.title}“ gelöscht`, null, null, 2500);
      }
    });
  }

  // ---------- Menu / Lists ----------
  function renderAreasList() {
    const { perAreaVisited, totalVisited } = computeProgress();
    const totalPct = state.totalBuildings > 0 ? Math.round((totalVisited / state.totalBuildings) * 100) : 0;
    $('menu-overall-summary').textContent = `Gesamt: ${totalPct} % (${totalVisited} / ${state.totalBuildings})`;

    const items = state.areas.map((f) => {
      const p = f.properties;
      const total = state.areaTotals.get(p.id) || 0;
      const visited = perAreaVisited.get(p.id) || 0;
      const pct = total > 0 ? Math.round((visited / total) * 100) : 0;
      const claim = state.claims.get(p.id);
      return { ...p, total, visited, pct, claim };
    });

    if (state.sortAreasByOpen) {
      items.sort((a, b) => (a.pct - b.pct) || (a.order - b.order));
    } else {
      items.sort((a, b) => a.order - b.order);
    }

    $('areas-list').innerHTML = items.map((a) => `
      <button type="button" class="list-card" data-area-id="${escapeHtml(a.id)}">
        <div class="list-card-top">
          <span class="list-card-title">
            <span class="group-dot" style="background:${escapeHtml(a.color)}"></span>
            ${escapeHtml(a.name)}
          </span>
          <strong>${a.pct} %</strong>
        </div>
        <div class="progress-track"><div class="progress-fill" style="width:${a.pct}%"></div></div>
        <div class="list-card-sub">
          ${a.visited} / ${a.total} Häuser${a.claim && a.claim.groupName ? ` · Aktiv: ${escapeHtml(a.claim.groupName)}` : ''}
        </div>
      </button>
    `).join('');

    $('areas-list').querySelectorAll('[data-area-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-area-id');
        const area = state.areaMap.get(id);
        if (area) {
          closeAllSheets();
          state.map.fitBounds(area.bounds, { padding: { top: 95, bottom: 90, left: 30, right: 30 }, maxZoom: 16.2, duration: 550 });
          setTimeout(() => openAreaSheet(id), 580);
        }
      });
    });
  }

  function renderPlacesList() {
    const filterActive = $('filter-my-places').checked;
    let items = Array.from(state.places.values());
    if (filterActive) {
      items = items.filter((p) => !p.done && (!p.assignedGroup || p.assignedGroup === state.groupName));
    }
    items.sort((a, b) => Number(a.done) - Number(b.done) || a.title.localeCompare(b.title, 'de'));

    if (items.length === 0) {
      $('places-list').innerHTML = '<div class="muted-text" style="padding:12px;">Keine passenden Sonderstandorte.</div>';
      return;
    }

    $('places-list').innerHTML = items.map((p) => {
      const subParts = [p.done ? 'Erledigt ✓' : 'Offen'];
      if (p.timeWindow) subParts.push(p.timeWindow);
      if (p.assignedGroup) subParts.push(p.assignedGroup);
      if (p.note) subParts.push(p.note);
      return `
        <button type="button" class="list-card" data-place-id="${escapeHtml(p.id)}">
          <div class="list-card-top">
            <span class="list-card-title">
              <span>${p.done ? '✅' : '⭐'}</span>
              ${escapeHtml(p.title)}
            </span>
          </div>
          <div class="list-card-sub">${escapeHtml(subParts.join(' · '))}</div>
        </button>
      `;
    }).join('');

    $('places-list').querySelectorAll('[data-place-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-place-id');
        const p = state.places.get(id);
        if (p) {
          closeAllSheets();
          state.map.flyTo({ center: [p.lng, p.lat], zoom: 17, duration: 500 });
          setTimeout(() => openPlaceDetail(id), 520);
        }
      });
    });
  }

  function openMenuTab(tabName) {
    document.querySelectorAll('.tab-btn').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-tab') === tabName);
    });
    ['areas', 'places', 'info'].forEach((t) => {
      $(`tab-${t}`).classList.toggle('hidden', t !== tabName);
    });
    renderAreasList();
    renderPlacesList();
    renderPersonMarkers();
    updateHudProgress();
    openSheet('sheet-menu');
  }

  // ---------- Group Picker ----------
  function openGroupPicker(allowCancel = true) {
    state.pendingGroupSelection = state.groupName || CFG.GROUPS[0].name;
    const grid = $('group-grid');
    grid.innerHTML = CFG.GROUPS.map((g) => `
      <button type="button" class="group-option ${state.pendingGroupSelection === g.name ? 'selected' : ''}" data-gname="${escapeHtml(g.name)}">
        <span class="group-dot" style="background:${escapeHtml(g.color)}"></span>
        <span>${escapeHtml(g.name)}</span>
      </button>
    `).join('');

    const isPredefined = CFG.GROUPS.some((g) => g.name === state.groupName);
    $('custom-group-input').value = (!isPredefined && state.groupName) ? state.groupName : '';
    $('device-note-input').value = state.deviceNote || '';
    $('group-cancel-btn').classList.toggle('hidden', !allowCancel);

    grid.querySelectorAll('.group-option').forEach((btn) => {
      btn.addEventListener('click', () => {
        grid.querySelectorAll('.group-option').forEach((b) => b.classList.remove('selected'));
        btn.classList.add('selected');
        state.pendingGroupSelection = btn.getAttribute('data-gname');
        $('custom-group-input').value = '';
      });
    });

    openSheet('sheet-group');
  }

  function saveGroupPicker() {
    const custom = $('custom-group-input').value.trim();
    const chosen = custom || state.pendingGroupSelection || CFG.GROUPS[0].name;
    state.groupName = chosen;
    state.deviceNote = $('device-note-input').value.trim();
    localStorage.setItem(STORAGE.group, state.groupName);
    localStorage.setItem(STORAGE.note, state.deviceNote);
    updateHudProgress();
    closeAllSheets();
    // Falls GPS aktiv war, sofort unter neuer Gruppe/Stichwort aktualisieren
    if (state.gpsActive && state.lastGpsPos) {
      sendGpsPing(state.lastGpsPos, true);
    }
    showToast(`Aktiv als ${state.groupName}`, null, null, 2500);
  }

  // ---------- GPS Sharing & Wake Lock ----------
  async function requestWakeLock() {
    if (!state.wakeLockEnabled || !('wakeLock' in navigator)) return;
    try {
      if (state.wakeLockSentinel) return;
      state.wakeLockSentinel = await navigator.wakeLock.request('screen');
      state.wakeLockSentinel.addEventListener('release', () => {
        state.wakeLockSentinel = null;
      });
    } catch {
      // Akku-Sparmodus o. ä. blockiert WakeLock -> still ignorieren
    }
  }

  async function releaseWakeLock() {
    try {
      if (state.wakeLockSentinel) {
        await state.wakeLockSentinel.release();
        state.wakeLockSentinel = null;
      }
    } catch {}
  }

  async function sendGpsPing(pos, force = false) {
    if (!pos || !state.groupName) return;
    const now = Date.now();
    if (!force && state.lastSentPos) {
      const elapsed = now - state.lastSentPos.ts;
      const dist = haversineMeters(state.lastSentPos.lat, state.lastSentPos.lng, pos.lat, pos.lng);
      const shouldSend = elapsed >= CFG.GPS_MIN_INTERVAL_MS || (elapsed >= 10000 && dist >= CFG.GPS_MIN_DISTANCE_M);
      if (!shouldSend) return;
    }

    const color = getGroupColor(state.groupName);
    const localRow = {
      d: state.deviceId,
      g: state.groupName,
      n: state.deviceNote || '',
      c: color,
      lat: pos.lat,
      lng: pos.lng,
      acc: pos.accuracy,
      t: serverNowIso()
    };

    // Sofort lokal aktualisieren
    state.locations = state.locations.filter((l) => l.d !== state.deviceId);
    state.locations.push(localRow);
    renderPersonMarkers();
    state.lastSentPos = { lat: pos.lat, lng: pos.lng, ts: now };

    if (state.demoMode || !state.supabase || !state.token) return;

    try {
      await state.supabase.rpc('upsert_location', {
        p_token: state.token,
        p_device_id: state.deviceId,
        p_group_name: state.groupName,
        p_device_label: shortGroupName(state.groupName),
        p_note: state.deviceNote || '',
        p_color: color,
        p_lat: pos.lat,
        p_lng: pos.lng,
        p_accuracy: pos.accuracy
      });
    } catch {
      // Beim nächsten Intervall wird automatisch erneut gesendet
    }
  }

  async function startGpsSharing() {
    if (!state.groupName) {
      openGroupPicker(false);
      return;
    }
    if (!('geolocation' in navigator)) {
      showToast('Dieses Gerät unterstützt kein GPS im Browser.', null, null, 4000);
      return;
    }

    state.gpsActive = true;
    $('btn-gps-toggle').classList.add('active');
    $('gps-btn-label').textContent = 'GPS stoppen';
    $('gps-icon').textContent = '🟢';

    await requestWakeLock();

    state.gpsWatchId = navigator.geolocation.watchPosition(
      (position) => {
        const pos = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          accuracy: position.coords.accuracy,
          ts: Date.now()
        };
        const isFirst = !state.lastGpsPos;
        state.lastGpsPos = pos;
        sendGpsPing(pos, isFirst);
      },
      (err) => {
        let msg = 'GPS-Signal konnte nicht abgerufen werden.';
        if (err.code === 1) msg = 'Standort-Zugriff blockiert – bitte im Browser erlauben.';
        showToast(msg, null, null, 5000);
        if (err.code === 1) stopGpsSharing();
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
    );

    clearInterval(state.gpsHeartbeatTimer);
    state.gpsHeartbeatTimer = setInterval(() => {
      if (state.gpsActive && state.lastGpsPos) {
        sendGpsPing(state.lastGpsPos, true);
      }
    }, CFG.GPS_HEARTBEAT_MS);

    showToast('Standort wird geteilt – App bitte offen lassen.', null, null, 4000);
  }

  async function stopGpsSharing() {
    state.gpsActive = false;
    $('btn-gps-toggle').classList.remove('active');
    $('gps-btn-label').textContent = 'GPS teilen';
    $('gps-icon').textContent = '📡';

    if (state.gpsWatchId !== null) {
      navigator.geolocation.clearWatch(state.gpsWatchId);
      state.gpsWatchId = null;
    }
    clearInterval(state.gpsHeartbeatTimer);
    state.gpsHeartbeatTimer = null;
    await releaseWakeLock();

    state.locations = state.locations.filter((l) => l.d !== state.deviceId);
    renderPersonMarkers();

    if (!state.demoMode && state.supabase && state.token) {
      try {
        await state.supabase.rpc('stop_location', {
          p_token: state.token,
          p_device_id: state.deviceId
        });
      } catch {}
    }
    showToast('Standort-Freigabe beendet.', null, null, 2500);
  }

  function centerOnMe() {
    if (state.lastGpsPos) {
      state.map.flyTo({ center: [state.lastGpsPos.lng, state.lastGpsPos.lat], zoom: Math.max(state.map.getZoom(), 16.8), duration: 550 });
      return;
    }
    if (!('geolocation' in navigator)) {
      showToast('Kein GPS verfügbar.', null, null, 3000);
      return;
    }
    showToast('Ermittle Position…', null, null, 2000);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        state.lastGpsPos = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, ts: Date.now() };
        state.map.flyTo({ center: [p.coords.longitude, p.coords.latitude], zoom: 16.8, duration: 550 });
      },
      () => showToast('Position konnte nicht bestimmt werden (Berechtigung prüfen).', null, null, 4000),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  // ---------- Cloud Sync & Offline Queue ----------
  async function flushQueue() {
    if (state.demoMode || state.flushing || state.queue.length === 0 || !state.supabase || !state.token) return;
    if (!navigator.onLine) {
      state.statusMode = 'offline';
      updateSyncPill();
      return;
    }

    state.flushing = true;
    const remaining = [];
    let hadNetworkError = false;

    for (const item of state.queue) {
      if (hadNetworkError) {
        remaining.push(item);
        continue;
      }
      try {
        let error = null;
        if (item.type === 'set_house_status') {
          ({ error } = await state.supabase.rpc('set_house_status', {
            p_token: state.token,
            p_house_id: item.payload.houseId,
            p_visited: item.payload.visited,
            p_group_name: item.payload.groupName,
            p_updated_at: item.payload.updatedAt
          }));
        } else if (item.type === 'claim_area') {
          ({ error } = await state.supabase.rpc('claim_area', {
            p_token: state.token,
            p_area_id: item.payload.areaId,
            p_group_name: item.payload.groupName,
            p_color: item.payload.color
          }));
        } else if (item.type === 'upsert_special_place') {
          ({ error } = await state.supabase.rpc('upsert_special_place', {
            p_token: state.token,
            p_id: item.payload.id,
            p_title: item.payload.title,
            p_note: item.payload.note,
            p_time_window: item.payload.timeWindow,
            p_assigned_group: item.payload.assignedGroup,
            p_lat: item.payload.lat,
            p_lng: item.payload.lng,
            p_done: item.payload.done,
            p_updated_at: item.payload.updatedAt
          }));
        } else if (item.type === 'delete_special_place') {
          ({ error } = await state.supabase.rpc('delete_special_place', {
            p_token: state.token,
            p_id: item.payload.id
          }));
        }

        if (error) {
          if (error.code === '28000' || String(error.message).toLowerCase().includes('unauthorized')) {
            state.statusMode = 'error';
            state.statusDetail = 'Token ungültig';
            remaining.push(item);
            hadNetworkError = true;
          } else {
            remaining.push(item);
            hadNetworkError = true;
          }
        }
      } catch {
        remaining.push(item);
        hadNetworkError = true;
      }
    }

    state.queue = remaining;
    state.flushing = false;
    saveQueue();

    if (hadNetworkError) {
      state.statusMode = 'offline';
    } else {
      state.statusMode = 'live';
      syncAllBuildingFeatureStates();
    }
    updateSyncPill();
  }

  function overlayPendingQueue() {
    state.queue.forEach((item) => {
      if (item.type === 'set_house_status') {
        const cur = state.houseStatus.get(item.payload.houseId);
        if (!cur || Date.parse(item.payload.updatedAt) >= Date.parse(cur.updatedAt || 0)) {
          state.houseStatus.set(item.payload.houseId, {
            visited: item.payload.visited,
            groupName: item.payload.groupName,
            updatedAt: item.payload.updatedAt
          });
        }
      } else if (item.type === 'claim_area') {
        if (!item.payload.groupName) state.claims.delete(item.payload.areaId);
        else state.claims.set(item.payload.areaId, {
          groupName: item.payload.groupName,
          color: item.payload.color,
          updatedAt: item.payload.updatedAt
        });
      } else if (item.type === 'upsert_special_place') {
        const cur = state.places.get(item.payload.id);
        if (!cur || Date.parse(item.payload.updatedAt) >= Date.parse(cur.updatedAt || 0)) {
          state.places.set(item.payload.id, { ...item.payload });
        }
      } else if (item.type === 'delete_special_place') {
        state.places.delete(item.payload.id);
      }
    });
  }

  async function pullSnapshot() {
    if (state.demoMode || state.syncing || !state.supabase || !state.token) return;
    if (!navigator.onLine) {
      state.statusMode = 'offline';
      updateSyncPill();
      return;
    }

    state.syncing = true;
    try {
      await flushQueue();
      const { data, error } = await state.supabase.rpc('get_snapshot', { p_token: state.token });
      if (error) {
        if (error.code === '28000' || String(error.message).toLowerCase().includes('unauthorized')) {
          state.statusMode = 'error';
          state.statusDetail = 'Token ungültig';
        } else {
          state.statusMode = 'offline';
        }
        state.syncing = false;
        updateSyncPill();
        return;
      }

      if (data && data.server_time) {
        state.serverOffsetMs = Date.parse(data.server_time) - Date.now();
      }

      // Häuser-Status übernehmen
      const nextHouses = new Map();
      (data.houses || []).forEach((h) => {
        nextHouses.set(h.id, { visited: Boolean(h.v), groupName: h.g || '', updatedAt: h.t });
      });
      state.houseStatus = nextHouses;

      // Gebiets-Übernahmen
      const nextClaims = new Map();
      (data.claims || []).forEach((c) => {
        nextClaims.set(c.a, { groupName: c.g, color: c.c, updatedAt: c.t });
      });
      state.claims = nextClaims;

      // Sonderstandorte
      const nextPlaces = new Map();
      (data.places || []).forEach((p) => {
        nextPlaces.set(p.id, {
          id: p.id,
          title: p.title,
          note: p.note || '',
          timeWindow: p.tw || '',
          assignedGroup: p.ag || '',
          lat: p.lat,
          lng: p.lng,
          done: Boolean(p.done),
          updatedAt: p.t
        });
      });
      state.places = nextPlaces;

      // Live-Standorte
      state.locations = Array.isArray(data.locations) ? data.locations : [];

      // Ausstehende Offline-Änderungen wieder darüberlegen
      overlayPendingQueue();

      state.lastSyncAt = Date.now() + state.serverOffsetMs;
      state.statusMode = 'live';
      updateAllVisuals();
    } catch {
      state.statusMode = 'offline';
      updateSyncPill();
    } finally {
      state.syncing = false;
    }
  }

  function startSyncLoop() {
    clearInterval(state.syncTimer);
    state.syncTimer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        pullSnapshot();
      }
      updateSyncPill();
    }, CFG.SYNC_INTERVAL_MS);

    // Frischen "vor X s" Zähler sanft aktualisieren
    setInterval(() => {
      if (document.visibilityState === 'visible') {
        updateSyncPill();
      }
    }, 5000);
  }

  // ---------- Event Binding ----------
  function bindEvents() {
    $('modal-backdrop').addEventListener('click', () => {
      // Gruppen-Picker beim allerersten Start nicht versehentlich ohne Auswahl schließen
      if (!$('sheet-group').classList.contains('hidden') && !state.groupName) return;
      closeAllSheets();
    });

    $('btn-open-menu').addEventListener('click', () => openMenuTab('areas'));
    $('btn-open-places').addEventListener('click', () => openMenuTab('places'));
    $('btn-group-chip').addEventListener('click', () => openGroupPicker(true));
    $('menu-close-btn').addEventListener('click', closeAllSheets);
    $('area-close-btn').addEventListener('click', closeAllSheets);
    $('place-detail-close-btn').addEventListener('click', closeAllSheets);
    $('place-form-close-btn').addEventListener('click', closeAllSheets);
    $('pf-cancel-btn').addEventListener('click', closeAllSheets);
    $('group-cancel-btn').addEventListener('click', closeAllSheets);
    $('group-save-btn').addEventListener('click', saveGroupPicker);

    $('area-zoom-btn').addEventListener('click', () => {
      const area = state.areaMap.get(state.selectedAreaId);
      closeAllSheets();
      if (area) {
        state.map.fitBounds(area.bounds, {
          padding: { top: 90, bottom: 90, left: 20, right: 20 },
          duration: 600
        });
        // Sicherstellen, dass wir nah genug zum Abhaken sind
        setTimeout(() => {
          if (state.map.getZoom() < CFG.BUILDING_MIN_ZOOM + 0.5) {
            state.map.flyTo({ center: state.map.getCenter(), zoom: 16.5, duration: 400 });
          }
        }, 620);
      }
    });
    $('area-claim-btn').addEventListener('click', () => {
      if (state.selectedAreaId) toggleAreaClaim(state.selectedAreaId);
    });

    $('confirm-cancel-btn').addEventListener('click', () => {
      state.pendingConfirmAction = null;
      closeAllSheets();
    });
    $('confirm-ok-btn').addEventListener('click', () => {
      const fn = state.pendingConfirmAction;
      state.pendingConfirmAction = null;
      closeAllSheets();
      if (typeof fn === 'function') fn();
    });

    $('toast-action').addEventListener('click', () => {
      if (typeof state.toastActionFn === 'function') state.toastActionFn();
    });

    $('btn-gps-toggle').addEventListener('click', () => {
      if (state.gpsActive) stopGpsSharing();
      else startGpsSharing();
    });
    $('btn-center-me').addEventListener('click', centerOnMe);
    $('btn-add-place').addEventListener('click', startPlacePicker);
    $('btn-menu-add-place').addEventListener('click', startPlacePicker);

    $('picker-cancel-btn').addEventListener('click', stopPlacePicker);
    $('picker-confirm-btn').addEventListener('click', () => {
      const c = state.map.getCenter();
      stopPlacePicker();
      openPlaceForm(null, { lat: c.lat, lng: c.lng });
    });
    $('picker-search-btn').addEventListener('click', searchGerlingenAddress);
    $('picker-search-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        searchGerlingenAddress();
      }
    });

    $('place-form').addEventListener('submit', savePlaceForm);
    $('place-toggle-done-btn').addEventListener('click', () => {
      if (state.selectedPlaceId) togglePlaceDone(state.selectedPlaceId);
    });
    $('place-edit-btn').addEventListener('click', () => {
      const p = state.places.get(state.selectedPlaceId);
      if (p) openPlaceForm(p, null);
    });
    $('place-delete-btn').addEventListener('click', () => {
      if (state.selectedPlaceId) deletePlaceWithConfirm(state.selectedPlaceId);
    });

    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => openMenuTab(btn.getAttribute('data-tab')));
    });

    $('btn-sort-areas').addEventListener('click', () => {
      state.sortAreasByOpen = !state.sortAreasByOpen;
      $('btn-sort-areas').textContent = state.sortAreasByOpen ? 'Sort: Offen %' : 'Sort: Nr.';
      renderAreasList();
    });

    $('filter-my-places').addEventListener('change', renderPlacesList);

    $('toggle-wakelock').addEventListener('change', async (e) => {
      state.wakeLockEnabled = e.target.checked;
      localStorage.setItem(STORAGE.wakeLock, state.wakeLockEnabled ? '1' : '0');
      if (state.gpsActive) {
        if (state.wakeLockEnabled) await requestWakeLock();
        else await releaseWakeLock();
      }
    });

    $('btn-change-group').addEventListener('click', () => openGroupPicker(true));
    $('btn-force-sync').addEventListener('click', async () => {
      closeAllSheets();
      showToast('Synchronisiere…', null, null, 1500);
      await pullSnapshot();
    });
    $('sync-pill').addEventListener('click', () => {
      if (!state.demoMode) pullSnapshot();
    });
    $('btn-fit-gerlingen').addEventListener('click', () => {
      closeAllSheets();
      fitGerlingenBounds(true);
    });
    $('btn-clear-local').addEventListener('click', () => {
      openConfirm({
        title: 'Zugang lokal entfernen?',
        body: 'Danach musst du den Einladungslink der Leitung erneut öffnen.',
        okText: 'Entfernen',
        onConfirm: async () => {
          if (state.gpsActive) await stopGpsSharing();
          localStorage.removeItem(STORAGE.token);
          window.location.hash = '';
          window.location.reload();
        }
      });
    });

    window.addEventListener('online', () => {
      showToast('Wieder online – synchronisiere…', null, null, 2500);
      pullSnapshot();
    });
    window.addEventListener('offline', () => {
      state.statusMode = 'offline';
      updateSyncPill();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        if (state.gpsActive) requestWakeLock();
        pullSnapshot();
      }
    });

    // Token-Formular
    $('token-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const val = $('token-input').value.trim();
      if (!val) return;
      $('token-submit-btn').disabled = true;
      $('token-error').classList.add('hidden');
      const res = await verifyToken(val);
      $('token-submit-btn').disabled = false;
      if (res.ok) {
        state.token = val;
        localStorage.setItem(STORAGE.token, val);
        window.history.replaceState(null, '', `${window.location.pathname}#token=${encodeURIComponent(val)}`);
        $('screen-token').classList.add('hidden');
        await finishStart();
      } else if (res.reason === 'invalid') {
        $('token-error').textContent = 'Dieser Zugangscode stimmt leider nicht.';
        $('token-error').classList.remove('hidden');
      } else {
        $('token-error').textContent = 'Keine Verbindung zur Datenbank. Bitte Internet prüfen.';
        $('token-error').classList.remove('hidden');
      }
    });

    $('btn-preview-mode').addEventListener('click', async () => {
      state.demoMode = true;
      $('screen-token').classList.add('hidden');
      loadDemoState();
      await finishStart();
    });
  }

  async function finishStart() {
    updateAllVisuals();
    if (!state.demoMode) {
      await pullSnapshot();
      startSyncLoop();
    }
    if (!state.groupName) {
      openGroupPicker(false);
    }
  }

  async function boot() {
    initDeviceAndPrefs();
    bindEvents();

    // Service Worker registrieren (PWA + Offline-Cache)
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    // Lokale GeoJSON-Dateien & Karte starten
    await loadLocalData();
    await initMap();

    // Supabase konfigurieren?
    if (!isConfigured() || !window.supabase) {
      showTokenGate(
        'Die Datenbank (config.js) ist noch nicht eingetragen. Du kannst die Karte und Gebiete aber schon lokal testen!',
        false,
        true
      );
      return;
    }

    state.supabase = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    const urlToken = extractTokenFromUrl();
    const savedToken = localStorage.getItem(STORAGE.token);
    const candidate = urlToken || savedToken;

    if (!candidate) {
      showTokenGate('Bitte öffne den Einladungslink der Leitung oder gib den Zugangscode ein.', false, false);
      return;
    }

    const check = await verifyToken(candidate);
    if (check.ok) {
      state.token = candidate;
      localStorage.setItem(STORAGE.token, candidate);
      if (urlToken) {
        window.history.replaceState(null, '', `${window.location.pathname}#token=${encodeURIComponent(candidate)}`);
      }
      await finishStart();
    } else if (check.reason === 'network' && savedToken && candidate === savedToken) {
      // Im Funkloch mit bereits gespeichertem Token trotzdem starten!
      state.token = savedToken;
      state.statusMode = 'offline';
      await finishStart();
      showToast('Offline gestartet – synchronisiere sobald Netz da ist.', null, null, 4000);
    } else {
      localStorage.removeItem(STORAGE.token);
      showTokenGate(
        'Der gespeicherte Zugangscode ist nicht gültig. Bitte öffne den aktuellen Einladungslink.',
        'Zugangscode abgelehnt.',
        false
      );
    }
  }

  boot();
})();
