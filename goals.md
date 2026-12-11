# radar-run — Project Goals

A sleek Google-Maps-like web app, phone-first (Android screen), for radar/camera/police awareness.
Owned end-to-end: every feature committed + pushed to `SomebodyYouMayKnow/radar-run` as it lands.

## Stack

- Static HTML/CSS/JS + vendored Leaflet 1.9.4 (`public/vendor/leaflet/`), no build step.
- Node/Express 5 ESM proxy server (`server.js`, `npm start`, port 3000) for stubborn sources
  (Waze 403, Apple tiles 403, Overpass POST) + TomTom key storage (`tomtom.json`).
- Dark phone-first theme (`public/css/style.css`).
- Direct browser fetches: Photon, Nominatim, OSRM, Esri tiles, Google tiles, Carto dark.

## Goals checklist

### Core UI
- [x] Dark phone-first layout, map fills viewport
- [x] Search bar with Google-Maps-like popup results (Photon primary, Nominatim fallback)
- [x] Basemap switcher: Esri World Topo (default), Esri World Imagery, Google tiles,
      Carto dark, Apple Maps (via proxy, degrades on 403), + more as researched
- [x] Settings sheet (aside) with layer/source toggles, routing options, TomTom key field,
      "Check sources" button
- [ ] Settings depth expansion (more per-source options, map styling)

### Layers & data
- [x] Flock camera layer (rolling `data-latest` GeoJSON, 91,099 records, bbox-filtered proxy)
- [x] Red-light cameras + police stations (Overpass, mirrored, resilient)
- [x] Police-car hotspots layer
- [x] TomTom traffic layer — **flow tiles** (`flow-relative`) for full-viewport color coverage,
      supplemented by incidents polylines layer
- [x] Waze alerts/jams layer (degraded: site 403s most request shapes; in-page masked fetch)
- [x] Tap popup with details on every marker
- [x] More police sources: speedcams.world CSV (primary), mapatlas.eu Camera Index (106k, gap-filler),
      San Jose official ArcGIS layer 26 (33 speed + 4 red-light). Lufop key still open.
- [x] Waze degradation documented in README + settings

### Routing
- [x] OSRM routing with tap-to-route
- [x] Avoid Flock / avoid cameras scoring (server picks best alternative: `score*1000 + distance`)
- [x] Traffic-aware routing (`traffic=1` when TomTom key present + avoidTraffic)
- [x] Route info bar: distance · duration · "alt #N picked"

### My Maps
- [x] User-created maps with custom pins (server-side CRUD storage in `mymaps.json` +
      front-end UI: create map, "Pin here", pin notes, fly-to, delete pin/map)

### Quality & delivery
- [x] `goals.md` (this file) — refer to it while working
- [x] Endpoint sweep verified (flock, search, route, tomtom key/incidents/tile)
- [x] Check-sources: 11/11 green (waze recovered; 403 remains best-effort)
- [x] Live-browser verification of directions + basemap switching
- [ ] Final pass: list remaining issues + long in-depth ChatGPT prompt to fix them
      (hard/"unethical" items first)

## Conventions

- Git: `main`, commits with `-c user.name="radar-run" -c user.email="radar-run@local"`.
  GitHub token via REST API + git push (gh CLI fails on read:org scope).
- Restart pattern: `Stop-Process node` → `Start-Process node server.js` with logs to
  `%TEMP%\opencode\server.log` / `.err.log`.
- Cache TTLs: overpass 15 min (2 min empty), waze 90 s (errors uncached), tomtom-inc 5 min,
  tomtom tiles 7 d, flock 6 h, search 1 h, mapatlas 7 d (clean runs memoized), sanjose 7 d.