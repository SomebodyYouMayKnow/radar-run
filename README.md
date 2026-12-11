# radar-run

A Google-Maps-style web map sized for an Android phone, with radar-detector/Waze alerts,
Flock camera layers, and flock-avoiding routing. Personal use, reverse-engineered APIs.

## Stack

- Node (ESM) + Express — `server.js` serves `public/` and proxies stubborn sources
  (Waze georss, Apple tiles, Overpass POST) and stores the TomTom key server-side (`tomtom.json`).
- Vanilla JS + [Leaflet 1.9.4](https://leafletjs.com/) vendored in `public/vendor/`.
- No build step. Run with `npm start`, open http://localhost:3000.

## Data sources

| Feature | Source(s) |
| --- | --- |
| Search | Photon → Nominatim fallback (via `/api/search`) |
| Basemaps | Esri World Topo/Imagery, Google tiles, Carto, Apple satellite (proxy, may 403) |
| Flock cameras | `simeononsecurity/flock-finder` rolling release GeoJSON, bbox-filtered by proxy |
| Police stations | Overpass API (mirror retry + backoff) |
| Speed cameras | speedcams.world CSV (76k rows, primary) → mapatlas.eu Camera Index (~106k, per-country GeoJSON, fills gaps) |
| San Jose cameras | Official ArcGIS layer 26 (33 speed + 4 red-light sites, AB 645 pilot; warnings from Dec 14 2026) |
| Traffic | TomTom Traffic API — **flow tiles** (`flow-relative`, full-viewport color coverage) + incidents polylines (5 min cache). Key required, stored via `/api/tomtom/key` |
| Waze alerts / jams | Waze live-map georss via in-page masked fetch. **Degraded**: waze.com 403s most request shapes (12 probes incl. recaptcha-token variants); alerts/jams may be sparse or empty at times. TomTom covers traffic meanwhile |
| Routing | OSRM (flock/camera-avoidance scoring over alternatives; `traffic=1` with TomTom key) |

## Known limitations

- Waze feeds are best-effort behind Waze's bot wall; check `/api/check-sources` for live status.
- Apple Maps tiles often 403 through the proxy; that basemap degrades to a blank layer gracefully.
- Overpass can be slow (up to ~20 s) depending on the mirror; the server retries another mirror.

## Env

- `PORT` — default 3000.
- `CHROME_PATH` — optional; auto-detected (Chrome, then Edge).