// Pure OANDA v20 REST client & candle parser.
// Uses only standard Fetch / Web APIs so both browser (static mode) and Node (server mode) share it.

import { mergeOandaInstruments } from './oanda-instruments.js';

export const OANDA_HOSTS = {
  practice: { rest: 'https://api-fxpractice.oanda.com', stream: 'https://stream-fxpractice.oanda.com' },
  live: { rest: 'https://api-fxtrade.oanda.com', stream: 'https://stream-fxtrade.oanda.com' },
};

const DAY = 86400;
const GRAN_SEC = {
  S5: 5, S10: 10, S15: 15, S30: 30,
  M1: 60, M2: 120, M4: 240, M5: 300, M10: 600, M15: 900, M30: 1800,
  H1: 3600, H2: 7200, H3: 10800, H4: 14400, H6: 21600, H8: 28800, H12: 43200,
  D: 86400, W: 604800, M: 2629800,
};

export const oandaGranularitySec = (gran) => GRAN_SEC[gran] || 60;

/** Parses OANDA UNIX ("1700000000.000000000") or RFC3339 ("2024-01-01T00:00:00Z") timestamps → UTC seconds. */
export function parseOandaTime(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.floor(raw);
  const s = String(raw ?? '').trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Math.floor(Number(s));
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : NaN;
}

/**
 * Aligns daily/weekly/monthly FX bar labels to UTC calendar dates while preserving OANDA's
 * 17:00 America/New_York OHLC rollover (Sunday 21:00/22:00 UTC → Monday 00:00 UTC).
 */
export function normalizeOandaBarTime(utcSec, unit = 'm') {
  if (unit === 'D') return Math.floor((utcSec + 5 * 3600) / DAY) * DAY;
  if (unit === 'W') {
    const day = Math.floor((utcSec + 5 * 3600) / DAY);
    return (day - ((((day + 3) % 7) + 7) % 7)) * DAY;
  }
  if (unit === 'M') {
    const d = new Date((utcSec + 4 * DAY) * 1000);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
  }
  return Math.floor(utcSec);
}

/** Parses an OANDA /candles payload into sorted OHLCV bars (deduped by bar timestamp). */
export function parseOandaCandles(json, { includeIncomplete = true, unit = 'm' } = {}) {
  const byTime = new Map();
  for (const c of json?.candles || []) {
    if (!includeIncomplete && c.complete === false) continue;
    const price = c.mid || c.bid || c.ask;
    if (!price) continue;
    const rawTime = parseOandaTime(c.time);
    const open = +price.o, high = +price.h, low = +price.l, close = +price.c;
    if (!Number.isFinite(rawTime) || !Number.isFinite(close)) continue;
    const time = normalizeOandaBarTime(rawTime, unit);
    byTime.set(time, { time, rawTime, open, high, low, close, volume: +(c.volume || 0), complete: c.complete !== false });
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

export function oandaBaseUrl(env = 'practice', kind = 'rest') {
  return (OANDA_HOSTS[env === 'live' ? 'live' : 'practice'])[kind];
}

export async function oandaGetJson({ token, env = 'practice', path, params = null, signal, fetchImpl = fetch }) {
  const clean = String(token || '').trim();
  if (!clean) throw Object.assign(new Error('No OANDA API token configured'), { code: 'NEEDS_KEY', status: 401 });
  const qs = params ? `?${new URLSearchParams(params)}` : '';
  const r = await fetchImpl(`${oandaBaseUrl(env, 'rest')}${path}${qs}`, {
    headers: {
      Authorization: `Bearer ${clean}`,
      'Accept-Datetime-Format': 'UNIX',
      Accept: 'application/json',
    },
    signal: signal ?? AbortSignal.timeout(30000),
  });
  const json = await r.json().catch(() => null);
  if (!r.ok || !json) {
    const msg = json?.errorMessage || `OANDA HTTP ${r.status}`;
    const err = new Error(msg);
    err.status = r.status;
    if (r.status === 401 || r.status === 403) err.code = 'oanda-auth';
    throw err;
  }
  return json;
}

/**
 * Validates an OANDA Personal Access Token and discovers its default accountId.
 * When `env === 'auto'`, tests Practice first and falls back to Live on auth rejection.
 */
export async function testOandaToken(token, env = 'auto', { fetchImpl = fetch, signal } = {}) {
  const clean = String(token || '').trim();
  if (!clean) return { ok: false, error: 'missing' };
  const order = env === 'live' ? ['live'] : env === 'practice' ? ['practice'] : ['practice', 'live'];
  let lastErr = null;
  for (const cand of order) {
    try {
      const json = await oandaGetJson({ token: clean, env: cand, path: '/v3/accounts', fetchImpl, signal });
      const accounts = Array.isArray(json.accounts) ? json.accounts : [];
      if (!accounts.length) continue;
      return { ok: true, env: cand, accountId: accounts[0].id, accounts: accounts.map((a) => a.id) };
    } catch (e) {
      lastErr = e;
      if (e.code !== 'oanda-auth') return { ok: false, error: e.message };
    }
  }
  return { ok: false, error: lastErr?.code === 'oanda-auth' ? 'auth' : (lastErr?.message || 'auth') };
}

/** Fetches all tradable instruments for an OANDA account and merges with catalog metadata. */
export async function fetchOandaInstruments({ token, env = 'practice', accountId, fetchImpl = fetch, signal }) {
  let acct = accountId;
  if (!acct) {
    const t = await testOandaToken(token, env, { fetchImpl, signal });
    if (!t.ok) throw Object.assign(new Error(t.error === 'auth' ? 'OANDA rejected the API token' : t.error), { code: 'oanda-auth', status: 401 });
    acct = t.accountId;
    env = t.env;
  }
  const json = await oandaGetJson({ token, env, path: `/v3/accounts/${encodeURIComponent(acct)}/instruments`, fetchImpl, signal });
  return { env, accountId: acct, instruments: mergeOandaInstruments(json.instruments) };
}

/**
 * Fetches OHLCV candles from OANDA v20 `/v3/instruments/{instrument}/candles`.
 * Safely handles OANDA's rule that `count` cannot accompany both `from` and `to`, automatically
 * paginating in 5,000-candle chunks when both `[from, to)` bounds are supplied.
 */
export async function fetchOandaCandles({
  token,
  env = 'practice',
  instrument,
  granularity = 'H1',
  unit = 'm',
  from = null,
  to = null,
  count = 500,
  includeIncomplete = true,
  dailyAlignment = 17,
  alignmentTimezone = 'America/New_York',
  maxPages = 24,
  fetchImpl = fetch,
  signal,
}) {
  const daily = unit === 'D' || unit === 'W' || unit === 'M';
  const baseParams = {
    price: 'M',
    granularity,
    ...(granularity.startsWith('H') || daily ? { dailyAlignment: String(dailyAlignment), alignmentTimezone } : {}),
    ...(granularity === 'W' ? { weeklyAlignment: 'Sunday' } : {}),
  };

  if (from != null && to != null) {
    const byTime = new Map();
    let cursor = Math.max(0, Math.floor(from) - (daily ? 5 * 3600 : 0));
    const endCutoff = Math.floor(to);
    for (let page = 0; page < maxPages; page++) {
      const params = { ...baseParams, from: String(cursor), count: '5000' };
      const json = await oandaGetJson({ token, env, path: `/v3/instruments/${encodeURIComponent(instrument)}/candles`, params, fetchImpl, signal });
      const rows = parseOandaCandles(json, { includeIncomplete, unit });
      if (!rows.length) break;
      for (const b of rows) {
        if (b.time >= from && b.time < endCutoff) byTime.set(b.time, b);
      }
      const lastRaw = rows[rows.length - 1].rawTime;
      const lastNorm = rows[rows.length - 1].time;
      if (lastNorm >= endCutoff || rows.length < 4900) break;
      const nextCursor = lastRaw + oandaGranularitySec(granularity);
      if (nextCursor <= cursor) break;
      cursor = nextCursor;
    }
    return [...byTime.values()].map(({ rawTime: _, complete: __, ...b }) => b).sort((a, b) => a.time - b.time);
  }

  const clampedCount = String(Math.min(Math.max(Math.round(count || 500), 1), 5000));
  const params = { ...baseParams, count: clampedCount };
  if (from != null) params.from = String(Math.max(0, Math.floor(from) - (daily ? 5 * 3600 : 0)));
  else if (to != null) params.to = String(Math.max(1, Math.floor(to)));

  const json = await oandaGetJson({ token, env, path: `/v3/instruments/${encodeURIComponent(instrument)}/candles`, params, fetchImpl, signal });
  return parseOandaCandles(json, { includeIncomplete, unit }).map(({ rawTime: _, complete: __, ...b }) => b);
}

/** Fetches current bid/ask/mid quotes for one or more OANDA instruments (chunked at 25 per call). */
export async function fetchOandaPricing({ token, env = 'practice', accountId, instruments, fetchImpl = fetch, signal }) {
  const list = [...new Set((instruments || []).filter(Boolean))];
  if (!list.length || !accountId) return [];
  const out = [];
  for (let i = 0; i < list.length; i += 25) {
    const chunk = list.slice(i, i + 25);
    const json = await oandaGetJson({
      token,
      env,
      path: `/v3/accounts/${encodeURIComponent(accountId)}/pricing`,
      params: { instruments: chunk.join(',') },
      fetchImpl,
      signal,
    });
    for (const p of json?.prices || []) {
      const bid = Number(p.bids?.[0]?.price ?? p.closeoutBid);
      const ask = Number(p.asks?.[0]?.price ?? p.closeoutAsk);
      const mid = Number.isFinite(bid) && Number.isFinite(ask) ? (bid + ask) / 2 : (Number.isFinite(bid) ? bid : ask);
      if (!Number.isFinite(mid)) continue;
      out.push({
        instrument: p.instrument,
        bid: Number.isFinite(bid) ? bid : mid,
        ask: Number.isFinite(ask) ? ask : mid,
        mid,
        time: parseOandaTime(p.time),
      });
    }
  }
  return out;
}
