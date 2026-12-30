// Dual-ZOrder Lightweight Charts Primitive for Pro Order Flow & Liquidity Heatmaps:
//   1) Bookmap / TradingLite-style Liquidity Heatmap with:
//        - Percentile-clipped log-hybrid color normalization (immune to single-spoof outliers!)
//        - Temporal EMA cap smoothing (zero flashing when a whale wall appears/cancels)
//        - Clock-skew anchoring (never floats off into future whitespace when broker bars lag!)
//        - Max-pooled horizontal columns (zero blinking during zoom/pan)
//        - Seamless live resting-book bridge to the right-edge Depth Profile + Top Wall lines
//        - Optional honest chart-derived structural backdrop while live tape fills in
//        - Fast linear Y projection (avoids tens of thousands of priceToCoordinate calls/frame)
//        - DPR-aware crisp offscreen raster + compact color scale legend
//   2) Liquidation Heatmap (OI + leverage cluster magnetic zones + right-edge profile)
//   3) Split 3D Buy/Sell Trade Bubbles (proper baseline scaling so 1 small print never blows up!)
//   4) Candle Delta Strip (real taker buy/sell net delta per candle)
//   5) Structural Stop-Hunt Zones (EQH/EQL stop pools, FVGs — zero-lookahead for replay)
//   6) Forced Liquidation Print Markers (real live !forceOrder@arr prints)

import { computeStructuralLiquidity } from './orderflow-feed.js';

// Precomputed 256-entry RGB LUTs for crisp, zero-allocation heatmap painting.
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
  // High-contrast perceptually-ordered Bookmap/Inferno ramp:
  // midnight sapphire -> cobalt -> bright cyan -> warm amber -> blazing orange -> hot white-gold
  inferno: buildLut([
    [0.00, 6,   10,  28],
    [0.18, 12,  36,  92],
    [0.36, 16,  96, 164],
    [0.54, 42, 186, 212],
    [0.68, 224, 240, 180],
    [0.80, 255, 200,  52],
    [0.92, 255,  96,  24],
    [1.00, 255, 244, 186],
  ]),
  // Classic Bookmap thermal luminance ramp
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
  // Obsidian violet -> plum -> magenta -> amber -> gold
  plasma: buildLut([
    [0.00, 20,   8,  38],
    [0.26, 72,  26, 126],
    [0.52, 172, 48, 148],
    [0.78, 244, 146, 62],
    [1.00, 255, 242, 152],
  ]),
  // Monochrome arctic ice: navy -> steel -> cyan -> bright white-amber
  arctic: buildLut([
    [0.00, 10,  20,  46],
    [0.28, 18,  92, 162],
    [0.58, 42, 206, 228],
    [0.82, 192, 248, 255],
    [1.00, 255, 220, 106],
  ]),
  // CoinGlass-style magnetic liquidation palette: indigo -> teal -> lime-gold -> bright gold
  liquidation: buildLut([
    [0.00, 38,  16,  72],
    [0.30, 56,  72, 176],
    [0.60, 28, 196, 202],
    [0.84, 204, 244, 78],
    [1.00, 255, 234, 64],
  ]),
};

export function mapHeatColor(norm, paletteName = 'thermal', alpha = 1) {
  const lut = HEAT_PALETTES[paletteName] || HEAT_PALETTES.thermal;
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
 * Percentile-clipped log-hybrid heat normalizer (Bookmap / TradingLite best practice).
 * Prevents a single huge spoof wall ($10M+) from crushing all $300K-$2M levels into invisible fog.
 */
export function computeHeatScale(values, { cutoffPct = 0.28, highPct = 0.97, contrast = 1.25, prevCap = null } = {}) {
  const positive = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (Number.isFinite(v) && v > 0) positive.push(v);
  }
  if (!positive.length) {
    return { lo: 0, hi: 1, norm: () => 0 };
  }
  positive.sort((a, b) => a - b);
  const loQ = Math.max(0, Math.min(0.8, cutoffPct));
  const hiQ = Math.max(loQ + 0.08, Math.min(0.995, highPct));
  const lo = positive.length >= 6 ? quantile(positive, loQ) : positive[0] * 0.25;
  // Ensure a single extreme spoof outlier at the very top index never sneaks into small samples
  const maxHiIdx = positive.length >= 10 ? positive.length - 2 : positive.length - 1;
  const rawHi = positive.length >= 4
    ? positive[Math.min(maxHiIdx, Math.max(0, Math.floor(positive.length * hiQ)))]
    : positive[positive.length - 1];
  const targetHi = Math.max(lo + 1, rawHi);
  // Temporal EMA smoothing avoids brightness flashes when a wall flickers
  const hi = Number.isFinite(prevCap) && prevCap > 0
    ? prevCap * 0.82 + targetHi * 0.18
    : targetHi;

  const logLo = Math.log1p(Math.max(0, lo));
  const logHi = Math.log1p(Math.max(lo + 1, hi));
  const logSpan = Math.max(1e-6, logHi - logLo);
  const linSpan = Math.max(1, hi - lo);
  const c = Math.max(0.5, Math.min(2.6, contrast));

  const norm = (usd) => {
    if (!Number.isFinite(usd) || usd <= lo) return 0;
    // 55% log-compressed (reveals mid-depth shelves) + 45% power-linear (makes huge walls pop bright)
    const logN = Math.max(0, Math.min(1, (Math.log1p(usd) - logLo) / logSpan));
    const linN = Math.max(0, Math.min(1, (usd - lo) / linSpan));
    const mixed = logN * 0.55 + Math.pow(linN, 0.72) * 0.45;
    return Math.max(0, Math.min(1, Math.pow(mixed, 1 / c)));
  };

  return { lo, hi, norm };
}

/**
 * Computes how live wall-clock snapshots align with the chart's latest bar.
 * When broker feeds lag/pause (e.g. Exness XAUUSD stuck at 11:45 PM while Date.now() is 12:13 AM),
 * shifts live orderbook visuals cleanly onto the active right bar edge instead of floating in void!
 */
export function computeLiveTimeAnchor(cols, bars, tfSec = 60, tzOffset = 0) {
  if (!bars?.length) return { skewed: false, skewSec: 0, shiftSec: 0, lastUtc: 0, latestT: 0 };
  const last = bars[bars.length - 1];
  const lastUtc = Number.isFinite(last.utcTime) ? last.utcTime : last.time - tzOffset;
  const latestT = cols?.length ? cols[cols.length - 1].t : Math.floor(Date.now() / 1000);
  const safeTf = Math.max(1, tfSec || 60);
  const skewSec = latestT - (lastUtc + safeTf);
  // Allow up to 2 bars of natural live-bar delay before anchoring back onto the candle edge
  const threshold = Math.max(120, safeTf * 2);
  if (skewSec > threshold || skewSec < -Math.max(300, safeTf * 4)) {
    return {
      skewed: true,
      skewSec,
      shiftSec: (lastUtc + safeTf) - latestT,
      lastUtc,
      latestT,
    };
  }
  return { skewed: false, skewSec, shiftSec: 0, lastUtc, latestT };
}

/**
 * Max-pools overlapping subpixel heat columns so zooming out never blinks or drops liquidity walls.
 */
export function aggregateHeatColumns(slices, maxBins = 400) {
  if (!slices.length) return [];
  const ordered = slices.slice().sort((a, b) => a.x0 - b.x0);
  const out = [];
  for (const sl of ordered) {
    const prev = out[out.length - 1];
    // Merge only when two snapshots share the same visual pixel bin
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

/**
 * Scales trade bubbles smoothly against a realistic rolling reference so a single small $120K
 * trade never blows up into a giant 22px neon orb.
 */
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

function colBestBid(col) {
  if (Number.isFinite(col.bestBid)) return col.bestBid;
  let m = -Infinity;
  for (const p of col.bids.keys()) if (p > m) m = p;
  return Number.isFinite(m) ? m : null;
}

function colBestAsk(col) {
  if (Number.isFinite(col.bestAsk)) return col.bestAsk;
  let m = Infinity;
  for (const p of col.asks.keys()) if (p < m) m = p;
  return Number.isFinite(m) ? m : null;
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
    this._heatImg = null;
    this._heatEnergy = null;
    this._emaCap = null;
    this._lastSymbol = '';
    this._lastLegend = null;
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
    return !!(cfg.liquidity || cfg.liquidation || cfg.bubbles || cfg.delta || cfg.zones || cfg.sideBars);
  }

  _priceCoord(p) {
    const s = this.view.main || this.series;
    return s ? s.priceToCoordinate(p) : null;
  }

  _visibleBounds(mediaSize) {
    const s = this.view.main || this.series;
    if (!s) return null;
    const top = s.coordinateToPrice(0);
    const bot = s.coordinateToPrice(mediaSize.height);
    if (!Number.isFinite(top) || !Number.isFinite(bot)) return null;
    const lo = Math.min(top, bot);
    const hi = Math.max(top, bot);
    if (!(hi > lo)) return null;
    // Detect whether linear Y projection matches series coordinates accurately (falls back cleanly for log scale)
    const midP = (lo + hi) * 0.5;
    const midY = s.priceToCoordinate(midP);
    const isLinear = Number.isFinite(midY) && Math.abs(midY - mediaSize.height * 0.5) < 1.5;
    const span = hi - lo;
    const yAt = isLinear
      ? (p) => ((hi - p) / span) * mediaSize.height
      : (p) => s.priceToCoordinate(p);
    return { lo, hi, span, isLinear, yAt };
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

  _panelWidth(mediaSize) {
    const isNarrow = mediaSize.width < 520;
    return isNarrow
      ? Math.min(82, Math.max(64, Math.round(mediaSize.width * 0.19)))
      : Math.min(112, Math.max(88, Math.round(mediaSize.width * 0.12)));
  }

  // =========================================================================
  // BOTTOM LAYER: Liquidity Heatmap, Historical Backdrop, Liq Map, Zones
  // =========================================================================
  drawBackdrop(target) {
    const cfg = this.getCfg();
    if (!cfg || !this._hasAnyEnabled(cfg) || !this.chart || !this.view.bars?.length) return;

    const sym = this.view.state?.symbol || '';
    if (sym !== this._lastSymbol) {
      this._lastSymbol = sym;
      this._emaCap = null;
    }

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const bounds = this._visibleBounds(mediaSize);
      if (!bounds) return;
      const inReplay = !!this.view.replay;
      const rs = inReplay ? this.getReplayState() : null;
      const panelW = cfg.sideBars ? this._panelWidth(mediaSize) : 0;
      const plotW = Math.max(64, mediaSize.width - panelW);
      this._lastLegend = null;

      // 1) Liquidity Heatmap (Bookmap resting depth walls behind candles)
      if (cfg.liquidity) {
        if (inReplay && rs?.columns?.length) {
          this._drawReplayLiquidityHeatmap(ctx, mediaSize, mediaSize.width, bounds, cfg, rs);
        } else if (!inReplay && this.feed.latestBook && this.feed.status === 'live') {
          this._drawLiveLiquidityHeatmap(ctx, mediaSize, plotW, bounds, cfg);
        } else {
          this._drawStructuralVolHeatmap(ctx, mediaSize, mediaSize.width, bounds, cfg);
        }
      }

      // 2) Liquidation Heatmap (CoinGlass-style OI + leverage clusters)
      const liqData = inReplay ? rs?.liqData : this.feed.liqData;
      if (cfg.liquidation && liqData?.bins?.length) {
        this._drawLiquidationHeatmap(ctx, mediaSize, mediaSize.width, bounds, cfg, liqData);
      } else if (cfg.liquidation) {
        this._drawStructuralStopGlow(ctx, mediaSize, mediaSize.width, bounds, cfg);
      }

      // 3) Structural Liquidity / Stop-Hunt Zones (EQH/EQL + FVGs)
      if (cfg.zones) {
        this._drawStructuralZones(ctx, mediaSize, plotW, bounds, cfg);
      }
    });
  }

  _ensureHeatSurface(rw, rh) {
    if (typeof document === 'undefined') return null;
    if (!this._heatCanvas) {
      this._heatCanvas = document.createElement('canvas');
      this._heatCtx = this._heatCanvas.getContext('2d');
    }
    if (!this._heatCtx) return null;
    if (this._heatCanvas.width !== rw || this._heatCanvas.height !== rh) {
      this._heatCanvas.width = rw;
      this._heatCanvas.height = rh;
      this._heatImg = this._heatCtx.createImageData(rw, rh);
      this._heatEnergy = new Float32Array(rh);
    }
    return { canvas: this._heatCanvas, ctx: this._heatCtx, img: this._heatImg, energy: this._heatEnergy };
  }

  _stampRowEnergy(energy, rh, py, coreR, glowR, intensity) {
    const lo = Math.max(0, Math.floor(py - glowR));
    const hi = Math.min(rh - 1, Math.ceil(py + glowR));
    const invGlow = 1 / Math.max(0.75, glowR);
    for (let y = lo; y <= hi; y++) {
      const dist = Math.abs(y - py);
      let w;
      if (dist <= coreR) {
        w = 1.0 - (dist / Math.max(0.75, coreR + 0.6)) * 0.12;
      } else {
        const u = (dist - coreR) * invGlow;
        w = Math.exp(-u * u * 3.0) * 0.72;
      }
      const val = intensity * w;
      if (val > energy[y]) energy[y] = val;
    }
  }

  _paintHeatColumns(ctx, mediaSize, drawW, bounds, cfg, slices, normOf, defaultStep) {
    const dpr = typeof window !== 'undefined' ? Math.min(2, Math.max(1, window.devicePixelRatio || 1)) : 1;
    const rh = Math.max(96, Math.min(900, Math.round(mediaSize.height * dpr * 0.75)));
    const rw = Math.max(96, Math.min(920, Math.round(drawW * Math.min(1, dpr * 0.65))));
    const palette = cfg.palette || 'thermal';
    const lut = HEAT_PALETTES[palette] || HEAT_PALETTES.thermal;
    const baseOpacity = Math.max(0.18, Math.min(0.95, (cfg.opacity ?? 68) / 100));
    const scaleY = rh / Math.max(1, mediaSize.height);
    const scaleX = rw / Math.max(1, drawW);
    const pxPerPrice = (mediaSize.height / Math.max(1e-9, bounds.span)) * scaleY;

    const surf = this._ensureHeatSurface(rw, rh);
    if (!surf) {
      // Headless fallback
      for (const sl of slices) {
        const step = sl.step ?? defaultStep;
        const paint = (entries) => {
          for (const [p, usd] of entries) {
            if (p + step < bounds.lo || p - step > bounds.hi) continue;
            const n = normOf(usd, sl);
            if (n < 0.05) continue;
            const y1 = bounds.yAt(p + step * 0.5);
            const y2 = bounds.yAt(p - step * 0.5);
            if (y1 == null || y2 == null) continue;
            ctx.fillStyle = mapHeatColor(n, palette, baseOpacity * sl.alpha * (0.2 + 0.8 * n));
            ctx.fillRect(sl.x0, Math.min(y1, y2), sl.x1 - sl.x0, Math.max(1.5, Math.abs(y2 - y1)));
          }
        };
        paint(sl.bids);
        paint(sl.asks);
      }
      return;
    }

    const { canvas, ctx: hctx, img, energy } = surf;
    const data = img.data;
    data.fill(0);

    const pooled = aggregateHeatColumns(slices, rw);
    for (let si = 0; si < pooled.length; si++) {
      const sl = pooled[si];
      const ix0 = Math.max(0, Math.floor(sl.x0 * scaleX));
      const ix1 = Math.min(rw, Math.max(ix0 + 1, Math.ceil(sl.x1 * scaleX)));
      if (ix1 <= ix0) continue;

      const step = sl.step ?? defaultStep;
      const binPx = Math.max(1.2, step * pxPerPrice);
      const coreR = Math.max(0.75, Math.min(4.8, binPx * 0.34));
      const glowR = Math.max(2.0, Math.min(14.0, binPx * 1.25 + 1.4));
      energy.fill(0);

      const accum = (entries) => {
        if (!entries) return;
        for (let i = 0; i < entries.length; i++) {
          const p = entries[i][0];
          if (p + step * 2 < bounds.lo || p - step * 2 > bounds.hi) continue;
          const n = normOf(entries[i][1], sl);
          if (n < 0.045) continue;
          const yMedia = bounds.yAt(p);
          if (yMedia == null) continue;
          this._stampRowEnergy(energy, rh, yMedia * scaleY, coreR, glowR, n);
        }
      };
      accum(sl.bids);
      accum(sl.asks);

      const alphaMul = baseOpacity * sl.alpha;
      for (let y = 0; y < rh; y++) {
        const e = energy[y];
        if (e < 0.04) continue;
        const clamped = e > 1 ? 1 : e;
        const idxLut = Math.round(clamped * 255) * 3;
        const r = lut[idxLut];
        const g = lut[idxLut + 1];
        const b = lut[idxLut + 2];
        // Clean luminance alpha curve: noise floor drops completely invisible, big walls glow solid
        const a = Math.min(255, Math.round(255 * alphaMul * (0.12 + 0.88 * Math.pow(clamped, 0.78))));
        let p = (y * rw + ix0) * 4;
        for (let x = ix0; x < ix1; x++, p += 4) {
          if (a >= data[p + 3]) {
            data[p] = r;
            data[p + 1] = g;
            data[p + 2] = b;
            data[p + 3] = a;
          }
        }
      }
    }

    hctx.putImageData(img, 0, 0);
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas, 0, 0, rw, rh, 0, 0, drawW, mediaSize.height);
    ctx.restore();
  }

  _collectVisibleUsd(cols, bounds, latest) {
    const sample = [];
    // Sample recent columns + latest book for stable percentile clipping
    const stepCol = Math.max(1, Math.floor(cols.length / 24));
    for (let i = Math.max(0, cols.length - 120); i < cols.length; i += stepCol) {
      const c = cols[i];
      for (const [p, usd] of c.bids) if (p >= bounds.lo && p <= bounds.hi && usd > 0) sample.push(usd);
      for (const [p, usd] of c.asks) if (p >= bounds.lo && p <= bounds.hi && usd > 0) sample.push(usd);
    }
    if (latest) {
      for (const r of latest.bids) if (r.p >= bounds.lo && r.p <= bounds.hi && r.usd > 0) sample.push(r.usd);
      for (const r of latest.asks) if (r.p >= bounds.lo && r.p <= bounds.hi && r.usd > 0) sample.push(r.usd);
    }
    return sample;
  }

  _drawLiveLiquidityHeatmap(ctx, mediaSize, plotW, bounds, cfg) {
    const cols = this.feed.columns;
    const latest = this.feed.latestBook;
    if (!latest) return;

    const bars = this.view.bars;
    const tfSec = Math.max(1, this.view.tf?.sec || 60);
    const tzOffset = this.view.meta?.tzOffset || 0;
    const ts = this.chart.timeScale();
    const anchor = computeLiveTimeAnchor(cols, bars, tfSec, tzOffset);
    const lastIdx = bars.length - 1;
    const lastX = ts.logicalToCoordinate(lastIdx);
    const xAt = (tUtc) => {
      const shifted = tUtc + anchor.shiftSec;
      return ts.logicalToCoordinate(lastIdx - 0.5 + (shifted - anchor.lastUtc) / tfSec);
    };

    // 1) Percentile-clipped log-hybrid color scale (with anti-flicker EMA smoothing!)
    const cutoffPct = Math.max(0, Math.min(0.68, (cfg.cutoff ?? 28) / 100));
    const contrast = Math.max(0.5, Math.min(2.6, (cfg.contrast ?? 125) / 100));
    const usdSample = this._collectVisibleUsd(cols, bounds, latest);
    const scale = computeHeatScale(usdSample, {
      cutoffPct,
      highPct: 0.97,
      contrast,
      prevCap: this._emaCap,
    });
    this._emaCap = scale.hi;

    // 2) Optional honest structural backdrop while live tape accumulates (< 12 bars recorded)
    const spanSec = cols.length > 1 ? Math.max(0, cols[cols.length - 1].t - cols[0].t) : 0;
    const recordedBars = spanSec / tfSec;
    const showBackdrop = cfg.histBackdrop !== false && recordedBars < 10;
    if (showBackdrop) {
      const backdropEnd = Number.isFinite(lastX) ? Math.max(0, Math.min(plotW, lastX)) : plotW;
      this._drawStructuralVolHeatmap(ctx, mediaSize, backdropEnd, bounds, {
        ...cfg,
        opacity: Math.round((cfg.opacity ?? 68) * 0.42),
      });
    }

    // 3) Recorded live columns aligned accurately to candle timeline (clamped so nothing floats in void!)
    const slices = [];
    let earliestX = Number.isFinite(lastX) ? Math.max(0, Math.min(plotW, lastX)) : plotW;
    let latestEdgeX = Number.isFinite(lastX) ? Math.max(0, Math.min(plotW, lastX)) : plotW;
    const maxEdgeX = mediaSize.width;
    const clampRight = anchor.skewed ? Math.max(latestEdgeX, Math.min(plotW, lastX ?? plotW)) : maxEdgeX;

    for (let i = Math.max(0, cols.length - 260); i < cols.length; i++) {
      const col = cols[i];
      const nextT = cols[i + 1]?.t ?? (col.t + 4);
      const start = xAt(col.t);
      const end = xAt(Math.min(col.t + 12, nextT));
      if (start == null || end == null || end < 0 || start >= clampRight) continue;
      const x0 = Math.max(0, start);
      const x1 = Math.min(clampRight, Math.max(x0 + 1.5, end));
      if (x0 < earliestX) earliestX = x0;
      if (x1 > latestEdgeX) latestEdgeX = x1;
      slices.push({ x0, x1, alpha: 0.96, step: col.step, maxUsd: col.maxUsd, bids: [...col.bids], asks: [...col.asks] });
    }

    // 4) Bookmap "Live Resting Book Projection" bridge from newest live edge right to the Depth Profile!
    //    Eliminates the sad skinny vertical line floating in empty black space.
    const projStart = Math.max(0, Math.min(plotW - 24, slices.length ? latestEdgeX : (Number.isFinite(lastX) ? lastX : plotW * 0.65)));
    if (plotW > projStart + 4) {
      slices.push({
        x0: projStart,
        x1: plotW,
        alpha: 0.88,
        step: latest.step,
        bids: latest.bids.map((r) => [r.p, r.usd]),
        asks: latest.asks.map((r) => [r.p, r.usd]),
      });
    }

    if (slices.length) {
      this._paintHeatColumns(ctx, mediaSize, plotW, bounds, cfg, slices, (usd) => scale.norm(usd), latest.step);
    }

    // Subtle divider showing where live resting-book projection begins (transparent & honest!)
    if (projStart > 40 && projStart < plotW - 8) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(Math.round(projStart) + 0.5, 0);
      ctx.lineTo(Math.round(projStart) + 0.5, mediaSize.height);
      ctx.stroke();
      ctx.restore();
    }

    // Save metadata for bottom-left color scale legend
    this._lastLegend = {
      lo: scale.lo,
      hi: scale.hi,
      palette: cfg.palette || 'thermal',
      skewed: anchor.skewed,
      skewSec: anchor.skewSec,
      backdrop: showBackdrop,
      venues: this.feed.activeVenueList().join('·') || 'LIVE',
      recordedCols: cols.length,
    };
  }

  _drawReplayLiquidityHeatmap(ctx, mediaSize, plotW, bounds, cfg, rs) {
    const cols = rs.columns;
    const latest = rs.latestBook;
    if (!cols.length || !latest) return;

    const cutoffPct = Math.max(0, Math.min(0.68, (cfg.cutoff ?? 28) / 100));
    const contrast = Math.max(0.5, Math.min(2.6, (cfg.contrast ?? 125) / 100));
    const step = latest.step;

    // Causal per-column normalization: future volume shock can NEVER recolor past columns!
    const normOf = (usd, slice) => {
      const cap = Math.max(1, slice.maxUsd * 0.72);
      const floor = cap * (cutoffPct * 0.32);
      if (usd <= floor) return 0;
      const logN = Math.log1p(usd - floor) / Math.max(1e-6, Math.log1p(cap - floor));
      const powN = Math.pow(Math.min(1, (usd - floor) / Math.max(1, cap - floor)), 0.7);
      return Math.max(0, Math.min(1, Math.pow(logN * 0.52 + powN * 0.48, 1 / contrast)));
    };

    const ts = this.chart.timeScale();
    let barPx = 8;
    if (cols.length > 1) {
      const xa = ts.logicalToCoordinate(cols[cols.length - 2].barIdx);
      const xb = ts.logicalToCoordinate(cols[cols.length - 1].barIdx);
      if (xa != null && xb != null && xb > xa) barPx = xb - xa;
    }

    const slices = [];
    let lastRightX = 0;
    for (let i = 0; i < cols.length; i++) {
      const c = cols[i];
      const cx = ts.logicalToCoordinate(c.barIdx);
      if (cx == null || cx + barPx < 0 || cx - barPx > plotW) continue;
      const x0 = Math.max(0, cx - barPx * 0.5);
      const x1 = Math.min(plotW, x0 + barPx + 1);
      if (x1 > lastRightX) lastRightX = x1;
      slices.push({
        x0,
        x1,
        alpha: 0.94,
        step: c.step,
        maxUsd: c.maxUsd,
        bids: [...c.bids.entries()],
        asks: [...c.asks.entries()],
      });
    }

    if (!slices.length) return;
    this._paintHeatColumns(ctx, mediaSize, plotW, bounds, cfg, slices, normOf, step);

    // Subtle causal playhead hairline
    if (plotW > lastRightX + 1) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(Math.round(lastRightX) + 0.5, 0);
      ctx.lineTo(Math.round(lastRightX) + 0.5, mediaSize.height);
      ctx.stroke();
      ctx.restore();
    }

    const lastCol = cols[cols.length - 1];
    this._lastLegend = {
      lo: (lastCol.maxUsd || 0) * cutoffPct * 0.25,
      hi: (lastCol.maxUsd || 0) * 0.72,
      palette: cfg.palette || 'thermal',
      skewed: false,
      skewSec: 0,
      backdrop: false,
      venues: 'REPLAY · CAUSAL',
      recordedCols: cols.length,
    };
  }

  _drawLiquidationHeatmap(ctx, mediaSize, plotW, bounds, cfg, liqOverride = null) {
    const liq = liqOverride || this.feed.liqData;
    if (!liq || !liq.bins.length || !(liq.maxUsd > 0)) return;
    const opacity = Math.max(0.15, Math.min(0.95, (cfg.opacity ?? 68) / 100));
    const palette = cfg.liquidity ? 'liquidation' : (cfg.palette === 'thermal' ? 'liquidation' : cfg.palette || 'liquidation');
    const alphaMul = cfg.liquidity ? 0.52 : 0.9;

    const vals = liq.bins.filter((b) => b.p >= bounds.lo && b.p <= bounds.hi).map((b) => b.totalUsd);
    if (!vals.length) return;
    const scale = computeHeatScale(vals, { cutoffPct: 0.22, highPct: 0.97, contrast: 1.15 });
    const step = liq.bins.length > 1 ? Math.abs(liq.bins[1].p - liq.bins[0].p) : bounds.span / 60;

    const x = this.chart.timeScale().logicalToCoordinate(this.view.bars.length - 1.5);
    if (!Number.isFinite(x) || x >= plotW) return;
    const startX = Math.max(0, x);
    for (const bin of liq.bins) {
      if (bin.p + step < bounds.lo || bin.p - step > bounds.hi) continue;
      const n = scale.norm(bin.totalUsd);
      if (n < 0.08) continue;
      const y1 = bounds.yAt(bin.p + step * 0.48);
      const y2 = bounds.yAt(bin.p - step * 0.48);
      if (y1 == null || y2 == null) continue;
      ctx.fillStyle = mapHeatColor(n, palette, opacity * alphaMul * (0.16 + 0.84 * n));
      ctx.fillRect(startX, Math.min(y1, y2), plotW - startX, Math.max(1.5, Math.abs(y2 - y1)));
    }
  }

  _drawStructuralVolHeatmap(ctx, mediaSize, plotW, bounds, cfg) {
    if (plotW <= 2) return;
    const struct = this._getStructural();
    const opacity = Math.max(0.12, Math.min(0.85, (cfg.opacity ?? 68) / 100));
    const palette = cfg.palette || 'thermal';
    for (const node of struct.volNodes) {
      if (node.high < bounds.lo || node.low > bounds.hi) continue;
      const y1 = bounds.yAt(node.high);
      const y2 = bounds.yAt(node.low);
      if (y1 == null || y2 == null) continue;
      const n = Math.max(0, Math.min(1, node.weight));
      ctx.fillStyle = mapHeatColor(n, palette, opacity * 0.48 * Math.pow(n, 0.9));
      ctx.fillRect(0, Math.min(y1, y2), plotW, Math.max(1.5, Math.abs(y2 - y1)));
    }
    this._drawStructuralStopGlow(ctx, mediaSize, plotW, bounds, cfg, 0.35);
  }

  _drawStructuralStopGlow(ctx, mediaSize, plotW, bounds, cfg, mul = 0.8) {
    const struct = this._getStructural();
    const opacity = Math.max(0.12, Math.min(0.85, (cfg.opacity ?? 68) / 100)) * mul;
    for (const p of struct.pools) {
      if (p.price + p.halfBand < bounds.lo || p.price - p.halfBand > bounds.hi) continue;
      const y1 = bounds.yAt(p.price + p.halfBand);
      const y2 = bounds.yAt(p.price - p.halfBand);
      if (y1 == null || y2 == null) continue;
      const top = Math.min(y1, y2);
      const h = Math.max(2.5, Math.abs(y2 - y1));
      ctx.fillStyle = p.side === 'buy-side'
        ? `rgba(255, 198, 46, ${(opacity * p.strength * 0.68).toFixed(3)})`
        : `rgba(56, 224, 212, ${(opacity * p.strength * 0.68).toFixed(3)})`;
      ctx.fillRect(0, top, plotW, h);
    }
  }

  _drawStructuralZones(ctx, mediaSize, plotW, bounds, cfg) {
    const struct = this._getStructural();
    const ts = this.chart.timeScale();
    const opacity = Math.max(0.2, Math.min(0.95, (cfg.opacity ?? 68) / 100));

    for (const fvg of struct.fvgs) {
      if (fvg.high < bounds.lo || fvg.low > bounds.hi) continue;
      const x0 = ts.timeToCoordinate(fvg.startTime);
      const startX = Number.isFinite(x0) ? Math.max(0, x0) : 0;
      const y1 = bounds.yAt(fvg.high);
      const y2 = bounds.yAt(fvg.low);
      if (y1 == null || y2 == null) continue;
      const top = Math.min(y1, y2);
      const h = Math.max(2, Math.abs(y2 - y1));
      ctx.fillStyle = fvg.side === 'bull'
        ? `rgba(16, 185, 129, ${(0.11 * opacity).toFixed(3)})`
        : `rgba(244, 63, 94, ${(0.11 * opacity).toFixed(3)})`;
      ctx.fillRect(startX, top, Math.max(1, plotW - startX), h);
      ctx.strokeStyle = fvg.side === 'bull'
        ? `rgba(16, 185, 129, ${(0.34 * opacity).toFixed(3)})`
        : `rgba(244, 63, 94, ${(0.34 * opacity).toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.strokeRect(startX + 0.5, top + 0.5, Math.max(1, plotW - startX - 1), h);
    }

    ctx.save();
    ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    for (const pool of struct.pools) {
      if (pool.price < bounds.lo || pool.price > bounds.hi) continue;
      const y = bounds.yAt(pool.price);
      if (y == null) continue;
      const x0 = ts.timeToCoordinate(pool.startTime);
      const startX = Number.isFinite(x0) ? Math.max(0, x0) : 0;
      const color = pool.side === 'buy-side' ? 'rgba(245, 158, 11, 0.85)' : 'rgba(56, 189, 248, 0.85)';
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
  // TOP LAYER: BBO, Top Walls, Depth Profile, Bubbles, Delta, Legend, Tooltip
  // =========================================================================
  drawForeground(target) {
    const cfg = this.getCfg();
    if (!cfg || !this._hasAnyEnabled(cfg) || !this.chart || !this.view.bars?.length) return;

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const bounds = this._visibleBounds(mediaSize);
      if (!bounds) return;
      const inReplay = !!this.view.replay;
      const rs = inReplay ? this.getReplayState() : null;
      const panelW = cfg.sideBars ? this._panelWidth(mediaSize) : 0;
      const plotW = Math.max(64, mediaSize.width - panelW);
      const book = inReplay ? rs?.latestBook : this.feed.latestBook;
      const cols = inReplay ? (rs?.columns || []) : this.feed.columns;
      const anchor = inReplay
        ? { skewed: false, shiftSec: 0, lastUtc: 0 }
        : computeLiveTimeAnchor(cols, this.view.bars, this.view.tf?.sec || 60, this.view.meta?.tzOffset || 0);

      // 0) Crisp Bid/Ask BBO Step Line + faint spread corridor
      if (cfg.liquidity && book) {
        this._drawBboStepLine(ctx, plotW, bounds, cols, book, inReplay, anchor);
      }

      // 1) Top resting liquidity wall guide lines (Bookmap key wall callouts)
      if (cfg.liquidity && cfg.walls !== false && book) {
        this._drawTopWalls(ctx, mediaSize, plotW, bounds, book);
      }

      // 2) Split 3D Buy/Sell Trade Bubbles (clamped against future whitespace!)
      const trades = inReplay ? (rs?.trades || []) : this.feed.trades;
      if (cfg.bubbles && trades.length) {
        this._drawTradeBubbles(ctx, mediaSize, plotW, bounds, trades, inReplay ? rs?.barDelta : this.feed.barDelta, anchor, inReplay);
      }

      // 3) Live Forced Liquidation Prints
      if (cfg.liquidation && !inReplay && this.feed.liqPrints.length) {
        this._drawLiqPrints(ctx, mediaSize, plotW, bounds, anchor);
      }

      // 4) Per-Candle Net Delta Strip
      const deltaMap = inReplay ? rs?.barDelta : this.feed.barDelta;
      if (cfg.delta && deltaMap?.size) {
        const label = inReplay ? (rs?.usesRealDelta ? 'DELTA · REAL' : rs?.mixedDelta ? 'DELTA · MIXED' : 'DELTA · EST') : 'DELTA';
        this._drawDeltaStrip(ctx, mediaSize, plotW, deltaMap, label);
      }

      // 5) Right-Edge Depth Mountain (isolated backing plate so labels stay ultra legible!)
      if (cfg.sideBars) {
        const liq = inReplay ? rs?.liqData : this.feed.liqData;
        if (cfg.liquidity && book) {
          this._drawSideDepthHistogram(ctx, mediaSize, bounds, book, inReplay, panelW);
        } else if (cfg.liquidation && liq?.bins?.length) {
          this._drawSideLiqHistogram(ctx, mediaSize, bounds, liq, panelW);
        }
      }

      // 6) Compact Color Scale & Feed Alignment Legend
      if (cfg.legend !== false && this._lastLegend && (cfg.liquidity || cfg.liquidation)) {
        this._drawColorLegend(ctx, mediaSize, cfg.delta ? 62 : 12);
      }

      // 7) Crosshair Resting-Volume Tooltip
      if (cfg.liquidity && book && this.chart.crosshair?.point) {
        this._drawCrosshairTooltip(ctx, mediaSize, plotW, cols, book, inReplay);
      }
    });
  }

  _drawBboStepLine(ctx, plotW, bounds, cols, latest, isReplay, anchor) {
    const ts = this.chart.timeScale();
    const bars = this.view.bars;
    if (!bars.length || !latest) return;
    const tfSec = Math.max(1, this.view.tf?.sec || 60);
    const lastIdx = bars.length - 1;
    const lastUtc = anchor?.lastUtc ?? (bars[lastIdx].utcTime ?? (bars[lastIdx].time - (this.view.meta?.tzOffset || 0)));

    const pts = [];
    for (let i = Math.max(0, cols.length - 200); i < cols.length; i++) {
      const col = cols[i];
      if (!col.bids.size || !col.asks.size) continue;
      const bid = colBestBid(col);
      const ask = colBestAsk(col);
      if (bid == null || ask == null) continue;
      const index = isReplay
        ? col.barIdx
        : lastIdx - 0.5 + (col.t + (anchor?.shiftSec || 0) - lastUtc) / tfSec;
      const x = ts.logicalToCoordinate(index);
      if (x == null || x < -10 || x > plotW + 10) continue;
      pts.push({ x, bid, ask });
    }
    if (!pts.length) {
      // At least show live BBO lines from the last candle edge across to depth mountain
      const bid = latest.bids[0]?.p;
      const ask = latest.asks[0]?.p;
      const lx = Math.max(0, Math.min(plotW - 12, ts.logicalToCoordinate(lastIdx) ?? plotW * 0.7));
      if (bid != null && ask != null) pts.push({ x: lx, bid, ask });
    }
    if (!pts.length) return;

    const latestBid = latest.bids[0]?.p ?? pts[pts.length - 1].bid;
    const latestAsk = latest.asks[0]?.p ?? pts[pts.length - 1].ask;
    const by = bounds.yAt(latestBid);
    const ay = bounds.yAt(latestAsk);

    ctx.save();
    // Subtle translucent spread corridor from live edge right to the depth profile
    if (by != null && ay != null && plotW > pts[pts.length - 1].x) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.045)';
      ctx.fillRect(pts[pts.length - 1].x, Math.min(ay, by), plotW - pts[pts.length - 1].x, Math.max(1, Math.abs(by - ay)));
    }

    const strokeStep = (key, endPrice, color) => {
      ctx.beginPath();
      let started = false;
      let prevY = null;
      for (let i = 0; i < pts.length; i++) {
        const y = bounds.yAt(pts[i][key]);
        if (y == null) continue;
        if (!started) { ctx.moveTo(pts[i].x, y); started = true; }
        else { ctx.lineTo(pts[i].x, prevY ?? y); ctx.lineTo(pts[i].x, y); }
        prevY = y;
      }
      const endY = bounds.yAt(endPrice);
      if (started && endY != null && pts[pts.length - 1].x < plotW) {
        ctx.lineTo(pts[pts.length - 1].x, endY);
        ctx.lineTo(plotW, endY);
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.25;
      ctx.stroke();
    };

    strokeStep('ask', latestAsk, 'rgba(244, 63, 94, 0.85)');
    strokeStep('bid', latestBid, 'rgba(16, 185, 129, 0.88)');
    ctx.restore();
  }

  _drawTopWalls(ctx, mediaSize, plotW, bounds, book) {
    const midY = bounds.yAt(book.mid);
    const walls = [];
    for (const r of (book.askWalls || []).slice(0, 2)) {
      if (r.p >= bounds.lo && r.p <= bounds.hi && r.usd > 0) walls.push({ ...r, side: 'ask' });
    }
    for (const r of (book.bidWalls || []).slice(0, 2)) {
      if (r.p >= bounds.lo && r.p <= bounds.hi && r.usd > 0) walls.push({ ...r, side: 'bid' });
    }
    if (!walls.length) return;

    const lineStart = Math.max(0, plotW - Math.min(260, Math.round(plotW * 0.32)));
    const usedY = midY != null ? [midY] : [];
    ctx.save();
    ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (const w of walls.sort((a, b) => b.usd - a.usd)) {
      const y = bounds.yAt(w.p);
      if (y == null || y < 12 || y > mediaSize.height - 14) continue;
      if (usedY.some((uy) => Math.abs(uy - y) < 18)) continue;
      usedY.push(y);

      const isAsk = w.side === 'ask';
      ctx.strokeStyle = isAsk ? 'rgba(251, 113, 133, 0.42)' : 'rgba(52, 211, 153, 0.44)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(lineStart, Math.round(y) + 0.5);
      ctx.lineTo(plotW, Math.round(y) + 0.5);
      ctx.stroke();
      ctx.setLineDash([]);

      const tag = `${isAsk ? 'ASK' : 'BID'} ${fmtUsdCompact(w.usd)}`;
      const tw = ctx.measureText(tag).width + 10;
      const bx = plotW - tw - 6;
      const by = y - 8;
      ctx.fillStyle = isAsk ? 'rgba(127, 29, 29, 0.78)' : 'rgba(6, 78, 59, 0.78)';
      ctx.fillRect(bx, by, tw, 16);
      ctx.fillStyle = isAsk ? '#FECDD3' : '#A7F3D0';
      ctx.fillText(tag, plotW - 11, y + 0.5);
    }
    ctx.restore();
  }

  _drawSideDepthHistogram(ctx, mediaSize, bounds, book, isReplay, panelW) {
    if (!book) return;
    const xRight = mediaSize.width;
    const xLeft = xRight - panelW;
    const step = book.step;
    const midY = bounds.yAt(book.mid);
    if (midY == null) return;
    const H = Math.max(1, Math.round(mediaSize.height));

    // Clean translucent matte backdrop plate isolates depth mountain from SMC OB/FVG text!
    ctx.save();
    ctx.fillStyle = 'rgba(7, 9, 14, 0.62)';
    ctx.fillRect(xLeft, 0, panelW, H);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(xLeft) + 0.5, 0);
    ctx.lineTo(Math.round(xLeft) + 0.5, H);
    ctx.stroke();

    const gridPx = 2;
    const nRows = Math.ceil(H / gridPx) + 1;
    const askArr = new Float32Array(nRows);
    const bidArr = new Float32Array(nRows);
    const askRaw = new Float32Array(nRows);
    const bidRaw = new Float32Array(nRows);
    const visVals = [];
    const binSigma = 2.6;

    const splatSide = (rows, outArr, rawArr, aboveMid) => {
      for (let idx = 0; idx < rows.length; idx++) {
        const r = rows[idx];
        if (r.p + step < bounds.lo || r.p - step > bounds.hi || !(r.usd > 0)) continue;
        const y = bounds.yAt(r.p);
        if (y == null) continue;
        if (aboveMid && y >= midY) continue;
        if (!aboveMid && y <= midY) continue;
        visVals.push(r.usd);
        const cy = y / gridPx;
        const ri = Math.max(0, Math.min(nRows - 1, Math.round(cy)));
        if (r.usd > rawArr[ri]) rawArr[ri] = r.usd;
        const lo = Math.max(0, Math.floor(cy - binSigma * 2.2));
        const hi = Math.min(nRows - 1, Math.ceil(cy + binSigma * 2.2));
        for (let i = lo; i <= hi; i++) {
          const iy = i * gridPx;
          if (aboveMid && iy >= midY) continue;
          if (!aboveMid && iy <= midY) continue;
          const dist = Math.abs(i - cy);
          const val = r.usd * Math.exp(-(dist * dist) / (2 * binSigma * binSigma * 0.42));
          if (val > outArr[i]) outArr[i] = val;
        }
      }
    };
    splatSide(book.asks, askArr, askRaw, true);
    splatSide(book.bids, bidArr, bidRaw, false);

    if (!visVals.length) { ctx.restore(); return; }
    // Percentile cap so one $11.6M spike doesn't flatten every $1M-$3M wall into slivers!
    visVals.sort((a, b) => a - b);
    const p97 = Math.max(1, quantile(visVals, 0.97));
    const maxCap = Math.max(p97, visVals[visVals.length - 1] * 0.72);

    const smoothOnce = (arr) => {
      const out = new Float32Array(arr.length);
      for (let i = 0; i < arr.length; i++) {
        const l = i > 0 ? arr[i - 1] : arr[i];
        const r = i + 1 < arr.length ? arr[i + 1] : arr[i];
        out[i] = l * 0.18 + arr[i] * 0.64 + r * 0.18;
      }
      return out;
    };
    const sAsks = smoothOnce(askArr);
    const sBids = smoothOnce(bidArr);

    const widthOf = (v) => {
      if (!(v > 0)) return 0;
      const ratio = Math.min(1, v / maxCap);
      return Math.max(1.5, Math.pow(ratio, 0.68) * (panelW - 6));
    };

    const paintMountain = (arr, fillColor, edgeColor, isAsk) => {
      const yStart = isAsk ? 0 : Math.max(0, midY);
      const yEnd = isAsk ? Math.min(H, midY) : H;
      if (yEnd <= yStart + 2) return;
      const pts = [];
      for (let i = 0; i < nRows; i++) {
        const y = i * gridPx;
        if (y < yStart || y > yEnd) continue;
        const distMid = Math.abs(y - midY);
        const taper = distMid < 8 ? distMid / 8 : 1;
        pts.push({ x: xRight - widthOf(arr[i]) * taper, y });
      }
      if (pts.length < 2) return;

      ctx.beginPath();
      if (isAsk) {
        ctx.moveTo(xRight, pts[0].y);
        for (let i = 0; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.lineTo(xRight, midY);
      } else {
        ctx.moveTo(xRight, midY);
        for (let i = 0; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.lineTo(xRight, pts[pts.length - 1].y);
      }
      ctx.closePath();
      ctx.fillStyle = fillColor;
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.strokeStyle = edgeColor;
      ctx.lineWidth = 1.0;
      ctx.stroke();
    };

    paintMountain(sAsks, 'rgba(239, 68, 92, 0.86)', 'rgba(255, 160, 175, 0.45)', true);
    paintMountain(sBids, 'rgba(16, 185, 129, 0.86)', 'rgba(110, 231, 183, 0.45)', false);

    // Midline notch hairline
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(xLeft, Math.round(midY) + 0.5);
    ctx.lineTo(xRight, Math.round(midY) + 0.5);
    ctx.stroke();
    ctx.setLineDash([]);

    // Non-overlapping peak labels avoiding live price badge
    const labelYs = [midY];
    const minSpacing = mediaSize.width < 520 ? 34 : 38;
    ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';

    const drawLabels = (rawArr, smoothArr, isAsk) => {
      const candidates = [];
      for (let i = 2; i < nRows - 2; i++) {
        const y = i * gridPx;
        if (y < 16 || y > H - 18) continue;
        if (isAsk && y > midY - 18) continue;
        if (!isAsk && y < midY + 18) continue;
        const v = smoothArr[i];
        if (v < maxCap * 0.08) continue;
        if (v >= smoothArr[i - 1] && v >= smoothArr[i + 1]) {
          let rawMax = 0;
          for (let k = Math.max(0, i - 4); k <= Math.min(nRows - 1, i + 4); k++) {
            if (rawArr[k] > rawMax) rawMax = rawArr[k];
          }
          if (rawMax > 0) candidates.push({ y, val: rawMax, score: v });
        }
      }
      candidates.sort((a, b) => b.score - a.score);
      for (const c of candidates) {
        if (labelYs.some((ly) => Math.abs(ly - c.y) < minSpacing)) continue;
        labelYs.push(c.y);
        const txt = isReplay ? `~${fmtUsdCompact(c.val)}` : fmtUsdCompact(c.val);
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
        ctx.lineWidth = 2.6;
        ctx.strokeText(txt, xRight - 5, c.y);
        ctx.fillStyle = c.score >= maxCap * 0.35 ? 'rgba(255, 255, 255, 0.98)' : 'rgba(226, 232, 240, 0.88)';
        ctx.fillText(txt, xRight - 5, c.y);
      }
    };
    drawLabels(askRaw, sAsks, true);
    drawLabels(bidRaw, sBids, false);
    ctx.restore();
  }

  _drawSideLiqHistogram(ctx, mediaSize, bounds, liqOverride, panelW) {
    const liq = liqOverride || this.feed.liqData;
    const xRight = mediaSize.width - 1;
    const vis = liq.bins.filter((b) => b.p >= bounds.lo && b.p <= bounds.hi);
    if (!vis.length) return;
    const step = liq.bins.length > 1 ? Math.abs(liq.bins[1].p - liq.bins[0].p) : bounds.span / 60;
    const vals = vis.map((b) => b.totalUsd).sort((a, b) => a - b);
    const maxV = Math.max(1, quantile(vals, 0.97));

    ctx.save();
    ctx.fillStyle = 'rgba(7, 9, 14, 0.56)';
    ctx.fillRect(xRight - panelW, 0, panelW, mediaSize.height);
    for (const b of vis) {
      const y1 = bounds.yAt(b.p + step * 0.42);
      const y2 = bounds.yAt(b.p - step * 0.42);
      if (y1 == null || y2 == null) continue;
      const bw = Math.max(1.5, Math.min(1, b.totalUsd / maxV) * (panelW - 8));
      ctx.fillStyle = b.longUsd >= b.shortUsd ? 'rgba(56, 224, 212, 0.82)' : 'rgba(250, 204, 21, 0.86)';
      ctx.fillRect(xRight - bw, Math.min(y1, y2), bw, Math.max(1.5, Math.abs(y2 - y1) - 0.5));
    }
    ctx.restore();
  }

  // Clean split green/red volume spheres with realistic baseline scaling (no giant $120K orbs!)
  _drawTradeBubbles(ctx, mediaSize, plotW, bounds, trades, deltaMap, anchor, isReplay) {
    if (!trades.length) return;
    const ts = this.chart.timeScale();
    const bars = this.view.bars;
    const tfSec = Math.max(1, this.view.tf?.sec || 60);
    const lastIdx = bars.length - 1;
    const lastUtc = anchor?.lastUtc ?? (bars[lastIdx].utcTime ?? (bars[lastIdx].time - (this.view.meta?.tzOffset || 0)));
    const shift = anchor?.shiftSec || 0;

    const buckets = new Map();
    for (const tr of trades) {
      if (tr.chartPrice < bounds.lo || tr.chartPrice > bounds.hi) continue;
      const adjT = isReplay ? tr.t : tr.t + shift;
      const bKey = Math.floor(adjT / tfSec) * tfSec;
      const rawKey = Math.floor(tr.t / tfSec) * tfSec;
      let g = buckets.get(bKey);
      if (!g) {
        g = { bKey, rawKey, buyUsd: 0, sellUsd: 0, totalUsd: 0, priceSum: 0 };
        buckets.set(bKey, g);
      }
      if (tr.isBuy) g.buyUsd += tr.usd;
      else g.sellUsd += tr.usd;
      g.totalUsd += tr.usd;
      g.priceSum += tr.chartPrice * tr.usd;
    }

    const clusters = [...buckets.values()].filter((g) => g.totalUsd > 0);
    if (!clusters.length) return;

    for (const g of clusters) {
      const d = deltaMap?.get(g.rawKey);
      if (d && d.buyVol + d.sellVol > 0) g.buyRatio = Math.max(0, Math.min(1, d.buyVol / (d.buyVol + d.sellVol)));
      else g.buyRatio = g.buyUsd / g.totalUsd;
    }

    const refSizes = isReplay
      ? clusters.map((g) => g.totalUsd)
      : [...(this.feed.tradeWindow || []), ...clusters.map((g) => g.totalUsd)];
    const minShow = clusters.length >= 6 ? quantile(clusters.map((g) => g.totalUsd).sort((a, b) => a - b), 0.3) : 0;

    ctx.save();
    ctx.font = '700 8px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    clusters.sort((a, b) => a.totalUsd - b.totalUsd);
    for (const g of clusters) {
      if (g.totalUsd < minShow) continue;
      // Compute logical index directly — never snap onto future-times whitespace!
      const idx = lastIdx - 0.5 + (g.bKey - lastUtc) / tfSec;
      const clampedIdx = !isReplay && anchor?.skewed ? Math.min(lastIdx, idx) : idx;
      const x = ts.logicalToCoordinate(clampedIdx);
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

      // Crimson sell bottom
      ctx.fillStyle = 'rgba(225, 48, 72, 0.86)';
      ctx.fillRect(x - r, y - r, r * 2, r * 2);

      // Emerald buy top
      if (g.buyRatio > 0.01) {
        ctx.fillStyle = 'rgba(16, 185, 129, 0.88)';
        ctx.fillRect(x - r, y - r, r * 2, Math.max(0, splitY - (y - r)));
      }

      if (g.buyRatio > 0.06 && g.buyRatio < 0.94) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(x - r, splitY);
        ctx.lineTo(x + r, splitY);
        ctx.stroke();
      }

      // Subtle glossy spherical highlight (crisp, not neon-radioactive!)
      const light = ctx.createRadialGradient(x - r * 0.32, y - r * 0.35, r * 0.06, x, y, r);
      light.addColorStop(0, 'rgba(255, 255, 255, 0.34)');
      light.addColorStop(0.45, 'rgba(255, 255, 255, 0.04)');
      light.addColorStop(1, 'rgba(0, 0, 0, 0.32)');
      ctx.fillStyle = light;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
      ctx.restore();

      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.34)';
      ctx.lineWidth = 0.9;
      ctx.stroke();

      if (r >= 12.5) {
        const txt = fmtUsdCompact(g.totalUsd);
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';
        ctx.lineWidth = 2;
        ctx.strokeText(txt, x, y + 0.5);
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(txt, x, y + 0.5);
      }
    }
    ctx.restore();
  }

  _drawLiqPrints(ctx, mediaSize, plotW, bounds, anchor) {
    const ts = this.chart.timeScale();
    const bars = this.view.bars;
    const tfSec = Math.max(1, this.view.tf?.sec || 60);
    const lastIdx = bars.length - 1;
    const lastUtc = anchor?.lastUtc ?? (bars[lastIdx].utcTime ?? (bars[lastIdx].time - (this.view.meta?.tzOffset || 0)));
    const shift = anchor?.shiftSec || 0;
    for (const lp of this.feed.liqPrints) {
      if (lp.chartPrice < bounds.lo || lp.chartPrice > bounds.hi) continue;
      const idx = lastIdx - 0.5 + ((lp.t + shift) - lastUtc) / tfSec;
      const x = ts.logicalToCoordinate(anchor?.skewed ? Math.min(lastIdx, idx) : idx);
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

  _drawDeltaStrip(ctx, mediaSize, plotW, deltaOverride = null, labelText = 'DELTA') {
    const deltaMap = deltaOverride || this.feed.barDelta;
    const ts = this.chart.timeScale();
    const bars = this.view.bars;
    const range = ts.getVisibleLogicalRange();
    if (!range) return;
    const from = Math.max(0, Math.floor(range.from));
    const to = Math.min(bars.length - 1, Math.ceil(range.to));
    const tfSec = Math.max(1, this.view.tf?.sec || 60);

    let maxAbs = 0;
    const items = [];
    for (let i = from; i <= to; i++) {
      const b = bars[i];
      const utcT = Number.isFinite(b.utcTime) ? b.utcTime : b.time - (this.view.meta?.tzOffset || 0);
      const bucket = Math.floor(utcT / tfSec) * tfSec;
      const d = deltaMap.get(utcT) || deltaMap.get(bucket);
      if (!d) continue;
      const x = ts.logicalToCoordinate(i);
      if (x == null || x < -20 || x > plotW + 20) continue;
      maxAbs = Math.max(maxAbs, Math.abs(d.delta));
      items.push({ x, delta: d.delta, abs: Math.abs(d.delta) });
    }
    if (!items.length || !(maxAbs > 0)) return;

    const stripH = 42;
    const yBase = mediaSize.height - 2;
    const barW = Math.max(2, Math.min(24, (plotW / Math.max(1, to - from + 1)) * 0.62));

    ctx.save();
    ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';

    for (const it of items) {
      const bh = Math.max(2, (it.abs / maxAbs) * stripH);
      ctx.fillStyle = it.delta >= 0 ? 'rgba(16, 185, 129, 0.85)' : 'rgba(244, 63, 94, 0.85)';
      ctx.fillRect(it.x - barW / 2, yBase - bh, barW, bh);
    }

    const placedX = [];
    const peaks = items
      .filter((it, i) => {
        const p = i > 0 ? items[i - 1].abs : 0;
        const n = i < items.length - 1 ? items[i + 1].abs : 0;
        return it.abs >= p && it.abs >= n && it.abs >= maxAbs * 0.28;
      })
      .sort((a, b) => b.abs - a.abs);

    for (const pk of peaks) {
      if (placedX.length >= 6) break;
      if (pk.x < 28 || pk.x > plotW - 28) continue;
      if (placedX.some((px) => Math.abs(px - pk.x) < 56)) continue;
      placedX.push(pk.x);
      const bh = Math.max(2, (pk.abs / maxAbs) * stripH);
      ctx.fillStyle = pk.delta >= 0 ? '#6EE7B7' : '#FDA4AF';
      ctx.fillText(fmtDeltaVol(pk.delta), pk.x, yBase - bh - 3);
    }

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = 'rgba(203, 213, 225, 0.78)';
    ctx.fillText(labelText, 8, mediaSize.height - stripH - 14);
    ctx.restore();
  }

  _drawColorLegend(ctx, mediaSize, bottomOffset = 12) {
    const leg = this._lastLegend;
    if (!leg) return;
    const x = 8;
    const boxH = leg.skewed ? 36 : 22;
    const y = mediaSize.height - bottomOffset - boxH;
    if (y < 40) return;

    const lut = HEAT_PALETTES[leg.palette] || HEAT_PALETTES.thermal;
    const gradW = 68;
    const labelTxt = `${fmtUsdCompact(leg.lo)} → ${fmtUsdCompact(leg.hi)} · ${leg.venues}${leg.backdrop ? ' · EST BG' : ''}`;
    ctx.save();
    ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    const textW = ctx.measureText(labelTxt).width;
    const skewTxt = leg.skewed ? `LIVE BOOK · CHART DELAYED ${fmtSkew(leg.skewSec)}` : '';
    const skewW = skewTxt ? ctx.measureText(skewTxt).width : 0;
    const boxW = Math.min(mediaSize.width - 140, Math.max(gradW + textW + 22, skewW + 16));

    ctx.fillStyle = 'rgba(8, 10, 16, 0.76)';
    ctx.strokeStyle = leg.skewed ? 'rgba(245, 158, 11, 0.42)' : 'rgba(255, 255, 255, 0.12)';
    ctx.lineWidth = 1;
    if (typeof ctx.roundRect === 'function') {
      ctx.beginPath();
      ctx.roundRect(x, y, boxW, boxH, 5);
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.fillRect(x, y, boxW, boxH);
      ctx.strokeRect(x, y, boxW, boxH);
    }

    const grad = ctx.createLinearGradient(x + 6, 0, x + 6 + gradW, 0);
    for (let i = 0; i <= 5; i++) {
      const idx = Math.round((i / 5) * 255) * 3;
      grad.addColorStop(i / 5, `rgb(${lut[idx]},${lut[idx + 1]},${lut[idx + 2]})`);
    }
    ctx.fillStyle = grad;
    ctx.fillRect(x + 6, y + 7, gradW, 8);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#E2E8F0';
    ctx.fillText(labelTxt, x + 6 + gradW + 7, y + 11);

    if (leg.skewed) {
      ctx.fillStyle = '#FBBF24';
      ctx.fillText(skewTxt, x + 7, y + 26);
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
      // If hovering inside the live right-edge projection bridge, show live resting book!
      if (!sample && latest && logical >= bars.length - 1.5) {
        sample = {
          step: latest.step,
          bids: latest.bids.map((r) => [r.p, r.usd]),
          asks: latest.asks.map((r) => [r.p, r.usd]),
        };
      }
    }
    if (!sample) return;

    const sampleBids = Array.isArray(sample.bids) ? sample.bids.map(([p, usd]) => ({ p, usd })) : [...sample.bids].map(([p, usd]) => ({ p, usd }));
    const sampleAsks = Array.isArray(sample.asks) ? sample.asks.map(([p, usd]) => ({ p, usd })) : [...sample.asks].map(([p, usd]) => ({ p, usd }));
    const step = sample.step || latest.step || 1;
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
    let timeTxt = '';
    if (Number.isFinite(cross.time)) {
      const dt = new Date(cross.time * 1000);
      const pad = (n) => String(n).padStart(2, '0');
      timeTxt = `${pad(dt.getUTCHours())}:${pad(dt.getUTCMinutes())}:${pad(dt.getUTCSeconds())}`;
    }
    const volTxt = hit ? `Vol: ${isReplay ? '~' : ''}${fmtUsdCompact(hit.usd)} ${hit.side}` : 'Vol: —';

    ctx.save();
    const boxW = 124;
    const boxH = timeTxt ? 50 : 36;
    const bx = cx + 14 + boxW > plotW ? Math.max(4, cx - boxW - 14) : cx + 14;
    const by = cy + 14 + boxH > mediaSize.height ? Math.max(4, cy - boxH - 14) : cy + 14;

    ctx.fillStyle = 'rgba(10, 14, 24, 0.92)';
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
    ctx.lineWidth = 1;
    if (typeof ctx.roundRect === 'function') {
      ctx.beginPath();
      ctx.roundRect(bx, by, boxW, boxH, 6);
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.fillRect(bx, by, boxW, boxH);
      ctx.strokeRect(bx, by, boxW, boxH);
    }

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
