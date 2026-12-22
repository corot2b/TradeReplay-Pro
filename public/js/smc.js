// Smart Money Concepts overlay.
// Strictly non-repainting price-action structure: swing pivots, market structure breaks
// (BOS / CHoCH), displacement-scored order blocks, fair value gaps with 50% CE midlines,
// equal highs / lows, liquidity sweeps, and active premium/discount equilibrium.
// Rendered as crisp institutional hairline typography with collision avoidance so labels
// stay razor sharp across every zoom level.

const BULL = '#089981';
const BEAR = '#F23645';
const MUTED = '#7F8796';
const EQ_COLOR = '#6E7A8E';
const SWEEP_COLOR = '#D99B26';
const MAX_STRUCTURE = 120;
const MAX_ZONES = 300;
const MAX_VISIBLE_STRUCTURE = 42;
const MAX_VISIBLE_SWINGS = 36;

const isNum = Number.isFinite;

/** Wilder-style ATR; used for displacement strength, FVG size filters and equal-level tolerance. */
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
 * All SMC data for a bar series. Each element keeps bar indexes so the overlay projects
 * accurately across any pan/zoom range.
 *
 * - structure: [{ from, to, price, dir, kind: 'BOS' | 'CHoCH', strength }]
 * - obs:       [{ start, end, top, bottom, ce, dir, mitigated, strength }]
 * - fvgs:      [{ start, end, top, bottom, ce, dir, filled, ratio }]
 * - liq:       [{ i1, i2, price, kind: 'EQH' | 'EQL' }]
 * - sweeps:    [{ i, price, level, dir }]
 * - swings:    [{ i, price, kind: 'high' | 'low', label: 'HH' | 'HL' | 'LH' | 'LL' }]
 * - range:     { high, low, eq, highIdx, lowIdx } | null
 */
export function smcCompute(bars, params = {}) {
  const n = bars.length;
  const lastIndex = Math.max(0, n - 1);
  const lastTime = n ? bars[lastIndex]?.time : null;
  const activeDay = isNum(lastTime) ? Math.floor(lastTime / 86400) : null;
  let dayStartIdx = 0;
  if (activeDay != null) {
    dayStartIdx = lastIndex;
    while (dayStartIdx > 0 && isNum(bars[dayStartIdx - 1]?.time) && Math.floor(bars[dayStartIdx - 1].time / 86400) === activeDay) {
      dayStartIdx--;
    }
  }
  const out = { structure: [], obs: [], fvgs: [], liq: [], sweeps: [], swings: [], range: null, dayRange: null, lastIndex, activeDay, dayStartIdx };
  if (n < 5) return out;

  const len = intParam(params.swingLength, 10, 2, 100);
  const fvgMin = Math.max(0, Number(params.fvgMinAtr) || 0);
  const eqTol = Math.max(0.01, Math.min(5, Number(params.liquidityTolerance) || 0.1));
  const atr = atrLocal(bars, 14);

  // Confirmed swing pivots (known only once i + len has closed). Tied highs/lows keep the
  // earliest bar so flat double-tops/bottoms on fixed-tick symbols never vanish silently.
  const pivots = [];
  for (let i = len; i < n - len; i++) {
    let high = true;
    let low = true;
    for (let j = i - len; j <= i + len; j++) {
      if (j === i) continue;
      if (j < i ? bars[j].high >= bars[i].high : bars[j].high > bars[i].high) high = false;
      if (j < i ? bars[j].low <= bars[i].low : bars[j].low < bars[i].low) low = false;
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
  let sweptHighIdx = -1;
  let sweptLowIdx = -1;
  let trend = 0;
  const activeOB = [];
  const activeFVG = [];

  const addOB = (dir, pivotIdx, breakIdx, strength) => {
    const from = Math.max(0, Math.max(pivotIdx, breakIdx - 20));
    for (let j = breakIdx - 1; j >= from; j--) {
      const c = bars[j];
      const bearish = c.close < c.open;
      const bullish = c.close > c.open;
      if (dir === 1 ? !bearish : !bullish) continue;
      const top = Math.max(c.open, c.close);
      const bottom = Math.min(c.open, c.close);
      if (!(top > bottom)) continue;
      const zone = {
        start: j,
        end: lastIndex,
        top,
        bottom,
        ce: (top + bottom) * 0.5,
        dir,
        mitigated: false,
        strength,
      };
      out.obs.push(zone);
      activeOB.push(zone);
      if (out.obs.length > MAX_ZONES) out.obs.splice(0, out.obs.length - MAX_ZONES);
      return;
    }
  };

  for (let i = 0; i < n; i++) {
    const bar = bars[i];
    const refAtr = isNum(atr[i]) && atr[i] > 0 ? atr[i] : 0;

    // Mitigate zones once price crosses through their far edge.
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

    while (pi < pivots.length && pivots[pi].confirm <= i) {
      const p = pivots[pi++];
      if (p.kind === 'high') {
        let label = null;
        if (lastHigh) {
          if (p.price > lastHigh.price) label = 'HH';
          else if (p.price < lastHigh.price) label = 'LH';
          if (isNum(atr[p.i]) && Math.abs(p.price - lastHigh.price) <= eqTol * atr[p.i]) {
            out.liq.push({ i1: lastHigh.i, i2: p.i, price: (p.price + lastHigh.price) * 0.5, kind: 'EQH' });
          }
        }
        if (label) out.swings.push({ i: p.i, price: p.price, kind: 'high', label });
        lastHigh = p;
        levelHigh = p;
        sweptHighIdx = -1;
      } else {
        let label = null;
        if (lastLow) {
          if (p.price < lastLow.price) label = 'LL';
          else if (p.price > lastLow.price) label = 'HL';
          if (isNum(atr[p.i]) && Math.abs(p.price - lastLow.price) <= eqTol * atr[p.i]) {
            out.liq.push({ i1: lastLow.i, i2: p.i, price: (p.price + lastLow.price) * 0.5, kind: 'EQL' });
          }
        }
        if (label) out.swings.push({ i: p.i, price: p.price, kind: 'low', label });
        lastLow = p;
        levelLow = p;
        sweptLowIdx = -1;
      }
      if (out.swings.length > MAX_ZONES) out.swings.splice(0, out.swings.length - MAX_ZONES);
      if (out.liq.length > MAX_ZONES) out.liq.splice(0, out.liq.length - MAX_ZONES);
    }

    // Wick sweep beyond swing high/low that rejects back inside before a body break.
    if (levelHigh && i > levelHigh.i && sweptHighIdx !== levelHigh.i && bar.high > levelHigh.price && bar.close <= levelHigh.price) {
      out.sweeps.push({ i, price: bar.high, level: levelHigh.price, dir: -1 });
      sweptHighIdx = levelHigh.i;
      if (out.sweeps.length > MAX_ZONES) out.sweeps.splice(0, out.sweeps.length - MAX_ZONES);
    }
    if (levelLow && i > levelLow.i && sweptLowIdx !== levelLow.i && bar.low < levelLow.price && bar.close >= levelLow.price) {
      out.sweeps.push({ i, price: bar.low, level: levelLow.price, dir: 1 });
      sweptLowIdx = levelLow.i;
      if (out.sweeps.length > MAX_ZONES) out.sweeps.splice(0, out.sweeps.length - MAX_ZONES);
    }

    // Body close beyond active swing level confirms BOS or CHoCH.
    if (levelHigh && i > levelHigh.i && bar.close > levelHigh.price) {
      const bodyMove = Math.abs(bar.close - bar.open);
      const strength = refAtr > 0 ? Math.min(4, bodyMove / refAtr) : 1;
      out.structure.push({ from: levelHigh.i, to: i, price: levelHigh.price, dir: 1, kind: trend < 0 ? 'CHoCH' : 'BOS', strength });
      addOB(1, levelHigh.i, i, strength);
      trend = 1;
      levelHigh = null;
    }
    if (levelLow && i > levelLow.i && bar.close < levelLow.price) {
      const bodyMove = Math.abs(bar.close - bar.open);
      const strength = refAtr > 0 ? Math.min(4, bodyMove / refAtr) : 1;
      out.structure.push({ from: levelLow.i, to: i, price: levelLow.price, dir: -1, kind: trend > 0 ? 'CHoCH' : 'BOS', strength });
      addOB(-1, levelLow.i, i, strength);
      trend = -1;
      levelLow = null;
    }
    if (out.structure.length > MAX_STRUCTURE) out.structure.splice(0, out.structure.length - MAX_STRUCTURE);

    // Three-candle Fair Value Gap with Consequent Encroachment midpoint.
    if (i >= 2) {
      const left = bars[i - 2];
      if (bar.low > left.high) {
        const size = bar.low - left.high;
        const ratio = refAtr > 0 ? size / refAtr : 1;
        if (!fvgMin || !refAtr || ratio >= fvgMin) {
          const zone = { start: i - 2, end: lastIndex, top: bar.low, bottom: left.high, ce: (bar.low + left.high) * 0.5, dir: 1, filled: false, ratio };
          out.fvgs.push(zone);
          activeFVG.push(zone);
        }
      } else if (bar.high < left.low) {
        const size = left.low - bar.high;
        const ratio = refAtr > 0 ? size / refAtr : 1;
        if (!fvgMin || !refAtr || ratio >= fvgMin) {
          const zone = { start: i - 2, end: lastIndex, top: left.low, bottom: bar.high, ce: (left.low + bar.high) * 0.5, dir: -1, filled: false, ratio };
          out.fvgs.push(zone);
          activeFVG.push(zone);
        }
      }
      if (out.fvgs.length > MAX_ZONES) out.fvgs.splice(0, out.fvgs.length - MAX_ZONES);
    }
  }

  // Active dealing range between the latest confirmed swing high and swing low.
  if (lastHigh && lastLow && lastHigh.price > lastLow.price) {
    out.range = {
      high: lastHigh.price,
      low: lastLow.price,
      eq: (lastHigh.price + lastLow.price) * 0.5,
      highIdx: lastHigh.i,
      lowIdx: lastLow.i,
    };
  }

  // Current active session day's dealing range (for currentDayOnly mode).
  if (activeDay != null && dayStartIdx <= lastIndex) {
    let dHigh = -Infinity, dLow = Infinity, dHighIdx = dayStartIdx, dLowIdx = dayStartIdx;
    for (let i = dayStartIdx; i <= lastIndex; i++) {
      const b = bars[i];
      if (!b) continue;
      if (isNum(b.high) && b.high > dHigh) { dHigh = b.high; dHighIdx = i; }
      if (isNum(b.low) && b.low < dLow) { dLow = b.low; dLowIdx = i; }
    }
    if (isNum(dHigh) && isNum(dLow) && dHigh > dLow) {
      out.dayRange = {
        high: dHigh,
        low: dLow,
        eq: (dHigh + dLow) * 0.5,
        highIdx: dHighIdx,
        lowIdx: dLowIdx,
      };
    }
  }

  return out;
}

const RGBA_CACHE = new Map();
const rgba = (hex, a) => {
  const key = `${hex}:${a}`;
  let out = RGBA_CACHE.get(key);
  if (!out) {
    let raw = String(hex || '').replace('#', '').trim();
    if (raw.length === 3) raw = raw.split('').map((c) => c + c).join('');
    if (!/^[0-9a-f]{6}$/i.test(raw)) return `rgba(127, 135, 150, ${a})`;
    out = `rgba(${parseInt(raw.slice(0, 2), 16)}, ${parseInt(raw.slice(2, 4), 16)}, ${parseInt(raw.slice(4, 6), 16)}, ${a})`;
    if (RGBA_CACHE.size > 256) RGBA_CACHE.clear();
    RGBA_CACHE.set(key, out);
  }
  return out;
};

const isDarkColor = (color) => {
  const raw = String(color || '').replace('#', '').trim();
  const hex = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
  if (!/^[0-9a-f]{6}$/i.test(hex)) return true;
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return (r * 0.299 + g * 0.587 + b * 0.114) < 128;
};

const overlaps = (placed, x1, y1, x2, y2) => {
  for (let i = 0; i < placed.length; i++) {
    const r = placed[i];
    if (x1 < r[2] && x2 > r[0] && y1 < r[3] && y2 > r[1]) return true;
  }
  return false;
};

/** Canvas overlay for smcCompute's data. Zones draw under candles, clean hairline marks above. */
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

  _frame() {
    if (this.hidden || !this.chart || !this.series) return null;
    const data = this.getData?.();
    if (!data) return null;
    const range = this.chart.timeScale().getVisibleLogicalRange();
    if (!range) return null;
    const bg = this.chart.options?.()?.layout?.background?.color || '#0e1014';
    return {
      data,
      range,
      from: Math.floor(range.from) - 2,
      to: Math.ceil(range.to) + 2,
      bg,
      dark: isDarkColor(bg),
    };
  }

  _drawZone(ctx, mediaWidth, x1, x2, top, bottom, ceY, baseColor, { isOb, muted, label }) {
    if (x1 == null || x2 == null || top == null || bottom == null) return;
    const x = Math.max(-2, Math.min(x1, x2));
    const right = Math.min(mediaWidth + 2, Math.max(x1, x2));
    const w = right - x;
    if (w < 2) return;
    const y = Math.min(top, bottom);
    const h = Math.max(1, Math.abs(bottom - top));
    if (h < 1.2) return;

    // Soft translucent institutional fill.
    ctx.fillStyle = rgba(baseColor, muted ? (isOb ? 0.035 : 0.025) : (isOb ? 0.13 : 0.075));
    ctx.fillRect(x, y, w, h);

    // Subtle crisp border + stronger 2px left anchor bar for active Order Blocks.
    ctx.strokeStyle = rgba(baseColor, muted ? 0.14 : (isOb ? 0.36 : 0.24));
    ctx.lineWidth = 1;
    if (!isOb && !muted) ctx.setLineDash([3, 3]);
    else ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(x, y + 0.5);
    ctx.lineTo(right, y + 0.5);
    ctx.moveTo(x, y + h - 0.5);
    ctx.lineTo(right, y + h - 0.5);
    ctx.stroke();
    ctx.setLineDash([]);

    if (isOb && !muted && x1 >= -2) {
      ctx.fillStyle = rgba(baseColor, 0.72);
      ctx.fillRect(x, y, Math.min(2.5, w), h);
    }

    // Consequent Encroachment (50% equilibrium midline) inside active zones.
    if (!muted && ceY != null && h >= 10 && w >= 18) {
      ctx.strokeStyle = rgba(baseColor, isOb ? 0.32 : 0.38);
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      const my = Math.round(ceY) + 0.5;
      ctx.moveTo(x, my);
      ctx.lineTo(right, my);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Flush-right crisp micro label inside taller visible zones.
    if (label && h >= 14 && w >= 42) {
      ctx.font = '600 9px "JetBrains Mono", ui-monospace, monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = rgba(baseColor, muted ? 0.36 : 0.78);
      ctx.fillText(label, right - 5, y + Math.min(h * 0.5, 9));
    }
  }

  drawZones(target) {
    const frame = this._frame();
    if (!frame) return;
    const { data, from, to, dark } = frame;
    const p = this.getParams?.() || {};
    const currentDayOnly = p.currentDayOnly !== false;
    const dayStart = currentDayOnly && isNum(data.dayStartIdx) ? data.dayStartIdx : 0;
    const ts = this.chart.timeScale();
    const barSpacing = ts.options()?.barSpacing || 6;
    const pad = barSpacing * 0.42;

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      // Active dealing-range Equilibrium (50%) + subtle Premium/Discount shading.
      const eqRange = currentDayOnly ? data.dayRange : data.range;
      if (p.showEquilibrium === true && eqRange) {
        const r = eqRange;
        const startIdx = Math.min(r.highIdx, r.lowIdx);
        const x1 = Math.max(0, ts.logicalToCoordinate(startIdx) ?? 0);
        const yHigh = this.series.priceToCoordinate(r.high);
        const yLow = this.series.priceToCoordinate(r.low);
        const yEq = this.series.priceToCoordinate(r.eq);
        if (yHigh != null && yLow != null && yEq != null && x1 < mediaSize.width - 12) {
          ctx.fillStyle = rgba(BEAR, dark ? 0.025 : 0.02);
          ctx.fillRect(x1, Math.min(yHigh, yEq), mediaSize.width - x1, Math.abs(yEq - yHigh));
          ctx.fillStyle = rgba(BULL, dark ? 0.025 : 0.02);
          ctx.fillRect(x1, Math.min(yEq, yLow), mediaSize.width - x1, Math.abs(yLow - yEq));

          ctx.strokeStyle = rgba(EQ_COLOR, 0.42);
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          const ey = Math.round(yEq) + 0.5;
          ctx.moveTo(x1, ey);
          ctx.lineTo(mediaSize.width, ey);
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.font = '600 9px "JetBrains Mono", ui-monospace, monospace';
          ctx.textAlign = 'right';
          ctx.textBaseline = 'bottom';
          ctx.fillStyle = rgba(EQ_COLOR, 0.78);
          if (ey > 12 && ey < mediaSize.height - 6) ctx.fillText('EQ 50%', mediaSize.width - 6, ey - 3);
        }
      }

      if (p.showFVG !== false) {
        for (const z of data.fvgs) {
          if (currentDayOnly && z.start < dayStart) continue;
          if (z.filled && !p.showMitigated) continue;
          if (z.end < from || z.start > to) continue;
          const x1 = ts.logicalToCoordinate(z.start);
          const x2 = ts.logicalToCoordinate(z.end);
          if (x1 == null || x2 == null) continue;
          const top = this.series.priceToCoordinate(z.top);
          const bottom = this.series.priceToCoordinate(z.bottom);
          if (top == null || bottom == null) continue;
          const ceY = this.series.priceToCoordinate(z.ce ?? (z.top + z.bottom) * 0.5);
          this._drawZone(ctx, mediaSize.width, x1 - pad, x2 + pad, top, bottom, ceY, z.dir > 0 ? BULL : BEAR, {
            isOb: false,
            muted: !!z.filled,
            label: z.filled ? '' : 'FVG',
          });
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
          const ceY = this.series.priceToCoordinate(z.ce ?? (z.top + z.bottom) * 0.5);
          const strong = isNum(z.strength) && z.strength >= 1.35;
          this._drawZone(ctx, mediaSize.width, x1 - pad, x2 + pad, top, bottom, ceY, z.dir > 0 ? BULL : BEAR, {
            isOb: true,
            muted: !!z.mitigated,
            label: z.mitigated ? '' : (strong ? 'OB+' : 'OB'),
          });
        }
      }
    });
  }

  drawMarks(target) {
    const frame = this._frame();
    if (!frame) return;
    const { data, from, to, bg, dark } = frame;
    const p = this.getParams?.() || {};
    const currentDayOnly = p.currentDayOnly !== false;
    const dayStart = currentDayOnly && isNum(data.dayStartIdx) ? data.dayStartIdx : 0;
    const ts = this.chart.timeScale();
    const barSpacing = ts.options()?.barSpacing || 6;

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const placed = [];
      const haloColor = dark ? rgba(bg, 0.86) : rgba(bg, 0.9);

      // Unboxed hairline label with chart-matched micro halo and collision avoidance.
      const microLabel = (cx, cy, text, fg, priority = false) => {
        if (cx == null || cy == null) return false;
        const tw = ctx.measureText(text).width;
        const x1 = cx - tw * 0.5 - 3;
        const x2 = cx + tw * 0.5 + 3;
        const y1 = cy - 6.5;
        const y2 = cy + 6.5;
        if (x2 < 4 || x1 > mediaSize.width - 4 || y2 < 4 || y1 > mediaSize.height - 4) return false;
        if (!priority && overlaps(placed, x1, y1, x2, y2)) return false;
        ctx.fillStyle = haloColor;
        ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
        ctx.fillStyle = fg;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, cx, cy + 0.3);
        placed.push([x1, y1, x2, y2]);
        return true;
      };

      // Structure breaks (BOS / CHoCH): iterate newest first so recent breaks win collisions.
      if (p.showStructure !== false) {
        ctx.font = '700 9.5px "JetBrains Mono", ui-monospace, monospace';
        ctx.lineWidth = 1;
        let drawn = 0;
        for (let k = data.structure.length - 1; k >= 0 && drawn < MAX_VISIBLE_STRUCTURE; k--) {
          const e = data.structure[k];
          if (currentDayOnly && e.to < dayStart) continue;
          if (e.to < from || e.from > to) continue;
          const x1 = ts.logicalToCoordinate(e.from);
          const x2 = ts.logicalToCoordinate(e.to);
          const y = this.series.priceToCoordinate(e.price);
          if (x1 == null || x2 == null || y == null || y < 8 || y > mediaSize.height - 8) continue;
          const cx1 = Math.max(-4, Math.min(x1, x2));
          const cx2 = Math.min(mediaSize.width + 4, Math.max(x1, x2));
          if (cx2 - cx1 < 10) continue;

          const c = e.dir > 0 ? BULL : BEAR;
          const isChoch = e.kind === 'CHoCH';
          const py = Math.round(y) + 0.5;

          ctx.strokeStyle = rgba(c, isChoch ? 0.84 : 0.64);
          ctx.setLineDash(isChoch ? [4, 3] : []);
          ctx.beginPath();
          ctx.moveTo(cx1, py);
          ctx.lineTo(cx2, py);
          ctx.stroke();
          ctx.setLineDash([]);

          // Tiny origin pivot dot when pivot sits inside the viewport.
          if (x1 >= 2 && x1 <= mediaSize.width - 2) {
            ctx.fillStyle = rgba(c, 0.85);
            ctx.beginPath();
            ctx.arc(x1, py, 2, 0, Math.PI * 2);
            ctx.fill();
          }

          const midX = (Math.max(4, cx1) + Math.min(mediaSize.width - 4, cx2)) * 0.5;
          if (cx2 - cx1 >= 26) {
            microLabel(midX, e.dir > 0 ? py - 7 : py + 8, e.kind, rgba(c, 0.96), isChoch && drawn < 6);
          }
          drawn++;
        }
      }

      // Equal highs / lows (EQH / EQL) — opt-in to keep the chart uncluttered.
      if (p.showLiquidity === true) {
        ctx.font = '600 8.5px "JetBrains Mono", ui-monospace, monospace';
        ctx.lineWidth = 1;
        for (let k = data.liq.length - 1; k >= 0; k--) {
          const q = data.liq[k];
          if (currentDayOnly && q.i2 < dayStart) continue;
          if (q.i2 < from || q.i1 > to) continue;
          const x1 = ts.logicalToCoordinate(q.i1);
          const x2 = ts.logicalToCoordinate(q.i2);
          const y = this.series.priceToCoordinate(q.price);
          if (x1 == null || x2 == null || y == null || y < 8 || y > mediaSize.height - 8) continue;
          const py = Math.round(y) + 0.5;
          ctx.strokeStyle = rgba(MUTED, 0.55);
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.moveTo(Math.max(0, x1), py);
          ctx.lineTo(Math.min(mediaSize.width, x2 + barSpacing * 0.4), py);
          ctx.stroke();
          ctx.setLineDash([]);
          const midX = (Math.max(0, x1) + Math.min(mediaSize.width, x2)) * 0.5;
          microLabel(midX, q.kind === 'EQH' ? py - 7 : py + 8, q.kind, rgba(MUTED, 0.92));
        }

        // Liquidity sweep ticks (wick pierce + close rejection).
        if (Array.isArray(data.sweeps)) {
          for (let k = data.sweeps.length - 1; k >= 0; k--) {
            const sw = data.sweeps[k];
            if (currentDayOnly && sw.i < dayStart) continue;
            if (sw.i < from || sw.i > to) continue;
            const x = ts.logicalToCoordinate(sw.i);
            const y = this.series.priceToCoordinate(sw.price);
            if (x == null || y == null || x < 4 || x > mediaSize.width - 4 || y < 8 || y > mediaSize.height - 8) continue;
            const dy = sw.dir > 0 ? 6 : -6;
            ctx.fillStyle = rgba(SWEEP_COLOR, 0.92);
            ctx.beginPath();
            ctx.moveTo(x, y + dy - 3);
            ctx.lineTo(x + 3, y + dy);
            ctx.lineTo(x, y + dy + 3);
            ctx.lineTo(x - 3, y + dy);
            ctx.closePath();
            ctx.fill();
          }
        }
      }

      // Swing structure points (HH / HL / LH / LL) — opt-in to avoid on-chart text clutter.
      if (p.showSwings === true) {
        ctx.font = '600 8.5px "JetBrains Mono", ui-monospace, monospace';
        let count = 0;
        for (let k = data.swings.length - 1; k >= 0 && count < MAX_VISIBLE_SWINGS; k--) {
          const s = data.swings[k];
          if (currentDayOnly && s.i < dayStart) continue;
          if (s.i < from || s.i > to) continue;
          const x = ts.logicalToCoordinate(s.i);
          const y = this.series.priceToCoordinate(s.price);
          if (x == null || y == null || x < 8 || x > mediaSize.width - 8 || y < 10 || y > mediaSize.height - 10) continue;
          const bullLabel = s.label === 'HH' || s.label === 'HL';
          const fg = rgba(bullLabel ? BULL : BEAR, 0.78);
          if (microLabel(x, s.kind === 'high' ? y - 10 : y + 11, s.label, fg)) count++;
        }
      }
    });
  }
}
