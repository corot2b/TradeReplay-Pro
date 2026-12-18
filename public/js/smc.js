// Smart Money Concepts overlay.
// Everything here is computed from price action alone: swing pivots, market structure breaks
// (BOS / CHoCH), order blocks, fair value gaps and equal highs / lows. It is drawn with a chart
// primitive, like the session zones, so the boxes and labels pan and zoom with the candles.
//
// The computations are intentionally simple and stateless: no repainting, every value is fixed
// once its bars have closed. `smcCompute` is pure (bars, params) -> data, so it is cheap to rerun
// on a timeframe or symbol change.

const BULL = '#089981';
const BEAR = '#F23645';
const MUTED = '#787B86';
const MAX_STRUCTURE = 120;
const MAX_ZONES = 300;

const isNum = Number.isFinite;

/** Wilder-style ATR; only used for size filters and equal-level tolerance. */
function atrLocal(bars, len = 14) {
  const n = bars.length;
  const out = new Array(n).fill(NaN);
  let prev = NaN;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const b = bars[i];
    const pc = i ? bars[i - 1].close : b.close;
    const tr = Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
    if (!isNum(tr)) continue;
    if (i === 0) { prev = tr; sum = tr; out[0] = tr; continue; }
    if (i < len) { sum += tr; out[i] = sum / (i + 1); prev = out[i]; continue; }
    prev = (prev * (len - 1) + tr) / len;
    out[i] = prev;
  }
  return out;
}

/** Clamps and rounds a saved parameter (the chart can hold strings after older versions). */
const intParam = (v, def, lo, hi) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : def;
};

/**
 * All SMC data for a bar series. Each element keeps bar indexes, so the overlay can turn it into
 * coordinates for whatever range is on screen.
 *
 * - structure: [{ from, to, price, dir, kind: 'BOS' | 'CHoCH' }]
 * - obs:       [{ start, end, top, bottom, dir, mitigated }]  (order blocks, body high/low)
 * - fvgs:      [{ start, end, top, bottom, dir, filled }]     (three-candle imbalance)
 * - liq:       [{ i1, i2, price, kind: 'EQH' | 'EQL' }]       (equal highs / lows)
 * - swings:    [{ i, price, kind: 'high' | 'low', label: 'HH' | 'HL' | 'LH' | 'LL' }]
 */
export function smcCompute(bars, params = {}) {
  const n = bars.length;
  const lastIndex = Math.max(0, n - 1);
  const out = { structure: [], obs: [], fvgs: [], liq: [], swings: [], lastIndex };
  if (n < 5) return out;

  const len = intParam(params.swingLength, 10, 2, 100);
  const fvgMin = Math.max(0, Number(params.fvgMinAtr) || 0);
  const eqTol = Math.max(0.01, Math.min(5, Number(params.liquidityTolerance) || 0.1));
  const atr = atrLocal(bars, 14);

  // Every pivot that is already known at bar i: high/low over [i-len, i+len] with strict edges,
  // confirmed len bars later. A pivot is only used once every bar in its window has closed.
  const pivots = [];
  for (let i = len; i < n - len; i++) {
    let high = true;
    let low = true;
    for (let j = i - len; j <= i + len; j++) {
      if (j === i) continue;
      if (bars[j].high >= bars[i].high) high = false;
      if (bars[j].low <= bars[i].low) low = false;
      if (!high && !low) break;
    }
    if (high) pivots.push({ i, price: bars[i].high, kind: 'high', confirm: i + len });
    if (low) pivots.push({ i, price: bars[i].low, kind: 'low', confirm: i + len });
  }

  let pi = 0;
  let levelHigh = null;
  let levelLow = null;
  let lastHigh = null;
  let lastLow = null;
  let trend = 0; // 1 after a bullish break, -1 after a bearish one, 0 before the first
  const activeOB = [];
  const activeFVG = [];

  const addOB = (dir, pivotIdx, breakIdx) => {
    // The last opposing candle before the break (inside a short lookback that also covers the pivot).
    const from = Math.max(0, Math.max(pivotIdx, breakIdx - 20));
    for (let j = breakIdx - 1; j >= from; j--) {
      const c = bars[j];
      const bearish = c.close < c.open;
      const bullish = c.close > c.open;
      if (dir === 1 ? !bearish : !bullish) continue;
      const top = Math.max(c.open, c.close);
      const bottom = Math.min(c.open, c.close);
      if (!(top > bottom)) continue;
      const zone = { start: j, end: lastIndex, top, bottom, dir, mitigated: false };
      out.obs.push(zone);
      activeOB.push(zone);
      if (out.obs.length > MAX_ZONES) out.obs.splice(0, out.obs.length - MAX_ZONES);
      return;
    }
  };

  for (let i = 0; i < n; i++) {
    const bar = bars[i];

    // A zone ends when price trades all the way through its far edge.
    for (let k = activeOB.length - 1; k >= 0; k--) {
      const z = activeOB[k];
      if (z.start >= i) continue;
      if (z.dir === 1 ? bar.low <= z.bottom : bar.high >= z.top) {
        z.end = i;
        z.mitigated = true;
        activeOB.splice(k, 1);
      }
    }
    for (let k = activeFVG.length - 1; k >= 0; k--) {
      const z = activeFVG[k];
      if (z.start >= i) continue;
      if (z.dir === 1 ? bar.low <= z.bottom : bar.high >= z.top) {
        z.end = i;
        z.filled = true;
        activeFVG.splice(k, 1);
      }
    }

    // Newly confirmed swing pivots: label them, remember equal highs/lows and refresh the levels
    // that a close can break.
    while (pi < pivots.length && pivots[pi].confirm <= i) {
      const p = pivots[pi++];
      if (p.kind === 'high') {
        let label = null;
        if (lastHigh) {
          if (p.price > lastHigh.price) label = 'HH';
          else if (p.price < lastHigh.price) label = 'LH';
          if (Number.isFinite(atr[p.i]) && Math.abs(p.price - lastHigh.price) <= eqTol * atr[p.i]) {
            out.liq.push({ i1: lastHigh.i, i2: p.i, price: (p.price + lastHigh.price) / 2, kind: 'EQH' });
          }
        }
        if (label) out.swings.push({ i: p.i, price: p.price, kind: 'high', label });
        lastHigh = p;
        levelHigh = p;
      } else {
        let label = null;
        if (lastLow) {
          if (p.price < lastLow.price) label = 'LL';
          else if (p.price > lastLow.price) label = 'HL';
          if (Number.isFinite(atr[p.i]) && Math.abs(p.price - lastLow.price) <= eqTol * atr[p.i]) {
            out.liq.push({ i1: lastLow.i, i2: p.i, price: (p.price + lastLow.price) / 2, kind: 'EQL' });
          }
        }
        if (label) out.swings.push({ i: p.i, price: p.price, kind: 'low', label });
        lastLow = p;
        levelLow = p;
      }
      if (out.swings.length > MAX_ZONES) out.swings.splice(0, out.swings.length - MAX_ZONES);
      if (out.liq.length > MAX_ZONES) out.liq.splice(0, out.liq.length - MAX_ZONES);
    }

    // A close beyond the last swing level is a break. Against the running trend it is a CHoCH.
    if (levelHigh && i > levelHigh.i && bar.close > levelHigh.price) {
      out.structure.push({ from: levelHigh.i, to: i, price: levelHigh.price, dir: 1, kind: trend < 0 ? 'CHoCH' : 'BOS' });
      addOB(1, levelHigh.i, i);
      trend = 1;
      levelHigh = null;
    }
    if (levelLow && i > levelLow.i && bar.close < levelLow.price) {
      out.structure.push({ from: levelLow.i, to: i, price: levelLow.price, dir: -1, kind: trend > 0 ? 'CHoCH' : 'BOS' });
      addOB(-1, levelLow.i, i);
      trend = -1;
      levelLow = null;
    }
    if (out.structure.length > MAX_STRUCTURE) out.structure.splice(0, out.structure.length - MAX_STRUCTURE);

    // Fair value gap: a three-candle imbalance, optionally filtered by ATR.
    if (i >= 2) {
      const left = bars[i - 2];
      const ref = atr[i];
      if (bar.low > left.high) {
        const size = bar.low - left.high;
        if (!fvgMin || !Number.isFinite(ref) || size >= fvgMin * ref) {
          const zone = { start: i - 2, end: lastIndex, top: bar.low, bottom: left.high, dir: 1, filled: false };
          out.fvgs.push(zone);
          activeFVG.push(zone);
        }
      } else if (bar.high < left.low) {
        const size = left.low - bar.high;
        if (!fvgMin || !Number.isFinite(ref) || size >= fvgMin * ref) {
          const zone = { start: i - 2, end: lastIndex, top: left.low, bottom: bar.high, dir: -1, filled: false };
          out.fvgs.push(zone);
          activeFVG.push(zone);
        }
      }
      if (out.fvgs.length > MAX_ZONES) out.fvgs.splice(0, out.fvgs.length - MAX_ZONES);
    }
  }

  return out;
}

const RGBA_CACHE = new Map();
const rgba = (hex, a) => {
  const key = `${hex}:${a}`;
  let out = RGBA_CACHE.get(key);
  if (!out) {
    const v = hex.replace('#', '');
    out = `rgba(${parseInt(v.slice(0, 2), 16)}, ${parseInt(v.slice(2, 4), 16)}, ${parseInt(v.slice(4, 6), 16)}, ${a})`;
    RGBA_CACHE.set(key, out);
  }
  return out;
};

/** Canvas overlay for smcCompute's data. Zones are drawn under the candles, labels above. */
export class SMCOverlay {
  constructor(getData, getParams) {
    this.getData = getData;
    this.getParams = getParams;
    this.chart = null;
    this.series = null;
    this.hidden = false;
    this._request = null;
    this._views = [
      { zOrder: () => 'bottom', renderer: () => ({ draw: (target) => this.drawZones(target) }) },
      { zOrder: () => 'top', renderer: () => ({ draw: (target) => this.drawMarks(target) }) },
    ];
  }

  attached({ chart, series, requestUpdate }) {
    this.chart = chart;
    this.series = series;
    this._request = requestUpdate;
  }

  detached() {
    this.chart = null;
    this.series = null;
    this._request = null;
  }

  updateAllViews() {}
  paneViews() { return this._views; }
  requestUpdate() { this._request?.(); }
  setHidden(on) { this.hidden = !!on; this._request?.(); }

  /** Visible range and helpers shared by both layers; null when there is nothing to draw. */
  _frame() {
    if (this.hidden || !this.chart || !this.series) return null;
    const data = this.getData?.();
    if (!data) return null;
    const range = this.chart.timeScale().getVisibleLogicalRange();
    if (!range) return null;
    return { data, range, from: Math.floor(range.from) - 2, to: Math.ceil(range.to) + 2 };
  }

  _box(ctx, x1, x2, top, bottom, fill, stroke, dashed) {
    if (x1 == null || x2 == null || top == null || bottom == null) return;
    const x = Math.min(x1, x2);
    const w = Math.max(1, Math.abs(x2 - x1));
    const y = Math.min(top, bottom);
    const h = Math.max(1, Math.abs(bottom - top));
    if (h < 1.2) return;
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, w, h);
    if (stroke) {
      ctx.save();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1;
      if (dashed) ctx.setLineDash([3, 3]);
      ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, w - 1), Math.max(1, h - 1));
      ctx.restore();
    }
  }

  drawZones(target) {
    const frame = this._frame();
    if (!frame) return;
    const { data, from, to } = frame;
    const p = this.getParams?.() || {};
    const ts = this.chart.timeScale();
    const barSpacing = ts.options()?.barSpacing || 6;
    const pad = barSpacing * 0.42;

    target.useMediaCoordinateSpace(({ context: ctx }) => {
      if (p.showFVG !== false) {
        for (const z of data.fvgs) {
          if (z.filled && !p.showMitigated) continue;
          if (z.end < from || z.start > to) continue;
          const x1 = ts.logicalToCoordinate(z.start);
          const x2 = ts.logicalToCoordinate(z.end);
          if (x1 == null || x2 == null) continue;
          const top = this.series.priceToCoordinate(z.top);
          const bottom = this.series.priceToCoordinate(z.bottom);
          if (top == null || bottom == null) continue;
          const c = z.dir > 0 ? BULL : BEAR;
          this._box(ctx, x1 - pad, x2 + pad, top, bottom,
            rgba(c, z.filled ? 0.035 : 0.09), rgba(c, z.filled ? 0.18 : 0.38), true);
        }
      }
      if (p.showOrderBlocks !== false) {
        for (const z of data.obs) {
          if (z.mitigated && !p.showMitigated) continue;
          if (z.end < from || z.start > to) continue;
          const x1 = ts.logicalToCoordinate(z.start);
          const x2 = ts.logicalToCoordinate(z.end);
          if (x1 == null || x2 == null) continue;
          const top = this.series.priceToCoordinate(z.top);
          const bottom = this.series.priceToCoordinate(z.bottom);
          if (top == null || bottom == null) continue;
          const c = z.dir > 0 ? BULL : BEAR;
          this._box(ctx, x1 - pad, x2 + pad, top, bottom,
            rgba(c, z.mitigated ? 0.05 : 0.14), rgba(c, z.mitigated ? 0.22 : 0.58), false);
        }
      }
    });
  }

  drawMarks(target) {
    const frame = this._frame();
    if (!frame) return;
    const { data, from, to } = frame;
    const p = this.getParams?.() || {};
    const ts = this.chart.timeScale();
    const barSpacing = ts.options()?.barSpacing || 6;

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const tag = (x, y, text, bg, fg = '#FFFFFF') => {
        if (x == null || y == null) return;
        const w = ctx.measureText(text).width + 10;
        const bx = x - w / 2;
        const by = y - 16;
        // Skip offscreen labels so BOS/CHoCH badges never smear horizontally along the top/bottom edge.
        if (bx + w < 0 || bx > mediaSize.width || by + 16 < 0 || by > mediaSize.height) return;
        ctx.fillStyle = bg;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(bx, by, w, 15, 3);
        else ctx.rect(bx, by, w, 15);
        ctx.fill();
        ctx.fillStyle = fg;
        ctx.fillText(text, bx + 5, by + 7.6);
      };

      ctx.font = '600 9.5px Manrope, system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';

      if (p.showStructure !== false) {
        ctx.lineWidth = 1;
        for (const e of data.structure) {
          if (e.to < from || e.from > to) continue;
          const x1 = ts.logicalToCoordinate(e.from);
          const x2 = ts.logicalToCoordinate(e.to);
          const y = this.series.priceToCoordinate(e.price);
          if (x1 == null || x2 == null || y == null || y < -16 || y > mediaSize.height + 16) continue;
          const c = e.dir > 0 ? BULL : BEAR;
          ctx.strokeStyle = rgba(c, 0.72);
          ctx.setLineDash(e.kind === 'CHoCH' ? [4, 3] : []);
          ctx.beginPath();
          ctx.moveTo(x1, y);
          ctx.lineTo(x2, y);
          ctx.stroke();
          tag(x2, e.dir > 0 ? y - 2 : y + 18, e.kind, rgba(c, 0.92));
        }
        ctx.setLineDash([]);
      }

      if (p.showLiquidity !== false) {
        ctx.lineWidth = 1;
        ctx.strokeStyle = rgba(MUTED, 0.65);
        ctx.setLineDash([2, 3]);
        for (const q of data.liq) {
          if (q.i2 < from || q.i1 > to) continue;
          const x1 = ts.logicalToCoordinate(q.i1);
          const x2 = ts.logicalToCoordinate(q.i2);
          const y = this.series.priceToCoordinate(q.price);
          if (x1 == null || x2 == null || y == null || y < -16 || y > mediaSize.height + 16) continue;
          ctx.beginPath();
          ctx.moveTo(x1, y);
          ctx.lineTo(x2 + barSpacing * 0.5, y);
          ctx.stroke();
          tag(x2, y - 2, q.kind, rgba(MUTED, 0.88));
        }
        ctx.setLineDash([]);
      }

      if (p.showSwings !== false) {
        ctx.font = '600 9px Manrope, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = rgba(MUTED, 0.92);
        for (const s of data.swings) {
          if (s.i < from || s.i > to) continue;
          const x = ts.logicalToCoordinate(s.i);
          const y = this.series.priceToCoordinate(s.price);
          if (x == null || y == null || x < -20 || x > mediaSize.width + 20 || y < -12 || y > mediaSize.height + 12) continue;
          ctx.fillText(s.label, x, s.kind === 'high' ? y - 9 : y + 10);
        }
      }
    });
  }
}
