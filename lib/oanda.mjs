// Server-side OANDA v20 data handlers & SSE pricing stream.
// Reuses public/js/oanda-api.js & public/js/oanda-instruments.js so symbol translation and
// OANDA candle parsing share one implementation across server and static browser modes.

import { parseTf, basePlan, groupBars, utcBucket } from '../public/js/timeframes.js';
import {
  toOandaInstrument,
  oandaSymbolMeta,
  allOandaInstruments,
} from '../public/js/oanda-instruments.js';
import {
  testOandaToken,
  fetchOandaInstruments,
  fetchOandaCandles,
  fetchOandaPricing,
  oandaBaseUrl,
  parseOandaTime,
} from '../public/js/oanda-api.js';
import { monthOf } from './history-store.mjs';

const DAY_REF_TTL = 10 * 60 * 1000;
const INST_TTL = 60 * 60 * 1000;

let instCache = null; // { t, env, accountId, rows }
const dayRefCache = new Map(); // instrument -> { t, open, prevClose }

/** History key for storing intraday OANDA candles (< 1h) on disk when downloaded. */
export function oandaKey(symbol, tf, history) {
  const [src, raw] = String(symbol || '').split(':');
  if (src !== 'OANDA' || !history?.settings?.oanda?.token) return null;
  const instrument = toOandaInstrument(raw);
  const t = parseTf(tf);
  const plan = instrument && t ? basePlan(t, 'oanda') : null;
  return plan && plan.base.sec < 3600 ? { provider: 'oanda', symbol: instrument, interval: plan.base.id } : null;
}

export async function testOanda(oanda) {
  const token = String(oanda?.token || '').trim();
  const env = oanda?.env === 'live' ? 'live' : oanda?.env === 'practice' ? 'practice' : 'auto';
  return testOandaToken(token, env);
}

export function clearOandaCaches() {
  instCache = null;
  dayRefCache.clear();
}

function aggregateIfNeeded(rawBars, tf, plan) {
  if (!plan.agg) return rawBars;
  const out = groupBars(rawBars, (t) => utcBucket(t, tf));
  if (rawBars.length && out.length && utcBucket(rawBars[0].time, tf) < rawBars[0].time) out.shift();
  return out;
}

function noteOandaHistory(history, instrument, plan, rawBars) {
  if (!history || plan.base.sec >= 3600 || !rawBars.length) return;
  const key = { provider: 'oanda', symbol: instrument, interval: plan.base.id };
  const byMonth = new Map();
  const cutoff = Math.floor(Date.now() / 1000) - plan.base.sec;
  for (const b of rawBars) {
    if (b.time > cutoff) continue;
    const ym = monthOf(b.time);
    if (!byMonth.has(ym)) byMonth.set(ym, []);
    byMonth.get(ym).push(b);
  }
  for (const [ym, bars] of byMonth) history.store.writeMonth(key, ym, bars).catch(() => {});
}

async function getCreds(history) {
  if (!history) return null;
  await history.ready;
  const o = history.settings.oanda;
  return o?.token ? o : null;
}

async function dayReference(creds, instrument) {
  const cached = dayRefCache.get(instrument);
  if (cached && Date.now() - cached.t < DAY_REF_TTL) return cached;
  try {
    const bars = await fetchOandaCandles({
      token: creds.token,
      env: creds.env,
      instrument,
      granularity: 'D',
      unit: 'D',
      count: 2,
      includeIncomplete: true,
    });
    const last = bars[bars.length - 1];
    const prev = bars.length > 1 ? bars[bars.length - 2] : null;
    const ref = { t: Date.now(), open: last?.open ?? null, prevClose: prev?.close ?? last?.open ?? null };
    dayRefCache.set(instrument, ref);
    if (dayRefCache.size > 500) dayRefCache.clear();
    return ref;
  } catch {
    return { t: Date.now(), open: null, prevClose: null };
  }
}

function trustedStreamOrigin(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
  const hostname = host.replace(/:\d+$/, '');
  const isLocal = hostname === 'localhost' || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || /^\[[0-9a-f:.]+\]$/.test(hostname);
  const origin = req.headers.origin;
  if (origin) {
    try { return new URL(origin).host.toLowerCase() === host; } catch { return false; }
  }
  const sfs = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  return isLocal || sfs === 'same-origin';
}

export async function handleOanda(url, req, res, { history, trustedRequest, sendJson, sendPrivate }) {
  const route = url.pathname.slice('/api/oanda/'.length);
  const p = url.searchParams;

  if (route === 'instruments') {
    const creds = await getCreds(history);
    if (!creds) return sendJson(res, 200, { configured: false, instruments: allOandaInstruments() });
    if (instCache && instCache.accountId === creds.accountId && instCache.env === creds.env && Date.now() - instCache.t < INST_TTL) {
      return sendJson(res, 200, { configured: true, instruments: instCache.rows });
    }
    try {
      const got = await fetchOandaInstruments(creds);
      instCache = { t: Date.now(), env: got.env, accountId: got.accountId, rows: got.instruments };
      return sendJson(res, 200, { configured: true, instruments: got.instruments });
    } catch {
      return sendJson(res, 200, { configured: true, instruments: allOandaInstruments() });
    }
  }

  if (route === 'stream') {
    if (!trustedStreamOrigin(req)) return sendPrivate(res, 403, { error: 'Forbidden' });
    const creds = await getCreds(history);
    if (!creds) return sendPrivate(res, 401, { error: 'No OANDA API token configured', code: 'NEEDS_KEY' });
    return streamPricing(url, req, res, creds);
  }

  if (!trustedRequest(req)) return sendPrivate(res, 403, { error: 'Forbidden' });
  const creds = await getCreds(history);
  if (!creds) {
    return sendPrivate(res, 401, {
      error: 'OANDA charts need a free OANDA Practice (or Live) API token.',
      code: 'NEEDS_KEY',
    });
  }

  try {
    if (route === 'chart') {
      const symbol = p.get('symbol') || '';
      const tf = parseTf(p.get('tf') || '1h');
      const live = p.get('live') === '1';
      if (!symbol || !tf) return sendPrivate(res, 400, { error: 'symbol and valid tf required' });
      const instrument = toOandaInstrument(symbol);
      const plan = basePlan(tf, 'oanda');
      const fetchCount = live ? Math.max(5, Math.min(200, (plan.factor || 1) * 4)) : Math.min(5000, Math.max(500, (plan.factor || 1) * 500));
      const raw = await fetchOandaCandles({
        token: creds.token,
        env: creds.env,
        instrument,
        granularity: plan.native,
        unit: plan.base.unit,
        count: fetchCount,
        includeIncomplete: true,
      });
      if (!live) noteOandaHistory(history, instrument, plan, raw);
      const bars = aggregateIfNeeded(raw, tf, plan);
      const metaInfo = oandaSymbolMeta(instrument);
      return sendPrivate(res, 200, {
        bars,
        more: raw.length >= fetchCount - 2,
        instrument,
        meta: {
          name: metaInfo.name,
          exchange: 'OANDA',
          type: metaInfo.type,
          precision: metaInfo.precision,
          tzOffset: 0,
        },
      });
    }

    if (route === 'older') {
      const symbol = p.get('symbol') || '';
      const tf = parseTf(p.get('tf') || '1h');
      const forward = p.get('forward') === '1';
      const from = p.get('from') != null && p.get('from') !== '' ? Number(p.get('from')) : null;
      const before = p.get('before') != null && p.get('before') !== '' ? Number(p.get('before')) : null;
      const count = Math.min(Math.max(Number(p.get('count')) || 1500, 1), 50000);
      if (!symbol || !tf) return sendPrivate(res, 400, { error: 'symbol and valid tf required' });
      if (forward && !Number.isFinite(from)) return sendPrivate(res, 400, { error: 'from required' });
      if (!forward && !Number.isFinite(before)) return sendPrivate(res, 400, { error: 'before required' });

      const instrument = toOandaInstrument(symbol);
      const plan = basePlan(tf, 'oanda');

      // Prefer disk cache first for intraday history if this span is already stored completely.
      const diskKey = plan.base.sec < 3600 ? { provider: 'oanda', symbol: instrument, interval: plan.base.id } : null;
      if (diskKey && history && !plan.base.daily) {
        const idx = await history.store.index(diskKey);
        const targetYm = monthOf(forward ? from : Math.max(0, before - 1));
        if (idx.months[targetYm]?.complete) {
          const histCount = Math.min(50000, count * (plan.factor || 1));
          const r = forward
            ? await history.window(diskKey, { from, count: histCount })
            : await history.older(diskKey, { before, count: histCount, from });
          if (r.bars.length) {
            const bars = aggregateIfNeeded(r.bars, tf, plan);
            if (plan.agg && r.more && bars.length > 1) bars.pop();
            return sendPrivate(res, 200, { bars, more: !!r.more, ask: r.ask || null });
          }
        }
      }

      const fetchCount = Math.min(5000, Math.max(500, count * (plan.factor || 1)));
      const raw = await fetchOandaCandles({
        token: creds.token,
        env: creds.env,
        instrument,
        granularity: plan.native,
        unit: plan.base.unit,
        ...(forward ? { from } : { to: before }),
        count: fetchCount,
        includeIncomplete: forward,
      });
      noteOandaHistory(history, instrument, plan, raw);
      const bars = aggregateIfNeeded(raw, tf, plan);
      const more = raw.length >= fetchCount - 2;
      if (forward && plan.agg && more && bars.length > 1) bars.pop();
      return sendPrivate(res, 200, {
        bars: forward ? bars : bars.filter((b) => b.time < before),
        more,
        ask: null,
      });
    }

    if (route === 'books') {
      const symbol = p.get('symbol') || '';
      const instrument = toOandaInstrument(symbol);
      if (!instrument) return sendPrivate(res, 400, { error: 'Unknown OANDA instrument' });
      const base = oandaBaseUrl(creds.env, 'api');
      const headers = { Authorization: `Bearer ${creds.token}`, 'Accept-Datetime-Format': 'UNIX' };
      const [obRes, pbRes] = await Promise.allSettled([
        fetch(`${base}/v3/instruments/${encodeURIComponent(instrument)}/orderBook`, { headers, signal: AbortSignal.timeout(7000) }),
        fetch(`${base}/v3/instruments/${encodeURIComponent(instrument)}/positionBook`, { headers, signal: AbortSignal.timeout(7000) }),
      ]);
      const ob = obRes.status === 'fulfilled' && obRes.value.ok ? (await obRes.value.json().catch(() => null))?.orderBook : null;
      const pb = pbRes.status === 'fulfilled' && pbRes.value.ok ? (await pbRes.value.json().catch(() => null))?.positionBook : null;
      return sendPrivate(res, 200, { instrument, orderBook: ob, positionBook: pb });
    }

    if (route === 'quotes') {
      const symbols = String(p.get('symbols') || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 50);
      if (!symbols.length) return sendPrivate(res, 200, []);
      let acct = creds.accountId;
      if (!acct) {
        const checked = await testOanda(creds);
        if (!checked.ok) return sendPrivate(res, 401, { error: 'OANDA rejected API token', code: 'NEEDS_KEY' });
        acct = checked.accountId;
      }
      const mapByInst = new Map();
      for (const s of symbols) {
        const inst = toOandaInstrument(s);
        if (inst) mapByInst.set(inst, s.includes(':') ? s : `OANDA:${toOandaInstrument(s).replace(/_/g, '')}`);
      }
      const prices = await fetchOandaPricing({
        token: creds.token,
        env: creds.env,
        accountId: acct,
        instruments: [...mapByInst.keys()],
      });
      const refs = await Promise.all(prices.map((pr) => dayReference(creds, pr.instrument)));
      const rows = prices.map((pr, i) => {
        const meta = oandaSymbolMeta(pr.instrument);
        const ref = refs[i]?.prevClose ?? refs[i]?.open;
        return {
          symbol: meta.full,
          instrument: pr.instrument,
          price: pr.mid,
          bid: pr.bid,
          ask: pr.ask,
          change: ref ? ((pr.mid - ref) / ref) * 100 : null,
          precision: meta.precision,
          name: meta.name,
        };
      });
      return sendPrivate(res, 200, rows);
    }

    return sendPrivate(res, 404, { error: 'Not found' });
  } catch (e) {
    if (e.code === 'oanda-auth') return sendPrivate(res, 401, { error: e.message, code: 'NEEDS_KEY' });
    return sendPrivate(res, e.status || 502, { error: e.message || String(e), code: e.code || null });
  }
}

async function streamPricing(url, req, res, creds) {
  const symbols = String(url.searchParams.get('symbols') || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 25);
  const instruments = [...new Set(symbols.map(toOandaInstrument).filter(Boolean))];
  if (!instruments.length) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'symbols required' }));
  }
  let acct = creds.accountId;
  if (!acct) {
    const checked = await testOanda(creds);
    if (!checked.ok) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'OANDA token rejected', code: 'NEEDS_KEY' }));
    }
    acct = checked.accountId;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write(': connected\n\n');

  const ac = new AbortController();
  let closed = false;
  req.on('close', () => { closed = true; ac.abort(); });

  const refs = new Map();
  Promise.all(instruments.map(async (inst) => {
    refs.set(inst, await dayReference(creds, inst));
  })).catch(() => {});

  const keepalive = setInterval(() => {
    if (!closed) res.write(': ping\n\n');
  }, 25000);

  try {
    const streamUrl = `${oandaBaseUrl(creds.env, 'stream')}/v3/accounts/${encodeURIComponent(acct)}/pricing/stream?instruments=${encodeURIComponent(instruments.join(','))}`;
    const r = await fetch(streamUrl, {
      headers: {
        Authorization: `Bearer ${creds.token}`,
        'Accept-Datetime-Format': 'UNIX',
      },
      signal: ac.signal,
    });
    if (!r.ok || !r.body) throw new Error(`Stream HTTP ${r.status}`);
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (!closed) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.type !== 'PRICE') continue;
        const bid = Number(msg.bids?.[0]?.price ?? msg.closeoutBid);
        const ask = Number(msg.asks?.[0]?.price ?? msg.closeoutAsk);
        const mid = Number.isFinite(bid) && Number.isFinite(ask) ? (bid + ask) / 2 : (Number.isFinite(bid) ? bid : ask);
        if (!Number.isFinite(mid)) continue;
        const meta = oandaSymbolMeta(msg.instrument);
        const ref = refs.get(msg.instrument);
        const base = ref?.prevClose ?? ref?.open;
        const change = base ? ((mid - base) / base) * 100 : null;
        res.write(`data: ${JSON.stringify({ s: meta.full, p: mid, o: base, c: change, t: parseOandaTime(msg.time) })}\n\n`);
      }
    }
  } catch {
    /* client closed or upstream disconnected; EventSource retries automatically */
  } finally {
    clearInterval(keepalive);
    if (!res.writableEnded) res.end();
  }
}
