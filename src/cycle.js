// src/cycle.js — 6-stage signal pipeline orchestrator (PRD §3.2)
//
// Wires together:
//   1. gatherSignals()      — prediction markets + token health
//   2. (above)               — included in stage 1
//   3. scoreWithClaude()    — AI signal scoring
//   4. buildDcaAction()     — clamp + DCA mapping
//   5. executeTrade()        — OCO bracket placement
//   6. executeTrade()        — swap execution (combined w/ 5)
//
// One full cycle returns a snapshot consumed by the dashboard
// (see /state endpoint in proxy.js).

import { config } from './config.js';
import { log } from './logger.js';
import { gatherSignals, buildDcaAction } from './signal-engine.js';
import { scoreWithClaude } from './claude-scorer.js';
import { executeTrade } from './trade-executor.js';
import { getPrices } from './jupiter.js';

let lastCycle = null;
let cycleCounter = 0;
let dcaCountdown = 0;

export function getLastCycle() {
  return lastCycle;
}

export function getCycleCounter() {
  return cycleCounter;
}

export function getDcaCountdown() {
  return dcaCountdown;
}

// ───────────────────────────────────────────────────────────
// Single cycle — runs every SIGNAL_INTERVAL_MINUTES
// ───────────────────────────────────────────────────────────
export async function runCycle({ executeBuy = false } = {}) {
  const cycleId = ++cycleCounter;
  const startTime = Date.now();
  log.cycle(`─── Cycle ${cycleId} starting (${config.network}) ───`);

  try {
    // Stage 1+2: Signals (parallelized inside gatherSignals)
    const signals = await gatherSignals();
    log.signal(`Markets: ${signals.markets.length} (source: ${signals.source}), composite shift: ${signals.composite.score.toFixed(3)}`);
    log.signal(`Token: organic=${signals.tokenInfo.organicScore}, holders=${signals.tokenInfo.holderCount}, top%=${signals.tokenInfo.topHolderPct.toFixed(1)}`);

    // Get current price for context + execution sizing
    const prices = await getPrices([config.targetTokenMint]).catch(() => ({}));
    const currentPrice = prices[config.targetTokenMint]?.usdPrice || 0;
    log.signal(`Current target price: $${currentPrice.toFixed(4)}`);

    // Stage 3: Claude scoring (with fallback baked in)
    const claudeOutput = await scoreWithClaude(signals, currentPrice);
    log.ai(`Score=${claudeOutput.score} dir=${claudeOutput.dir} multi=${claudeOutput.multi} (${claudeOutput.source})`);
    log.ai(`Reasoning: ${claudeOutput.reasoning}`);

    // Stage 4: Clamp + DCA action
    const action = buildDcaAction(claudeOutput, { whaleFlag: signals.whaleFlag });

    if (action.paused) {
      log.signal(`⏸  PAUSED — score ${action.score} below threshold ${config.signalPauseThreshold}`);
    } else {
      log.signal(`▶  Action: buy $${action.buyAmount} (${action.multiplier}× base) | TP +${action.tpPct}% / SL -${action.slPct}%`);
    }

    // Stage 5+6: Execute (only if this is a buy cycle)
    let trade = null;
    if (executeBuy) {
      trade = await executeTrade({
        buyAmountUsdc: action.buyAmount,
        tpPct: action.tpPct,
        slPct: action.slPct,
        currentPrice,
      });
    } else {
      log.cycle('Signal-only cycle (no buy this interval)');
    }

    const duration = Date.now() - startTime;
    log.cycle(`✓ Cycle ${cycleId} complete in ${duration}ms`);

    lastCycle = {
      cycleId,
      ts: Date.now(),
      duration,
      currentPrice,
      signals: {
        source: signals.source,
        marketCount: signals.markets.length,
        markets: signals.markets.slice(0, 10), // top 10 for dashboard
        composite: signals.composite,
        tokenInfo: {
          symbol: signals.tokenInfo.symbol,
          organicScore: signals.tokenInfo.organicScore,
          holderCount: signals.tokenInfo.holderCount,
          topHolderPct: signals.tokenInfo.topHolderPct,
          volume24h: signals.tokenInfo.volume24h,
        },
        whaleFlag: signals.whaleFlag,
      },
      claude: claudeOutput,
      action,
      trade,
    };
    return lastCycle;
  } catch (err) {
    log.err(`Cycle ${cycleId} failed: ${err.message}`);
    log.err(err.stack?.split('\n').slice(0, 3).join(' | '));
    return { cycleId, error: err.message, ts: Date.now() };
  }
}

// ───────────────────────────────────────────────────────────
// DCA timer — fires a "buy cycle" every dcaIntervalHours
// Independent of the signal-only cycles (which run every 15min)
// ───────────────────────────────────────────────────────────
export function shouldExecuteBuy(lastBuyTs, intervalHours) {
  const intervalMs = intervalHours * 60 * 60 * 1000;
  return !lastBuyTs || (Date.now() - lastBuyTs) >= intervalMs;
}

export function setDcaCountdown(seconds) {
  dcaCountdown = seconds;
}
