// radar-run front-end scaffold (features land in later commits)

const map = L.map('map', { zoomControl: false }).setView([37.55, -122.27], 12);
L.control.zoom({ position: 'bottomleft' }).addTo(map);

// Default basemap: Esri World Topo
L.tileLayer(
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
  {
    maxZoom: 19,
    attribution: 'Tiles &copy; Esri',
  }
).addTo(map);

// Locate me
map.locate({ setView: true, maxZoom: 15 });

// Placeholder layer buttons (behavior added with each feature)
const layerBar = document.getElementById('layer-bar');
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

// Settings drawer toggle
const settings = document.getElementById('settings');
document.getElementById('btn-settings').addEventListener('click', () => {
  settings.classList.toggle('hidden');
});