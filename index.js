#!/usr/bin/env node
// index.js — Market Whisperer backend agent
// PRD §10.2 — single entry point, Node.js ≥ 18 (native fetch + ESM)
//
// Two timers run concurrently:
//   • Signal cycle every SIGNAL_INTERVAL_MINUTES (default 15min)
//     — polls markets, scores, logs. Refreshes the dashboard data.
//   • DCA buy cycle every DCA_INTERVAL_HOURS (default 4h)
//     — runs a fresh signal cycle AND executes a trade if not paused.

import { config, validateConfig } from './src/config.js';
import { log } from './src/logger.js';
import { runCycle, shouldExecuteBuy, setDcaCountdown } from './src/cycle.js';

const BANNER = `
╔═══════════════════════════════════════════════════════════╗
║  🔮  MARKET WHISPERER — Adaptive DCA Agent v1.0           ║
║      Prediction-market-driven · AI-scored · OCO-protected ║
╚═══════════════════════════════════════════════════════════╝
`;

// ───────────────────────────────────────────────────────────
// Boot
// ───────────────────────────────────────────────────────────
console.log(BANNER);

const errors = validateConfig();
if (errors.length > 0) {
  console.error('Configuration errors:');
  for (const e of errors) console.error(`  ✗ ${e}`);
  console.error('\nFix .env and try again. See .env.example for reference.');
  process.exit(1);
}

log.info(`Network:           ${config.network.toUpperCase()}${config.network === 'devnet' ? ' (simulation, no real funds)' : ' ⚠️  REAL FUNDS'}`);
log.info(`Target token:      ${config.targetTokenMint}`);
log.info(`DCA base amount:   $${config.dcaBaseAmount} USDC every ${config.dcaIntervalHours}h`);
log.info(`Signal interval:   every ${config.signalIntervalMinutes} minutes`);
log.info(`Pause threshold:   score < ${config.signalPauseThreshold}`);
log.info(`OCO bracket:       TP +${config.tpPercent}% / SL -${config.slPercent}% (${(config.tpPercent / config.slPercent).toFixed(2)}:1 R:R)`);
log.info(`Claude model:      ${config.claudeModel}`);
log.info(`Wallet:            ${config.walletAddress || '(not set — devnet only)'}`);

// ───────────────────────────────────────────────────────────
// Scheduler state
// ───────────────────────────────────────────────────────────
let lastBuyTs = 0;
let signalTimer = null;
let countdownTimer = null;

async function tick() {
  const isBuyCycle = shouldExecuteBuy(lastBuyTs, config.dcaIntervalHours);
  const cycle = await runCycle({ executeBuy: isBuyCycle });

  if (isBuyCycle && cycle && !cycle.error && cycle.trade && !cycle.trade.skipped) {
    lastBuyTs = Date.now();
  } else if (isBuyCycle && cycle?.action?.paused) {
    // Skip-and-retry: don't reset the clock when paused — try again next cycle
    log.signal('Buy cycle skipped (paused). Will retry next signal cycle.');
  }
}

function updateCountdown() {
  const intervalMs = config.dcaIntervalHours * 60 * 60 * 1000;
  const elapsed = Date.now() - lastBuyTs;
  const remaining = Math.max(0, intervalMs - elapsed);
  setDcaCountdown(Math.floor(remaining / 1000));
}

// ───────────────────────────────────────────────────────────
// Run first cycle immediately, then on interval
// ───────────────────────────────────────────────────────────
log.info('Running initial cycle...');
tick().catch(err => log.err(`Initial cycle threw: ${err.message}`));

const intervalMs = config.signalIntervalMinutes * 60 * 1000;
signalTimer = setInterval(() => {
  tick().catch(err => log.err(`Cycle threw: ${err.message}`));
}, intervalMs);

countdownTimer = setInterval(updateCountdown, 1000);
updateCountdown();

log.ok(`Agent running. Next cycle in ${config.signalIntervalMinutes}m. Ctrl+C to stop.`);

// ───────────────────────────────────────────────────────────
// Graceful shutdown (PRD §10.2 — non-fatal continue, fatal exit clean)
// ───────────────────────────────────────────────────────────
function shutdown(code = 0) {
  log.info('Shutting down...');
  if (signalTimer) clearInterval(signalTimer);
  if (countdownTimer) clearInterval(countdownTimer);
  process.exit(code);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('uncaughtException', err => {
  log.err(`Uncaught exception: ${err.message}`);
  log.err(err.stack);
  // Non-fatal continue per PRD NFR-004
});
process.on('unhandledRejection', reason => {
  log.err(`Unhandled rejection: ${reason}`);
});
