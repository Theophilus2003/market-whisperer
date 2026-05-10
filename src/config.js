// src/config.js — Centralized configuration loader
// Loads .env (if present) and exposes a frozen config object.
// All defaults match the PRD §3, §4.1, §4.2, §10.2.

import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

// Lightweight .env loader — avoids dotenv dependency
function loadEnvFile() {
  const envPath = resolve(process.cwd(), '.env');
  if (!existsSync(envPath)) return;
  const content = readFileSync(envPath, 'utf8');
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let value = trimmed.slice(eqIdx + 1).trim();
    // Strip surrounding quotes
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadEnvFile();

const num = (v, fallback) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
};

const int = (v, fallback) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
};

export const config = Object.freeze({
  // ── API credentials ────────────────────────────────
  jupiterApiKey: process.env.JUPITER_API_KEY || '',
  anthropicApiKey: process.env.ANTHROPIC_API_KEY || '',
  walletAddress: process.env.WALLET_ADDRESS || '',

  // ── DCA parameters ─────────────────────────────────
  dcaBaseAmount: num(process.env.DCA_BASE_AMOUNT, 35),
  dcaIntervalHours: num(process.env.DCA_INTERVAL_HOURS, 4),
  targetTokenMint: process.env.TARGET_TOKEN_MINT
    || 'So11111111111111111111111111111111111111112', // wSOL

  // ── Signal thresholds (PRD §8.1) ───────────────────
  signalPauseThreshold: num(process.env.SIGNAL_PAUSE_THRESHOLD, 30),
  signalAccelerateThreshold: num(process.env.SIGNAL_ACCELERATE_THRESHOLD, 65),
  maxDcaMultiplier: num(process.env.MAX_DCA_MULTIPLIER, 2.0),
  whaleThreshold: num(process.env.WHALE_THRESHOLD, 40),

  // ── OCO bracket (PRD §4.2 FR-005) ──────────────────
  tpPercent: num(process.env.TP_PERCENT, 9.6),
  slPercent: num(process.env.SL_PERCENT, 6.4),

  // ── Runtime ────────────────────────────────────────
  network: (process.env.NETWORK || 'devnet').toLowerCase(),
  signalIntervalMinutes: int(process.env.SIGNAL_INTERVAL_MINUTES, 15),
  claudeModel: process.env.CLAUDE_MODEL || 'claude-sonnet-4-6',
  proxyPort: int(process.env.PORT || process.env.PROXY_PORT, 3000),

  // ── Jupiter API base URLs ──────────────────────────
  jupiterBaseUrl: 'https://lite-api.jup.ag',
  jupiterProBaseUrl: 'https://api.jup.ag',
});

// Validation — fail fast at startup with clear messages
export function validateConfig() {
  const errors = [];
  if (!config.jupiterApiKey) {
    errors.push('JUPITER_API_KEY is required (get one at https://portal.jup.ag/)');
  }
  if (!config.anthropicApiKey) {
    errors.push('ANTHROPIC_API_KEY is required (get one at https://console.anthropic.com/)');
  }
  if (!config.walletAddress && config.network === 'mainnet') {
    errors.push('WALLET_ADDRESS is required for mainnet execution');
  }
  if (config.network !== 'mainnet' && config.network !== 'devnet') {
    errors.push(`NETWORK must be "mainnet" or "devnet", got "${config.network}"`);
  }
  if (config.tpPercent / config.slPercent < 1.3) {
    errors.push(
      `Risk/reward ratio must be ≥ 1.3:1 — current TP/SL = ${config.tpPercent}/${config.slPercent} = ${(config.tpPercent / config.slPercent).toFixed(2)}:1`
    );
  }
  return errors;
}
