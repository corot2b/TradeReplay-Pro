// Exness public tick archive (https://ticks.ex2archive.com/) client & HTTP route handlers.
// Streams compressed ZIP tick CSVs chunk-by-chunk into 1m OHLC midpoint bars cached inside HistoryStore,
// and derives 1h bars cleanly alongside 1m so both intraday and 2-year 1h/4h/1D/1W/1M charts load fast.

import { createInflateRaw } from 'node:zlib';
import { PassThrough } from 'node:stream';
import { parseTf, tfById, basePlan, aggregateUtc } from '../public/js/timeframes.js';
import { toExnessSymbol, exnessSymbolMeta, allExnessInstruments } from '../public/js/exness-instruments.js';
import { monthOf, monthBounds, monthsBetween } from './history-store.mjs';

const EXNESS_BASE = 'https://ticks.ex2archive.com/ticks';
const UA = 'TradeReplayPro/0.1 (market history reader)';
const DAY = 86400;

const initialTopUpAt = new Map(); // symbol -> last fetch ms for current day top-up
const firstBarCache = new Map(); // symbol -> first UTC sec

const roundPrice = (val, precision = 5) => {
  const f = 10 ** Math.min(Math.max(precision, 2), 6);
  return Math.round(val * f) / f;
};

/**
 * Streams a single-entry Exness ZIP (`Exness_SYM_YYYY_MM.zip` or `..._YYYY_MM_DD.zip`) over HTTP,
 * parses CSV tick rows without loading the whole archive into memory, and aggregates 1m OHLC bars.
 */
export async function streamExnessZip1m(url, { precision = 5, fetchFn = fetch, signal } = {}) {
  const r = await fetchFn(url, { headers: { 'User-Agent': UA }, signal: signal ?? AbortSignal.timeout(600000) });
  if (r.status === 404) return [];
  if (!r.ok) throw Object.assign(new Error(`Exness HTTP ${r.status}`), { status: r.status });
  if (!r.body) return [];

  const reader = r.body.getReader();
  let headerBuf = Buffer.alloc(0);
  let headerParsed = false;

  let pipeStream = null;
  let tail = '';
  const bars = [];
  let curMinStr = '', curMin = -1, o = 0, h = 0, l = 0, c = 0, v = 0;

  const consumeChunk = (str) => {
    const text = tail + str;
    let start = 0;
    let nl;
    while ((nl = text.indexOf('\n', start)) >= 0) {
      const end = (nl > start && text.charCodeAt(nl - 1) === 13) ? nl - 1 : nl;
      const line = text.slice(start, end);
      start = nl + 1;
      if (!line || line.charCodeAt(1) === 69) continue; // header: "Exness","Symbol","Timestamp","Bid","Ask"
      const c1 = line.indexOf(',');
      const c2 = c1 >= 0 ? line.indexOf(',', c1 + 1) : -1;
      const tsStart = c2 >= 0 ? line.indexOf('"', c2 + 1) + 1 : 0;
      const tsEnd = tsStart > 0 ? line.indexOf('"', tsStart) : -1;
      if (tsStart <= 0 || tsEnd < tsStart + 16) continue;
      const rest = line.slice(tsEnd + 2);
      const comma = rest.indexOf(',');
      if (comma < 0) continue;
      const bid = +rest.slice(0, comma);
      const ask = +rest.slice(comma + 1);
      if (!(bid >= 0)) continue;
      const mid = roundPrice(ask >= 0 && rest.length > comma + 1 ? (bid + ask) * 0.5 : bid, precision);
      const minStr = line.slice(tsStart, tsStart + 16);
      if (minStr === curMinStr) {
        if (mid > h) h = mid;
        if (mid < l) l = mid;
        c = mid;
        v++;
      } else {
        const min = Date.UTC(+minStr.slice(0, 4), +minStr.slice(5, 7) - 1, +minStr.slice(8, 10), +minStr.slice(11, 13), +minStr.slice(14, 16)) / 1000;
        if (!Number.isFinite(min)) continue;
        if (curMin >= 0) bars.push({ time: curMin, open: o, high: h, low: l, close: c, volume: v });
        curMinStr = minStr;
        curMin = min;
        o = h = l = c = mid;
        v = 1;
      }
    }
    tail = text.slice(start);
  };

  let pipeDone = null;
  const setupPipe = (compressionMethod) => {
    pipeStream = compressionMethod === 8 ? createInflateRaw() : new PassThrough();
    pipeStream.on('data', (chunk) => consumeChunk(chunk.toString('latin1')));
    pipeDone = new Promise((resolve, reject) => {
      pipeStream.on('end', () => {
        if (tail) consumeChunk('\n');
        if (curMin >= 0) bars.push({ time: curMin, open: o, high: h, low: l, close: c, volume: v });
        resolve();
      });
      pipeStream.on('error', reject);
    });
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      if (!headerParsed) {
        headerBuf = Buffer.concat([headerBuf, chunk]);
        if (headerBuf.length >= 30) {
          const compMethod = headerBuf.readUInt16LE(8);
          const fnLen = headerBuf.readUInt16LE(26);
          const exLen = headerBuf.readUInt16LE(28);
          const dataOffset = 30 + fnLen + exLen;
          if (headerBuf.length >= dataOffset) {
            if (compMethod !== 8 && compMethod !== 0) {
              throw new Error(`Unsupported Exness ZIP compression method ${compMethod}`);
            }
            setupPipe(compMethod);
            headerParsed = true;
            const first = headerBuf.subarray(dataOffset);
            headerBuf = null;
            if (first.length && !pipeStream.write(first)) await new Promise((res) => pipeStream.once('drain', res));
          }
        }
      } else if (!pipeStream.write(chunk)) {
        await new Promise((res) => pipeStream.once('drain', res));
      }
    }
    if (!pipeStream) return [];
    pipeStream.end();
    await pipeDone;
    return bars;
  } catch (e) {
    try { await reader.cancel(); } catch { /* ignore */ }
    throw e;
  }
}

async function listExnessDir(subpath, { fetchFn = fetch, signal } = {}) {
  const r = await fetchFn(`${EXNESS_BASE}/${subpath}`, { headers: { 'User-Agent': UA }, signal: signal ?? AbortSignal.timeout(20000) });
  if (r.status === 404) return [];
  if (!r.ok) throw new Error(`Exness listing HTTP ${r.status}`);
  const rows = await r.json().catch(() => []);
  return Array.isArray(rows) ? rows : [];
}

/** First trading timestamp (Jan 1 of earliest listed year dir) for an Exness symbol. */
export async function exnessFirstBar(symbol, { fetchFn = fetch, signal } = {}) {
  const sym = toExnessSymbol(symbol);
  if (!sym) return null;
  if (firstBarCache.has(sym)) return firstBarCache.get(sym);
  const dirs = await listExnessDir(`${encodeURIComponent(sym)}/`, { fetchFn, signal });
  const years = dirs.map((d) => Number(d.name)).filter((y) => Number.isInteger(y) && y >= 2005 && y <= 2100).sort((a, b) => a - b);
  const first = years.length ? Date.UTC(years[0], 0, 1) / 1000 : null;
  if (first != null) firstBarCache.set(sym, first);
  return first;
}

/**
 * Fetches 1m bars for one calendar month (`YYYY-MM`).
 * Past months download the single monthly archive; the ongoing month downloads only needed daily archives.
 */
export async function exnessMonth(symbol, ym, { fetchFn = fetch, now = Date.now() / 1000, signal, since = null } = {}) {
  const sym = toExnessSymbol(symbol);
  const meta = exnessSymbolMeta(sym);
  const [y, m] = ym.split('-');
  const { end } = monthBounds(ym);
  const isCurrent = ym === monthOf(now);

  if (!isCurrent && end <= now - 3600) {
    const url = `${EXNESS_BASE}/${encodeURIComponent(sym)}/${y}/${m}/Exness_${encodeURIComponent(sym)}_${y}_${m}.zip`;
    let bars;
    try {
      bars = await streamExnessZip1m(url, { precision: meta.precision, fetchFn, signal });
    } catch (e) {
      if (signal?.aborted) throw e;
      bars = await streamExnessZip1m(url, { precision: meta.precision, fetchFn, signal });
    }
    return { bars, complete: true, bytes: bars.length * 60 };
  }

  // Ongoing month: list available daily folders and fetch daily ZIPs from `since` day onward.
  const entries = await listExnessDir(`${encodeURIComponent(sym)}/${y}/${m}/`, { fetchFn, signal });
  const sinceDay = since != null ? new Date(since * 1000).getUTCDate() : 1;
  const days = entries
    .filter((e) => e.type === 'directory' && /^\d{2}$/.test(e.name) && Number(e.name) >= sinceDay)
    .map((e) => e.name)
    .sort();

  const byTime = new Map();
  for (const dd of days) {
    const dUrl = `${EXNESS_BASE}/${encodeURIComponent(sym)}/${y}/${m}/${dd}/Exness_${encodeURIComponent(sym)}_${y}_${m}_${dd}.zip`;
    const dayBars = await streamExnessZip1m(dUrl, { precision: meta.precision, fetchFn, signal });
    for (const b of dayBars) byTime.set(b.time, b);
  }
  const bars = [...byTime.values()].sort((a, b) => a.time - b.time);
  return { bars, complete: end <= now - 60, bytes: bars.length * 60 };
}

export function exnessKey(symbol, tf) {
  const [src, raw] = String(symbol || '').split(':');
  if (src !== 'EXNESS') return null;
  const ticker = toExnessSymbol(raw);
  const t = parseTf(tf);
  const plan = ticker && t ? basePlan(t, 'exness') : null;
  return plan ? { provider: 'exness', symbol: ticker, interval: plan.base.id } : null;
}

function aggregateBars(raw, tf, plan) {
  return plan.agg ? aggregateUtc(raw, tf) : raw;
}

async function ensureRecentDays(history, sym, tf, plan) {
  const key = { provider: 'exness', symbol: sym, interval: plan.base.id };
  const now = history.now();
  const ymNow = monthOf(now);
  const idx = await history.store.index(key);
  const lastFetched = initialTopUpAt.get(`${sym}|${key.interval}`) || 0;
  const needTopUp = !idx.months[ymNow]?.n || Date.now() - lastFetched > 60000;
  if (needTopUp) {
    initialTopUpAt.set(`${sym}|${key.interval}`, Date.now());
    await history.ensureMonth(key, ymNow).catch(() => {});
  }
  const lookbackSec = tf.daily ? 180 * DAY : Math.min(45 * DAY, Math.max(7 * DAY, tf.sec * 400));
  let raw = await history.store.range(key, Math.floor(now - lookbackSec), Math.floor(now + 86400));
  if (raw.length >= (tf.daily ? 14 : 20)) return raw;

  const prevDate = new Date(Date.UTC(Number(ymNow.slice(0, 4)), Number(ymNow.slice(5, 7)) - 2, 1));
  const ymPrev = prevDate.toISOString().slice(0, 7);
  if (!idx.months[ymPrev]?.complete) {
    await history.ensureMonth(key, ymPrev).catch(() => {});
  }
  raw = await history.store.range(key, Math.floor(now - lookbackSec), Math.floor(now + 86400));
  if (raw.length < 14 && plan.base.id === '1h') {
    const startYear = new Date((now - 365 * DAY) * 1000).toISOString().slice(0, 7);
    const months = monthsBetween(startYear, ymNow).reverse().slice(0, 3);
    for (const m of months) {
      if (!idx.months[m]?.complete) await history.ensureMonth(key, m).catch(() => {});
    }
    return history.store.range(key, Math.floor(now - 120 * DAY), Math.floor(now + 86400));
  }
  return raw;
}

export async function handleExness(url, req, res, { history, sendJson }) {
  const route = url.pathname.slice('/api/exness/'.length);
  const p = url.searchParams;

  if (route === 'instruments') {
    return sendJson(res, 200, allExnessInstruments());
  }
  if (!history) {
    return sendJson(res, 404, { error: 'Downloaded history is disabled on this server' });
  }

  try {
    if (route === 'chart') {
      const symbol = p.get('symbol') || '';
      const tf = parseTf(p.get('tf') || '15m');
      if (!symbol || !tf) return sendJson(res, 400, { error: 'symbol and valid tf required' });
      const ticker = toExnessSymbol(symbol);
      const plan = basePlan(tf, 'exness');
      let raw;
      if (!tf.daily) {
        // Paint the current UTC day first, straight from the store when it's already there. Today's
        // daily ZIP (several MB, tens of seconds) is re-downloaded only when the last fetch is over
        // a minute old, so reopening or scrolling back into a chart is instant. Bars always go into
        // the 1m series: every intraday timeframe aggregates from it, so one download serves them all.
        const now = history.now();
        const today = Math.floor(now / DAY) * DAY;
        const ymNow = monthOf(now);
        const key1m = { provider: 'exness', symbol: ticker, interval: '1m' };
        const lastFetched = initialTopUpAt.get(`${ticker}|1m`) || 0;
        const idx = await history.store.index(key1m);
        if (!idx.months[ymNow]?.n || Date.now() - lastFetched > 60000) {
          initialTopUpAt.set(`${ticker}|1m`, Date.now());
          const result = await exnessMonth(ticker, ymNow, { now, since: today });
          await history.store.writeMonth(key1m, ymNow, result.bars, { complete: false }).catch(() => {});
        }
        raw = await history.store.range(key1m, today, Math.floor(now + 86400));
      } else {
        raw = await ensureRecentDays(history, ticker, tf, plan);
      }
      const bars = aggregateBars(raw, tf, plan);
      const meta = exnessSymbolMeta(ticker);
      return sendJson(res, 200, {
        bars: bars.length > 1500 ? bars.slice(-1500) : bars,
        more: true,
        meta: { name: meta.name, exchange: 'Exness', type: meta.type, precision: meta.precision, tzOffset: 0 },
      });
    }

    if (route === 'older') {
      const symbol = p.get('symbol') || '';
      const tf = parseTf(p.get('tf') || '15m');
      const forward = p.get('forward') === '1';
      const from = p.get('from') != null && p.get('from') !== '' ? Number(p.get('from')) : null;
      const before = p.get('before') != null && p.get('before') !== '' ? Number(p.get('before')) : null;
      const count = Math.min(Math.max(Number(p.get('count')) || 1500, 1), 50000);
      if (!symbol || !tf) return sendJson(res, 400, { error: 'symbol and valid tf required' });
      if (forward && !Number.isFinite(from)) return sendJson(res, 400, { error: 'from required' });
      if (!forward && !Number.isFinite(before)) return sendJson(res, 400, { error: 'before required' });

      const ticker = toExnessSymbol(symbol);
      const plan = basePlan(tf, 'exness');
      const key = { provider: 'exness', symbol: ticker, interval: plan.base.id };
      const rawCount = Math.min(50000, count * (plan.factor || 1));

      if (forward) {
        const r = await history.window(key, { from, count: rawCount });
        const bars = aggregateBars(r.bars, tf, plan);
        if (plan.agg && r.more && bars.length > 1) bars.pop();
        return sendJson(res, 200, { bars, more: !!r.more, ask: r.ask || null });
      }
      const r = await history.older(key, { before, count: rawCount, from });
      const bars = aggregateBars(r.bars, tf, plan).filter((b) => b.time < before);
      return sendJson(res, 200, { bars, done: !!r.done, ask: r.ask || null });
    }

    if (route === 'quotes') {
      const symbols = String(p.get('symbols') || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 25);
      const out = [];
      for (const s of symbols) {
        const ticker = toExnessSymbol(s);
        const meta = exnessSymbolMeta(ticker);
        const key1m = { provider: 'exness', symbol: ticker, interval: '1m' };
        const now = history.now();
        let bars = await history.store.range(key1m, Math.floor(now - 3 * DAY), Math.floor(now + DAY));
        if (!bars.length) {
          bars = await ensureRecentDays(history, ticker, tfById('1m'), basePlan(tfById('1m'), 'exness')).catch(() => []);
        }
        if (bars.length) {
          const last = bars[bars.length - 1];
          const dayStart = Math.floor(last.time / DAY) * DAY;
          const openBar = bars.find((b) => b.time >= dayStart) || bars[0];
          const change = openBar?.open ? ((last.close - openBar.open) / openBar.open) * 100 : null;
          out.push({ symbol: meta.full, price: last.close, change, precision: meta.precision, name: meta.name });
        }
      }
      return sendJson(res, 200, out);
    }

    return sendJson(res, 404, { error: 'Not found' });
  } catch (e) {
    return sendJson(res, e.status || 502, { error: e.message || String(e), code: e.code || null });
  }
}
