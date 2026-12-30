// Controller + Dropdown Popover + Compact Live HUD + Optional DOM Ladder for Order Flow / Heatmaps.
// Attaches seamlessly inside each ChartView without navigating away from the chart.

import { OrderFlowFeed, resolveOrderFlowTarget } from './orderflow-feed.js';
import { OrderFlowLayer, fmtUsdCompact } from './orderflow-layer.js';
import { buildCausalReplayState, fetchCausalBinanceHistory } from './orderflow-replay.js';
import { esc, fixed } from './util.js';

export const DEFAULT_ORDERFLOW_CFG = () => ({
  liquidity: false,      // Real L2 resting order-book heatmap (Bookmap-style crisp striations)
  liquidation: false,    // OI + leverage liquidation clusters
  bubbles: false,        // Aggressive executed trade bubbles
  delta: false,          // Per-candle taker buy/sell net delta strip
  cvdLine: false,        // Cumulative volume delta sub-line
  zones: false,          // Structural EQH/EQL stop pools & unfilled FVGs
  microEvents: false,    // Evidence-based walls/pull/stack/absorb/migration/cancel-watch (L2 only)
  sideBars: true,        // Right-edge synchronized bid/ask order-book profile
  showSvp: false,        // Visible-range OHLCV Volume-at-Price (distinct from L2 depth)
  liveTape: false,       // Full-width real-time Bookmap Tape (1s x-axis, auto-scaled Y!)
  showBids: true,        // Bid-side resting liquidity visibility
  showAsks: true,        // Ask-side resting liquidity visibility
  bidAskSplit: false,    // Separate emerald/crimson hue ramp for bids vs asks
  legend: true,          // Compact data-source, range & clock-skew pill
  domLadder: false,      // Floating live DOM ladder
  ohlcvEstimate: false,  // Explicit opt-in ONLY: estimated OHLCV replay bands when no L2 exists
  snapDelayed: false,    // Explicit opt-in ONLY: snap delayed bar feeds onto live L2 edge
  debugHud: false,       // Dev-only telemetry HUD overlay
  antiCheat: true,       // Strict zero-lookahead lock inside Backtest / Bar Replay
  palette: 'bookmap',    // 'bookmap' | 'inferno' | 'thermal' | 'plasma' | 'arctic'
  normMode: 'percentile_log', // 'percentile_log' | 'log' | 'sqrt' | 'linear'
  opacity: 80,           // 15..95
  contrast: 125,         // 50..250
  cutoff: 26,            // 0..75% intensity threshold / noise floor
  binDensity: 'auto',    // 'tick' | 'fine' | 'auto' | 'coarse'
  timeAggSec: 0,         // 0=auto | 2 | 5 | 15 | 60 | 300
  histDepth: 1200,       // 200..2400 snapshots retained per symbol
  minLiqUsd: 0,          // Minimum resting USD filter (0 = off)
  maxLiqUsd: 0,          // Max displayed USD cap (0 = auto)
  basisAlign: true,      // Auto-align proxy feeds (e.g. XAUUSDT -> EXNESS:XAUUSD)
  venues: { binance: true, bybit: true, okx: true },
});

export function normalizeOrderFlowCfg(raw = {}) {
  const base = DEFAULT_ORDERFLOW_CFG();
  if (!raw || typeof raw !== 'object') return base;
  const palettes = ['bookmap', 'inferno', 'thermal', 'plasma', 'arctic'];
  const normModes = ['percentile_log', 'log', 'sqrt', 'linear'];
  const densities = ['tick', 'fine', 'auto', 'coarse'];
  const timeAggs = [0, 2, 5, 15, 60, 300];
  const tAgg = Number(raw.timeAggSec);
  return {
    liquidity: !!raw.liquidity,
    liquidation: !!raw.liquidation,
    bubbles: !!raw.bubbles,
    delta: !!raw.delta,
    cvdLine: !!raw.cvdLine,
    zones: !!raw.zones,
    microEvents: !!raw.microEvents,
    sideBars: raw.sideBars !== false,
    showSvp: !!raw.showSvp,
    liveTape: !!raw.liveTape,
    showBids: raw.showBids !== false,
    showAsks: raw.showAsks !== false,
    bidAskSplit: !!raw.bidAskSplit,
    legend: raw.legend !== false,
    domLadder: !!raw.domLadder,
    ohlcvEstimate: !!raw.ohlcvEstimate,
    snapDelayed: !!raw.snapDelayed,
    debugHud: !!raw.debugHud,
    antiCheat: raw.antiCheat !== false,
    palette: palettes.includes(raw.palette) ? raw.palette : 'bookmap',
    normMode: normModes.includes(raw.normMode) ? raw.normMode : 'percentile_log',
    opacity: Number.isFinite(+raw.opacity) ? Math.max(15, Math.min(95, Math.round(+raw.opacity))) : 80,
    contrast: Number.isFinite(+raw.contrast) ? Math.max(50, Math.min(250, Math.round(+raw.contrast))) : 125,
    cutoff: Number.isFinite(+raw.cutoff) ? Math.max(0, Math.min(75, Math.round(+raw.cutoff))) : 26,
    binDensity: densities.includes(raw.binDensity) ? raw.binDensity : 'auto',
    timeAggSec: timeAggs.includes(tAgg) ? tAgg : 0,
    histDepth: Number.isFinite(+raw.histDepth) ? Math.max(60, Math.min(3600, Math.round(+raw.histDepth))) : 1200,
    minLiqUsd: Number.isFinite(+raw.minLiqUsd) ? Math.max(0, Math.round(+raw.minLiqUsd)) : 0,
    maxLiqUsd: Number.isFinite(+raw.maxLiqUsd) ? Math.max(0, Math.round(+raw.maxLiqUsd)) : 0,
    basisAlign: raw.basisAlign !== false,
    venues: {
      binance: raw.venues?.binance !== false,
      bybit: raw.venues?.bybit !== false,
      okx: raw.venues?.okx !== false,
    },
  };
}

export function isOrderFlowActive(cfg) {
  return !!(cfg?.liquidity || cfg?.liquidation || cfg?.bubbles || cfg?.delta || cfg?.cvdLine || cfg?.zones || cfg?.microEvents || cfg?.domLadder || cfg?.debugHud || cfg?.liveTape);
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

    this.feed.setOptions({ basisEnabled: this.cfg.basisAlign, binDensity: this.cfg.binDensity, histDepth: this.cfg.histDepth });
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
  bookmap: 'linear-gradient(90deg, #040e22 0%, #0a306c 24%, #1270ba 42%, #30c6ee 58%, #e2f6ff 70%, #ffe25c 80%, #ff7414 91%, #da1422 100%)',
  inferno: 'linear-gradient(90deg, #080a1c 0%, #162662 24%, #2a94c4 48%, #f4dc80 70%, #ff7618 86%, #fff8cc 100%)',
  thermal: 'linear-gradient(90deg, #040914 0%, #0c5c96 28%, #26b2e0 48%, #caf0ff 64%, #ffe048 78%, #ff7614 90%, #cc1212 100%)',
  plasma:  'linear-gradient(90deg, #160926 0%, #4e1f7d 30%, #b82f8a 62%, #f0923e 86%, #ffe88a 100%)',
  arctic:  'linear-gradient(90deg, #091326 0%, #155898 34%, #28c8de 66%, #ffd658 100%)',
};

// ---------------- Topbar Dropdown Popover Controller ----------------

export function initOrderFlowMenu({ button, menu, getView }) {
  if (!button || !menu) return { sync() {}, close() {} };

  let open = false;
  let activePane = 'layers'; // 'layers' | 'engine'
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

      <div class="of-tabs" role="tablist">
        <button type="button" class="of-tab ${activePane === 'layers' ? 'on' : ''}" data-of-tab="layers" role="tab">Layers</button>
        <button type="button" class="of-tab ${activePane === 'engine' ? 'on' : ''}" data-of-tab="engine" role="tab">Engine &amp; Filters</button>
      </div>

      ${activePane === 'layers' ? `
      <div class="of-section">
        ${toggleRow('liquidity', 'Liquidity map', 'Real Level 2 resting bid/ask depth')}
        ${toggleRow('liquidation', 'Liquidations', 'OI & leverage liquidation clusters')}
        ${toggleRow('bubbles', 'Trade bubbles', 'Large aggressive buy/sell prints')}
        ${toggleRow('delta', 'Delta strip', 'Net taker buy minus sell volume')}
        ${toggleRow('zones', 'Stop zones', 'EQH/EQL stop pools & unfilled FVGs')}
      </div>

      <div class="of-inline-toggles">
        <button type="button" class="of-chip ${cfg.liveTape ? 'on' : ''}" data-of-toggle="liveTape" title="Full-width real-time Bookmap Tape view (1s axis)">Live Tape</button>
        <button type="button" class="of-chip ${cfg.sideBars ? 'on' : ''}" data-of-toggle="sideBars" title="Right-edge bid/ask order-book profile">Profile</button>
        <button type="button" class="of-chip ${cfg.showSvp ? 'on' : ''}" data-of-toggle="showSvp" title="Overlay visible-range OHLCV volume profile">SVP</button>
        <button type="button" class="of-chip ${cfg.cvdLine ? 'on' : ''}" data-of-toggle="cvdLine" title="Cumulative volume delta line">CVD</button>
        <button type="button" class="of-chip ${cfg.showBids ? 'on' : ''}" data-of-toggle="showBids" title="Show resting bid liquidity">Bids</button>
        <button type="button" class="of-chip ${cfg.showAsks ? 'on' : ''}" data-of-toggle="showAsks" title="Show resting ask liquidity">Asks</button>
        <button type="button" class="of-chip ${cfg.microEvents ? 'on' : ''}" data-of-toggle="microEvents" title="Walls, pulling, stacking, absorption, migration & cancel watch (L2 only)">Micro</button>
        <button type="button" class="of-chip ${cfg.domLadder ? 'on' : ''}" data-of-toggle="domLadder" title="Floating order-book ladder">DOM</button>
        <button type="button" class="of-chip ${cfg.bidAskSplit ? 'on' : ''}" data-of-toggle="bidAskSplit" title="Distinct bid/ask color hues">Split Hue</button>
        <button type="button" class="of-chip ${cfg.legend ? 'on' : ''}" data-of-toggle="legend" title="Data source & scale pill">Legend</button>
      </div>
      ${!s.inReplay && s.target?.isProxy && s.target?.venues?.binanceF ? `
        <button type="button" class="of-live-switch" data-of-switch-sym="BINANCEF:${esc(s.target.venues.binanceF)}">
          <span>Chart feed is delayed? Switch to live</span><b>${esc(s.target.venues.binanceF)} →</b>
        </button>` : ''}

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
            ${['bookmap', 'inferno', 'thermal', 'plasma', 'arctic'].map((p) =>
              `<button type="button" class="of-chip of-pal-chip ${cfg.palette === p ? 'on' : ''}" data-of-palette="${p}" title="${p[0].toUpperCase() + p.slice(1)}">
                <i class="of-swatch" style="background:${PALETTE_GRADIENTS[p]}"></i>
                <span>${p[0].toUpperCase() + p.slice(1)}</span>
              </button>`
            ).join('')}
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
          <input type="range" min="0" max="75" step="2" value="${cfg.cutoff}" data-of-slider="cutoff">
        </label>
      </div>
      ` : `
      <div class="of-controls">
        <div class="of-group-row">
          <span class="of-lbl">Norm</span>
          <select class="of-select" data-of-select="normMode" aria-label="Normalization method">
            <option value="percentile_log" ${cfg.normMode === 'percentile_log' ? 'selected' : ''}>Percentile + Log</option>
            <option value="log" ${cfg.normMode === 'log' ? 'selected' : ''}>Logarithmic</option>
            <option value="sqrt" ${cfg.normMode === 'sqrt' ? 'selected' : ''}>Square Root</option>
            <option value="linear" ${cfg.normMode === 'linear' ? 'selected' : ''}>Linear</option>
          </select>
        </div>

        <div class="of-group-row">
          <span class="of-lbl">Price</span>
          <div class="of-chips">
            ${['tick', 'fine', 'auto', 'coarse'].map((d) =>
              `<button type="button" class="of-chip ${cfg.binDensity === d ? 'on' : ''}" data-of-density="${d}">${d[0].toUpperCase() + d.slice(1)}</button>`
            ).join('')}
          </div>
        </div>

        <div class="of-group-row">
          <span class="of-lbl">Time</span>
          <select class="of-select" data-of-select="timeAggSec" aria-label="Time aggregation">
            ${[[0, 'Auto LOD'], [2, '2 sec'], [5, '5 sec'], [15, '15 sec'], [60, '1 min'], [300, '5 min']].map(([v, lbl]) =>
              `<option value="${v}" ${cfg.timeAggSec === v ? 'selected' : ''}>${lbl}</option>`
            ).join('')}
          </select>
        </div>

        <div class="of-group-row">
          <span class="of-lbl">Depth</span>
          <select class="of-select" data-of-select="histDepth" aria-label="Historical depth">
            ${[200, 600, 1200, 2400].map((v) =>
              `<option value="${v}" ${cfg.histDepth === v ? 'selected' : ''}>${v} snapshots</option>`
            ).join('')}
          </select>
        </div>

        <div class="of-num-grid">
          <label>
            <span>Min USD (0=off)</span>
            <input type="number" min="0" step="10000" value="${cfg.minLiqUsd}" data-of-num="minLiqUsd">
          </label>
          <label>
            <span>Max USD (0=auto)</span>
            <input type="number" min="0" step="50000" value="${cfg.maxLiqUsd}" data-of-num="maxLiqUsd">
          </label>
        </div>

        <div class="of-inline-toggles">
          <button type="button" class="of-chip ${cfg.basisAlign ? 'on' : ''}" data-of-toggle="basisAlign" title="Align proxy perp prices to chart price">Basis</button>
          <button type="button" class="of-chip ${cfg.snapDelayed ? 'on' : ''}" data-of-toggle="snapDelayed" title="Opt-in: visually snap delayed feeds onto last candle">Snap Lag</button>
          <button type="button" class="of-chip ${cfg.ohlcvEstimate ? 'on' : ''}" data-of-toggle="ohlcvEstimate" title="Opt-in: show estimated OHLCV bands during replay without L2">Est. Replay</button>
          <button type="button" class="of-chip ${cfg.debugHud ? 'on' : ''}" data-of-toggle="debugHud" title="Development telemetry overlay">Debug HUD</button>
          <button type="button" class="of-chip of-icon-chip" data-of-clear title="Reset recorded L2 ring buffer">${RESET_ICON}</button>
        </div>
      </div>
      ` }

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
    const switchSym = e.target.closest('[data-of-switch-sym]')?.dataset.ofSwitchSym;
    if (switchSym) {
      ctrl.view?.setSymbol?.(switchSym);
      close();
      return;
    }

    const nextTab = e.target.closest('[data-of-tab]')?.dataset.ofTab;
    if (nextTab) { activePane = nextTab; render(); return; }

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

  menu.addEventListener('change', (e) => {
    const ctrl = getView()?.orderflow;
    if (!ctrl) return;
    const selKey = e.target.dataset?.ofSelect;
    if (selKey) {
      const raw = e.target.value;
      ctrl.patch({ [selKey]: selKey === 'normMode' ? raw : Number(raw) });
      render();
      return;
    }
    const numKey = e.target.dataset?.ofNum;
    if (numKey) {
      ctrl.patch({ [numKey]: Math.max(0, Number(e.target.value) || 0) });
      render();
    }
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
