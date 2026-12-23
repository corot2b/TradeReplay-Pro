// The time axis past the last candle (issue #31): the times the next candles would have, so the
// axis shows dates there and drawings can sit on them. The chart adds them only as empty points
// on its time scale (a series with no values). The bars, indicators, alerts, replays, backtests,
// scripts, the history cache and exports never see them. Pure functions: tests run them in Node.
//
// Times are chart times (the exchange's wall clock written as UTC), so weekdays and times of day
// are read with the UTC getters, like the rest of the chart code.

import { offsetAt } from './tz.js';

const DAY = 86400;
const NY_TZ = 'America/New_York';
const NY_FALLBACK = -18000;
const NY_CLOSE_TOD = 17 * 3600;
const NY_OPEN_TOD = 18 * 3600;
export const FUTURE_BARS_DEFAULT = 10;
export const FUTURE_BARS_MAX = 500;
const SAMPLE = 3000; // the newest bars read to learn the market's weekdays and session hours

const ROLLOVER_RE = /(?:^|[:/])(?:XAU|XAG|XPT|XPD|GOLD|SILVER|EURUSD|GBPUSD|USDJPY|USDCHF|USDCAD|AUDUSD|NZDUSD|EURGBP|EURJPY|GBPJPY|AUDJPY|CADJPY|CHFJPY|EURAUD|EURCAD|EURCHF|EURNZD|GBPAUD|GBPCAD|GBPCHF|GBPNZD|AUDCAD|AUDCHF|AUDNZD|NZDCAD|NZDCHF|CADCHF|USDSEK|USDNOK|USDMXN|USDZAR|USDSGD|USDHKD|USDCNH|USDTRY|GC=F|SI=F|HG=F|PL=F|PA=F|CL=F|NG=F|ES=F|NQ=F|YM=F|RTY=F|ZB=F|ZN=F|ZF=F|6E=F|6B=F|6J=F|6A=F|6C=F|6S=F|XAU_USD|XAG_USD)/i;
const CRYPTO_TICKER_RE = /(?:^|[:/])(?:BTC|ETH|SOL|XRP|BNB|DOGE|ADA|LTC|AVAX|LINK|MATIC|DOT|SHIB|SUI|PEPE|ARB|OP)/i;

/**
 * True for FX, spot metals (XAUUSD/XAGUSD) and futures that follow the standard
 * 17:00–18:00 America/New_York daily rollover and Friday 17:00 -> Sunday 18:00 NY weekend close.
 */
export function isRolloverMarket({ crypto = false, isCrypto = false, symbol = '', type = '' } = {}) {
  if (crypto || isCrypto) return false;
  const ty = String(type || '').toLowerCase();
  if (ty.includes('crypto')) return false;
  if (ty === 'currency' || ty === 'forex' || ty === 'future' || ty === 'futures' || ty === 'spot metal' || ty.includes('metal') || ty.includes('fx')) return true;
  const s = String(symbol || '');
  if (/=X$/i.test(s) || /=F$/i.test(s)) return true;
  if (/^OANDA:/i.test(s)) return true;
  if (/^EXNESS:/i.test(s) && !CRYPTO_TICKER_RE.test(s)) return true;
  return ROLLOVER_RE.test(s);
}

/** Converts an America/New_York wall-clock second (stored as UTC) back to a real UTC instant. */
function nyWallToUtc(nySec) {
  const utc0 = nySec - offsetAt(NY_TZ, nySec - NY_FALLBACK, NY_FALLBACK);
  return nySec - offsetAt(NY_TZ, utc0, NY_FALLBACK);
}

/**
 * If chart time `t` falls inside a NY daily rollover (Mon–Thu 17:00–18:00 NY) or weekend closure
 * (Fri 17:00 NY through Sun 18:00 NY), advances it to the next reopen instant in chart time.
 */
export function skipRolloverClosure(t, tzOffset = 0, sec = 60) {
  const utc = t - (tzOffset || 0);
  const nyOff = offsetAt(NY_TZ, utc, NY_FALLBACK);
  const ny = utc + nyOff;
  const day = Math.floor(ny / DAY);
  const dow = ((day + 4) % 7 + 7) % 7; // 0 Sun .. 6 Sat
  const tod = ny - day * DAY;
  let reopenDay = null;
  if (dow === 6) {
    reopenDay = day + 1;
  } else if (dow === 0 && tod < NY_OPEN_TOD) {
    reopenDay = day;
  } else if (dow === 5 && tod >= NY_CLOSE_TOD) {
    reopenDay = day + 2;
  } else if (dow >= 1 && dow <= 4 && tod >= NY_CLOSE_TOD && tod < NY_OPEN_TOD) {
    reopenDay = day;
  }
  if (reopenDay == null) return t;
  const reopenUtc = nyWallToUtc(reopenDay * DAY + NY_OPEN_TOD);
  let nextUtc = reopenUtc;
  // For multi-hour timeframes (e.g. 4h), keep bar starts aligned to the UTC bar grid after reopen.
  if (sec > 3600 && DAY % sec === 0) {
    const rem = ((nextUtc % sec) + sec) % sec;
    if (rem) nextUtc += sec - rem;
  }
  return nextUtc + (tzOffset || 0);
}

/** Advances chart time by one intraday bar of `sec` seconds on the NY rollover market schedule. */
function nextRolloverBar(t, sec, tzOffset = 0) {
  const raw = t + sec;
  const jumped = skipRolloverClosure(raw, tzOffset, sec);
  return jumped > t ? jumped : t + sec;
}

/** The saved "empty bars right of the last candle" setting as a whole number 0-500 (0: off). */
export function futureBarsSetting(v) {
  if (v === '' || v == null) return FUTURE_BARS_DEFAULT;
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(0, Math.min(FUTURE_BARS_MAX, n)) : FUTURE_BARS_DEFAULT;
}

/** 0 Sunday ... 6 Saturday (1 Jan 1970 was a Thursday). */
const weekday = (t) => (Math.floor(t / DAY) + 4) % 7;
const dayOf = (t) => Math.floor(t / DAY);
const todOf = (t) => t - dayOf(t) * DAY;

/**
 * Saturday (6) and Sunday (0) when the market has no bars on them. Crypto trades every day, so it
 * keeps both. Forex and futures that open on Sunday evening keep Sunday.
 */
export function closedDays(bars, crypto = false) {
  const closed = new Set();
  if (crypto) return closed;
  const seen = new Set();
  for (let i = Math.max(0, bars.length - SAMPLE); i < bars.length; i++) seen.add(weekday(bars[i].time));
  for (const d of [0, 6]) if (!seen.has(d)) closed.add(d);
  return closed;
}

/**
 * The daily closure of an intraday market: { from, to } as times of day, from the last bar's start
 * before the close to the first bar's start after it (from > to when it spans midnight, as for a
 * 09:30-16:00 stock). Null for a market open around the clock, or when the bars cover under 2 days.
 * A closure is a gap of at least an hour that no bar in the sample fills.
 */
export function sessionGap(bars, sec) {
  const n = bars.length;
  if (!n) return null;
  const first = Math.max(0, n - SAMPLE);
  if (bars[n - 1].time - bars[first].time < 2 * DAY) return null;
  const tods = new Set();
  for (let i = first; i < n; i++) tods.add(todOf(bars[i].time));
  const s = [...tods].sort((a, b) => a - b);
  if (s.length === 1) return { from: s[0], to: s[0] }; // one bar a day (a 12h stock chart)
  let best = null, len = 0;
  for (let k = 0; k < s.length; k++) {
    const a = s[k], b = s[(k + 1) % s.length];
    const d = (b - a + DAY) % DAY;
    if (d > len) { len = d; best = { from: a, to: b }; }
  }
  return len > 1.5 * sec && len >= 3600 ? best : null;
}

const inGap = (gap, t) => {
  if (!gap) return false;
  const s = todOf(t);
  return gap.from < gap.to ? s > gap.from && s < gap.to : s > gap.from || s < gap.to;
};

/** The first time at or after t whose time of day is tod. */
const nextAtTod = (t, tod) => {
  const c = dayOf(t) * DAY + tod;
  return c < t ? c + DAY : c;
};

/**
 * The start times of the `count` candles after the last bar, for timeframe tf ({ unit, n, sec }).
 * Minutes and hours step by the timeframe within the market's hours, days step over closed weekend
 * days, weeks by 7 days and months by calendar month (same day of the month, or its last day).
 */
export function futureTimes(bars, tf, count, { crypto = false, symbol = '', type = '', tzOffset = 0 } = {}) {
  const n = bars?.length || 0;
  count = Math.floor(Number(count) || 0);
  if (!n || count <= 0 || !tf) return [];
  const out = [];
  let t = bars[n - 1].time;
  if (tf.unit === 'M') {
    const d = new Date(t * 1000);
    const y = d.getUTCFullYear(), m = d.getUTCMonth(), day = d.getUTCDate();
    const tod = todOf(t);
    for (let k = 1; k <= count; k++) {
      const mm = m + k * tf.n;
      const lastDay = new Date(Date.UTC(y, mm + 1, 0)).getUTCDate();
      out.push(Date.UTC(y, mm, Math.min(day, lastDay)) / 1000 + tod);
    }
    return out;
  }
  if (tf.unit === 'W') {
    for (let k = 1; k <= count; k++) out.push(t + k * 7 * tf.n * DAY);
    return out;
  }
  const rollover = isRolloverMarket({ crypto, symbol, type });
  const closed = rollover ? new Set([0, 6]) : closedDays(bars, crypto);
  const open = (x) => !closed.has(weekday(x));
  if (tf.unit === 'D') {
    for (let k = 0; k < count; k++) {
      for (let left = tf.n; left > 0;) { t += DAY; if (open(t)) left--; }
      out.push(t);
    }
    return out;
  }
  const sec = tf.sec;
  if (rollover) {
    for (let k = 0; k < count; k++) {
      t = nextRolloverBar(t, sec, tzOffset);
      out.push(t);
    }
    return out;
  }
  const gap = sessionGap(bars, sec), even = DAY % sec === 0;
  for (let k = 0; k < count; k++) {
    let next = t + sec;
    // Sizes that don't divide a day (25m, 7m) restart their grid each day: at midnight around the
    // clock, at the session's open otherwise (that's the gap's end).
    if (!even && !gap && dayOf(next) !== dayOf(t)) next = dayOf(next) * DAY;
    if (inGap(gap, next)) next = nextAtTod(next, gap.to);
    while (!open(next)) next = (dayOf(next) + 1) * DAY + (gap ? gap.to : 0);
    out.push(next);
    t = next;
  }
  return out;
}

/**
 * Extrapolates `deltaLogical` (> 0) bars past `lastTime` without stepping into closed weekends or
 * the 17:00–18:00 America/New_York daily rollover on FX/metals/futures (used past `futureBars` and
 * during replay, where `futureSeries` is empty). Never looks at future candles.
 */
export function extrapolateFutureTime(lastTime, deltaLogical, tf, { crypto = false, symbol = '', type = '', tzOffset = 0 } = {}) {
  if (!Number.isFinite(lastTime) || !Number.isFinite(deltaLogical) || !tf) return lastTime;
  if (deltaLogical <= 0) return Math.round(lastTime + deltaLogical * (tf.sec || 60));
  const sec = tf.sec || 60;
  if (!isRolloverMarket({ crypto, symbol, type }) || tf.unit === 'W' || tf.unit === 'M') {
    return Math.round(lastTime + deltaLogical * sec);
  }
  const whole = Math.floor(deltaLogical);
  const frac = deltaLogical - whole;
  const maxSteps = Math.min(whole, 2000);
  let t = lastTime;
  if (tf.unit === 'D') {
    const isWeekday = (x) => { const wd = weekday(x); return wd !== 0 && wd !== 6; };
    for (let k = 0; k < maxSteps; k++) {
      for (let left = tf.n; left > 0;) { t += DAY; if (isWeekday(t)) left--; }
    }
    if (whole > maxSteps) t += (whole - maxSteps) * sec;
    return Math.round(t + frac * sec);
  }
  for (let k = 0; k < maxSteps; k++) t = nextRolloverBar(t, sec, tzOffset);
  if (whole > maxSteps) t += (whole - maxSteps) * sec;
  return Math.round(t + frac * sec);
}

/**
 * Inverse of `extrapolateFutureTime`: bars past `baseTime` for a future timestamp `targetTime` (> baseTime),
 * stepping cleanly over weekends and daily rollovers in O(k) time.
 */
export function extrapolateFutureLogical(baseTime, targetTime, tf, { crypto = false, symbol = '', type = '', tzOffset = 0 } = {}) {
  if (!Number.isFinite(baseTime) || !Number.isFinite(targetTime) || !tf) return 0;
  const sec = tf.sec || 60;
  if (targetTime <= baseTime) return (targetTime - baseTime) / sec;
  if (!isRolloverMarket({ crypto, symbol, type }) || tf.unit === 'W' || tf.unit === 'M') {
    return (targetTime - baseTime) / sec;
  }
  let t = baseTime;
  let k = 0;
  const maxSteps = 2000;
  if (tf.unit === 'D') {
    const isWeekday = (x) => { const wd = weekday(x); return wd !== 0 && wd !== 6; };
    while (k < maxSteps) {
      let next = t;
      for (let left = tf.n; left > 0;) { next += DAY; if (isWeekday(next)) left--; }
      if (next > targetTime) return k + (targetTime - t) / (next - t);
      t = next;
      k++;
      if (t === targetTime) return k;
    }
    return k + (targetTime - t) / sec;
  }
  while (k < maxSteps) {
    const next = nextRolloverBar(t, sec, tzOffset);
    if (next > targetTime) return k + (targetTime - t) / (next - t);
    t = next;
    k++;
    if (t === targetTime) return k;
  }
  return k + (targetTime - t) / sec;
}

/**
 * A time's logical index past the last bar, when `future` holds the empty points after it. Between
 * two of them it interpolates; past the last one it uses `toFutureLogical` if supplied, else tfSec.
 */
export function futureLogical(lastIndex, lastTime, future, t, tfSec, toFutureLogical = null) {
  const f = future?.length || 0;
  if (t <= lastTime) return lastIndex + (t - lastTime) / tfSec;
  if (!f) return lastIndex + (toFutureLogical ? toFutureLogical(lastTime, t) : (t - lastTime) / tfSec);
  if (t >= future[f - 1]) {
    return lastIndex + f + (toFutureLogical ? toFutureLogical(future[f - 1], t) : (t - future[f - 1]) / tfSec);
  }
  let lo = -1, hi = f - 1; // lo: -1 stands for the last bar
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (future[mid] <= t) lo = mid; else hi = mid;
  }
  const a = lo < 0 ? lastTime : future[lo];
  return lastIndex + 1 + lo + (t - a) / (future[hi] - a);
}

/** The time at a logical index past the last bar (the inverse of futureLogical). */
export function futureTime(lastIndex, lastTime, future, l, tfSec, extrapolate = null) {
  const f = future?.length || 0, k = l - lastIndex;
  if (k <= 0) return Math.round(lastTime + k * tfSec);
  if (!f) return extrapolate ? extrapolate(lastTime, k) : Math.round(lastTime + k * tfSec);
  if (k >= f) return extrapolate ? extrapolate(future[f - 1], k - f) : Math.round(future[f - 1] + (k - f) * tfSec);
  const i = Math.floor(k), frac = k - i;
  const a = i === 0 ? lastTime : future[i - 1];
  return Math.round(a + frac * (future[i] - a));
}
