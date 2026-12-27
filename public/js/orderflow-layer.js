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
  // Bookmap-style thermal ramp with clean near-black floor so empty levels keep candles razor-sharp
  thermal: buildLut([
    [0.00, 6,   10,  16],
    [0.24, 10,  64,  72],
    [0.48, 30, 166,  92],
    [0.72, 206, 208, 38],
    [0.88, 248, 152, 28],
    [1.00, 240,  64, 34],
  ]),
  // Matches reference Image 3 (Flowdepth): obsidian violet -> plum -> magenta -> gold
  plasma: buildLut([
    [0.00, 24,  10,  42],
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
      const sideReserve = cfg.sideBars && (cfg.liquidity || cfg.liquidation) ? 68 : 0;
      const plotW = Math.max(10, mediaSize.width - sideReserve);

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

  _drawLiveLiquidityHeatmap(ctx, mediaSize, plotW, bounds, cfg) {
    const cols = this.feed.columns;
    const latest = this.feed.latestBook;
    if (!latest) return;

    const palette = cfg.palette || 'thermal';
    const baseOpacity = Math.max(0.15, Math.min(0.95, (cfg.opacity ?? 68) / 100));
    const contrast = Math.max(0.5, Math.min(2.5, (cfg.contrast ?? 120) / 100));
    const step = latest.step;

    // Gather visible USD sizes for adaptive percentile scaling (p35 floor -> p96 cap)
    const vals = [];
    for (const r of latest.bids) if (r.p + step >= bounds.lo && r.p - step <= bounds.hi) vals.push(r.usd);
    for (const r of latest.asks) if (r.p + step >= bounds.lo && r.p - step <= bounds.hi) vals.push(r.usd);
    if (!vals.length) return;
    vals.sort((a, b) => a - b);
    const floorVal = quantile(vals, Math.max(0.05, 0.25 / contrast));
    const ceilVal = Math.max(floorVal + 1, quantile(vals, 0.96) / Math.max(0.75, contrast * 0.8));

    const normOf = (usd) => {
      if (usd <= floorVal) return 0;
      const ratio = (usd - floorVal) / (ceilVal - floorVal);
      return Math.max(0, Math.min(1, Math.pow(Math.max(0, ratio), 0.72)));
    };

    const ts = this.chart.timeScale();
    const bars = this.view.bars;
    const lastBarIdx = bars.length - 1;
    const lastBarX = ts.logicalToCoordinate(lastBarIdx);
    const rightAnchor = Number.isFinite(lastBarX) ? Math.min(plotW, Math.max(plotW * 0.45, lastBarX + 4)) : plotW;

    const paintBand = (x0, w, p, usd, alphaScale = 1) => {
      const n = normOf(usd);
      if (n < 0.04) return;
      const y1 = this._priceCoord(p + step * 0.52);
      const y2 = this._priceCoord(p - step * 0.52);
      if (y1 == null || y2 == null) return;
      const top = Math.min(y1, y2);
      const h = Math.max(1.5, Math.abs(y2 - y1) + 0.5);
      if (top > mediaSize.height || top + h < 0) return;
      const a = baseOpacity * alphaScale * (0.20 + 0.80 * n);
      ctx.fillStyle = mapHeatColor(n, palette, a);
      ctx.fillRect(x0, top, w, h);
    };

    // Determine how much of the screen is historical baseline vs rolling live evolution
    const liveCols = cols.length > 1 ? cols.slice(-Math.min(cols.length, 240)) : [];
    const liveStripW = liveCols.length > 1 ? Math.min(rightAnchor * 0.65, Math.max(40, liveCols.length * 4.5)) : 0;
    const baseRightX = Math.max(0, rightAnchor - liveStripW);

    // A) Baseline horizontal resting-liquidity glow across the visible left history (so the chart
    // lights up immediately with real current depth, like Image 2, while evolving columns stream on the right).
    const firstCol = liveCols.length > 1 ? liveCols[0] : null;
    const drawBaseRows = (rows, srcMap) => {
      if (baseRightX <= 1) return;
      for (const r of rows) {
        if (r.p + step < bounds.lo || r.p - step > bounds.hi) continue;
        const usd = srcMap ? (srcMap.get(r.p) || r.usd) : r.usd;
        paintBand(0, baseRightX + 1, r.p, usd, 0.72);
      }
    };
    drawBaseRows(latest.bids, firstCol?.bids);
    drawBaseRows(latest.asks, firstCol?.asks);

    // B) Rolling live snapshot columns showing walls building, moving, pulling, or absorbing
    if (liveCols.length > 1) {
      const colW = liveStripW / liveCols.length;
      for (let i = 0; i < liveCols.length; i++) {
        const c = liveCols[i];
        const x0 = baseRightX + i * colW;
        const w = colW + 0.75; // avoid hairline gaps
        const fade = 0.78 + 0.22 * (i / (liveCols.length - 1));
        for (const [p, usd] of c.bids) {
          if (p + step < bounds.lo || p - step > bounds.hi) continue;
          paintBand(x0, w, p, usd, fade);
        }
        for (const [p, usd] of c.asks) {
          if (p + step < bounds.lo || p - step > bounds.hi) continue;
          paintBand(x0, w, p, usd, fade);
        }
      }
    }

    // C) Forward extension of current resting depth from last candle to the right edge histogram
    if (plotW > rightAnchor + 1) {
      const extW = plotW - rightAnchor;
      for (const r of latest.bids) {
        if (r.p + step < bounds.lo || r.p - step > bounds.hi) continue;
        paintBand(rightAnchor, extW, r.p, r.usd, 0.92);
      }
      for (const r of latest.asks) {
        if (r.p + step < bounds.lo || r.p - step > bounds.hi) continue;
        paintBand(rightAnchor, extW, r.p, r.usd, 0.92);
      }
    }
  }

  _drawReplayLiquidityHeatmap(ctx, mediaSize, plotW, bounds, cfg, rs) {
    const cols = rs.columns;
    const latest = rs.latestBook;
    if (!cols.length || !latest) return;

    const palette = cfg.palette || 'thermal';
    const baseOpacity = Math.max(0.15, Math.min(0.95, (cfg.opacity ?? 68) / 100));
    const contrast = Math.max(0.5, Math.min(2.5, (cfg.contrast ?? 120) / 100));
    const step = latest.step;

    // Adaptive percentile contrast scaling from visible causal snapshot values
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
    const floorVal = quantile(vals, Math.max(0.05, 0.22 / contrast));
    const ceilVal = Math.max(floorVal + 1, quantile(vals, 0.96) / Math.max(0.75, contrast * 0.8));

    const normOf = (usd) => {
      if (usd <= floorVal) return 0;
      return Math.max(0, Math.min(1, Math.pow(Math.max(0, (usd - floorVal) / (ceilVal - floorVal)), 0.72)));
    };

    const ts = this.chart.timeScale();
    const paintRect = (x0, w, p, usd, alphaScale = 1) => {
      const n = normOf(usd);
      if (n < 0.05) return;
      const y1 = this._priceCoord(p + step * 0.52);
      const y2 = this._priceCoord(p - step * 0.52);
      if (y1 == null || y2 == null) return;
      const top = Math.min(y1, y2);
      const h = Math.max(1.5, Math.abs(y2 - y1) + 0.5);
      if (top > mediaSize.height || top + h < 0) return;
      ctx.fillStyle = mapHeatColor(n, palette, baseOpacity * alphaScale * (0.20 + 0.80 * n));
      ctx.fillRect(x0, top, w, h);
    };

    // Estimate per-bar pixel width cleanly for seamless horizontal bands
    let barPx = 8;
    if (cols.length > 1) {
      const xa = ts.logicalToCoordinate(cols[cols.length - 2].barIdx);
      const xb = ts.logicalToCoordinate(cols[cols.length - 1].barIdx);
      if (xa != null && xb != null && xb > xa) barPx = xb - xa;
    }

    // Paint each causal column anchored strictly to its exact bar index (zero future leak!)
    let firstX = plotW;
    let lastRightX = 0;
    for (let i = 0; i < cols.length; i++) {
      const c = cols[i];
      const cx = ts.logicalToCoordinate(c.barIdx);
      if (cx == null || cx + barPx < 0 || cx - barPx > plotW) continue;
      const x0 = Math.max(0, cx - barPx * 0.5);
      const w = Math.min(plotW - x0, barPx + 1);
      if (x0 < firstX) firstX = x0;
      if (x0 + w > lastRightX) lastRightX = x0 + w;
      for (const [p, usd] of c.bids) if (p + step >= bounds.lo && p - step <= bounds.hi) paintRect(x0, w, p, usd, 0.9);
      for (const [p, usd] of c.asks) if (p + step >= bounds.lo && p - step <= bounds.hi) paintRect(x0, w, p, usd, 0.9);
    }

    // Extend earliest causal column softly left if chart scrolled further back
    if (firstX > 2 && cols[0]) {
      for (const [p, usd] of cols[0].bids) if (p + step >= bounds.lo && p - step <= bounds.hi) paintRect(0, firstX + 1, p, usd, 0.55);
      for (const [p, usd] of cols[0].asks) if (p + step >= bounds.lo && p - step <= bounds.hi) paintRect(0, firstX + 1, p, usd, 0.55);
    }

    // Extend CURRENT replay bar's resting book softly right up to the depth histogram
    if (plotW > lastRightX + 1) {
      const extW = plotW - lastRightX;
      for (const r of latest.bids) if (r.p + step >= bounds.lo && r.p - step <= bounds.hi) paintRect(lastRightX, extW, r.p, r.usd, 0.56);
      for (const r of latest.asks) if (r.p + step >= bounds.lo && r.p - step <= bounds.hi) paintRect(lastRightX, extW, r.p, r.usd, 0.56);
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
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

      // 1) Order-Flow Aggressive Trade Bubbles (Flowdepth Image 3 style — Live OR Causal Replay!)
      const trades = inReplay ? (rs?.trades || []) : this.feed.trades;
      if (cfg.bubbles && trades.length) {
        this._drawTradeBubbles(ctx, mediaSize, bounds, trades);
      }

      // 2) Live Forced Liquidation Print Markers
      if (cfg.liquidation && !inReplay && this.feed.liqPrints.length) {
        this._drawLiqPrints(ctx, mediaSize, bounds);
      }

      // 3) Per-Candle Net Delta / Footprint Strip (Real historical or causal replay!)
      const deltaMap = inReplay ? rs?.barDelta : this.feed.barDelta;
      if (cfg.delta && deltaMap?.size) {
        const label = inReplay ? (rs?.usesRealDelta ? 'DELTA · REAL' : 'DELTA · EST') : 'DELTA';
        this._drawDeltaStrip(ctx, mediaSize, deltaMap, label);
      }

      // 4) Right-Edge Resting Bid/Ask Depth Histogram (Image 2!) or Liquidation Profile Bars
      if (cfg.sideBars) {
        const book = inReplay ? rs?.latestBook : this.feed.latestBook;
        const liq = inReplay ? rs?.liqData : this.feed.liqData;
        if (cfg.liquidity && book) {
          this._drawSideDepthHistogram(ctx, mediaSize, bounds, book, inReplay);
        } else if (cfg.liquidation && liq?.bins?.length) {
          this._drawSideLiqHistogram(ctx, mediaSize, bounds, liq);
        }
      }
    });
  }

  _drawSideDepthHistogram(ctx, mediaSize, bounds, bookOverride = null, isReplay = false) {
    const book = bookOverride || this.feed.latestBook;
    if (!book) return;
    const panelW = 66;
    const xRight = mediaSize.width - 2;
    const step = book.step;

    const visBids = book.bids.filter((r) => r.p + step >= bounds.lo && r.p - step <= bounds.hi);
    const visAsks = book.asks.filter((r) => r.p + step >= bounds.lo && r.p - step <= bounds.hi);
    let maxUsd = 0;
    let bestBid = null;
    let bestAsk = null;
    for (const r of visBids) if (r.usd > maxUsd) { maxUsd = r.usd; bestBid = r; }
    for (const r of visAsks) {
      if (r.usd > maxUsd) maxUsd = r.usd;
      if (!bestAsk || r.usd > bestAsk.usd) bestAsk = r;
    }
    if (!(maxUsd > 0)) return;

    // Subtle dark backing strip so histogram pops cleanly against heatmap
    ctx.fillStyle = 'rgba(8, 9, 12, 0.72)';
    ctx.fillRect(xRight - panelW - 2, 0, panelW + 4, mediaSize.height);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(xRight - panelW - 2.5, 0);
    ctx.lineTo(xRight - panelW - 2.5, mediaSize.height);
    ctx.stroke();

    const drawBar = (r, isBid) => {
      const y1 = this._priceCoord(r.p + step * 0.44);
      const y2 = this._priceCoord(r.p - step * 0.44);
      if (y1 == null || y2 == null) return;
      const top = Math.min(y1, y2);
      const h = Math.max(1.5, Math.abs(y2 - y1) - 0.5);
      const bw = Math.max(2, (r.usd / maxUsd) * (panelW - 4));
      ctx.fillStyle = isBid ? 'rgba(16, 185, 129, 0.86)' : 'rgba(244, 63, 94, 0.86)';
      ctx.fillRect(xRight - bw, top, bw, h);
    };
    for (const r of visAsks) drawBar(r, false);
    for (const r of visBids) drawBar(r, true);

    // Mid-price guide
    const midY = this._priceCoord(book.mid);
    if (midY != null) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(xRight - panelW, midY);
      ctx.lineTo(xRight, midY);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Label biggest visible Bid & Ask wall
    ctx.font = '700 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    const labelWall = (w, color) => {
      if (!w) return;
      const y = this._priceCoord(w.p);
      if (y == null || y < 14 || y > mediaSize.height - 14) return;
      const txt = isReplay ? `~${fmtUsdCompact(w.usd)}` : fmtUsdCompact(w.usd);
      ctx.fillStyle = 'rgba(8, 9, 12, 0.86)';
      ctx.fillRect(xRight - 50, y - 7, 48, 13);
      ctx.fillStyle = color;
      ctx.fillText(txt, xRight - 4, y + 2.5);
    };
    labelWall(bestAsk, '#FB7185');
    labelWall(bestBid, '#34D399');
    ctx.textAlign = 'left';
  }

  _drawSideLiqHistogram(ctx, mediaSize, bounds, liqOverride = null) {
    const liq = liqOverride || this.feed.liqData;
    const panelW = 66;
    const xRight = mediaSize.width - 2;
    const vis = liq.bins.filter((b) => b.p >= bounds.lo && b.p <= bounds.hi);
    if (!vis.length) return;
    const step = liq.bins.length > 1 ? Math.abs(liq.bins[1].p - liq.bins[0].p) : (bounds.hi - bounds.lo) / 60;
    let maxV = 0;
    for (const b of vis) if (b.totalUsd > maxV) maxV = b.totalUsd;
    if (!(maxV > 0)) return;

    ctx.fillStyle = 'rgba(8, 9, 12, 0.72)';
    ctx.fillRect(xRight - panelW - 2, 0, panelW + 4, mediaSize.height);
    for (const b of vis) {
      const y1 = this._priceCoord(b.p + step * 0.42);
      const y2 = this._priceCoord(b.p - step * 0.42);
      if (y1 == null || y2 == null) continue;
      const bw = Math.max(2, (b.totalUsd / maxV) * (panelW - 4));
      ctx.fillStyle = b.longUsd >= b.shortUsd ? 'rgba(56, 224, 212, 0.82)' : 'rgba(250, 204, 21, 0.86)';
      ctx.fillRect(xRight - bw, Math.min(y1, y2), bw, Math.max(1.5, Math.abs(y2 - y1) - 0.5));
    }
  }

  _drawTradeBubbles(ctx, mediaSize, bounds, tradesOverride = null) {
    const trades = tradesOverride || this.feed.trades;
    if (!trades.length) return;
    const ts = this.chart.timeScale();
    const bars = this.view.bars;
    const shift = bars.length ? ((bars[0].time ?? 0) - (bars[0].utcTime ?? bars[0].time ?? 0)) : 0;
    const tfSec = Math.max(1, this.view.tf?.sec || 60);

    // Adaptive radius scaling by recent trade notional percentiles
    const sizes = trades.map((t) => t.usd).sort((a, b) => a - b);
    const minShow = quantile(sizes, 0.62);
    const p98 = Math.max(minShow + 1, quantile(sizes, 0.98));

    ctx.save();
    ctx.font = '700 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Track per-bucket jitter so multiple whale trades in the same bar remain readable
    const seen = new Map();
    for (const tr of trades) {
      if (tr.usd < minShow) continue;
      if (tr.chartPrice < bounds.lo || tr.chartPrice > bounds.hi) continue;
      const bucketUtc = Math.floor(tr.t / tfSec) * tfSec;
      let x = ts.timeToCoordinate(bucketUtc + shift);
      if (x == null && bars.length) {
        const lastIdx = bars.length - 1;
        const lastUtc = Number.isFinite(bars[lastIdx].utcTime) ? bars[lastIdx].utcTime : (bars[lastIdx].time - shift);
        if (tr.t >= lastUtc) x = ts.logicalToCoordinate(lastIdx);
      }
      if (x == null || x < -20 || x > mediaSize.width + 20) continue;
      const seq = seen.get(bucketUtc) || 0;
      seen.set(bucketUtc, seq + 1);
      // Slight horizontal sub-bar offset for multiple bubbles on the current candle
      const jitter = seq > 0 ? ((seq % 2 === 1 ? 1 : -1) * Math.min(18, Math.ceil(seq / 2) * 5)) : 0;
      x += jitter;
      const y = this._priceCoord(tr.chartPrice);
      if (y == null) continue;

      const ratio = Math.min(1.5, Math.sqrt((tr.usd - minShow) / (p98 - minShow)));
      const r = 4 + ratio * 13;
      const grad = ctx.createRadialGradient(x - r * 0.25, y - r * 0.25, r * 0.1, x, y, r);
      if (tr.isBuy) {
        grad.addColorStop(0, 'rgba(74, 222, 128, 0.58)');
        grad.addColorStop(0.65, 'rgba(16, 185, 129, 0.42)');
        grad.addColorStop(1, 'rgba(6, 78, 59, 0.18)');
      } else {
        grad.addColorStop(0, 'rgba(251, 113, 133, 0.58)');
        grad.addColorStop(0.65, 'rgba(244, 63, 94, 0.42)');
        grad.addColorStop(1, 'rgba(136, 19, 55, 0.18)');
      }
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.strokeStyle = tr.isBuy ? 'rgba(74, 222, 128, 0.72)' : 'rgba(251, 113, 133, 0.72)';
      ctx.lineWidth = 0.9;
      ctx.stroke();

      if (r >= 12) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
        ctx.fillText(fmtUsdCompact(tr.usd), x, y);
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

  _drawDeltaStrip(ctx, mediaSize, deltaOverride = null, labelText = 'DELTA') {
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
      if (x == null || x < -20 || x > mediaSize.width + 20) continue;
      maxAbs = Math.max(maxAbs, Math.abs(d.delta));
      items.push({ x, delta: d.delta, buyVol: d.buyVol, sellVol: d.sellVol });
    }
    if (!items.length || !(maxAbs > 0)) return;

    const stripH = 26;
    const yBase = mediaSize.height - 2;
    const barW = Math.max(2, Math.min(34, (mediaSize.width / Math.max(1, to - from + 1)) * 0.72));

    ctx.save();
    ctx.fillStyle = 'rgba(8, 9, 12, 0.56)';
    ctx.fillRect(0, mediaSize.height - stripH - 14, mediaSize.width, stripH + 14);
    ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';

    for (const it of items) {
      const bh = Math.max(2, (Math.abs(it.delta) / maxAbs) * stripH);
      ctx.fillStyle = it.delta >= 0 ? 'rgba(16, 185, 129, 0.85)' : 'rgba(244, 63, 94, 0.85)';
      ctx.fillRect(it.x - barW / 2, yBase - bh, barW, bh);
      if (barW >= 24) {
        ctx.fillStyle = it.delta >= 0 ? '#6EE7B7' : '#FDA4AF';
        ctx.fillText(fmtDeltaVol(it.delta), it.x, yBase - bh - 3);
      }
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(203, 213, 225, 0.78)';
    ctx.fillText(labelText, 6, mediaSize.height - stripH - 2);
    ctx.restore();
  }
}
