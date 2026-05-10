// src/trade-executor.js — Swap + OCO bracket execution
//
// Implements PRD §3.2 stages 5 & 6:
//   • Swap V2 — actual buy via Jupiter aggregator
//   • Trigger API — TP and SL placement around the entry
//
// Devnet mode generates DEV-XXXXXX simulation order IDs (PRD §4.2 FR-006).
// Mainnet mode requires the user to sign each transaction in their wallet —
// the agent prepares the transactions and emits them; signing happens client-side.

import { config } from './config.js';
import { log } from './logger.js';
import {
  getSwapQuote,
  buildSwapTransaction,
  createTriggerOrder,
} from './jupiter.js';

// USDC mint on Solana mainnet
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

// In-memory order book — surfaced to dashboard via proxy
const orders = [];

function genDevId() {
  return 'DEV-' + Math.random().toString(36).slice(2, 8).toUpperCase();
}

function recordOrder(order) {
  orders.unshift({ ...order, ts: Date.now() });
  if (orders.length > 200) orders.length = 200;
}

export function getOrders() {
  return [...orders];
}

// ───────────────────────────────────────────────────────────
// Devnet path — simulate the full flow without real funds
// (PRD §4.2 FR-006)
// ───────────────────────────────────────────────────────────
async function executeDevnet({ buyAmountUsdc, tpPct, slPct, currentPrice }) {
  const buyId = genDevId();
  const tpId = genDevId();
  const slId = genDevId();

  const expectedTokens = currentPrice ? buyAmountUsdc / currentPrice : 0;
  const tpPrice = currentPrice ? currentPrice * (1 + tpPct / 100) : null;
  const slPrice = currentPrice ? currentPrice * (1 - slPct / 100) : null;

  log.trade(`[DEVNET] Simulated buy ${buyId}: $${buyAmountUsdc.toFixed(2)} USDC → ~${expectedTokens.toFixed(4)} tokens @ $${currentPrice?.toFixed(4)}`);
  log.trade(`[DEVNET] Simulated TP ${tpId} @ $${tpPrice?.toFixed(4)} (+${tpPct}%)`);
  log.trade(`[DEVNET] Simulated SL ${slId} @ $${slPrice?.toFixed(4)} (-${slPct}%)`);

  const result = {
    network: 'devnet',
    buyOrderId: buyId,
    tpOrderId: tpId,
    slOrderId: slId,
    buyAmountUsdc,
    expectedTokens,
    entryPrice: currentPrice,
    tpPrice,
    slPrice,
    tpPct,
    slPct,
    status: 'simulated',
  };
  recordOrder(result);
  return result;
}

// ───────────────────────────────────────────────────────────
// Mainnet path — prepare unsigned transactions
// (PRD §7.2: signing happens in wallet, never in agent)
// ───────────────────────────────────────────────────────────
async function executeMainnet({ buyAmountUsdc, tpPct, slPct, currentPrice }) {
  if (!config.walletAddress) {
    throw new Error('WALLET_ADDRESS required for mainnet execution');
  }

  // Convert USDC amount to base units (6 decimals)
  const amountBaseUnits = Math.floor(buyAmountUsdc * 1_000_000);

  // Stage 6: Get swap quote + build transaction
  log.trade(`[MAINNET] Quoting swap: $${buyAmountUsdc} USDC → ${config.targetTokenMint.slice(0, 8)}...`);
  const quote = await getSwapQuote({
    inputMint: USDC_MINT,
    outputMint: config.targetTokenMint,
    amount: amountBaseUnits,
    slippageBps: 50, // 0.5%
  });

  const swapTx = await buildSwapTransaction({
    quoteResponse: quote,
    userPublicKey: config.walletAddress,
  });

  const expectedOut = Number(quote.outAmount) / Math.pow(10, quote.outputDecimals || 9);
  const effectivePrice = buyAmountUsdc / expectedOut;

  log.trade(`[MAINNET] Swap prepared: ~${expectedOut.toFixed(4)} tokens @ effective $${effectivePrice.toFixed(4)}`);

  // Stage 5: Build OCO bracket triggers
  // Both legs are placed; whichever fills first, the other should be cancelled
  // by the agent's polling loop (PRD §12.2 — no fill webhooks).
  const tpPrice = effectivePrice * (1 + tpPct / 100);
  const slPrice = effectivePrice * (1 - slPct / 100);

  const tpTx = await createTriggerOrder({
    inputMint: config.targetTokenMint,
    outputMint: USDC_MINT,
    makingAmount: Math.floor(expectedOut * Math.pow(10, quote.outputDecimals || 9)),
    takingAmount: Math.floor(buyAmountUsdc * (1 + tpPct / 100) * 1_000_000),
    userPublicKey: config.walletAddress,
  }).catch(err => {
    log.warn(`TP leg prep failed: ${err.message}`);
    return null;
  });

  const slTx = await createTriggerOrder({
    inputMint: config.targetTokenMint,
    outputMint: USDC_MINT,
    makingAmount: Math.floor(expectedOut * Math.pow(10, quote.outputDecimals || 9)),
    takingAmount: Math.floor(buyAmountUsdc * (1 - slPct / 100) * 1_000_000),
    userPublicKey: config.walletAddress,
  }).catch(err => {
    log.warn(`SL leg prep failed: ${err.message}`);
    return null;
  });

  const result = {
    network: 'mainnet',
    buyTx: swapTx.transaction || swapTx.swapTransaction,
    tpTx: tpTx?.transaction,
    slTx: slTx?.transaction,
    tpOrderId: tpTx?.requestId || tpTx?.orderId,
    slOrderId: slTx?.requestId || slTx?.orderId,
    buyAmountUsdc,
    expectedTokens: expectedOut,
    entryPrice: effectivePrice,
    tpPrice,
    slPrice,
    tpPct,
    slPct,
    status: 'awaiting_signature',
  };
  recordOrder(result);
  log.trade('[MAINNET] All transactions prepared — wallet signature required to broadcast');
  return result;
}

// ───────────────────────────────────────────────────────────
// Public entry — routes by config.network
// ───────────────────────────────────────────────────────────
export async function executeTrade({ buyAmountUsdc, tpPct, slPct, currentPrice }) {
  if (buyAmountUsdc <= 0) {
    log.signal('Buy amount is 0 — skipping execution (paused)');
    return { skipped: true, reason: 'paused' };
  }

  try {
    if (config.network === 'devnet') {
      return await executeDevnet({ buyAmountUsdc, tpPct, slPct, currentPrice });
    } else {
      return await executeMainnet({ buyAmountUsdc, tpPct, slPct, currentPrice });
    }
  } catch (err) {
    log.err(`Trade execution failed: ${err.message}`);
    return { error: err.message };
  }
}
