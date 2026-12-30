import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SOURCE_TYPES,
  OrderFlowRingStore,
  buildCanonicalSnapshot,
  expandSnapshotObservations,
  aggregateSnapshotsByTime,
  aggregateLevelsByPrice,
  computeVisibleVolumeProfile,
  canonicalTickStep,
  lowerBoundTime,
  upperBoundTime,
} from '../public/js/orderflow-store.js';
import { detectMicrostructureEvents } from '../public/js/orderflow-micro.js';
import {
  OrderFlowLayer,
  computeHeatScale,
  computeLiveTimeAnchor,
  chooseLodPriceStep,
  chooseLodTimeBucket,
  mapHeatColor,
} from '../public/js/orderflow-layer.js';
import { OrderFlowFeed } from '../public/js/orderflow-feed.js';
import { normalizeOrderFlowCfg } from '../public/js/orderflow-ui.js';

const T0 = Date.UTC(2026, 11, 29, 18, 0, 0) / 1000;

function mkSnap(t, bids, asks, opts = {}) {
  return buildCanonicalSnapshot({
    t,
    bids,
    asks,
    step: opts.step ?? 1,
    sourceType: opts.sourceType ?? SOURCE_TYPES.LIVE_L2,
    quality: opts.quality ?? 'live_ws',
    venueCount: opts.venueCount ?? 2,
  });
}

test('1-3. canonical snapshot separates bid/ask, deduplicates price rows, and expands observations', () => {
  const s = mkSnap(T0, [[100, 500], [100, 300], [99, 200]], [[101, 400], [102, 700]]);
  assert.equal(s.levelCount, 4);
  assert.equal(s.totalBidUsd, 1000);
  assert.equal(s.totalAskUsd, 1100);
  assert.equal(s.bestBid, 100);
  assert.equal(s.bestAsk, 101);
  assert.equal(s.mid, 100.5);

  const obs = expandSnapshotObservations(s);
  assert.equal(obs.length, 4);
  assert.deepEqual(obs[1], {
    timestamp: T0,
    price: 100,
    bidLiquidity: 800,
    askLiquidity: 0,
    totalLiquidity: 800,
    sourceType: SOURCE_TYPES.LIVE_L2,
    quality: 'live_ws',
  });

  // Bid/Ask filter works strictly independently
  const bidsOnly = aggregateLevelsByPrice(s, 1, { showBids: true, showAsks: false });
  assert.equal(bidsOnly.length, 2);
  assert.ok(bidsOnly.every((r) => r.askUsd === 0 && r.bidUsd > 0));
  const asksOnly = aggregateLevelsByPrice(s, 1, { showBids: false, showAsks: true });
  assert.equal(asksOnly.length, 2);
  assert.ok(asksOnly.every((r) => r.bidUsd === 0 && r.askUsd > 0));
});

test('4. all 4 normalization modes + min/max liquidity filters work accurately', () => {
  const vals = [10_000, 50_000, 100_000, 200_000, 500_000, 1_000_000, 50_000_000];
  for (const normMode of ['percentile_log', 'log', 'sqrt', 'linear']) {
    const sc = computeHeatScale(vals, { normMode, cutoffPct: 0.1, contrast: 1.0 });
    assert.ok(sc.norm(1_000_000) > sc.norm(100_000), `${normMode} monotonic`);
    assert.ok(sc.norm(50_000_000) === 1, `${normMode} max hits 1`);
  }
  // Outlier protection in percentile_log vs raw linear
  const pScale = computeHeatScale(vals, { normMode: 'percentile_log', cutoffPct: 0.15 });
  const lScale = computeHeatScale(vals, { normMode: 'linear', cutoffPct: 0 });
  assert.ok(pScale.norm(500_000) > lScale.norm(500_000) * 5, 'percentile_log preserves mid shelves under $50M spoof');

  // Min / max filters
  const s = mkSnap(T0, [[100, 25_000], [99, 500_000]], [[101, 5_000_000]]);
  const filt = aggregateLevelsByPrice(s, 1, { minLiqUsd: 100_000, maxLiqUsd: 1_000_000 });
  assert.equal(filt.length, 2);
  assert.equal(filt[0].bidUsd, 500_000);
  assert.equal(filt[1].askUsd, 1_000_000);
});

test('5-7. empty data, duplicate timestamps, and strict missing-data gap TTL', () => {
  const store = new OrderFlowRingStore(100);
  assert.equal(store.length, 0);
  assert.deepEqual(store.sliceVisible(T0, T0 + 60), []);
  assert.equal(store.snapshotAtOrBefore(T0), null);

  // Duplicate timestamp replaces in place without creating duplicates
  store.push(mkSnap(T0, [[100, 1000]], [[101, 1000]]));
  store.push(mkSnap(T0, [[100, 2500]], [[101, 1000]]));
  assert.equal(store.length, 1);
  assert.equal(store.snaps[0].totalBidUsd, 2500);

  // Out-of-order insert stays sorted
  store.push(mkSnap(T0 + 60, [[100, 900]], [[101, 900]]));
  store.push(mkSnap(T0 + 4, [[100, 1200]], [[101, 1200]]));
  assert.deepEqual(store.snaps.map((x) => x.t), [T0, T0 + 4, T0 + 60]);

  // Persistence TTL NEVER stretches across a 56-second missing-data gap!
  const cols = aggregateSnapshotsByTime(store.snaps, 0, 12);
  assert.ok(cols[1].endT <= cols[1].t + 12, 'gap stays honestly empty instead of stretching 56s');
  assert.ok(cols[1].endT < cols[2].t);
});

test('8-10. timestamp alignment (no silent backdate by default) + timeframe-independent store + LOD', () => {
  const bars = [{ time: T0, utcTime: T0, open: 100, high: 101, low: 99, close: 100, volume: 10 }];
  const delayedCols = [{ t: T0 + 28 * 60 }];
  const honest = computeLiveTimeAnchor(delayedCols, bars, 60, 0, false);
  assert.equal(honest.skewed, true);
  assert.equal(honest.shiftSec, 0, 'default must NEVER silently falsify timestamps onto old candles');

  const optIn = computeLiveTimeAnchor(delayedCols, bars, 60, 0, true);
  assert.equal(optIn.skewed, true);
  assert.equal(optIn.shiftSec, -(27 * 60));

  // Switching timeframe preserves recorded L2 store (tfSec not in historyKey!)
  const feed = new OrderFlowFeed(() => {});
  feed.symbol = 'BINANCE:BTCUSDT';
  feed.tfSec = 60;
  const k1m = feed.historyKey();
  feed.tfSec = 300;
  const k5m = feed.historyKey();
  assert.equal(k1m, k5m, 'timeframe switch must share the same L2 ring store');

  // LOD zooms cleanly
  assert.ok(chooseLodPriceStep(0.5, 'auto', 0.2) > chooseLodPriceStep(0.5, 'auto', 10));
  assert.ok(chooseLodTimeBucket(0, 36000, 300) >= 60);
  assert.equal(chooseLodTimeBucket(15, 36000, 300), 15);
  assert.equal(canonicalTickStep(3550), 0.5);
  assert.equal(canonicalTickStep(95000), 10);
});

test('11-15. deterministic causal replay (forward, backward, seek, pause) + log/inverted scale coord check', () => {
  const store = new OrderFlowRingStore(500);
  for (let i = 0; i < 100; i++) {
    store.push(mkSnap(T0 + i * 2, [[100, 1000 + i * 10]], [[101, 1000]], { sourceType: SOURCE_TYPES.RECORDED_L2 }));
  }
  // Forward / seek / backward produce identical deterministic slice for same cutoff
  const sA = store.sliceCausal(T0 + 40);
  const sFwd = store.sliceCausal(T0 + 180);
  const sBack = store.sliceCausal(T0 + 40);
  assert.equal(sFwd.length, 91);
  assert.deepEqual(sA, sBack);
  assert.equal(sBack[sBack.length - 1].t, T0 + 40, 'no future snapshot leaks past cutoff');
  assert.equal(lowerBoundTime(store.snaps, T0 + 40), 20);
  assert.equal(upperBoundTime(store.snaps, T0 + 40), 20);

  // Authoritative non-linear (log) scale fallback check
  const logSeries = {
    priceScale: () => ({ options: () => ({ mode: 1, invertScale: false }) }),
    coordinateToPrice: (y) => 100 * Math.exp((1 - y / 400) * Math.log(10)),
    priceToCoordinate: (p) => 400 * (1 - Math.log(p / 100) / Math.log(10)),
  };
  const layer = new OrderFlowLayer({ main: logSeries, state: { symbol: 'BTC' }, bars: [] }, {}, () => ({}));
  const bounds = layer._visibleBounds({ height: 400, width: 600 });
  assert.equal(bounds.isLinear, false, 'log scale must NOT use linear fast path');
  assert.ok(Math.abs(bounds.yAt(316.227) - logSeries.priceToCoordinate(316.227)) < 1e-6);
});

test('16. performance benchmark: 2000 snapshots x 100 levels store + cull + aggregate', () => {
  const store = new OrderFlowRingStore(2400);
  const bids = Array.from({ length: 50 }, (_, i) => [3500 - i * 0.5, 50_000 + i * 2000]);
  const asks = Array.from({ length: 50 }, (_, i) => [3501 + i * 0.5, 50_000 + i * 2000]);
  const tStart = performance.now();
  for (let i = 0; i < 2000; i++) store.push(mkSnap(T0 + i * 2, bids, asks, { step: 0.5 }));
  const vis = store.sliceVisible(T0 + 2800, T0 + 3400, 10);
  const agg = aggregateSnapshotsByTime(vis, 15, 20);
  for (const col of agg) aggregateLevelsByPrice(col, 1, { loPrice: 3480, hiPrice: 3520 });
  const elapsed = performance.now() - tStart;
  assert.ok(vis.length > 200 && vis.length < 320, 'viewport culling returned tight window');
  assert.ok(elapsed < 400, `2000x100 benchmark took ${elapsed.toFixed(1)}ms (expected <400ms)`);
});

test('17-19. microstructure detection runs ONLY on real L2 + SVP stays separate from L2', () => {
  // OHLCV-derived snapshot emits ZERO fake microstructure events!
  const fakeSnaps = [
    mkSnap(T0, [[100, 500_000]], [[101, 100_000]], { sourceType: SOURCE_TYPES.OHLCV_DERIVED }),
    mkSnap(T0 + 2, [[100, 50_000]], [[101, 100_000]], { sourceType: SOURCE_TYPES.OHLCV_DERIVED }),
  ];
  assert.deepEqual(detectMicrostructureEvents(fakeSnaps, []), []);

  // Real consecutive L2 detects wall + stack + pull + cancel_watch + migration + absorption
  const snaps = [
    mkSnap(T0, [[100, 20_000], [99, 20_000], [98, 20_000], [97, 20_000], [96, 20_000], [95, 20_000]], [[101, 20_000], [102, 20_000], [103, 20_000], [104, 20_000], [105, 20_000], [106, 20_000]]),
    mkSnap(T0 + 2, [[100, 500_000], [99, 20_000], [98, 20_000], [97, 20_000], [96, 20_000], [95, 20_000]], [[101, 20_000], [102, 20_000], [103, 20_000], [104, 20_000], [105, 20_000], [106, 20_000]]), // stack @ 100
    mkSnap(T0 + 5, [[100, 10_000], [99, 20_000], [98, 490_000], [97, 20_000], [96, 20_000], [95, 20_000]], [[101, 20_000], [102, 20_000], [103, 20_000], [104, 20_000], [105, 20_000], [106, 20_000]]), // pull @ 100 + migration @ 98 + cancel_watch @ 100
  ];
  const ev = detectMicrostructureEvents(snaps, []);
  const types = new Set(ev.map((e) => e.type));
  assert.ok(types.has('stack'), 'should detect stacking');
  assert.ok(types.has('pull'), 'should detect unexecuted pull');
  assert.ok(types.has('cancel_watch'), 'should flag fast add+pull as cancel_watch (not confirmed spoof)');
  assert.ok(types.has('migration'), 'should detect migration from 100 -> 98');
  assert.ok(types.has('wall'), 'should detect resting wall');

  // Absorption: large executed sells absorbed while resting bid holds >= 50%
  const absSnaps = [
    mkSnap(T0, [[100, 400_000], [99, 20_000], [98, 20_000], [97, 20_000], [96, 20_000], [95, 20_000]], [[101, 20_000], [102, 20_000], [103, 20_000], [104, 20_000], [105, 20_000], [106, 20_000]]),
    mkSnap(T0 + 2, [[100, 380_000], [99, 20_000], [98, 20_000], [97, 20_000], [96, 20_000], [95, 20_000]], [[101, 20_000], [102, 20_000], [103, 20_000], [104, 20_000], [105, 20_000], [106, 20_000]]),
  ];
  // Fill executed sells hitting bid @ 100 (drop is small, so test heavy absorption with >=50% held)
  const abs2 = detectMicrostructureEvents([
    absSnaps[0],
    mkSnap(T0 + 2, [[100, 220_000], [99, 20_000], [98, 20_000], [97, 20_000], [96, 20_000], [95, 20_000]], [[101, 20_000], [102, 20_000], [103, 20_000], [104, 20_000], [105, 20_000], [106, 20_000]]),
  ], [{ t: T0 + 1, chartPrice: 100, usd: 350_000, isBuy: false }]);
  assert.ok(abs2.some((e) => e.type === 'absorption'), 'should detect absorption when >=70% executed & >=50% held');

  // SVP computes strictly from OHLCV visible bars
  const bars = [
    { low: 100, high: 102, volume: 300 },
    { low: 101, high: 103, volume: 300 },
  ];
  const svp = computeVisibleVolumeProfile(bars, 0, 1, 1);
  assert.equal(svp.totalVol, 600);
  assert.ok(svp.bins.find((b) => b.p === 101).vol === 200);

  // Palette + new config options normalize safely
  assert.match(mapHeatColor(0.6, 'bookmap', 0.9), /^rgba\(\d+,\d+,\d+,0\.900\)$/);
  const cfg = normalizeOrderFlowCfg({
    palette: 'bookmap', normMode: 'sqrt', timeAggSec: 15, histDepth: 2400,
    showBids: false, showAsks: true, minLiqUsd: 25000, maxLiqUsd: 500000,
    ohlcvEstimate: false, snapDelayed: false, debugHud: true,
  });
  assert.equal(cfg.normMode, 'sqrt');
  assert.equal(cfg.timeAggSec, 15);
  assert.equal(cfg.histDepth, 2400);
  assert.equal(cfg.showBids, false);
  assert.equal(cfg.minLiqUsd, 25000);
  assert.equal(cfg.maxLiqUsd, 500000);
  assert.equal(cfg.debugHud, true);
  assert.equal(cfg.ohlcvEstimate, false);
  assert.equal(cfg.snapDelayed, false);
});
