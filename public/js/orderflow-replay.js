// Strict Zero-Lookahead (Anti-Cheat) Replay Order-Flow Engine.
// Produces realistic Bookmap-style causal Liquidity Heatmap columns, right-edge Bid/Ask Depth,
// Liquidation Clusters, Aggressive Trade Bubbles, Candle Delta, and DOM Ladder snapshots inside
// Bar Replay / Backtesting — strictly using bars[0..idx] (time <= cutoff) with ZERO future leakage.
//
// When the symbol + replay timestamp exist on Binance USD-M Futures, real historical per-candle
// taker buy/sell delta (kline[9]) and real historical Open Interest (openInterestHist) are fetched
// with `endTime <= replayClockMs` and hard-clipped before use.

import { chooseBinStep, computeLiquidationClusters } from './orderflow-feed.js';

import { klineInterval, closedDeltas } from './orderflow-delta.js';

const BINANCEF_REST = 'https://fapi.binance.com';

/**
 * Anti-cheat firewall: strips any bar whose UTC timestamp exceeds `cutoffUtcSec`.
 * Never reads beyond `cutoffUtcSec`, returning an immutable audit report alongside safe bars.
 */
export function enforceCausalBars(bars, cutoffUtcSec = null) {
  if (!Array.isArray(bars) || !bars.length) {
    return { bars: [], blocked: 0, maxTime: null, cutoff: cutoffUtcSec, clean: true };
  }
  const hasCutoff = Number.isFinite(cutoffUtcSec);
  let blocked = 0;
  let maxTime = -Infinity;
  const safe = [];

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (!b) continue;
    const t = Number.isFinite(b.utcTime) ? b.utcTime : b.time;
    if (!Number.isFinite(t) || (hasCutoff && t > cutoffUtcSec)) {
      blocked++;
      continue;
    }
    if (t > maxTime) maxTime = t;
    safe.push(b);
  }
  return {
    bars: safe,
    blocked,
    maxTime: Number.isFinite(maxTime) ? maxTime : null,
    cutoff: hasCutoff ? cutoffUtcSec : (Number.isFinite(maxTime) ? maxTime : null),
    clean: blocked === 0,
  };
}

/** Adaptive psychological round-number grid step (e.g. $10 on Gold, $500 on BTC, 0.0050 on FX). */
export function roundGridStep(price) {
  if (!(price > 0)) return 1;
  if (price >= 20000) return 500;
  if (price >= 5000)  return 100;
  if (price >= 1500)  return 10;
  if (price >= 500)   return 5;
  if (price >= 100)   return 2;
  if (price >= 20)    return 0.5;
  if (price >= 2)     return 0.1;
  return 0.005;
}

/**
 * Fetches REAL historical taker buy/sell delta (kline[9]) and REAL Open Interest history strictly
 * ending at `cutoffMs`. Hard-filters every record so nothing after `cutoffMs` can ever enter replay.
 */
export async function fetchCausalBinanceHistory(binanceSymbol, tfSec, cutoffMs, signal) {
  const result = {
    barDelta: new Map(), // utcOpenSec -> { buyVol, sellVol, delta, usd, isReal: true }
    oiUsd: 0,
    blocked: 0,
    realDeltaCount: 0,
    realOi: false,
  };
  if (!binanceSymbol || !Number.isFinite(cutoffMs) || cutoffMs <= 0) return result;

  const interval = klineInterval(tfSec);
  const enc = encodeURIComponent(binanceSymbol);
  const endMs = Math.floor(cutoffMs);

  const [klRes, oiRes] = await Promise.allSettled([
    fetch(`${BINANCEF_REST}/fapi/v1/klines?symbol=${enc}&interval=${interval}&endTime=${endMs}&limit=240`, { signal }).then((r) => (r.ok ? r.json() : null)),
    fetch(`${BINANCEF_REST}/futures/data/openInterestHist?symbol=${enc}&period=5m&endTime=${endMs}&limit=5`, { signal }).then((r) => (r.ok ? r.json() : null)),
  ]);

  if (klRes.status === 'fulfilled' && Array.isArray(klRes.value)) {
    result.barDelta = closedDeltas(klRes.value, tfSec, endMs);
    result.realDeltaCount = result.barDelta.size;
    result.blocked = klRes.value.filter(k => +k[0] > endMs).length;
  }

  if (oiRes.status === 'fulfilled' && Array.isArray(oiRes.value)) {
    for (let i = oiRes.value.length - 1; i >= 0; i--) {
      const row = oiRes.value[i];
      const ts = +row.timestamp;
      if (!Number.isFinite(ts) || ts <= 0 || ts > endMs) { result.blocked++; continue; }
      const val = +row.sumOpenInterestValue;
      if (Number.isFinite(val) && val > 0) {
        result.oiTime = ts;
        result.oiUsd = val;
        result.realOi = true;
        break;
      }
    }
  }

  return result;
}

// Each completed depth column has its own bounded lookback. Changing the playhead
// cannot change a prior column's grid, swing confirmations, volume or intensity.
function depthAt(ctx, barIdx, binDensity) {
  const n = ctx.length;
  const last = ctx[n - 1];
  const refPrice = last.close;

  // Causal visible range for binning
  let lo = Infinity;
  let hi = -Infinity;
  let volSum = 0;
  for (let i = 0; i < n; i++) {
    if (ctx[i].low < lo) lo = ctx[i].low;
    if (ctx[i].high > hi) hi = ctx[i].high;
    volSum += Math.max(0, ctx[i].volume || 0);
  }
  const rawSpan = Math.max(refPrice * 0.006, hi - lo);
  const padLo = lo - rawSpan * 0.18;
  const padHi = hi + rawSpan * 0.18;
  const prec = refPrice < 5 ? 5 : refPrice < 50 ? 3 : refPrice < 1000 ? 2 : 1;
  const step = chooseBinStep(padHi - padLo, prec, binDensity);
  const inv = 1 / step;
  const binOf = (p) => Math.round(p * inv) * step;

  // Mean volume (strictly over causal window) for scaling notional depth estimates
  const avgVol = Math.max(1e-6, volSum / Math.max(1, n));
  const avgBarUsd = Math.max(100, avgVol * refPrice);
  const unitDepth = Math.max(5000, avgBarUsd * 0.45);
  const grid = roundGridStep(refPrice);

  // Average True Range (causal)
  let atrSum = 0;
  let atrCnt = 0;
  for (let i = Math.max(1, n - 28); i < n; i++) {
    const tr = Math.max(
      ctx[i].high - ctx[i].low,
      Math.abs(ctx[i].high - ctx[i - 1].close),
      Math.abs(ctx[i].low - ctx[i - 1].close),
    );
    atrSum += tr;
    atrCnt++;
  }
  const atr = atrCnt > 0 ? atrSum / atrCnt : Math.max(refPrice * 0.002, step * 2);

  const volProfile = new Map();       // bucket index -> change in volume per bin
  const activeHighs = [];             // unswept swing highs (ask/BSL resting pools)
  const activeLows = [];              // unswept swing lows (bid/SSL resting pools)
  const activeFvgs = [];              // unfilled causal FVGs
  // Price bins in padded visible range for round-number liquidity walls
  const roundPrices = [];
  if (grid > 0) {
    const rStart = Math.max(grid, Math.floor(padLo / grid) * grid);
    for (let rp = rStart; rp <= padHi + grid && roundPrices.length < 512; rp += grid) {
      if (rp > 0) roundPrices.push(rp);
    }
  }

  for (let j = 0; j < n; j++) {
    const b = ctx[j];
    const bVol = Math.max(0, b.volume || 0) || Math.max(step, b.high - b.low) * (avgVol / Math.max(atr, step));
    // 1) Remove pools/FVGs swept by bar j (real Bookmap wall absorption moment!)
    for (let k = activeHighs.length - 1; k >= 0; k--) {
      if (b.high > activeHighs[k].price) activeHighs.splice(k, 1);
    }
    for (let k = activeLows.length - 1; k >= 0; k--) {
      if (b.low < activeLows[k].price) activeLows.splice(k, 1);
    }
    for (let k = activeFvgs.length - 1; k >= 0; k--) {
      const f = activeFvgs[k];
      if (f.side === 'bull' && b.low <= f.low) activeFvgs.splice(k, 1);
      else if (f.side === 'bear' && b.high >= f.high) activeFvgs.splice(k, 1);
    }

    // 2) Confirm swing pivot strictly retroactively (bar j-2 is confirmed ONLY once bar j closes!)
    if (j >= 4) {
      const pIdx = j - 2;
      const pv = ctx[pIdx];
      const isH = pv.high >= ctx[pIdx - 1].high && pv.high >= ctx[pIdx - 2].high && pv.high > ctx[pIdx + 1].high && pv.high > ctx[pIdx + 2].high;
      const isL = pv.low <= ctx[pIdx - 1].low && pv.low <= ctx[pIdx - 2].low && pv.low < ctx[pIdx + 1].low && pv.low < ctx[pIdx + 2].low;
      if (isH) {
        const hit = activeHighs.find((x) => Math.abs(x.price - pv.high) <= atr * 0.2);
        if (hit) { hit.price = (hit.price * hit.touches + pv.high) / (hit.touches + 1); hit.touches++; hit.strength = Math.min(2.6, hit.strength + 0.65); }
        else activeHighs.push({ price: pv.high, touches: 1, strength: 1.0 });
        if (activeHighs.length > 22) activeHighs.shift();
      }
      if (isL) {
        const hit = activeLows.find((x) => Math.abs(x.price - pv.low) <= atr * 0.2);
        if (hit) { hit.price = (hit.price * hit.touches + pv.low) / (hit.touches + 1); hit.touches++; hit.strength = Math.min(2.6, hit.strength + 0.65); }
        else activeLows.push({ price: pv.low, touches: 1, strength: 1.0 });
        if (activeLows.length > 22) activeLows.shift();
      }
    }

    // 3) Causal Fair Value Gap confirmed at bar j
    if (j >= 2) {
      const a = ctx[j - 2];
      if (b.low > a.high && b.low - a.high > atr * 0.16) {
        activeFvgs.push({ side: 'bull', low: a.high, high: b.low });
      } else if (b.high < a.low && a.low - b.high > atr * 0.16) {
        activeFvgs.push({ side: 'bear', low: b.high, high: a.low });
      }
      if (activeFvgs.length > 14) activeFvgs.shift();
    }

    // Distribute each bar's volume over its full range at this column's resolution.
    const first = Math.round(b.low / step);
    const lastBin = Math.round(b.high / step);
    const perBin = bVol / Math.max(1, lastBin - first + 1);
    volProfile.set(first, (volProfile.get(first) || 0) + perBin);
    volProfile.set(lastBin + 1, (volProfile.get(lastBin + 1) || 0) - perBin);
  }
  let running = 0;
  const profile = new Map();
  for (let k = Math.round(lo / step); k <= Math.round(hi / step) && profile.size < 2048; k++) {
    running += volProfile.get(k) || 0;
    profile.set(k * step, running);
  }
  const b = last;
  const bids = new Map();
  const asks = new Map();
  const addDepth = (price, usd) => {
    if (!(usd > 0) || price < padLo || price > padHi) return;
    const bp = binOf(price);
    // Clean spread void immediately around bar j's close (mirrors Image 2 black path!)
    if (Math.abs(bp - b.close) < step * 0.45) return;
    if (bp < b.close) bids.set(bp, (bids.get(bp) || 0) + usd);
    else asks.set(bp, (asks.get(bp) || 0) + usd);
  };

  // A) Active unswept swing pools (brightest Bookmap liquidity walls — cut off when swept!)
  for (const h of activeHighs) {
    const w = unitDepth * (2.6 * h.strength);
    addDepth(h.price, w);
    addDepth(h.price + step, w * 0.62);
    addDepth(h.price - step, w * 0.45);
    addDepth(h.price + step * 2, w * 0.25);
  }
  for (const l of activeLows) {
    const w = unitDepth * (2.6 * l.strength);
    addDepth(l.price, w);
    addDepth(l.price - step, w * 0.62);
    addDepth(l.price + step, w * 0.45);
    addDepth(l.price - step * 2, w * 0.25);
  }

  // B) Institutional round-number resting order shelves
  for (const rp of roundPrices) {
    const isMajor = Math.abs(Math.round(rp / (grid * 5)) * (grid * 5) - rp) < step * 0.1;
    const w = unitDepth * (isMajor ? 1.85 : 0.85);
    addDepth(rp, w);
    if (isMajor) {
      addDepth(rp - step, w * 0.42);
      addDepth(rp + step, w * 0.42);
    }
  }

  // C) Unfilled causal FVG resting bid/ask density
  for (const f of activeFvgs) {
    const mid = (f.low + f.high) / 2;
    addDepth(mid, unitDepth * 1.15);
    addDepth(f.side === 'bull' ? f.low : f.high, unitDepth * 0.9);
  }

  // D) Causal volume profile shelves (HVNs act as support/resistance liquidity beds)
  let maxVp = 0;
  for (const v of profile.values()) if (v > maxVp) maxVp = v;
  if (maxVp > 0) {
    for (const [bp, v] of profile) {
      const frac = v / maxVp;
      if (frac > 0.22) {
        addDepth(bp, unitDepth * 1.35 * frac);
      }
    }
  }

  let maxUsd = 0;
  for (const v of bids.values()) if (v > maxUsd) maxUsd = v;
  for (const v of asks.values()) if (v > maxUsd) maxUsd = v;

  return { t: last.utcTime ?? last.time, barIdx, step, mid: last.close, bids, asks, maxUsd,
    volSum, span: padHi - padLo, prec };
}

/**
 * Computes a complete, causal (zero-lookahead) Order Flow & Heatmap state strictly from `bars`.
 * Every column `j` in `columns` only incorporates swing pools, volume shelves, round levels,
 * and FVGs known at or before bar `j` — so swept walls vanish at the EXACT candle that sweeps them!
 */
export function buildCausalReplayState(rawBars, options = {}) {
  const cutoffUtcSec = options.cutoffUtcSec ?? null;
  const binDensity = options.binDensity || 'auto';
  const realDelta = options.realDelta instanceof Map ? options.realDelta : null;
  const realOiUsd = Number.isFinite(options.realOiUsd) && options.realOiUsd > 0 ? options.realOiUsd : 0;
  const visibleCount = Math.max(40, Math.min(200, options.visibleCount || 120));

  // Hard causal slice first — impossible to read beyond cutoff
  const audit = enforceCausalBars(rawBars, cutoffUtcSec);
  const bars = audit.bars;
  if (bars.length < 5) {
    return { audit, latestBook: null, columns: [], trades: [], barDelta: new Map(), liqData: null, step: 1, usesRealDelta: false, usesRealOi: false };
  }

  const ctxStart = Math.max(0, bars.length - 260);
  const ctx = bars.slice(ctxStart);
  const n = ctx.length;
  const refPrice = ctx.at(-1).close;
  const cache = options.depthCache;
  const colStart = Math.max(0, n - visibleCount);
  const first = Math.max(0, ctxStart + colStart - 119);
  const signatures = cache && bars.slice(first).map(b => [b.utcTime ?? b.time, b.open, b.high, b.low, b.close, b.volume].join(':'));
  if (cache) for (const i of cache.keys()) if (i < ctxStart + colStart || i >= bars.length) cache.delete(i);
  const columns = [];
  const barDelta = new Map();
  const trades = [];
  let realCount = 0;
  let upVolSum = 0;
  let dnVolSum = 0;
  const volWin = [];
  for (let j = 0; j < n; j++) {
    const b = ctx[j];
    const bVol = Math.max(0, b.volume || 0);
    const bRange = Math.max(1e-9, b.high - b.low);
    const closePos = Math.max(0, Math.min(1, (b.close - b.low) / bRange));
    const utcT = Number.isFinite(b.utcTime) ? b.utcTime : b.time;

    // 5) Real historical delta (if fetched & strictly <= cutoff) else causal bar-pressure delta
    const realD = realDelta?.get(utcT);
    let buyVol;
    let sellVol;
    let isRealBar = false;
    if (realD && (realD.endSec ?? utcT + (options.tfSec || 0)) <= (audit.cutoff ?? Infinity)) {
      buyVol = realD.buyVol;
      sellVol = realD.sellVol;
      realCount++;
      isRealBar = true;
    } else {
      // Aggressive volume attribution from candle close position + body bias
      const bodyFrac = Math.max(0, Math.min(1, 0.5 + ((b.close - b.open) / bRange) * 0.42));
      const buyRatio = Math.max(0.14, Math.min(0.86, closePos * 0.58 + bodyFrac * 0.42));
      buyVol = bVol * buyRatio;
      sellVol = Math.max(0, bVol - buyVol);
    }
    const delta = buyVol - sellVol;
    upVolSum += buyVol;
    dnVolSum += sellVol;
    barDelta.set(utcT, { buyVol, sellVol, delta, usd: isRealBar ? (realD.usd ?? delta * b.close) : delta * b.close, isReal: isRealBar });

    // 6) Causal trade bubbles on volume climax / strong aggression bars
    const avgLocal = volWin.length >= 5 ? volWin.reduce((s, x) => s + x, 0) / volWin.length : bVol;
    volWin.push(bVol);
    if (volWin.length > 24) volWin.shift();
    if (j >= colStart && bVol > 0 && bVol >= avgLocal * 1.15) {
      const isBuy = delta >= 0;
      const bubblePrice = isBuy
        ? b.low + bRange * Math.max(0.55, closePos)
        : b.low + bRange * Math.min(0.45, closePos);
      trades.push({
        t: utcT,
        chartPrice: bubblePrice,
        usd: Math.abs(delta) * b.close * 1.8 + bVol * b.close * 0.15,
        qty: Math.abs(delta),
        isBuy,
        venue: isRealBar ? 'HIST' : 'EST',
      });
    }

    if (j < colStart) continue;
    const index = ctxStart + j;
    const start = Math.max(0, index - 119);
    const signature = cache && binDensity + '|' + signatures.slice(start - first, index + 1 - first).join('|');
    let entry = cache?.get(index);
    if (!entry || entry.signature !== signature) {
      entry = { signature, column: depthAt(bars.slice(start, index + 1), index, binDensity) };
      cache?.set(index, entry);
    }
    columns.push(entry.column);
  }

  // Final resting depth snapshot for right-edge Bid/Ask histogram & DOM Ladder (bar n-1!)
  const lastCol = columns.at(-1);
  const { step, volSum, span, prec } = lastCol;
  const bids = [];
  const asks = [];
  let totalBidUsd = 0;
  let totalAskUsd = 0;
  if (lastCol) {
    for (const [p, usd] of lastCol.bids) {
      bids.push({ p, usd, qty: usd / Math.max(p, 1e-6) });
      totalBidUsd += usd;
    }
    for (const [p, usd] of lastCol.asks) {
      asks.push({ p, usd, qty: usd / Math.max(p, 1e-6) });
      totalAskUsd += usd;
    }
    bids.sort((a, b) => b.p - a.p);
    asks.sort((a, b) => a.p - b.p);
  }
  const latestBook = {
    step,
    mid: refPrice,
    bids,
    asks,
    totalBidUsd,
    totalAskUsd,
    bidWalls: [...bids].sort((a, b) => b.usd - a.usd).slice(0, 3),
    askWalls: [...asks].sort((a, b) => b.usd - a.usd).slice(0, 3),
  };

  // Causal Liquidation Cluster Map (real historical OI if available, else causal volume-scaled OI)
  const longShare = (upVolSum + dnVolSum) > 0 ? Math.max(0.32, Math.min(0.68, upVolSum / (upVolSum + dnVolSum))) : 0.5;
  const estOiUsd = realOiUsd > 0 ? realOiUsd : Math.max(1_000_000, volSum * refPrice * 0.65);
  const liqStep = chooseBinStep(span * 1.15, prec, binDensity);
  const liqData = computeLiquidationClusters(ctx, estOiUsd, longShare, (longShare - 0.5) * 0.0004, liqStep, refPrice);

  return {
    audit,
    latestBook,
    columns,
    trades: trades.slice(-260),
    barDelta,
    liqData,
    oiUsd: estOiUsd,
    longShare,
    step,
    usesRealDelta: realCount > 0 && realCount === barDelta.size,
    mixedDelta: realCount > 0 && realCount < barDelta.size,
    usesRealOi: realOiUsd > 0,
  };
}
