# radar-run

A Google-Maps-style web map sized for an Android phone, with radar-detector/Waze alerts,
Flock camera layers, and flock-avoiding routing. Personal use, reverse-engineered APIs.

## Stack

- Node (ESM) + Express — `server.js` serves `public/` and proxies stubborn sources
  (Waze georss, Apple tiles, Overpass POST).
- Vanilla JS + [Leaflet 1.9.4](https://leafletjs.com/) vendored in `public/vendor/`.
- No build step. Run with `npm start`, open http://localhost:3000.

## Data sources

| Feature | Source(s) |
| --- | --- |
| Search | Photon → Nominatim fallback (via `/api/search`) |
| Basemaps | Esri World Topo/Imagery, Google tiles, Carto, Apple satellite (proxy) |
| Flock cameras | `simeononsecurity/flock-finder` rolling release GeoJSON, bbox-filtered by proxy |
| Police stations | Overpass API |
| Waze alerts / traffic | Waze live-map georss (recaptcha token minted by headless Chrome) |
| Routing | OSRM (with flock-avoidance option) |

## Env

- `PORT` — default 3000.
- `CHROME_PATH` — optional; auto-detected (Chrome, then Edge).