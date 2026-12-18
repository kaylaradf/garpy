// GARP v2 — Self-hosted GrabFood Live Order Tracker.
// Zero npm dependencies: built-in node:http + node:sqlite + unified SSE.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createOrdersFromInput,
  deleteOrder,
  getOrder,
  listOrders,
  pollSingleOrder,
  startPoller,
  stopPoller,
} from './src/orders.mjs';
import { getStats } from './src/stats.mjs';
import { attachGlobalStream, attachOrderStream, closeAllStreams } from './src/sse.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.SERVER_PORT || process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'x-robots-tag': 'noindex',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'access-control-allow-headers': 'Content-Type',
  });
  res.end(body);
}

async function readJsonBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 256 * 1024) {
      const err = new Error('Payload terlalu besar');
      err.statusCode = 413;
      throw err;
    }
  }
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error('JSON tidak valid');
    err.statusCode = 400;
    throw err;
  }
}

async function handleApi(req, res, url) {
  const p = url.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
      'access-control-allow-headers': 'Content-Type',
    });
    return res.end();
  }

  // Unified SSE stream for ALL orders + stats
  if (p === '/api/stream' && req.method === 'GET') {
    return attachGlobalStream(req, res, {
      orders: listOrders(),
      stats: getStats(),
    });
  }

  // Per-order SSE stream (backward compatibility)
  const streamMatch = p.match(/^\/api\/orders\/([A-Za-z0-9_-]+)\/stream$/);
  if (streamMatch && req.method === 'GET') {
    const order = getOrder(streamMatch[1]);
    if (!order) return sendJson(res, 404, { error: 'Order tidak ditemukan' });
    return attachOrderStream(req, res, order.id, order);
  }

  // Manual immediate refresh for a single order
  const refreshMatch = p.match(/^\/api\/orders\/([A-Za-z0-9_-]+)\/refresh$/);
  if (refreshMatch && req.method === 'POST') {
    const existing = getOrder(refreshMatch[1]);
    if (!existing) return sendJson(res, 404, { error: 'Order tidak ditemukan' });
    const updated = (await pollSingleOrder(existing.id, { force: true })) || getOrder(existing.id, { includeEvents: true });
    return sendJson(res, 200, updated);
  }

  // List all orders
  if (p === '/api/orders' && req.method === 'GET') {
    return sendJson(res, 200, listOrders());
  }

  // Add order(s) from Grab share link or raw shared text
  if (p === '/api/orders' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const input = String(body.link || body.url || body.text || '').trim();
    if (!input) {
      return sendJson(res, 400, { error: 'Masukkan share link Grab terlebih dahulu' });
    }
    const created = await createOrdersFromInput(input);
    if (created.length === 1) {
      return sendJson(res, 201, created[0]);
    }
    return sendJson(res, 201, { orders: created, count: created.length });
  }

  // Get or delete a single order
  const idMatch = p.match(/^\/api\/orders\/([A-Za-z0-9_-]+)$/);
  if (idMatch) {
    const id = idMatch[1];
    if (req.method === 'GET') {
      const order = getOrder(id, { includeEvents: true });
      if (!order) return sendJson(res, 404, { error: 'Order tidak ditemukan' });
      return sendJson(res, 200, order);
    }
    if (req.method === 'DELETE') {
      const removed = deleteOrder(id);
      if (!removed) return sendJson(res, 404, { error: 'Order tidak ditemukan' });
      return sendJson(res, 200, { ok: true, id });
    }
  }

  // Aggregate stats (WIB)
  if (p === '/api/stats' && req.method === 'GET') {
    return sendJson(res, 200, getStats());
  }

  return sendJson(res, 404, { error: 'Endpoint tidak ditemukan' });
}

async function serveStatic(res, req, pathname) {
  const safePath = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!safePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
    return res.end('Forbidden');
  }
  try {
    const data = await readFile(safePath);
    const ext = path.extname(safePath).toLowerCase();
    // App code (html/js/css) must revalidate every load: a redeploy that leaves a
    // stale app.js cached is exactly how a fixed server keeps serving a white screen.
    // Vendored third-party libs are content-stable, so they may be cached hard.
    const isVendor = pathname.startsWith('/vendor/');
    const mustRevalidate = !isVendor;
    const etag = `"${createHash('sha1').update(data).digest('base64url')}"`;
    const cacheControl = mustRevalidate ? 'no-cache' : 'public, max-age=86400';

    if (req && req.headers['if-none-match'] === etag) {
      res.writeHead(304, { etag, 'cache-control': cacheControl });
      return res.end();
    }

    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': cacheControl,
      etag,
    });
    res.end(data);
  } catch {
    // SPA fallback ONLY for navigation requests (no file extension).
    // Previously every missing asset (/vendor/maplibre-gl.js, /styles.css) returned
    // index.html with text/html, so the WebView got HTML where it expected JS/CSS:
    // the script threw, MapLibre was undefined, and the page rendered blank white
    // with no error anywhere. Missing assets must 404 loudly instead.
    const ext = path.extname(pathname);
    if (ext && ext !== '.html') {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(`Not found: ${pathname}`);
      return;
    }
    try {
      const index = await readFile(path.join(PUBLIC_DIR, 'index.html'));
      res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-cache' });
      res.end(index);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    }
  }
}

export function createServer() {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      if (url.pathname === '/health') {
        return sendJson(res, 200, { ok: true, uptime: Math.round(process.uptime()) });
      }
      if (url.pathname.startsWith('/api/')) {
        return await handleApi(req, res, url);
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        const target = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
        return await serveStatic(res, req, target);
      }
      res.writeHead(405);
      res.end();
    } catch (err) {
      const code = err.statusCode || 500;
      if (code >= 500) console.error('[server]', err);
      if (!res.headersSent) {
        sendJson(res, code, { error: err.message || 'Internal server error' });
      } else {
        res.end();
      }
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const server = createServer();
  startPoller();

  const shutdown = () => {
    stopPoller();
    closeAllStreams();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  server.listen(PORT, HOST, () => {
    console.log(`GARP v2 listening on http://${HOST}:${PORT}`);
  });
}
