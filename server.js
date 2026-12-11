// radar-run — proxy server + static host
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;

app.get('/api/health', (_req, res) =>
  res.json({ ok: true, name: 'radar-run', time: new Date().toISOString() })
);

// --- Simple in-memory cache -------------------------------------------------
const cache = new Map(); // key -> { buf, contentType, expires }
const CACHE_TTL = { tiles: 7 * 24 * 3600e3, waze: 90e3, flock: 6 * 3600e3, search: 3600e3 };

async function cached(key, ttl, fetcher) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit;
  const val = await fetcher();
  cache.set(key, { ...val, expires: Date.now() + ttl });
  return val;
}

// --- Apple satellite tiles (403 without a browser UA) -----------------------
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0 Safari/537.36';

app.get('/api/tiles/apple/:z/:x/:y.jpg', async (req, res) => {
  const { z, x, y } = req.params;
  try {
    const tile = await cached(
      `apple:${z}/${x}/${y}`,
      CACHE_TTL.tiles,
      async () => {
        const r = await fetch(
          `https://sat-cdn.apple-mapkit.com/tile?style=7&size=2&scale=1&z=${z}&x=${x}&y=${y}&v=13`,
          { headers: { 'user-agent': BROWSER_UA, referer: 'https://maps.apple.com/' } }
        );
        if (!r.ok) throw new Error(`apple tiles ${r.status}`);
        return { buf: Buffer.from(await r.arrayBuffer()), contentType: r.headers.get('content-type') || 'image/jpeg' };
      }
    );
    res.set('Content-Type', tile.contentType);
    res.set('Cache-Control', 'public, max-age=604800');
    res.send(tile.buf);
  } catch (err) {
    console.error('apple tile', err.message);
    res.status(502).send('tile fetch failed');
  }
});

app.use(express.static(path.join(__dirname, 'public')));

app.listen(PORT, () => {
  console.log(`radar-run listening on http://localhost:${PORT}`);
});