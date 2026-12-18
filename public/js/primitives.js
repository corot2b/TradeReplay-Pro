// Custom canvas pieces drawn through the chart library's plugin interface.

import { t } from './i18n.js';
import { multiEnd } from './timeframes.js';
import { dateParts } from './chart-settings.js';

const DAY = 86400;

/**
 * Shades the area between two value arrays (e.g. Bollinger upper/lower, Ichimoku cloud).
 * getArrays() returns { a, b } aligned with the chart's bars (logical index = bar index).
 * fill: { color } or { colors: [whenAAboveB, whenBAboveA] }.
 */
export class BandFill {
  constructor(getArrays, fill) {
    this.getArrays = getArrays;
    this.fill = fill;
    this.chart = null;
    this.series = null;
    this.hidden = false;
    this._request = null;
    this._views = [{ zOrder: () => 'bottom', renderer: () => ({ draw: (t) => this.draw(t) }) }];
  }

  attached({ chart, series, requestUpdate }) { this.chart = chart; this.series = series; this._request = requestUpdate; }
  detached() { this.chart = null; this.series = null; this._request = null; }
  updateAllViews() {}
  paneViews() { return this._views; }

  /** Hidden bands draw nothing (the indicator's eye button); the chart redraws right away. */
  setHidden(on) { this.hidden = on; this._request?.(); }

  draw(target) {
    const arrays = this.hidden ? null : this.getArrays();
    if (!arrays || !this.series || !this.chart) return;
    const { a, b } = arrays;
    const ts = this.chart.timeScale();
    const range = ts.getVisibleLogicalRange();
    if (!range || !a?.length) return;
    const from = Math.max(0, Math.floor(range.from) - 1);
    const to = Math.min(a.length - 1, Math.ceil(range.to) + 1);
    target.useMediaCoordinateSpace(({ context: ctx }) => {
      let run = [], runColor = null;
      const flush = () => {
        if (run.length > 1) {
          ctx.beginPath();
          run.forEach(([x, ya], k) => (k ? ctx.lineTo(x, ya) : ctx.moveTo(x, ya)));
          for (let k = run.length - 1; k >= 0; k--) ctx.lineTo(run[k][0], run[k][2]);
          ctx.closePath();
          ctx.fillStyle = runColor;
          ctx.fill();
        }
        run = [];
      };
      for (let i = from; i <= to; i++) {
        const va = a[i], vb = b[i];
        if (!Number.isFinite(va) || !Number.isFinite(vb)) { flush(); runColor = null; continue; }
        const x = ts.logicalToCoordinate(i);
        const ya = this.series.priceToCoordinate(va), yb = this.series.priceToCoordinate(vb);
        if (x == null || ya == null || yb == null) { flush(); continue; }
        const color = this.fill.colors ? (va >= vb ? this.fill.colors[0] : this.fill.colors[1]) : this.fill.color;
        if (runColor && color !== runColor) {
          const last = run[run.length - 1];
          flush();
          if (last) run.push(last); // keep the band continuous where the colour switches
        }
        runColor = color;
        run.push([x, ya, yb]);
      }
      flush();
    });
  }
}

/**
 * Dashed lines from each backtest trade's entry to its exit (green for wins, red for losses).
 * getData() returns { trades: [{ ei, ep, xi, xp, win }] } with bar indexes and prices.
 */
export class TradeLines {
  constructor(getData) {
    this.getData = getData;
    this.chart = null;
    this.series = null;
    this.hidden = false;
    this._request = null;
    this._views = [{ zOrder: () => 'normal', renderer: () => ({ draw: (t) => this.draw(t) }) }];
  }

  attached({ chart, series, requestUpdate }) { this.chart = chart; this.series = series; this._request = requestUpdate; }
  detached() { this.chart = null; this.series = null; this._request = null; }
  updateAllViews() {}
  paneViews() { return this._views; }

  setHidden(on) { this.hidden = on; this._request?.(); }

  draw(target) {
    const data = this.hidden ? null : this.getData();
    if (!data || !this.chart || !this.series) return;
    const ts = this.chart.timeScale();
    const range = ts.getVisibleLogicalRange();
    if (!range) return;
    target.useMediaCoordinateSpace(({ context: ctx }) => {
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      for (const t of data.trades) {
        if (t.xi < range.from - 1 || t.ei > range.to + 1) continue;
        const x1 = ts.logicalToCoordinate(t.ei), x2 = ts.logicalToCoordinate(t.xi);
        const y1 = this.series.priceToCoordinate(t.ep), y2 = this.series.priceToCoordinate(t.xp);
        if (x1 == null || x2 == null || y1 == null || y2 == null) continue;
        ctx.strokeStyle = t.win ? 'rgba(52, 184, 134, 0.85)' : 'rgba(236, 82, 70, 0.85)';
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    });
  }
}

function fmtRemaining(s) {
  s = Math.max(0, Math.floor(s));
  const d = Math.floor(s / DAY), h = Math.floor((s % DAY) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  if (d > 0) return t('chart.countdownDays', { d, h });
  if (h > 0) return `${h}:${pad(m)}:${pad(sec)}`;
  return `${pad(m)}:${pad(sec)}`;
}

/** Time left until the current bar closes, shown under the last-price label (like most trading terminals). */
export class Countdown {
  constructor(view, colors) {
    this.view = view;
    this.colors = colors; // { up, down }
    this.series = null;
    this.request = null;
    this.text = '';
    this.visible = false;
    this.enabled = true;
    this.color = colors.up;
    this.timer = null;
    this._axis = [{
      coordinate: () => this.y(),
      text: () => this.text,
      textColor: () => '#FFFFFF',
      backColor: () => this.color,
      visible: () => this.visible,
      tickVisible: () => false,
    }];
  }

  setEnabled(on) {
    this.enabled = !!on;
    this.tick();
  }

  attached({ series, requestUpdate }) {
    this.series = series;
    this.request = requestUpdate;
    this.timer = setInterval(() => this.tick(), 1000);
    this.tick();
  }

  detached() {
    clearInterval(this.timer);
    this.series = null;
    this.request = null;
  }

  updateAllViews() {}
  priceAxisViews() { return this._axis; }

  tick() {
    const v = this.view;
    const last = v.lastBar;
    const tf = v.tf;
    // Stock daily bars end at the session close, not midnight, so only count down where that holds.
    const show = !!(this.enabled && last && v.feed && (!tf.daily || v.isCrypto));
    let remaining = -1;
    if (show) {
      let end = last.time + tf.sec;
      if (tf.daily && tf.n > 1) end = multiEnd(last.time, tf);
      else if (tf.id === '1M') {
        const d = new Date(last.time * 1000);
        end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000;
      }
      // Intraday bars know their own instant; older ones only have chart time, so they use today's offset.
      remaining = !tf.daily && Number.isFinite(last.utcTime)
        ? last.utcTime + tf.sec - Date.now() / 1000
        : end - (Date.now() / 1000 + (v.meta.tzOffset || 0));
    }
    const visible = show && remaining > 0 && remaining <= tf.sec + 60;
    const text = visible ? fmtRemaining(remaining) : '';
    const color = last && last.close >= last.open ? this.colors.up : this.colors.down;
    if (visible !== this.visible || text !== this.text || color !== this.color) {
      this.visible = visible;
      this.text = text;
      this.color = color;
      this.request?.();
    }
  }

  y() {
    const last = this.view.lastBar;
    const c = last && this.series ? this.series.priceToCoordinate(this.view.mainValueAt(this.view.bars.length - 1)) : null;
    return c == null ? -100 : c + 17;
  }
}

const SESSION_TZ_MINUTES = {
  UTC: 0,
  'New York (-5)': -300,
  'New York (-4)': -240,
  'London (+1)': 60,
  'IST (+5:30)': 330,
  'Tokyo (+9)': 540,
  'Sydney (+10)': 600,
};

export function parseSessionHours(str) {
  const m = /^\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\s*$/.exec(String(str || ''));
  if (!m) return null;
  const sh = Number(m[1]), sm = Number(m[2]), eh = Number(m[3]), em = Number(m[4]);
  if (sh > 23 || eh > 24 || sm > 59 || em > 59) return null;
  return { startMin: sh * 60 + sm, endMin: (eh * 60 + em) % 1440 };
}

function hexToRgb(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return [245, 158, 11];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function sessionConfig(params = {}, tzOffsetSec = 0) {
  const offMin = params.timezone === 'Chart'
    ? Math.round((tzOffsetSec || 0) / 60)
    : (SESSION_TZ_MINUTES[params.timezone] ?? 0);

  const defs = [
    params.asiaOn !== false && { id: 'asia', label: params.asiaLabel || 'Asia', hours: parseSessionHours(params.asiaHours || '00:00-09:00'), color: params.asiaColor || '#22c55e' },
    params.londonOn !== false && { id: 'london', label: params.londonLabel || 'London', hours: parseSessionHours(params.londonHours || '08:00-17:00'), color: params.londonColor || '#3b82f6' },
    params.nyOn !== false && { id: 'ny', label: params.nyLabel || 'New York', hours: parseSessionHours(params.nyHours || '13:00-22:00'), color: params.nyColor || '#f59e0b' },
    params.sydneyOn === true && { id: 'sydney', label: params.sydneyLabel || 'Sydney', hours: parseSessionHours(params.sydneyHours || '21:00-06:00'), color: params.sydneyColor || '#a855f7' },
  ].filter((d) => d && d.hours);
  return { offMin, defs };
}

export function computeSessionBoxes(bars, params = {}, tzOffsetSec = 0, tfSec = 900) {
  if (!Array.isArray(bars) || !bars.length || tfSec >= DAY) return [];
  const { offMin, defs } = sessionConfig(params, tzOffsetSec);

  const boxes = [];
  for (const d of defs) {
    const { startMin, endMin } = d.hours;
    const wraps = startMin > endMin;
    let cur = null;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const utcSec = Number(b.time) - (tzOffsetSec || 0);
      const localSec = utcSec + offMin * 60;
      const dayIdx = Math.floor(localSec / DAY);
      const minOfDay = Math.floor(((localSec % DAY) + DAY) % DAY / 60);
      const inside = wraps
        ? (minOfDay >= startMin || minOfDay < endMin)
        : (startMin === endMin ? true : (minOfDay >= startMin && minOfDay < endMin));
      if (!inside) {
        if (cur) { boxes.push(cur); cur = null; }
        continue;
      }
      const keyDay = wraps && minOfDay < endMin ? dayIdx - 1 : dayIdx;
      const key = `${d.id}:${keyDay}`;
      const hi = Number(b.high ?? b.close ?? 0);
      const lo = Number(b.low ?? b.close ?? 0);
      if (cur && cur.key === key) {
        cur.endIdx = i;
        if (hi > cur.high) cur.high = hi;
        if (lo < cur.low) cur.low = lo;
      } else {
        if (cur) boxes.push(cur);
        cur = { key, id: d.id, label: d.label, color: d.color, startIdx: i, endIdx: i, high: hi, low: lo };
      }
    }
    if (cur) boxes.push(cur);
  }
  return boxes;
}

/**
 * Draws customizable Asia / London / New York / Sydney trading session ranges or vertical highlights.
 * getData() returns { bars, params, tzOffset, tfSec }.
 */
export class SessionZones {
  constructor(getData) {
    this.getData = getData;
    this.chart = null;
    this.series = null;
    this.hidden = false;
    this._request = null;
    this._cacheKey = '';
    this._boxes = [];
    this._views = [{ zOrder: () => 'bottom', renderer: () => ({ draw: (t) => this.draw(t) }) }];
  }

  attached({ chart, series, requestUpdate }) { this.chart = chart; this.series = series; this._request = requestUpdate; }
  detached() { this.chart = null; this.series = null; this._request = null; }
  updateAllViews() {}
  paneViews() { return this._views; }
  requestUpdate() { this._cacheKey = ''; this._request?.(); }
  setHidden(on) { this.hidden = !!on; this._request?.(); }

  _getBoxes(data) {
    const bars = data.bars || [];
    const last = bars[bars.length - 1];
    const key = `${bars.length}:${last?.time ?? 0}:${last?.high ?? 0}:${last?.low ?? 0}:${data.tzOffset}:${data.tfSec}:${JSON.stringify(data.params || {})}`;
    if (key !== this._cacheKey) {
      this._cacheKey = key;
      this._boxes = computeSessionBoxes(bars, data.params, data.tzOffset, data.tfSec);
    }
    return this._boxes;
  }

  draw(target) {
    if (this.hidden || !this.chart || !this.series) return;
    const data = this.getData?.();
    if (!data?.bars?.length) return;
    const boxes = this._getBoxes(data);
    if (!boxes.length) return;

    const p = data.params || {};
    const ts = this.chart.timeScale();
    const range = ts.getVisibleLogicalRange();
    if (!range) return;

    const fillAlpha = Math.max(0.02, Math.min(0.65, (Number(p.opacity) || 14) / 100));
    const vertical = p.style === 'Vertical';
    const showLabels = p.showLabels !== false;
    const showRange = p.showRange !== false;
    const showMid = !!p.showMid;
    const showBorders = p.showBorders !== false;
    const barSpacing = ts.options()?.barSpacing || 6;
    const padHalf = barSpacing * 0.44;
    const visBoxes = boxes.filter((box) => box.endIdx >= range.from - 2 && box.startIdx <= range.to + 2);
    if (!visBoxes.length) return;
    const densityFade = visBoxes.length > 60 ? Math.max(0.42, 60 / visBoxes.length) : 1;
    const effAlpha = Math.max(0.05, fillAlpha * (vertical ? 0.65 : 1) * densityFade);
    const vLaneY = { asia: 6, london: 24, ny: 42, sydney: 60 };

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const paneH = mediaSize.height;
      for (const box of visBoxes) {
        const xLeftRaw = ts.logicalToCoordinate(box.startIdx);
        const xRightRaw = ts.logicalToCoordinate(box.endIdx);
        if (xLeftRaw == null || xRightRaw == null) continue;
        const x = xLeftRaw - padHalf;
        const w = Math.max(2, xRightRaw - xLeftRaw + padHalf * 2);

        const yTop = vertical ? 2 : this.series.priceToCoordinate(box.high);
        const yBot = vertical ? paneH - 2 : this.series.priceToCoordinate(box.low);
        if (yTop == null || yBot == null) continue;
        const top = Math.min(yTop, yBot);
        const h = Math.max(3, Math.abs(yBot - yTop));

        const [r, g, b] = hexToRgb(box.color);
        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${effAlpha})`;
        ctx.fillRect(x, top, w, h);

        if (showBorders && w >= 8) {
          ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${Math.min(0.85, (fillAlpha + 0.42) * densityFade)})`;
          ctx.lineWidth = 1;
          if (vertical) {
            ctx.save();
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(x + 0.5, top);
            ctx.lineTo(x + 0.5, top + h);
            ctx.moveTo(x + w - 0.5, top);
            ctx.lineTo(x + w - 0.5, top + h);
            ctx.stroke();
            ctx.restore();
          } else {
            ctx.strokeRect(x + 0.5, top + 0.5, Math.max(1, w - 1), Math.max(1, h - 1));
          }
        }

        if (showMid && !vertical && h > 16 && w >= 12) {
          const midY = top + h / 2;
          ctx.save();
          ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${0.55 * densityFade})`;
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(x, midY);
          ctx.lineTo(x + w, midY);
          ctx.stroke();
          ctx.restore();
        }

        if (showLabels && w > 28) {
          const diff = box.high - box.low;
          const diffTxt = diff >= 1 ? diff.toFixed(2) : diff.toFixed(4);
          const tag = showRange && !vertical ? `${box.label} (${diffTxt})` : box.label;
          ctx.save();
          ctx.font = '600 10px Inter, system-ui, sans-serif';
          const tw = ctx.measureText(tag).width;
          const bw = Math.min(w - 4, tw + 10);
          if (bw > 22) {
            const by = Math.max(4, vertical ? (vLaneY[box.id] || 6) : Math.max(4, top - 18));
            ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.9)`;
            ctx.beginPath();
            if (ctx.roundRect) ctx.roundRect(x + 3, by, bw, 16, 4);
            else ctx.rect(x + 3, by, bw, 16);
            ctx.fill();
            ctx.fillStyle = '#090b0f';
            ctx.textBaseline = 'middle';
            ctx.fillText(tag, x + 8, by + 8.5, Math.max(10, bw - 8));
          }
          ctx.restore();
        }
      }
    });
  }
}

export function sessionBreakDayKey(chartTimeSec, tzOffsetSec = 0, tzSetting = 'exchange') {
  if (!tzSetting || tzSetting === 'exchange') return Math.floor(Number(chartTimeSec) / DAY);
  if (tzSetting === 'UTC') return Math.floor((Number(chartTimeSec) - (tzOffsetSec || 0)) / DAY);
  const p = dateParts(chartTimeSec, tzOffsetSec, tzSetting);
  return p.y * 10000 + p.m * 100 + p.d;
}

/**
 * Returns bar indices where a new calendar day starts (so a divider sits between idx - 1 and idx).
 * Intraday timeframes only (< 1D), matching TradingView session breaks.
 */
export function computeSessionBreakIndices(bars, { tzOffset = 0, tfSec = 900, timezone = 'exchange' } = {}) {
  if (!Array.isArray(bars) || bars.length < 2 || tfSec >= DAY) return [];
  const out = [];
  let prevDay = sessionBreakDayKey(bars[0].time, tzOffset, timezone);
  for (let i = 1; i < bars.length; i++) {
    const d = sessionBreakDayKey(bars[i].time, tzOffset, timezone);
    if (d !== prevDay) {
      out.push(i);
      prevDay = d;
    }
  }
  return out;
}

/**
 * Draws TradingView-style vertical session break lines whenever the calendar day changes.
 * getData() returns { bars, tzOffset, tfSec, timezone, enabled, color, style }.
 */
export class SessionBreaks {
  constructor(getData) {
    this.getData = getData;
    this.chart = null;
    this.series = null;
    this._request = null;
    this._cache = null;
    this._views = [{ zOrder: () => 'bottom', renderer: () => ({ draw: (t) => this.draw(t) }) }];
  }

  attached({ chart, series, requestUpdate }) { this.chart = chart; this.series = series; this._request = requestUpdate; }
  detached() { this.chart = null; this.series = null; this._request = null; }
  updateAllViews() {}
  paneViews() { return this._views; }
  requestUpdate() { this._cache = null; this._request?.(); }

  _getIndices(data) {
    const bars = data.bars || [];
    const n = bars.length;
    if (n < 2 || (data.tfSec || 900) >= DAY) {
      this._cache = null;
      return [];
    }
    const tzOffset = data.tzOffset || 0;
    const tfSec = data.tfSec || 900;
    const timezone = data.timezone || 'exchange';
    const firstTime = bars[0].time;
    const lastTime = bars[n - 1].time;
    const c = this._cache;

    if (c && c.firstTime === firstTime && c.tzOffset === tzOffset && c.tfSec === tfSec && c.timezone === timezone) {
      if (c.len === n && c.lastTime === lastTime) return c.indices;
      if (n > c.len && bars[c.len - 1]?.time === c.lastTime) {
        let prevDay = c.lastDayKey;
        for (let i = c.len; i < n; i++) {
          const d = sessionBreakDayKey(bars[i].time, tzOffset, timezone);
          if (d !== prevDay) {
            c.indices.push(i);
            prevDay = d;
          }
        }
        c.len = n;
        c.lastTime = lastTime;
        c.lastDayKey = prevDay;
        return c.indices;
      }
    }

    const indices = computeSessionBreakIndices(bars, { tzOffset, tfSec, timezone });
    const lastDayKey = sessionBreakDayKey(lastTime, tzOffset, timezone);
    this._cache = { len: n, firstTime, lastTime, lastDayKey, tzOffset, tfSec, timezone, indices };
    return indices;
  }

  draw(target) {
    if (!this.chart || !this.series) return;
    const data = this.getData?.();
    if (!data?.enabled || !data.bars?.length || data.bars.length < 2) return;
    const indices = this._getIndices(data);
    if (!indices.length) return;

    const ts = this.chart.timeScale();
    const range = ts.getVisibleLogicalRange();
    if (!range) return;

    const minIdx = Math.max(1, Math.floor(range.from) - 1);
    const maxIdx = Math.min(data.bars.length - 1, Math.ceil(range.to) + 1);
    let lo = 0, hi = indices.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (indices[mid] < minIdx) lo = mid + 1;
      else hi = mid;
    }
    if (lo >= indices.length || indices[lo] > maxIdx) return;

    const dash = data.style === 'solid' ? [] : data.style === 'dashed' ? [5, 4] : [2, 3];
    const halfSpacing = (ts.options()?.barSpacing || 6) * 0.5;

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const h = mediaSize.height;
      ctx.save();
      ctx.strokeStyle = data.color || '#2B3A55';
      ctx.lineWidth = 1;
      ctx.setLineDash(dash);
      ctx.beginPath();
      for (let k = lo; k < indices.length; k++) {
        const idx = indices[k];
        if (idx > maxIdx) break;
        const xPrev = ts.logicalToCoordinate(idx - 1);
        const xCurr = ts.logicalToCoordinate(idx);
        let x;
        if (xPrev != null && xCurr != null) x = (xPrev + xCurr) / 2;
        else if (xCurr != null) x = xCurr - halfSpacing;
        else if (xPrev != null) x = xPrev + halfSpacing;
        else continue;
        const px = Math.round(x) + 0.5;
        ctx.moveTo(px, 0);
        ctx.lineTo(px, h);
      }
      ctx.stroke();
      ctx.restore();
    });
  }
}
