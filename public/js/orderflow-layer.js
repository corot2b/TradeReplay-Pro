// Dual-ZOrder Lightweight Charts Primitive for:
//   1) Liquidity Heatmap (Bookmap-style resting order-book depth bands + right-edge Bid/Ask histogram)
//   2) Liquidation Heatmap (OI + leverage cluster magnetic zones + right-edge liquidation profile)
//   3) Order Flow Big Trade Bubbles (glowing buy/sell aggressive volume spheres)
//   4) Candle Delta / Footprint Strip (real taker buy/sell net delta per candle)
//   5) Structural Stop-Hunt Zones (EQH/EQL stop pools, FVGs, volume nodes — zero-lookahead for replay)
//   6) Forced Liquidation Print Markers (real live !forceOrder@arr prints)

import { computeStructuralLiquidity } from './orderflow-feed.js';

// Precomputed 256-entry RGB LUTs for crisp, zero-allocation heatmap band painting.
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
  // Bookmap-style true thermal luminance ramp:
  // deep midnight navy -> steel blue -> electric cyan -> ice-white -> gold -> blazing orange -> crimson
  thermal: buildLut([
    [0.00, 4,    9,  20],
    [0.18, 6,   36,  72],
    [0.36, 12,  92, 150],
    [0.54, 38, 178, 224],
    [0.70, 202, 240, 255],
    [0.80, 255, 224,  72],
    [0.91, 255, 118,  20],
    [1.00, 204,  18,  18],
  ]),
  // Obsidian violet -> plum -> magenta -> gold
  plasma: buildLut([
    [0.00, 20,   8,  38],
    [0.25, 72,  26, 118],
    [0.52, 166, 46, 146],
    [0.78, 240, 146, 62],
    [1.00, 255, 242, 138],
  ]),
  // High-contrast arctic: navy -> cyan -> warm amber-white
  arctic: buildLut([
    [0.00, 10,  20,  46],
    [0.28, 18,  88, 152],
    [0.58, 36, 200, 224],
    [0.82, 180, 248, 255],
    [1.00, 255, 214,  88],
  ]),
  // Liquidation CoinGlass-style magnetic palette: deep indigo -> cyan -> bright gold
  liquidation: buildLut([
    [0.00, 38,  16,  72],
    [0.30, 56,  64, 164],
    [0.60, 28, 188, 196],
    [0.84, 192, 240, 74],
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

function quantile(sorted, q) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * q)))];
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
    return { lo: Math.min(top, bot), hi: Math.max(top, bot) };
  }

  _getStructural() {
    const bars = this.view.bars || [];
    const last = bars.at(-1);
    const key = `${this.view.state.symbol}|${bars.length}|${last?.time}|${last?.close}|${last?.high}|${last?.low}`;
    if (this._structCache.key === key && this._structCache.data) return this._structCache.data;
    const data = computeStructuralLiquidity(bars, { lookback: 260 });
    this._structCache = { key, data };
    return data;
  }

  // =========================================================================
  // BOTTOM LAYER: Liquidity Heatmap, Liquidation Heatmap, Structural Zones
  // =========================================================================
  drawBackdrop(target) {
    const cfg = this.getCfg();
    if (!cfg || !this._hasAnyEnabled(cfg) || !this.chart || !this.view.bars?.length) return;

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const bounds = this._visibleBounds(mediaSize);
      if (!bounds) return;
      const inReplay = !!this.view.replay;
      const rs = inReplay ? this.getReplayState() : null;
      // Full edge-to-edge heatmap — never cut off at the side depth mountain.
      const plotW = mediaSize.width;

      // 1) Liquidity Heatmap (Bookmap resting depth walls behind candles)
      if (cfg.liquidity) {
        if (inReplay && rs?.columns?.length) {
          this._drawReplayLiquidityHeatmap(ctx, mediaSize, plotW, bounds, cfg, rs);
        } else if (!inReplay && this.feed.latestBook && this.feed.status === 'live') {
          this._drawLiveLiquidityHeatmap(ctx, mediaSize, plotW, bounds, cfg);
        } else {
          this._drawStructuralVolHeatmap(ctx, mediaSize, plotW, bounds, cfg);
        }
      }

      // 2) Liquidation Heatmap (CoinGlass-style OI + leverage clusters)
      const liqData = inReplay ? rs?.liqData : this.feed.liqData;
      if (cfg.liquidation && liqData?.bins?.length) {
        this._drawLiquidationHeatmap(ctx, mediaSize, plotW, bounds, cfg, liqData);
      } else if (cfg.liquidation) {
        this._drawStructuralStopGlow(ctx, mediaSize, plotW, bounds, cfg);
      }

      // 3) Structural Liquidity / Stop-Hunt Zones (EQH/EQL + FVGs)
      if (cfg.zones) {
        this._drawStructuralZones(ctx, mediaSize, plotW, bounds, cfg);
      }
    });
  }

  // Smooth continuous Bookmap-style thermal raster with soft vertical Gaussian bloom.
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
        w = 1.0 - (dist / Math.max(0.75, coreR + 0.5)) * 0.14;
      } else {
        const u = (dist - coreR) * invGlow;
        // Soft Gaussian-like vertical falloff so heavy walls emit luminous Bookmap bloom
        w = Math.exp(-u * u * 3.1) * 0.72;
      }
      const val = intensity * w;
      if (val > energy[y]) energy[y] = val;
    }
  }

  _paintHeatColumns(ctx, mediaSize, plotW, bounds, cfg, slices, normOf, step) {
    const rh = Math.max(64, Math.min(540, Math.round(mediaSize.height)));
    const rw = Math.max(64, Math.min(520, Math.round(plotW * 0.72)));
    const palette = cfg.palette || 'thermal';
    const lut = HEAT_PALETTES[palette] || HEAT_PALETTES.thermal;
    const baseOpacity = Math.max(0.18, Math.min(0.96, (cfg.opacity ?? 74) / 100));
    const scaleY = rh / Math.max(1, mediaSize.height);
    const scaleX = rw / Math.max(1, plotW);

    // Estimate vertical pixel thickness of one price bin
    const yA = this._priceCoord(bounds.lo + step);
    const yB = this._priceCoord(bounds.lo);
    const binPx = (yA != null && yB != null ? Math.abs(yB - yA) : 6) * scaleY;
    const coreR = Math.max(0.85, Math.min(5.5, binPx * 0.34));
    const glowR = Math.max(2.6, Math.min(18, binPx * 1.45 + 1.8));

    const surf = this._ensureHeatSurface(rw, rh);
    if (!surf) {
      // Headless fallback without DOM canvas
      for (const sl of slices) {
        const paint = (entries) => {
          for (const [p, usd] of entries) {
            if (p + step < bounds.lo || p - step > bounds.hi) continue;
            const n = normOf(usd);
            if (n < 0.04) continue;
            const y1 = this._priceCoord(p + step * 0.52);
            const y2 = this._priceCoord(p - step * 0.52);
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
    // Clear raster cleanly (transparent floor preserves candles & background)
    data.fill(0);

    const ordered = slices.slice().sort((a, b) => a.x0 - b.x0);
    let cursorX = 0;

    for (let si = 0; si < ordered.length; si++) {
      const sl = ordered[si];
      const ix0 = Math.max(cursorX, Math.floor(sl.x0 * scaleX));
      const ix1 = si === ordered.length - 1
        ? Math.min(rw, Math.ceil(sl.x1 * scaleX))
        : Math.min(rw, Math.max(ix0, Math.round(sl.x1 * scaleX)));
      if (ix1 <= ix0) continue;
      cursorX = ix1;

      energy.fill(0);
      const accum = (entries) => {
        for (const [p, usd] of entries) {
          if (p + step * 2 < bounds.lo || p - step * 2 > bounds.hi) continue;
          const n = normOf(usd);
          if (n < 0.035) continue;
          const yMedia = this._priceCoord(p);
          if (yMedia == null) continue;
          this._stampRowEnergy(energy, rh, yMedia * scaleY, coreR, glowR, n);
        }
      };
      accum(sl.bids);
      accum(sl.asks);

      const alphaMul = baseOpacity * sl.alpha;
      for (let y = 0; y < rh; y++) {
        const e = energy[y];
        if (e < 0.03) continue;
        const clamped = e > 1 ? 1 : e;
        const idxLut = Math.round(clamped * 255) * 3;
        const r = lut[idxLut];
        const g = lut[idxLut + 1];
        const b = lut[idxLut + 2];
        // Luminous contrast curve: light resting depth stays misty translucent, massive walls burn solid
        const a = Math.min(255, Math.round(255 * alphaMul * (0.14 + 0.86 * Math.pow(clamped, 0.72))));
        let p = (y * rw + ix0) * 4;
        for (let x = ix0; x < ix1; x++, p += 4) {
          data[p] = r;
          data[p + 1] = g;
          data[p + 2] = b;
          data[p + 3] = a;
        }
      }
    }

    hctx.putImageData(img, 0, 0);
    ctx.save();
    // Transparent background: draw only luminous heatmap pixels with zero dark wash over the chart.
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas, 0, 0, rw, rh, 0, 0, plotW, mediaSize.height);
    ctx.restore();
  }

  // Merge real L2 exchange depth with far-range pending structural pools, FVGs, volume nodes,
  // liquidation clusters & major round shelves so the map covers the FULL visible chart height
  // (since public Futures depth snapshots cap at 1000 levels near spread).
  _buildFullRangeBook(latest, bounds, step) {
    const mid = latest.mid || ((latest.bids[0]?.p || 0) + (latest.asks[0]?.p || 0)) * 0.5;
    let minRealBid = mid;
    let maxRealAsk = mid;
    const realVals = [];
    for (const r of latest.bids) {
      if (r.p < minRealBid) minRealBid = r.p;
      realVals.push(r.usd);
    }
    for (const r of latest.asks) {
      if (r.p > maxRealAsk) maxRealAsk = r.p;
      realVals.push(r.usd);
    }
    realVals.sort((a, b) => a - b);
    const refWall = realVals.length ? Math.max(1, quantile(realVals, 0.72)) : 1_000_000;

    const extBids = [];
    const extAsks = [];
    const bidMap = new Map();
    const askMap = new Map();
    const inv = 1 / Math.max(1e-9, step);
    const roundBin = (p) => Math.round(p * inv) * step;

    const addExt = (p, usd) => {
      if (!(usd > 0) || !Number.isFinite(p) || p < bounds.lo - step * 2 || p > bounds.hi + step * 2) return;
      const bp = roundBin(p);
      // Only extend OUTSIDE the real live L2 window so real exchange book stays 100% authentic.
      if (bp >= minRealBid && bp <= maxRealAsk) return;
      if (bp < mid) bidMap.set(bp, (bidMap.get(bp) || 0) + usd);
      else if (bp > mid) askMap.set(bp, (askMap.get(bp) || 0) + usd);
    };

    const struct = this._getStructural();
    // 1) Unswept swing highs/lows & EQH/EQL stop pools across full visible history
    for (const pool of struct.pools || []) {
      const w = refWall * Math.min(1.45, 0.65 + (pool.strength || 1) * 0.42);
      addExt(pool.price, w);
      addExt(pool.price + step, w * 0.42);
      addExt(pool.price - step, w * 0.42);
    }
    // 2) Unfilled Fair Value Gaps
    for (const fvg of struct.fvgs || []) {
      addExt((fvg.low + fvg.high) * 0.5, refWall * 0.58);
      addExt(fvg.side === 'bull' ? fvg.low : fvg.high, refWall * 0.48);
    }
    // 3) High-Volume Nodes (past resting demand/supply shelves)
    for (const node of struct.volNodes || []) {
      if (node.weight > 0.14) {
        addExt((node.low + node.high) * 0.5, refWall * (0.28 + node.weight * 0.85));
      }
    }
    // 4) Liquidation clusters across extended range (when available)
    const liq = this.feed.liqData;
    if (liq?.bins?.length && liq.maxUsd > 0) {
      for (const b of liq.bins) {
        const frac = b.totalUsd / liq.maxUsd;
        if (frac > 0.12) addExt(b.p, refWall * (0.22 + frac * 0.92));
      }
    }
    // 5) Institutional psychological round numbers across visible span so extremes never go dead
    const span = Math.max(step * 4, bounds.hi - bounds.lo);
    const rawMaj = span / 9;
    const mag = 10 ** Math.floor(Math.log10(Math.max(rawMaj, 1e-6)));
    const majStep = (rawMaj / mag < 2 ? 1 : rawMaj / mag < 5 ? 2.5 : 5) * mag;
    if (majStep > 0) {
      const firstRound = Math.ceil(bounds.lo / majStep) * majStep;
      for (let rp = firstRound, guard = 0; rp <= bounds.hi && guard < 30; rp += majStep, guard++) {
        addExt(rp, refWall * 0.34);
      }
    }

    for (const [p, usd] of bidMap) extBids.push({ p, usd, ext: true });
    for (const [p, usd] of askMap) extAsks.push({ p, usd, ext: true });
    return {
      bids: [...latest.bids, ...extBids].sort((a, b) => b.p - a.p),
      asks: [...latest.asks, ...extAsks].sort((a, b) => a.p - b.p),
      extBids,
      extAsks,
      minRealBid,
      maxRealAsk,
    };
  }

  _drawLiveLiquidityHeatmap(ctx, mediaSize, plotW, bounds, cfg) {
    const cols = this.feed.columns;
    const latest = this.feed.latestBook;
    if (!latest) return;

    const contrast = Math.max(0.5, Math.min(2.5, (cfg.contrast ?? 125) / 100));
    const step = latest.step;
    const full = this._buildFullRangeBook(latest, bounds, step);

    const vals = [];
    for (const r of full.bids) if (r.p + step >= bounds.lo && r.p - step <= bounds.hi) vals.push(r.usd);
    for (const r of full.asks) if (r.p + step >= bounds.lo && r.p - step <= bounds.hi) vals.push(r.usd);
    if (!vals.length) return;
    vals.sort((a, b) => a - b);
    const floorVal = quantile(vals, Math.max(0.04, 0.18 / contrast));
    const ceilVal = Math.max(floorVal + 1, quantile(vals, 0.96) / Math.max(0.75, contrast * 0.78));

    const normOf = (usd) => {
      if (usd <= floorVal) return 0;
      return Math.max(0, Math.min(1, Math.pow(Math.max(0, (usd - floorVal) / (ceilVal - floorVal)), 0.62)));
    };

    const ts = this.chart.timeScale();
    const bars = this.view.bars;
    const lastIdx = bars.length - 1;
    const lastBarX = ts.logicalToCoordinate(lastIdx);
    const prevBarX = bars.length > 1 ? ts.logicalToCoordinate(lastIdx - 1) : null;
    const barPx = Number.isFinite(lastBarX) && Number.isFinite(prevBarX) && lastBarX > prevBarX
      ? (lastBarX - prevBarX)
      : 8;
    const tfSec = Math.max(1, this.view.tf?.sec || 60);

    // Anchor strictly to the real last candle — NEVER clamp into empty future space (fixes floating/sliding glitch on pan/zoom!)
    const rightAnchor = Number.isFinite(lastBarX) ? Math.min(plotW, lastBarX + barPx * 0.5) : plotW;

    const toEntries = (rows) => rows.map((r) => [r.p, r.usd]);
    const extBidEntries = toEntries(full.extBids);
    const extAskEntries = toEntries(full.extAsks);
    const inv = 1 / Math.max(1e-9, step);
    const snapPrice = (p) => Math.round(p * inv) * step;
    const rebinMap = (map) => {
      const sum = new Map();
      const cnt = new Map();
      for (const [p, u] of map) {
        const bp = snapPrice(p);
        sum.set(bp, (sum.get(bp) || 0) + u);
        cnt.set(bp, (cnt.get(bp) || 0) + 1);
      }
      const out = [];
      for (const [bp, s] of sum) out.push([bp, s / cnt.get(bp)]);
      return out;
    };

    // Map recorded live snapshot columns strictly to real chart timestamps (locked 1:1 with candles!)
    const liveCols = cols.length > 1 ? cols.slice(-Math.min(cols.length, 240)) : [];
    const latestT = liveCols.length ? liveCols[liveCols.length - 1].t : 0;
    const mapped = [];
    if (liveCols.length > 1 && Number.isFinite(lastBarX) && rightAnchor > 2) {
      const pxPerSec = barPx / tfSec;
      for (let i = 0; i < liveCols.length; i++) {
        const c = liveCols[i];
        if (!Number.isFinite(c.t)) continue;
        const x1 = lastBarX + barPx * 0.5 - (latestT - c.t) * pxPerSec;
        const prevT = i > 0 && Number.isFinite(liveCols[i - 1].t) ? liveCols[i - 1].t : c.t - 2;
        const x0 = lastBarX + barPx * 0.5 - (latestT - prevT) * pxPerSec;
        if (x1 <= 0 || x0 >= plotW) continue;
        mapped.push({ x0: Math.max(0, x0), x1: Math.min(rightAnchor, x1), c });
      }
    }

    // Group tiny sub-4px columns cleanly so zoomed-out views never turn into flickering checkerboard pixels
    const histSlices = [];
    if (mapped.length) {
      const spanPx = mapped[mapped.length - 1].x1 - mapped[0].x0;
      const bucketCount = spanPx >= 8 ? Math.max(1, Math.min(mapped.length, Math.floor(spanPx / 4))) : 1;
      if (spanPx >= 8) {
        const gSize = mapped.length / bucketCount;
        for (let bi = 0; bi < bucketCount; bi++) {
          const i0 = Math.floor(bi * gSize);
          const i1 = Math.max(i0 + 1, Math.min(mapped.length, Math.floor((bi + 1) * gSize)));
          const bSum = new Map();
          const bCnt = new Map();
          const aSum = new Map();
          const aCnt = new Map();
          for (let i = i0; i < i1; i++) {
            const col = mapped[i].c;
            for (const [p, u] of rebinMap(col.bids)) { bSum.set(p, (bSum.get(p) || 0) + u); bCnt.set(p, (bCnt.get(p) || 0) + 1); }
            for (const [p, u] of rebinMap(col.asks)) { aSum.set(p, (aSum.get(p) || 0) + u); aCnt.set(p, (aCnt.get(p) || 0) + 1); }
          }
          const bids = extBidEntries.slice();
          for (const [p, s] of bSum) bids.push([p, s / bCnt.get(p)]);
          const asks = extAskEntries.slice();
          for (const [p, s] of aSum) asks.push([p, s / aCnt.get(p)]);
          histSlices.push({
            x0: mapped[i0].x0,
            x1: mapped[i1 - 1].x1,
            alpha: 0.88 + 0.10 * (bi / Math.max(1, bucketCount - 1)),
            bids,
            asks,
          });
        }
      }
    }

    const slices = [];
    const firstHistX = histSlices.length ? histSlices[0].x0 : rightAnchor;
    const latestBids = toEntries(full.bids);
    const latestAsks = toEntries(full.asks);

    // A) Left of recorded live window: steady resting book so lines align unbroken edge-to-edge into the depth mountain
    if (firstHistX > 1) {
      slices.push({
        x0: 0,
        x1: Math.min(plotW, firstHistX),
        alpha: 0.80,
        bids: latestBids,
        asks: latestAsks,
      });
    }

    // B) Real timestamp-locked order-book evolution columns (stay glued to candles when panning/zooming!)
    for (const hs of histSlices) slices.push(hs);

    // C) Live forward projection from the last candle straight into the right-edge Depth Mountain
    const fwdStart = histSlices.length ? histSlices[histSlices.length - 1].x1 : Math.max(0, rightAnchor);
    if (plotW > fwdStart + 1) {
      slices.push({
        x0: Math.max(0, fwdStart),
        x1: plotW,
        alpha: 0.96,
        bids: latestBids,
        asks: latestAsks,
      });
    }

    this._paintHeatColumns(ctx, mediaSize, plotW, bounds, cfg, slices, normOf, step);
  }

  _drawReplayLiquidityHeatmap(ctx, mediaSize, plotW, bounds, cfg, rs) {
    const cols = rs.columns;
    const latest = rs.latestBook;
    if (!cols.length || !latest) return;

    const contrast = Math.max(0.5, Math.min(2.5, (cfg.contrast ?? 125) / 100));
    const step = latest.step;

    const vals = [];
    for (const r of latest.bids) if (r.p + step >= bounds.lo && r.p - step <= bounds.hi) vals.push(r.usd);
    for (const r of latest.asks) if (r.p + step >= bounds.lo && r.p - step <= bounds.hi) vals.push(r.usd);
    if (!vals.length) {
      for (const c of cols.slice(-8)) {
        for (const [p, u] of c.bids) if (p >= bounds.lo && p <= bounds.hi) vals.push(u);
        for (const [p, u] of c.asks) if (p >= bounds.lo && p <= bounds.hi) vals.push(u);
      }
    }
    if (!vals.length) return;
    vals.sort((a, b) => a - b);
    const floorVal = quantile(vals, Math.max(0.04, 0.20 / contrast));
    const ceilVal = Math.max(floorVal + 1, quantile(vals, 0.96) / Math.max(0.75, contrast * 0.78));

    const normOf = (usd) => {
      if (usd <= floorVal) return 0;
      return Math.max(0, Math.min(1, Math.pow(Math.max(0, (usd - floorVal) / (ceilVal - floorVal)), 0.62)));
    };

    const ts = this.chart.timeScale();
    let barPx = 8;
    if (cols.length > 1) {
      const xa = ts.logicalToCoordinate(cols[cols.length - 2].barIdx);
      const xb = ts.logicalToCoordinate(cols[cols.length - 1].barIdx);
      if (xa != null && xb != null && xb > xa) barPx = xb - xa;
    }

    const slices = [];
    let firstX = plotW;
    let lastRightX = 0;
    for (let i = 0; i < cols.length; i++) {
      const c = cols[i];
      const cx = ts.logicalToCoordinate(c.barIdx);
      if (cx == null || cx + barPx < 0 || cx - barPx > plotW) continue;
      const x0 = Math.max(0, cx - barPx * 0.5);
      const x1 = Math.min(plotW, x0 + barPx + 1);
      if (x0 < firstX) firstX = x0;
      if (x1 > lastRightX) lastRightX = x1;
      slices.push({
        x0,
        x1,
        alpha: 0.94,
        bids: [...c.bids.entries()],
        asks: [...c.asks.entries()],
      });
    }

    if (firstX > 2 && cols[0]) {
      slices.unshift({
        x0: 0,
        x1: firstX + 1,
        alpha: 0.64,
        bids: [...cols[0].bids.entries()],
        asks: [...cols[0].asks.entries()],
      });
    }

    if (plotW > lastRightX + 1) {
      slices.push({
        x0: lastRightX,
        x1: plotW,
        alpha: 0.72,
        bids: latest.bids.map((r) => [r.p, r.usd]),
        asks: latest.asks.map((r) => [r.p, r.usd]),
      });
    }

    this._paintHeatColumns(ctx, mediaSize, plotW, bounds, cfg, slices, normOf, step);

    // Subtle causal playhead hairline at current replay bar
    if (plotW > lastRightX + 1) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(Math.round(lastRightX) + 0.5, 0);
      ctx.lineTo(Math.round(lastRightX) + 0.5, mediaSize.height);
      ctx.stroke();
      ctx.restore();
    }
  }

  _drawLiquidationHeatmap(ctx, mediaSize, plotW, bounds, cfg, liqOverride = null) {
    const liq = liqOverride || this.feed.liqData;
    if (!liq || !liq.bins.length || !(liq.maxUsd > 0)) return;
    const opacity = Math.max(0.15, Math.min(0.95, (cfg.opacity ?? 68) / 100));
    const palette = cfg.liquidity ? 'liquidation' : (cfg.palette === 'thermal' ? 'liquidation' : cfg.palette || 'liquidation');
    const alphaMul = cfg.liquidity ? 0.58 : 0.92;

    const vals = liq.bins.filter((b) => b.p >= bounds.lo && b.p <= bounds.hi).map((b) => b.totalUsd).sort((a, b) => a - b);
    if (!vals.length) return;
    const floorVal = quantile(vals, 0.18);
    const ceilVal = Math.max(floorVal + 1, quantile(vals, 0.97));
    const step = liq.bins.length > 1 ? Math.abs(liq.bins[1].p - liq.bins[0].p) : (bounds.hi - bounds.lo) / 60;

    for (const bin of liq.bins) {
      if (bin.p + step < bounds.lo || bin.p - step > bounds.hi) continue;
      const n = Math.max(0, Math.min(1, (bin.totalUsd - floorVal) / (ceilVal - floorVal)));
      if (n < 0.08) continue;
      const y1 = this._priceCoord(bin.p + step * 0.48);
      const y2 = this._priceCoord(bin.p - step * 0.48);
      if (y1 == null || y2 == null) continue;
      const top = Math.min(y1, y2);
      const h = Math.max(1.5, Math.abs(y2 - y1));
      ctx.fillStyle = mapHeatColor(Math.pow(n, 0.78), palette, opacity * alphaMul * (0.16 + 0.84 * n));
      ctx.fillRect(0, top, plotW, h);
    }
  }

  _drawStructuralVolHeatmap(ctx, mediaSize, plotW, bounds, cfg) {
    const struct = this._getStructural();
    const opacity = Math.max(0.15, Math.min(0.85, (cfg.opacity ?? 68) / 100));
    const palette = cfg.palette || 'thermal';
    for (const node of struct.volNodes) {
      if (node.high < bounds.lo || node.low > bounds.hi) continue;
      const y1 = this._priceCoord(node.high);
      const y2 = this._priceCoord(node.low);
      if (y1 == null || y2 == null) continue;
      const n = Math.max(0, Math.min(1, node.weight));
      ctx.fillStyle = mapHeatColor(n, palette, opacity * 0.55 * n);
      ctx.fillRect(0, Math.min(y1, y2), plotW, Math.max(1.5, Math.abs(y2 - y1)));
    }
    this._drawStructuralStopGlow(ctx, mediaSize, plotW, bounds, cfg, 0.45);
  }

  _drawStructuralStopGlow(ctx, mediaSize, plotW, bounds, cfg, mul = 0.85) {
    const struct = this._getStructural();
    const opacity = Math.max(0.15, Math.min(0.85, (cfg.opacity ?? 68) / 100)) * mul;
    for (const p of struct.pools) {
      if (p.price + p.halfBand < bounds.lo || p.price - p.halfBand > bounds.hi) continue;
      const y1 = this._priceCoord(p.price + p.halfBand);
      const y2 = this._priceCoord(p.price - p.halfBand);
      if (y1 == null || y2 == null) continue;
      const top = Math.min(y1, y2);
      const h = Math.max(3, Math.abs(y2 - y1));
      ctx.fillStyle = p.side === 'buy-side'
        ? `rgba(255, 198, 46, ${(opacity * p.strength * 0.72).toFixed(3)})`
        : `rgba(56, 224, 212, ${(opacity * p.strength * 0.72).toFixed(3)})`;
      ctx.fillRect(0, top, plotW, h);
    }
  }

  _drawStructuralZones(ctx, mediaSize, plotW, bounds, cfg) {
    const struct = this._getStructural();
    const ts = this.chart.timeScale();
    const opacity = Math.max(0.2, Math.min(0.95, (cfg.opacity ?? 68) / 100));

    // Unfilled Fair Value Gaps
    for (const fvg of struct.fvgs) {
      if (fvg.high < bounds.lo || fvg.low > bounds.hi) continue;
      const x0 = ts.timeToCoordinate(fvg.startTime);
      const startX = Number.isFinite(x0) ? Math.max(0, x0) : 0;
      const y1 = this._priceCoord(fvg.high);
      const y2 = this._priceCoord(fvg.low);
      if (y1 == null || y2 == null) continue;
      const top = Math.min(y1, y2);
      const h = Math.max(2, Math.abs(y2 - y1));
      ctx.fillStyle = fvg.side === 'bull'
        ? `rgba(16, 185, 129, ${(0.12 * opacity).toFixed(3)})`
        : `rgba(244, 63, 94, ${(0.12 * opacity).toFixed(3)})`;
      ctx.fillRect(startX, top, plotW - startX, h);
      ctx.strokeStyle = fvg.side === 'bull'
        ? `rgba(16, 185, 129, ${(0.35 * opacity).toFixed(3)})`
        : `rgba(244, 63, 94, ${(0.35 * opacity).toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.strokeRect(startX + 0.5, top + 0.5, Math.max(1, plotW - startX - 1), h);
    }

    // Equal High / Low Stop Pools
    ctx.save();
    ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    for (const pool of struct.pools) {
      if (pool.price < bounds.lo || pool.price > bounds.hi) continue;
      const y = this._priceCoord(pool.price);
      if (y == null) continue;
      const x0 = ts.timeToCoordinate(pool.startTime);
      const startX = Number.isFinite(x0) ? Math.max(0, x0) : 0;
      const color = pool.side === 'buy-side' ? 'rgba(245, 158, 11, 0.85)' : 'rgba(56, 189, 248, 0.85)';
      ctx.strokeStyle = color;
      ctx.lineWidth = pool.touches >= 2 ? 1.5 : 1;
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
  // TOP LAYER: Right-Edge Depth Histogram, Bubbles, Delta Strip, Liq Prints
  // =========================================================================
  drawForeground(target) {
    const cfg = this.getCfg();
    if (!cfg || !this._hasAnyEnabled(cfg) || !this.chart || !this.view.bars?.length) return;

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const bounds = this._visibleBounds(mediaSize);
      if (!bounds) return;
      const inReplay = !!this.view.replay;
      const rs = inReplay ? this.getReplayState() : null;
      // Full edge-to-edge foreground lines — float transparently with the depth mountain.
      const plotW = mediaSize.width;
      const book = inReplay ? rs?.latestBook : this.feed.latestBook;
      const cols = inReplay ? (rs?.columns || []) : this.feed.columns;

      // 0) Crisp thin Bid/Ask Step Line (BBO) hugging the live/causal spread
      if (cfg.liquidity && book) {
        this._drawBboStepLine(ctx, plotW, cols, book, inReplay);
      }

      // 1) Bookmap-style 3D-shaded Split Buy/Sell Volume Bubbles (Live OR Causal Replay!)
      const trades = inReplay ? (rs?.trades || []) : this.feed.trades;
      if (cfg.bubbles && trades.length) {
        this._drawTradeBubbles(ctx, mediaSize, bounds, trades, inReplay ? rs?.barDelta : this.feed.barDelta);
      }

      // 2) Live Forced Liquidation Print Markers
      if (cfg.liquidation && !inReplay && this.feed.liqPrints.length) {
        this._drawLiqPrints(ctx, mediaSize, bounds);
      }

      // 3) Per-Candle Net Delta / Volume Spike Strip with peak labels
      const deltaMap = inReplay ? rs?.barDelta : this.feed.barDelta;
      if (cfg.delta && deltaMap?.size) {
        const label = inReplay ? (rs?.usesRealDelta ? 'DELTA · REAL' : 'DELTA · EST') : 'DELTA';
        this._drawDeltaStrip(ctx, mediaSize, plotW, deltaMap, label);
      }

      // 4) Right-Edge Continuous Depth Mountain / Area Curve (Bookmap silhouette!) or Liq Profile
      if (cfg.sideBars) {
        const liq = inReplay ? rs?.liqData : this.feed.liqData;
        if (cfg.liquidity && book) {
          this._drawSideDepthHistogram(ctx, mediaSize, bounds, book, inReplay);
        } else if (cfg.liquidation && liq?.bins?.length) {
          this._drawSideLiqHistogram(ctx, mediaSize, bounds, liq);
        }
      }

      // 5) Crosshair Hover Resting-Volume Tooltip (Price · Time · Vol ASK/BID)
      if (cfg.liquidity && book && this.chart.crosshair?.point) {
        this._drawCrosshairTooltip(ctx, mediaSize, plotW, cols, book, inReplay);
      }
    });
  }

  _drawBboStepLine(ctx, plotW, cols, latest, isReplay) {
    const ts = this.chart.timeScale();
    const bars = this.view.bars;
    if (!bars.length || !latest) return;

    const halfSpread = Math.max(
      latest.step * 0.16,
      latest.asks?.[0]?.p && latest.bids?.[0]?.p ? (latest.asks[0].p - latest.bids[0].p) * 0.5 : latest.step * 0.22,
    );

    const pts = [];
    if (isReplay && cols.length) {
      for (const c of cols) {
        const x = ts.logicalToCoordinate(c.barIdx);
        if (x == null || x < -10 || x > plotW + 10 || !Number.isFinite(c.mid)) continue;
        pts.push({ x, bid: c.mid - halfSpread, ask: c.mid + halfSpread });
      }
    } else {
      const range = ts.getVisibleLogicalRange();
      const from = range ? Math.max(0, Math.floor(range.from) - 1) : Math.max(0, bars.length - 120);
      const to = range ? Math.min(bars.length - 1, Math.ceil(range.to) + 1) : bars.length - 1;
      for (let i = from; i <= to; i++) {
        const x = ts.logicalToCoordinate(i);
        if (x == null || x < -10 || x > plotW + 10) continue;
        const c = bars[i].close;
        if (!Number.isFinite(c)) continue;
        pts.push({ x, bid: c - halfSpread, ask: c + halfSpread });
      }
    }
    if (!pts.length) return;

    const strokeStep = (key, color) => {
      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const y = this._priceCoord(pts[i][key]);
        if (y == null) continue;
        if (i === 0) ctx.moveTo(pts[i].x, y);
        else {
          ctx.lineTo(pts[i].x, this._priceCoord(pts[i - 1][key]) ?? y);
          ctx.lineTo(pts[i].x, y);
        }
      }
      const lastY = this._priceCoord(pts[pts.length - 1][key]);
      if (lastY != null && pts[pts.length - 1].x < plotW) {
        ctx.lineTo(plotW, lastY);
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    };

    ctx.save();
    strokeStep('ask', 'rgba(244, 63, 94, 0.88)');
    strokeStep('bid', 'rgba(16, 185, 129, 0.90)');
    ctx.restore();
  }

  _drawSideDepthHistogram(ctx, mediaSize, bounds, bookOverride = null, isReplay = false) {
    const book = bookOverride || this.feed.latestBook;
    if (!book) return;
    const isNarrow = mediaSize.width < 520;
    const panelW = isNarrow
      ? Math.min(82, Math.max(66, Math.round(mediaSize.width * 0.20)))
      : Math.min(104, Math.max(84, Math.round(mediaSize.width * 0.12)));
    const xRight = mediaSize.width;
    const step = book.step;
    const midY = this._priceCoord(book.mid);
    if (midY == null) return;

    const full = isReplay ? book : this._buildFullRangeBook(book, bounds, step);
    const H = Math.max(1, Math.round(mediaSize.height));

    // Bookmap-style peak-preserving vertical silhouette (sharp triangular peaks for big walls, slim foothills for small depth)
    const gridPx = 2;
    const nRows = Math.ceil(H / gridPx) + 1;
    const askArr = new Float32Array(nRows);
    const bidArr = new Float32Array(nRows);
    const askRaw = new Float32Array(nRows);
    const bidRaw = new Float32Array(nRows);
    const binSigma = 3.2;

    const splatSide = (rows, outArr, rawArr, aboveMid) => {
      for (const r of rows) {
        if (r.p + step < bounds.lo || r.p - step > bounds.hi || !(r.usd > 0)) continue;
        const y = this._priceCoord(r.p);
        if (y == null) continue;
        if (aboveMid && y >= midY) continue;
        if (!aboveMid && y <= midY) continue;
        const cy = y / gridPx;
        const ri = Math.max(0, Math.min(nRows - 1, Math.round(cy)));
        if (r.usd > rawArr[ri]) rawArr[ri] = r.usd;
        const lo = Math.max(0, Math.floor(cy - binSigma * 2.4));
        const hi = Math.min(nRows - 1, Math.ceil(cy + binSigma * 2.4));
        for (let i = lo; i <= hi; i++) {
          const iy = i * gridPx;
          if (aboveMid && iy >= midY) continue;
          if (!aboveMid && iy <= midY) continue;
          const dist = Math.abs(i - cy);
          // Triangular-Gaussian ridge gives iconic Bookmap pointed mountains instead of flat rectangles
          const w = Math.exp(-dist * dist / (2 * binSigma * binSigma * 0.45));
          const val = r.usd * w;
          if (val > outArr[i]) outArr[i] = val;
        }
      }
    };
    splatSide(full.asks, askArr, askRaw, true);
    splatSide(full.bids, bidArr, bidRaw, false);

    // Gentle 1-pass smoothing preserves crisp peaks while removing pixel jitter
    const smoothOnce = (arr) => {
      const out = new Float32Array(arr.length);
      for (let i = 0; i < arr.length; i++) {
        const l = i > 0 ? arr[i - 1] : arr[i];
        const r = i + 1 < arr.length ? arr[i + 1] : arr[i];
        out[i] = l * 0.2 + arr[i] * 0.6 + r * 0.2;
      }
      return out;
    };
    const sAsks = smoothOnce(askArr);
    const sBids = smoothOnce(bidArr);

    let maxUsd = 0;
    for (let i = 0; i < nRows; i++) {
      if (sAsks[i] > maxUsd) maxUsd = sAsks[i];
      if (sBids[i] > maxUsd) maxUsd = sBids[i];
    }
    if (!(maxUsd > 0)) return;

    // Slight non-linear lift keeps tiny levels sleek & visible right against the axis while mega walls shoot far left
    const widthOf = (v) => {
      if (!(v > 0)) return 0;
      const ratio = Math.min(1, v / maxUsd);
      return Math.max(2, Math.pow(ratio, 0.80) * (panelW - 4));
    };

    const paintSolidMountain = (arr, fillColor, edgeColor, isAsk) => {
      const yStart = isAsk ? 0 : Math.max(0, midY);
      const yEnd = isAsk ? Math.min(H, midY) : H;
      if (yEnd <= yStart + 2) return;

      const pts = [];
      for (let i = 0; i < nRows; i++) {
        const y = i * gridPx;
        if (y < yStart || y > yEnd) continue;
        // Crisp V-notch tapering right to 0 at midY (matches Bookmap spread notch)
        const distMid = Math.abs(y - midY);
        const taper = distMid < 10 ? distMid / 10 : 1;
        const bw = widthOf(arr[i]) * taper;
        pts.push({ x: xRight - bw, y });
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

      // Subtle clean dark contour line separates matte fill sharply from glowing heatmap bands behind it
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.strokeStyle = edgeColor;
      ctx.lineWidth = 1.0;
      ctx.stroke();
    };

    ctx.save();
    paintSolidMountain(sAsks, 'rgba(239, 64, 92, 0.90)', 'rgba(18, 22, 32, 0.72)', true);
    paintSolidMountain(sBids, 'rgba(16, 178, 134, 0.90)', 'rgba(10, 22, 24, 0.72)', false);

    // Subtle horizontal dashed line extending from best-ask level
    const askY = book.asks?.[0]?.p ? this._priceCoord(book.asks[0].p) : null;
    const guideY = askY != null && askY < midY ? askY : midY;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.36)';
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(xRight - panelW, guideY);
    ctx.lineTo(xRight, guideY);
    ctx.stroke();
    ctx.setLineDash([]);

    // Evenly spaced crisp white depth labels all the way top-to-bottom (big peaks prioritized, minor shelves included)
    const labelYs = [];
    const minSpacing = isNarrow ? 36 : 38;
    ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';

    const drawLabels = (rawArr, smoothArr, isAsk) => {
      const candidates = [];
      // 1) Local maxima (strongest walls get first priority so their exact peak is labeled)
      for (let i = 2; i < nRows - 2; i++) {
        const y = i * gridPx;
        if (y < 14 || y > H - 14) continue;
        if (isAsk && y > midY - 14) continue;
        if (!isAsk && y < midY + 14) continue;
        const v = smoothArr[i];
        if (v < maxUsd * 0.03) continue;
        if (v >= smoothArr[i - 1] && v >= smoothArr[i + 1]) {
          let rawMax = 0;
          const lo = Math.max(0, i - 4);
          const hi = Math.min(nRows - 1, i + 4);
          for (let k = lo; k <= hi; k++) if (rawArr[k] > rawMax) rawMax = rawArr[k];
          if (rawMax > 0) candidates.push({ y, val: rawMax, score: v });
        }
      }
      candidates.sort((a, b) => b.score - a.score);

      for (const c of candidates) {
        if (labelYs.some((ly) => Math.abs(ly - c.y) < minSpacing)) continue;
        labelYs.push(c.y);
        const txt = isReplay ? `~${fmtUsdCompact(c.val)}` : fmtUsdCompact(c.val);
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.86)';
        ctx.lineWidth = 2.6;
        ctx.strokeText(txt, xRight - 5, c.y);
        ctx.fillStyle = c.score >= maxUsd * 0.35 ? 'rgba(255, 255, 255, 0.98)' : 'rgba(241, 245, 249, 0.88)';
        ctx.fillText(txt, xRight - 5, c.y);
      }
    };

    drawLabels(askRaw, sAsks, true);
    drawLabels(bidRaw, sBids, false);
    ctx.restore();
  }

  _drawSideLiqHistogram(ctx, mediaSize, bounds, liqOverride = null) {
    const liq = liqOverride || this.feed.liqData;
    const panelW = 80;
    const xRight = mediaSize.width - 1;
    const vis = liq.bins.filter((b) => b.p >= bounds.lo && b.p <= bounds.hi);
    if (!vis.length) return;
    const step = liq.bins.length > 1 ? Math.abs(liq.bins[1].p - liq.bins[0].p) : (bounds.hi - bounds.lo) / 60;
    let maxV = 0;
    for (const b of vis) if (b.totalUsd > maxV) maxV = b.totalUsd;
    if (!(maxV > 0)) return;

    for (const b of vis) {
      const y1 = this._priceCoord(b.p + step * 0.42);
      const y2 = this._priceCoord(b.p - step * 0.42);
      if (y1 == null || y2 == null) continue;
      const bw = Math.max(2, (b.totalUsd / maxV) * (panelW - 6));
      ctx.fillStyle = b.longUsd >= b.shortUsd ? 'rgba(56, 224, 212, 0.82)' : 'rgba(250, 204, 21, 0.86)';
      ctx.fillRect(xRight - bw, Math.min(y1, y2), bw, Math.max(1.5, Math.abs(y2 - y1) - 0.5));
    }
  }

  // Bookmap-style 3D-shaded split Buy/Sell volume spheres (green TOP = buys lifted ask, red BOTTOM = sells hit bid)
  _drawTradeBubbles(ctx, mediaSize, bounds, tradesOverride = null, deltaMap = null) {
    const trades = tradesOverride || this.feed.trades;
    if (!trades.length) return;
    const ts = this.chart.timeScale();
    const bars = this.view.bars;
    const shift = bars.length ? ((bars[0].time ?? 0) - (bars[0].utcTime ?? bars[0].time ?? 0)) : 0;
    const tfSec = Math.max(1, this.view.tf?.sec || 60);

    // Aggregate per candle bucket so overlapping prints fuse cleanly into one split 3D Buy/Sell sphere
    const buckets = new Map();
    for (const tr of trades) {
      if (tr.chartPrice < bounds.lo || tr.chartPrice > bounds.hi) continue;
      const bKey = Math.floor(tr.t / tfSec) * tfSec;
      let g = buckets.get(bKey);
      if (!g) {
        g = { bKey, buyUsd: 0, sellUsd: 0, totalUsd: 0, priceSum: 0 };
        buckets.set(bKey, g);
      }
      if (tr.isBuy) g.buyUsd += tr.usd;
      else g.sellUsd += tr.usd;
      g.totalUsd += tr.usd;
      g.priceSum += tr.chartPrice * tr.usd;
    }

    const clusters = [...buckets.values()].filter((g) => g.totalUsd > 0);
    if (!clusters.length) return;

    // Enrich split ratio from real barDelta when available for accurate green/red proportion
    if (deltaMap?.size) {
      for (const g of clusters) {
        const d = deltaMap.get(g.bKey);
        if (d && d.buyVol + d.sellVol > 0) {
          const buyFrac = d.buyVol / (d.buyVol + d.sellVol);
          g.buyRatio = Math.max(0, Math.min(1, buyFrac));
        } else {
          g.buyRatio = g.buyUsd / g.totalUsd;
        }
      }
    } else {
      for (const g of clusters) g.buyRatio = g.buyUsd / g.totalUsd;
    }

    const sizes = clusters.map((g) => g.totalUsd).sort((a, b) => a - b);
    const minShow = quantile(sizes, 0.35);
    const p98 = Math.max(minShow + 1, quantile(sizes, 0.98));

    ctx.save();
    ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Draw smallest first so biggest institutional spheres sit crisply in front
    clusters.sort((a, b) => a.totalUsd - b.totalUsd);
    for (const g of clusters) {
      if (g.totalUsd < minShow) continue;
      let x = ts.timeToCoordinate(g.bKey + shift);
      if (x == null && bars.length) {
        const lastIdx = bars.length - 1;
        const lastUtc = Number.isFinite(bars[lastIdx].utcTime) ? bars[lastIdx].utcTime : (bars[lastIdx].time - shift);
        if (g.bKey >= lastUtc) x = ts.logicalToCoordinate(lastIdx);
      }
      if (x == null || x < -32 || x > mediaSize.width + 32) continue;
      const y = this._priceCoord(g.priceSum / g.totalUsd);
      if (y == null) continue;

      const norm = Math.min(1.35, Math.sqrt((g.totalUsd - minShow) / (p98 - minShow)));
      const r = 6 + norm * 16;
      const splitY = y + r * (2 * g.buyRatio - 1); // green top proportional to buyRatio, red bottom to sellRatio

      // Subtle grounded drop shadow
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
      ctx.shadowBlur = Math.max(4, r * 0.45);
      ctx.shadowOffsetY = 2;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.25)';
      ctx.fill();
      ctx.restore();

      // Clipped split green (Buy) / red (Sell) sphere
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.clip();

      // Bottom sell hemisphere (crimson)
      const sellGrad = ctx.createRadialGradient(x - r * 0.28, y + r * 0.1, r * 0.08, x, y, r * 1.15);
      sellGrad.addColorStop(0, 'rgba(255, 118, 134, 0.96)');
      sellGrad.addColorStop(0.55, 'rgba(218, 38, 62, 0.94)');
      sellGrad.addColorStop(1, 'rgba(110, 12, 28, 0.96)');
      ctx.fillStyle = sellGrad;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);

      // Top buy hemisphere (emerald-teal)
      if (g.buyRatio > 0.01) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x - r, y - r, r * 2, Math.max(0, splitY - (y - r)));
        ctx.clip();
        const buyGrad = ctx.createRadialGradient(x - r * 0.30, y - r * 0.34, r * 0.08, x, y, r * 1.15);
        buyGrad.addColorStop(0, 'rgba(94, 244, 186, 0.98)');
        buyGrad.addColorStop(0.55, 'rgba(14, 168, 114, 0.94)');
        buyGrad.addColorStop(1, 'rgba(6, 78, 56, 0.96)');
        ctx.fillStyle = buyGrad;
        ctx.fillRect(x - r, y - r, r * 2, r * 2);
        ctx.restore();
      }

      // Thin split seam for mixed buy/sell spheres
      if (g.buyRatio > 0.06 && g.buyRatio < 0.94) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(x - r, splitY);
        ctx.lineTo(x + r, splitY);
        ctx.stroke();
      }

      // 3D glossy spherical lighting overlay (upper-left specular glint + bottom-right shade)
      const light = ctx.createRadialGradient(x - r * 0.34, y - r * 0.38, r * 0.05, x, y, r);
      light.addColorStop(0, 'rgba(255, 255, 255, 0.42)');
      light.addColorStop(0.32, 'rgba(255, 255, 255, 0.08)');
      light.addColorStop(0.75, 'rgba(0, 0, 0, 0.0)');
      light.addColorStop(1, 'rgba(0, 0, 0, 0.38)');
      ctx.fillStyle = light;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
      ctx.restore();

      // Subtle crisp rim
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.26)';
      ctx.lineWidth = 0.9;
      ctx.stroke();

      // Only label largest spheres cleanly so small spheres stay unobstructed
      if (r >= 15) {
        const txt = fmtUsdCompact(g.totalUsd);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
        ctx.fillText(txt, x, y + 0.5);
      }
    }
    ctx.restore();
  }

  _drawLiqPrints(ctx, mediaSize, bounds) {
    const ts = this.chart.timeScale();
    const bars = this.view.bars;
    const shift = bars.length ? ((bars[0].time ?? 0) - (bars[0].utcTime ?? bars[0].time ?? 0)) : 0;
    const tfSec = Math.max(1, this.view.tf?.sec || 60);
    for (const lp of this.feed.liqPrints) {
      if (lp.chartPrice < bounds.lo || lp.chartPrice > bounds.hi) continue;
      const bucketUtc = Math.floor(lp.t / tfSec) * tfSec;
      let x = ts.timeToCoordinate(bucketUtc + shift);
      if (x == null && bars.length) {
        const lastIdx = bars.length - 1;
        const lastUtc = Number.isFinite(bars[lastIdx].utcTime) ? bars[lastIdx].utcTime : (bars[lastIdx].time - shift);
        if (lp.t >= lastUtc) x = ts.logicalToCoordinate(lastIdx);
      }
      const y = this._priceCoord(lp.chartPrice);
      if (x == null || y == null || x < 0 || x > mediaSize.width) continue;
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
      const utcT = Number.isFinite(b.utcTime) ? b.utcTime : b.time;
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
      ctx.fillStyle = it.delta >= 0 ? 'rgba(16, 185, 129, 0.88)' : 'rgba(244, 63, 94, 0.88)';
      ctx.fillRect(it.x - barW / 2, yBase - bh, barW, bh);
    }

    // Label top local-maxima spikes cleanly without collisions (Bookmap bottom spike callouts)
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
    ctx.fillText(labelText, 6, mediaSize.height - stripH - 14);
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

    // Sample resting book volume strictly at the crosshair's column (causal in replay!)
    let sampleBids = latest.bids;
    let sampleAsks = latest.asks;
    const step = latest.step || 1;
    if (isReplay && cols.length && Number.isFinite(cross.logical)) {
      const targetIdx = Math.round(cross.logical);
      let bestCol = null;
      let bestDist = Infinity;
      for (const c of cols) {
        if (c.barIdx > targetIdx) continue;
        const d = targetIdx - c.barIdx;
        if (d < bestDist) { bestDist = d; bestCol = c; }
      }
      if (bestCol) {
        sampleBids = [...bestCol.bids.entries()].map(([p, usd]) => ({ p, usd }));
        sampleAsks = [...bestCol.asks.entries()].map(([p, usd]) => ({ p, usd }));
      }
    }

    let hit = null;
    let minDiff = step * 1.4;
    for (const r of sampleBids || []) {
      const d = Math.abs(r.p - price);
      if (d < minDiff) { minDiff = d; hit = { usd: r.usd, side: 'BID' }; }
    }
    for (const r of sampleAsks || []) {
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
    const boxW = 122;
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