// Controller + Dropdown Popover + Compact Live HUD + Optional DOM Ladder for Order Flow / Heatmaps.
// Attaches seamlessly inside each ChartView without navigating away from the chart.

import { OrderFlowFeed, resolveOrderFlowTarget } from './orderflow-feed.js';
import { OrderFlowLayer, fmtUsdCompact } from './orderflow-layer.js';
import { buildCausalReplayState, fetchCausalBinanceHistory } from './orderflow-replay.js';
import { esc, fixed } from './util.js';

export const DEFAULT_ORDERFLOW_CFG = () => ({
  liquidity: false,   // Bookmap-style resting order book depth heatmap
  liquidation: false, // CoinGlass-style OI + leverage liquidation clusters
  bubbles: false,     // Aggressive trade bubbles (Flowdepth style)
  delta: false,       // Real per-candle taker buy/sell net delta strip
  zones: false,       // Structural EQH/EQL stop pools & unfilled FVGs
  sideBars: true,     // Right-edge resting bid/ask histogram
  walls: true,        // Horizontal top-wall guide lines & pill labels
  histBackdrop: true, // Soft causal structural backdrop while live tape accumulates
  legend: true,       // Compact color-scale & clock-skew indicator pill
  domLadder: false,   // Compact floating live DOM price ladder
  antiCheat: true,    // Strict zero-lookahead lock inside Backtest / Bar Replay
  palette: 'inferno', // 'inferno' | 'thermal' | 'plasma' | 'arctic'
  opacity: 72,        // 15..95
  contrast: 130,      // 50..250
  cutoff: 28,         // 0..65% noise floor clipping
  binDensity: 'auto', // 'auto' | 'fine' | 'coarse'
  basisAlign: true,   // Auto-align proxy feeds (e.g. XAUUSDT -> EXNESS:XAUUSD)
  venues: { binance: true, bybit: true, okx: true },
});

export function normalizeOrderFlowCfg(raw = {}) {
  const base = DEFAULT_ORDERFLOW_CFG();
  if (!raw || typeof raw !== 'object') return base;
  return {
    liquidity: !!raw.liquidity,
    liquidation: !!raw.liquidation,
    bubbles: !!raw.bubbles,
    delta: !!raw.delta,
    zones: !!raw.zones,
    sideBars: raw.sideBars !== false,
    walls: raw.walls !== false,
    histBackdrop: raw.histBackdrop !== false,
    legend: raw.legend !== false,
    domLadder: !!raw.domLadder,
    antiCheat: raw.antiCheat !== false,
    palette: ['inferno', 'thermal', 'plasma', 'arctic'].includes(raw.palette) ? raw.palette : 'thermal',
    opacity: Number.isFinite(+raw.opacity) ? Math.max(15, Math.min(95, Math.round(+raw.opacity))) : 68,
    contrast: Number.isFinite(+raw.contrast) ? Math.max(50, Math.min(250, Math.round(+raw.contrast))) : 120,
    cutoff: Number.isFinite(+raw.cutoff) ? Math.max(0, Math.min(65, Math.round(+raw.cutoff))) : 28,
    binDensity: ['auto', 'fine', 'coarse'].includes(raw.binDensity) ? raw.binDensity : 'auto',
    basisAlign: raw.basisAlign !== false,
    venues: {
      binance: raw.venues?.binance !== false,
      bybit: raw.venues?.bybit !== false,
      okx: raw.venues?.okx !== false,
    },
  };
}

export function isOrderFlowActive(cfg) {
  return !!(cfg?.liquidity || cfg?.liquidation || cfg?.bubbles || cfg?.delta || cfg?.zones || cfg?.domLadder);
}

const PRESETS = {
  off:         { liquidity: false, liquidation: false, bubbles: false, delta: false, zones: false, domLadder: false },
  liquidity:   { liquidity: true,  liquidation: false, bubbles: false, delta: false, zones: false, sideBars: true },
  liquidation: { liquidity: false, liquidation: true,  bubbles: false, delta: false, zones: false, sideBars: true },
  orderflow:   { liquidity: true,  liquidation: false, bubbles: true,  delta: true,  zones: false, sideBars: true },
  combo:       { liquidity: true,  liquidation: true,  bubbles: true,  delta: true,  zones: true,  sideBars: true },
};

const listeners = new Set();
export const onOrderFlowChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emitChange = (ctrl) => { for (const fn of listeners) fn(ctrl); };

/** Per-ChartView controller owning the feed, dual-zorder canvas primitive, HUD pill & DOM ladder. */
export class OrderFlowController {
  constructor(view) {
    this.view = view;
    this.cfg = normalizeOrderFlowCfg(view.state.orderflow);
    this.feed = new OrderFlowFeed((reason) => this._onFeedUpdate(reason));
    this.replayState = null;
    this._replayCacheKey = '';
    this._replayHistKey = '';
    this._replayHist = null;      // { barDelta: Map, oiUsd, blocked, realDeltaCount, realOi }
    this._replayAbort = null;
    this._leaksBlocked = 0;
    this._depthCache = new Map();
    this.layer = new OrderFlowLayer(view, this.feed, () => this.cfg, () => this.replayState);
    this.series = null;
    this._connectedKey = '';
    this._domEl = null;
    this._quickEl = null;
    this._quickPinned = isOrderFlowActive(this.cfg);
    this._lastActiveLayers = this._quickPinned ? this._captureActiveLayers(this.cfg) : null;
    this._mountDomOverlays();
  }

  _captureActiveLayers(cfg) {
    return {
      liquidity: !!cfg.liquidity,
      liquidation: !!cfg.liquidation,
      bubbles: !!cfg.bubbles,
      delta: !!cfg.delta,
      zones: !!cfg.zones,
      domLadder: !!cfg.domLadder,
    };
  }

  _mountDomOverlays() {
    if (!this.view?.el) return;
    const dom = document.createElement('div');
    dom.className = 'of-dom-ladder';
    dom.hidden = true;
    dom.addEventListener('click', (e) => {
      if (e.target.closest('[data-of-dom-close]')) this.patch({ domLadder: false });
    });
    this.view.el.append(dom);
    this._domEl = dom;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'of-quick-toggle';
    btn.hidden = true;
    btn.innerHTML = '<span class="of-quick-dot" aria-hidden="true"></span><span class="of-quick-lbl">Heatmap</span>';
    btn.addEventListener('pointerdown', (e) => e.stopPropagation());
    btn.addEventListener('mousedown', (e) => e.stopPropagation());
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleQuick();
    });
    this.view.el.append(btn);
    this._quickEl = btn;
    this._syncQuickToggle();
  }

  _syncQuickToggle() {
    const btn = this._quickEl;
    if (!btn) return;
    const active = isOrderFlowActive(this.cfg);
    if (active) {
      this._quickPinned = true;
      this._lastActiveLayers = this._captureActiveLayers(this.cfg);
    }
    btn.hidden = !this._quickPinned;
    btn.classList.toggle('is-on', active);
    btn.classList.toggle('is-off', !active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    btn.title = active ? 'Hide heatmap layers' : 'Show heatmap layers';
    const lbl = btn.querySelector('.of-quick-lbl');
    if (lbl) lbl.textContent = active ? 'Heatmap' : 'HM Off';
  }

  toggleQuick() {
    if (isOrderFlowActive(this.cfg)) {
      this._lastActiveLayers = this._captureActiveLayers(this.cfg);
      this._quickPinned = true;
      this.patch(
        { liquidity: false, liquidation: false, bubbles: false, delta: false, zones: false, domLadder: false },
        { keepQuickPinned: true },
      );
      return;
    }
    const restore = this._lastActiveLayers && isOrderFlowActive(this._lastActiveLayers)
      ? this._lastActiveLayers
      : { liquidity: true, sideBars: true };
    this._quickPinned = true;
    this.patch(restore, { keepQuickPinned: true });
  }

  attachSeries(series) {
    if (this.series === series) return;
    if (this.series) {
      try { this.series.detachPrimitive(this.layer); } catch { /* disposed */ }
    }
    this.series = series;
    if (series) {
      try { series.attachPrimitive(this.layer); } catch { /* noop */ }
    }
    this.layer.requestUpdate();
  }

  suspend() {
    if (this.feed.active) this.feed.stop();
    this._connectedKey = '';
    this._cancelReplayFetch();
    this.replayState = null;
    this._depthCache.clear();
    this.feed.latestBook = null;
    this.feed.columns = [];
    this.feed.trades = [];
    this.feed.liqPrints = [];
    this.feed.barDelta.clear();
    this.feed.liqData = null;
    this.feed.status = 'idle';
    this.renderDomLadder();
    this.layer.requestUpdate();
  }

  syncContext() {
    const active = isOrderFlowActive(this.cfg);
    const inReplay = !!this.view.replay;
    const lastPrice = this.view.bars?.at(-1)?.close ?? null;
    const tfSec = this.view.tf?.sec || 3600;

    if (!active) {
      if (this.feed.active) { this.feed.stop(); this._connectedKey = ''; }
      this._cancelReplayFetch();
      this.replayState = null;
      this.renderDomLadder();
      this.layer.requestUpdate();
      return;
    }

    if (inReplay) {
      // STRICT ANTI-CHEAT: hard-stop live WebSockets while replaying so ZERO future data leaks!
      if (this.feed.active) {
        this.feed.stop();
        this._connectedKey = '';
      }
      this.onReplayStep();
      return;
    }

    // Leaving replay: clear causal replay state & connect live multi-venue feeds
    this._cancelReplayFetch();
    this.replayState = null;
    this._replayCacheKey = '';

    this.feed.setOptions({ basisEnabled: this.cfg.basisAlign, binDensity: this.cfg.binDensity });
    for (const [venue, on] of Object.entries(this.cfg.venues)) this.feed.setVenueEnabled(venue, on);
    this.feed.updateChartPrice(lastPrice, this.view.bars, tfSec);

    const key = `${this.view.state.symbol}|${tfSec}`;
    if (key !== this._connectedKey || !this.feed.active) {
      this._connectedKey = key;
      this.feed.connect(this.view.state.symbol, tfSec, lastPrice, this.view.bars);
    } else {
      this.feed.updateFeedMid();
      this.feed.recomputeBook();
      this.feed.recomputeLiq();
    }
    this.renderDomLadder();
    this.layer.requestUpdate();
  }

  _cancelReplayFetch() {
    clearTimeout(this._replayTimer);
    this._replayCacheKey = '';
    this._replayHistKey = '';
    this._replayHist = null;
    if (this._replayAbort) { try { this._replayAbort.abort(); } catch { /* noop */ } this._replayAbort = null; }
  }

  /** Rebuilds the causal zero-lookahead replay snapshot whenever replay starts or steps a bar. */
  onReplayStep() {
    if (!isOrderFlowActive(this.cfg) || !this.view.replay) return;
    const bars = this.view.bars || [];
    if (!bars.length) {
      this._cancelReplayFetch();
      this.replayState = null;
      this.renderDomLadder();
      this.layer.requestUpdate();
      return;
    }
    const tfSec = this.view.tf?.sec || 3600;
    const tz = this.view.meta?.tzOffset || 0;
    const utc = b => Number.isFinite(b.utcTime) ? b.utcTime : b.time - tz;
    const lastUtc = utc(bars.at(-1));
    const clock = this.view.replay.clock;
    const cutoffSec = Number.isFinite(clock) ? Math.min(clock, lastUtc + tfSec) : lastUtc;
    const symbol = this.view.state.symbol;
    const binanceSym = this.cfg.venues.binance && resolveOrderFlowTarget(symbol).venues?.binanceF;
    // Only request closed intervals. Rewinds, symbol switches and aborted fetches
    // invalidate the data and the key together, even inside the same candle.
    const end = Math.floor(cutoffSec / tfSec) * tfSec;
    const histKey = binanceSym && (this.cfg.delta || this.cfg.liquidation || this.cfg.bubbles)
      ? `${symbol}|${binanceSym}|${tfSec}|${end}` : '';
    if (histKey !== this._replayHistKey) {
      this._cancelReplayFetch();
      if (histKey) {
        this._replayHistKey = histKey;
        const ac = this._replayAbort = new AbortController();
        const request = () => fetchCausalBinanceHistory(binanceSym, tfSec, end * 1000, ac.signal).then(hist => {
          if (ac.signal.aborted || this._replayHistKey !== histKey || !this.view.replay) return;
          this._replayHist = hist;
          this._leaksBlocked += hist.blocked;
          this._replayCacheKey = '';
          this.onReplayStep();
        }).catch(() => {});
        // Coalesce high-speed playback requests. Manual stepping stays immediate.
        if (this.view.replay.playing) this._replayTimer = setTimeout(request, 250);
        else void request();
      }
    }
    const key = [symbol, tfSec, tz, cutoffSec, bars.length, this.cfg.binDensity,
      ...bars.slice(-320).map(b => [utc(b), b.open, b.high, b.low, b.close, b.volume].join(':'))].join('|');
    if (key !== this._replayCacheKey) {
      this.replayState = buildCausalReplayState(tz ? bars.map(b => ({ ...b, utcTime: utc(b) })) : bars, {
        cutoffUtcSec: cutoffSec, tfSec, depthCache: this._depthCache,
        binDensity: this.cfg.binDensity,
        realDelta: this._replayHist?.barDelta,
        realOiUsd: this._replayHist?.oiTime <= cutoffSec * 1000 ? this._replayHist.oiUsd : 0,
      });
      this._replayCacheKey = key;
      this._leaksBlocked += this.replayState.audit.blocked;
    }

    this.renderDomLadder();
    this.layer.requestUpdate();
    emitChange(this);
  }

  onPriceTick() {
    if (!isOrderFlowActive(this.cfg) || this.view.replay) return;
    const lastPrice = this.view.bars?.at(-1)?.close ?? null;
    if (lastPrice > 0) this.feed.updateChartPrice(lastPrice, this.view.bars, this.view.tf?.sec);
  }

  patch(partial, opts = {}) {
    const next = normalizeOrderFlowCfg({
      ...this.cfg,
      ...partial,
      venues: partial.venues ? { ...this.cfg.venues, ...partial.venues } : this.cfg.venues,
    });
    const nextActive = isOrderFlowActive(next);
    if (nextActive) {
      this._quickPinned = true;
      this._lastActiveLayers = this._captureActiveLayers(next);
    } else if (!opts.keepQuickPinned) {
      this._quickPinned = false;
    }
    this.cfg = next;
    this.view.state.orderflow = next;
    this.view.hooks?.onChange?.(this.view);
    this.syncContext();
    this._syncQuickToggle();
    emitChange(this);
  }

  applyPreset(name) {
    const p = PRESETS[name];
    if (!p) return;
    this.patch(p);
  }

  clearHistory() {
    this.feed.clearHistory();
    this.layer.requestUpdate();
    emitChange(this);
  }

  _onFeedUpdate() {
    this.renderDomLadder();
    this.layer.requestUpdate();
    emitChange(this);
  }

  summary() {
    const active = isOrderFlowActive(this.cfg);
    const inReplay = !!this.view.replay;
    const rs = inReplay ? this.replayState : null;
    const venues = inReplay ? [] : this.feed.activeVenueList();
    const book = inReplay ? rs?.latestBook : this.feed.latestBook;
    const totBid = book?.totalBidUsd || 0;
    const totAsk = book?.totalAskUsd || 0;
    const imbal = totBid + totAsk > 0 ? Math.round((totBid / (totBid + totAsk)) * 100) : 50;
    const ageSec = this.feed.lastUpdateAt ? Math.max(0, (Date.now() - this.feed.lastUpdateAt) / 1000) : null;
    const oiUsd = inReplay ? (rs?.oiUsd || 0) : this.feed.oiUsd;
    const longShare = inReplay ? (rs?.longShare || 0.5) : (this.feed.longShare || 0.5);
    let cvdUsd = inReplay ? 0 : this.feed.sessionCvd;
    if (inReplay && rs?.barDelta?.size) {
      cvdUsd = 0;
      for (const d of rs.barDelta.values()) cvdUsd += d.usd || 0;
    }
    return {
      active,
      inReplay,
      status: inReplay ? 'replay' : this.feed.status,
      target: this.feed.target,
      venues,
      totBid,
      totAsk,
      imbal,
      oiUsd,
      longPct: Math.round(longShare * 100),
      fundingBps: inReplay ? 0 : (this.feed.fundingRate || 0) * 100,
      basisDisplay: inReplay ? '' : (this.feed.basis?.display || ''),
      cvdUsd,
      ageSec,
      replayBar: inReplay ? (this.view.bars?.length || 0) : 0,
      usesRealDelta: !!rs?.usesRealDelta,
      mixedDelta: !!rs?.mixedDelta,
      usesRealOi: !!rs?.usesRealOi,
      leaksBlocked: this._leaksBlocked,
      antiCheat: this.cfg.antiCheat,
    };
  }

  renderDomLadder() {
    const el = this._domEl;
    if (!el) return;
    const inReplay = !!this.view.replay;
    const book = inReplay ? this.replayState?.latestBook : this.feed.latestBook;
    if (!this.cfg.domLadder || !book) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    const asks = book.asks.slice(0, 10).reverse();
    const bids = book.bids.slice(0, 10);
    const all = [...asks, ...bids];
    let maxUsd = 1;
    for (const r of all) if (r.usd > maxUsd) maxUsd = r.usd;
    const prec = this.view.effectivePrecision?.() ?? this.view.meta?.precision ?? 2;

    const rowHtml = (r, side) => {
      const pct = Math.max(2, Math.round((r.usd / maxUsd) * 100));
      return `<div class="of-dom-row is-${side}">
        <span class="of-dom-bar" style="width:${pct}%"></span>
        <span class="of-dom-p">${fixed(r.p, prec)}</span>
        <span class="of-dom-q">${inReplay ? '~' : ''}${fmtUsdCompact(r.usd)}</span>
      </div>`;
    };

    const spread = (book.asks[0]?.p && book.bids[0]?.p) ? fixed(Math.max(0, book.asks[0].p - book.bids[0].p), prec) : '—';
    const title = inReplay ? 'DOM · Replay est.' : `DOM · ${esc(this.feed.target.label)}`;
    el.innerHTML = `
      <div class="of-dom-hdr">
        <span>${title}</span>
        <button type="button" data-of-dom-close aria-label="Close DOM">×</button>
      </div>
      <div class="of-dom-cols"><span>Price</span><span>Size</span></div>
      <div class="of-dom-list">${asks.map((r) => rowHtml(r, 'ask')).join('')}</div>
      <div class="of-dom-mid">${fixed(book.mid, prec)} <span>${spread}</span></div>
      <div class="of-dom-list">${bids.map((r) => rowHtml(r, 'bid')).join('')}</div>
    `;
  }

  destroy() {
    this._cancelReplayFetch();
    this.feed.stop();
    if (this.series) {
      try { this.series.detachPrimitive(this.layer); } catch { /* gone */ }
      this.series = null;
    }
    this._domEl?.remove();
    this._domEl = null;
    this._quickEl?.remove();
    this._quickEl = null;
  }
}

const LAYER_ICONS = {
  liquidity:   '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M2 4h12M2 8h8M2 12h10"/></svg>',
  liquidation: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9 1.5L3.5 9H8l-1 5.5L12.5 7H8l1-5.5z"/></svg>',
  bubbles:     '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="5.5" cy="9.5" r="3"/><circle cx="11" cy="5.5" r="2"/></svg>',
  delta:       '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M3 8v4M6.5 5v3M10 8v5M13 3.5V8M1.5 8h13"/></svg>',
  zones:       '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M2 4.5h12M2 11.5h12" stroke-dasharray="2.5 2"/><rect x="3" y="6.5" width="10" height="3" rx="0.6" opacity="0.45" fill="currentColor" stroke="none"/></svg>',
};
const LOCK_ICON = '<svg viewBox="0 0 14 14" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><rect x="2.5" y="6.2" width="9" height="6" rx="1.4"/><path d="M4.5 6.2V4.5a2.5 2.5 0 0 1 5 0v1.7"/></svg>';
const RESET_ICON = '<svg viewBox="0 0 14 14" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.5a4.5 4.5 0 1 1 1 3.3M2.5 3.5v3h3"/></svg>';
const PALETTE_GRADIENTS = {
  inferno: 'linear-gradient(90deg, #060a1c 0%, #1060a4 30%, #2abad4 52%, #ffc834 78%, #ff6018 90%, #fff4ba 100%)',
  thermal: 'linear-gradient(90deg, #040914 0%, #0c5c96 28%, #26b2e0 48%, #caf0ff 64%, #ffe048 78%, #ff7614 90%, #cc1212 100%)',
  plasma:  'linear-gradient(90deg, #160926 0%, #4e1f7d 30%, #b82f8a 62%, #f0923e 86%, #ffe88a 100%)',
  arctic:  'linear-gradient(90deg, #091326 0%, #155898 34%, #28c8de 66%, #ffd658 100%)',
};

// ---------------- Topbar Dropdown Popover Controller ----------------

export function initOrderFlowMenu({ button, menu, getView }) {
  if (!button || !menu) return { sync() {}, close() {} };

  let open = false;
  const close = () => {
    open = false;
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
  };

  const syncBtn = () => {
    const ctrl = getView()?.orderflow;
    const on = !!ctrl && isOrderFlowActive(ctrl.cfg);
    button.classList.toggle('on', on);
    button.classList.toggle('of-active', on);
  };

  let renderedController;
  const render = (metricsOnly = false) => {
    const ctrl = getView()?.orderflow;
    if (!ctrl) { menu.innerHTML = '<div class="of-empty">No active chart.</div>'; return; }
    const cfg = ctrl.cfg;
    const s = ctrl.summary();
    const vm = ctrl.feed.venueMeta;

    const statusTip = s.inReplay
      ? `Zero-lookahead lock active · Live feeds stopped · ${s.usesRealDelta ? 'Real historical delta' : s.mixedDelta ? 'Mixed historical and estimated delta' : 'Causal bar estimate'}${s.usesRealOi ? ' + real OI' : ''} · ${s.leaksBlocked} future records blocked`
      : s.status === 'live'
        ? `Live public order book · ${s.target.label}${s.target.isProxy ? ' (proxy)' : ''}${s.basisDisplay ? ` · basis ${s.basisDisplay}` : ''}`
        : 'Chart-derived structural liquidity';

    const statusBadge = s.inReplay
      ? `<span class="of-pill is-replay" title="${esc(statusTip)}">${LOCK_ICON}<span>Bar ${s.replayBar} · ${s.usesRealDelta ? 'Real Δ' : s.mixedDelta ? 'Mixed Δ' : 'Est.'}</span></span>`
      : s.status === 'live'
        ? `<span class="of-pill is-live" title="${esc(statusTip)}"><i class="of-dot is-live"></i><span>${esc(s.target.label)}</span></span>`
        : s.status === 'connecting'
          ? '<span class="of-pill is-busy"><i class="of-dot is-busy"></i><span>Connecting</span></span>'
          : `<span class="of-pill" title="${esc(statusTip)}"><span>Chart</span></span>`;

    const toggleRow = (key, label, tip) => `
      <button type="button" class="of-toggle-row ${cfg[key] ? 'on' : ''}" data-of-toggle="${key}" role="switch" aria-checked="${cfg[key]}" title="${esc(tip)}">
        <span class="of-row-icon">${LAYER_ICONS[key] || ''}</span>
        <span class="of-row-label">${label}</span>
        <span class="of-switch"><i></i></span>
      </button>`;

    const presetBtn = (id, label, isOn) =>
      `<button type="button" class="of-seg-btn ${isOn ? 'on' : ''}" data-of-preset="${id}">${label}</button>`;

    const venueChip = (key, shortName) => {
      const m = !s.inReplay && cfg.venues[key] ? vm[key] : null;
      const dot = m?.ok ? 'is-live' : cfg.venues[key] && s.target.venues?.[key] ? 'is-busy' : '';
      const sub = m?.ok ? `${m.levels}` : '';
      return `<button type="button" class="of-chip of-venue-chip ${cfg.venues[key] ? 'on' : ''}" data-of-venue="${key}" title="${key}">
        <i class="of-dot ${dot}"></i><span>${shortName}</span>${sub ? `<small>${sub}</small>` : ''}
      </button>`;
    };

    const isLiqOnly = cfg.liquidity && !cfg.liquidation && !cfg.bubbles && !cfg.delta && !cfg.zones;
    const isLiqdOnly = !cfg.liquidity && cfg.liquidation && !cfg.bubbles && !cfg.delta && !cfg.zones;
    const isFlow = cfg.liquidity && !cfg.liquidation && cfg.bubbles && cfg.delta && !cfg.zones;
    const isCombo = cfg.liquidity && cfg.liquidation && cfg.bubbles && cfg.delta && cfg.zones;

    const bidPct = s.imbal;
    const askPct = 100 - s.imbal;

    // Chart changes and feed ticks can arrive during a pointer drag. Only
    // replace the changing readouts; the browser must keep the range input.
    const html = `
      <div class="of-pop-hdr">
        <div class="of-pop-title">Heatmap</div>
        ${statusBadge}
      </div>

      <div class="of-seg" role="group" aria-label="Presets">
        ${presetBtn('off', 'Off', !s.active)}
        ${presetBtn('liquidity', 'Depth', isLiqOnly)}
        ${presetBtn('liquidation', 'Liq', isLiqdOnly)}
        ${presetBtn('orderflow', 'Flow', isFlow)}
        ${presetBtn('combo', 'All', isCombo)}
      </div>

      <div class="of-section">
        ${toggleRow('liquidity', 'Liquidity map', 'Resting bid/ask depth behind candles')}
        ${toggleRow('liquidation', 'Liquidations', 'OI & leverage liquidation clusters')}
        ${toggleRow('bubbles', 'Trade bubbles', 'Large aggressive buy/sell prints')}
        ${toggleRow('delta', 'Delta strip', 'Net taker buy minus sell volume')}
        ${toggleRow('zones', 'Stop zones', 'EQH/EQL stop pools & unfilled FVGs')}
      </div>

      <div class="of-inline-toggles">
        <button type="button" class="of-chip ${cfg.sideBars ? 'on' : ''}" data-of-toggle="sideBars" title="Right-edge resting depth bars">Depth bars</button>
        <button type="button" class="of-chip ${cfg.walls ? 'on' : ''}" data-of-toggle="walls" title="Top resting bid/ask wall lines">Walls</button>
        <button type="button" class="of-chip ${cfg.histBackdrop ? 'on' : ''}" data-of-toggle="histBackdrop" title="Show soft structural backdrop while live tape fills in">Backdrop</button>
        <button type="button" class="of-chip ${cfg.legend ? 'on' : ''}" data-of-toggle="legend" title="Compact color scale and clock skew pill">Legend</button>
        <button type="button" class="of-chip ${cfg.domLadder ? 'on' : ''}" data-of-toggle="domLadder" title="Floating order-book ladder">DOM</button>
        <button type="button" class="of-chip ${cfg.basisAlign ? 'on' : ''}" data-of-toggle="basisAlign" title="Align proxy perp prices to chart price">Basis</button>
      </div>

      <div class="of-controls">
        <div class="of-group-row">
          <span class="of-lbl">Venues</span>
          <div class="of-chips">
            ${venueChip('binance', 'BN')}
            ${venueChip('bybit', 'BY')}
            ${venueChip('okx', 'OKX')}
          </div>
        </div>

        <div class="of-group-row">
          <span class="of-lbl">Palette</span>
          <div class="of-chips of-chips-wrap">
            ${['inferno', 'thermal', 'plasma', 'arctic'].map((p) =>
              `<button type="button" class="of-chip of-pal-chip ${cfg.palette === p ? 'on' : ''}" data-of-palette="${p}" title="${p[0].toUpperCase() + p.slice(1)}">
                <i class="of-swatch" style="background:${PALETTE_GRADIENTS[p]}"></i>
                <span>${p[0].toUpperCase() + p.slice(1)}</span>
              </button>`
            ).join('')}
          </div>
        </div>

        <div class="of-group-row">
          <span class="of-lbl">Grid</span>
          <div class="of-chips">
            ${['auto', 'fine', 'coarse'].map((d) =>
              `<button type="button" class="of-chip ${cfg.binDensity === d ? 'on' : ''}" data-of-density="${d}">${d[0].toUpperCase() + d.slice(1)}</button>`
            ).join('')}
            <button type="button" class="of-chip of-icon-chip" data-of-clear title="Reset rolling buffer">${RESET_ICON}</button>
          </div>
        </div>
      </div>

      <div class="of-sliders of-sliders-3">
        <label>
          <span class="of-sl-hdr"><em>Opacity</em><b>${cfg.opacity}%</b></span>
          <input type="range" min="15" max="95" step="1" value="${cfg.opacity}" data-of-slider="opacity">
        </label>
        <label>
          <span class="of-sl-hdr"><em>Contrast</em><b>${cfg.contrast}%</b></span>
          <input type="range" min="50" max="250" step="5" value="${cfg.contrast}" data-of-slider="contrast">
        </label>
        <label>
          <span class="of-sl-hdr"><em>Cutoff</em><b>${cfg.cutoff}%</b></span>
          <input type="range" min="0" max="65" step="2" value="${cfg.cutoff}" data-of-slider="cutoff">
        </label>
      </div>

      <div class="of-metrics">
        <small>${s.inReplay || s.status !== 'live' ? 'Estimated depth' : s.venues.includes('OANDA') && s.venues.length === 1 ? 'OANDA · estimated from percentages' : 'Recorded depth · gaps unavailable'}${cfg.liquidation ? ' · Modelled liquidations' : ''}</small>
        <div class="of-imbal-head">
          <span class="of-bid">${s.inReplay ? '~' : ''}${fmtUsdCompact(s.totBid)}</span>
          <span class="of-imbal-mid">${bidPct}% / ${askPct}%</span>
          <span class="of-ask">${s.inReplay ? '~' : ''}${fmtUsdCompact(s.totAsk)}</span>
        </div>
        <div class="of-imbal-track" aria-hidden="true">
          <i class="is-bid" style="width:${bidPct}%"></i>
          <i class="is-ask" style="width:${askPct}%"></i>
        </div>
        <div class="of-stat-grid">
          <div><small>OI</small><b>${s.oiUsd > 0 ? fmtUsdCompact(s.oiUsd) : '—'}</b></div>
          <div><small>L / S</small><b>${s.oiUsd > 0 ? `${s.longPct}/${100 - s.longPct}` : '—'}</b></div>
          <div><small>CVD</small><b class="${s.cvdUsd >= 0 ? 'of-bid' : 'of-ask'}">${s.cvdUsd >= 0 ? '+' : '-'}${fmtUsdCompact(Math.abs(s.cvdUsd))}</b></div>
        </div>
      </div>
    `;
    if (metricsOnly && renderedController === ctrl && menu.querySelector('.of-metrics')) {
      const next = document.createElement('template');
      next.innerHTML = html;
      for (const selector of ['.of-pop-hdr', '.of-metrics', '.of-controls .of-group-row']) {
        menu.querySelector(selector)?.replaceWith(next.content.querySelector(selector));
      }
    } else {
      menu.innerHTML = html;
      renderedController = ctrl;
    }
  };

  const position = () => {
    const rawRect = button.getBoundingClientRect();
    const anchor = rawRect.width > 0 ? button : (document.getElementById('more-btn') || button);
    const r = anchor.getBoundingClientRect();
    const mw = Math.min(324, window.innerWidth - 16);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - mw - 8));
    menu.style.left = `${left}px`;
    menu.style.top = `${Math.max(48, r.bottom + 6)}px`;
    menu.style.width = `${mw}px`;
  };

  const openMenu = () => {
    open = true;
    render();
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    position();
  };

  button.addEventListener('click', (e) => {
    e.stopPropagation();
    if (open) close();
    else openMenu();
  });

  menu.addEventListener('click', (e) => {
    const ctrl = getView()?.orderflow;
    if (!ctrl) return;
    const preset = e.target.closest('[data-of-preset]')?.dataset.ofPreset;
    if (preset) { ctrl.applyPreset(preset); render(); syncBtn(); return; }

    const toggle = e.target.closest('[data-of-toggle]')?.dataset.ofToggle;
    if (toggle) { ctrl.patch({ [toggle]: !ctrl.cfg[toggle] }); render(); syncBtn(); return; }

    const venue = e.target.closest('[data-of-venue]')?.dataset.ofVenue;
    if (venue) { ctrl.patch({ venues: { [venue]: !ctrl.cfg.venues[venue] } }); render(); return; }

    const palette = e.target.closest('[data-of-palette]')?.dataset.ofPalette;
    if (palette) { ctrl.patch({ palette }); render(); return; }

    const density = e.target.closest('[data-of-density]')?.dataset.ofDensity;
    if (density) { ctrl.patch({ binDensity: density }); render(); return; }

    if (e.target.closest('[data-of-clear]')) { ctrl.clearHistory(); render(); }
  });

  menu.addEventListener('input', (e) => {
    const ctrl = getView()?.orderflow;
    const key = e.target.dataset?.ofSlider;
    if (!ctrl || !key) return;
    const val = Number(e.target.value);
    ctrl.patch({ [key]: val });
    const lbl = e.target.closest('label')?.querySelector('b');
    if (lbl) lbl.textContent = `${val}%`;
  });

  document.addEventListener('mousedown', (e) => {
    if (open && !menu.contains(e.target) && !button.contains(e.target)) close();
  });
  document.addEventListener('keydown', (e) => {
    if (open && e.key === 'Escape') close();
  });

  // Live metric refresh while dropdown is open (throttled)
  let menuRefreshAt = 0;
  onOrderFlowChange((ctrl) => {
    if (ctrl !== getView()?.orderflow) return;
    syncBtn();
    if (open && Date.now() - menuRefreshAt > 650) {
      menuRefreshAt = Date.now();
      render(true);
    }
  });

  return { sync: syncBtn, close, refresh: () => { syncBtn(); if (open) render(true); } };
}
