// Evidence-Based Order-Flow Microstructure Detector for Backframe.
// STRICT INTEGRITY RULE:
//   Runs ONLY on consecutive REAL L2 order-book snapshots ('live_l2' / 'recorded_l2')
//   plus actual aggressive executed trade prints. Never emits events from OHLCV-only bars
//   and never claims confirmed spoofing (only flags 'cancel_watch' for investigation).

import { isRealL2Source } from './orderflow-store.js';

function quantile(sorted, q) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * q)))];
}

function levelMap(snap, step) {
  const inv = 1 / step;
  const bids = new Map();
  const asks = new Map();
  const lv = snap.levels;
  for (let i = 0; i < lv.length; i += 3) {
    const bp = Math.round(lv[i] * inv) * step;
    if (lv[i + 1] > 0) bids.set(bp, (bids.get(bp) || 0) + lv[i + 1]);
    if (lv[i + 2] > 0) asks.set(bp, (asks.get(bp) || 0) + lv[i + 2]);
  }
  return { bids, asks };
}

function tradedUsdAt(trades, fromT, toT, price, tol, side) {
  if (!Array.isArray(trades) || !trades.length) return 0;
  let sum = 0;
  for (let i = 0; i < trades.length; i++) {
    const tr = trades[i];
    if (tr.t < fromT || tr.t > toT) continue;
    // Resting bids are hit by aggressive SELLs (isBuy === false); resting asks lifted by BUYs
    if (side === 'bid' && tr.isBuy) continue;
    if (side === 'ask' && !tr.isBuy) continue;
    if (Math.abs(tr.chartPrice - price) <= tol) sum += tr.usd || 0;
  }
  return sum;
}

/**
 * Analyzes consecutive real L2 snapshots + trades and returns evidence-backed events:
 *   - 'wall'         : Unusually large resting limit concentration
 *   - 'pull'         : Significant resting drop with <25% explained by executed trades
 *   - 'stack'        : Significant resting build-up between snapshots
 *   - 'absorption'   : Heavy executed aggression (>=70% of initial depth) while resting held >=50%
 *   - 'migration'    : Large wall pulled at p1 and matching wall appeared nearby at p2
 *   - 'cancel_watch' : Large wall placed & pulled fast (<15s) with <20% filled (NOT confirmed spoofing)
 */
export function detectMicrostructureEvents(snapshots, trades = [], options = {}) {
  if (!Array.isArray(snapshots) || snapshots.length < 2) return [];
  const realSnaps = snapshots.filter((s) => s && s.levels && isRealL2Source(s.sourceType));
  if (realSnaps.length < 2) return [];

  const maxGapSec = Number(options.maxGapSec) > 0 ? Number(options.maxGapSec) : 20;
  const maxEvents = Number(options.maxEvents) > 0 ? Number(options.maxEvents) : 36;
  const step = Number(options.step) > 0 ? Number(options.step) : (realSnaps[realSnaps.length - 1].step || 1);
  const tol = step * 1.1;

  // Estimate baseline size distribution from the latest few snapshots
  const sample = [];
  for (let sIdx = Math.max(0, realSnaps.length - 16); sIdx < realSnaps.length; sIdx++) {
    const lv = realSnaps[sIdx].levels;
    for (let i = 0; i < lv.length; i += 3) {
      if (lv[i + 1] > 0) sample.push(lv[i + 1]);
      if (lv[i + 2] > 0) sample.push(lv[i + 2]);
    }
  }
  if (sample.length < 6) return [];
  sample.sort((a, b) => a - b);
  const p50 = Math.max(1000, quantile(sample, 0.5));
  const p95 = Math.max(p50 * 2.5, quantile(sample, 0.95));
  const wallMin = Math.max(Number(options.minWallUsd) || 0, p95);
  const deltaMin = Math.max(p50 * 3, wallMin * 0.45);

  const events = [];
  const recentStacks = []; // { t, price, side, usd }
  const recentPulls = [];  // { t, price, side, dropUsd }

  const windowStart = Math.max(1, realSnaps.length - 60);
  let prevMap = levelMap(realSnaps[windowStart - 1], step);

  for (let idx = windowStart; idx < realSnaps.length; idx++) {
    const prev = realSnaps[idx - 1];
    const cur = realSnaps[idx];
    const curMap = levelMap(cur, step);
    const dt = cur.t - prev.t;

    if (dt > 0 && dt <= maxGapSec) {
      for (const side of ['bid', 'ask']) {
        const pm = side === 'bid' ? prevMap.bids : prevMap.asks;
        const cm = side === 'bid' ? curMap.bids : curMap.asks;
        const keys = new Set([...pm.keys(), ...cm.keys()]);

        for (const p of keys) {
          const before = pm.get(p) || 0;
          const after = cm.get(p) || 0;
          const diff = after - before;

          if (diff <= -deltaMin && before >= wallMin * 0.8) {
            const drop = -diff;
            const filled = tradedUsdAt(trades, prev.t, cur.t, p, tol, side);
            if (filled >= before * 0.7 && after >= before * 0.5) {
              events.push({
                type: 'absorption',
                label: 'ABSORB',
                t: cur.t,
                price: p,
                side,
                usd: filled,
                detail: `Executed ${Math.round(filled)} vs resting ${Math.round(before)} held`,
              });
            } else if (filled < drop * 0.25) {
              const ev = {
                type: 'pull',
                label: 'PULL',
                t: cur.t,
                price: p,
                side,
                usd: drop,
                detail: `Drop ${Math.round(drop)} (${Math.round((drop / before) * 100)}%) with ${Math.round(filled)} traded`,
              };
              events.push(ev);
              recentPulls.push({ t: cur.t, price: p, side, dropUsd: drop });

              // Fast placement followed by unexecuted pull => flag for review (NEVER confirmed spoofing)
              const placed = recentStacks.find(
                (st) => st.side === side && Math.abs(st.price - p) <= tol && cur.t - st.t <= 15 && st.t < cur.t,
              );
              if (placed && filled < drop * 0.2) {
                events.push({
                  type: 'cancel_watch',
                  label: 'WATCH',
                  t: cur.t,
                  price: p,
                  side,
                  usd: drop,
                  detail: `Unusual cancel watch (unverified): added & pulled in ${cur.t - placed.t}s`,
                });
              }
            }
          } else if (diff >= deltaMin && after >= wallMin * 0.8) {
            // Check absorption case where trades hit aggressively yet depth grew/refilled
            const filled = tradedUsdAt(trades, prev.t, cur.t, p, tol, side);
            if (before > 0 && filled >= before * 0.7 && after >= before * 0.85) {
              events.push({
                type: 'absorption',
                label: 'ABSORB',
                t: cur.t,
                price: p,
                side,
                usd: filled,
                detail: `Aggressive ${Math.round(filled)} absorbed & refilled to ${Math.round(after)}`,
              });
            } else {
              events.push({
                type: 'stack',
                label: 'STACK',
                t: cur.t,
                price: p,
                side,
                usd: diff,
                detail: `Added ${Math.round(diff)} to reach ${Math.round(after)}`,
              });
              recentStacks.push({ t: cur.t, price: p, side, usd: diff });
            }
          }
        }
      }
    }

    prevMap = curMap;
  }

  // Second pass detects BOTH simultaneous (same snapshot) and delayed (<=20s) wall migration
  const usedMig = new Set();
  for (const pl of recentPulls) {
    for (const st of recentStacks) {
      if (st.side !== pl.side || st.t < pl.t || st.t - pl.t > 20) continue;
      if (Math.abs(st.price - pl.price) <= tol || Math.abs(st.price - pl.price) > step * 6) continue;
      if (Math.min(pl.dropUsd, st.usd) / Math.max(pl.dropUsd, st.usd) < 0.45) continue;
      const key = `${pl.side}|${pl.price}|${st.price}|${st.t}`;
      if (usedMig.has(key)) continue;
      usedMig.add(key);
      events.push({
        type: 'migration',
        label: 'MOVE',
        t: st.t,
        price: st.price,
        fromPrice: pl.price,
        side: st.side,
        usd: st.usd,
        detail: `Liquidity shifted ${pl.price} → ${st.price} in ${st.t - pl.t}s`,
      });
    }
  }

  // Add current resting walls from latest real snapshot
  const latest = realSnaps[realSnaps.length - 1];
  const latestMap = levelMap(latest, step);
  for (const side of ['bid', 'ask']) {
    const m = side === 'bid' ? latestMap.bids : latestMap.asks;
    const top = [...m.entries()]
      .filter(([, usd]) => usd >= wallMin)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2);
    for (const [p, usd] of top) {
      events.push({
        type: 'wall',
        label: side === 'bid' ? 'BID WALL' : 'ASK WALL',
        t: latest.t,
        price: p,
        side,
        usd,
        detail: `Resting ${side} wall`,
      });
    }
  }

  // Deduplicate keeping most recent per (type, side, priceBucket)
  const dedup = new Map();
  for (const ev of events) {
    const k = `${ev.type}|${ev.side}|${Math.round(ev.price / step)}`;
    const prev = dedup.get(k);
    if (!prev || ev.t >= prev.t) dedup.set(k, ev);
  }
  return [...dedup.values()]
    .sort((a, b) => b.t - a.t || b.usd - a.usd)
    .slice(0, maxEvents);
}
