// Canonical Order-Book Snapshot & Time-Indexed Ring Store for Backframe Order Flow.
// Separates TRUE market data types explicitly so candle volume is never disguised as L2 liquidity:
//   - 'live_l2'       : Real-time Level 2 order book from exchange WebSocket/REST
//   - 'recorded_l2'   : Previously captured real Level 2 snapshots replayed causally (t <= cutoff)
//   - 'oanda_book'    : Broker percentage book snapshot (OANDA v20)
//   - 'ohlcv_derived' : Chart-derived structural/volume estimate (NOT real L2 order book depth)
//   - 'unavailable'   : No observation exists for this time window
//
// Stores snapshots keyed per (symbol, venueMask, basisEnabled) — INDEPENDENT of chart timeframe
// and zoom level — so switching 1m <-> 5m <-> 15m preserves recorded L2 history cleanly and
// renders Level-of-Detail (LOD) aggregations at paint time without corrupting source data.

export const SOURCE_TYPES = Object.freeze({
  LIVE_L2: 'live_l2',
  RECORDED_L2: 'recorded_l2',
  OANDA_BOOK: 'oanda_book',
  OHLCV_DERIVED: 'ohlcv_derived',
  UNAVAILABLE: 'unavailable',
});

export function isRealL2Source(sourceType) {
  return sourceType === SOURCE_TYPES.LIVE_L2 || sourceType === SOURCE_TYPES.RECORDED_L2;
}

/** Canonical storage step kept fine enough for crisp Bookmap striations when zoomed in. */
export function canonicalTickStep(refPrice) {
  if (!(refPrice > 0) || !Number.isFinite(refPrice)) return 0.5;
  if (refPrice >= 50000) return 10;
  if (refPrice >= 10000) return 5;
  if (refPrice >= 2000) return 0.5;
  if (refPrice >= 500) return 0.25;
  if (refPrice >= 100) return 0.05;
  if (refPrice >= 10) return 0.01;
  if (refPrice >= 1) return 0.001;
  return 0.0001;
}

/** Binary search: first index whose snapshot timestamp >= targetT. */
export function lowerBoundTime(snaps, targetT) {
  let lo = 0;
  let hi = snaps.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (snaps[mid].t < targetT) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Binary search: last index whose snapshot timestamp <= targetT (or -1). */
export function upperBoundTime(snaps, targetT) {
  let lo = 0;
  let hi = snaps.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (snaps[mid].t <= targetT) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/**
 * Packs separate bid/ask Maps (price -> USD notional) into a compact sorted snapshot
 * with interleaved Float64Array [price, bidUsd, askUsd, ...]. Zero duplicate price rows!
 */
export function buildCanonicalSnapshot({
  t,
  bids,
  asks,
  step,
  mid = null,
  sourceType = SOURCE_TYPES.LIVE_L2,
  quality = 'ok',
  venueCount = 1,
}) {
  const safeT = Math.floor(Number(t));
  if (!Number.isFinite(safeT) || safeT <= 0) return null;
  const safeStep = Number.isFinite(step) && step > 0 ? step : 1;

  // Merge into unique price keys strictly separating bid and ask liquidity
  const merged = new Map();
  const addSide = (entries, isBid) => {
    if (!entries) return;
    const iter = entries instanceof Map ? entries.entries() : entries;
    for (const pair of iter) {
      const p = Number(pair[0]);
      const usd = Number(pair[1]);
      if (!Number.isFinite(p) || p <= 0 || !Number.isFinite(usd) || usd <= 0) continue;
      let row = merged.get(p);
      if (!row) {
        row = [0, 0];
        merged.set(p, row);
      }
      if (isBid) row[0] += usd;
      else row[1] += usd;
    }
  };
  addSide(bids, true);
  addSide(asks, false);

  const prices = [...merged.keys()].sort((a, b) => a - b);
  const levels = new Float64Array(prices.length * 3);
  let totalBidUsd = 0;
  let totalAskUsd = 0;
  let maxUsd = 0;
  let bestBid = null;
  let bestAsk = null;

  for (let i = 0; i < prices.length; i++) {
    const p = prices[i];
    const [bUsd, aUsd] = merged.get(p);
    levels[i * 3] = p;
    levels[i * 3 + 1] = bUsd;
    levels[i * 3 + 2] = aUsd;
    totalBidUsd += bUsd;
    totalAskUsd += aUsd;
    if (bUsd > maxUsd) maxUsd = bUsd;
    if (aUsd > maxUsd) maxUsd = aUsd;
    if (bUsd > 0 && (bestBid == null || p > bestBid)) bestBid = p;
    if (aUsd > 0 && (bestAsk == null || p < bestAsk)) bestAsk = p;
  }

  const computedMid = Number.isFinite(mid) && mid > 0
    ? mid
    : (bestBid != null && bestAsk != null ? (bestBid + bestAsk) * 0.5 : (bestBid ?? bestAsk ?? 0));

  return {
    t: safeT,
    sourceType,
    quality,
    venueCount,
    step: safeStep,
    mid: computedMid,
    bestBid,
    bestAsk,
    totalBidUsd,
    totalAskUsd,
    maxUsd,
    levelCount: prices.length,
    levels,
  };
}

/** Expands a canonical packed snapshot into explicit observation objects. */
export function expandSnapshotObservations(snap) {
  if (!snap || !snap.levels) return [];
  const out = [];
  const lv = snap.levels;
  for (let i = 0; i < lv.length; i += 3) {
    const bidLiquidity = lv[i + 1];
    const askLiquidity = lv[i + 2];
    out.push({
      timestamp: snap.t,
      price: lv[i],
      bidLiquidity,
      askLiquidity,
      totalLiquidity: bidLiquidity + askLiquidity,
      sourceType: snap.sourceType,
      quality: snap.quality,
    });
  }
  return out;
}

/**
 * Time-indexed Ring Buffer for real L2 order-book snapshots.
 * Maintains strict ascending timestamps, deduplicates identical timestamps,
 * and supports O(log N) viewport slicing and causal replay seeking.
 */
export class OrderFlowRingStore {
  constructor(maxSnapshots = 1200) {
    this.maxSnapshots = Math.max(60, Math.min(3600, Math.floor(maxSnapshots) || 1200));
    this.snaps = [];
    this.rev = 0;
  }

  setCapacity(maxSnapshots) {
    this.maxSnapshots = Math.max(60, Math.min(3600, Math.floor(maxSnapshots) || 1200));
    if (this.snaps.length > this.maxSnapshots) {
      this.snaps.splice(0, this.snaps.length - this.maxSnapshots);
      this.rev++;
    }
  }

  get length() {
    return this.snaps.length;
  }

  push(snap) {
    if (!snap || !Number.isFinite(snap.t)) return false;
    const n = this.snaps.length;
    if (n === 0 || snap.t > this.snaps[n - 1].t) {
      this.snaps.push(snap);
    } else if (snap.t === this.snaps[n - 1].t) {
      // Deduplicate identical timestamp: replace with fresher observation
      this.snaps[n - 1] = snap;
    } else {
      const idx = lowerBoundTime(this.snaps, snap.t);
      if (this.snaps[idx]?.t === snap.t) this.snaps[idx] = snap;
      else this.snaps.splice(idx, 0, snap);
    }
    if (this.snaps.length > this.maxSnapshots) {
      this.snaps.splice(0, this.snaps.length - this.maxSnapshots);
    }
    this.rev++;
    return true;
  }

  clear() {
    if (!this.snaps.length) return;
    this.snaps = [];
    this.rev++;
  }

  /** Returns snapshots overlapping [fromSec - maxPersistSec, toSec] strictly in O(log N + K). */
  sliceVisible(fromSec, toSec, maxPersistSec = 15) {
    if (!this.snaps.length || toSec < fromSec) return [];
    const lo = Math.max(0, lowerBoundTime(this.snaps, fromSec - maxPersistSec));
    const hi = upperBoundTime(this.snaps, toSec);
    if (hi < lo) return [];
    return this.snaps.slice(lo, hi + 1);
  }

  /** Strict causal snapshot at or before cutoffSec (never returns future data). */
  snapshotAtOrBefore(cutoffSec, maxAgeSec = Infinity) {
    if (!this.snaps.length || !Number.isFinite(cutoffSec)) return null;
    const idx = upperBoundTime(this.snaps, cutoffSec);
    if (idx < 0) return null;
    const s = this.snaps[idx];
    if (cutoffSec - s.t > maxAgeSec) return null;
    return s;
  }

  /** Causal slice strictly <= cutoffSec for deterministic replay. */
  sliceCausal(cutoffSec, limit = 1200) {
    if (!this.snaps.length || !Number.isFinite(cutoffSec)) return [];
    const hi = upperBoundTime(this.snaps, cutoffSec);
    if (hi < 0) return [];
    const lo = Math.max(0, hi - Math.max(1, limit) + 1);
    return this.snaps.slice(lo, hi + 1);
  }

  /** Compact serialization for persisting recent real L2 history across refreshes/replays. */
  serialize(maxItems = 150, maxLevelsPerSnap = 72) {
    const tail = this.snaps.slice(-maxItems);
    return tail.map((s) => {
      // Keep strongest levels around mid so serialized budget preserves real walls
      const rows = [];
      for (let i = 0; i < s.levels.length; i += 3) {
        rows.push([s.levels[i], s.levels[i + 1], s.levels[i + 2]]);
      }
      if (rows.length > maxLevelsPerSnap) {
        rows.sort((a, b) => (b[1] + b[2]) - (a[1] + a[2]));
        rows.length = maxLevelsPerSnap;
        rows.sort((a, b) => a[0] - b[0]);
      }
      return {
        t: s.t,
        sourceType: SOURCE_TYPES.RECORDED_L2,
        step: s.step,
        mid: s.mid,
        venueCount: s.venueCount,
        rows: rows.map(([p, b, a]) => [Number(p.toPrecision(7)), Math.round(b), Math.round(a)]),
      };
    });
  }

  hydrate(rawList) {
    if (!Array.isArray(rawList)) return 0;
    let count = 0;
    for (const item of rawList) {
      if (!item || !Array.isArray(item.rows) || !Number.isFinite(item.t)) continue;
      const bids = [];
      const asks = [];
      for (const r of item.rows) {
        if (!Array.isArray(r) || r.length < 3) continue;
        if (r[1] > 0) bids.push([r[0], r[1]]);
        if (r[2] > 0) asks.push([r[0], r[2]]);
      }
      const snap = buildCanonicalSnapshot({
        t: item.t,
        bids,
        asks,
        step: item.step,
        mid: item.mid,
        sourceType: SOURCE_TYPES.RECORDED_L2,
        quality: 'persisted',
        venueCount: item.venueCount || 1,
      });
      if (snap && this.push(snap)) count++;
    }
    return count;
  }
}

/**
 * Aggregates snapshots into time buckets WITHOUT inventing observations across empty gaps.
 * Uses max-pooling per price bin so liquidity walls never vanish when zooming out.
 */
export function aggregateSnapshotsByTime(snaps, bucketSec, maxGapSec = 15) {
  if (!snaps?.length) return [];
  const safeBucket = Number(bucketSec) || 0;
  if (safeBucket <= 1) {
    return snaps.map((s, i) => {
      const next = snaps[i + 1];
      const endT = next ? Math.min(next.t, s.t + maxGapSec) : s.t + Math.min(maxGapSec, 4);
      return { ...s, endT, obsCount: 1 };
    });
  }

  const buckets = [];
  let curKey = null;
  let curList = [];
  const flush = () => {
    if (!curList.length) return;
    if (curList.length === 1) {
      const s = curList[0];
      buckets.push({ ...s, t: curKey, endT: curKey + Math.min(safeBucket, maxGapSec), obsCount: 1 });
      return;
    }
    const last = curList[curList.length - 1];
    const bidMap = new Map();
    const askMap = new Map();
    for (const s of curList) {
      const lv = s.levels;
      for (let i = 0; i < lv.length; i += 3) {
        const p = lv[i];
        const b = lv[i + 1];
        const a = lv[i + 2];
        if (b > (bidMap.get(p) || 0)) bidMap.set(p, b);
        if (a > (askMap.get(p) || 0)) askMap.set(p, a);
      }
    }
    const merged = buildCanonicalSnapshot({
      t: curKey,
      bids: bidMap,
      asks: askMap,
      step: last.step,
      mid: last.mid,
      sourceType: last.sourceType,
      quality: last.quality,
      venueCount: last.venueCount,
    });
    if (merged) {
      merged.endT = curKey + safeBucket;
      merged.obsCount = curList.length;
      buckets.push(merged);
    }
  };

  for (const s of snaps) {
    const key = Math.floor(s.t / safeBucket) * safeBucket;
    if (curKey !== null && key !== curKey) {
      flush();
      curList = [];
    }
    curKey = key;
    curList.push(s);
  }
  flush();

  // Clip bucket endT strictly so empty gaps remain empty
  for (let i = 0; i < buckets.length - 1; i++) {
    const nextT = buckets[i + 1].t;
    buckets[i].endT = Math.min(buckets[i].endT, nextT, buckets[i].t + Math.max(safeBucket, maxGapSec));
  }
  return buckets;
}

/**
 * Re-aggregates a single canonical snapshot onto a display price step (LOD / user aggregation)
 * while strictly keeping bid and ask sides separated and applying min/max liquidity filters.
 * Returns array of `{ p, bidUsd, askUsd, totalUsd }`.
 */
export function aggregateLevelsByPrice(snap, aggStep, {
  loPrice = -Infinity,
  hiPrice = Infinity,
  showBids = true,
  showAsks = true,
  minLiqUsd = 0,
  maxLiqUsd = 0,
} = {}) {
  if (!snap || !snap.levels) return [];
  const step = Math.max(aggStep || snap.step || 1, 1e-9);
  const inv = 1 / step;
  const lv = snap.levels;
  const map = new Map();
  const minUsd = Math.max(0, Number(minLiqUsd) || 0);
  const maxUsd = Number(maxLiqUsd) > 0 ? Number(maxLiqUsd) : Infinity;

  for (let i = 0; i < lv.length; i += 3) {
    const p = lv[i];
    if (p + step < loPrice || p - step > hiPrice) continue;
    const b = showBids ? lv[i + 1] : 0;
    const a = showAsks ? lv[i + 2] : 0;
    if (!(b > 0) && !(a > 0)) continue;
    const bp = Math.round(p * inv) * step;
    let row = map.get(bp);
    if (!row) {
      row = { p: bp, bidUsd: 0, askUsd: 0, totalUsd: 0 };
      map.set(bp, row);
    }
    row.bidUsd += b;
    row.askUsd += a;
  }

  const out = [];
  for (const row of map.values()) {
    row.totalUsd = row.bidUsd + row.askUsd;
    if (row.totalUsd < minUsd) continue;
    if (maxUsd < Infinity) {
      if (row.bidUsd > maxUsd) row.bidUsd = maxUsd;
      if (row.askUsd > maxUsd) row.askUsd = maxUsd;
      row.totalUsd = row.bidUsd + row.askUsd;
    }
    if (row.totalUsd > 0) out.push(row);
  }
  out.sort((a, b) => a.p - b.p);
  return out;
}

/**
 * Pure Volume-at-Price (SVP) profile computed strictly from visible OHLCV bars.
 * Kept distinct from Level 2 order-book resting depth!
 */
export function computeVisibleVolumeProfile(bars, fromIdx, toIdx, step) {
  if (!Array.isArray(bars) || !bars.length || !(step > 0)) return { bins: [], maxVol: 0, totalVol: 0 };
  const lo = Math.max(0, Math.floor(fromIdx));
  const hi = Math.min(bars.length - 1, Math.ceil(toIdx));
  if (hi < lo) return { bins: [], maxVol: 0, totalVol: 0 };
  const inv = 1 / step;
  const map = new Map();
  let totalVol = 0;

  for (let i = lo; i <= hi; i++) {
    const b = bars[i];
    const vol = Number(b?.volume) || 0;
    if (!(vol > 0)) continue;
    const bLo = Math.round(b.low * inv);
    const bHi = Math.round(b.high * inv);
    const nBins = Math.max(1, Math.min(200, bHi - bLo + 1));
    const share = vol / nBins;
    const spanStep = (bHi - bLo) / Math.max(1, nBins - 1);
    for (let k = 0; k < nBins; k++) {
      const idx = nBins === 1 ? bLo : Math.round(bLo + k * spanStep);
      const bp = idx * step;
      map.set(bp, (map.get(bp) || 0) + share);
    }
    totalVol += vol;
  }

  let maxVol = 0;
  const bins = [];
  for (const [p, vol] of map.entries()) {
    if (vol > maxVol) maxVol = vol;
    bins.push({ p, vol });
  }
  bins.sort((a, b) => a.p - b.p);
  return { bins, maxVol, totalVol };
}
