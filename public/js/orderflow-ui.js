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
  sideBars: true,     // Right-edge resting bid/ask histogram (Image 2)
  domLadder: false,   // Compact floating live DOM price ladder
  antiCheat: true,    // Strict zero-lookahead lock inside Backtest / Bar Replay
  palette: 'thermal', // 'thermal' | 'plasma' | 'arctic'
  opacity: 68,        // 15..95
  contrast: 120,      // 50..250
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
    domLadder: !!raw.domLadder,
    antiCheat: raw.antiCheat !== false,
    palette: ['thermal', 'plasma', 'arctic'].includes(raw.palette) ? raw.palette : 'thermal',
    opacity: Number.isFinite(+raw.opacity) ? Math.max(15, Math.min(95, Math.round(+raw.opacity))) : 68,
    contrast: Number.isFinite(+raw.contrast) ? Math.max(50, Math.min(250, Math.round(+raw.contrast))) : 120,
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
    this.layer = new OrderFlowLayer(view, this.feed, () => this.cfg, () => this.replayState);
    this.series = null;
    this._connectedKey = '';
    this._domEl = null;
    this._mountDomOverlays();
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
    this.feed.enabledVenues = { ...this.cfg.venues };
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
    if (this._replayAbort) { try { this._replayAbort.abort(); } catch { /* noop */ } this._replayAbort = null; }
  }

  /** Rebuilds the causal zero-lookahead replay snapshot whenever replay starts or steps a bar. */
  onReplayStep() {
    if (!isOrderFlowActive(this.cfg) || !this.view.replay) return;
    const bars = this.view.bars || [];
    if (!bars.length) return;
    const last = bars[bars.length - 1];
    const tfSec = this.view.tf?.sec || 3600;
    const lastUtc = Number.isFinite(last.utcTime) ? last.utcTime : last.time;
    const cutoffSec = this.cfg.antiCheat
      ? Math.min(lastUtc, Number.isFinite(this.view.replay.clock) ? this.view.replay.clock : lastUtc)
      : lastUtc;

    // Fetch real historical Binance delta/OI strictly <= cutoffMs (throttled per 10-bar window or jump)
    const target = resolveOrderFlowTarget(this.view.state.symbol);
    const binanceSym = target.venues?.binanceF;
    if (binanceSym && (this.cfg.delta || this.cfg.liquidation || this.cfg.bubbles)) {
      const bucketKey = `${binanceSym}|${tfSec}|${Math.floor(cutoffSec / (tfSec * 12))}`;
      if (bucketKey !== this._replayHistKey) {
        this._replayHistKey = bucketKey;
        this._cancelReplayFetch();
        const ac = new AbortController();
        this._replayAbort = ac;
        fetchCausalBinanceHistory(binanceSym, tfSec, cutoffSec * 1000, ac.signal)
          .then((hist) => {
            if (ac.signal.aborted || !this.view.replay) return;
            this._replayHist = hist;
            this._leaksBlocked += hist.blocked || 0;
            this._replayCacheKey = ''; // trigger refresh with real delta/OI
            this.onReplayStep();
          })
          .catch(() => {});
      }
    }

    const histSig = this._replayHist ? `${this._replayHist.realDeltaCount}|${this._replayHist.realOi ? 1 : 0}` : '0|0';
    const key = `${this.view.state.symbol}|${tfSec}|${bars.length}|${lastUtc}|${last.close}|${this.cfg.binDensity}|${histSig}`;
    if (key !== this._replayCacheKey) {
      this._replayCacheKey = key;
      this.replayState = buildCausalReplayState(bars, {
        cutoffUtcSec: cutoffSec,
        binDensity: this.cfg.binDensity,
        realDelta: this._replayHist?.barDelta || null,
        realOiUsd: this._replayHist?.oiUsd || 0,
      });
      this._leaksBlocked += this.replayState.audit?.blocked || 0;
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

  patch(partial) {
    const next = normalizeOrderFlowCfg({
      ...this.cfg,
      ...partial,
      venues: partial.venues ? { ...this.cfg.venues, ...partial.venues } : this.cfg.venues,
    });
    this.cfg = next;
    this.view.state.orderflow = next;
    this.view.hooks?.onChange?.(this.view);
    this.syncContext();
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
    const venues = this.feed.activeVenueList();
    const book = inReplay ? rs?.latestBook : this.feed.latestBook;
    const totBid = book?.totalBidUsd || 0;
    const totAsk = book?.totalAskUsd || 0;
    const imbal = totBid + totAsk > 0 ? Math.round((totBid / (totBid + totAsk)) * 100) : 50;
    const ageSec = this.feed.lastUpdateAt ? Math.max(0, (Date.now() - this.feed.lastUpdateAt) / 1000) : null;
    const oiUsd = inReplay ? (rs?.oiUsd || 0) : this.feed.oiUsd;
    const longShare = inReplay ? (rs?.longShare || 0.5) : (this.feed.longShare || 0.5);
    let cvdUsd = this.feed.sessionCvd;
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
      const pct = Math.max(3, Math.round((r.usd / maxUsd) * 100));
      return `<div class="of-dom-row is-${side}">
        <span class="of-dom-bar" style="width:${pct}%"></span>
        <span class="of-dom-p">${fixed(r.p, prec)}</span>
        <span class="of-dom-q">${inReplay ? '~' : ''}${fmtUsdCompact(r.usd)}</span>
      </div>`;
    };

    const spread = (book.asks[0]?.p && book.bids[0]?.p) ? fixed(Math.max(0, book.asks[0].p - book.bids[0].p), prec) : '—';
    const title = inReplay ? 'DOM · REPLAY EST' : `DOM · ${esc(this.feed.target.label)}`;
    el.innerHTML = `
      <div class="of-dom-hdr">
        <span>${title}</span>
        <button type="button" data-of-dom-close aria-label="Close DOM">×</button>
      </div>
      <div class="of-dom-list">${asks.map((r) => rowHtml(r, 'ask')).join('')}</div>
      <div class="of-dom-mid">${fixed(book.mid, prec)} <span>spr ${spread}</span></div>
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
  }
}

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

  const render = () => {
    const ctrl = getView()?.orderflow;
    if (!ctrl) { menu.innerHTML = '<div class="of-empty">No active chart.</div>'; return; }
    const cfg = ctrl.cfg;
    const s = ctrl.summary();
    const vm = ctrl.feed.venueMeta;

    const statusBadge = s.inReplay
      ? '<span class="of-pill is-shield">ZERO-LOOKAHEAD</span>'
      : s.status === 'live'
        ? `<span class="of-pill is-live">LIVE · ${esc(s.target.label)}${s.target.isProxy ? ' (proxy)' : ''}</span>`
        : s.status === 'connecting'
          ? '<span class="of-pill is-busy">Connecting…</span>'
          : '<span class="of-pill is-est">Structural (Chart)</span>';

    const antiCheatBanner = s.inReplay
      ? `<div class="of-anticheat-banner">
          <b>Anti-Cheat Locked · Bar #${s.replayBar}</b>
          <span>Live feeds stopped. Every wall, bubble, delta &amp; liquidation only sees candles &le; current replay bar (${s.usesRealDelta ? 'REAL historical Δ' : 'causal estimate'}${s.usesRealOi ? ' + REAL OI' : ''}, ${s.leaksBlocked} future records blocked).</span>
        </div>`
      : '';

    const toggleRow = (key, title, desc) => `
      <button type="button" class="of-toggle-row ${cfg[key] ? 'on' : ''}" data-of-toggle="${key}" role="switch" aria-checked="${cfg[key]}">
        <div class="of-toggle-copy">
          <b>${title}</b>
          <span>${desc}</span>
        </div>
        <span class="of-switch"><i></i></span>
      </button>`;

    const presetBtn = (id, label, isOn) =>
      `<button type="button" class="of-chip ${isOn ? 'on' : ''}" data-of-preset="${id}">${label}</button>`;

    const venueChip = (key, label) => {
      const m = vm[key];
      const dot = m?.ok ? 'is-live' : cfg.venues[key] && s.target.venues?.[key] ? 'is-busy' : '';
      const sub = m?.ok ? `${m.levels}` : '';
      return `<button type="button" class="of-chip of-venue-chip ${cfg.venues[key] ? 'on' : ''}" data-of-venue="${key}">
        <span class="of-dot ${dot}"></span>${label}${sub ? ` <small>${sub}</small>` : ''}
      </button>`;
    };

    const isLiqOnly = cfg.liquidity && !cfg.liquidation && !cfg.bubbles && !cfg.delta && !cfg.zones;
    const isLiqdOnly = !cfg.liquidity && cfg.liquidation && !cfg.bubbles && !cfg.delta && !cfg.zones;
    const isFlow = cfg.liquidity && !cfg.liquidation && cfg.bubbles && cfg.delta && !cfg.zones;
    const isCombo = cfg.liquidity && cfg.liquidation && cfg.bubbles && cfg.delta && cfg.zones;

    menu.innerHTML = `
      <div class="of-pop-hdr">
        <div class="of-pop-title">Heatmap &amp; Order Flow</div>
        ${statusBadge}
      </div>
      ${antiCheatBanner}

      <div class="of-presets">
        ${presetBtn('off', 'Off', !s.active)}
        ${presetBtn('liquidity', 'Liquidity', isLiqOnly)}
        ${presetBtn('liquidation', 'Liquidation', isLiqdOnly)}
        ${presetBtn('orderflow', 'Order Flow', isFlow)}
        ${presetBtn('combo', 'Combo', isCombo)}
      </div>

      <div class="of-section">
        ${toggleRow('liquidity', 'Liquidity Heatmap', 'Resting bid/ask walls behind candles')}
        ${toggleRow('liquidation', 'Liquidation Heatmap', 'OI &amp; leverage cluster magnets')}
        ${toggleRow('bubbles', 'Trade Bubbles', 'Aggressive whale buy/sell prints')}
        ${toggleRow('delta', 'Candle Delta Strip', 'Real taker buy minus sell volume')}
        ${toggleRow('zones', 'Stop-Hunt Zones', 'EQH/EQL stop pools &amp; unfilled FVGs')}
      </div>

      <div class="of-inline-toggles">
        <button type="button" class="of-chip ${cfg.sideBars ? 'on' : ''}" data-of-toggle="sideBars">Depth Bars</button>
        <button type="button" class="of-chip ${cfg.domLadder ? 'on' : ''}" data-of-toggle="domLadder">DOM Ladder</button>
        <button type="button" class="of-chip ${cfg.basisAlign ? 'on' : ''}" data-of-toggle="basisAlign" title="Shift proxy feed prices (e.g. XAUUSDT) to match spot chart price">Auto Basis</button>
      </div>

      <div class="of-group-row">
        <span class="of-lbl">Venues</span>
        <div class="of-chips">
          ${venueChip('binance', 'Binance')}
          ${venueChip('bybit', 'Bybit')}
          ${venueChip('okx', 'OKX')}
        </div>
      </div>

      <div class="of-group-row">
        <span class="of-lbl">Palette</span>
        <div class="of-chips">
          ${['thermal', 'plasma', 'arctic'].map((p) =>
            `<button type="button" class="of-chip ${cfg.palette === p ? 'on' : ''}" data-of-palette="${p}">${p[0].toUpperCase() + p.slice(1)}</button>`
          ).join('')}
        </div>
      </div>

      <div class="of-sliders">
        <label>
          <span>Opacity <b>${cfg.opacity}%</b></span>
          <input type="range" min="15" max="95" step="1" value="${cfg.opacity}" data-of-slider="opacity">
        </label>
        <label>
          <span>Contrast <b>${cfg.contrast}%</b></span>
          <input type="range" min="50" max="250" step="5" value="${cfg.contrast}" data-of-slider="contrast">
        </label>
      </div>

      <div class="of-group-row">
        <span class="of-lbl">Rows</span>
        <div class="of-chips">
          ${['auto', 'fine', 'coarse'].map((d) =>
            `<button type="button" class="of-chip ${cfg.binDensity === d ? 'on' : ''}" data-of-density="${d}">${d[0].toUpperCase() + d.slice(1)}</button>`
          ).join('')}
          <button type="button" class="of-chip of-clear" data-of-clear title="Reset rolling depth buffer">Reset</button>
        </div>
      </div>

      <div class="of-metrics">
        <div><small>Book Bid / Ask</small><span><b class="of-bid">${fmtUsdCompact(s.totBid)}</b> / <b class="of-ask">${fmtUsdCompact(s.totAsk)}</b> (${s.imbal}% B)</span></div>
        <div><small>Open Interest</small><span>${s.oiUsd > 0 ? fmtUsdCompact(s.oiUsd) : '—'}</span></div>
        <div><small>Long / Short</small><span>${s.oiUsd > 0 ? `${s.longPct}% / ${100 - s.longPct}%` : '—'}</span></div>
        <div><small>Funding · CVD</small><span>${s.oiUsd > 0 ? `${s.fundingBps >= 0 ? '+' : ''}${s.fundingBps.toFixed(4)}%` : '—'} · ${s.cvdUsd >= 0 ? '+' : '-'}${fmtUsdCompact(Math.abs(s.cvdUsd))}</span></div>
      </div>
    `;
  };

  const position = () => {
    const rawRect = button.getBoundingClientRect();
    const anchor = rawRect.width > 0 ? button : (document.getElementById('more-btn') || button);
    const r = anchor.getBoundingClientRect();
    const mw = Math.min(340, window.innerWidth - 16);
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
      render();
    }
  });

  return { sync: syncBtn, close, refresh: () => { syncBtn(); if (open) render(); } };
}
