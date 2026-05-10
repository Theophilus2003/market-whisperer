// src/jupiter.js — Jupiter API client
//
// Wraps all 6 Jupiter API products documented in PRD §6.
// Critical gotchas from the DX Report (PRD §6 sidebar):
//   • Auth header MUST be lowercase "x-api-key" (uppercase silently fails)
//   • Price API v3: field renamed `price` → `usdPrice`
//   • Tokens API v2 returns ARRAY even for single mint
//   • Prediction Markets prices are in native units ÷ 1,000,000
//   • Recurring API has no PATCH — must cancel + recreate
//   • No fill webhooks anywhere — polling only

import { config } from './config.js';
import { log } from './logger.js';

const BASE = config.jupiterBaseUrl;

// ───────────────────────────────────────────────────────────
// Core fetch wrapper
// ───────────────────────────────────────────────────────────
async function jupFetch(path, opts = {}) {
  const url = path.startsWith('http') ? path : `${BASE}${path}`;
  const headers = {
    'x-api-key': config.jupiterApiKey, // lowercase required
    'content-type': 'application/json',
    ...(opts.headers || {}),
  };

  let response;
  try {
    response = await fetch(url, { ...opts, headers });
  } catch (err) {
    throw new Error(`Jupiter network error (${path}): ${err.message}`);
  }

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Jupiter ${response.status} on ${path}: ${text.slice(0, 200)}`);
  }

  // Some endpoints return empty body on success
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// ───────────────────────────────────────────────────────────
// Price API v3 (PRD §6)
// GET /price/v3?ids={comma-separated-mints}
// Field: usdPrice (NOT price)
// ───────────────────────────────────────────────────────────
export async function getPrices(mints) {
  const ids = Array.isArray(mints) ? mints.join(',') : mints;
  const data = await jupFetch(`/price/v3?ids=${encodeURIComponent(ids)}`);
  // Returns { [mint]: { usdPrice, blockId, decimals, priceChange24h } }
  // Normalize to numeric prices keyed by mint
  const out = {};
  for (const [mint, info] of Object.entries(data)) {
    if (info && typeof info === 'object') {
      out[mint] = {
        usdPrice: Number(info.usdPrice ?? 0),
        priceChange24h: Number(info.priceChange24h ?? 0),
        decimals: info.decimals ?? 9,
      };
    }
  }
  return out;
}

// ───────────────────────────────────────────────────────────
// Tokens API v2 (PRD §6)
// GET /tokens/v2/search?query={mint}
// Returns ARRAY — sum stats24h.buy + stats24h.sell for volume
// ───────────────────────────────────────────────────────────
export async function getTokenInfo(mint) {
  const data = await jupFetch(`/tokens/v2/search?query=${encodeURIComponent(mint)}`);
  if (!Array.isArray(data) || data.length === 0) {
    throw new Error(`No token data returned for ${mint}`);
  }
  const tok = data[0];
  const buy = Number(tok?.stats24h?.buyVolume ?? tok?.stats24h?.buy ?? 0);
  const sell = Number(tok?.stats24h?.sellVolume ?? tok?.stats24h?.sell ?? 0);
  const volume24h = buy + sell;

  return {
    mint: tok.id || mint,
    symbol: tok.symbol,
    name: tok.name,
    organicScore: Number(tok.organicScore ?? 50),
    holderCount: Number(tok.holderCount ?? 0),
    topHolderPct: Number(tok.topHoldersPercentage ?? tok.topHolderPct ?? 0),
    volume24h,
    priceChange24h: Number(tok.priceChange24h ?? 0),
    raw: tok,
  };
}

// ───────────────────────────────────────────────────────────
// Prediction Markets API (PRD §6)
// GET /prediction/v1/events
//
// Two main shapes coexist in Jupiter's response:
//
//  A) "Polymarket-wrapped" events — multi-outcome (e.g. $120k / $130k / $150k):
//       event = { eventId, metadata: { title }, markets: [{ marketId, title, ... }] }
//
//  B) "Degen Up or Down" binaries — short-window 5m/15m markets:
//       event = { eventId, metadata: { title: "BNB Up or Down 15m" }, markets: [
//         { marketId, title: "Up", price, ... },
//         { marketId, title: "Down", price, ... }
//       ] }
//
// We render BOTH on the dashboard. For Degen-style we surface the Up/Down prices
// as a single card; for multi-outcome we keep one row per outcome.
// ───────────────────────────────────────────────────────────
let _predDebugLogged = false;

export async function getPredictionMarkets({ limit = 50 } = {}) {
  let data;
  try {
    data = await jupFetch(`/prediction/v1/events?limit=${limit}`);
  } catch (err) {
    log.warn('Prediction Markets API failed, using fallback', { error: err.message });
    return { source: 'fallback', markets: getFallbackMarkets() };
  }

  const events = Array.isArray(data) ? data : (data.events || data.data || data.markets || []);

  // One-time debug: log enough of the inner market to see where prices live
  if (!_predDebugLogged && events[0]) {
    _predDebugLogged = true;
    try {
      const ev = events[0];
      log.info(`Pred event keys: [${Object.keys(ev).join(', ')}]`);
      const inner = Array.isArray(ev.markets) ? ev.markets[0] : null;
      if (inner) {
        log.info(`Pred market[0] keys: [${Object.keys(inner).join(', ')}]`);
        log.info(`Pred market[0] JSON: ${JSON.stringify(inner).slice(0, 1200)}`);
      }
    } catch (e) {
      log.warn(`Pred sample logging failed: ${e.message}`);
    }
  }

  const rows = [];
  for (const ev of events) {
    if (ev?.isActive === false) continue;

    const headline = ev?.metadata?.title || ev?.title || ev?.metadata?.slug || '';
    const innerMarkets = Array.isArray(ev?.markets) ? ev.markets : [];
    if (innerMarkets.length === 0) continue;

    // ── Detect Degen "Up or Down" pattern ──
    // The event title is like "BNB Up or Down 15m" and innerMarkets has Up + Down legs.
    const isDegen = /up\s*or\s*down/i.test(headline) || hasUpAndDown(innerMarkets);

    if (isDegen) {
      const upLeg = findLeg(innerMarkets, ['up', 'yes']);
      const downLeg = findLeg(innerMarkets, ['down', 'no']);
      // Skip if either leg isn't open
      if (!isLegOpen(upLeg) && !isLegOpen(downLeg)) continue;

      const upPrice = extractPrice(upLeg);
      const downPrice = extractPrice(downLeg);
      const symbol = parseSymbolFromTitle(headline);
      const timeframe = parseTimeframeFromTitle(headline);
      const volume = parseVolume(ev.volume24hr ?? ev.volumeUsd ?? 0);

      rows.push({
        id: ev.eventId || `degen-${symbol}-${timeframe}`,
        kind: 'degen',
        question: headline || `${symbol} Up or Down ${timeframe}`,
        symbol,
        timeframe,
        upPrice,                   // 0–1 probability
        downPrice,                 // 0–1 probability
        upPriceCents: Math.round(upPrice * 100),
        downPriceCents: Math.round(downPrice * 100),
        yesProbability: upPrice,   // for back-compat with signal engine
        volume,
        endsAt: upLeg?.closeTime || downLeg?.closeTime || null,
        isLive: ev?.isLive === true || isLegOpen(upLeg) || isLegOpen(downLeg),
        raw: { event: ev, up: upLeg, down: downLeg },
      });
      continue;
    }

    // ── Standard Polymarket-style ──
    for (const m of innerMarkets) {
      if (!isLegOpen(m)) continue;
      const outcomeLabel = m.title || m.name || m.outcome || '';
      const isBinaryYesNo = innerMarkets.length === 1 || /^yes$/i.test(outcomeLabel);
      const question = isBinaryYesNo
        ? (headline || outcomeLabel || 'Unknown')
        : (headline ? `${headline} — ${outcomeLabel}` : outcomeLabel || 'Unknown');

      rows.push({
        id: m.marketId || `${ev.eventId}-${outcomeLabel}`.slice(0, 64),
        kind: 'standard',
        question,
        symbol: parseSymbolFromTitle(headline),
        yesProbability: extractPrice(m),
        volume: parseVolume(m.volumeUsd ?? m.volume24hr ?? ev.volume24hr ?? ev.volumeUsd ?? 0),
        endsAt: m.closeTime || ev?.metadata?.closeTime || null,
        isLive: ev?.isLive === true,
        raw: { event: ev, market: m },
      });
    }
  }

  return { source: 'jupiter', markets: rows };
}

// ─── helpers for parsing event/market shape ───
function hasUpAndDown(markets) {
  const titles = markets.map(m => String(m?.title || m?.name || m?.outcome || '').toLowerCase());
  return titles.some(t => t === 'up') && titles.some(t => t === 'down');
}

function findLeg(markets, labels) {
  for (const m of markets) {
    const t = String(m?.title || m?.name || m?.outcome || '').toLowerCase();
    if (labels.includes(t)) return m;
  }
  return null;
}

function isLegOpen(m) {
  if (!m) return false;
  if (m.status && !['open', 'active', 'live'].includes(String(m.status).toLowerCase())) return false;
  if (m.result != null && m.result !== '') return false;
  return true;
}

function parseSymbolFromTitle(title) {
  if (!title) return '·';
  const t = String(title).toUpperCase();
  // match a leading ticker before "Up", "Down", or whitespace
  const m = t.match(/\b(BTC|ETH|SOL|JUP|BNB|XRP|DOGE|HYPE|AVAX|MATIC|LINK|ADA|DOT|TRX|TON|SHIB|PEPE|WIF|BONK)\b/);
  if (m) return m[1];
  // first word fallback
  const first = t.split(/\s+/)[0];
  return first.length <= 6 ? first : '·';
}

function parseTimeframeFromTitle(title) {
  if (!title) return '';
  const m = String(title).match(/(\d+\s*(?:m|h|d|min|hour|day)\b)/i);
  return m ? m[1].replace(/\s+/g, '').toLowerCase() : '';
}

// Pick the first defined value from a list of candidate keys
function pickFirst(obj, keys) {
  for (const k of keys) {
    const v = obj?.[k];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

// Extract a price/probability (0–1) from a market leg.
// Tries every plausible field and normalizes whichever encoding it finds.
function extractPrice(m) {
  if (!m) return 0;

  let raw = pickFirst(m, [
    'yesProbability', 'yes_probability', 'yesProb', 'yes_prob',
    'probability', 'prob', 'impliedProbability', 'implied_probability',
    'lastPrice', 'last_price', 'lastTradePrice', 'last_trade_price',
    'midPrice', 'mid_price', 'mid', 'markPrice', 'mark_price',
    'yesPrice', 'yes_price', 'yesBid', 'yes_bid',
    'price', 'usdPrice', 'currentPrice', 'current_price',
  ]);
  if (raw !== undefined) return normalizePrice(Number(raw));

  // Outcomes nested array
  const outcomes = m?.outcomes || m?.tokens || m?.legs || [];
  if (Array.isArray(outcomes) && outcomes.length) {
    const yes = outcomes.find(o => {
      const label = String(o?.name || o?.outcome || o?.label || o?.title || o?.side || '').toUpperCase();
      return label === 'YES' || label === 'UP' || label.startsWith('YES');
    }) || outcomes[0];
    raw = pickFirst(yes, ['price', 'lastPrice', 'probability', 'prob', 'usdPrice', 'yesPrice', 'mid', 'midPrice']);
    if (raw !== undefined) return normalizePrice(Number(raw));
  }

  return 0;
}

function normalizeProb(n) {
  if (!Number.isFinite(n)) return 0;
  if (n > 1 && n <= 100) return n / 100;
  return Math.max(0, Math.min(1, n));
}

// Polymarket prices come in several flavors; normalize all to 0–1.
//   • 0.0 – 1.0   → already a probability, use as-is
//   • 1.01 – 100  → percentage / cents, divide by 100
//   • > 1000      → native units ÷ 1,000,000 (Jupiter's stated convention)
function normalizePrice(n) {
  if (!Number.isFinite(n)) return 0;
  if (n > 1000) return Math.max(0, Math.min(1, n / 1_000_000));
  if (n > 1 && n <= 100) return n / 100;
  return Math.max(0, Math.min(1, n));
}

// Volume strings sometimes carry implied decimals. Heuristic scaling.
function parseVolume(v) {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n > 1e10) return n / 1e6;
  return n;
}

// Curated proxy markets (PRD §4.1 FR-001 — fallback requirement)
function getFallbackMarkets() {
  return [
    { id: 'fb-sol-200', question: 'Will SOL reach $200 this month?', yesProbability: 0.42, volume: 50000, fallback: true },
    { id: 'fb-btc-100k', question: 'Will BTC stay above $100k this week?', yesProbability: 0.68, volume: 250000, fallback: true },
    { id: 'fb-eth-flip', question: 'Will ETH outperform SOL this week?', yesProbability: 0.31, volume: 30000, fallback: true },
    { id: 'fb-jup-2', question: 'Will JUP reach $2 this month?', yesProbability: 0.27, volume: 15000, fallback: true },
  ];
}

// ───────────────────────────────────────────────────────────
// Recurring API — DCA schedule creation (PRD §6)
// POST /recurring/v1/createOrder
// No PATCH — cancel + recreate to update amount
// ───────────────────────────────────────────────────────────
export async function createRecurringOrder({
  inputMint,
  outputMint,
  inAmount,
  intervalSeconds,
  numberOfOrders,
  userPublicKey,
}) {
  return jupFetch('/recurring/v1/createOrder', {
    method: 'POST',
    body: JSON.stringify({
      user: userPublicKey,
      inputMint,
      outputMint,
      params: {
        inAmount: String(inAmount),
        interval: String(intervalSeconds),
        numberOfOrders: String(numberOfOrders),
      },
    }),
  });
}

export async function cancelRecurringOrder({ orderId, userPublicKey }) {
  return jupFetch('/recurring/v1/cancelOrder', {
    method: 'POST',
    body: JSON.stringify({ order: orderId, user: userPublicKey }),
  });
}

// ───────────────────────────────────────────────────────────
// Trigger API — OCO bracket placement (PRD §4.2 FR-005)
// POST /trigger/v1/createOrder
// Wallet signing required for each leg
// ───────────────────────────────────────────────────────────
export async function createTriggerOrder({
  inputMint,
  outputMint,
  makingAmount,
  takingAmount,
  userPublicKey,
  expiredAt,
}) {
  return jupFetch('/trigger/v1/createOrder', {
    method: 'POST',
    body: JSON.stringify({
      inputMint,
      outputMint,
      maker: userPublicKey,
      payer: userPublicKey,
      params: {
        makingAmount: String(makingAmount),
        takingAmount: String(takingAmount),
        ...(expiredAt ? { expiredAt: String(expiredAt) } : {}),
      },
    }),
  });
}

// ───────────────────────────────────────────────────────────
// Swap V2 — actual buy execution (PRD §3.2 step 6)
// Aggregates across all Solana DEXes with MEV protection
// ───────────────────────────────────────────────────────────
export async function getSwapQuote({ inputMint, outputMint, amount, slippageBps = 50 }) {
  const params = new URLSearchParams({
    inputMint,
    outputMint,
    amount: String(amount),
    slippageBps: String(slippageBps),
  });
  return jupFetch(`/swap/v1/quote?${params}`);
}

export async function buildSwapTransaction({ quoteResponse, userPublicKey }) {
  return jupFetch('/swap/v2/order', {
    method: 'POST',
    body: JSON.stringify({
      quoteResponse,
      userPublicKey,
      wrapAndUnwrapSol: true,
    }),
  });
}
