// Exness public tick archive (https://ticks.ex2archive.com/) client & HTTP route handlers.
// Streams compressed ZIP tick CSVs chunk-by-chunk (via parallel HTTP Ranges when supported)
// into 1m OHLC midpoint bars cached inside HistoryStore, returning early pages immediately.

import { createInflateRaw } from 'node:zlib';
import { PassThrough } from 'node:stream';
import { parseTf, basePlan, aggregateUtc, utcBucket } from '../public/js/timeframes.js';
import { toExnessSymbol, exnessSymbolMeta, allExnessInstruments } from '../public/js/exness-instruments.js';
import { monthOf, monthBounds } from './history-store.mjs';

const EXNESS_BASE = 'https://ticks.ex2archive.com/ticks';
const UA = 'TradeReplayPro/0.1 (market history reader)';
const DAY = 86400;
const FIRST_EXNESS_TS = 1420070400; // 2015-01-01T00:00:00Z
const INITIAL_PROBE_BYTES = 256 * 1024;

const firstBarCache = new Map(); // symbol -> first UTC sec
const dirCache = new Map(); // subpath -> { at, entries }
const lastLiveCheck = new Map(); // symbol -> last check ms
const readers = new Map(); // url -> active reader state

const roundPrice = (val, precision = 5) => {
  const f = 10 ** Math.min(Math.max(precision, 2), 6);
  return Math.round(val * f) / f;
};

function prevMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  return m <= 1 ? `${String(y - 1).padStart(4, '0')}-12` : `${String(y).padStart(4, '0')}-${String(m - 1).padStart(2, '0')}`;
}

function parseContentRange(header) {
  const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(String(header || '').trim());
  return m ? { start: +m[1], end: +m[2], total: +m[3] } : null;
}

async function fetchRangeChunk(url, start, end, signal) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(url, {
        headers: { 'User-Agent': UA, Range: `bytes=${start}-${end}` },
        signal: signal ?? AbortSignal.timeout(30000),
      });
      if (r.status !== 206 && !r.ok) throw new Error(`Exness chunk HTTP ${r.status}`);
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length !== end - start + 1) throw new Error(`Exness short chunk: ${buf.length}`);
      return buf;
    } catch (e) {
      if (attempt === 1 || signal?.aborted) throw e;
      await new Promise((res) => setTimeout(res, 120));
    }
  }
}

/**
 * Streams a single-entry Exness ZIP (`Exness_SYM_YYYY_MM.zip` or `..._YYYY_MM_DD.zip`) over HTTP,
 * parses CSV tick rows without loading the whole archive into memory, and aggregates 1m OHLC bars.
 */
export async function streamExnessZip1m(url, { precision = 5, fetchFn = fetch, signal, onBatch = null } = {}) {
  const headers = { 'User-Agent': UA };
  if (fetchFn === fetch) headers.Range = `bytes=0-${INITIAL_PROBE_BYTES - 1}`;
  const r = await fetchFn(url, { headers, signal: signal ?? AbortSignal.timeout(60000) });
  if (r.status === 404) {
    if (onBatch) await onBatch([], true);
    return [];
  }
  if (!r.ok) throw Object.assign(new Error(`Exness HTTP ${r.status}`), { status: r.status });
  if (!r.body) {
    if (onBatch) await onBatch([], true);
    return [];
  }

  let headerBuf = Buffer.alloc(0);
  let headerParsed = false;
  let pipeStream = null;
  let pipeDone = null;
  let tail = '';
  const bars = [];
  let batch = [];
  let curMinStr = '', curMin = -1, o = 0, h = 0, l = 0, c = 0, v = 0;
  let flushChain = Promise.resolve();

  const pushClosedBar = () => {
    const bar = {
      time: curMin,
      open: roundPrice(o, precision),
      high: roundPrice(h, precision),
      low: roundPrice(l, precision),
      close: roundPrice(c, precision),
      volume: v,
    };
    bars.push(bar);
    if (onBatch) {
      batch.push(bar);
      if (batch.length >= 64) {
        const send = batch;
        batch = [];
        flushChain = flushChain.then(() => onBatch(send, false));
      }
    }
  };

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
      const mid = ask >= 0 && rest.length > comma + 1 ? (bid + ask) * 0.5 : bid;
      const minStr = line.slice(tsStart, tsStart + 16);
      if (minStr === curMinStr) {
        if (mid > h) h = mid;
        if (mid < l) l = mid;
        c = mid;
        v++;
      } else {
        const min = Date.UTC(+minStr.slice(0, 4), +minStr.slice(5, 7) - 1, +minStr.slice(8, 10), +minStr.slice(11, 13), +minStr.slice(14, 16)) / 1000;
        if (!Number.isFinite(min)) continue;
        if (curMin >= 0) pushClosedBar();
        curMinStr = minStr;
        curMin = min;
        o = h = l = c = mid;
        v = 1;
      }
    }
    tail = text.slice(start);
  };

  const setupPipe = (compressionMethod) => {
    pipeStream = compressionMethod === 8 ? createInflateRaw() : new PassThrough();
    pipeStream.on('data', (chunk) => consumeChunk(chunk.toString('latin1')));
    pipeDone = new Promise((resolve, reject) => {
      pipeStream.on('end', () => {
        if (tail) consumeChunk('\n');
        if (curMin >= 0) pushClosedBar();
        resolve();
      });
      pipeStream.on('error', reject);
    });
  };

  const feedBuf = async (chunk) => {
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
    } else if (chunk.length && !pipeStream.write(chunk)) {
      await new Promise((res) => pipeStream.once('drain', res));
    }
    await flushChain;
  };

  const rangeInfo = r.status === 206 ? parseContentRange(r.headers.get('content-range')) : null;
  if (rangeInfo && rangeInfo.start === 0) {
    const firstBuf = Buffer.from(await r.arrayBuffer());
    await feedBuf(firstBuf);
    const startPos = rangeInfo.end + 1;
    if (startPos < rangeInfo.total) {
      const chunkSize = rangeInfo.total > 8 * 1024 * 1024 ? 512 * 1024 : 256 * 1024;
      const totalChunks = Math.ceil((rangeInfo.total - startPos) / chunkSize);
      const workers = Math.min(totalChunks, rangeInfo.total > 4 * 1024 * 1024 ? 10 : 6);
      let nextIdx = 0;
      let consumerIdx = 0;
      const pending = new Map();
      let wakeConsumer = null;
      let wakeWorkers = [];
      let streamErr = null;
      const notifyConsumer = () => { if (wakeConsumer) { const fn = wakeConsumer; wakeConsumer = null; fn(); } };
      const notifyWorkers = () => { for (const fn of wakeWorkers.splice(0)) fn(); };

      const workerTasks = Array.from({ length: workers }, async () => {
        while (!streamErr && !signal?.aborted) {
          if (nextIdx >= totalChunks) break;
          if (nextIdx >= consumerIdx + 24) {
            await new Promise((res) => wakeWorkers.push(res));
            continue;
          }
          const idx = nextIdx++;
          const cStart = startPos + idx * chunkSize;
          const cEnd = Math.min(rangeInfo.total - 1, cStart + chunkSize - 1);
          try {
            const buf = await fetchRangeChunk(url, cStart, cEnd, signal);
            pending.set(idx, buf);
            notifyConsumer();
          } catch (e) {
            streamErr = e;
            notifyConsumer();
            notifyWorkers();
            break;
          }
        }
      });

      while (consumerIdx < totalChunks) {
        if (streamErr) throw streamErr;
        if (signal?.aborted) throw signal.reason || new Error('Aborted');
        if (!pending.has(consumerIdx)) {
          await new Promise((res) => { wakeConsumer = res; });
          continue;
        }
        while (pending.has(consumerIdx)) {
          const buf = pending.get(consumerIdx);
          pending.delete(consumerIdx);
          consumerIdx++;
          notifyWorkers();
          await feedBuf(buf);
        }
      }
      await Promise.all(workerTasks);
    }
  } else {
    const reader = r.body.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        await feedBuf(Buffer.from(value));
      }
    } catch (e) {
      try { await reader.cancel(); } catch { /* ignore */ }
      throw e;
    }
  }

  if (pipeStream) {
    pipeStream.end();
    await pipeDone;
    await flushChain;
  }
  if (onBatch) {
    const tailBatch = batch;
    batch = [];
    await onBatch(tailBatch, true);
  }
  return bars;
}

async function listExnessDir(subpath, { fetchFn = fetch, signal } = {}) {
  const r = await fetchFn(`${EXNESS_BASE}/${subpath}`, { headers: { 'User-Agent': UA }, signal: signal ?? AbortSignal.timeout(20000) });
  if (r.status === 404) return [];
  if (!r.ok) throw new Error(`Exness listing HTTP ${r.status}`);
  const rows = await r.json().catch(() => []);
  return Array.isArray(rows) ? rows : [];
}

async function listExnessDirCached(subpath) {
  const hit = dirCache.get(subpath);
  if (hit && Date.now() - hit.at < 60000) return hit.entries;
  const entries = await listExnessDir(subpath);
  dirCache.set(subpath, { at: Date.now(), entries });
  return entries;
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

async function currentMonthDays(sym, ym, now) {
  const [y, m] = ym.split('-');
  const entries = await listExnessDirCached(`${encodeURIComponent(sym)}/${y}/${m}/`);
  const days = entries
    .filter((e) => e.type === 'directory' && /^\d{2}$/.test(e.name))
    .map((e) => Date.UTC(+y, +m - 1, +e.name) / 1000)
    .filter((t) => Number.isFinite(t) && t <= now)
    .sort((a, b) => a - b);
  const hasMonthZip = entries.some((e) => typeof e.name === 'string' && e.name.endsWith('.zip'));
  return { days, hasMonthZip };
}

function getArchiveReader(history, sym, day, ym) {
  const [y, m] = ym.split('-');
  const symEnc = encodeURIComponent(sym);
  const url = day != null
    ? (() => {
        const dd = String(new Date(day * 1000).getUTCDate()).padStart(2, '0');
        return `${EXNESS_BASE}/${symEnc}/${y}/${m}/${dd}/Exness_${symEnc}_${y}_${m}_${dd}.zip`;
      })()
    : `${EXNESS_BASE}/${symEnc}/${y}/${m}/Exness_${symEnc}_${y}_${m}.zip`;

  const existing = readers.get(url);
  if (existing && !existing.expired && !existing.ac.signal.aborted) {
    existing.lastUsed = Date.now();
    return existing;
  }

  for (const [u, r] of readers) {
    if (r.expired) readers.delete(u);
  }
  if (readers.size >= 2) {
    const idle = [...readers.values()]
      .filter((r) => r.waiters === 0 && !r.ac.signal.aborted)
      .sort((a, b) => a.lastUsed - b.lastUsed);
    for (const old of idle.slice(0, Math.max(0, readers.size - 1))) {
      old.ac.abort(new Error('Superseded'));
    }
  }

  const key1m = { provider: 'exness', symbol: sym, interval: '1m' };
  const state = {
    bars: [],
    byTime: new Map(),
    complete: false,
    error: null,
    waiters: 0,
    lastUsed: Date.now(),
    expired: false,
    ac: new AbortController(),
    listeners: new Set(),
    notify() { for (const fn of [...this.listeners]) fn(); },
    waitChange(ms = 45000) {
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => { this.listeners.delete(onDone); reject(new Error('Exness is slow to respond. Retry to continue the current candle download.')); }, ms);
        const onDone = () => { clearTimeout(t); this.listeners.delete(onDone); resolve(); };
        this.listeners.add(onDone);
      });
    },
  };
  readers.set(url, state);

  (async () => {
    try {
      let cached = await history.store.readMonth(key1m, ym);
      if (day != null) cached = cached.filter((b) => b.time >= day && b.time < day + DAY);
      for (const b of cached) state.byTime.set(b.time, b);
      state.bars = [...state.byTime.values()].sort((a, b) => a.time - b.time);
      state.notify();

      const meta = exnessSymbolMeta(sym);
      await streamExnessZip1m(url, {
        precision: meta.precision,
        signal: state.ac.signal,
        onBatch: async (batch, done) => {
          let dirty = false;
          for (const b of batch) {
            const prev = state.byTime.get(b.time);
            state.byTime.set(b.time, b);
            const last = state.bars[state.bars.length - 1];
            if (!prev && (!last || b.time > last.time)) state.bars.push(b);
            else dirty = true;
          }
          if (dirty) state.bars = [...state.byTime.values()].sort((a, b) => a.time - b.time);
          if (done) {
            if (state.bars.length) {
              await history.store.writeMonth(key1m, ym, state.bars, { complete: day == null, completeDay: day }).catch(() => {});
            }
            state.complete = true;
          }
          state.notify();
        },
      });
    } catch (e) {
      if (state.bars.length) {
        await history.store.writeMonth(key1m, ym, state.bars, { complete: false }).catch(() => {});
      }
      state.error = e.message || String(e);
      state.expired = true;
      state.notify();
    } finally {
      if (!state.error) {
        setTimeout(() => {
          state.expired = true;
          if (readers.get(url) === state) readers.delete(url);
        }, 60000).unref?.();
      } else if (readers.get(url) === state) {
        readers.delete(url);
      }
    }
  })();

  return state;
}

async function exnessPage(history, sym, tf, from, before, count) {
  count = Math.min(512, Math.max(1, count));
  const key = { provider: 'exness', symbol: sym, interval: '1m' };
  const now = history.now();
  const bucketFrom = before != null ? Math.max(from, FIRST_EXNESS_TS) : Math.max(FIRST_EXNESS_TS, Math.min(from, utcBucket(from, tf)));
  let cursor = bucketFrom;

  for (let step = 0; step < 16; step++) {
    if (cursor > now || (before != null && cursor >= before)) {
      return { bars: [], more: false, done: true };
    }
    const ym = monthOf(cursor);
    const idx = await history.store.index(key);
    let cached = !!idx.months[ym]?.complete;
    let archiveDay = null;
    let end = monthBounds(ym).end;

    if (!cached && ym === monthOf(now)) {
      const day = Math.floor(cursor / DAY) * DAY;
      const { days, hasMonthZip } = await currentMonthDays(sym, ym, now);
      const nextDay = days.find((d) => d >= day);
      if (nextDay != null) {
        cursor = Math.max(cursor, nextDay);
        archiveDay = nextDay;
        end = nextDay + DAY;
        if (idx.months[ym]?.completeDays?.includes(nextDay)) cached = true;
      } else if (!hasMonthZip) {
        return { bars: [], more: false, done: true };
      }
    }

    if (!cached && !history.settings.auto) {
      const b = monthBounds(ym);
      return { bars: [], more: true, done: false, ask: { from: b.start, to: b.end, bytes: 50_000_000, months: 1 } };
    }

    const limit = Math.min(before ?? end, end);
    let until = before != null ? limit : Math.min(end, cursor + Math.max(tf.sec, 60) * (count + 1));
    const reader = cached ? null : getArchiveReader(history, sym, archiveDay, ym);
    if (reader) reader.waiters++;
    try {
      while (true) {
        let raw, complete, error, watermark;
        if (reader) {
          watermark = reader.bars.length ? reader.bars[reader.bars.length - 1].time : 0;
          const ready = reader.complete || reader.error || watermark >= until;
          if (!ready) {
            await reader.waitChange(45000);
            continue;
          }
          const sliceEnd = archiveDay != null ? archiveDay + DAY : Infinity;
          raw = reader.bars.filter((b) => b.time >= cursor && b.time < sliceEnd);
          complete = reader.complete;
          error = reader.error;
        } else {
          raw = await history.store.readMonth(key, ym);
          watermark = raw.length ? raw[raw.length - 1].time : 0;
          complete = true;
          error = null;
        }

        let bars = tf.id === '1m' ? raw : aggregateUtc(raw, tf);
        if (!complete) bars = bars.filter((b) => b.time + tf.sec <= watermark + 60);
        bars = bars.filter((b) => b.time >= bucketFrom && b.time < limit);
        if (!complete) bars = bars.filter((b) => b.time + tf.sec <= watermark);
        if (before != null && bars.length > count) bars = bars.slice(bars.length - count);
        else if (bars.length > count) bars = bars.slice(0, count);

        const short = !complete && !error && bars.length < count && reader != null && watermark < end;
        if (bars.length && !short) {
          return { bars, more: true, done: false, loading: !complete };
        }
        if (error) throw Object.assign(new Error(error), { status: 502 });
        if (complete) break;
        const need = Math.max(1, count - bars.length);
        until = watermark + Math.max(tf.sec, 60) * (need + 2);
        await reader.waitChange(45000);
      }
    } finally {
      if (reader) reader.waiters--;
    }
    cursor = end;
  }
  return { bars: [], more: false, done: true };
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
  await history.ready;

  try {
    if (route === 'chart') {
      const symbol = p.get('symbol') || '';
      const tf = parseTf(p.get('tf') || '15m');
      if (!symbol || !tf) return sendJson(res, 400, { error: 'symbol and valid tf required' });
      const ticker = toExnessSymbol(symbol);
      const now = history.now();
      const key1m = { provider: 'exness', symbol: ticker, interval: '1m' };
      const raw = await history.store.range(key1m, Math.floor(now - 45 * DAY), Math.floor(now + DAY));
      const checkedAt = lastLiveCheck.get(ticker) || 0;
      const freshEnough = raw.length > 0 && (Date.now() - checkedAt < 60000 || raw[raw.length - 1].time >= now - 120);
      let result;
      if (freshEnough) {
        const bars = (tf.id === '1m' ? raw : aggregateUtc(raw, tf)).slice(-64);
        result = { bars, more: true };
      } else {
        const ymNow = monthOf(now);
        const starts = [];
        for (const ym of [ymNow, prevMonth(ymNow)]) {
          const { days, hasMonthZip } = await currentMonthDays(ticker, ym, now);
          starts.push(...days.slice(-7).reverse());
          if (hasMonthZip) starts.push(monthBounds(ym).start);
        }
        result = { bars: [], more: false, done: true };
        for (const from of [...new Set(starts)].sort((a, b) => b - a).slice(0, 8)) {
          const candidate = await exnessPage(history, ticker, tf, from, null, 64);
          if (candidate.bars?.length) { result = candidate; break; }
        }
        if (!result.bars?.length && raw.length) {
          const bars = (tf.id === '1m' ? raw : aggregateUtc(raw, tf)).slice(-64);
          result = { bars, more: true };
        }
        if (result.bars?.length) lastLiveCheck.set(ticker, Date.now());
      }
      const meta = exnessSymbolMeta(ticker);
      return sendJson(res, 200, {
        ...result,
        meta: { name: meta.name, exchange: 'Exness', type: meta.type, precision: meta.precision, tzOffset: 0 },
      });
    }

    if (route === 'older') {
      const symbol = p.get('symbol') || '';
      const tf = parseTf(p.get('tf') || '15m');
      const forward = p.get('forward') === '1';
      const from = p.get('from') != null && p.get('from') !== '' ? Number(p.get('from')) : null;
      const before = p.get('before') != null && p.get('before') !== '' ? Number(p.get('before')) : null;
      const count = Math.min(Math.max(Number(p.get('count')) || 64, 1), 512);
      if (!symbol || !tf) return sendJson(res, 400, { error: 'symbol and valid tf required' });
      if (forward && !Number.isFinite(from)) return sendJson(res, 400, { error: 'from required' });
      if (!forward && !Number.isFinite(before)) return sendJson(res, 400, { error: 'before required' });

      const ticker = toExnessSymbol(symbol);
      if (forward) {
        return sendJson(res, 200, await exnessPage(history, ticker, tf, from, null, count));
      }
      const floor = Math.max(from ?? FIRST_EXNESS_TS, FIRST_EXNESS_TS);
      const initial = Math.max(tf.sec, 60) * count * 2;
      let last = { bars: [], more: false, done: true };
      for (const lookback of [initial, 4 * DAY, 14 * DAY, 40 * DAY]) {
        const start = Math.max(floor, before - lookback);
        const r = await exnessPage(history, ticker, tf, start, before, count);
        last = r;
        if (r.bars?.length || start <= floor) break;
      }
      return sendJson(res, 200, last);
    }

    if (route === 'quotes') {
      const symbols = String(p.get('symbols') || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 25);
      const out = [];
      for (const s of symbols) {
        const ticker = toExnessSymbol(s);
        const meta = exnessSymbolMeta(ticker);
        const key1m = { provider: 'exness', symbol: ticker, interval: '1m' };
        const now = history.now();
        const bars = await history.store.range(key1m, Math.floor(now - 7 * DAY), Math.floor(now + DAY));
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
