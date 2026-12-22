// Custom canvas pieces drawn through the chart library's plugin interface.

import { t } from './i18n.js';
import { multiEnd } from './timeframes.js';
import { dateParts } from './chart-settings.js';
import { tzOffset as zoneOffset } from './tz.js';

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

function sessionGapThreshold(tfSec) {
  const s = Math.max(60, Number(tfSec) || 900);
  // Catch real market close/reopen rollovers across all intraday timeframes:
  // - 30m/1h/etc.: >=1.5x bar step (catches a 1-hour rollover gap on 30m and 1h charts)
  // - <=15m: >=2x bar step and >=25m (catches 30m/45m/60m rollovers without flagging brief missing ticks)
  return s >= 1800 ? s * 1.5 : Math.max(s * 2, 1500);
}

const ROLLOVER_RE = /(?:^|[:/])(?:XAU|XAG|XPT|XPD|GOLD|SILVER|EURUSD|GBPUSD|USDJPY|USDCHF|USDCAD|AUDUSD|NZDUSD|EURGBP|EURJPY|GBPJPY|AUDJPY|CADJPY|CHFJPY|EURAUD|EURCAD|EURCHF|EURNZD|GBPAUD|GBPCAD|GBPCHF|GBPNZD|AUDCAD|AUDCHF|AUDNZD|NZDCAD|NZDCHF|CADCHF|USDSEK|USDNOK|USDMXN|USDZAR|USDSGD|USDHKD|USDCNH|USDTRY|GC=F|SI=F|HG=F|PL=F|PA=F|CL=F|NG=F|ES=F|NQ=F|YM=F|RTY=F|ZB=F|ZN=F|ZF=F|6E=F|6B=F|6J=F|6A=F|6C=F|6S=F|XAU_USD|XAG_USD)/i;
const CRYPTO_TICKER_RE = /(?:^|[:/])(?:BTC|ETH|SOL|XRP|BNB|DOGE|ADA|LTC|AVAX|LINK|MATIC|DOT|SHIB|SUI|PEPE|ARB|OP)/i;

function isRolloverMarket({ isCrypto = false, symbol = '', type = '' } = {}) {
  if (isCrypto) return false;
  const ty = String(type || '').toLowerCase();
  if (ty.includes('crypto')) return false;
  if (ty === 'currency' || ty === 'forex' || ty === 'future' || ty === 'futures' || ty === 'spot metal' || ty.includes('metal') || ty.includes('fx')) return true;
  const s = String(symbol || '');
  if (/=X$/i.test(s) || /=F$/i.test(s)) return true;
  if (/^OANDA:/i.test(s)) return true;
  if (/^EXNESS:/i.test(s) && !CRYPTO_TICKER_RE.test(s)) return true;
  return ROLLOVER_RE.test(s);
}

function nyTimeInfo(chartTimeSec, tzOffsetSec) {
  const utcSec = Number(chartTimeSec) - (tzOffsetSec || 0);
  const off = zoneOffset('America/New_York', utcSec) ?? -18000;
  const nySec = utcSec + off;
  const nyTradingDay = Math.floor((nySec - 17 * 3600) / DAY);
  const minOfDay = Math.floor((((nySec % DAY) + DAY) % DAY) / 60);
  return { utcSec, off, nySec, nyTradingDay, minOfDay };
}

function isNearNyRollover(prevChartSec, currChartSec, tzOffsetSec) {
  const p = nyTimeInfo(prevChartSec, tzOffsetSec);
  const c = nyTimeInfo(currChartSec, tzOffsetSec);
  if (p.nyTradingDay !== c.nyTradingDay) return true;
  // Catch early/delayed closes around 15:30–19:30 NY
  return (p.minOfDay >= 930 && p.minOfDay <= 1170) || (c.minOfDay >= 930 && c.minOfDay <= 1170);
}

/**
 * Returns session break markers.
 * - For FX, spot metals (XAUUSD/XAGUSD), and futures (GC=F/NQ=F/ES=F/SI=F):
 *   emits actual market close -> reopen gaps (filtering out mid-session data holes),
 *   and fills in the real 17:00 -> 18:00 America/New_York rollover boundary
 *   (22:00/23:00 UTC, 03:30/04:30 IST in winter; 21:00/22:00 UTC, 02:30/03:30 IST in summer)
 *   on feeds that omit the daily gap (e.g. Yahoo FX). Never emits midnight 00:00 lines.
 * - For stocks/ETFs/indices: only emits real close -> open gaps, never midnight 00:00 lines.
 * - For continuous 24/7 crypto markets: falls back to calendar day dividers when there are no gaps.
 */
export function computeSessionBreakIndices(bars, { tzOffset = 0, tfSec = 900, timezone = 'exchange', isCrypto = false, symbol = '', type = '' } = {}) {
  if (!Array.isArray(bars) || bars.length < 2 || tfSec >= DAY) return [];
  const gapThreshold = sessionGapThreshold(tfSec);
  const rollover = isRolloverMarket({ isCrypto, symbol, type });
  const gaps = [];
  for (let i = 1; i < bars.length; i++) {
    const prevT = Number(bars[i - 1].time);
    const currT = Number(bars[i].time);
    const dt = currT - prevT;
    if (!Number.isFinite(dt) || dt < gapThreshold || dt >= 7 * DAY) continue;
    // On FX/metals/futures, ignore mid-session feed holes (<6h) that are nowhere near the daily 17:00-18:00 NY close/open.
    if (rollover && dt < 6 * 3600 && !isNearNyRollover(prevT, currT, tzOffset)) continue;
    gaps.push({ idx: i, kind: 'open', closeIdx: i - 1 });
  }

  if (rollover) {
    // Also mark exact 17:00 -> 18:00 NY daily rollover transitions on feeds that omit the daily gap (e.g. EURUSD=X).
    const out = gaps.slice();
    const gapTimes = gaps.flatMap((g) => [Number(bars[g.idx].time), Number(bars[g.closeIdx].time)]);
    let prevDay = nyTimeInfo(bars[0].time, tzOffset).nyTradingDay;
    for (let i = 1; i < bars.length; i++) {
      const info = nyTimeInfo(bars[i].time, tzOffset);
      if (info.nyTradingDay !== prevDay) {
        const currT = Number(bars[i].time);
        const prevT = Number(bars[i - 1].time);
        // Only add a rollover line if no real gap already sits within 2 hours of this boundary.
        const nearGap = gapTimes.some((gt) => Math.abs(gt - currT) <= 7200 || Math.abs(gt - prevT) <= 7200);
        if (!nearGap && currT - prevT < gapThreshold) {
          // Exact 17:00 NY close boundary for this trading day in chart time.
          const nyRolloverSec = info.nyTradingDay * DAY + 17 * 3600;
          const utcRollover = nyRolloverSec - info.off;
          const closeChartSec = utcRollover + (tzOffset || 0);
          out.push({ idx: i, kind: 'rollover', closeTime: closeChartSec, openTime: closeChartSec + 3600 });
        }
        prevDay = info.nyTradingDay;
      }
    }
    out.sort((a, b) => a.idx - b.idx);
    return out;
  }

  if (gaps.length > 0) return gaps;

  // Non-crypto equities/indices with no gaps in the current slice: do NOT fall back to fake midnight lines.
  if (!isCrypto && !String(type || '').toLowerCase().includes('crypto')) return [];

  // Continuous 24/7 crypto market with no session gaps: fall back to calendar day lines.
  const days = [];
  let prevDay = sessionBreakDayKey(bars[0].time, tzOffset, timezone);
  for (let i = 1; i < bars.length; i++) {
    const d = sessionBreakDayKey(bars[i].time, tzOffset, timezone);
    if (d !== prevDay) {
      days.push({ idx: i, kind: 'day' });
      prevDay = d;
    }
  }
  return days;
}

/**
 * Draws TradingView-style vertical session break lines for actual market close/open gaps
 * (or day boundaries only on continuous 24/7 markets with no gaps).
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
    const isCrypto = !!data.isCrypto;
    const symbol = data.symbol || '';
    const type = data.type || '';
    const firstTime = bars[0].time;
    const lastTime = bars[n - 1].time;
    const c = this._cache;

    if (
      c && c.firstTime === firstTime && c.lastTime === lastTime && c.len === n
      && c.tzOffset === tzOffset && c.tfSec === tfSec && c.timezone === timezone
      && c.isCrypto === isCrypto && c.symbol === symbol && c.type === type
    ) {
      return c.indices;
    }

    const indices = computeSessionBreakIndices(bars, { tzOffset, tfSec, timezone, isCrypto, symbol, type });
    this._cache = { len: n, firstTime, lastTime, tzOffset, tfSec, timezone, isCrypto, symbol, type, indices };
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
    const idxOf = (entry) => (typeof entry === 'number' ? entry : entry.idx);
    let lo = 0, hi = indices.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (idxOf(indices[mid]) < minIdx) lo = mid + 1;
      else hi = mid;
    }
    if (lo >= indices.length || idxOf(indices[lo]) > maxIdx) return;

    const tzOffset = data.tzOffset || 0;
    const timezone = data.timezone || 'exchange';
    const tfSec = Number(data.tfSec) || 0;
    const dash = data.style === 'solid' ? [] : data.style === 'dashed' ? [5, 4] : [2, 3];
    const halfSpacing = (ts.options()?.barSpacing || 6) * 0.5;
    const fmtHM = (t) => {
      const p = dateParts(t, tzOffset, timezone);
      return `${String(p.hh).padStart(2, '0')}:${String(p.mm).padStart(2, '0')}`;
    };

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const h = mediaSize.height;
      ctx.save();
      ctx.lineWidth = 1;
      ctx.font = '600 9px "JetBrains Mono", ui-monospace, monospace';
      ctx.textBaseline = 'top';
      for (let k = lo; k < indices.length; k++) {
        const entry = indices[k];
        const idx = idxOf(entry);
        const kind = typeof entry === 'number' ? 'day' : entry.kind;
        if (idx > maxIdx) break;
        const xPrev = ts.logicalToCoordinate(idx - 1);
        const xCurr = ts.logicalToCoordinate(idx);
        let x;
        if (xPrev != null && xCurr != null) x = (xPrev + xCurr) / 2;
        else if (xCurr != null) x = xCurr - halfSpacing;
        else if (xPrev != null) x = xPrev + halfSpacing;
        else continue;
        const px = Math.round(x) + 0.5;
        const isBoundary = kind === 'open' || kind === 'rollover';
        ctx.strokeStyle = isBoundary ? (data.color || '#3B82F6') : (data.color || '#2B3A55');
        ctx.setLineDash(isBoundary ? [4, 3] : dash);
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, h);
        ctx.stroke();

        if (isBoundary) {
          const openBar = data.bars[idx];
          const closeBar = data.bars[idx - 1];
          const closeTime = kind === 'rollover'
            ? entry.closeTime
            : (closeBar ? Number(closeBar.time) + (tfSec > 0 && tfSec < DAY ? tfSec : 0) : null);
          const openTime = kind === 'rollover'
            ? entry.openTime
            : (openBar ? Number(openBar.time) : null);
          const openTxt = openTime != null ? `OPEN ${fmtHM(openTime)}` : 'OPEN';
          const closeTxt = closeTime != null ? `CLOSE ${fmtHM(closeTime)}` : 'CLOSE';
          ctx.fillStyle = 'rgba(59, 130, 246, 0.9)';
          ctx.textAlign = 'left';
          ctx.fillText(openTxt, px + 4, 6);
          ctx.fillStyle = 'rgba(244, 63, 94, 0.8)';
          ctx.textAlign = 'right';
          ctx.fillText(closeTxt, px - 4, 6);
        }
      }
      ctx.restore();
    });
  }
}
