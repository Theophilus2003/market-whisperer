// src/claude-scorer.js — Claude AI signal scoring (PRD §3.2 stage 3, §8.2)
//
// Sends the structured prompt described in PRD §8.2 to Claude and parses
// the strict JSON response. Validation/clamping happens downstream in
// signal-engine.js → buildDcaAction().
//
// Falls through to the math-based fallback on any error, malformed JSON,
// or rate limit (429).

import Anthropic from '@anthropic-ai/sdk';
import { config } from './config.js';
import { log } from './logger.js';
import { fallbackScore } from './signal-engine.js';

let client = null;
function getClient() {
  if (!client) {
    client = new Anthropic({ apiKey: config.anthropicApiKey });
  }
  return client;
}

// ───────────────────────────────────────────────────────────
// Prompt builder — PRD §8.2 contract
// ───────────────────────────────────────────────────────────
function buildPrompt({ markets, composite, tokenInfo, whaleFlag, currentPrice }) {
  const topMarkets = markets
    .slice()
    .sort((a, b) => Math.abs(b.shift || 0) - Math.abs(a.shift || 0))
    .slice(0, 5)
    .map(m => `  • "${m.question}" — YES ${(m.yesProbability * 100).toFixed(1)}% (${m.shiftPp >= 0 ? '+' : ''}${m.shiftPp.toFixed(1)}pp shift, vol $${Math.round(m.volume).toLocaleString()})`)
    .join('\n');

  return `You are a signal scorer for an automated DCA trading agent on Solana.

You receive prediction market data and on-chain token health. You output a JSON signal that determines how aggressively to buy.

═══ PREDICTION MARKETS ═══
Total markets polled: ${markets.length}
Bullish (>2pp positive shift): ${composite.bullishCount}
Bearish (<-2pp shift): ${composite.bearishCount}
Composite shift score: ${composite.score.toFixed(3)} (range -1 to 1, weighted by volume)

Top markets by shift magnitude:
${topMarkets || '  (none)'}

═══ TOKEN HEALTH (target: ${tokenInfo.symbol || 'token'}) ═══
Current price: $${currentPrice?.toFixed(4) ?? 'unknown'}
Organic score: ${tokenInfo.organicScore}/100 (>70 = real users, <40 = bot-heavy)
24h volume: $${Math.round(tokenInfo.volume24h).toLocaleString()}
Holder count: ${tokenInfo.holderCount.toLocaleString()}
Top holder concentration: ${tokenInfo.topHolderPct.toFixed(1)}%
Whale risk flag: ${whaleFlag ? 'YES — multiplier capped at 0.8×' : 'no'}

═══ SCORING GUIDE ═══
0-29 BEARISH (paused) — strong negative shifts, weak organic, or major whale risk
30-49 CAUTIOUS (0.5-0.8×) — mixed/weak signals
50-69 NEUTRAL (1.0-1.3×) — balanced or stable
70-100 BULLISH (1.4-2.0×) — strong positive shifts + healthy organic

Movement matters more than absolute odds. A +10pp shift in 15min is far more actionable than odds that have sat at 65% for weeks.

═══ OUTPUT ═══
Return ONLY valid JSON. No prose, no markdown fences. Schema:

{"score":0-100,"dir":"BULLISH|NEUTRAL|BEARISH","conf":"HIGH|MEDIUM|LOW","multi":0.0-2.0,"tpPct":5-15,"slPct":3-10,"reasoning":"2-3 plain English sentences explaining the score"}`;
}

// ───────────────────────────────────────────────────────────
// JSON extraction — tolerant of fenced output even though
// we ask for raw JSON
// ───────────────────────────────────────────────────────────
function extractJson(text) {
  if (!text) return null;
  // Strip code fences
  const stripped = text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/, '')
    .trim();
  // Find first { ... } block
  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) return null;
  const candidate = stripped.slice(start, end + 1);
  try {
    return JSON.parse(candidate);
  } catch {
    return null;
  }
}

// ───────────────────────────────────────────────────────────
// Validate Claude's response shape before trusting it
// ───────────────────────────────────────────────────────────
function isValidShape(obj) {
  if (!obj || typeof obj !== 'object') return false;
  if (typeof obj.score !== 'number') return false;
  if (typeof obj.multi !== 'number') return false;
  if (!['BULLISH', 'NEUTRAL', 'BEARISH'].includes(obj.dir)) return false;
  return true;
}

// ───────────────────────────────────────────────────────────
// Main scoring function (PRD §3.2 stage 3)
// ───────────────────────────────────────────────────────────
export async function scoreWithClaude(signals, currentPrice) {
  const promptStart = Date.now();
  const prompt = buildPrompt({ ...signals, currentPrice });

  try {
    const c = getClient();
    const response = await c.messages.create({
      model: config.claudeModel,
      max_tokens: 400,
      messages: [{ role: 'user', content: prompt }],
    });

    const text = response.content
      .filter(b => b.type === 'text')
      .map(b => b.text)
      .join('\n');

    const parsed = extractJson(text);
    if (!isValidShape(parsed)) {
      log.warn('Claude response failed validation, using fallback', { text: text.slice(0, 200) });
      return { ...fallbackScore(signals), source: 'fallback' };
    }

    log.ai(`Claude scored in ${Date.now() - promptStart}ms`, {
      score: parsed.score,
      dir: parsed.dir,
      multi: parsed.multi,
    });

    return { ...parsed, source: 'claude' };
  } catch (err) {
    const isRateLimit = err.status === 429 || /rate.?limit/i.test(err.message || '');
    if (isRateLimit) {
      log.fallback('Claude rate-limited (429), using math fallback');
    } else {
      log.fallback(`Claude error: ${err.message}, using math fallback`);
    }
    return { ...fallbackScore(signals), source: 'fallback' };
  }
}
