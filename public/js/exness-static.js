// Browser-native Exness historical tick archive loader for static hosts (GitHub Pages).
// Streams daily/monthly ZIP archives directly from ticks.ex2archive.com (CORS enabled) using
// DecompressionStream('deflate-raw'), aggregates into 1m / 1h OHLCV bars, and caches in IndexedDB.

import { basePlan, aggregateUtc, tfById, utcBucket } from './timeframes.js';
import { toExnessSymbol, exnessSymbolMeta } from './exness-instruments.js';

const EXNESS_BASE = 'https://ticks.ex2archive.com/ticks';
const DAY = 86400;
const DB_NAME = 'tradereplay.exnessCache';
const DB_VER = 1;
const STORE_MONTHS = 'months';
const STORE_DAYS = 'days';

const memMonths = new Map();
const memDays = new Map();
const dirCache = new Map();
const firstYearCache = new Map();
const inflight = new Map();

const roundPrice = (val, precision = 5) => {
  const f = 10 ** Math.min(Math.max(precision, 2), 6);
  return Math.round(val * f) / f;
};

const monthOf = (sec) => new Date(sec * 1000).toISOString().slice(0, 7);

function monthBounds(ym) {
  const [y, m] = ym.split('-').map(Number);
  return {
    start: Date.UTC(y, m - 1, 1) / 1000,
    end: Date.UTC(y, m, 1) / 1000,
  };
}

function shiftMonth(ym, delta) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
}

function concatU8(a, b) {
  if (!a || !a.length) return b;
  if (!b || !b.length) return a;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

const packBars = (bars) => bars.map((b) => [b.time, b.open, b.high, b.low, b.close, b.volume || 0]);
const unpackBars = (rows) => (rows || []).map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }));

// --- IndexedDB cache with seamless in-memory fallback (works even in private mode) -------------

let dbPromise = null;
function openDb() {
  if (dbPromise) return dbPromise;
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_MONTHS)) db.createObjectStore(STORE_MONTHS, { keyPath: 'k' });
        if (!db.objectStoreNames.contains(STORE_DAYS)) db.createObjectStore(STORE_DAYS, { keyPath: 'k' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function idbGet(storeName, key) {
  const mem = storeName === STORE_MONTHS ? memMonths : memDays;
  if (mem.has(key)) return mem.get(key);
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const req = db.transaction(storeName, 'readonly').objectStore(storeName).get(key);
      req.onsuccess = () => {
        if (req.result) mem.set(key, req.result);
        resolve(req.result || null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPut(storeName, record, persist = true) {
  const mem = storeName === STORE_MONTHS ? memMonths : memDays;
  mem.set(record.k, record);
  if (mem.size > 72) {
    const oldest = mem.keys().next().value;
    if (oldest) mem.delete(oldest);
  }
  if (!persist) return;
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(record);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
    });
  } catch { /* ignore quota / private browsing restrictions */ }
}

// --- Streaming Exness ZIP parser using DecompressionStream('deflate-raw') ----------------------

function findZipTrailerCompSize(tail) {
  const dv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Exness ZIP EOCD not found');
  const cdSize = dv.getUint32(eocd + 12, true);
  const cdInTail = eocd - cdSize;
  if (cdInTail < 0 || dv.getUint32(cdInTail, true) !== 0x02014b50) {
    throw new Error('Exness ZIP Central Directory not found');
  }
  return dv.getUint32(cdInTail + 20, true);
}

/** Streams a single-entry Exness ZIP over CORS and parses tick rows straight into 1m OHLCV bars. */
async function streamExnessZip1m(url, precision = 5, signal = null, onProgress = null) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Browser does not support DecompressionStream; run the local Backframe server.');
  }
  const res = await fetch(url, { signal });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`Exness HTTP ${res.status}`);
  if (!res.body) return [];

  const reader = res.body.getReader();
  const HOLD = 2048;
  let head = new Uint8Array(0);
  let tail = new Uint8Array(0);
  let headerParsed = false;
  let dataOffset = 0;
  let method = 8;
  let sentFileEnd = 0;

  let ds = null;
  let writer = null;
  let readLoop = null;
  let csvTail = '';
  const bars = [];
  let curMinStr = '';
  let curMin = -1;
  let o = 0, h = 0, l = 0, c = 0, v = 0;
  let lastProgressLen = 0;
  const dec = new TextDecoder('latin1');

  const consumeText = (str) => {
    const text = csvTail + str;
    let start = 0;
    let nl;
    while ((nl = text.indexOf('\n', start)) >= 0) {
      const end = (nl > start && text.charCodeAt(nl - 1) === 13) ? nl - 1 : nl;
      const line = text.slice(start, end);
      start = nl + 1;
      if (!line || line.charCodeAt(1) === 69) continue; // skip "Exness","Symbol",... header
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
        if (curMin >= 0) {
          bars.push({ time: curMin, open: o, high: h, low: l, close: c, volume: v });
          if (onProgress && bars.length - lastProgressLen >= 64) {
            lastProgressLen = bars.length;
            onProgress(bars);
          }
        }
        curMinStr = minStr;
        curMin = min;
        o = h = l = c = mid;
        v = 1;
      }
    }
    csvTail = text.slice(start);
  };

  const initStream = (compMethod) => {
    method = compMethod;
    if (method === 8) {
      ds = new DecompressionStream('deflate-raw');
      writer = ds.writable.getWriter();
      const rr = ds.readable.getReader();
      readLoop = (async () => {
        for (;;) {
          const { value, done } = await rr.read();
          if (done) break;
          consumeText(dec.decode(value, { stream: true }));
        }
        consumeText(`${dec.decode()}\n`);
        if (curMin >= 0) {
          bars.push({ time: curMin, open: o, high: h, low: l, close: c, volume: v });
          if (onProgress && bars.length - lastProgressLen >= 64) {
            lastProgressLen = bars.length;
            onProgress(bars);
          }
        }
      })();
    } else if (method === 0) {
      readLoop = Promise.resolve();
    } else {
      throw new Error(`Unsupported Exness ZIP compression method ${method}`);
    }
  };

  const pushCompressed = async (chunk) => {
    if (!chunk.length) return;
    if (method === 8) await writer.write(chunk);
    else consumeText(dec.decode(chunk, { stream: true }));
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!headerParsed) {
        head = concatU8(head, value);
        if (head.length >= 30) {
          const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
          const compMethod = dv.getUint16(8, true);
          dataOffset = 30 + dv.getUint16(26, true) + dv.getUint16(28, true);
          if (head.length >= dataOffset) {
            initStream(compMethod);
            headerParsed = true;
            sentFileEnd = dataOffset;
            tail = head.subarray(dataOffset);
            head = null;
          }
        }
      } else {
        tail = concatU8(tail, value);
      }

      if (headerParsed && tail.length > HOLD) {
        const sendLen = tail.length - HOLD;
        await pushCompressed(tail.subarray(0, sendLen));
        sentFileEnd += sendLen;
        tail = tail.subarray(sendLen);
      }
    }

    if (!headerParsed) return [];
    const compSize = findZipTrailerCompSize(tail);
    const remLen = Math.max(0, (dataOffset + compSize) - sentFileEnd);
    if (remLen > 0) await pushCompressed(tail.subarray(0, Math.min(remLen, tail.length)));
    if (method === 8) {
      await writer.close();
      await readLoop;
    } else {
      consumeText(`${dec.decode()}\n`);
      if (curMin >= 0) bars.push({ time: curMin, open: o, high: h, low: l, close: c, volume: v });
    }
    return bars;
  } catch (e) {
    try { await reader.cancel(); } catch { /* ignore */ }
    if (writer) try { await writer.abort(e); } catch { /* ignore */ }
    throw e;
  }
}

async function listExnessDir(subpath, signal = null) {
  if (dirCache.has(subpath)) return dirCache.get(subpath);
  const res = await fetch(`${EXNESS_BASE}/${subpath}`, { signal });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`Exness listing HTTP ${res.status}`);
  const rows = await res.json().catch(() => []);
  const list = Array.isArray(rows) ? rows : [];
  const ymCur = new Date().toISOString().slice(0, 7).replace('-', '/');
  if (list.length && !subpath.includes(`/${ymCur}/`)) {
    dirCache.set(subpath, list);
  }
  return list;
}

async function exnessFirstYear(sym, signal = null) {
  if (firstYearCache.has(sym)) return firstYearCache.get(sym);
  const dirs = await listExnessDir(`${encodeURIComponent(sym)}/`, signal).catch(() => []);
  const years = dirs.map((d) => Number(d.name)).filter((y) => Number.isInteger(y) && y >= 2005 && y <= 2100).sort((a, b) => a - b);
  const yr = years.length ? years[0] : 2015;
  if (years.length) firstYearCache.set(sym, yr);
  return yr;
}

function dedupe(key, fn) {
  if (inflight.has(key)) return inflight.get(key);
  const p = fn().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function fetchDay1m(sym, y, m, dd, precision, signal = null) {
  const ymd = `${y}-${m}-${dd}`;
  const cacheKey = `${sym}|${ymd}`;
  const nowSec = Math.floor(Date.now() / 1000);
  const dayEnd = Date.UTC(Number(y), Number(m) - 1, Number(dd) + 1) / 1000;
  const isPastDay = dayEnd < nowSec - 1800;

  const cached = await idbGet(STORE_DAYS, cacheKey);
  if (cached && (cached.complete || Date.now() - cached.ts < 60000)) {
    return unpackBars(cached.bars);
  }

  return dedupe(`day:${cacheKey}`, async () => {
    const url = `${EXNESS_BASE}/${encodeURIComponent(sym)}/${y}/${m}/${dd}/Exness_${encodeURIComponent(sym)}_${y}_${m}_${dd}.zip`;
    const bars = await streamExnessZip1m(url, precision, signal);
    await idbPut(STORE_DAYS, { k: cacheKey, complete: isPastDay, ts: Date.now(), bars: packBars(bars) }, isPastDay);
    return bars;
  });
}

const activeStreams = new Map();

async function ensureMonthRaw(sym, ym, interval, precision, { maxRecentDays = null, sinceDay = null, untilUtc = null, minRaw = 0, signal = null } = {}) {
  const monthKey = `${sym}|${interval}|${ym}`;
  const cached = await idbGet(STORE_MONTHS, monthKey);
  if (cached?.complete) return unpackBars(cached.bars);

  const [y, m] = ym.split('-');
  const { end } = monthBounds(ym);
  const nowSec = Math.floor(Date.now() / 1000);
  const isOngoing = end > nowSec - 3600;

  if (!isOngoing) {
    const streamKey = `${sym}|${ym}`;
    const pickInterval = (full) => (interval === '1h' ? full.bars1h : full.bars1m);
    let entry = activeStreams.get(streamKey);
    if (!entry) {
      const listeners = new Set();
      const entryObj = { bars1m: [], listeners, done: null };
      entryObj.done = (async () => {
        try {
          const [again1m, again1h] = await Promise.all([
            idbGet(STORE_MONTHS, `${sym}|1m|${ym}`),
            idbGet(STORE_MONTHS, `${sym}|1h|${ym}`),
          ]);
          if (again1m?.complete) {
            const bars1m = unpackBars(again1m.bars);
            const bars1h = again1h?.complete ? unpackBars(again1h.bars) : aggregateUtc(bars1m, tfById('1h'));
            return { bars1m, bars1h };
          }
          const url = `${EXNESS_BASE}/${encodeURIComponent(sym)}/${y}/${m}/Exness_${encodeURIComponent(sym)}_${y}_${m}.zip`;
          const bars1m = await streamExnessZip1m(url, precision, null, (partial) => {
            entryObj.bars1m = partial.slice();
            for (const fn of listeners) fn();
          });
          entryObj.bars1m = bars1m;
          const bars1h = aggregateUtc(bars1m, tfById('1h'));
          await idbPut(STORE_MONTHS, { k: `${sym}|1m|${ym}`, complete: true, ts: Date.now(), bars: packBars(bars1m) }, true);
          await idbPut(STORE_MONTHS, { k: `${sym}|1h|${ym}`, complete: true, ts: Date.now(), bars: packBars(bars1h) }, true);
          return { bars1m, bars1h };
        } finally {
          for (const fn of listeners) fn();
          if (activeStreams.get(streamKey) === entryObj) activeStreams.delete(streamKey);
        }
      })();
      entry = entryObj;
      activeStreams.set(streamKey, entry);
    }

    if (untilUtc != null || minRaw > 0) {
      const sliceRaw = () => (interval === '1h' ? aggregateUtc(entry.bars1m, tfById('1h')) : entry.bars1m.slice());
      const readyNow = () => {
        const len = entry.bars1m.length;
        if (!len) return false;
        const last = entry.bars1m[len - 1].time;
        return (untilUtc == null || last >= untilUtc) && len >= minRaw;
      };
      if (readyNow()) return sliceRaw();
      return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (fn, arg) => {
          if (settled) return;
          settled = true;
          entry.listeners.delete(check);
          signal?.removeEventListener('abort', onAbort);
          fn(arg);
        };
        const check = () => { if (readyNow()) finish(resolve, sliceRaw()); };
        const onAbort = () => finish(reject, signal.reason);
        if (signal?.aborted) { onAbort(); return; }
        signal?.addEventListener('abort', onAbort, { once: true });
        entry.listeners.add(check);
        entry.done.then((full) => finish(resolve, pickInterval(full)), (err) => finish(reject, err));
      });
    }
    return entry.done.then(pickInterval);
  }

  const entries = await listExnessDir(`${encodeURIComponent(sym)}/${y}/${m}/`, signal);
  const allDays = entries.filter((e) => e.type === 'directory' && /^\d{2}$/.test(e.name)).map((e) => e.name).sort();
  let targetDays = maxRecentDays ? allDays.slice(-maxRecentDays) : allDays;
  if (sinceDay != null) {
    const filtered = targetDays.filter((dd) => Number(dd) >= sinceDay);
    targetDays = filtered.length ? filtered : targetDays.slice(-1);
  }
  const byTime = new Map();
  if (sinceDay != null || untilUtc != null) {
    for (const dd of targetDays) {
      const dayBars = await fetchDay1m(sym, y, m, dd, precision, signal);
      for (const b of dayBars) byTime.set(b.time, b);
      if (untilUtc != null && dayBars.length && dayBars[dayBars.length - 1].time >= untilUtc && byTime.size >= minRaw) break;
    }
  } else {
    const dayLists = await Promise.all(targetDays.map((dd) => fetchDay1m(sym, y, m, dd, precision, signal)));
    for (const dayBars of dayLists) for (const b of dayBars) byTime.set(b.time, b);
  }
  const bars1m = [...byTime.values()].sort((a, b) => a.time - b.time);
  return interval === '1h' ? aggregateUtc(bars1m, tfById('1h')) : bars1m;
}

const aggregate = (raw, tf, plan) => (plan.agg ? aggregateUtc(raw, tf) : raw);

export async function exnessStaticInitial(ticker, tf, signal = null) {
  const sym = toExnessSymbol(ticker) || ticker.toUpperCase();
  const meta = exnessSymbolMeta(sym);
  const plan = basePlan(tf, 'exness');
  const nowSec = Math.floor(Date.now() / 1000);
  const ymNow = monthOf(nowSec);

  let raw = await ensureMonthRaw(sym, ymNow, plan.base.id, meta.precision, { maxRecentDays: tf.daily ? null : 1, signal });
  if (!tf.daily && !raw.length) {
    raw = await ensureMonthRaw(sym, shiftMonth(ymNow, -1), plan.base.id, meta.precision, { maxRecentDays: 1, signal }).catch(() => []);
  }
  let bars = aggregate(raw, tf, plan);
  // Intraday charts show the latest available day immediately; older history is paged in later.
  if (!tf.daily) return bars;
  const minNeeded = tf.unit === 'M' ? 12 : tf.unit === 'W' ? 24 : 30;

  let minYear = 2015;
  if (bars.length < minNeeded) {
    minYear = await exnessFirstYear(sym, signal).catch(() => 2015);
  }
  const minYm = `${minYear}-01`;

  let cursorYm = shiftMonth(ymNow, -1);
  for (let step = 0; step < 3 && bars.length < minNeeded && cursorYm >= minYm; step++) {
    const prevRaw = await ensureMonthRaw(sym, cursorYm, plan.base.id, meta.precision, { signal }).catch(() => []);
    if (prevRaw.length) {
      raw = prevRaw.concat(raw);
      bars = aggregate(raw, tf, plan);
    }
    cursorYm = shiftMonth(cursorYm, -1);
  }

  return bars.length > 1500 ? bars.slice(-1500) : bars;
}

export async function exnessStaticOlder(ticker, tf, beforeUtc, { fromUtc = null, count = 1200, signal = null } = {}) {
  const sym = toExnessSymbol(ticker) || ticker.toUpperCase();
  const meta = exnessSymbolMeta(sym);
  const plan = basePlan(tf, 'exness');
  const minYear = await exnessFirstYear(sym, signal).catch(() => 2015);
  const minYm = `${minYear}-01`;

  let cursorYm = monthOf(Math.max(0, beforeUtc - 1));
  const chunks = [];
  let maxMonths = tf.daily ? 12 : (fromUtc != null ? 12 : 3);

  while (maxMonths-- > 0 && cursorYm >= minYm) {
    const chunk = await ensureMonthRaw(sym, cursorYm, plan.base.id, meta.precision, { signal }).catch(() => []);
    const earlier = chunk.filter((b) => b.time < beforeUtc);
    if (earlier.length) chunks.unshift(earlier);
    const collected = chunks.length === 1 ? chunks[0] : chunks.flat();
    const agg = aggregate(collected, tf, plan);
    if (fromUtc != null) {
      if (agg.length && agg[0].time <= fromUtc) break;
    } else if (agg.length >= Math.min(count, tf.daily ? 60 : 120)) {
      break;
    }
    cursorYm = shiftMonth(cursorYm, -1);
  }

  const collected = chunks.length === 1 ? chunks[0] : chunks.flat();
  const out = aggregate(collected, tf, plan).filter((b) => b.time < beforeUtc);
  const done = cursorYm < minYm;
  return { bars: out, done };
}

export async function exnessStaticWindow(ticker, tf, fromUtc, count = 64, signal = null) {
  const sym = toExnessSymbol(ticker) || ticker.toUpperCase();
  const meta = exnessSymbolMeta(sym);
  const plan = basePlan(tf, 'exness');
  const nowSec = Math.floor(Date.now() / 1000);
  const nowYm = monthOf(nowSec);
  const minYear = await exnessFirstYear(sym, signal).catch(() => 2015);
  const minYm = `${minYear}-01`;
  const bucketFrom = Math.min(fromUtc, utcBucket(fromUtc, tf));

  let cursorYm = monthOf(Math.max(0, bucketFrom));
  if (cursorYm < minYm) cursorYm = minYm;

  const collected = [];
  const maxSteps = tf.daily ? 24 : 6;
  const spanSec = Math.max(tf.sec, 60) * (count + 4);
  const weekendPad = (Math.floor(spanSec / 432000) + 1) * 172800;
  for (let i = 0; i < maxSteps && cursorYm <= nowYm; i++) {
    const startDay = i === 0 && cursorYm === nowYm ? new Date(bucketFrom * 1000).getUTCDate() : null;
    const untilUtc = bucketFrom + spanSec + weekendPad;
    const chunk = await ensureMonthRaw(sym, cursorYm, plan.base.id, meta.precision, {
      sinceDay: startDay,
      untilUtc,
      minRaw: count * (plan.factor || 1),
      signal,
    }).catch(() => []);
    for (const b of chunk) if (b.time >= bucketFrom) collected.push(b);
    const agg = aggregate(collected, tf, plan);
    if (agg.length >= count) break;
    cursorYm = shiftMonth(cursorYm, 1);
  }

  let bars = aggregate(collected, tf, plan);
  if (bars.length > count) bars = bars.slice(0, count);
  const more = cursorYm <= nowYm || (bars.length > 0 && bars[bars.length - 1].time < nowSec - DAY);
  return { bars, more };
}

export async function exnessStaticLatest(ticker, tf, signal = null) {
  const sym = toExnessSymbol(ticker) || ticker.toUpperCase();
  const meta = exnessSymbolMeta(sym);
  const plan = basePlan(tf, 'exness');
  const nowSec = Math.floor(Date.now() / 1000);
  const ymNow = monthOf(nowSec);
  const [y, m] = ymNow.split('-');
  const entries = await listExnessDir(`${encodeURIComponent(sym)}/${y}/${m}/`, signal).catch(() => []);
  const latestDay = entries.filter((e) => e.type === 'directory' && /^\d{2}$/.test(e.name)).map((e) => e.name).sort().pop();
  if (!latestDay) return [];
  const bars1m = await fetchDay1m(sym, y, m, latestDay, meta.precision, signal).catch(() => []);
  const raw = plan.base.id === '1h' ? aggregateUtc(bars1m, tfById('1h')) : bars1m;
  return aggregate(raw, tf, plan);
}

export async function exnessStaticQuote(ticker) {
  const sym = toExnessSymbol(ticker) || ticker.toUpperCase();
  const meta = exnessSymbolMeta(sym);
  const nowSec = Math.floor(Date.now() / 1000);
  for (let back = 0; back < 2; back++) {
    const ym = shiftMonth(monthOf(nowSec), -back);
    const [y, m] = ym.split('-');
    const entries = await listExnessDir(`${encodeURIComponent(sym)}/${y}/${m}/`).catch(() => []);
    const latestDay = entries.filter((e) => e.type === 'directory' && /^\d{2}$/.test(e.name)).map((e) => e.name).sort().pop();
    if (!latestDay) continue;
    const bars = await fetchDay1m(sym, y, m, latestDay, meta.precision).catch(() => []);
    if (!bars.length) continue;
    const last = bars[bars.length - 1];
    const open = bars[0];
    const change = open?.open ? ((last.close - open.open) / open.open) * 100 : null;
    return { symbol: meta.full, price: last.close, change, precision: meta.precision, name: meta.name };
  }
  return null;
}
