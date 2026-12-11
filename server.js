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

app.use(express.static(path.join(__dirname, 'public')));

app.listen(PORT, () => {
  console.log(`radar-run listening on http://localhost:${PORT}`);
});