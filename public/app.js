// app.js — Market Whisperer dashboard
// Brand-aligned rebuild · Newsreader / Inter Tight / JetBrains Mono
// Polls /api/state every 5s, prices every 30s.

const App = (() => {

  // ─── State ───
  const state = {
    page: 'dashboard',
    cycle: null,
    logs: [],
    orders: [],
    config: null,
    network: 'devnet',
    orderNet: 'devnet',
    prices: { sol: null, btc: null, eth: null, jup: null },
    priceHistory: { sol: [], btc: [], eth: [], jup: [] },
    priceSource: null,
    wallet: { connected: false, provider: null, address: null },
    detectedWallets: [],
    cycleCounter: null,
    dcaCountdownSeconds: null,
  };

  // ─── DOM helpers ───
  const $ = id => document.getElementById(id);
  const fmt = (n, d = 2) => n == null || !Number.isFinite(n) ? '—' : Number(n).toFixed(d);
  const fmtUsd = n => n == null || !Number.isFinite(n) ? '—' : '$' + Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtUsdShort = n => {
    if (n == null || !Number.isFinite(n)) return '—';
    if (n >= 1000) return '$' + Math.round(n).toLocaleString();
    return '$' + n.toFixed(2);
  };
  const fmtPct = n => {
    if (n == null || !Number.isFinite(n)) return '—';
    return `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`;
  };
  const ago = ts => {
    if (!ts) return '—';
    const s = Math.floor((Date.now() - ts) / 1000);
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    return `${Math.floor(s / 3600)}h ago`;
  };
  const fmtSecs = s => {
    if (!Number.isFinite(s) || s < 0) return '—';
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = Math.floor(s % 60);
    if (h > 0) return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
    return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  };
  const fmtClockTime = ts => {
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  };
  const escapeHtml = s => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const shortAddr = a => a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '—';

  // ─── Navigation ───
  function setPage(name) {
    state.page = name;
    document.querySelectorAll('.nav-link').forEach(el => {
      el.classList.toggle('active', el.dataset.page === name);
    });
    document.querySelectorAll('.page').forEach(el => {
      el.classList.toggle('active', el.id === `page-${name}`);
    });
    if (name === 'markets') renderMarketsPage();
    if (name === 'ai-reasoning') renderReasoningPage();
    if (name === 'signal-log') renderFullLog();
    if (name === 'orders') renderOrdersPage();
    if (name === 'schedule') renderSchedule();
    if (name === 'keys') renderParameters();
  }

  // ─── Backend polling ───
  async function fetchAgentState() {
    try {
      const r = await fetch('/api/state');
      if (!r.ok) throw new Error(r.status);
      const data = await r.json();
      state.cycle = data.lastCycle;
      state.config = data.config;
      state.network = data.network;
      state.dcaCountdownSeconds = data.dcaCountdownSeconds;
      state.cycleCounter = data.cycleCounter;
      renderDashboard();
      return true;
    } catch {
      return false;
    }
  }

  async function fetchLogs() {
    try {
      const r = await fetch('/api/logs?limit=200');
      if (!r.ok) return;
      state.logs = await r.json();
      renderDashLog();
      if (state.page === 'signal-log') renderFullLog();
    } catch {}
  }

  async function fetchOrders() {
    try {
      const r = await fetch('/api/orders');
      if (!r.ok) return;
      state.orders = await r.json();
      renderDashOrders();
      if (state.page === 'orders') renderOrdersPage();
    } catch {}
  }

  // ─── Price feed ───
  async function fetchPricesCoinpaprika() {
    const ids = { sol: 'sol-solana', btc: 'btc-bitcoin', eth: 'eth-ethereum', jup: 'jup-jupiter' };
    const results = {};
    await Promise.all(Object.entries(ids).map(async ([key, id]) => {
      try {
        const r = await fetch(`https://api.coinpaprika.com/v1/tickers/${id}`);
        if (!r.ok) throw new Error(r.status);
        const d = await r.json();
        results[key] = {
          price: d.quotes?.USD?.price,
          change24h: d.quotes?.USD?.percent_change_24h,
        };
      } catch {
        results[key] = null;
      }
    }));
    return results;
  }

  async function fetchPricesJupiter() {
    const mints = {
      sol: 'So11111111111111111111111111111111111111112',
      btc: '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh',
      eth: '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs',
      jup: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    };
    try {
      const ids = Object.values(mints).join(',');
      const r = await fetch(`/jup/price/v3?ids=${ids}`);
      if (!r.ok) throw new Error(r.status);
      const d = await r.json();
      const out = {};
      for (const [key, mint] of Object.entries(mints)) {
        const info = d[mint];
        if (info) {
          out[key] = {
            price: Number(info.usdPrice ?? 0),
            change24h: Number(info.priceChange24h ?? 0),
          };
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  async function refreshPrices() {
    let prices = await fetchPricesCoinpaprika();
    let source = 'COINPAPRIKA';
    const valid = Object.values(prices).filter(p => p && p.price > 0).length;
    if (valid < 2) {
      prices = await fetchPricesJupiter();
      source = 'JUPITER';
    }

    for (const sym of ['sol', 'btc', 'eth', 'jup']) {
      if (prices[sym]?.price > 0) {
        state.prices[sym] = prices[sym];
        state.priceHistory[sym].push(prices[sym].price);
        if (state.priceHistory[sym].length > 30) state.priceHistory[sym].shift();
      }
    }
    state.priceSource = source;
    renderPrices();
  }

  // ─── Sparkline renderer ───
  function renderSparkline(svgEl, history, isUp) {
    if (!svgEl || history.length < 2) {
      if (svgEl) svgEl.innerHTML = '';
      return;
    }
    const min = Math.min(...history);
    const max = Math.max(...history);
    const range = (max - min) || 1;
    const points = history.map((v, i) => {
      const x = (i / (history.length - 1)) * 100;
      const y = 22 - ((v - min) / range) * 18 - 2;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    }).join(' ');
    const color = isUp ? 'var(--signal)' : 'var(--coral)';
    svgEl.innerHTML = `<polyline points="${points}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" opacity="0.85"/>`;
  }

  function renderPrices() {
    for (const sym of ['sol', 'btc', 'eth', 'jup']) {
      const p = state.prices[sym];
      const valEl = $(`px-${sym}`);
      const sparkEl = $(`spark-${sym}`);
      if (valEl) valEl.textContent = p ? fmtUsdShort(p.price) : '—';
      if (sparkEl) {
        const isUp = p && (p.change24h >= 0);
        renderSparkline(sparkEl, state.priceHistory[sym], isUp);
      }
    }
    const src = $('price-source');
    if (src) src.textContent = state.priceSource || '—';
  }

  // ─── Dashboard render ───
  function renderDashboard() {
    const c = state.cycle;

    // Net pill
    const pill = $('net-pill');
    const netLabel = $('net-label');
    if (pill && netLabel) {
      pill.className = 'net-pill ' + state.network;
      netLabel.textContent = state.network.toUpperCase();
    }

    // Wallet display
    const wsh = $('wallet-short');
    if (wsh) wsh.textContent = state.config?.walletAddress ? shortAddr(state.config.walletAddress) : '—';

    if (!c || c.error) return;

    // Score ring
    const score = c.action?.score ?? 0;
    const ring = $('score-ring-fg');
    const circ = 2 * Math.PI * 92;
    if (ring) {
      ring.setAttribute('stroke-dasharray', circ);
      ring.setAttribute('stroke-dashoffset', circ * (1 - score / 100));
      let color = 'var(--amber)';
      if (score >= 70) color = 'var(--signal)';
      else if (score < 30) color = 'var(--coral)';
      else if (score >= 50) color = 'var(--signal)';
      ring.setAttribute('stroke', color);
    }
    $('score-num').textContent = score;
    const dirEl = $('score-dir');
    const dirText = $('score-dir-text');
    const dir = (c.action?.direction || 'NEUTRAL').toLowerCase();
    if (dirEl) dirEl.className = 'score-dir ' + dir;
    if (dirText) dirText.textContent = c.action?.direction || '—';

    // Pipeline strip
    const setActive = id => {
      document.querySelectorAll('.pipe-cell').forEach(el => el.classList.remove('active'));
      const el = $(id);
      if (el) el.classList.add('active');
    };
    setActive('pipe-cell-3'); // most recently completed
    $('pipe-1').textContent = `${c.signals?.marketCount ?? 0} polled · ${c.signals?.composite?.bullishCount ?? 0} bullish`;
    const tok = c.signals?.tokenInfo;
    $('pipe-2').textContent = tok ? `${tok.symbol || 'token'} · organic ${tok.organicScore}` : '—';
    $('pipe-3').textContent = `${score} · ${c.action?.multiplier ?? 0}× · ${c.action?.tpPct ?? 9.6}/${c.action?.slPct ?? 6.4}`;
    const buyAmt = c.action?.buyAmount ?? 0;
    $('pipe-4').textContent = c.action?.paused ? 'paused' : `${c.action?.multiplier}× of $${state.config?.dcaBaseAmount ?? '—'} = ${fmtUsdShort(buyAmt)}`;
    $('pipe-5').textContent = `+${c.action?.tpPct ?? 9.6}% / −${c.action?.slPct ?? 6.4}%`;
    $('pipe-6').textContent = c.trade?.network === 'devnet' ? 'simulated · devnet' : 'Jupiter v2 · MEV-safe';

    // AI reasoning
    const claude = c.claude || {};
    const aiSrcLabel = $('ai-source-label');
    const modelText = state.config && claude.source === 'claude' ? `Claude · ${(state.config.claudeModel || 'sonnet-4-6').replace('claude-', '')}` : 'Math fallback';
    if (aiSrcLabel) aiSrcLabel.textContent = modelText;
    $('ai-cycle-num').textContent = `cycle #${state.cycleCounter ?? '—'}`;
    $('ai-cycle-time').textContent = c.duration ? `${c.duration} ms` : '';
    $('ai-score').textContent = score;
    $('ai-dir').textContent = (c.action?.direction || '—').slice(0, 4);
    $('ai-conf').textContent = (claude.conf || '—').slice(0, 4);
    $('ai-multi').textContent = `${c.action?.multiplier ?? 0}×`;
    $('ai-reasoning').textContent = c.action?.reasoning || claude.reasoning || 'awaiting';

    // Markets meta + list
    const mm = $('markets-meta');
    const isLive = c.signals?.source === 'jupiter';
    if (mm) {
      mm.innerHTML = `<span class="dot ${isLive ? 'live' : 'amber'}"></span> ${isLive ? 'Live' : 'Fallback'} · ${c.signals?.marketCount ?? 0} polled`;
    }
    renderDashMarkets();

    // Next cycle countdown
    const cycleSecs = state.config ? state.config.signalIntervalMinutes * 60 : 900;
    const sinceCycle = Math.floor((Date.now() - c.ts) / 1000);
    $('next-cycle').textContent = fmtSecs(cycleSecs - sinceCycle);
  }

  function renderDashMarkets() {
    const el = $('markets-list');
    if (!el) return;
    const markets = state.cycle?.signals?.markets || [];
    if (markets.length === 0) {
      el.innerHTML = '<div class="empty">no market data yet</div>';
      return;
    }
    // Prefer Degen-style binaries on the dashboard — they're punchier
    const degen = markets.filter(m => m.kind === 'degen');
    const list = degen.length >= 4 ? degen : markets;
    const cards = list.slice(0, 6).map(m => marketCardHtml(m)).join('');
    el.innerHTML = `<div class="market-grid">${cards}</div>`;
  }

  // Renders a Degen Up/Down card, or falls back to a standard row card
  function marketCardHtml(m) {
    if (m.kind === 'degen') {
      const symbol = m.symbol || inferTag(m.question);
      const tf = m.timeframe || '';
      const upCents = Number.isFinite(m.upPriceCents) ? m.upPriceCents : Math.round((m.upPrice ?? 0) * 100);
      const downCents = Number.isFinite(m.downPriceCents) ? m.downPriceCents : Math.round((m.downPrice ?? 0) * 100);
      const liveBadge = m.isLive
        ? `<span class="card-live"><span class="card-live-dot"></span>Live</span>`
        : '';
      const volStr = m.volume > 0 ? `$${formatCompact(m.volume)} vol` : '$0 vol';
      const shiftHtml = renderShift(m);
      return `
        <div class="market-card ${m.isLive ? 'is-live' : ''}">
          <div class="market-card-head">
            <div class="market-card-title">
              <span class="market-card-asset">${escapeHtml(symbol)}</span>
              <span class="market-card-direction">Up or Down</span>
              ${tf ? `<span class="market-card-tf">${escapeHtml(tf)}</span>` : ''}
            </div>
            ${liveBadge}
          </div>
          <div class="market-card-prices">
            <div class="market-card-price up">
              <div class="card-price-label">Up</div>
              <div class="card-price-value">${upCents}¢</div>
            </div>
            <div class="market-card-price down">
              <div class="card-price-label">Down</div>
              <div class="card-price-value">${downCents}¢</div>
            </div>
          </div>
          <div class="market-card-foot">
            ${shiftHtml}
            <span class="card-vol">${volStr}</span>
          </div>
        </div>
      `;
    }

    // ── Standard (Polymarket-style) row card ──
    const pct = ((m.yesProbability ?? 0) * 100).toFixed(0);
    const isBear = (m.yesProbability ?? 0) < 0.5;
    const tag = m.symbol || inferTag(m.question);
    return `
      <div class="market-card kind-standard">
        <div class="market-card-head">
          <div class="market-card-title">
            <span class="market-card-asset">${escapeHtml(tag)}</span>
          </div>
          ${m.isLive ? `<span class="card-live"><span class="card-live-dot"></span>Live</span>` : ''}
        </div>
        <div class="market-q-text">${escapeHtml(m.question || '—')}</div>
        <div class="market-q-bar ${isBear ? 'bear' : ''}" style="--prob: ${pct}%"></div>
        <div class="market-card-foot">
          <span class="market-yes-inline">${pct}% YES</span>
          ${renderShift(m)}
        </div>
      </div>
    `;
  }

  function renderShift(m) {
    if (m.isNew || !Number.isFinite(m.shiftPp)) {
      return `<span class="market-shift flat">·new·</span>`;
    }
    if (Math.abs(m.shiftPp) < 0.5) {
      return `<span class="market-shift flat">${m.shiftPp >= 0 ? '+' : ''}${m.shiftPp.toFixed(0)}pp</span>`;
    }
    const cls = m.shiftPp >= 0 ? 'up' : 'down';
    const arrow = m.shiftPp >= 0 ? '▲' : '▼';
    return `<span class="market-shift ${cls}"><span style="font-size:9px">${arrow}</span> ${Math.abs(m.shiftPp).toFixed(0)}pp</span>`;
  }

  function formatCompact(n) {
    if (!Number.isFinite(n) || n <= 0) return '0';
    if (n >= 1e9) return (n / 1e9).toFixed(1) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k';
    return n.toFixed(0);
  }

  function inferTag(q) {
    const upper = String(q || '').toUpperCase();
    const m = upper.match(/\b(BTC|ETH|SOL|JUP|BNB|XRP|DOGE|HYPE|AVAX|MATIC|LINK|ADA|DOT|TRX|TON|SHIB|PEPE|WIF|BONK)\b/);
    return m ? m[1] : '·';
  }

  // ─── Logs ───
  function logRowHtml(entry) {
    return `
      <div class="log-row">
        <span class="log-time">${fmtClockTime(entry.ts)}</span>
        <span class="log-tag ${entry.tag}">${entry.tag}</span>
        <span class="log-msg">${escapeHtml(entry.message)}</span>
      </div>
    `;
  }
  function renderDashLog() {
    const el = $('dash-log');
    if (!el) return;
    if (!state.logs.length) {
      el.innerHTML = '<div class="empty" style="padding: 20px;">no events yet</div>';
      return;
    }
    el.innerHTML = state.logs.slice(-20).reverse().map(logRowHtml).join('');
  }
  function renderFullLog() {
    const el = $('full-log');
    if (!el) return;
    if (!state.logs.length) {
      el.innerHTML = '<div class="empty">no events yet</div>';
      return;
    }
    el.innerHTML = state.logs.slice().reverse().map(logRowHtml).join('');
  }

  // ─── Orders ───
  function orderRowHtml(o) {
    const dir = o.network === 'devnet' ? 'DEV' : 'MAIN';
    const status = o.status === 'simulated' ? 'open' : (o.status || 'open').toLowerCase().replace(/\s+/g, '-');
    const statusLabel = o.status === 'simulated' ? 'Open' : (o.status || 'open');
    return `
      <div class="order-row">
        <div>
          <div class="order-time">${fmtClockTime(o.ts)}</div>
          <div class="order-line">
            <span>${fmtUsd(o.buyAmountUsdc)}</span>
            <span class="at"> @ ${fmtUsd(o.entryPrice)}</span>
          </div>
          <div class="order-bracket">
            <span class="tp">TP ${fmtUsdShort(o.tpPrice)}</span>
            &nbsp;&nbsp;
            <span class="sl">SL ${fmtUsdShort(o.slPrice)}</span>
            <span class="order-id">${o.buyOrderId || ''}</span>
          </div>
        </div>
        <div class="order-status ${status}">
          <span class="dot ${status === 'sl-hit' ? 'coral' : ''}"></span>
          ${statusLabel}
        </div>
      </div>
    `;
  }

  function renderDashOrders() {
    const el = $('dash-orders');
    if (!el) return;
    if (!state.orders.length) {
      el.innerHTML = '<div class="empty">no orders yet</div>';
      return;
    }
    el.innerHTML = state.orders.slice(0, 5).map(orderRowHtml).join('');
  }

  function renderOrdersPage() {
    const el = $('orders-full');
    if (!el) return;
    if (!state.orders.length) {
      el.innerHTML = '<div class="empty">no orders yet — devnet orders will appear after the first DCA cycle</div>';
      return;
    }
    el.innerHTML = state.orders.map(orderRowHtml).join('');
  }

  // ─── Markets page ───
  function renderMarketsPage() {
    const el = $('markets-full');
    const tokenEl = $('token-content');
    const tokSymMeta = $('token-symbol-meta');
    const c = state.cycle;
    const tok = c?.signals?.tokenInfo;

    if (tokSymMeta && tok) tokSymMeta.textContent = tok.symbol || 'SOL';

    if (tokenEl && tok) {
      const whaleClass = tok.topHolderPct > 40 ? 'text-coral' : tok.topHolderPct > 25 ? 'text-faint' : 'text-signal';
      tokenEl.innerHTML = `
        <div class="grid-3">
          <div>
            <div style="font-family: var(--ui); font-size: 9px; font-weight: 600; color: var(--paper-faint); letter-spacing: 0.32em; text-transform: uppercase; margin-bottom: 8px;">Organic</div>
            <div class="text-display" style="font-size: 36px;">${tok.organicScore}<span class="text-faint" style="font-size: 14px; font-style: normal;">/100</span></div>
            <div class="text-faint mt-2" style="font-size: 11px;">${tok.organicScore >= 70 ? 'real users · healthy' : tok.organicScore >= 40 ? 'mixed activity' : 'bot-heavy'}</div>
          </div>
          <div>
            <div style="font-family: var(--ui); font-size: 9px; font-weight: 600; color: var(--paper-faint); letter-spacing: 0.32em; text-transform: uppercase; margin-bottom: 8px;">Holders</div>
            <div class="text-mono" style="font-size: 28px; color: var(--paper);">${(tok.holderCount || 0).toLocaleString()}</div>
            <div class="text-faint mt-2" style="font-size: 11px;">distinct addresses</div>
          </div>
          <div>
            <div style="font-family: var(--ui); font-size: 9px; font-weight: 600; color: var(--paper-faint); letter-spacing: 0.32em; text-transform: uppercase; margin-bottom: 8px;">Top Holder</div>
            <div class="text-mono ${whaleClass}" style="font-size: 28px;">${(tok.topHolderPct || 0).toFixed(1)}%</div>
            <div class="text-faint mt-2" style="font-size: 11px;">${tok.topHolderPct > 40 ? '⚠ whale flag active' : 'within safe range'}</div>
          </div>
        </div>
        <hr style="border: none; border-top: 1px solid var(--hairline); margin: 20px 0;">
        <div>
          <div style="font-family: var(--ui); font-size: 9px; font-weight: 600; color: var(--paper-faint); letter-spacing: 0.32em; text-transform: uppercase; margin-bottom: 8px;">24h Volume</div>
          <div class="text-mono" style="font-size: 22px; color: var(--paper);">$${Math.round(tok.volume24h || 0).toLocaleString()}</div>
        </div>
      `;
    }

    if (el) {
      const markets = c?.signals?.markets || [];
      if (markets.length === 0) {
        el.innerHTML = '<div class="empty">awaiting first cycle…</div>';
      } else {
        const cards = markets.map(marketCardHtml).join('');
        el.innerHTML = `<div class="market-grid market-grid-page">${cards}</div>`;
      }
    }

    const mpm = $('markets-page-meta');
    if (mpm) {
      const isLive = c?.signals?.source === 'jupiter';
      mpm.innerHTML = `<span class="dot ${isLive ? 'live' : 'amber'}"></span> ${isLive ? 'Jupiter · Live' : 'Fallback'}`;
    }
  }

  // ─── AI Reasoning page ───
  function renderReasoningPage() {
    const c = state.cycle;
    if (!c || c.error) return;
    const claude = c.claude || {};
    $('ai-detail-cycle').textContent = `cycle #${state.cycleCounter ?? '—'}`;
    $('aid-score').textContent = c.action?.score ?? '—';
    $('aid-dir').textContent = c.action?.direction || '—';
    $('aid-conf').textContent = claude.conf || '—';
    $('aid-multi').textContent = `${c.action?.multiplier ?? 0}×`;
    $('aid-reasoning').textContent = c.action?.reasoning || claude.reasoning || '—';

    const inputCtx = `markets_polled = ${c.signals?.marketCount ?? 0}
bullish_count = ${c.signals?.composite?.bullishCount ?? 0}
bearish_count = ${c.signals?.composite?.bearishCount ?? 0}
composite_shift = ${c.signals?.composite?.score?.toFixed(3) ?? '—'}
sol_organic = ${c.signals?.tokenInfo?.organicScore ?? '—'}
sol_holders = ${(c.signals?.tokenInfo?.holderCount ?? 0).toLocaleString()}
top_holder_pct = ${c.signals?.tokenInfo?.topHolderPct?.toFixed(1) ?? '—'}
whale_flag = ${c.signals?.whaleFlag ?? false}
vol_24h_usd = ${(c.signals?.tokenInfo?.volume24h ?? 0).toLocaleString()}
sol_price_usd = ${c.currentPrice?.toFixed(2) ?? '—'}`;
    $('aid-input').textContent = inputCtx;

    const output = {
      score: claude.score,
      dir: claude.dir,
      conf: claude.conf,
      multi: claude.multi,
      tpPct: claude.tpPct,
      slPct: claude.slPct,
      reasoning: claude.reasoning,
    };
    $('aid-output').textContent = JSON.stringify(output, null, 2);
  }

  // ─── Schedule page ───
  function renderSchedule() {
    const c = state.cycle;
    const cfg = state.config;
    if (!cfg) return;
    const base = cfg.dcaBaseAmount;
    $('sch-mode').textContent = c?.action?.direction ? c.action.direction.charAt(0) + c.action.direction.slice(1).toLowerCase() : '—';
    $('sch-mode-sub').textContent = c?.action?.paused ? 'paused — buying suspended' : 'active';
    $('sch-countdown').textContent = fmtSecs(state.dcaCountdownSeconds);
    $('sch-cad').textContent = `every ${cfg.dcaIntervalHours}h`;
    $('sch-multi').textContent = `${c?.action?.multiplier ?? 0}×`;
    $('sch-amount').textContent = `${fmtUsd(c?.action?.buyAmount ?? 0)} per buy`;
    $('row-caut').textContent = `${fmtUsd(base * 0.5)} — ${fmtUsd(base * 0.8)}`;
    $('row-neut').textContent = `${fmtUsd(base * 1.0)} — ${fmtUsd(base * 1.3)}`;
    $('row-bull').textContent = `${fmtUsd(base * 1.4)} — ${fmtUsd(base * 2.0)}`;
  }

  // ─── Parameters/keys page ───
  function renderParameters() {
    const tbody = $('param-tbody');
    if (!tbody || !state.config) return;
    const rows = [
      ['Network', state.network],
      ['DCA base amount', `$${state.config.dcaBaseAmount} USDC`],
      ['DCA interval', `${state.config.dcaIntervalHours} hours`],
      ['Signal interval', `${state.config.signalIntervalMinutes} minutes`],
      ['Pause threshold', `Score < ${state.config.signalPauseThreshold}`],
      ['Accelerate threshold', `Score > ${state.config.signalAccelerateThreshold}`],
      ['Take profit', `+${state.config.tpPercent}%`],
      ['Stop loss', `−${state.config.slPercent}%`],
      ['Risk/reward', `${(state.config.tpPercent / state.config.slPercent).toFixed(2)}:1`],
      ['Target token mint', shortAddr(state.config.targetTokenMint)],
      ['Wallet address', state.config.walletAddress ? shortAddr(state.config.walletAddress) : '(not set)'],
    ];
    tbody.innerHTML = rows.map(([k, v]) =>
      `<tr><td style="color: var(--paper); font-family: var(--ui); font-size: 12px; font-weight: 500;">${k}</td><td>${escapeHtml(String(v))}</td></tr>`
    ).join('');
  }

  // ─── Order placement ───
  function placeOrder() {
    const amount = parseFloat($('ord-amount').value);
    const oco = $('ord-oco').checked;
    if (!Number.isFinite(amount) || amount <= 0) {
      alert('Enter a valid amount');
      return;
    }
    if (state.orderNet === 'mainnet') {
      $('mainnet-modal').classList.add('show');
      return;
    }
    const price = state.prices.sol?.price || 100;
    const id = 'DEV-' + Math.random().toString(36).slice(2, 8).toUpperCase();
    const tp = state.config?.tpPercent ?? 9.6;
    const sl = state.config?.slPercent ?? 6.4;
    state.orders.unshift({
      ts: Date.now(),
      network: 'devnet',
      buyOrderId: id,
      buyAmountUsdc: amount,
      entryPrice: price,
      tpPrice: oco ? price * (1 + tp / 100) : null,
      slPrice: oco ? price * (1 - sl / 100) : null,
      status: 'simulated',
    });
    setPage('orders');
  }

  function setOrderNet(net) {
    if (net === 'mainnet') {
      $('mainnet-modal').classList.add('show');
      return;
    }
    state.orderNet = 'devnet';
    const lbl = $('order-net-label');
    if (lbl) lbl.textContent = 'DEVNET';
  }

  function confirmMainnet(confirmed) {
    $('mainnet-modal').classList.remove('show');
    if (confirmed) {
      state.orderNet = 'mainnet';
      const lbl = $('order-net-label');
      if (lbl) lbl.textContent = 'MAINNET';
    }
  }

  function updateOrderSummary() {
    const el = $('ord-summary');
    if (!el) return;
    const amount = parseFloat($('ord-amount')?.value || 0);
    const type = $('ord-type')?.value;
    const oco = $('ord-oco')?.checked;
    const price = state.prices.sol?.price;
    const tp = state.config?.tpPercent || 9.6;
    const sl = state.config?.slPercent || 6.4;
    if (!amount || !price) {
      el.innerHTML = '<div class="empty" style="padding: 20px;">configure your order</div>';
      return;
    }
    const tokens = amount / price;
    el.innerHTML = `
      <div style="line-height: 2;">
        <div><span class="text-faint" style="font-family: var(--ui); font-size: 10px; letter-spacing: 0.32em; text-transform: uppercase;">Type</span><br><span class="text-mono" style="font-size: 14px;">${type === 'market' ? 'Market buy' : 'Limit buy'}</span></div>
        <div class="mt-3"><span class="text-faint" style="font-family: var(--ui); font-size: 10px; letter-spacing: 0.32em; text-transform: uppercase;">Amount</span><br><span class="text-mono" style="font-size: 14px;">${fmtUsd(amount)}</span></div>
        <div class="mt-3"><span class="text-faint" style="font-family: var(--ui); font-size: 10px; letter-spacing: 0.32em; text-transform: uppercase;">Estimated</span><br><span class="text-mono" style="font-size: 14px;">~${tokens.toFixed(4)} SOL @ ${fmtUsd(price)}</span></div>
        ${oco ? `
          <hr style="border: none; border-top: 1px solid var(--hairline); margin: 12px 0;">
          <div class="text-signal text-mono" style="font-size: 13px;">TP ${fmtUsd(price * (1 + tp/100))} <span class="text-faint">(+${tp}%)</span></div>
          <div class="text-coral text-mono" style="font-size: 13px;">SL ${fmtUsd(price * (1 - sl/100))} <span class="text-faint">(−${sl}%)</span></div>
          <div class="text-faint mt-2" style="font-size: 11px;">R:R ${(tp/sl).toFixed(2)}:1</div>
        ` : '<div class="text-faint mt-3" style="font-size: 11px;">no OCO bracket</div>'}
      </div>
    `;
  }

  // ─── Wallet ───
  function detectWallets() {
    const detected = [];
    if (window.phantom?.solana || window.solana?.isPhantom) detected.push({ name: 'Phantom', provider: window.phantom?.solana || window.solana });
    if (window.solflare?.isSolflare) detected.push({ name: 'Solflare', provider: window.solflare });
    if (window.backpack?.isBackpack) detected.push({ name: 'Backpack', provider: window.backpack });
    if (window.okxwallet?.solana) detected.push({ name: 'OKX', provider: window.okxwallet.solana });
    if (window.coinbaseSolana) detected.push({ name: 'Coinbase', provider: window.coinbaseSolana });
    state.detectedWallets = detected;
    const dEl = $('wal-detected');
    const lEl = $('wal-list');
    if (dEl) dEl.textContent = detected.length;
    if (lEl) lEl.textContent = detected.length ? detected.map(w => w.name).join(' · ') : 'none detected';
  }

  async function connectWallet() {
    detectWallets();
    if (!state.detectedWallets.length) {
      alert('No Solana wallet detected. Install Phantom, Solflare, Backpack, OKX, or Coinbase.');
      return;
    }
    const w = state.detectedWallets[0];
    try {
      const resp = await w.provider.connect();
      const addr = resp?.publicKey?.toString() || w.provider.publicKey?.toString();
      state.wallet.connected = true;
      state.wallet.provider = w.name;
      state.wallet.address = addr;
      const status = $('wal-status');
      if (status) {
        status.innerHTML = `
          <div class="text-display" style="font-size: 22px; color: var(--paper);">${w.name} connected</div>
          <div class="text-mono mt-3" style="font-size: 12px; color: var(--paper-dim); word-break: break-all;">${addr}</div>
        `;
      }
      const btn = $('connect-wallet-btn');
      if (btn) btn.textContent = 'Disconnect';
    } catch (err) {
      alert('Connection rejected: ' + err.message);
    }
  }

  // ─── API keys ───
  const KEY_NAMES = { jupiter: 'mw_jup_key', anthropic: 'mw_ant_key' };

  function saveKey(which) {
    const inputId = which === 'jupiter' ? 'jup-key-input' : 'ant-key-input';
    const value = $(inputId).value.trim();
    if (!value) { alert('Paste a key first'); return; }
    sessionStorage.setItem(KEY_NAMES[which], value);
    $(inputId).value = '';
    refreshKeyStatus();
  }

  function clearKey(which) {
    sessionStorage.removeItem(KEY_NAMES[which]);
    refreshKeyStatus();
  }

  function refreshKeyStatus() {
    const jupSet = !!sessionStorage.getItem(KEY_NAMES.jupiter);
    const antSet = !!sessionStorage.getItem(KEY_NAMES.anthropic);
    const j = $('jup-key-status');
    const a = $('ant-key-status');
    if (j) {
      j.textContent = jupSet ? 'Set' : 'Not Set';
      j.className = 'badge-key ' + (jupSet ? 'set' : 'unset');
    }
    if (a) {
      a.textContent = antSet ? 'Set' : 'Not Set';
      a.className = 'badge-key ' + (antSet ? 'set' : 'unset');
    }
  }

  // ─── Boot ───
  function init() {
    document.querySelectorAll('.nav-link').forEach(el => {
      el.addEventListener('click', () => setPage(el.dataset.page));
    });

    ['ord-amount', 'ord-type', 'ord-oco', 'ord-limit-price'].forEach(id => {
      const el = $(id);
      if (el) el.addEventListener('input', updateOrderSummary);
    });
    const typeEl = $('ord-type');
    if (typeEl) typeEl.addEventListener('change', () => {
      const limitRow = $('ord-limit-row');
      if (limitRow) limitRow.style.display = typeEl.value === 'limit' ? 'block' : 'none';
    });

    detectWallets();
    refreshKeyStatus();
    refreshAll();

    setInterval(fetchAgentState, 5_000);
    setInterval(fetchLogs, 5_000);
    setInterval(fetchOrders, 10_000);
    setInterval(refreshPrices, 30_000);

    updateOrderSummary();
  }

  function refreshAll() {
    fetchAgentState();
    fetchLogs();
    fetchOrders();
    refreshPrices();
  }

  return {
    init,
    refresh: refreshAll,
    placeOrder,
    setOrderNet,
    confirmMainnet,
    connectWallet,
    saveKey,
    clearKey,
  };
})();

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', App.init);
} else {
  App.init();
}
