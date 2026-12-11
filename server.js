// radar-run — proxy server + static host
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;
app.use(express.json());

app.get('/api/health', (_req, res) =>
  res.json({ ok: true, name: 'radar-run', time: new Date().toISOString() })
);

// --- Simple in-memory cache -------------------------------------------------
const cache = new Map(); // key -> { buf|json, contentType?, expires }
const CACHE_TTL = { tiles: 7 * 24 * 3600e3, waze: 90e3, flock: 6 * 3600e3, search: 3600e3, overpass: 15 * 60e3, tomtom: 5 * 60e3, speedcams: 6 * 3600e3, mapatlas: 7 * 24 * 3600e3, sanjose: 7 * 24 * 3600e3 };
const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.osm.ch/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cached(key, ttl, fetcher) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit;
  const val = await fetcher();
  const { __ttl, ...rest } = val;
  cache.set(key, { ...rest, expires: Date.now() + (__ttl ?? ttl) });
  return rest;
}

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0 Safari/537.36';

async function fetchBuf(url, headers = {}) {
  const r = await fetch(url, { headers: { 'user-agent': BROWSER_UA, ...headers } });
  if (!r.ok) throw new Error(`${url.slice(0, 60)} -> ${r.status}`);
  return { buf: Buffer.from(await r.arrayBuffer()), contentType: r.headers.get('content-type') || 'application/octet-stream' };
}

// --- Apple satellite tiles (403 without a browser UA) -----------------------
app.get('/api/tiles/apple/:z/:x/:y.jpg', async (req, res) => {
  const { z, x, y } = req.params;
  try {
    const tile = await cached(
      `apple:${z}/${x}/${y}`,
      CACHE_TTL.tiles,
      () =>
        fetchBuf(
          `https://sat-cdn.apple-mapkit.com/tile?style=7&size=2&scale=1&z=${z}&x=${x}&y=${y}&v=13`,
          { referer: 'https://maps.apple.com/' }
        )
    );
    res.set('Content-Type', tile.contentType);
    res.set('Cache-Control', 'public, max-age=604800');
    res.send(tile.buf);
  } catch (err) {
    console.error('apple tile', err.message);
    res.status(502).send('tile fetch failed');
  }
});

// --- Search: Photon primary, Nominatim fallback ------------------------------
app.get('/api/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.json([]);
  const lat = req.query.lat, lon = req.query.lon;
  try {
    const data = await cached(`search:${q}:${lat || ''}:${lon || ''}`, CACHE_TTL.search, async () => {
      let results = [];
      try {
        const params = new URLSearchParams({ q, limit: '6', lang: 'en' });
        if (lat && lon) params.set('lat', lat), params.set('lon', lon);
        const p = await fetchBuf(`https://photon.komoot.io/api?${params}`);
        const gj = JSON.parse(p.buf.toString('utf8'));
        results = (gj.features || []).map((f) => ({
          name: f.properties.name || f.properties.street || '',
          detail: [f.properties.street, f.properties.city, f.properties.state, f.properties.country]
            .filter(Boolean)
            .filter((v, i, a) => a.indexOf(v) === i)
            .join(', '),
          lat: f.geometry.coordinates[1],
          lon: f.geometry.coordinates[0],
          source: 'photon',
        }));
      } catch (e) {
        console.error('photon', e.message);
      }
      if (!results.length) {
        const params = new URLSearchParams({ q, format: 'json', limit: '6' });
        const n = await fetchBuf(
          `https://nominatim.openstreetmap.org/search?${params}`,
          { 'user-agent': 'radar-run/1.0 (personal use)' }
        );
        results = JSON.parse(n.buf.toString('utf8')).map((r) => ({
          name: r.name || r.display_name.split(',')[0],
          detail: r.display_name,
          lat: +r.lat,
          lon: +r.lon,
          source: 'nominatim',
        }));
      }
      return { json: results };
    });
    res.json(data.json);
  } catch (err) {
    console.error('search', err.message);
    res.status(502).json({ error: err.message });
  }
});

// --- Waze live map (georss fetched inside a persistent masked Chrome page) ----
// Waze's WAF 403s anything with navigator.webdriver set, so we mask it and run
// the georss fetch from within the live-map page itself (credentials included),
// with a freshly minted recaptcha token on every request.
const WAZE_RECAPTCHA_KEY = '6Lf4WdUqAAAAAEUYUvzyLYIkO3PoFAqi8ZHGiDLW';
const wazeState = { browser: null, page: null };

async function wazePage() {
  const puppeteer = (await import('puppeteer-core')).default;
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  const exe = candidates.find((p) => fs.existsSync(p));
  if (!exe) throw new Error('no chrome/edge found');
  if (!wazeState.browser) {
    wazeState.browser = await puppeteer.launch({
      executablePath: exe,
      headless: true,
      args: ['--no-sandbox', '--disable-gpu'],
    });
  }
  if (!wazeState.page) {
    const page = await wazeState.browser.newPage();
    await page.setUserAgent(BROWSER_UA);
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    });
    await page.goto('https://www.waze.com/live-map/', { waitUntil: 'networkidle2', timeout: 60000 });
    // let the map boot and its own georss polling settle
    await new Promise((r) => setTimeout(r, 6000));
    wazeState.page = page;
  }
  return wazeState.page;
}

async function wazeGeorssInPage(page, url) {
  return page.evaluate(async (u, recaptchaKey) => {
    let token = '';
    try {
      token = await window.grecaptcha.enterprise.execute(recaptchaKey);
    } catch (e) {
      /* no token — try anyway */
    }
    const headers = { accept: 'application/json, text/plain, */*' };
    if (token) headers['x-recaptcha-token'] = token;
    const r = await fetch(u, { credentials: 'include', headers });
    return { status: r.status, ct: r.headers.get('content-type'), body: await r.text() };
  }, url, WAZE_RECAPTCHA_KEY);
}

async function wazeGeorss(bbox) {
  const { top, bottom, left, right } = bbox;
  const url = `https://www.waze.com/live-map/api/georss?top=${top}&bottom=${bottom}&left=${left}&right=${right}&env=na&types=alerts,traffic`;
  const page = await wazePage();
  let res = await wazeGeorssInPage(page, url);
  if (res.status === 403) {
    // tab went stale — recreate it once and retry
    await wazeState.page.close().catch(() => {});
    wazeState.page = null;
    res = await wazeGeorssInPage(await wazePage(), url);
  }
  if (res.status !== 200) throw new Error(`waze georss ${res.status} (${(res.ct || '').slice(0, 40)})`);
  return JSON.parse(res.body);
}

app.get('/api/waze', async (req, res) => {
  const bbox = {
    top: +req.query.top, bottom: +req.query.bottom,
    left: +req.query.left, right: +req.query.right,
  };
  if ([bbox.top, bbox.bottom, bbox.left, bbox.right].some(Number.isNaN))
    return res.status(400).json({ error: 'top/bottom/left/right required' });
  const key = `waze:${bbox.top.toFixed(3)},${bbox.bottom.toFixed(3)},${bbox.left.toFixed(3)},${bbox.right.toFixed(3)}`;
  try {
    const data = await cached(key, CACHE_TTL.waze, () => wazeGeorss(bbox));
    res.json(data);
  } catch (err) {
    console.error('waze', err.message);
    res.status(502).json({ error: err.message });
  }
});

// --- Flock cameras (rolling release geojson, bbox-filtered) ------------------
const flockState = { all: null, fetchedAt: 0 };
const FLOCK_URL =
  'https://github.com/simeononsecurity/flock-finder/releases/download/data-latest/flock_cameras.geojson';

async function loadFlock() {
  if (flockState.all && Date.now() - flockState.fetchedAt < CACHE_TTL.flock) return flockState.all;
  const { buf } = await fetchBuf(FLOCK_URL);
  const gj = JSON.parse(buf.toString('utf8'));
  flockState.all = gj.features;
  flockState.fetchedAt = Date.now();
  console.log(`flock: loaded ${flockState.all.length} cameras`);
  return flockState.all;
}

app.get('/api/flock', async (req, res) => {
  const { top, bottom, left, right } = {
    top: +req.query.top, bottom: +req.query.bottom,
    left: +req.query.left, right: +req.query.right,
  };
  const limit = Math.min(+(req.query.limit || 2000), 5000);
  try {
    const all = await loadFlock();
    const near = [];
    for (const f of all) {
      const [lon, lat] = f.geometry.coordinates;
      if (lat >= bottom && lat <= top && lon >= left && lon <= right) {
        const p = f.properties;
        near.push({
          lat, lon,
          netid: p.netid, road: p.road, city: p.city, region: p.region, country: p.country,
          confidence: p.confidence, match: p.match_confidence,
          first: p.firsttime, last: p.lasttime,
        });
        if (near.length >= limit) break;
      }
    }
    res.json({ count: near.length, cameras: near, total: flockState.all.length });
  } catch (err) {
    console.error('flock', err.message);
    res.status(502).json({ error: err.message });
  }
});

// --- speedcams.world (worldwide speed & red-light camera CSV, ODbL) -----------
const SPEEDCAMS_URL = 'https://speedcams.world/downloads/world/world-all.csv';
let speedcamsRowsCache = null;

async function speedcamsCsv() {
  const hit = await cached('speedcams:world', CACHE_TTL.speedcams, () =>
    fetchBuf(SPEEDCAMS_URL).then(({ buf }) => ({ csv: buf.toString('utf8') }))
  );
  return hit.csv;
}

// Parse the whole-world CSV (~76k rows, verified comma-split safe: no quoted fields).
async function speedcamsRows() {
  if (speedcamsRowsCache) return speedcamsRowsCache;
  const csv = await speedcamsCsv();
  const rows = [];
  const lines = csv.split('\n');
  for (let i = 1; i < lines.length; i++) {
    const parts = lines[i].split(',');
    if (parts.length < 9) continue;
    const lat = parseFloat(parts[1]), lon = parseFloat(parts[2]);
    if (Number.isNaN(lat) || Number.isNaN(lon)) continue;
    const kind = parts[4] === 'red_light' ? 'red_light' : 'speed_camera'; // fixed | average -> speed camera
    const ms = parseFloat(parts[5]);
    rows.push({
      lat, lon, kind,
      name: parts[3] || null, // popup falls back to a generic kind label
      maxspeed: Number.isNaN(ms) ? null : ms,
      unit: parts[6] || null,
    });
  }
  speedcamsRowsCache = rows;
  return rows;
}

// --- mapatlas.eu camera index (secondary source, CC BY 4.0) -------------------
// Per-country GeoJSON files (~106 of them, snapshot 2024-05-21). No world file
// exists, so we fetch every country with a concurrency-limited pool and flatten
// into the same row shape the other camera sources use.
const MAPATLAS_BASE = 'https://www.mapatlas.eu/data/camera-index';
let mapatlasRowsCache = null;
let mapatlasInflight = null;

async function mapatlasCatalog() {
  const hit = await cached('mapatlas:catalog', CACHE_TTL.mapatlas, () =>
    fetchBuf(`${MAPATLAS_BASE}/catalog.json`).then(({ buf }) => ({ json: JSON.parse(buf.toString('utf8')) }))
  );
  return hit.json;
}

async function mapatlasRows() {
  if (mapatlasRowsCache) return mapatlasRowsCache;
  if (mapatlasInflight) return mapatlasInflight;
  mapatlasInflight = (async () => {
    const catalog = await mapatlasCatalog();
    const regions = catalog.regions || [];
    const rows = [];
    let failures = 0;
    const cursor = { i: 0 };
    const worker = async () => {
      while (cursor.i < regions.length) {
        const region = regions[cursor.i++];
        try {
          const hit = await cached(`mapatlas:${region.code}`, CACHE_TTL.mapatlas, () =>
            fetchBuf(`${MAPATLAS_BASE}/${region.code}.geojson`).then(({ buf }) => ({
              json: JSON.parse(buf.toString('utf8')),
            }))
          );
          for (const f of hit.json.features || []) {
            const [lon, lat] = f.geometry?.coordinates || [];
            if (lat == null || lon == null) continue;
            const p = f.properties || {};
            // limitKph 140 is the index's "limit unknown" sentinel: 3962 of
            // 8067 US features carry it, all on signal class where 140 km/h
            // is implausible. Treat it as null rather than a real limit.
            const raw = p.limitKph != null ? +p.limitKph : null;
            const ms = raw === 140 ? null : raw;
            rows.push({
              lat, lon,
              kind: p.class === 'signal' ? 'red_light' : 'speed_camera', // spot | corridor | adaptive -> speed camera
              name: null, // mapatlas ships no names; popup falls back to the kind label
              maxspeed: Number.isFinite(ms) ? ms : null,
              unit: Number.isFinite(ms) ? 'kmh' : null,
            });
          }
        } catch {
          failures++; // one bad country file must not sink the whole index
        }
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    // Only memoize a clean run; failed files get retried on the next call
    // (successful ones are served from the in-memory cache, so it's cheap).
    if (failures === 0) mapatlasRowsCache = rows;
    return rows;
  })().finally(() => { mapatlasInflight = null; });
  return mapatlasInflight;
}

// --- San Jose speed & red-light cameras (official ArcGIS layer 26) --------------
// AB 645 pilot: 33 speed-camera systems + 4 red-light sites, warnings from
// Dec 14 2026, fines early 2027. Query returns WGS84 directly via outSR=4326.
const SANJOSE_URL =
  'https://geo.sanjoseca.gov/server/rest/services/DOT/DOT_TrafficSignalsParkingOpsLayers/MapServer/26/query' +
  '?where=1%3D1&outFields=NAME,LOCATION,CAMERATYPE,TRAVELDIRECTION,STATUS,INSTALLDATE,NOTES,COUNCILDISTRICT' +
  '&f=geojson&outSR=4326';
let sanjoseRowsCache = null;
async function sanjoseRows() {
  if (sanjoseRowsCache) return sanjoseRowsCache;
  const hit = await cached('sanjose:cameras', CACHE_TTL.sanjose, () =>
    fetchBuf(SANJOSE_URL).then(({ buf }) => ({ json: JSON.parse(buf.toString('utf8')) }))
  );
  const rows = (hit.json.features || [])
    .map((f) => {
      const [lon, lat] = f.geometry?.coordinates || [];
      if (lat == null || lon == null) return null;
      const p = f.properties || {};
      const kind = p.CAMERATYPE === 'Red Light' ? 'red_light' : 'speed_camera';
      return {
        lat, lon, kind,
        name: p.NAME || null,
        maxspeed: null,
        unit: null,
      };
    })
    .filter(Boolean);
  sanjoseRowsCache = rows;
  return rows;
}

// --- Police stations, speed & red-light cameras (Overpass) ---------------------
async function fetchPolice({ top, bottom, left, right }) {
  const bbox = `${bottom},${left},${top},${right}`;
  const query = `[out:json][timeout:25];(
    node["amenity"="police"](${bbox});
    way["amenity"="police"](${bbox});
    node["highway"="speed_camera"](${bbox});
    node["camera_type"="red_light"](${bbox});
    node["highway"="traffic_signals"]["red_light:name"](${bbox});
  );out center 900;`;
  const data = await cached(`overpass:${bbox}`, CACHE_TTL.overpass, async () => {
    let j = null, lastErr = null;
    for (const url of OVERPASS_MIRRORS) {
      for (let attempt = 0; attempt < 2 && !j; attempt++) {
        // One retry per mirror: 502s and resets are usually transient capacity issues.
        try {
          const r = await fetch(url, {
            method: 'POST',
            headers: { 'user-agent': 'radar-run/1.0 (personal use)', 'content-type': 'application/x-www-form-urlencoded' },
            body: `data=${encodeURIComponent(query)}`,
            signal: AbortSignal.timeout(60e3),
          });
          const txt = await r.text();
          if (!r.ok || !txt.trimStart().startsWith('{')) throw new Error(`${url} -> ${r.status}`);
          const parsed = JSON.parse(txt);
          // Empty results are suspicious (stale/rate-limited mirror): prefer the
          // next mirror that actually has data. Keep the first empty as fallback.
          if (parsed.elements && parsed.elements.length > 0) { j = parsed; break; }
          if (!j) j = parsed;
        } catch (err) {
          lastErr = err.message;
        }
        if (attempt === 0 && !j) await sleep(1500);
      }
    }
    if (!j) throw new Error(`overpass mirrors failed: ${lastErr}`);
    const empty = j.elements.length === 0;
    return {
      __ttl: empty ? 2 * 60e3 : CACHE_TTL.overpass, // empty results are often stale-mirror artifacts
      json: j.elements
        .filter((e) => e.lat || e.center)
        .map((e) => {
          const t = e.tags || {};
          let kind = 'station', name = t.name || null;
          if (t.highway === 'speed_camera') { kind = 'speed_camera'; name = t.name || null; }
          else if (t.camera_type === 'red_light' || t['red_light:name']) { kind = 'red_light'; name = t.name || t['red_light:name'] || null; }
          return { lat: e.lat ?? e.center.lat, lon: e.lon ?? e.center.lon, kind, name, maxspeed: t.maxspeed || null };
        }),
    };
  });
  // Merge speedcams.world (primary source) on top of Overpass coverage.
  // Dedupe by rounded coordinates (~11 m) + kind; the CSV record wins the
  // tie and is enriched with any Overpass name/maxspeed it lacks, so we
  // keep richer detail either way. Overpass-only kinds (police stations)
  // pass through untouched.
  const out = [...data.json];
  const byKey = new Map(out.map((p, i) => [`${p.lat.toFixed(4)},${p.lon.toFixed(4)}|${p.kind}`, i]));
  try {
    for (const c of await speedcamsRows()) {
      if (c.lat < bottom || c.lat > top || c.lon < left || c.lon > right) continue;
      const k = `${c.lat.toFixed(4)},${c.lon.toFixed(4)}|${c.kind}`;
      const i = byKey.get(k);
      if (i === undefined) {
        byKey.set(k, out.length);
        out.push(c);
      } else {
        const prev = out[i];
        out[i] = {
          ...c,
          name: c.name || prev.name,
          maxspeed: c.maxspeed != null ? c.maxspeed : prev.maxspeed,
        };
      }
    }
  } catch {
    /* speedcams is optional coverage; keep whatever Overpass returned */
  }
  // Merge in mapatlas.eu rows last: only fills maxspeed on rows no other
  // source covered it for (mapatlas ships no names, so it can't improve those).
  try {
    for (const c of await mapatlasRows()) {
      if (c.lat < bottom || c.lat > top || c.lon < left || c.lon > right) continue;
      const k = `${c.lat.toFixed(4)},${c.lon.toFixed(4)}|${c.kind}`;
      const i = byKey.get(k);
      if (i === undefined) {
        byKey.set(k, out.length);
        out.push(c);
      } else if (out[i].maxspeed == null && c.maxspeed != null) {
        out[i] = { ...out[i], maxspeed: c.maxspeed, unit: 'kmh' };
      }
    }
  } catch {
    /* mapatlas is optional coverage; keep what the other sources returned */
  }
  // Merge in San Jose's official city cameras last: authoritative named data,
  // so it wins dedupe ties and is enriched with any maxspeed others recorded.
  try {
    for (const c of await sanjoseRows()) {
      if (c.lat < bottom || c.lat > top || c.lon < left || c.lon > right) continue;
      const k = `${c.lat.toFixed(4)},${c.lon.toFixed(4)}|${c.kind}`;
      const i = byKey.get(k);
      if (i === undefined) {
        byKey.set(k, out.length);
        out.push(c);
      } else {
        const prev = out[i];
        out[i] = {
          ...c,
          name: c.name || prev.name,
          maxspeed: c.maxspeed != null ? c.maxspeed : prev.maxspeed,
        };
      }
    }
  } catch {
    /* San Jose coverage is a regional extra; keep what the other sources returned */
  }
  return out;
}

app.get('/api/police', async (req, res) => {
  const { top, bottom, left, right } = {
    top: +req.query.top, bottom: +req.query.bottom,
    left: +req.query.left, right: +req.query.right,
  };
  if ([top, bottom, left, right].some(Number.isNaN)) return res.status(400).json({ error: 'bbox required' });
  try {
    res.json(await fetchPolice({ top, bottom, left, right }));
  } catch (err) {
    console.error('overpass', err.message);
    res.status(502).json({ error: err.message });
  }
});

// --- Routing (OSRM) with flock-avoiding alternative scoring -------------------
function distKm(lat1, lon1, lat2, lon2) {
  const R = 6371, dLat = ((lat2 - lat1) * Math.PI) / 180, dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// Count items within 250 m of a polyline; items are prefiltered by bbox.
function countAlong(items, getCoords, line, bb, filter) {
  let n = 0;
  for (const it of items) {
    const [lon, lat] = getCoords(it);
    if (lat < bb.bottom || lat > bb.top || lon < bb.left || lon > bb.right) continue;
    if (filter && !filter(it)) continue;
    if (pointToPolylineKm(lat, lon, line) <= 0.25) n++;
  }
  return n;
}

function pointToPolylineKm(lat, lon, coords) {
  let best = Infinity;
  for (let i = 0; i < coords.length - 1; i++) {
    const [x1, y1] = coords[i], [x2, y2] = coords[i + 1]; // [lon,lat]
    const px = lon, py = lat, ax = x1, ay = y1, bx = x2, by = y2;
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy || 1e-12;
    let t = ((px - ax) * dx + (py - ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const d = distKm(lat, lon, ay + t * dy, ax + t * dx);
    if (d < best) best = d;
  }
  return best;
}

app.get('/api/route', async (req, res) => {
  const coords = String(req.query.coords || '').split(';').map((c) => c.split(',').map(Number));
  // avoid: comma list of "flock" and/or "cameras" (also accepts legacy "1" = flock)
  const avoidList = String(req.query.avoid || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .map((s) => (s === '1' ? 'flock' : s));
  const avoidFlock = avoidList.includes('flock');
  const avoidCameras = avoidList.includes('cameras') || req.query.avoidCameras === '1';
  if (coords.length < 2 || coords.some(([a, b]) => Number.isNaN(a) || Number.isNaN(b)))
    return res.status(400).json({ error: 'coords=lat,lon;lat,lon required' });
  const osrmPath = coords.map(([lat, lon]) => `${lon},${lat}`).join(';');
  const url = `https://router.project-osrm.org/route/v1/driving/${osrmPath}?overview=full&geometries=geojson&alternatives=true`;
  try {
    const r = await fetch(url, { headers: { 'user-agent': 'radar-run/1.0 (personal use)' } });
    const j = await r.json();
    if (j.code !== 'Ok' || !j.routes?.length) return res.status(502).json({ error: `osrm: ${j.code}` });
    const routes = j.routes;

    // union bbox over all alternatives, used for camera scoring
    let police = null;
    if (avoidCameras) {
      let t = Infinity, b = -Infinity, l = Infinity, rr = -Infinity;
      for (const route of routes)
        for (const [lon, lat] of route.geometry.coordinates) {
          if (lat < t) t = lat; if (lat > b) b = lat;
          if (lon < l) l = lon; if (lon > rr) rr = lon;
        }
      try {
        police = await fetchPolice({ top: b, bottom: t, left: l, right: rr });
      } catch (e) {
        console.error('route cameras', e.message); // degrade: no camera scoring
      }
    }

    let picked = 0;
    const perRoute = []; // { flock, cameras } counts per alternative
    if (avoidFlock || avoidCameras) {
      let bestScore = Infinity;
      routes.forEach((route, idx) => {
        const line = route.geometry.coordinates;
        // count interesting points within 250 m of the polyline (bbox prefilter)
        const lats = line.map((c) => c[1]), lons = line.map((c) => c[0]);
        const bb = { bottom: Math.min(...lats) - 0.003, top: Math.max(...lats) + 0.003, left: Math.min(...lons) - 0.003, right: Math.max(...lons) + 0.003 };
        const flockN = avoidFlock && flockState.all
          ? countAlong(flockState.all, (f) => f.geometry.coordinates, line, bb) : 0;
        const camN = police
          ? countAlong(police, (p) => [p.lon, p.lat], line, bb, (p) => p.kind !== 'station') : 0;
        perRoute[idx] = { flock: flockN, cameras: camN };
        const value = (flockN + camN) * 1000 + route.distance; // prefer shorter on ties
        if (value < bestScore) { bestScore = value; picked = idx; }
      });
    }
    const route = routes[picked];
    const counts = perRoute[picked] || { flock: 0, cameras: 0 };
    res.json({
      distance: route.distance,
      duration: route.duration,
      geometry: route.geometry,
      alternatives: routes.length,
      picked: picked + 1,
      flockAvoided: avoidFlock && picked !== 0,
      camerasAvoided: avoidCameras && picked !== 0,
      counts,
      legs: route.legs?.map((l) => ({ distance: l.distance, duration: l.duration })),
    });
  } catch (err) {
    console.error('route', err.message);
    res.status(502).json({ error: err.message });
  }
});

// --- TomTom (free key): key storage, incidents, traffic tiles ------------------
const TOMTOM_FILE = path.join(__dirname, 'tomtom.json');
function tomtomKey() {
  try { return JSON.parse(fs.readFileSync(TOMTOM_FILE, 'utf8')).key || null; } catch { return null; }
}

app.get('/api/tomtom/key', (_req, res) => res.json({ key: tomtomKey() }));
app.post('/api/tomtom/key', (req, res) => {
  const key = String(req.body.key || '').trim();
  fs.writeFileSync(TOMTOM_FILE, JSON.stringify({ key: key || null }));
  res.json({ ok: true, key: key || null });
});

// TomTom iconCategory -> human label (docs: traffic incidents API)
const TT_ICON = {
  0: 'Traffic flow', 1: 'Road closed', 2: 'Road open', 3: 'Lane closed',
  4: 'Lane closed', 5: 'Accident', 6: 'Road hazard', 7: 'Roadworks',
  8: 'Incident', 9: 'Incident', 10: 'Major road event', 11: 'Road open',
  12: 'Weather', 13: 'Incident', 14: 'Incident', 15: 'Incident',
  16: 'Incident', 17: 'Incident', 18: 'Incident',
};
function ttSeverity(mag) {
  if (mag == null) return null;
  if (mag <= 1) return 'low';
  if (mag <= 3) return 'moderate';
  return 'high';
}
function ttPoints(geom) {
  if (!geom?.coordinates) return [];
  const flat = geom.type === 'LineString' || geom.type === 'Point'
    ? geom.coordinates
    : (geom.coordinates || []).flat(); // MultiLineString etc.
  return flat.map(([lon, lat]) => [lat, lon]);
}

app.get('/api/tomtom/incidents', async (req, res) => {
  const key = tomtomKey();
  if (!key) return res.json({ key: false, incidents: [] });
  const { top, bottom, left, right } = {
    top: +req.query.top, bottom: +req.query.bottom,
    left: +req.query.left, right: +req.query.right,
  };
  try {
    const data = await cached(`tomtom-inc:${bottom},${left},${top},${right}`, CACHE_TTL.tomtom, async () => {
      const fields = encodeURIComponent(
        '{incidents{type,geometry{type,coordinates},properties{iconCategory,magnitudeOfDelay,from,to,length,delay}}}'
      );
      const url = `https://api.tomtom.com/traffic/services/5/incidentDetails?bbox=${left},${bottom},${right},${top}&key=${key}&fields=${fields}&language=en-GB`;
      const r = await fetch(url);
      if (!r.ok) throw new Error(`tomtom incidents ${r.status}`);
      const j = await r.json();
      return { json: (j.incidents || []).map((f, idx) => {
        const p = f.properties || {};
        const desc = p.from && p.to ? `${p.from} → ${p.to}` : (TT_ICON[p.iconCategory] || 'Traffic incident');
        return {
          id: idx,
          category: TT_ICON[p.iconCategory] ?? 'Traffic incident',
          desc,
          severity: ttSeverity(p.magnitudeOfDelay),
          magnitude: p.magnitudeOfDelay ?? null,
          from: p.from || null,
          to: p.to || null,
          length: p.length ?? null,
          delay: p.delay ?? null,
          points: ttPoints(f.geometry),
        };
      }) };
    });
    res.json({ key: true, incidents: data.json });
  } catch (err) {
    console.error('tomtom', err.message);
    res.status(502).json({ error: err.message });
  }
});

app.get('/api/tiles/tomtom/:scheme/:z/:x/:y.png', async (req, res) => {
  const key = tomtomKey();
  if (!key) return res.status(404).send('no tomtom key');
  const { scheme, z, x, y } = req.params;
  let tilePath;
  if (scheme === 'flow-relative' || scheme === 'flow-absolute') {
    tilePath = `traffic/map/4/tile/flow/${scheme.slice(5)}/${z}/${x}/${y}.png`;
  } else {
    const style = ['s0', 's0-dark', 's1', 'night'].includes(scheme) ? scheme : 's0';
    tilePath = `traffic/map/4/tile/incidents/${style}/${z}/${x}/${y}.png`;
  }
  try {
    const tile = await cached(`tomtom-tile:${scheme}/${z}/${x}/${y}`, CACHE_TTL.tiles, () =>
      fetchBuf(`https://api.tomtom.com/${tilePath}?key=${key}`)
    );
    res.set('Content-Type', tile.contentType);
    res.set('Cache-Control', 'public, max-age=86400');
    res.send(tile.buf);
  } catch (err) {
    console.error('tomtom tile', err.message);
    res.status(502).send('tile fetch failed');
  }
});

// --- Source health checks ------------------------------------------------------
async function ping(name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    return { name, ok: true, ms: Date.now() - t0, detail };
  } catch (e) {
    return { name, ok: false, ms: Date.now() - t0, detail: e.message };
  }
}

app.get('/api/check-sources', async (_req, res) => {
  const results = await Promise.all([
    ping('photon', async () => {
      const r = await fetch('https://photon.komoot.io/api?q=test&limit=1');
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return 'search ok';
    }),
    ping('nominatim', async () => {
      const r = await fetch('https://nominatim.openstreetmap.org/search?q=test&format=json&limit=1', {
        headers: { 'user-agent': 'radar-run/1.0 (personal use)' },
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return 'search ok';
    }),
    ping('osrm', async () => {
      const r = await fetch('https://router.project-osrm.org/route/v1/driving/-122.27,37.55;-122.25,37.57');
      const j = await r.json();
      if (j.code !== 'Ok') throw new Error(j.code);
      return 'routing ok';
    }),
    ping('overpass', async () => {
      // same mirror list + query shape as the live police fetch, with one retry
      // per mirror — 502s here are usually transient capacity issues.
      const query =
        'data=' + encodeURIComponent(
          '[out:json][timeout:10];node["amenity"="police"](37.75,-122.5,37.8,-122.4);out 1;'
        );
      let lastErr = null;
      for (const mirror of OVERPASS_MIRRORS) {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const r = await fetch(mirror, {
              method: 'POST',
              headers: { 'user-agent': 'radar-run/1.0 (personal use)', 'content-type': 'application/x-www-form-urlencoded' },
              body: query,
              signal: AbortSignal.timeout(30e3),
            });
            if (!r.ok) {
              lastErr = new Error(`${mirror} HTTP ${r.status}`);
              if (attempt === 0) { await sleep(1000); continue; }
              break;
            }
            const txt = await r.text();
            if (!txt.trimStart().startsWith('{')) {
              lastErr = new Error(`${mirror} non-JSON response`);
              break;
            }
            const j = JSON.parse(txt);
            return `police data ok (${(j.elements || []).length} hits)`;
          } catch (e) {
            lastErr = e;
            if (attempt === 0) { await sleep(1000); }
          }
        }
      }
      throw lastErr || new Error('no mirrors');
    }),
    ping('waze', async () => {
      const data = await wazeGeorss({ top: 34.18, bottom: 34.0, left: -118.5, right: -118.15 });
      const alerts = (data.alerts || []).length;
      const jams = (data.traffic || []).length;
      return `georss ok (${alerts} alerts, ${jams} jams)`;
    }),
    ping('flock', async () => {
      if (!flockState.all) await loadFlock();
      return `${flockState.all.length} cameras cached`;
    }),
    ping('speedcams', async () => {
      const csv = await speedcamsCsv();
      if (!csv) throw new Error('download failed');
      const rows = csv.trim().split('\n').length - 1;
      return `${rows} rows cached`;
    }),
    ping('mapatlas', async () => {
      const catalog = await mapatlasCatalog();
      const regions = catalog.regions || [];
      const cameras = regions.reduce((n, r) => n + (r.cameras || 0), 0);
      return `catalog ok (${regions.length} countries, ${cameras} cameras)`;
    }),
    ping('sanjose', async () => {
      const rows = await sanjoseRows();
      const speed = rows.filter((r) => r.kind === 'speed_camera').length;
      const red = rows.filter((r) => r.kind === 'red_light').length;
      return `layer 26 ok (${speed} speed, ${red} red-light)`;
    }),
    ping('tomtom', async () => {
      const key = tomtomKey();
      if (!key) throw new Error('no API key set');
      // same endpoint the live incidents layer uses (services/5/incidentDetails)
      const fields = encodeURIComponent(
        '{incidents{type,geometry{type,coordinates},properties{iconCategory,magnitudeOfDelay}}}'
      );
      const r = await fetch(
        `https://api.tomtom.com/traffic/services/5/incidentDetails?bbox=-122.4,37.7,-122.3,37.8&key=${key}&fields=${fields}&language=en-GB`
      );
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      return `incidents ok (${(j.incidents || []).length} in bbox)`;
    }),
    ping('esri', async () => {
      const r = await fetch('https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/12/1584/656');
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return 'tiles ok';
    }),
  ]);
  res.json(results);
});

// --- My Maps: user pin maps, persisted server-side in mymaps.json ------------
const MYMAPS_FILE = path.join(__dirname, 'mymaps.json');

function loadMyMaps() {
  try {
    const j = JSON.parse(fs.readFileSync(MYMAPS_FILE, 'utf8'));
    if (Array.isArray(j.maps)) return j;
  } catch { /* first run or corrupt file */ }
  return { seq: 1, maps: [] };
}
function saveMyMaps(data) {
  fs.writeFileSync(MYMAPS_FILE, JSON.stringify(data, null, 2));
}

app.get('/api/mymaps', (_req, res) => res.json(loadMyMaps()));

// create a map: { name }
app.post('/api/mymaps', (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 60);
  if (!name) return res.status(400).json({ error: 'name required' });
  const data = loadMyMaps();
  const map = { id: data.seq++, name, pins: [], created: new Date().toISOString() };
  data.maps.push(map);
  saveMyMaps(data);
  res.json(map);
});

app.patch('/api/mymaps/:id', (req, res) => {
  const id = +req.params.id;
  const data = loadMyMaps();
  const map = data.maps.find((m) => m.id === id);
  if (!map) return res.status(404).json({ error: 'not found' });
  if (req.body?.name != null) {
    const name = String(req.body.name).trim().slice(0, 60);
    if (!name) return res.status(400).json({ error: 'name required' });
    map.name = name;
  }
  saveMyMaps(data);
  res.json(map);
});

app.delete('/api/mymaps/:id', (req, res) => {
  const id = +req.params.id;
  const data = loadMyMaps();
  const before = data.maps.length;
  data.maps = data.maps.filter((m) => m.id !== id);
  if (data.maps.length === before) return res.status(404).json({ error: 'not found' });
  saveMyMaps(data);
  res.json({ ok: true });
});

// add a pin: { lat, lng, note? }
app.post('/api/mymaps/:id/pins', (req, res) => {
  const id = +req.params.id;
  const data = loadMyMaps();
  const map = data.maps.find((m) => m.id === id);
  if (!map) return res.status(404).json({ error: 'not found' });
  const lat = +req.body?.lat, lng = +req.body?.lng;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return res.status(400).json({ error: 'lat/lng required' });
  const note = String(req.body?.note || '').trim().slice(0, 120);
  const pin = { id: Date.now(), lat, lng, note, added: new Date().toISOString() };
  map.pins.push(pin);
  saveMyMaps(data);
  res.json(pin);
});

app.delete('/api/mymaps/:id/pins/:pin', (req, res) => {
  const id = +req.params.id, pinId = +req.params.pin;
  const data = loadMyMaps();
  const map = data.maps.find((m) => m.id === id);
  if (!map) return res.status(404).json({ error: 'not found' });
  const before = map.pins.length;
  map.pins = map.pins.filter((p) => p.id !== pinId);
  if (map.pins.length === before) return res.status(404).json({ error: 'pin not found' });
  saveMyMaps(data);
  res.json({ ok: true });
});

app.use(express.static(path.join(__dirname, 'public')));

// Warm the mapatlas camera index in the background so the first /api/police
// call doesn't wait on ~106 per-country fetches. Failures are harmless:
// mapatlasRows() only memoizes a clean run, so it retries lazily.
mapatlasRows().catch(() => {});
sanjoseRows().catch(() => {});

app.listen(PORT, () => {
  console.log(`radar-run listening on http://localhost:${PORT}`);
});