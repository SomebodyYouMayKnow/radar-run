// radar-run front-end scaffold (features land in later commits)

const map = L.map('map', { zoomControl: false }).setView([37.55, -122.27], 12);
L.control.zoom({ position: 'bottomleft' }).addTo(map);

// Basemaps — multiple sources, switchable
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
    attribution: '&copy; Apple Maps',
    maxZoom: 18,
  },
  dark: {
    label: 'Dark',
    url: 'https://b.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png',
    attribution: '&copy; CARTO',
  },
};

let baseLayer = null;
function setBasemap(key) {
  const def = BASEMAPS[key];
  if (!def) return;
  if (baseLayer) map.removeLayer(baseLayer);
  baseLayer = L.tileLayer(def.url, {
    maxZoom: def.maxZoom || 19,
    attribution: def.attribution,
  }).addTo(map);
  map.attributionControl.setPrefix('');
  state.basemap = key;
  localStorage.setItem('rr-basemap', key);
}

// Locate me
map.locate({ setView: true, maxZoom: 15 });

// Placeholder layer buttons (behavior added with each feature)
const layerBar = document.getElementById('layer-bar');
const state = { basemap: localStorage.getItem('rr-basemap') || 'topo' };

const BASEMAP_CYCLE = Object.keys(BASEMAPS);
setBasemap(BASEMAPS[state.basemap] ? state.basemap : 'topo');

for (const [id, icon, label] of [
  ['layers', '🗺', 'Basemap'],
  ['flock', '📷', 'Flock cameras'],
  ['police', '🚓', 'Police'],
  ['alerts', '🚔', 'Waze alerts'],
]) {
  const b = document.createElement('button');
  b.className = 'layer-btn';
  b.id = `btn-layer-${id}`;
  b.textContent = icon;
  b.title = label;
  layerBar.appendChild(b);
}

document.getElementById('btn-layer-layers').addEventListener('click', (e) => {
  const keys = BASEMAP_CYCLE;
  const next = keys[(keys.indexOf(state.basemap) + 1) % keys.length];
  setBasemap(next);
  e.currentTarget.title = `Basemap: ${BASEMAPS[next].label}`;
  // flash the new name
  e.currentTarget.textContent = BASEMAPS[next].label.slice(0, 2);
  setTimeout(() => (e.currentTarget.textContent = '🗺'), 1200);
});

// Settings drawer toggle
const settings = document.getElementById('settings');
document.getElementById('btn-settings').addEventListener('click', () => {
  settings.classList.toggle('hidden');
});