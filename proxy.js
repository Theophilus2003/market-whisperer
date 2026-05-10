#!/usr/bin/env node
// proxy.js — Local CORS proxy + dashboard backend (PRD §7.3, §10.1)
//
// Serves two purposes:
//   1. CORS-bypass proxy for Jupiter API calls from the dashboard
//      — adds the x-api-key header server-side so it never lives in browser code
//   2. Agent state endpoints — /state, /logs, /orders for dashboard polling
//
// Run alongside the agent (or separately for dashboard-only use).
// Static files served from /public.

import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { config } from './src/config.js';
import { log } from './src/logger.js';
import { getLastCycle, getCycleCounter, getDcaCountdown } from './src/cycle.js';
import { getOrders } from './src/trade-executor.js';

const PORT = config.proxyPort;
const PUBLIC_DIR = resolve(process.cwd(), 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type, x-api-key',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...CORS_HEADERS, ...headers });
  res.end(body);
}

function sendJson(res, status, obj) {
  send(res, status, JSON.stringify(obj), { 'content-type': 'application/json' });
}

// ───────────────────────────────────────────────────────────
// Static file serving
// ───────────────────────────────────────────────────────────
function serveStatic(req, res, urlPath) {
  let filePath = urlPath === '/' ? '/index.html' : urlPath;
  // Prevent path traversal
  if (filePath.includes('..')) return send(res, 403, 'Forbidden');
  const fullPath = join(PUBLIC_DIR, filePath);
  if (!fullPath.startsWith(PUBLIC_DIR)) return send(res, 403, 'Forbidden');
  if (!existsSync(fullPath) || !statSync(fullPath).isFile()) {
    return send(res, 404, 'Not found');
  }
  const mime = MIME[extname(fullPath).toLowerCase()] || 'application/octet-stream';
  send(res, 200, readFileSync(fullPath), { 'content-type': mime });
}

// ───────────────────────────────────────────────────────────
// Jupiter proxy — adds API key server-side
// ───────────────────────────────────────────────────────────
async function proxyJupiter(req, res, jupPath) {
  const targetUrl = `${config.jupiterBaseUrl}${jupPath}`;

  // Collect request body for POST
  let body = null;
  if (req.method === 'POST') {
    body = await new Promise((resolve_, reject) => {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => resolve_(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  try {
    const upstream = await fetch(targetUrl, {
      method: req.method,
      headers: {
        'x-api-key': config.jupiterApiKey,
        'content-type': 'application/json',
      },
      body: body || undefined,
    });
    const text = await upstream.text();
    send(res, upstream.status, text, { 'content-type': 'application/json' });
  } catch (err) {
    sendJson(res, 502, { error: 'upstream', message: err.message });
  }
}

// ───────────────────────────────────────────────────────────
// Request router
// ───────────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    return send(res, 204, '');
  }

  const url = new URL(req.url, `http://localhost:${PORT}`);
  const path = url.pathname;

  // ─── Agent state endpoints ───
  if (path === '/api/state') {
    return sendJson(res, 200, {
      cycleCounter: getCycleCounter(),
      lastCycle: getLastCycle(),
      dcaCountdownSeconds: getDcaCountdown(),
      network: config.network,
      config: {
        dcaBaseAmount: config.dcaBaseAmount,
        dcaIntervalHours: config.dcaIntervalHours,
        signalIntervalMinutes: config.signalIntervalMinutes,
        signalPauseThreshold: config.signalPauseThreshold,
        signalAccelerateThreshold: config.signalAccelerateThreshold,
        tpPercent: config.tpPercent,
        slPercent: config.slPercent,
        targetTokenMint: config.targetTokenMint,
        walletAddress: config.walletAddress,
      },
    });
  }

  if (path === '/api/logs') {
    const limit = Math.min(500, parseInt(url.searchParams.get('limit') || '100', 10));
    const ring = log.getRing();
    return sendJson(res, 200, ring.slice(-limit));
  }

  if (path === '/api/orders') {
    return sendJson(res, 200, getOrders());
  }

  if (path === '/api/health') {
    return sendJson(res, 200, { ok: true, ts: Date.now() });
  }

  // ─── Jupiter proxy ───
  if (path.startsWith('/jup/')) {
    return proxyJupiter(req, res, path.slice(4) + url.search);
  }

  // ─── Static dashboard ───
  return serveStatic(req, res, path);
});

server.listen(PORT, '0.0.0.0', () => {
  log.ok(`🌐 Proxy + dashboard listening on port ${PORT}`);
  log.info(`   Dashboard:  http://localhost:${PORT}/`);
  log.info(`   API state:  http://localhost:${PORT}/api/state`);
  log.info(`   Jup proxy:  http://localhost:${PORT}/jup/<path>`);
});
