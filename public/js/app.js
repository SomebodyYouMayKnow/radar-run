// radar-run — Google-Maps-style front end for a phone

const map = L.map('map', { zoomControl: false }).setView([37.55, -122.27], 12);
L.control.zoom({ position: 'bottomleft' }).addTo(map);
window.map = map; // debug handle

// ---------------------------------------------------------------- state
const state = {
  layers: {
    flock:      { on: false, label: '📷 Flock',        title: 'Flock cameras' },
    police:     { on: false, label: '🚓 Police',       title: 'Stations & speed cameras' },
    redlight:   { on: false, label: '🔴 Red lights',   title: 'Red light cameras' },
    wazeAlerts: { on: false, label: '⚠️ Waze alerts',  title: 'Waze alerts' },
    wazeJams:   { on: false, label: '🚗 Waze jams',    title: 'Waze jams & incidents' },
    traffic:    { on: false, label: '🌊 Traffic',      title: 'TomTom live traffic' },
  },
  routing: { avoidFlock: false, avoidCameras: false, avoidTraffic: false },
  route: null,        // { line, info }
  tomtomKey: false,
  wazeOk: null,       // null unknown, true/false after check
  searchSource: null,
};

const PIN = { iconSize: [30, 30], iconAnchor: [15, 15], popupAnchor: [0, -16], className: 'pin' };
const ICONS = {
  flock:      L.divIcon({ ...PIN, className: 'pin pin-flock',      html: '📷' }),
  station:    L.divIcon({ ...PIN, className: 'pin pin-station',    html: '🚓' }),
  speed:      L.divIcon({ ...PIN, className: 'pin pin-speed',      html: '📹' }),
  redlight:   L.divIcon({ ...PIN, className: 'pin pin-redlight',   html: '🔴' }),
  alert:      L.divIcon({ ...PIN, className: 'pin pin-alert',      html: '⚠️' }),
  jam:        L.divIcon({ ...PIN, className: 'pin pin-jam',        html: '🚗' }),
  start:      L.divIcon({ ...PIN, className: 'pin pin-start',      html: '🟢' }),
  mymap:      L.divIcon({ ...PIN, className: 'pin pin-mymap',      html: '📍' }),
  end:        L.divIcon({ ...PIN, className: 'pin pin-end',        html: '🏁' }),
};

// ------------------------------------------------------------- basemaps
const BASEMAPS = {
  topo: {
    label: 'Topo',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
    attribution: '&copy; Esri',
  },
  osm: {
    label: 'Streets',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap',
    maxZoom: 19,
  },
  satellite: {
    label: 'Satellite',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: '&copy; Esri World Imagery',
    maxZoom: 19,
  },
  google: {
    label: 'Google',
    url: 'https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
    attribution: '&copy; Google',
    maxZoom: 20,
  },
  apple: {
    label: 'Apple',
    url: '/api/tiles/apple/{z}/{x}/{y}.jpg',
    attribution: '&copy; Apple Maps (via proxy)',
    maxZoom: 19,
  },
  dark: {
    label: 'Dark',
    url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
    attribution: '&copy; CARTO',
    maxZoom: 19,
  },
};

let baseLayer = null;
function setBasemap(key) {
  const bm = BASEMAPS[key] || BASEMAPS.topo;
  if (baseLayer) map.removeLayer(baseLayer);
  baseLayer = L.tileLayer(bm.url, {
    attribution: bm.attribution,
    maxZoom: bm.maxZoom || 19,
    crossOrigin: true,
  }).addTo(map);
  document.getElementById('basemap-name').textContent = bm.label;
  // keep traffic overlay on top of basemap
  if (state.layers.traffic.on) trafficLayer().bringToFront();
}
setBasemap('topo');

// ----------------------------------------------------------- search bar
const searchInput  = document.getElementById('search-input');
const searchList   = document.getElementById('search-results');
let searchTimer = null;

searchInput.addEventListener('input', () => {
  clearTimeout(searchTimer);
  const q = searchInput.value.trim();
  if (q.length < 2) { searchList.classList.add('hidden'); return; }
  searchTimer = setTimeout(() => doSearch(q), 350);
});
searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { clearTimeout(searchTimer); doSearch(searchInput.value.trim()); }
});

async function doSearch(q) {
  try {
    const r = await fetch('/api/search?q=' + encodeURIComponent(q));
    const items = await r.json();
    searchList.innerHTML = '';
    if (!items.length) {
      searchList.innerHTML = '<li class="no-hit">No results</li>';
    } else {
      state.searchSource = items[0].source;
      for (const it of items) {
        const li = document.createElement('li');
        li.innerHTML = `<div class="res-name">${esc(it.name)}</div><div class="res-detail">${esc(it.detail || '')}</div>`;
        li.addEventListener('click', () => {
          searchInput.value = it.name;
          searchList.classList.add('hidden');
          map.setView([it.lat, it.lon], 15);
          L.marker([it.lat, it.lon], { icon: ICONS.end }).addTo(map)
            .bindPopup(`<b>${esc(it.name)}</b><br>${esc(it.detail || '')}`)
            .openPopup();
        });
        searchList.appendChild(li);
      }
    }
    searchList.classList.remove('hidden');
  } catch { /* offline */ }
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('#search-wrap')) searchList.classList.add('hidden');
});

// ------------------------------------------------------------- routing
const routeInfo = document.getElementById('route-info');
let routeEndpoints = [];   // clicked waypoints for routing

async function runRouting() {
  if (routeEndpoints.length < 2) return;
  const [a, b] = [routeEndpoints[0], routeEndpoints[routeEndpoints.length - 1]];
  routeInfo.classList.remove('hidden');
  routeInfo.innerHTML = '<span class="spin">Routing…</span>';
  try {
    const q = new URLSearchParams({
      coords: `${a.join(',')};${b.join(',')}`,
      avoid: (state.routing.avoidFlock || state.routing.avoidCameras)
        ? [state.routing.avoidFlock && 'flock', state.routing.avoidCameras && 'cameras'].filter(Boolean).join(',')
        : '',
    });
    if (state.routing.avoidTraffic && state.tomtomKey) q.set('traffic', '1');
    const r = await fetch('/api/route?' + q);
    const j = await r.json();
    if (!j.geometry) throw new Error('no route');

    if (state.route) { map.removeLayer(state.route.line); state.route.line = null; }
    const coords = (j.geometry.coordinates || []).map(([lon, lat]) => [lat, lon]);
    const line = L.polyline(coords, {
      color: '#4aa8ff', weight: 5, opacity: 0.9,
    }).addTo(map);
    state.route = { line, info: j };
    map.fitBounds(line.getBounds(), { padding: [30, 30] });

    const mins = Math.round(j.duration / 60);
    const km = (j.distance / 1000).toFixed(1);
    const avoidNote = [];
    if (j.flockAvoided) avoidNote.push(`📷 ${j.counts?.flock ?? '?'} flocks avoided`);
    if (j.camerasAvoided) avoidNote.push(`📹 ${j.counts?.cameras ?? '?'} cameras avoided`);
    routeInfo.innerHTML =
      `<b>${km} km · ${mins} min</b>` +
      (j.picked > 0 ? ` <span class="alt-tag">alt #${j.picked + 1} picked</span>` : '') +
      (avoidNote.length ? `<br>${avoidNote.join(' · ')}` : '');
  } catch (e) {
    routeInfo.innerHTML = '<span class="err">Routing failed — try again</span>';
  }
}

map.on('contextmenu', (e) => {        // long-press = set route start/end
  if (routeEndpoints.length >= 2) routeEndpoints = [];
  routeEndpoints.push([e.latlng.lat, e.latlng.lng]);
  if (routeEndpoints.length === 1) {
    L.marker(e.latlng, { icon: ICONS.start }).addTo(map).bindPopup('Route start').openPopup();
    routeInfo.classList.remove('hidden');
    routeInfo.innerHTML = 'Tap another spot for the destination…';
  } else {
    L.marker(e.latlng, { icon: ICONS.end }).addTo(map)
      .bindPopup('Destination — routing…').openPopup();
    runRouting();
  }
});

// ----------------------------------------------------------- layer data
const layerGroups = {};
const popups = {};   // per-source latest-fetch for popups

async function loadLayer(key) {
  const g = layerGroups[key];
  if (!g) return;
  const bbox = map.getBounds();
  const q = new URLSearchParams({
    top: bbox.getNorth(), bottom: bbox.getSouth(),
    left: bbox.getWest(), right: bbox.getEast(),
  });

  if (key === 'flock') {
    q.set('limit', 2000);
    const j = await (await fetch('/api/flock?' + q)).json();
    popups.flock = {};
    for (const c of j.cameras) popups.flock[c.id] = c;
    const items = j.cameras.map((c) => {
      const m = L.marker([c.lat, c.lon], { icon: ICONS.flock });
      m.bindPopup(() => flockPopup(c));
      return m;
    });
    g.clearLayers();
    items.forEach((m) => g.addLayer(m));
  }

  if (key === 'police' || key === 'redlight') {
    const arr = await (await fetch('/api/police?' + q)).json();
    const kinds = key === 'redlight'
      ? ['red_light']
      : ['station', 'speed_camera'];
    const icons = { station: ICONS.station, speed_camera: ICONS.speed, red_light: ICONS.redlight };
    const items = arr
      .filter((p) => kinds.includes(p.kind))
      .map((p) => {
        const m = L.marker([p.lat, p.lon], { icon: icons[p.kind] || ICONS.speed });
        m.bindPopup(() => policePopup(p));
        return m;
      });
    g.clearLayers();
    items.forEach((m) => g.addLayer(m));
  }

  if (key === 'wazeAlerts' || key === 'wazeJams') {
    const j = await (await fetch('/api/waze?' + q)).json();
    if (j.error) { state.wazeOk = false; g.clearLayers(); return; }
    state.wazeOk = true;
    const feats = (j.features || []).filter((f) => {
      if (key === 'wazeJams') return f.properties?.alertType === 'JAM' || f.properties?.alertType === 'ROAD_CLOSED' || f.properties?.alertType === 'MAJOR_ROAD_CLOSE';
      return f.properties?.alertType !== 'JAM' && f.properties?.alertType !== 'ROAD_CLOSED' && f.properties?.alertType !== 'MAJOR_ROAD_CLOSE';
    });
    const items = feats.map((f) => {
      const [lon, lat] = f.geometry?.coordinates || [0, 0];
      const m = L.marker([lat, lon], { icon: key === 'wazeJams' ? ICONS.jam : ICONS.alert });
      m.bindPopup(() => wazePopup(f));
      return m;
    });
    g.clearLayers();
    items.forEach((m) => g.addLayer(m));
  }
}

function flockPopup(c) {
  const first = c.first ? new Date(c.first).toLocaleDateString() : '?';
  const last  = c.last  ? new Date(c.last).toLocaleDateString()  : '?';
  const conf  = c.confidence != null ? `${c.confidence}` : '—';
  const place = [c.city, c.region, c.country].filter(Boolean).join(', ');
  return `<b>Flock safety camera</b><br>` +
    (c.road ? `${esc(c.road)}<br>` : '') +
    (place ? `${esc(place)}<br>` : '') +
    `First seen: ${first} · Last seen: ${last}<br>` +
    `Confidence: ${esc(conf)}` +
    (c.netid ? `<br><span style="opacity:.6">Net: ${esc(c.netid)}</span>` : '');
}

function policePopup(p) {
  const kindName = { station: 'Police station', speed_camera: 'Speed camera', red_light: 'Red light camera' }[p.kind] || p.kind;
  const unit = p.unit === 'mph' ? ' mph' : p.unit === 'kmh' ? ' km/h' : '';
  return `<b>${esc(p.name || kindName)}</b><br>${kindName}` +
    (p.maxspeed ? `<br>Max speed: ${esc(p.maxspeed)}${unit}` : '');
}

function wazePopup(f) {
  const p = f.properties || {};
  const type = (p.alertType || 'alert').replace(/_/g, ' ');
  const street = (p.street || '').split('\n')[0];
  return `<b>${esc(type)}</b>` +
    (street ? `<br>${esc(street)}` : '') +
    (p.reportDescription ? `<br>${esc(p.reportDescription)}` : '');
}

// ----------------------------------------------------------- traffic
let ttTileLayer = null;
function trafficLayer() {
  if (!ttTileLayer && state.tomtomKey) {
    // Flow tiles color every road by congestion (Google-Maps style);
    // incident tiles only paint where something is happening.
    ttTileLayer = L.tileLayer('/api/tiles/tomtom/flow-relative/{z}/{x}/{y}.png', {
      opacity: 0.8, maxZoom: 22, minZoom: 5,
      attribution: '&copy; TomTom Traffic',
    });
  }
  return ttTileLayer;
}
async function loadTomtomIncidents() {
  if (!state.tomtomKey) return;
  const g = layerGroups.trafficPts;
  const bbox = map.getBounds();
  const q = new URLSearchParams({
    top: bbox.getNorth(), bottom: bbox.getSouth(),
    left: bbox.getWest(), right: bbox.getEast(),
  });
  try {
    const j = await (await fetch('/api/tomtom/incidents?' + q)).json();
    if (!j.key) return;
    const items = (j.incidents || []).map((i) => {
      const m = L.polyline(i.points, {
        color: i.severity === 'high' ? '#ff5544' : i.severity === 'moderate' ? '#ffaa33' : '#ffdd55',
        weight: 4, opacity: 0.8,
      });
      m.bindPopup(() => `<b>${esc(i.category)}</b> · ${esc(i.severity)}<br>${esc(i.desc || '')}` +
        (i.length ? `<br>Length: ${i.length} m` : ''));
      return m;
    });
    g.clearLayers();
    items.forEach((m) => g.addLayer(m));
  } catch { /* ignore */ }
}

// ------------------------------------------------------ layer bar / UI
const layerBar = document.getElementById('layer-bar');
for (const [key, cfg] of Object.entries(state.layers)) {
  const b = document.createElement('button');
  b.className = 'layer-btn';
  b.textContent = cfg.label;
  b.title = cfg.title;
  b.addEventListener('click', () => toggleLayer(key, b));
  b._key = key;
  layerBar.appendChild(b);
}
for (const key of Object.keys(state.layers)) {
  layerGroups[key] = L.layerGroup().addTo(map);
}
layerGroups.trafficPts = L.layerGroup().addTo(map);   // TomTom incident polylines

function toggleLayer(key, btn) {
  const cfg = state.layers[key];
  cfg.on = !cfg.on;
  btn.classList.toggle('active', cfg.on);
  if (cfg.on) {
    if (key === 'traffic') {
      if (state.tomtomKey) { trafficLayer().addTo(map); loadTomtomIncidents(); }
      else openSettings();
    } else if ((key === 'wazeAlerts' || key === 'wazeJams') && state.wazeOk === false) {
      loadLayer(key);
    } else {
      loadLayer(key);
    }
  } else {
    map.removeLayer(layerGroups[key]);
    if (key === 'traffic') {
      if (ttTileLayer) map.removeLayer(ttTileLayer);
      map.removeLayer(layerGroups.trafficPts);
      layerGroups.trafficPts.addTo(map);   // reset for next enable
    }
  }
}

// ----------------------------------------------------------- settings
const settingsEl = document.getElementById('settings');
const btnSettings = document.getElementById('btn-settings');
btnSettings.addEventListener('click', () => settingsEl.classList.toggle('hidden'));
document.getElementById('settings-close').addEventListener('click', () => settingsEl.classList.add('hidden'));
function openSettings() { settingsEl.classList.remove('hidden'); }
document.getElementById('basemap-pill').addEventListener('click', openSettings);

// basemap picker
const basemapSel = document.getElementById('basemap-select');
for (const [key, bm] of Object.entries(BASEMAPS)) {
  const o = document.createElement('option');
  o.value = key; o.textContent = bm.label;
  basemapSel.appendChild(o);
}
basemapSel.addEventListener('change', () => setBasemap(basemapSel.value));

// routing options
document.getElementById('avoid-flock').addEventListener('change', (e) => {
  state.routing.avoidFlock = e.target.checked;
  if (state.route) runRouting();
});
document.getElementById('avoid-cameras').addEventListener('change', (e) => {
  state.routing.avoidCameras = e.target.checked;
  if (state.route) runRouting();
});
document.getElementById('avoid-traffic').addEventListener('change', (e) => {
  state.routing.avoidTraffic = e.target.checked;
  if (state.route) runRouting();
});

// TomTom key
const ttKeyInput = document.getElementById('tt-key');
const ttKeyStatus = document.getElementById('tt-key-status');
document.getElementById('tt-key-save').addEventListener('click', async () => {
  const key = ttKeyInput.value.trim();
  if (!key) return;
  const r = await fetch('/api/tomtom/key', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key }),
  });
  const j = await r.json();
  ttKeyStatus.textContent = j.ok ? 'saved ✓' : 'error';
  state.tomtomKey = !!j.ok;
  if (state.layers.traffic.on && state.tomtomKey) {
    trafficLayer().addTo(map);
    loadTomtomIncidents();
  }
});
fetch('/api/tomtom/key').then((r) => r.json()).then((j) => {
  state.tomtomKey = !!j.key;
  ttKeyInput.placeholder = j.key ? '••••••••' + j.key.slice(-4) : 'TomTom API key';
  ttKeyStatus.textContent = j.key ? '✓ set' : 'not set';
});

// check sources
const checkOut = document.getElementById('check-sources-out');
document.getElementById('btn-check-sources').addEventListener('click', async () => {
  checkOut.innerHTML = '<span class="spin">Checking…</span>';
  const results = [];
  const tests = [
    ['Photon search', () => fetch('/api/search?q=London').then((r) => r.json()).then((j) => j.length > 0)],
    ['TomTom traffic', () => fetch('/api/tomtom/incidents?top=51.6&bottom=51.4&left=-0.2&right=0').then((r) => r.json()).then((j) => j.key)],
    ['Waze alerts', () => {
      const b = map.getBounds();
      const p = new URLSearchParams({ top: b.getNorth(), bottom: b.getSouth(), left: b.getWest(), right: b.getEast() });
      return fetch('/api/waze?' + p).then((r) => r.json()).then((j) => !j.error);
    }],
    ['Flock cameras', () => fetch('/api/flock?top=51.6&bottom=51.4&left=-0.2&right=0&limit=5').then((r) => r.json()).then((j) => j.count > 0)],
    ['Overpass police', () => fetch('/api/police?top=51.6&bottom=51.4&left=-0.2&right=0').then((r) => r.json()).then((j) => Array.isArray(j))],
    ['OSRM routing', () => fetch('/api/route?coords=51.5,-0.15;51.55,-0.05').then((r) => r.json()).then((j) => !!j.geometry)],
  ];
  for (const [name, fn] of tests) {
    let ok = false;
    try { ok = await fn(); } catch { ok = false; }
    results.push(`<div class="chk ${ok ? 'ok' : 'bad'}">${name}</div>`);
    checkOut.innerHTML = results.join('');
  }
  state.wazeOk = results[2].includes('ok');
});

// ------------------------------------------------------------- My Maps
const mymapsSheet = document.getElementById('mymaps');
const mymapsList = document.getElementById('mymaps-list');
const mymapsDetail = document.getElementById('mymaps-detail');
const mymapsCurrent = document.getElementById('mymaps-current');
const mymapsPins = document.getElementById('mymaps-pins');
const mymapsPinBtn = document.getElementById('mymaps-pin');
const mymapsDelBtn = document.getElementById('mymaps-del');

let mymapsData = { seq: 1, maps: [] };   // server truth
let mymapsActive = null;                  // id of the open map
let mymapsLayer = L.layerGroup().addTo(map);

async function mymapsRefresh() {
  mymapsData = await (await fetch('/api/mymaps')).json();
  renderMymapsList();
  if (mymapsActive != null && mymapsData.maps.some((m) => m.id === mymapsActive)) {
    renderMymapsDetail(mymapsData.maps.find((m) => m.id === mymapsActive));
  } else if (mymapsActive != null) {
    closeMymapsDetail();
  }
}

function renderMymapsList() {
  mymapsList.innerHTML = '';
  if (!mymapsData.maps.length) {
    const li = document.createElement('li');
    li.className = 'mymaps-empty';
    li.textContent = 'No maps yet — name one above and tap Add.';
    mymapsList.appendChild(li);
  }
  for (const m of mymapsData.maps) {
    const li = document.createElement('li');
    li.className = 'mymaps-item' + (m.id === mymapsActive ? ' active' : '');
    const label = document.createElement('span');
    label.className = 'mymaps-item-label';
    label.textContent = m.name;
    const count = document.createElement('span');
    count.className = 'mymaps-item-count';
    count.textContent = m.pins.length + (m.pins.length === 1 ? ' pin' : ' pins');
    label.addEventListener('click', () => openMymapsDetail(m.id));
    li.append(label, count);
    mymapsList.appendChild(li);
  }
}

function renderMymapsDetail(m) {
  mymapsDetail.classList.remove('hidden');
  mymapsCurrent.textContent = m.name;
  mymapsPins.innerHTML = '';
  if (!m.pins.length) {
    const li = document.createElement('li');
    li.className = 'mymaps-empty';
    li.textContent = 'Move the map somewhere and tap “Pin here”.';
    mymapsPins.appendChild(li);
  }
  for (const p of m.pins) {
    const li = document.createElement('li');
    li.className = 'mymaps-item';
    const label = document.createElement('span');
    label.className = 'mymaps-item-label';
    label.textContent = (p.note ? p.note + ' · ' : '') + p.lat.toFixed(5) + ', ' + p.lng.toFixed(5);
    label.addEventListener('click', () => map.setView([p.lat, p.lng], Math.max(map.getZoom(), 15)));
    const del = document.createElement('button');
    del.className = 'mymaps-pin-del';
    del.textContent = '✕';
    del.addEventListener('click', async () => {
      await fetch(`/api/mymaps/${m.id}/pins/${p.id}`, { method: 'DELETE' });
      mymapsRefresh();
      drawMymapsPins();
    });
    li.append(label, del);
    mymapsPins.appendChild(li);
  }
}

function drawMymapsPins() {
  mymapsLayer.clearLayers();
  const m = mymapsData.maps.find((x) => x.id === mymapsActive);
  if (!m) return;
  for (const p of m.pins) {
    const mk = L.marker([p.lat, p.lng], { icon: ICONS.mymap });
    mk.bindPopup(() =>
      `<b>📍 ${esc(p.note || 'Pin')}</b><br>` +
      `${esc(m.name)}<br>` +
      `<span style="opacity:.6">${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}</span>`);
    mymapsLayer.addLayer(mk);
  }
}

function openMymapsDetail(id) {
  mymapsActive = id;
  renderMymapsList();
  renderMymapsDetail(mymapsData.maps.find((m) => m.id === id));
  drawMymapsPins();
}

function closeMymapsDetail() {
  mymapsActive = null;
  mymapsDetail.classList.add('hidden');
  renderMymapsList();
  mymapsLayer.clearLayers();
}

document.getElementById('btn-mymaps').addEventListener('click', () => {
  mymapsSheet.classList.toggle('hidden');
  if (!mymapsSheet.classList.contains('hidden')) mymapsRefresh();
});
document.getElementById('mymaps-close').addEventListener('click', () => {
  mymapsSheet.classList.add('hidden');
});

document.getElementById('mymaps-add').addEventListener('click', async () => {
  const input = document.getElementById('mymaps-name');
  const name = input.value.trim();
  if (!name) return;
  const res = await fetch('/api/mymaps', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  const m = await res.json();
  input.value = '';
  if (m.id != null) {
    await mymapsRefresh();
    openMymapsDetail(m.id);
  }
});

mymapsDelBtn.addEventListener('click', async () => {
  if (mymapsActive == null) return;
  await fetch(`/api/mymaps/${mymapsActive}`, { method: 'DELETE' });
  closeMymapsDetail();
  mymapsRefresh();
});

mymapsPinBtn.addEventListener('click', async () => {
  if (mymapsActive == null) return;
  const c = map.getCenter();
  await fetch(`/api/mymaps/${mymapsActive}/pins`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lat: c.lat, lng: c.lng }),
  });
  await mymapsRefresh();
  drawMymapsPins();
});

mymapsRefresh();
let moveTimer = null;
map.on('moveend', () => {
  clearTimeout(moveTimer);
  moveTimer = setTimeout(() => {
    for (const [key, cfg] of Object.entries(state.layers)) {
      if (!cfg.on) continue;
      if (key === 'traffic') loadTomtomIncidents();
      else loadLayer(key);
    }
  }, 250);
});

// helpers
function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// initial view: try geolocation, else stay on default
if (navigator.geolocation) {
  navigator.geolocation.getCurrentPosition(
    (pos) => map.setView([pos.coords.latitude, pos.coords.longitude], 13),
    null, { timeout: 4000 },
  );
}