// src/signal-engine.js — Signal pipeline core
//
// Implements PRD §3.2 stages:
//   1. Prediction Markets Poll — track delta, not absolute odds
//   2. Token Health Check — manipulation filter
//   4. DCA Schedule Adjustment — score → multiplier mapping
//
// Plus the math-based fallback scorer required by PRD §4.1 FR-003
// when Claude API is unavailable.

import { config } from './config.js';
import { log } from './logger.js';
import { getPredictionMarkets, getTokenInfo } from './jupiter.js';

// ───────────────────────────────────────────────────────────
// Shift tracking — the directional signal value lives in
// MOVEMENT, not absolute odds (PRD §2.2)
// ───────────────────────────────────────────────────────────
const previousProbabilities = new Map(); // marketId -> { prob, ts }

function computeShifts(markets) {
  const now = Date.now();
  const enriched = markets.map(m => {
    const prev = previousProbabilities.get(m.id);
    const shift = prev ? (m.yesProbability - prev.prob) : 0;
    const ageMinutes = prev ? (now - prev.ts) / 60_000 : null;
    previousProbabilities.set(m.id, { prob: m.yesProbability, ts: now });
    return {
      ...m,
      shift,                        // signed delta in probability (0-1 scale)
      shiftPp: shift * 100,         // delta in percentage points
      ageMinutes,
      isNew: !prev,
    };
  });

  // Trim stale entries (> 24h) to prevent unbounded memory growth
  const cutoff = now - 24 * 60 * 60 * 1000;
  for (const [id, entry] of previousProbabilities) {
    if (entry.ts < cutoff) previousProbabilities.delete(id);
  }

  return enriched;
}

// ───────────────────────────────────────────────────────────
// Composite shift score weighted by volume (PRD §4.1 FR-001)
// Returns a value in roughly [-1, 1]
// ───────────────────────────────────────────────────────────
function compositeShiftScore(markets) {
  const valid = markets.filter(m => !m.isNew && Number.isFinite(m.shift));
  if (valid.length === 0) return { score: 0, totalVolume: 0, sampleSize: 0 };

  const totalVolume = valid.reduce((s, m) => s + (m.volume || 1), 0);
  if (totalVolume === 0) return { score: 0, totalVolume: 0, sampleSize: valid.length };

  // Volume-weighted average shift, scaled to [-1, 1]
  // Multiply by 5 because a 20pp shift is already extreme
  const weighted = valid.reduce((s, m) => {
    const w = (m.volume || 1) / totalVolume;
    return s + (m.shift * w);
  }, 0);

  return {
    score: Math.max(-1, Math.min(1, weighted * 5)),
    totalVolume,
    sampleSize: valid.length,
    bullishCount: valid.filter(m => m.shift > 0.02).length,
    bearishCount: valid.filter(m => m.shift < -0.02).length,
  };
}

// ───────────────────────────────────────────────────────────
// Stage 1+2: Gather all signal inputs
// ───────────────────────────────────────────────────────────
export async function gatherSignals() {
  const [{ source, markets: rawMarkets }, tokenInfo] = await Promise.all([
    getPredictionMarkets({ limit: 20 }),
    getTokenInfo(config.targetTokenMint),
  ]);

  const markets = computeShifts(rawMarkets);
  const composite = compositeShiftScore(markets);

  // Whale flag (PRD §4.1 FR-002)
  const whaleFlag = tokenInfo.topHolderPct > config.whaleThreshold;
  if (whaleFlag) {
    log.warn(`Whale flag active: top holder pct ${tokenInfo.topHolderPct.toFixed(1)}% > ${config.whaleThreshold}%`);
  }

  return {
    source,
    markets,
    composite,
    tokenInfo,
    whaleFlag,
  };
}

// ───────────────────────────────────────────────────────────
// Math-based fallback scorer (PRD §4.1 FR-003)
// Used when Claude API is unavailable / 429 / malformed response
// ───────────────────────────────────────────────────────────
export function fallbackScore({ composite, tokenInfo, whaleFlag }) {
  // Base score 50 (neutral)
  let score = 50;

  // Composite shift contributes ±25 points
  score += composite.score * 25;

  // Organic score adjustment: <40 hurts, >70 helps (max ±10)
  const organicDelta = Math.max(-10, Math.min(10, (tokenInfo.organicScore - 50) / 2.5));
  score += organicDelta;

  // Bullish:bearish market ratio adjustment (max ±10)
  const totalDirectional = composite.bullishCount + composite.bearishCount;
  if (totalDirectional > 0) {
    const ratio = (composite.bullishCount - composite.bearishCount) / totalDirectional;
    score += ratio * 10;
  }

  score = Math.max(0, Math.min(100, score));

  // Multiplier mapping per PRD §8.1
  let multi;
  let direction;
  if (score < config.signalPauseThreshold) {
    multi = 0;
    direction = 'BEARISH';
  } else if (score < 50) {
    multi = 0.5 + (score - config.signalPauseThreshold) / (50 - config.signalPauseThreshold) * 0.3;
    direction = 'BEARISH';
  } else if (score < 70) {
    multi = 1.0 + (score - 50) / 20 * 0.3;
    direction = 'NEUTRAL';
  } else {
    multi = 1.4 + (score - 70) / 30 * 0.6;
    direction = 'BULLISH';
  }

  // Whale override (PRD §4.1 FR-002, §8.1)
  if (whaleFlag && multi > 0.8) multi = 0.8;

  multi = Math.max(0, Math.min(config.maxDcaMultiplier, multi));

  return {
    score: Math.round(score),
    dir: direction,
    conf: 'MEDIUM',
    multi: Number(multi.toFixed(2)),
    tpPct: config.tpPercent,
    slPct: config.slPercent,
    reasoning: `Math fallback: composite shift ${composite.score.toFixed(2)}, organic ${tokenInfo.organicScore}, ${composite.bullishCount}B/${composite.bearishCount}b markets${whaleFlag ? ', whale capped' : ''}.`,
    source: 'fallback',
  };
}

// ───────────────────────────────────────────────────────────
// Stage 4: Apply score → final DCA action
// Validates and clamps Claude's output before any trade fires.
// ───────────────────────────────────────────────────────────
export function buildDcaAction(claudeOutput, { whaleFlag }) {
  // Clamp all values to safe ranges (PRD §4.1 FR-003)
  let score = Math.max(0, Math.min(100, Number(claudeOutput.score) || 0));
  let multi = Math.max(0, Math.min(config.maxDcaMultiplier, Number(claudeOutput.multi) || 0));
  let tpPct = Math.max(5, Math.min(15, Number(claudeOutput.tpPct) || config.tpPercent));
  let slPct = Math.max(3, Math.min(10, Number(claudeOutput.slPct) || config.slPercent));

  // Hard pause below threshold (PRD §4.2 FR-004)
  if (score < config.signalPauseThreshold) {
    multi = 0;
  }

  // Whale override (PRD §8.1)
  if (whaleFlag && multi > 0.8) multi = 0.8;

  const buyAmount = config.dcaBaseAmount * multi;

  return {
    score,
    direction: claudeOutput.dir || 'NEUTRAL',
    confidence: claudeOutput.conf || 'MEDIUM',
    multiplier: Number(multi.toFixed(2)),
    buyAmount: Number(buyAmount.toFixed(2)),
    tpPct,
    slPct,
    reasoning: claudeOutput.reasoning || '',
    paused: multi === 0,
    whaleFlagApplied: whaleFlag && multi <= 0.8,
    source: claudeOutput.source || 'claude',
  };
}
