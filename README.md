# 🔮 Market Whisperer

**Prediction-market-driven adaptive DCA agent with AI scoring and OCO bracket protection on Solana.**

Buys more when crowd conviction is rising, pauses when fearful, and brackets every entry with automatic Take Profit / Stop Loss orders. Routes through Jupiter for best price across all Solana DEXes.

---

## What it does

Every 15 minutes the agent runs a 6-stage pipeline:

1. **Polls prediction markets** — tracks the *shift* in YES probability, not absolute odds
2. **Checks token health** — organic score, holders, whale concentration (manipulation filter)
3. **Asks Claude** — synthesizes both data streams into a 0–100 confidence score
4. **Adjusts DCA** — score < 30 pauses; 70+ accelerates up to 2× base amount
5. **Places OCO bracket** — TP +9.6% / SL -6.4% (1.5:1 R:R) on every buy
6. **Executes swap** — through Jupiter aggregator with MEV protection

When score < 30 → buying pauses entirely. When ≥ 70 → buying accelerates up to 2× base. Whale concentration > 40% caps the multiplier at 0.8× regardless of score.

---

## Quick start

### 1. Install

```bash
npm install
```

### 2. Configure

```bash
cp .env.example .env
```

Edit `.env` and add:
- `JUPITER_API_KEY` — get one at [portal.jup.ag](https://portal.jup.ag/)
- `ANTHROPIC_API_KEY` — get one at [console.anthropic.com](https://console.anthropic.com/)
- `WALLET_ADDRESS` — your Solana wallet public address (mainnet only)

Defaults are safe (devnet mode, $35 base amount, every 4 hours). Read `.env.example` for everything tunable.

### 3. Run

One command runs both the agent and the dashboard:

```bash
npm start
```

Then open **http://localhost:3000**.

If you want them as separate processes (e.g. agent on a server, dashboard locally):

```bash
# Terminal 1 — the agent only
node index.js

# Terminal 2 — the dashboard + Jupiter CORS proxy only
node proxy.js
```

Note: when run separately, the dashboard will show prices and Jupiter data but not live agent state — the agent's pipeline state lives in its own process.

---

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│  index.js  (agent)                                      │
│  ┌──────────┐    ┌──────────┐    ┌──────────────────┐ │
│  │ scheduler│───►│  cycle.js│───►│  signal-engine.js│ │
│  │ (15 min) │    │          │    │  (poll + health) │ │
│  └──────────┘    └──────────┘    └──────────────────┘ │
│                       │                  │              │
│                       ▼                  ▼              │
│                  ┌──────────────┐   ┌──────────┐       │
│                  │claude-scorer │   │jupiter.js│       │
│                  │.js (AI score)│   │(API wrap)│       │
│                  └──────────────┘   └──────────┘       │
│                       │                                 │
│                       ▼                                 │
│                  ┌─────────────────┐                    │
│                  │trade-executor.js│                    │
│                  │ (swap + OCO)    │                    │
│                  └─────────────────┘                    │
└─────────────────────────────────────────────────────────┘
                       │
                       │ (shared logger ring buffer)
                       │
┌──────────────────────▼──────────────────────────────────┐
│  proxy.js  (dashboard backend + CORS bypass)            │
│  • /api/state    — last cycle snapshot                  │
│  • /api/logs     — rolling log buffer                   │
│  • /api/orders   — order book                           │
│  • /jup/*        — Jupiter passthrough w/ key injection │
└──────────────────────┬──────────────────────────────────┘
                       │
┌──────────────────────▼──────────────────────────────────┐
│  public/index.html + app.js  (single-file dashboard)    │
│  13 pages: Dashboard, Markets, Token Analytics,         │
│  Price Feed, Orders, DCA Schedule, Wallet, etc.         │
└─────────────────────────────────────────────────────────┘
```

### Files

| File | Purpose |
|---|---|
| `index.js` | Agent entry point. Runs the 15-min signal cycle and the 4-hour buy cycle. |
| `proxy.js` | Local CORS proxy + dashboard backend. |
| `src/config.js` | Environment loader + validation. |
| `src/logger.js` | Tagged logger with a ring buffer the dashboard reads. |
| `src/jupiter.js` | All 6 Jupiter API endpoints (Price v3, Tokens v2, Prediction Markets, Recurring, Trigger, Swap V2). |
| `src/signal-engine.js` | Stages 1, 2, 4. Shift tracking, composite scoring, math fallback. |
| `src/claude-scorer.js` | Stage 3. Claude AI scoring with structured JSON output + fallback on rate limit. |
| `src/trade-executor.js` | Stages 5, 6. Devnet simulation and mainnet transaction prep (signing in wallet). |
| `src/cycle.js` | Pipeline orchestrator. |
| `public/index.html` | Dashboard markup — 13 pages, no build step. |
| `public/app.js` | Dashboard JS — agent polling, price feed, wallet detection. |

---

## Security model

- **Private keys are NEVER touched.** The agent prepares unsigned transactions; signing happens in your wallet extension.
- **API keys live in `sessionStorage` only** when entered via the dashboard, or in `.env` for the backend agent. Never in code, never on disk for the dashboard.
- **Devnet is the default.** Switching to mainnet requires explicit confirmation in the UI.
- **Mainnet OCO bracket** requires the wallet to sign each leg (Jupiter Trigger API limitation; documented in PRD §12.2).

---

## Deployment options

| Method | CORS | Best for |
|---|---|---|
| `node proxy.js` (local) | Full | Development |
| GitHub Pages | Full | Free permanent hosting |
| Netlify Drop | Full | Quick demo |
| Vercel | Full | Production w/ env vars |
| Open `public/index.html` directly | Restricted | Prices only — Jupiter blocked |

The dashboard is a single HTML + JS bundle. Drop `public/` on any static host.

---

## Known constraints

- **No fill webhooks.** Jupiter Recurring and Trigger APIs require polling to detect fills.
- **No PATCH on Recurring.** To change DCA amount you cancel + recreate.
- **CORS from `file://`.** Direct file:// access works for prices but not Jupiter — use `node proxy.js` or any https deployment.
- **Anthropic rate limits.** When 429s occur, the math-based fallback scorer takes over automatically.

---

## Tweaking the strategy

All knobs in `.env`:

| Variable | Default | Effect |
|---|---|---|
| `DCA_BASE_AMOUNT` | 35 | USDC per buy at 1× multiplier |
| `DCA_INTERVAL_HOURS` | 4 | Time between buys |
| `SIGNAL_PAUSE_THRESHOLD` | 30 | Score below this → pause |
| `SIGNAL_ACCELERATE_THRESHOLD` | 65 | Score above this → multiplier > 1× |
| `MAX_DCA_MULTIPLIER` | 2.0 | Hard cap on buy size |
| `WHALE_THRESHOLD` | 40 | % top-holder triggers safety cap |
| `TP_PERCENT` | 9.6 | Take profit above entry |
| `SL_PERCENT` | 6.4 | Stop loss below entry |
| `SIGNAL_INTERVAL_MINUTES` | 15 | Pipeline cycle frequency |

R:R must stay ≥ 1.3:1 — the agent fails to start otherwise.

---

## License

MIT. See `LICENSE` (add one if going public).

> ⚠ **This is software, not financial advice.** Markets can go to zero. The OCO bracket helps — it does not eliminate risk. Run on devnet first.
