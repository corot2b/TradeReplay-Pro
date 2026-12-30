// Institutional Order Flow & Liquidity Heatmap Primitive for Backframe's Canvas2D ChartEngine.
//
// Core invariants:
//   1) Single authoritative coordinate system: uses chart.timeScale() & series.priceToCoordinate()
//      directly (handles Linear, Log, Percentage, IndexedTo100, and inverted price scales).
//   2) Data honesty: real L2 snapshots ('live_l2' / 'recorded_l2'), broker books ('oanda_book'),
//      and OHLCV-derived estimates ('ohlcv_derived') are strictly separated. Candle volume is
//      never disguised as historical L2 liquidity. Missing gaps stay empty.
//   3) Exact discrete Bookmap-style cell geometry: horizontal price striations sized from the
//      actual price aggregation step (zero thick blurry Gaussian smearing, zero infinite stretching).
//   4) High performance: binary-search viewport culling, LOD aggregation, and dirty-key cached
//      offscreen bitmap rendering so crosshair hover never rebuilds the heatmap raster.

import { computeStructuralLiquidity } from './orderflow-feed.js';
import {
  SOURCE_TYPES,
  isRealL2Source,
  lowerBoundTime,
  upperBoundTime,
  aggregateSnapshotsByTime,
  aggregateLevelsByPrice,
  computeVisibleVolumeProfile,
} from './orderflow-store.js';
import { detectMicrostructureEvents } from './orderflow-micro.js';

function buildLut(stops) {
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let a = stops[0], b = stops[stops.length - 1];
    for (let k = 0; k < stops.length - 1; k++) {
      if (t >= stops[k][0] && t <= stops[k + 1][0]) { a = stops[k]; b = stops[k + 1]; break; }
    }
    const span = Math.max(1e-6, b[0] - a[0]);
    const u = Math.max(0, Math.min(1, (t - a[0]) / span));
    lut[i * 3]     = Math.round(a[1] + (b[1] - a[1]) * u);
    lut[i * 3 + 1] = Math.round(a[2] + (b[2] - a[2]) * u);
    lut[i * 3 + 2] = Math.round(a[3] + (b[3] - a[3]) * u);
  }
  return lut;
}

export const HEAT_PALETTES = {
  // Authentic Bookmap dark-mode ramp: transparent -> deep navy -> cobalt -> electric cyan -> ice-gold -> amber -> blaze orange -> crimson
  bookmap: buildLut([
    [0.00, 4,   14,  34],
    [0.18, 10,  48, 108],
    [0.36, 18, 112, 186],
    [0.54, 48, 198, 238],
    [0.68, 226, 246, 255],
    [0.78, 255, 226,  92],
    [0.89, 255, 116,  20],
    [1.00, 218,  20,  34],
  ]),
  inferno: buildLut([
    [0.00, 8,   10,  28],
    [0.20, 22,  38,  98],
    [0.42, 42, 148, 196],
    [0.64, 244, 220, 128],
    [0.82, 255, 118,  24],
    [1.00, 255, 248, 204],
  ]),
  thermal: buildLut([
    [0.00, 4,    9,  22],
    [0.18, 8,   40,  86],
    [0.36, 14, 108, 174],
    [0.54, 48, 198, 236],
    [0.70, 214, 244, 255],
    [0.80, 255, 224,  72],
    [0.91, 255, 118,  20],
    [1.00, 220,  28,  24],
  ]),
  plasma: buildLut([
    [0.00, 20,   8,  38],
    [0.26, 72,  26, 126],
    [0.52, 172, 48, 148],
    [0.78, 244, 146, 62],
    [1.00, 255, 242, 152],
  ]),
  arctic: buildLut([
    [0.00, 10,  20,  46],
    [0.28, 18,  92, 162],
    [0.58, 42, 206, 228],
    [0.82, 192, 248, 255],
    [1.00, 255, 220, 106],
  ]),
  liquidation: buildLut([
    [0.00, 38,  16,  72],
    [0.30, 56,  72, 176],
    [0.60, 28, 196, 202],
    [0.84, 204, 244, 78],
    [1.00, 255, 234, 64],
  ]),
  bidSplit: buildLut([
    [0.00, 4,   28,  28],
    [0.35, 12, 106,  92],
    [0.68, 24, 198, 154],
    [0.88, 134, 248, 202],
    [1.00, 234, 255, 244],
  ]),
  askSplit: buildLut([
    [0.00, 34,   8,  18],
    [0.35, 132, 24,  48],
    [0.68, 234, 64,  64],
    [0.88, 255, 174,  58],
    [1.00, 255, 244, 192],
  ]),
};

export function mapHeatColor(norm, paletteName = 'bookmap', alpha = 1) {
  const lut = HEAT_PALETTES[paletteName] || HEAT_PALETTES.bookmap;
  const idx = Math.max(0, Math.min(255, Math.round(norm * 255))) * 3;
  return `rgba(${lut[idx]},${lut[idx + 1]},${lut[idx + 2]},${alpha.toFixed(3)})`;
}

export function fmtUsdCompact(v) {
  if (!Number.isFinite(v) || v <= 0) return '$0';
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(v >= 1e7 ? 1 : 2)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(v >= 1e4 ? 0 : 1)}K`;
  return `$${Math.round(v)}`;
}

function fmtDeltaVol(v) {
  const abs = Math.abs(v);
  const sign = v >= 0 ? '+' : '-';
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(abs >= 1e4 ? 0 : 1)}k`;
  if (abs >= 10) return `${sign}${Math.round(abs)}`;
  return `${sign}${abs.toFixed(1)}`;
}

function fmtUtcHms(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '—';
  const d = new Date(sec * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

function fmtSkew(sec) {
  const s = Math.abs(Math.round(sec));
  if (s < 120) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function quantile(sorted, q) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * q)))];
}

/**
 * Configurable liquidity intensity normalizer supporting 4 mathematical modes:
 *   - 'percentile_log' : P(cutoff)-to-P97 clipped log-hybrid (default; outlier-proof)
 *   - 'log'            : Pure logarithmic compression log1p(x) / log1p(max)
 *   - 'sqrt'           : Square-root scaling sqrt(x / max)
 *   - 'linear'         : Raw linear proportion x / max
 */
export function computeHeatScale(values, {
  cutoffPct = 0.28,
  highPct = 0.97,
  contrast = 1.25,
  prevCap = null,
  normMode = 'percentile_log',
  maxCapOverride = 0,
  minLiqUsd = 0,
} = {}) {
  const positive = [];
  const floorUsd = Math.max(0, Number(minLiqUsd) || 0);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (Number.isFinite(v) && v > 0 && v >= floorUsd) positive.push(v);
  }
  if (!positive.length) return { lo: floorUsd, hi: Math.max(floorUsd + 1, 1), norm: () => 0 };
  positive.sort((a, b) => a - b);

  const loQ = Math.max(0, Math.min(0.8, cutoffPct));
  const hiQ = Math.max(loQ + 0.08, Math.min(0.995, highPct));
  const pctLo = positive.length >= 6 ? quantile(positive, loQ) : positive[0] * 0.2;
  const lo = Math.max(floorUsd, normMode === 'percentile_log' ? pctLo : (floorUsd || pctLo * 0.5));

  const maxHiIdx = positive.length >= 10 ? positive.length - 2 : positive.length - 1;
  const pCap = positive.length >= 4
    ? positive[Math.min(maxHiIdx, Math.max(0, Math.floor(positive.length * hiQ)))]
    : positive[positive.length - 1];
  const rawMax = positive[positive.length - 1];
  const targetHi = Number(maxCapOverride) > 0
    ? Number(maxCapOverride)
    : normMode === 'percentile_log'
      ? Math.max(lo + 1, pCap)
      : Math.max(lo + 1, rawMax);

  // Temporal EMA smoothing prevents sudden brightness flashing when a wall cancels
  const hi = Number(maxCapOverride) > 0
    ? targetHi
    : (Number.isFinite(prevCap) && prevCap > 0 ? prevCap * 0.82 + targetHi * 0.18 : targetHi);

  const logLo = Math.log1p(Math.max(0, lo));
  const logHi = Math.log1p(Math.max(lo + 1, hi));
  const logSpan = Math.max(1e-6, logHi - logLo);
  const linSpan = Math.max(1, hi - lo);
  const c = Math.max(0.5, Math.min(2.6, contrast));

  const norm = (usd) => {
    if (!Number.isFinite(usd) || usd <= lo) return 0;
    let raw;
    if (normMode === 'linear') {
      raw = Math.min(1, (usd - lo) / linSpan);
    } else if (normMode === 'sqrt') {
      raw = Math.sqrt(Math.min(1, (usd - lo) / linSpan));
    } else if (normMode === 'log') {
      raw = Math.min(1, (Math.log1p(usd) - logLo) / logSpan);
    } else {
      const logN = Math.min(1, (Math.log1p(usd) - logLo) / logSpan);
      const linN = Math.min(1, (usd - lo) / linSpan);
      raw = logN * 0.56 + Math.pow(linN, 0.72) * 0.44;
    }
    return Math.max(0, Math.min(1, Math.pow(raw, 1 / c)));
  };

  return { lo, hi, norm };
}

/**
 * Checks clock skew between live L2 wall-clock observations and the chart's latest candle.
 * By default (`snapDelayed = false`) returns `shiftSec = 0` so timestamps are NEVER silently
 * falsified! Opt-in `snapDelayed = true` shifts delayed proxy feeds onto the active candle edge.
 */
export function computeLiveTimeAnchor(cols, bars, tfSec = 60, tzOffset = 0, snapDelayed = false) {
  if (!bars?.length) return { skewed: false, skewSec: 0, shiftSec: 0, lastUtc: 0, latestT: 0 };
  const last = bars[bars.length - 1];
  const lastUtc = Number.isFinite(last.utcTime) ? last.utcTime : last.time - tzOffset;
  const latestT = cols?.length ? cols[cols.length - 1].t : Math.floor(Date.now() / 1000);
  const safeTf = Math.max(1, tfSec || 60);
  const skewSec = latestT - (lastUtc + safeTf);
  const threshold = Math.max(120, safeTf * 2);
  const skewed = skewSec > threshold || skewSec < -Math.max(300, safeTf * 4);
  const shiftSec = skewed && snapDelayed ? (lastUtc + safeTf) - latestT : 0;
  return { skewed, skewSec, shiftSec, lastUtc, latestT };
}

/** Max-pools overlapping subpixel heat columns so zooming out never blinks or drops walls. */
export function aggregateHeatColumns(slices, maxBins = 400) {
  if (!slices.length) return [];
  const ordered = slices.slice().sort((a, b) => a.x0 - b.x0);
  const out = [];
  for (const sl of ordered) {
    const prev = out[out.length - 1];
    if (prev && Math.floor(sl.x0) === Math.floor(prev.x0) && Math.ceil(sl.x1) - Math.floor(prev.x0) <= 2) {
      prev.x1 = Math.max(prev.x1, sl.x1);
      prev.alpha = Math.max(prev.alpha, sl.alpha);
      prev.step = sl.step ?? prev.step;
      prev.maxUsd = Math.max(prev.maxUsd || 0, sl.maxUsd || 0);
      if (sl.bids?.length) {
        const bm = prev._bm || new Map(prev.bids);
        for (const [p, usd] of sl.bids) if (usd > (bm.get(p) || 0)) bm.set(p, usd);
        prev._bm = bm;
        prev.bids = null;
      }
      if (sl.asks?.length) {
        const am = prev._am || new Map(prev.asks);
        for (const [p, usd] of sl.asks) if (usd > (am.get(p) || 0)) am.set(p, usd);
        prev._am = am;
        prev.asks = null;
      }
    } else {
      out.push({ ...sl, _bm: null, _am: null });
    }
    if (out.length > maxBins) break;
  }
  for (const item of out) {
    if (item._bm) { item.bids = [...item._bm.entries()]; delete item._bm; }
    if (item._am) { item.asks = [...item._am.entries()]; delete item._am; }
  }
  return out;
}

/** Realistic rolling trade-bubble radius so a single small print never blows up into a huge orb. */
export function computeBubbleRadius(usd, refSizes = []) {
  if (!(usd > 0)) return 0;
  const sorted = refSizes.filter((v) => v > 0).sort((a, b) => a - b);
  let p50 = 150_000;
  let p95 = 2_000_000;
  if (sorted.length >= 6) {
    p50 = Math.max(25_000, quantile(sorted, 0.45));
    p95 = Math.max(p50 * 4, quantile(sorted, 0.96));
  } else if (sorted.length > 0) {
    p50 = Math.max(50_000, Math.min(sorted[0], 250_000));
    p95 = Math.max(p50 * 8, 2_000_000);
  }
  const ratio = Math.max(0, (usd - p50 * 0.35) / Math.max(1, p95 - p50 * 0.35));
  return Math.max(4.5, Math.min(18.5, 4.5 + Math.sqrt(Math.min(1.6, ratio)) * 11));
}

/** Chooses LOD price aggregation step based on user setting + current pixel height per tick. */
export function chooseLodPriceStep(baseStep, binDensity, pxPerPrice) {
  const safeBase = Math.max(1e-9, baseStep || 0.5);
  const mult = binDensity === 'tick' ? 1 : binDensity === 'fine' ? 1 : binDensity === 'coarse' ? 4 : 2;
  let step = safeBase * mult;
  // Auto-escalate cleanly when zoomed far out so cells remain >= ~2px tall (max-pooled!)
  const minPx = binDensity === 'tick' ? 1.5 : 2.2;
  let guard = 0;
  while (pxPerPrice > 0 && step * pxPerPrice < minPx && guard < 10) {
    step *= 2;
    guard++;
  }
  return step;
}

/** Computes crisp auto time aggregation bucket (seconds) given visible span in pixels & seconds. */
export function chooseLodTimeBucket(timeAggSec, visSpanSec, plotW) {
  if (Number(timeAggSec) > 0) return Number(timeAggSec);
  const secPerPx = visSpanSec / Math.max(1, plotW);
  if (secPerPx <= 1.2) return 0;
  if (secPerPx <= 3.5) return 5;
  if (secPerPx <= 10) return 15;
  if (secPerPx <= 35) return 60;
  if (secPerPx <= 120) return 300;
  return 900;
}

export class OrderFlowLayer {
  constructor(view, feed, getCfg, getReplayState = () => null) {
    this.view = view;
    this.feed = feed;
    this.getCfg = getCfg;
    this.getReplayState = getReplayState;
    this.chart = null;
    this.series = null;
    this.request = null;
    this._structCache = { key: '', data: null };
    this._heatCanvas = null;
    this._heatCtx = null;
    this._cacheKey = '';
    this._emaCap = null;
    this._lastSymbol = '';
    this._lastLegend = null;
    this._microCache = { key: '', events: [] };
    this.debugMetrics = {
      sourceType: SOURCE_TYPES.UNAVAILABLE,
      loadedObs: 0,
      visibleCells: 0,
      priceAgg: 0,
      timeAgg: 0,
      visFromSec: 0,
      visToSec: 0,
      loPrice: 0,
      hiPrice: 0,
      replayTs: null,
      lastUpdateAt: 0,
      renderMs: 0,
      cacheHit: false,
      skewSec: 0,
    };
    this._views = [
      { zOrder: () => 'bottom', renderer: () => ({ draw: (t) => this.drawBackdrop(t) }) },
      { zOrder: () => 'top', renderer: () => ({ draw: (t) => this.drawForeground(t) }) },
    ];
  }

  attached({ chart, series, requestUpdate }) {
    this.chart = chart;
    this.series = series;
    this.request = requestUpdate;
  }

  detached() {
    this.chart = null;
    this.series = null;
    this.request = null;
  }

  updateAllViews() {}
  paneViews() { return this._views; }
  requestUpdate() { this.request?.(); }

  _hasAnyEnabled(cfg) {
    return !!(cfg.liquidity || cfg.liquidation || cfg.bubbles || cfg.delta || cfg.zones || cfg.sideBars || cfg.debugHud || cfg.microEvents || cfg.cvdLine || cfg.liveTape);
  }

  _visibleBounds(mediaSize) {
    const s = this.view.main || this.series;
    if (!s) return null;
    const pTop = s.coordinateToPrice(0);
    const pBot = s.coordinateToPrice(mediaSize.height);
    if (!Number.isFinite(pTop) || !Number.isFinite(pBot)) return null;
    const lo = Math.min(pTop, pBot);
    const hi = Math.max(pTop, pBot);
    if (!(hi > lo)) return null;

    // Use exact series.priceToCoordinate() for log / percentage / inverted scales;
    // linear fast path only when guaranteed exact (<0.25px error at midpoint).
    const scaleOpts = s.priceScale?.()?.options?.() || {};
    const isNormal = (scaleOpts.mode ?? 0) === 0 && !scaleOpts.invertScale;
    const midY = s.priceToCoordinate((lo + hi) * 0.5);
    const isLinear = isNormal && Number.isFinite(midY) && Math.abs(midY - mediaSize.height * 0.5) < 0.25;
    const span = hi - lo;
    const H = mediaSize.height;
    const yAt = isLinear
      ? (p) => ((hi - p) / span) * H
      : (p) => s.priceToCoordinate(p);
    return { lo, hi, span, isLinear, pxPerPrice: H / span, yAt };
  }

  _panelWidth(mediaSize) {
    const isNarrow = mediaSize.width < 520;
    return isNarrow
      ? Math.min(92, Math.max(72, Math.round(mediaSize.width * 0.21)))
      : Math.min(126, Math.max(96, Math.round(mediaSize.width * 0.13)));
  }

  _timeMapping(bars, tfSec, tzOffset, shiftSec = 0) {
    const ts = this.chart.timeScale();
    const lastIdx = bars.length - 1;
    const lastUtc = Number.isFinite(bars[lastIdx].utcTime) ? bars[lastIdx].utcTime : bars[lastIdx].time - tzOffset;
    const firstUtc = Number.isFinite(bars[0].utcTime) ? bars[0].utcTime : bars[0].time - tzOffset;
    const logicalRange = ts.getVisibleLogicalRange();
    const visFromLogical = logicalRange ? logicalRange.from : 0;
    const visToLogical = logicalRange ? logicalRange.to : lastIdx;

    // Convert logical bounds to UTC seconds accurately using the authoritative bar array
    const logicalToUtc = (logical) => {
      if (logical >= 0 && logical <= lastIdx) {
        const i0 = Math.floor(logical);
        const i1 = Math.min(lastIdx, i0 + 1);
        const frac = logical - i0;
        const t0 = Number.isFinite(bars[i0].utcTime) ? bars[i0].utcTime : bars[i0].time - tzOffset;
        const t1 = Number.isFinite(bars[i1].utcTime) ? bars[i1].utcTime : bars[i1].time - tzOffset;
        return t0 + (t1 - t0) * frac;
      }
      if (logical < 0) return firstUtc + logical * tfSec;
      return lastUtc + (logical - lastIdx) * tfSec;
    };

    const utcToLogical = (tUtc) => {
      const t = tUtc + shiftSec;
      if (t >= lastUtc) return lastIdx + (t - lastUtc) / tfSec;
      if (t <= firstUtc) return (t - firstUtc) / tfSec;
      // Binary search bar array (handles weekend / rollover gaps accurately!)
      let lo = 0;
      let hi = lastIdx;
      while (lo < hi) {
        const mid = (lo + hi + 1) >>> 1;
        const tm = Number.isFinite(bars[mid].utcTime) ? bars[mid].utcTime : bars[mid].time - tzOffset;
        if (tm <= t) lo = mid;
        else hi = mid - 1;
      }
      const t0 = Number.isFinite(bars[lo].utcTime) ? bars[lo].utcTime : bars[lo].time - tzOffset;
      const t1 = lo < lastIdx ? (Number.isFinite(bars[lo + 1].utcTime) ? bars[lo + 1].utcTime : bars[lo + 1].time - tzOffset) : t0 + tfSec;
      const span = Math.max(1, t1 - t0);
      return lo + Math.min(1, Math.max(0, (t - t0) / span));
    };

    const xAtUtc = (tUtc) => ts.logicalToCoordinate(utcToLogical(tUtc));
    const visFromSec = logicalToUtc(visFromLogical);
    const visToSec = logicalToUtc(visToLogical);
    return { lastIdx, lastUtc, firstUtc, visFromLogical, visToLogical, visFromSec, visToSec, xAtUtc, logicalToUtc, utcToLogical };
  }

  _activeSnapshots(inReplay, rs, cutoffSec) {
    if (inReplay) {
      // Priority 1: REAL recorded L2 snapshots strictly <= replay cutoff (deterministic & causal!)
      const rec = this.feed?.getRecordedReplaySnapshots?.(this.view.state?.symbol, cutoffSec, 2400) || [];
      if (rec.length) {
        return { sourceType: SOURCE_TYPES.RECORDED_L2, snaps: rec, isReal: true };
      }
      // Priority 2: No recorded L2 exists — NEVER fabricate fake L2 unless user explicitly opts in!
      if (rs?.columns?.length && this.getCfg()?.ohlcvEstimate === true) {
        return { sourceType: SOURCE_TYPES.OHLCV_DERIVED, snaps: [], legacyReplayCols: rs.columns, isReal: false };
      }
      return { sourceType: SOURCE_TYPES.UNAVAILABLE, snaps: [], isReal: false };
    }
    const snaps = this.feed?.store?.snaps || [];
    const src = this.feed?.sourceType || (snaps.length ? SOURCE_TYPES.LIVE_L2 : SOURCE_TYPES.UNAVAILABLE);
    return { sourceType: src, snaps, isReal: isRealL2Source(src) };
  }

  _ensureCacheCanvas(rw, rh) {
    if (typeof document === 'undefined') return null;
    if (!this._heatCanvas) {
      this._heatCanvas = document.createElement('canvas');
      this._heatCtx = this._heatCanvas.getContext('2d');
    }
    if (!this._heatCtx) return null;
    if (this._heatCanvas.width !== rw || this._heatCanvas.height !== rh) {
      this._heatCanvas.width = rw;
      this._heatCanvas.height = rh;
      this._cacheKey = '';
    }
    return { canvas: this._heatCanvas, ctx: this._heatCtx };
  }

  _getStructural() {
    const bars = this.view.bars || [];
    const last = bars.at(-1);
    const key = `${this.view.state.symbol}|${bars.length}|${last?.time}|${last?.close}|${last?.high}|${last?.low}|${last?.volume}`;
    if (this._structCache.key === key && this._structCache.data) return this._structCache.data;
    const data = computeStructuralLiquidity(bars, { lookback: 260 });
    this._structCache = { key, data };
    return data;
  }

  // =========================================================================
  // BOTTOM LAYER: Discrete Crisp Bookmap Cells (Cached Offscreen Bitmap!)
  // =========================================================================
  drawBackdrop(target) {
    const cfg = this.getCfg();
    if (!cfg || !this._hasAnyEnabled(cfg) || !this.chart || !this.view.bars?.length) return;

    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const sym = this.view.state?.symbol || '';
    if (sym !== this._lastSymbol) {
      this._lastSymbol = sym;
      this._emaCap = null;
      this._cacheKey = '';
    }

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const bounds = this._visibleBounds(mediaSize);
      if (!bounds) return;

      const bars = this.view.bars;
      const tfSec = Math.max(1, this.view.tf?.sec || 60);
      const tzOffset = this.view.meta?.tzOffset || 0;
      const inReplay = !!this.view.replay;
      const rs = inReplay ? this.getReplayState() : null;
      const lastBar = bars[bars.length - 1];
      const lastUtc = Number.isFinite(lastBar.utcTime) ? lastBar.utcTime : lastBar.time - tzOffset;
      const cutoffSec = inReplay ? (Number.isFinite(this.view.replay.clock) ? Math.min(this.view.replay.clock, lastUtc + tfSec) : lastUtc) : Infinity;

      const panelW = cfg.sideBars ? this._panelWidth(mediaSize) : 0;
      const plotW = Math.max(64, mediaSize.width - panelW);
      const srcInfo = this._activeSnapshots(inReplay, rs, cutoffSec);

      // Dedicated Full-Width Bookmap Live Tape Foreground (same Y-scale for tape, BBO, bubbles & COB!)
      if (cfg.liveTape && !inReplay && srcInfo.snaps.length) {
        this._drawLiveTapeForeground(ctx, mediaSize, plotW, panelW, cfg, srcInfo);
        if (cfg.debugHud) this._drawDebugHud(ctx, mediaSize);
        return;
      }

      const anchor = inReplay
        ? { skewed: false, skewSec: 0, shiftSec: 0, lastUtc, latestT: cutoffSec }
        : computeLiveTimeAnchor(srcInfo.snaps, bars, tfSec, tzOffset, cfg.snapDelayed === true);
      const tMap = this._timeMapping(bars, tfSec, tzOffset, anchor.shiftSec);

      this._lastLegend = null;
      let visibleCells = 0;
      let priceAgg = 0;
      let timeAgg = 0;
      let cacheHit = false;

      // 0) Dedicated Real-Time Bookmap Tape Mode (fast 1s x-axis, tight auto-scaled Y-axis)
      if (cfg.liveTape && !inReplay && srcInfo.snaps.length) {
        this._drawLiveTapeBackdrop(ctx, mediaSize, plotW, cfg, srcInfo);
        this.debugMetrics = {
          ...this.debugMetrics,
          sourceType: srcInfo.sourceType,
          loadedObs: srcInfo.snaps.length,
          replayTs: null,
          lastUpdateAt: this.feed?.lastUpdateAt || 0,
          renderMs: Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0).toFixed(2)),
          skewSec: 0,
        };
        return;
      }

      // 1) Crisp Real L2 Heatmap (live_l2 / recorded_l2 / oanda_book)
      if (cfg.liquidity && srcInfo.snaps.length) {
        const res = this._drawCanonicalHeatmap(ctx, mediaSize, plotW, bounds, cfg, srcInfo, tMap, anchor);
        visibleCells = res.visibleCells;
        priceAgg = res.priceAgg;
        timeAgg = res.timeAgg;
        cacheHit = res.cacheHit;
      } else if (cfg.liquidity && srcInfo.legacyReplayCols?.length) {
        // Explicit opt-in ONLY: clearly marked OHLCV-derived estimate (never disguised as L2!)
        this._drawOptInOhlcvReplay(ctx, mediaSize, plotW, bounds, cfg, srcInfo.legacyReplayCols);
      }

      // 2) Honest delayed-feed gap band (positioned cleanly so it NEVER overlaps SMC OB labels!)
      if (!inReplay && cfg.liquidity && anchor.skewed && !cfg.snapDelayed) {
        const lastBarX = tMap.xAtUtc(lastUtc + tfSec);
        if (Number.isFinite(lastBarX) && lastBarX < plotW - 10) {
          const xStart = Math.max(0, lastBarX);
          ctx.save();
          ctx.fillStyle = 'rgba(245, 158, 11, 0.035)';
          ctx.fillRect(xStart, 0, plotW - xStart, mediaSize.height);
          ctx.strokeStyle = 'rgba(245, 158, 11, 0.34)';
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(Math.round(xStart) + 0.5, 0);
          ctx.lineTo(Math.round(xStart) + 0.5, mediaSize.height);
          ctx.stroke();
          ctx.setLineDash([]);
          const tag = `DELAYED ${fmtSkew(anchor.skewSec)}`;
          ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
          const tw = ctx.measureText(tag).width + 12;
          const tx = Math.min(plotW - tw - 4, xStart + 6);
          const ty = Math.max(36, mediaSize.height - ((cfg.delta || cfg.cvdLine) ? 86 : 36));
          ctx.fillStyle = 'rgba(15, 12, 8, 0.86)';
          ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)';
          ctx.lineWidth = 1;
          ctx.fillRect(tx, ty, tw, 17);
          ctx.strokeRect(tx, ty, tw, 17);
          ctx.fillStyle = '#FBBF24';
          ctx.textBaseline = 'middle';
          ctx.fillText(tag, tx + 6, ty + 8.5);
          ctx.restore();
        }
      }

      // 3) Liquidation Heatmap (OI + leverage clusters — clearly separate layer)
      const liqData = inReplay ? rs?.liqData : this.feed.liqData;
      if (cfg.liquidation && liqData?.bins?.length) {
        this._drawLiquidationHeatmap(ctx, mediaSize, plotW, bounds, cfg, liqData, tMap);
      }

      // 4) Structural Liquidity / Stop-Hunt Zones (EQH/EQL + FVGs — clearly separate layer)
      if (cfg.zones) {
        this._drawStructuralZones(ctx, mediaSize, plotW, bounds, cfg);
      }

      const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
      this.debugMetrics = {
        sourceType: srcInfo.sourceType,
        loadedObs: srcInfo.snaps.length,
        visibleCells,
        priceAgg,
        timeAgg,
        visFromSec: tMap.visFromSec,
        visToSec: tMap.visToSec,
        loPrice: bounds.lo,
        hiPrice: bounds.hi,
        replayTs: inReplay ? cutoffSec : null,
        lastUpdateAt: inReplay ? (srcInfo.snaps.at(-1)?.t ? srcInfo.snaps.at(-1).t * 1000 : 0) : (this.feed?.lastUpdateAt || 0),
        renderMs: Number(elapsed.toFixed(2)),
        cacheHit,
        skewSec: anchor.skewSec,
      };
    });
  }

  _drawCanonicalHeatmap(ctx, mediaSize, plotW, bounds, cfg, srcInfo, tMap, anchor) {
    const baseSnaps = srcInfo.snaps;
    const baseStep = baseSnaps[baseSnaps.length - 1].step || 0.5;
    const visSpanSec = Math.max(10, tMap.visToSec - tMap.visFromSec);
    const timeBucketSec = chooseLodTimeBucket(cfg.timeAggSec, visSpanSec, plotW);
    const maxGapSec = Math.max(14, timeBucketSec > 0 ? timeBucketSec * 1.4 : 16);
    const aggStep = chooseLodPriceStep(baseStep, cfg.binDensity, bounds.pxPerPrice);

    // Binary-search viewport culling: only process snapshots overlapping the visible time range
    const rawVis = (() => {
      const fromT = tMap.visFromSec - anchor.shiftSec - maxGapSec;
      const toT = tMap.visToSec - anchor.shiftSec + 2;
      const loIdx = Math.max(0, lowerBoundTime(baseSnaps, fromT));
      const out = [];
      for (let i = loIdx; i < baseSnaps.length; i++) {
        if (baseSnaps[i].t > toT) break;
        out.push(baseSnaps[i]);
      }
      return out;
    })();

    const palette = cfg.palette || 'bookmap';
    const bidAskSplit = Boolean(cfg.bidAskSplit);
    const opacity = Math.max(0.15, Math.min(0.96, (cfg.opacity ?? 78) / 100));
    const cutoffPct = Math.max(0, Math.min(0.75, (cfg.cutoff ?? 26) / 100));
    const contrast = Math.max(0.5, Math.min(2.6, (cfg.contrast ?? 125) / 100));
    const normMode = cfg.normMode || 'percentile_log';
    const showBids = cfg.showBids !== false;
    const showAsks = cfg.showAsks !== false;
    const minLiqUsd = Math.max(0, Number(cfg.minLiqUsd) || 0);
    const maxLiqUsd = Math.max(0, Number(cfg.maxLiqUsd) || 0);

    if (!rawVis.length) {
      this._lastLegend = {
        lo: minLiqUsd, hi: maxLiqUsd, palette,
        sourceType: srcInfo.sourceType, skewed: anchor.skewed, skewSec: anchor.skewSec,
        snapDelayed: cfg.snapDelayed === true,
        emptyInView: true,
        venues: this.feed?.activeVenueList?.().join('·') || '',
      };
      return { visibleCells: 0, priceAgg: aggStep, timeAgg: timeBucketSec, cacheHit: false };
    }

    const dpr = typeof window !== 'undefined' ? Math.min(2, Math.max(1, window.devicePixelRatio || 1)) : 1;
    const rw = Math.max(1, Math.round(plotW * dpr));
    const rh = Math.max(1, Math.round(mediaSize.height * dpr));
    const rev = this.feed?.store?.rev ?? rawVis.length;
    const cacheKey = [
      this._lastSymbol, srcInfo.sourceType, rev, rawVis.length, rawVis[0].t, rawVis[rawVis.length - 1].t,
      Math.round(tMap.visFromSec), Math.round(tMap.visToSec),
      bounds.lo.toFixed(6), bounds.hi.toFixed(6), rw, rh,
      palette, bidAskSplit, opacity.toFixed(2), cutoffPct.toFixed(2), contrast.toFixed(2),
      normMode, aggStep.toFixed(6), timeBucketSec, showBids, showAsks, minLiqUsd, maxLiqUsd,
      anchor.shiftSec,
    ].join('|');

    const surf = this._ensureCacheCanvas(rw, rh);
    if (surf && this._cacheKey === cacheKey) {
      ctx.save();
      ctx.drawImage(surf.canvas, 0, 0, rw, rh, 0, 0, plotW, mediaSize.height);
      ctx.restore();
      return { visibleCells: this._lastCellCount || 0, priceAgg: aggStep, timeAgg: timeBucketSec, cacheHit: true };
    }

    // Build time-aggregated columns WITHOUT bridging across missing-data gaps
    const cols = aggregateSnapshotsByTime(rawVis, timeBucketSec, maxGapSec);
    const usdSample = [];
    const prepared = [];
    for (let i = 0; i < cols.length; i++) {
      const col = cols[i];
      const rows = aggregateLevelsByPrice(col, aggStep, {
        loPrice: bounds.lo,
        hiPrice: bounds.hi,
        showBids,
        showAsks,
        minLiqUsd,
        maxLiqUsd,
      });
      for (let r = 0; r < rows.length; r++) usdSample.push(rows[r].totalUsd);
      prepared.push({ col, rows });
    }

    const scale = computeHeatScale(usdSample, {
      cutoffPct,
      highPct: 0.97,
      contrast,
      prevCap: srcInfo.sourceType === SOURCE_TYPES.LIVE_L2 ? this._emaCap : null,
      normMode,
      maxCapOverride: maxLiqUsd,
      minLiqUsd,
    });
    if (srcInfo.sourceType === SOURCE_TYPES.LIVE_L2 && !maxLiqUsd) this._emaCap = scale.hi;

    const targetCtx = surf ? surf.ctx : ctx;
    const scaleX = surf ? dpr : 1;
    const scaleY = surf ? dpr : 1;
    if (surf) {
      targetCtx.setTransform(1, 0, 0, 1, 0, 0);
      targetCtx.clearRect(0, 0, rw, rh);
    }

    const lutMain = HEAT_PALETTES[palette] || HEAT_PALETTES.bookmap;
    const lutBid = HEAT_PALETTES.bidSplit;
    const lutAsk = HEAT_PALETTES.askSplit;
    const sampleCellH = Math.max(1, aggStep * bounds.pxPerPrice * scaleY);
    // Razor-sharp Bookmap striations when zoomed in; gapless solid rows when zoomed out (no confetti dots!)
    const yInset = sampleCellH >= 7 * scaleY ? 0.6 * scaleY : 0;
    const minBarH = sampleCellH >= 7 * scaleY ? 1 : Math.max(1.5 * scaleY, sampleCellH);
    const minBarW = rawVis.length <= 4 ? 3.5 * scaleX : 0.4;

    let cellCount = 0;
    for (let i = 0; i < prepared.length; i++) {
      const { col, rows } = prepared[i];
      if (!rows.length) continue;
      const sx0 = tMap.xAtUtc(col.t);
      const sx1 = tMap.xAtUtc(col.endT);
      if (sx0 == null || sx1 == null) continue;
      const x0 = Math.max(0, sx0) * scaleX;
      const x1 = Math.min(plotW, Math.max(sx0 + (rawVis.length <= 4 ? 3.5 : 1.5), sx1)) * scaleX;
      const w = Math.max(minBarW, x1 - x0);
      if (w <= 0.4 || x1 < 0 || x0 > plotW * scaleX) continue;

      for (let r = 0; r < rows.length; r++) {
        const row = rows[r];
        const n = scale.norm(row.totalUsd);
        if (n < 0.04) continue;
        const yTopM = bounds.yAt(row.p + aggStep * 0.5);
        const yBotM = bounds.yAt(row.p - aggStep * 0.5);
        if (yTopM == null || yBotM == null) continue;
        const y0 = Math.min(yTopM, yBotM) * scaleY + yInset;
        const h = Math.max(minBarH, Math.abs(yBotM - yTopM) * scaleY - yInset * 2);

        const lut = bidAskSplit ? (row.bidUsd >= row.askUsd ? lutBid : lutAsk) : lutMain;
        const idx = Math.min(255, Math.max(0, Math.round(n * 255))) * 3;
        // Perceptually crisp alpha: low noise almost invisible, heavy walls burn solid luminous
        const a = Math.min(0.98, opacity * (0.14 + 0.86 * Math.pow(n, 0.72)));
        targetCtx.fillStyle = `rgba(${lut[idx]},${lut[idx + 1]},${lut[idx + 2]},${a.toFixed(3)})`;
        targetCtx.fillRect(x0, y0, w, h);
        cellCount++;
      }
    }

    if (surf) {
      this._cacheKey = cacheKey;
      this._lastCellCount = cellCount;
      ctx.save();
      ctx.drawImage(surf.canvas, 0, 0, rw, rh, 0, 0, plotW, mediaSize.height);
      ctx.restore();
    }

    this._lastLegend = {
      lo: scale.lo,
      hi: scale.hi,
      palette: bidAskSplit ? 'bidSplit' : palette,
      sourceType: srcInfo.sourceType,
      skewed: anchor.skewed,
      skewSec: anchor.skewSec,
      snapDelayed: cfg.snapDelayed === true,
      emptyInView: false,
      venues: srcInfo.sourceType === SOURCE_TYPES.RECORDED_L2
        ? 'REC L2'
        : (this.feed?.activeVenueList?.().join('·') || 'L2'),
    };
    return { visibleCells: cellCount, priceAgg: aggStep, timeAgg: timeBucketSec, cacheHit: false };
  }

  _drawOptInOhlcvReplay(ctx, mediaSize, plotW, bounds, cfg, cols) {
    const ts = this.chart.timeScale();
    const opacity = Math.max(0.12, Math.min(0.55, (cfg.opacity ?? 60) / 100 * 0.55));
    const cutoffPct = Math.max(0, Math.min(0.75, (cfg.cutoff ?? 26) / 100));
    const showBids = cfg.showBids !== false;
    const showAsks = cfg.showAsks !== false;

    for (let i = 0; i < cols.length; i++) {
      const c = cols[i];
      const cx = ts.logicalToCoordinate(c.barIdx);
      const nextCx = i + 1 < cols.length ? ts.logicalToCoordinate(cols[i + 1].barIdx) : cx + 8;
      if (cx == null || cx > plotW) continue;
      const bw = Math.max(2, Math.min(18, (nextCx ?? (cx + 8)) - cx));
      if (cx + bw < 0) continue;
      const step = c.step || 1;
      const cap = Math.max(1, c.maxUsd * 0.85);
      const paint = (entries, colLut) => {
        for (const [p, usd] of entries) {
          if (p + step < bounds.lo || p - step > bounds.hi) continue;
          const n = Math.max(0, Math.min(1, (usd / cap - cutoffPct * 0.25) / (1 - cutoffPct * 0.25)));
          if (n < 0.12) continue;
          const y1 = bounds.yAt(p + step * 0.42);
          const y2 = bounds.yAt(p - step * 0.42);
          if (y1 == null || y2 == null) continue;
          ctx.fillStyle = mapHeatColor(n, colLut, opacity * n);
          ctx.fillRect(Math.max(0, cx - bw * 0.45), Math.min(y1, y2), bw * 0.9, Math.max(1, Math.abs(y2 - y1)));
        }
      };
      if (showBids) paint(c.bids, 'arctic');
      if (showAsks) paint(c.asks, 'arctic');
    }

    this._lastLegend = {
      lo: 0, hi: cols[cols.length - 1]?.maxUsd || 0,
      palette: 'arctic',
      sourceType: SOURCE_TYPES.OHLCV_DERIVED,
      skewed: false, skewSec: 0, snapDelayed: false, emptyInView: false,
      venues: 'EST · NOT L2',
    };
  }

  _drawLiquidationHeatmap(ctx, mediaSize, plotW, bounds, cfg, liq, tMap) {
    const opacity = Math.max(0.15, Math.min(0.9, (cfg.opacity ?? 70) / 100)) * (cfg.liquidity ? 0.48 : 0.88);
    const vals = liq.bins.filter((b) => b.p >= bounds.lo && b.p <= bounds.hi).map((b) => b.totalUsd);
    if (!vals.length) return;
    const scale = computeHeatScale(vals, { cutoffPct: 0.22, highPct: 0.97, contrast: 1.15 });
    const step = liq.bins.length > 1 ? Math.abs(liq.bins[1].p - liq.bins[0].p) : bounds.span / 60;
    const xStart = Math.max(0, Math.min(plotW, tMap.xAtUtc(tMap.lastUtc) ?? plotW * 0.8));
    if (plotW - xStart < 2) return;
    for (const bin of liq.bins) {
      if (bin.p + step < bounds.lo || bin.p - step > bounds.hi) continue;
      const n = scale.norm(bin.totalUsd);
      if (n < 0.08) continue;
      const y1 = bounds.yAt(bin.p + step * 0.45);
      const y2 = bounds.yAt(bin.p - step * 0.45);
      if (y1 == null || y2 == null) continue;
      ctx.fillStyle = mapHeatColor(n, 'liquidation', opacity * (0.16 + 0.84 * n));
      ctx.fillRect(xStart, Math.min(y1, y2), plotW - xStart, Math.max(1.5, Math.abs(y2 - y1)));
    }
  }

  _drawStructuralZones(ctx, mediaSize, plotW, bounds, cfg) {
    const struct = this._getStructural();
    const ts = this.chart.timeScale();
    const opacity = Math.max(0.2, Math.min(0.95, (cfg.opacity ?? 70) / 100));

    for (const fvg of struct.fvgs) {
      if (fvg.high < bounds.lo || fvg.low > bounds.hi) continue;
      const x0 = ts.timeToCoordinate(fvg.startTime);
      const startX = Number.isFinite(x0) ? Math.max(0, x0) : 0;
      const y1 = bounds.yAt(fvg.high);
      const y2 = bounds.yAt(fvg.low);
      if (y1 == null || y2 == null) continue;
      ctx.fillStyle = fvg.side === 'bull' ? `rgba(16,185,129,${(0.1 * opacity).toFixed(3)})` : `rgba(244,63,94,${(0.1 * opacity).toFixed(3)})`;
      ctx.fillRect(startX, Math.min(y1, y2), Math.max(1, plotW - startX), Math.max(2, Math.abs(y2 - y1)));
      ctx.strokeStyle = fvg.side === 'bull' ? `rgba(16,185,129,${(0.32 * opacity).toFixed(3)})` : `rgba(244,63,94,${(0.32 * opacity).toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.strokeRect(startX + 0.5, Math.min(y1, y2) + 0.5, Math.max(1, plotW - startX - 1), Math.max(2, Math.abs(y2 - y1)));
    }

    ctx.save();
    ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    for (const pool of struct.pools) {
      if (pool.price < bounds.lo || pool.price > bounds.hi) continue;
      const y = bounds.yAt(pool.price);
      if (y == null) continue;
      const x0 = ts.timeToCoordinate(pool.startTime);
      const startX = Number.isFinite(x0) ? Math.max(0, x0) : 0;
      const color = pool.side === 'buy-side' ? 'rgba(245,158,11,0.85)' : 'rgba(56,189,248,0.85)';
      ctx.strokeStyle = color;
      ctx.lineWidth = pool.touches >= 2 ? 1.4 : 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(startX, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
      const lbl = `${pool.touches >= 2 ? (pool.side === 'buy-side' ? 'EQH' : 'EQL') : (pool.side === 'buy-side' ? 'BSL' : 'SSL')}${pool.touches > 1 ? ` ×${pool.touches}` : ''}`;
      ctx.fillStyle = color;
      ctx.fillText(lbl, Math.min(plotW - 58, startX + 6), y - 4);
    }
    ctx.restore();
  }

  // =========================================================================
  // TOP LAYER: BBO, Microstructure, Profile+SVP, Bubbles, Delta+CVD, Debug HUD
  // =========================================================================
  drawForeground(target) {
    const cfg = this.getCfg();
    if (!cfg || !this._hasAnyEnabled(cfg) || !this.chart || !this.view.bars?.length) return;

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const bounds = this._visibleBounds(mediaSize);
      if (!bounds) return;

      const bars = this.view.bars;
      const tfSec = Math.max(1, this.view.tf?.sec || 60);
      const tzOffset = this.view.meta?.tzOffset || 0;
      const inReplay = !!this.view.replay;
      const rs = inReplay ? this.getReplayState() : null;
      const lastBar = bars[bars.length - 1];
      const lastUtc = Number.isFinite(lastBar.utcTime) ? lastBar.utcTime : lastBar.time - tzOffset;
      const cutoffSec = inReplay ? (Number.isFinite(this.view.replay.clock) ? Math.min(this.view.replay.clock, lastUtc + tfSec) : lastUtc) : Infinity;

      const panelW = cfg.sideBars ? this._panelWidth(mediaSize) : 0;
      const plotW = Math.max(64, mediaSize.width - panelW);
      const srcInfo = this._activeSnapshots(inReplay, rs, cutoffSec);

      // Dedicated Full-Width Bookmap Live Tape Foreground (same Y-scale for tape, BBO, bubbles & COB!)
      if (cfg.liveTape && !inReplay && srcInfo.snaps.length) {
        this._drawLiveTapeForeground(ctx, mediaSize, plotW, panelW, cfg, srcInfo);
        if (cfg.debugHud) this._drawDebugHud(ctx, mediaSize);
        return;
      }

      const anchor = inReplay
        ? { skewed: false, skewSec: 0, shiftSec: 0, lastUtc, latestT: cutoffSec }
        : computeLiveTimeAnchor(srcInfo.snaps, bars, tfSec, tzOffset, cfg.snapDelayed === true);
      const tMap = this._timeMapping(bars, tfSec, tzOffset, anchor.shiftSec);

      // 0) Crisp Stepped BBO Line stopping honestly at data gaps
      if (cfg.liquidity && srcInfo.snaps.length) {
        this._drawBboStepLine(ctx, plotW, bounds, srcInfo.snaps, tMap, cfg);
      }

      // 1) Microstructure Callouts (Walls, Pull, Stack, Absorb, Move, Cancel Watch — real L2 ONLY!)
      if (cfg.microEvents && srcInfo.isReal && srcInfo.snaps.length >= 2) {
        this._drawMicroEvents(ctx, mediaSize, plotW, bounds, srcInfo.snaps, inReplay ? [] : (this.feed?.trades || []), tMap, cfg);
      }

      // 2) Split 3D Trade Bubbles
      const trades = inReplay ? (rs?.trades || []) : (this.feed?.trades || []);
      if (cfg.bubbles && trades.length) {
        this._drawTradeBubbles(ctx, mediaSize, plotW, bounds, trades, inReplay ? rs?.barDelta : this.feed.barDelta, tMap, anchor, inReplay);
      }

      // 3) Live Forced Liquidation Prints
      if (cfg.liquidation && !inReplay && this.feed?.liqPrints?.length) {
        this._drawLiqPrints(ctx, mediaSize, plotW, bounds, tMap);
      }

      // 4) Per-Candle Net Delta Strip & Optional CVD Sub-Line
      const deltaMap = inReplay ? rs?.barDelta : this.feed.barDelta;
      if ((cfg.delta || cfg.cvdLine) && deltaMap?.size) {
        const label = inReplay ? (rs?.usesRealDelta ? 'DELTA · REAL' : rs?.mixedDelta ? 'DELTA · MIXED' : 'DELTA · EST') : 'DELTA';
        this._drawDeltaStrip(ctx, mediaSize, plotW, deltaMap, label, cfg.delta, cfg.cvdLine);
      }

      // 5) Synchronized Right-Edge Order-Book Profile (+ Optional SVP Volume-at-Price!)
      if (cfg.sideBars) {
        this._drawProfilePanel(ctx, mediaSize, bounds, srcInfo, tMap, inReplay, rs, panelW, cfg);
      }

      // 6) Honest Legend / Source Status Pill (always shows real vs OHLCV-only!)
      if (cfg.legend !== false && (cfg.liquidity || cfg.liquidation)) {
        const bottomOff = (cfg.delta || cfg.cvdLine) ? 62 : 12;
        this._drawSourceLegend(ctx, mediaSize, srcInfo, anchor, bottomOff, cfg);
      }

      // 7) Crosshair Resting-Volume Tooltip (preserves C11 / H18 replay contracts!)
      const legacyCols = inReplay ? (rs?.columns || []) : (this.feed?.columns || []);
      const legacyBook = inReplay ? rs?.latestBook : this.feed?.latestBook;
      if (cfg.liquidity && this.chart.crosshair?.point) {
        this._drawCrosshairTooltip(ctx, mediaSize, plotW, legacyCols, legacyBook, inReplay);
      }

      // 8) Development-Only Debug Telemetry HUD
      if (cfg.debugHud) {
        this._drawDebugHud(ctx, mediaSize);
      }
    });
  }

  _drawBboStepLine(ctx, plotW, bounds, snaps, tMap, cfg) {
    const showBids = cfg.showBids !== false;
    const showAsks = cfg.showAsks !== false;
    const maxGapSec = Math.max(14, (Number(cfg.timeAggSec) || 0) * 1.4 || 16);
    const vis = [];
    const lo = Math.max(0, lowerBoundTime(snaps, tMap.visFromSec - maxGapSec));
    for (let i = lo; i < snaps.length; i++) {
      const s = snaps[i];
      if (s.t > tMap.visToSec + 2) break;
      const x = tMap.xAtUtc(s.t);
      if (x == null || x < -8 || x > plotW + 8) continue;
      vis.push({ x, t: s.t, bid: s.bestBid, ask: s.bestAsk });
    }
    if (!vis.length) return;

    const strokeSide = (key, color) => {
      ctx.beginPath();
      let started = false;
      let prevT = 0;
      let prevY = null;
      for (let i = 0; i < vis.length; i++) {
        const pt = vis[i];
        const p = pt[key];
        if (!Number.isFinite(p)) { started = false; continue; }
        const y = bounds.yAt(p);
        if (y == null) { started = false; continue; }
        if (!started || pt.t - prevT > maxGapSec) {
          ctx.moveTo(pt.x, y);
          started = true;
        } else {
          ctx.lineTo(pt.x, prevY ?? y);
          ctx.lineTo(pt.x, y);
        }
        prevT = pt.t;
        prevY = y;
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.25;
      ctx.stroke();
    };

    ctx.save();
    if (showAsks) strokeSide('ask', 'rgba(244, 63, 94, 0.88)');
    if (showBids) strokeSide('bid', 'rgba(16, 185, 129, 0.90)');
    ctx.restore();
  }

  _drawMicroEvents(ctx, mediaSize, plotW, bounds, snaps, trades, tMap, cfg) {
    const rev = this.feed?.store?.rev ?? snaps.length;
    const step = chooseLodPriceStep(snaps[snaps.length - 1].step || 0.5, cfg.binDensity, bounds.pxPerPrice);
    const key = `${this._lastSymbol}|${rev}|${step.toFixed(5)}|${trades.length}|${cfg.minLiqUsd || 0}`;
    if (this._microCache.key !== key) {
      this._microCache = {
        key,
        events: detectMicrostructureEvents(snaps, trades, {
          step,
          minWallUsd: Number(cfg.minLiqUsd) || 0,
          maxEvents: 24,
        }),
      };
    }

    const palette = {
      wall:         { bg: 'rgba(15,23,42,0.82)', fg: '#E2E8F0', bd: 'rgba(226,232,240,0.4)' },
      pull:         { bg: 'rgba(127,29,29,0.78)', fg: '#FECACA', bd: 'rgba(248,113,113,0.5)' },
      stack:        { bg: 'rgba(6,78,59,0.78)', fg: '#A7F3D0', bd: 'rgba(52,211,153,0.5)' },
      absorption:   { bg: 'rgba(120,53,15,0.82)', fg: '#FDE68A', bd: 'rgba(251,191,36,0.55)' },
      migration:    { bg: 'rgba(30,58,138,0.80)', fg: '#BFDBFE', bd: 'rgba(96,165,250,0.5)' },
      cancel_watch: { bg: 'rgba(88,28,135,0.80)', fg: '#E9D5FF', bd: 'rgba(192,132,252,0.5)' },
    };

    const used = [];
    ctx.save();
    ctx.font = '700 8px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';

    for (const ev of this._microCache.events) {
      if (ev.price < bounds.lo || ev.price > bounds.hi) continue;
      if (ev.side === 'bid' && cfg.showBids === false) continue;
      if (ev.side === 'ask' && cfg.showAsks === false) continue;
      const x = tMap.xAtUtc(ev.t);
      const y = bounds.yAt(ev.price);
      if (x == null || y == null || x < 4 || x > plotW - 4 || y < 12 || y > mediaSize.height - 16) continue;
      if (used.some((u) => Math.abs(u.x - x) < 58 && Math.abs(u.y - y) < 15)) continue;
      used.push({ x, y });

      const style = palette[ev.type] || palette.wall;
      const txt = `${ev.label} ${fmtUsdCompact(ev.usd)}`;
      const tw = ctx.measureText(txt).width + 8;
      const bx = Math.min(plotW - tw - 4, Math.max(4, x + 5));
      const by = y - 7;
      ctx.fillStyle = style.bg;
      ctx.strokeStyle = style.bd;
      ctx.lineWidth = 0.8;
      ctx.fillRect(bx, by, tw, 14);
      ctx.strokeRect(bx, by, tw, 14);
      ctx.fillStyle = style.fg;
      ctx.fillText(txt, bx + 4, y + 0.5);
    }
    ctx.restore();
  }

  _tapeViewport(snaps, cfg, plotW, height) {
    const latest = snaps[snaps.length - 1];
    const windowSec = cfg.timeAggSec >= 60 ? 3600 : cfg.timeAggSec >= 15 ? 900 : cfg.timeAggSec >= 5 ? 360 : 180;
    const toT = latest.t + 4;
    const fromT = toT - windowSec;
    const loIdx = Math.max(0, lowerBoundTime(snaps, fromT - 6));
    const vis = snaps.slice(loIdx);
    let minP = Infinity;
    let maxP = -Infinity;
    for (const s of vis) {
      if (s.mid > 0) {
        if (s.mid < minP) minP = s.mid;
        if (s.mid > maxP) maxP = s.mid;
      }
    }
    const mid = latest.mid || ((minP + maxP) * 0.5) || 100;
    const halfMove = Number.isFinite(minP) && maxP > minP ? (maxP - minP) * 0.8 : 0;
    const spreadPad = latest.bestBid && latest.bestAsk ? Math.max(0, latest.bestAsk - latest.bestBid) * 28 : 0;
    const halfSpan = Math.max(mid * 0.0018, halfMove + mid * 0.0012, spreadPad, (latest.step || 0.5) * 18);
    const lo = mid - halfSpan;
    const hi = mid + halfSpan;
    const span = hi - lo;
    const xAt = (t) => ((t - fromT) / windowSec) * plotW;
    const yAt = (p) => ((hi - p) / span) * height;
    return { fromT, toT, windowSec, vis, mid, lo, hi, span, pxPerPrice: height / span, xAt, yAt };
  }

  _drawLiveTapeBackdrop(ctx, mediaSize, plotW, cfg, srcInfo) {
    const H = mediaSize.height;
    ctx.save();
    ctx.fillStyle = '#05080F';
    ctx.fillRect(0, 0, plotW, H);
    ctx.restore();
    this._tapeState = this._tapeViewport(srcInfo.snaps, cfg, plotW, H);
    const tv = this._tapeState;

    // Subtle time/price grid
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 6; i++) {
      const gx = Math.round((plotW * i) / 6) + 0.5;
      ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, H); ctx.stroke();
      const gy = Math.round((H * i) / 6) + 0.5;
      ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(plotW, gy); ctx.stroke();
    }
    ctx.restore();

    const baseStep = srcInfo.snaps[srcInfo.snaps.length - 1].step || 0.5;
    const aggStep = chooseLodPriceStep(baseStep, cfg.binDensity, tv.pxPerPrice);
    const maxGapSec = 8;
    const cols = aggregateSnapshotsByTime(tv.vis, 0, maxGapSec);
    const usdSample = [];
    const prepared = [];
    for (const col of cols) {
      const rows = aggregateLevelsByPrice(col, aggStep, {
        loPrice: tv.lo,
        hiPrice: tv.hi,
        showBids: cfg.showBids !== false,
        showAsks: cfg.showAsks !== false,
        minLiqUsd: cfg.minLiqUsd || 0,
        maxLiqUsd: cfg.maxLiqUsd || 0,
      });
      for (const r of rows) usdSample.push(r.totalUsd);
      prepared.push({ col, rows });
    }
    const scale = computeHeatScale(usdSample, {
      cutoffPct: (cfg.cutoff ?? 24) / 100,
      highPct: 0.97,
      contrast: (cfg.contrast ?? 130) / 100,
      prevCap: this._emaCap,
      normMode: cfg.normMode || 'percentile_log',
      maxCapOverride: cfg.maxLiqUsd || 0,
      minLiqUsd: cfg.minLiqUsd || 0,
    });
    if (!cfg.maxLiqUsd) this._emaCap = scale.hi;

    const palette = cfg.palette || 'bookmap';
    const lutMain = HEAT_PALETTES[palette] || HEAT_PALETTES.bookmap;
    const lutBid = HEAT_PALETTES.bidSplit;
    const lutAsk = HEAT_PALETTES.askSplit;
    const bidAskSplit = Boolean(cfg.bidAskSplit);
    const opacity = Math.max(0.2, Math.min(0.96, (cfg.opacity ?? 88) / 100));
    const cellH = Math.max(1.5, aggStep * tv.pxPerPrice);
    const yInset = cellH >= 5 ? 0.5 : 0;

    let cells = 0;
    for (const { col, rows } of prepared) {
      const x0 = Math.max(0, tv.xAt(col.t));
      const x1 = Math.min(plotW, Math.max(x0 + 2, tv.xAt(col.endT)));
      const w = x1 - x0;
      if (w <= 0) continue;
      for (const row of rows) {
        const n = scale.norm(row.totalUsd);
        if (n < 0.04) continue;
        const y0 = tv.yAt(row.p + aggStep * 0.5) + yInset;
        const h = Math.max(1.5, cellH - yInset * 2);
        const lut = bidAskSplit ? (row.bidUsd >= row.askUsd ? lutBid : lutAsk) : lutMain;
        const idx = Math.min(255, Math.max(0, Math.round(n * 255))) * 3;
        const a = Math.min(0.98, opacity * (0.18 + 0.82 * Math.pow(n, 0.68)));
        ctx.fillStyle = `rgba(${lut[idx]},${lut[idx + 1]},${lut[idx + 2]},${a.toFixed(3)})`;
        ctx.fillRect(x0, y0, w, h);
        cells++;
      }
    }
    this._tapeScale = { lo: scale.lo, hi: scale.hi, palette, cells, aggStep };
  }

  _drawLiveTapeForeground(ctx, mediaSize, plotW, panelW, cfg, srcInfo) {
    const H = mediaSize.height;
    const tv = this._tapeState || this._tapeViewport(srcInfo.snaps, cfg, plotW, H);
    const latest = srcInfo.snaps[srcInfo.snaps.length - 1];

    // Stepped Best Bid / Best Ask lines
    const stroke = (key, color) => {
      ctx.beginPath();
      let started = false;
      let prevT = 0;
      let prevY = null;
      for (const s of tv.vis) {
        const p = s[key];
        if (!Number.isFinite(p)) { started = false; continue; }
        const x = tv.xAt(s.t);
        const y = tv.yAt(p);
        if (!started || s.t - prevT > 8) { ctx.moveTo(x, y); started = true; }
        else { ctx.lineTo(x, prevY ?? y); ctx.lineTo(x, y); }
        prevT = s.t; prevY = y;
      }
      ctx.strokeStyle = color; ctx.lineWidth = 1.4; ctx.stroke();
    };
    ctx.save();
    if (cfg.showAsks !== false) stroke('bestAsk', '#FB7185');
    if (cfg.showBids !== false) stroke('bestBid', '#34D399');
    ctx.restore();

    // Real aggressive trade bubbles riding directly on BBO
    const trades = (this.feed?.trades || []).filter((tr) => tr.t >= tv.fromT && tr.t <= tv.toT && tr.chartPrice >= tv.lo && tr.chartPrice <= tv.hi);
    if (trades.length && cfg.bubbles !== false) {
      const refs = this.feed?.tradeWindow || trades.map((x) => x.usd);
      ctx.save();
      for (const tr of trades) {
        const x = tv.xAt(tr.t);
        const y = tv.yAt(tr.chartPrice);
        const r = computeBubbleRadius(tr.usd, refs);
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = tr.isBuy ? 'rgba(16,185,129,0.85)' : 'rgba(225,48,72,0.85)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.4)';
        ctx.lineWidth = 0.8;
        ctx.stroke();
      }
      ctx.restore();
    }

    // Price labels along left edge of tape (independent zoomed-in Y-scale!)
    const prec = this.view.effectivePrecision?.() ?? this.view.meta?.precision ?? 2;
    ctx.save();
    ctx.font = '600 8px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let i = 1; i < 6; i++) {
      const gy = (H * i) / 6;
      const gp = tv.hi - (tv.span * i) / 6;
      ctx.fillStyle = 'rgba(148,163,184,0.85)';
      ctx.fillText(gp.toFixed(Math.max(0, Math.min(5, prec))), 6, gy);
    }
    const midY = tv.yAt(tv.mid);
    if (midY >= 20 && midY <= H - 20) {
      const mTxt = tv.mid.toFixed(Math.max(0, Math.min(5, prec)));
      const mw = ctx.measureText(mTxt).width + 10;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.45)';
      ctx.fillRect(plotW - mw - 3, midY - 7.5, mw, 15);
      ctx.strokeRect(plotW - mw - 3, midY - 7.5, mw, 15);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#F8FAFC';
      ctx.fillText(mTxt, plotW - 8, midY + 0.5);
    }
    ctx.restore();

    // Time labels along bottom of tape
    ctx.save();
    ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#94A3B8';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    for (let i = 1; i < 6; i++) {
      const gx = (plotW * i) / 6;
      const t = tv.fromT + (tv.windowSec * i) / 6;
      ctx.fillText(fmtUtcHms(t), gx, H - 4);
    }

    // Compact live tape banner
    const txt = `BOOKMAP TAPE · ${this.feed?.activeVenueList?.().join('·') || 'LIVE L2'} · ${tv.vis.length} obs · ${tv.windowSec}s`;
    const tw = ctx.measureText(txt).width + 14;
    ctx.fillStyle = 'rgba(5,8,15,0.86)';
    ctx.strokeStyle = 'rgba(56,189,248,0.4)';
    ctx.fillRect(8, 36, tw, 18);
    ctx.strokeRect(8, 36, tw, 18);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#E2E8F0';
    ctx.fillText(txt, 15, 45);
    ctx.restore();

    // Synchronized right-edge COB panel locked to tape's exact Y-scale!
    if (cfg.sideBars && latest) {
      this._drawProfilePanel(
        ctx,
        mediaSize,
        { lo: tv.lo, hi: tv.hi, span: tv.span, pxPerPrice: tv.pxPerPrice, yAt: tv.yAt },
        srcInfo,
        { logicalToUtc: () => latest.t, visFromLogical: 0, visToLogical: 0, lastUtc: latest.t },
        false,
        null,
        panelW,
        { ...cfg, showSvp: false },
      );
    }
  }

  _drawProfilePanel(ctx, mediaSize, bounds, srcInfo, tMap, inReplay, rs, panelW, cfg) {
    const xRight = mediaSize.width;
    const xLeft = xRight - panelW;
    const H = Math.max(1, Math.round(mediaSize.height));

    // Decide EXACT snapshot shown in profile:
    //   - Hovering over a historical real L2 timestamp => THAT historical snapshot (honest!)
    //   - Otherwise latest snapshot in the active causal/live view
    let snap = srcInfo.snaps.length ? srcInfo.snaps[srcInfo.snaps.length - 1] : null;
    let isHoverSnap = false;
    const cross = this.chart?.crosshair;
    if (srcInfo.isReal && cross?.point && Number.isFinite(cross.logical) && srcInfo.snaps.length) {
      const hoverT = tMap.logicalToUtc(cross.logical);
      const hiIdx = upperBoundTime(srcInfo.snaps, hoverT);
      const found = hiIdx >= 0 ? srcInfo.snaps[hiIdx] : null;
      if (found && hoverT - found.t <= 30 && found.t <= (inReplay ? tMap.lastUtc + 3600 : Infinity)) {
        snap = found;
        isHoverSnap = found.t !== srcInfo.snaps[srcInfo.snaps.length - 1].t;
      }
    }

    ctx.save();
    // Solid matte sidebar hides SMC dashed lines behind depth numbers cleanly
    ctx.fillStyle = 'rgba(7, 10, 16, 0.95)';
    ctx.fillRect(xLeft, 0, panelW, H);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(xLeft) + 0.5, 0);
    ctx.lineTo(Math.round(xLeft) + 0.5, H);
    ctx.stroke();

    // Header showing data honesty (LIVE / REC / SNAP time / NO L2)
    const hdrTxt = !snap
      ? (cfg.showSvp ? 'SVP ONLY' : 'NO L2')
      : isHoverSnap
        ? `SNAP ${fmtUtcHms(snap.t)}`
        : (srcInfo.sourceType === SOURCE_TYPES.RECORDED_L2 ? `REC ${fmtUtcHms(snap.t)}` : (srcInfo.sourceType === SOURCE_TYPES.OANDA_BOOK ? 'OANDA %' : 'COB · LIVE'));
    ctx.font = '700 8px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = isHoverSnap ? '#FBBF24' : (!snap ? '#94A3B8' : '#E2E8F0');
    ctx.fillText(hdrTxt, xLeft + panelW * 0.5, 5);

    const aggStep = snap ? chooseLodPriceStep(snap.step || 0.5, cfg.binDensity, bounds.pxPerPrice) : Math.max(bounds.span / 48, 1e-5);

    // Optional Volume-at-Price (SVP) bars strictly from visible OHLCV bars (subtle slate/cyan behind COB)
    if (cfg.showSvp) {
      const svp = computeVisibleVolumeProfile(this.view.bars, tMap.visFromLogical, tMap.visToLogical, aggStep);
      if (svp.maxVol > 0) {
        const svpMaxW = panelW * 0.45;
        ctx.fillStyle = 'rgba(56, 189, 248, 0.24)';
        for (const bin of svp.bins) {
          if (bin.p < bounds.lo || bin.p > bounds.hi) continue;
          const y1 = bounds.yAt(bin.p + aggStep * 0.44);
          const y2 = bounds.yAt(bin.p - aggStep * 0.44);
          if (y1 == null || y2 == null) continue;
          const bw = Math.max(1, (bin.vol / svp.maxVol) * svpMaxW);
          ctx.fillRect(xLeft + 1, Math.min(y1, y2), bw, Math.max(1, Math.abs(y2 - y1)));
        }
      }
    }

    if (!snap) {
      // No real L2 snapshot — only show legacy replay profile if explicitly opted in
      if (inReplay && cfg.ohlcvEstimate && rs?.latestBook) {
        ctx.fillStyle = 'rgba(148,163,184,0.8)';
        ctx.fillText('OHLCV EST', xLeft + panelW * 0.5, 16);
      }
      ctx.restore();
      return;
    }

    const rows = aggregateLevelsByPrice(snap, aggStep, {
      loPrice: bounds.lo,
      hiPrice: bounds.hi,
      showBids: cfg.showBids !== false,
      showAsks: cfg.showAsks !== false,
      minLiqUsd: cfg.minLiqUsd || 0,
      maxLiqUsd: cfg.maxLiqUsd || 0,
    });
    if (!rows.length) { ctx.restore(); return; }

    const vals = rows.map((r) => r.totalUsd).sort((a, b) => a - b);
    const maxCap = Math.max(1, cfg.maxLiqUsd > 0 ? cfg.maxLiqUsd : quantile(vals, 0.97));
    const midY = bounds.yAt(snap.mid);
    const barMaxW = panelW - 8;

    for (const r of rows) {
      const y1 = bounds.yAt(r.p + aggStep * 0.42);
      const y2 = bounds.yAt(r.p - aggStep * 0.42);
      if (y1 == null || y2 == null) continue;
      const top = Math.min(y1, y2);
      const h = Math.max(1.2, Math.abs(y2 - y1));
      if (r.askUsd > 0) {
        const bw = Math.max(1.5, Math.min(1, r.askUsd / maxCap) * barMaxW);
        ctx.fillStyle = 'rgba(239, 68, 92, 0.84)';
        ctx.fillRect(xRight - bw, top, bw, h);
      }
      if (r.bidUsd > 0) {
        const bw = Math.max(1.5, Math.min(1, r.bidUsd / maxCap) * barMaxW);
        ctx.fillStyle = 'rgba(16, 185, 129, 0.84)';
        ctx.fillRect(xRight - bw, top, bw, h);
      }
    }

    if (midY != null && midY >= 16 && midY <= H - 30) {
      ctx.strokeStyle = 'rgba(255,255,255,0.4)';
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(xLeft, Math.round(midY) + 0.5);
      ctx.lineTo(xRight, Math.round(midY) + 0.5);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Label ONLY significant walls (>=14% of cap, max 7 per side) inside clean dark pills
    const usedY = midY != null ? [midY] : [];
    const labelFloor = maxCap * 0.14;
    ctx.font = '700 8px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const peaks = [...rows]
      .filter((r) => r.totalUsd >= labelFloor)
      .sort((a, b) => b.totalUsd - a.totalUsd);
    let askLabels = 0;
    let bidLabels = 0;
    for (const r of peaks) {
      const isAskSide = midY != null ? r.p >= snap.mid : false;
      if (isAskSide && askLabels >= 6) continue;
      if (!isAskSide && bidLabels >= 6) continue;
      const y = bounds.yAt(r.p);
      if (y == null || y < 24 || y > H - 36) continue;
      if (usedY.some((u) => Math.abs(u - y) < 24)) continue;
      usedY.push(y);
      if (isAskSide) askLabels++; else bidLabels++;
      const txt = fmtUsdCompact(r.totalUsd);
      const tw = ctx.measureText(txt).width + 6;
      ctx.fillStyle = 'rgba(7, 10, 16, 0.82)';
      ctx.fillRect(xRight - tw - 2, y - 6.5, tw, 13);
      ctx.fillStyle = isAskSide ? '#FECDD3' : '#A7F3D0';
      ctx.fillText(txt, xRight - 5, y + 0.5);
    }

    // Footer Imbalance & Total Bid / Ask Depth (clean non-overlapping padding)
    const totBid = snap.totalBidUsd || 0;
    const totAsk = snap.totalAskUsd || 0;
    const sum = totBid + totAsk;
    const bidPct = sum > 0 ? Math.round((totBid / sum) * 100) : 50;
    ctx.fillStyle = 'rgba(7, 10, 16, 0.98)';
    ctx.fillRect(xLeft + 1, H - 28, panelW - 1, 28);
    ctx.fillStyle = '#10B981';
    ctx.fillRect(xLeft + 5, H - 23, ((panelW - 10) * bidPct) / 100, 3);
    ctx.fillStyle = '#EF4444';
    ctx.fillRect(xLeft + 5 + ((panelW - 10) * bidPct) / 100, H - 23, ((panelW - 10) * (100 - bidPct)) / 100, 3);
    ctx.font = '700 7.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#6EE7B7';
    ctx.fillText(fmtUsdCompact(totBid), xLeft + 5, H - 10);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#FDA4AF';
    ctx.fillText(fmtUsdCompact(totAsk), xRight - 5, H - 10);

    ctx.restore();
  }

  _drawTradeBubbles(ctx, mediaSize, plotW, bounds, trades, deltaMap, tMap, anchor, isReplay) {
    if (!trades.length) return;
    const tfSec = Math.max(1, this.view.tf?.sec || 60);
    const buckets = new Map();
    for (const tr of trades) {
      if (tr.chartPrice < bounds.lo || tr.chartPrice > bounds.hi) continue;
      const bKey = Math.floor(tr.t / tfSec) * tfSec;
      let g = buckets.get(bKey);
      if (!g) { g = { bKey, buyUsd: 0, sellUsd: 0, totalUsd: 0, priceSum: 0 }; buckets.set(bKey, g); }
      if (tr.isBuy) g.buyUsd += tr.usd; else g.sellUsd += tr.usd;
      g.totalUsd += tr.usd;
      g.priceSum += tr.chartPrice * tr.usd;
    }
    const clusters = [...buckets.values()].filter((g) => g.totalUsd > 0);
    if (!clusters.length) return;

    for (const g of clusters) {
      const d = deltaMap?.get(g.bKey);
      g.buyRatio = d && d.buyVol + d.sellVol > 0
        ? Math.max(0, Math.min(1, d.buyVol / (d.buyVol + d.sellVol)))
        : g.buyUsd / g.totalUsd;
    }

    const refSizes = isReplay
      ? clusters.map((g) => g.totalUsd)
      : [...(this.feed?.tradeWindow || []), ...clusters.map((g) => g.totalUsd)];
    const minShow = clusters.length >= 6 ? quantile(clusters.map((g) => g.totalUsd).sort((a, b) => a - b), 0.3) : 0;

    ctx.save();
    ctx.font = '700 8px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    clusters.sort((a, b) => a.totalUsd - b.totalUsd);
    for (const g of clusters) {
      if (g.totalUsd < minShow) continue;
      // Don't float detached bubbles in empty future whitespace when feed lags!
      if (!isReplay && anchor.skewed && !this.getCfg()?.snapDelayed && g.bKey > tMap.lastUtc + tfSec * 2) continue;
      const x = tMap.xAtUtc(g.bKey);
      if (x == null || x < -24 || x > plotW + 4) continue;
      const y = bounds.yAt(g.priceSum / g.totalUsd);
      if (y == null) continue;
      const r = computeBubbleRadius(g.totalUsd, refSizes);
      if (r < 3) continue;
      const splitY = y + r * (2 * g.buyRatio - 1);

      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = 'rgba(225, 48, 72, 0.88)';
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
      if (g.buyRatio > 0.01) {
        ctx.fillStyle = 'rgba(16, 185, 129, 0.90)';
        ctx.fillRect(x - r, y - r, r * 2, Math.max(0, splitY - (y - r)));
      }
      const light = ctx.createRadialGradient(x - r * 0.32, y - r * 0.35, r * 0.06, x, y, r);
      light.addColorStop(0, 'rgba(255,255,255,0.34)');
      light.addColorStop(0.5, 'rgba(255,255,255,0.03)');
      light.addColorStop(1, 'rgba(0,0,0,0.32)');
      ctx.fillStyle = light;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
      ctx.restore();

      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.34)';
      ctx.lineWidth = 0.85;
      ctx.stroke();

      if (r >= 12.5) {
        const txt = fmtUsdCompact(g.totalUsd);
        ctx.strokeStyle = 'rgba(0,0,0,0.75)';
        ctx.lineWidth = 2;
        ctx.strokeText(txt, x, y + 0.5);
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(txt, x, y + 0.5);
      }
    }
    ctx.restore();
  }

  _drawLiqPrints(ctx, mediaSize, plotW, bounds, tMap) {
    for (const lp of this.feed.liqPrints) {
      if (lp.chartPrice < bounds.lo || lp.chartPrice > bounds.hi) continue;
      const x = tMap.xAtUtc(lp.t);
      const y = bounds.yAt(lp.chartPrice);
      if (x == null || y == null || x < 0 || x > plotW) continue;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = lp.isLongLiq ? '#38BDF8' : '#FACC15';
      ctx.fillRect(-3.5, -3.5, 7, 7);
      ctx.restore();
    }
  }

  _drawDeltaStrip(ctx, mediaSize, plotW, deltaMap, labelText, showBars, showCvd) {
    const ts = this.chart.timeScale();
    const bars = this.view.bars;
    const range = ts.getVisibleLogicalRange();
    if (!range) return;
    const from = Math.max(0, Math.floor(range.from));
    const to = Math.min(bars.length - 1, Math.ceil(range.to));
    const tfSec = Math.max(1, this.view.tf?.sec || 60);

    let maxAbs = 0;
    let cvd = 0;
    let minCvd = Infinity;
    let maxCvd = -Infinity;
    const items = [];
    for (let i = from; i <= to; i++) {
      const b = bars[i];
      const utcT = Number.isFinite(b.utcTime) ? b.utcTime : b.time - (this.view.meta?.tzOffset || 0);
      const d = deltaMap.get(utcT) || deltaMap.get(Math.floor(utcT / tfSec) * tfSec);
      if (!d) continue;
      const x = ts.logicalToCoordinate(i);
      if (x == null || x < -20 || x > plotW + 20) continue;
      cvd += d.delta;
      minCvd = Math.min(minCvd, cvd);
      maxCvd = Math.max(maxCvd, cvd);
      maxAbs = Math.max(maxAbs, Math.abs(d.delta));
      items.push({ x, delta: d.delta, abs: Math.abs(d.delta), cvd });
    }
    if (!items.length) return;

    const stripH = 42;
    const yBase = mediaSize.height - 2;
    const barW = Math.max(2, Math.min(22, (plotW / Math.max(1, to - from + 1)) * 0.6));

    ctx.save();
    if (showBars && maxAbs > 0) {
      ctx.font = '700 8px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      for (const it of items) {
        const bh = Math.max(2, (it.abs / maxAbs) * stripH);
        ctx.fillStyle = it.delta >= 0 ? 'rgba(16,185,129,0.82)' : 'rgba(244,63,94,0.82)';
        ctx.fillRect(it.x - barW / 2, yBase - bh, barW, bh);
      }
      const placed = [];
      const peaks = items.filter((it, i) => it.abs >= (items[i - 1]?.abs || 0) && it.abs >= (items[i + 1]?.abs || 0) && it.abs >= maxAbs * 0.35).sort((a, b) => b.abs - a.abs);
      for (const pk of peaks.slice(0, 5)) {
        if (pk.x < 28 || pk.x > plotW - 28 || placed.some((p) => Math.abs(p - pk.x) < 58)) continue;
        placed.push(pk.x);
        const bh = Math.max(2, (pk.abs / maxAbs) * stripH);
        ctx.fillStyle = pk.delta >= 0 ? '#6EE7B7' : '#FDA4AF';
        ctx.fillText(fmtDeltaVol(pk.delta), pk.x, yBase - bh - 3);
      }
    }

    if (showCvd && items.length >= 2 && maxCvd > minCvd) {
      const span = maxCvd - minCvd;
      ctx.strokeStyle = 'rgba(110, 231, 183, 0.92)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      for (let i = 0; i < items.length; i++) {
        const cy = yBase - 4 - ((items[i].cvd - minCvd) / span) * (stripH - 6);
        if (i === 0) ctx.moveTo(items[i].x, cy);
        else ctx.lineTo(items[i].x, cy);
      }
      ctx.stroke();
    }

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = '700 8px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = 'rgba(203,213,225,0.78)';
    ctx.fillText(showCvd ? `${labelText} + CVD` : labelText, 8, mediaSize.height - stripH - 14);
    ctx.restore();
  }

  _drawSourceLegend(ctx, mediaSize, srcInfo, anchor, bottomOffset, cfg) {
    const leg = this._lastLegend;
    const x = 8;
    const sourceLabel = srcInfo.sourceType === SOURCE_TYPES.UNAVAILABLE
      ? 'NO L2 HISTORY · OHLCV ONLY'
      : srcInfo.sourceType === SOURCE_TYPES.OHLCV_DERIVED
        ? 'ESTIMATED (OHLCV) · NOT L2'
        : srcInfo.sourceType === SOURCE_TYPES.RECORDED_L2
          ? 'RECORDED L2'
          : srcInfo.sourceType === SOURCE_TYPES.OANDA_BOOK
            ? 'OANDA % BOOK'
            : `LIVE L2 · ${this.feed?.activeVenueList?.().join('·') || 'WS'}`;

    const rangeTxt = leg && leg.hi > 0 && srcInfo.sourceType !== SOURCE_TYPES.UNAVAILABLE
      ? ` · ${fmtUsdCompact(leg.lo)}–${fmtUsdCompact(leg.hi)}`
      : '';
    const line1 = `${sourceLabel}${rangeTxt}`;
    const line2 = anchor.skewed
      ? (cfg.snapDelayed ? `SNAPPED · FEED DELAYED ${fmtSkew(anchor.skewSec)}` : `CHART DELAYED ${fmtSkew(anchor.skewSec)} (NO BACKDATE)`)
      : '';
    const boxH = line2 ? 34 : 20;
    const y = mediaSize.height - bottomOffset - boxH;
    if (y < 40) return;

    const gradW = srcInfo.sourceType === SOURCE_TYPES.UNAVAILABLE ? 0 : 54;
    ctx.save();
    ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    const w1 = ctx.measureText(line1).width;
    const w2 = line2 ? ctx.measureText(line2).width : 0;
    const boxW = Math.min(mediaSize.width - 140, Math.max(gradW + w1 + (gradW ? 20 : 14), w2 + 14));

    ctx.fillStyle = 'rgba(7, 10, 16, 0.80)';
    ctx.strokeStyle = anchor.skewed
      ? 'rgba(245, 158, 11, 0.45)'
      : (srcInfo.sourceType === SOURCE_TYPES.UNAVAILABLE ? 'rgba(148,163,184,0.28)' : 'rgba(255,255,255,0.14)');
    ctx.lineWidth = 1;
    ctx.fillRect(x, y, boxW, boxH);
    ctx.strokeRect(x, y, boxW, boxH);

    ctx.beginPath();
    ctx.rect(x + 1, y + 1, boxW - 2, boxH - 2);
    ctx.clip();

    if (gradW > 0) {
      const lut = HEAT_PALETTES[leg?.palette || cfg.palette || 'bookmap'] || HEAT_PALETTES.bookmap;
      const g = ctx.createLinearGradient(x + 5, 0, x + 5 + gradW, 0);
      for (let i = 0; i <= 5; i++) {
        const idx = Math.round((i / 5) * 255) * 3;
        g.addColorStop(i / 5, `rgb(${lut[idx]},${lut[idx + 1]},${lut[idx + 2]})`);
      }
      ctx.fillStyle = g;
      ctx.fillRect(x + 5, y + 6, gradW, 8);
    }

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = srcInfo.sourceType === SOURCE_TYPES.UNAVAILABLE ? '#CBD5E1' : '#F1F5F9';
    ctx.fillText(line1, x + (gradW ? gradW + 11 : 7), y + 10);
    if (line2) {
      ctx.fillStyle = '#FBBF24';
      ctx.fillText(line2, x + 7, y + 25);
    }
    ctx.restore();
  }

  _drawDebugHud(ctx, mediaSize) {
    const d = this.debugMetrics;
    const lines = [
      `HM DEBUG · ${d.sourceType.toUpperCase()}`,
      `obs:${d.loadedObs}  cells:${d.visibleCells}  ${d.renderMs}ms ${d.cacheHit ? 'CACHE' : 'DRAW'}`,
      `step:${d.priceAgg.toPrecision(4)}  tAgg:${d.timeAgg || 'raw'}s  skew:${d.skewSec}s`,
      `vis:${fmtUtcHms(d.visFromSec)}–${fmtUtcHms(d.visToSec)}`,
      `px:${d.loPrice.toFixed(2)}–${d.hiPrice.toFixed(2)}`,
      `replay:${d.replayTs ? fmtUtcHms(d.replayTs) : 'LIVE'}  upd:${d.lastUpdateAt ? fmtUtcHms(d.lastUpdateAt / 1000) : '—'}`,
    ];
    ctx.save();
    ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    const w = 248;
    const h = lines.length * 13 + 10;
    const x = 10;
    const y = 58;
    if (y + h > mediaSize.height - 20) { ctx.restore(); return; }
    ctx.fillStyle = 'rgba(5, 8, 14, 0.86)';
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
    ctx.lineWidth = 1;
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    for (let i = 0; i < lines.length; i++) {
      ctx.fillStyle = i === 0 ? '#38BDF8' : '#E2E8F0';
      ctx.fillText(lines[i], x + 8, y + 6 + i * 13);
    }
    ctx.restore();
  }

  _drawCrosshairTooltip(ctx, mediaSize, plotW, cols, latest, isReplay) {
    const cross = this.chart?.crosshair;
    if (!cross?.point || cross.paneIndex !== 0) return;
    const cx = cross.point.x;
    const cy = cross.point.y;
    if (cx < 0 || cx > plotW || cy < 0 || cy > mediaSize.height) return;

    const s = this.view.main || this.series;
    const price = s ? s.coordinateToPrice(cy) : null;
    if (!Number.isFinite(price)) return;

    const logical = cross.logical;
    if (!Number.isFinite(logical)) return;
    const bars = this.view.bars || [];
    const bar = bars[Math.round(logical)];
    let sample;
    if (isReplay) {
      sample = cols.find((c) => c.barIdx === Math.round(logical));
    } else if (bar) {
      const utc = bar.utcTime ?? (bar.time - (this.view.meta?.tzOffset || 0));
      const t = utc + (logical - Math.round(logical) + 0.5) * (this.view.tf?.sec || 60);
      sample = cols.findLast((c) => c.t <= t && t - c.t <= 15);
    }
    if (!sample) return;

    const sampleBids = Array.isArray(sample.bids) ? sample.bids.map(([p, usd]) => ({ p, usd })) : [...sample.bids].map(([p, usd]) => ({ p, usd }));
    const sampleAsks = Array.isArray(sample.asks) ? sample.asks.map(([p, usd]) => ({ p, usd })) : [...sample.asks].map(([p, usd]) => ({ p, usd }));
    const step = sample.step || latest?.step || 1;
    let hit = null;
    let minDiff = step * 1.4;
    for (const r of sampleBids) {
      const d = Math.abs(r.p - price);
      if (d < minDiff) { minDiff = d; hit = { usd: r.usd, side: 'BID' }; }
    }
    for (const r of sampleAsks) {
      const d = Math.abs(r.p - price);
      if (d < minDiff) { minDiff = d; hit = { usd: r.usd, side: 'ASK' }; }
    }

    const prec = this.view.effectivePrecision?.() ?? this.view.meta?.precision ?? 2;
    const priceTxt = price.toFixed(Math.max(0, Math.min(6, prec)));
    const timeTxt = Number.isFinite(cross.time) ? fmtUtcHms(cross.time) : '';
    const volTxt = hit ? `Vol: ${isReplay ? '~' : ''}${fmtUsdCompact(hit.usd)} ${hit.side}` : 'Vol: —';

    ctx.save();
    const boxW = 124;
    const boxH = timeTxt ? 50 : 36;
    const bx = cx + 14 + boxW > plotW ? Math.max(4, cx - boxW - 14) : cx + 14;
    const by = cy + 14 + boxH > mediaSize.height ? Math.max(4, cy - boxH - 14) : cy + 14;
    ctx.fillStyle = 'rgba(10, 14, 24, 0.92)';
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
    ctx.lineWidth = 1;
    ctx.fillRect(bx, by, boxW, boxH);
    ctx.strokeRect(bx, by, boxW, boxH);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#F8FAFC';
    ctx.fillText(priceTxt, bx + 8, by + 6);
    let yLine = by + 20;
    if (timeTxt) {
      ctx.font = '500 9px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = '#94A3B8';
      ctx.fillText(timeTxt, bx + 8, yLine);
      yLine += 13;
    }
    ctx.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = hit?.side === 'ASK' ? '#FB7185' : hit?.side === 'BID' ? '#34D399' : '#94A3B8';
    ctx.fillText(volTxt, bx + 8, yLine);
    ctx.restore();
  }
}
