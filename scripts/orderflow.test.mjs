import test from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveOrderFlowTarget,
  computeBasis,
  mapPrice,
  unmapPrice,
  chooseBinStep,
  aggregateBooks,
  computeLiquidationClusters,
  computeStructuralLiquidity,
} from '../public/js/orderflow-feed.js';
import {
  mapHeatColor,
  fmtUsdCompact,
  computeHeatScale,
  computeLiveTimeAnchor,
  aggregateHeatColumns,
  computeBubbleRadius,
} from '../public/js/orderflow-layer.js';
import { normalizeOrderFlowCfg, isOrderFlowActive } from '../public/js/orderflow-ui.js';
import { enforceCausalBars, buildCausalReplayState, roundGridStep } from '../public/js/orderflow-replay.js';

const mockBf = new Set(['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSDT', 'XAGUSDT', 'CLUSDT', 'EURUSDUSDC', 'GBPUSDUSDC', 'USDJPYUSDC', 'SPYUSDT', 'QQQUSDT', 'NVDAUSDT', 'TSLAUSDT', 'AAPLUSDT']);
const mockBs = new Set(['BTCUSDT', 'PAXGUSDT', 'RAREUSDT']);

test('resolveOrderFlowTarget maps XAUUSD / GOLD / GC=F / BTC / FX / indices / stocks accurately', () => {
  const xau = resolveOrderFlowTarget('EXNESS:XAUUSD', mockBf, mockBs);
  assert.equal(xau.mode, 'live');
  assert.equal(xau.venues.binanceF, 'XAUUSDT');
  assert.equal(xau.venues.bybitF, 'XAUUSDT');
  assert.equal(xau.venues.okxF, 'XAU-USDT-SWAP');
  assert.equal(xau.isProxy, true);
  assert.equal(xau.align, 'add');
  assert.equal(xau.oandaInst, 'XAU_USD');

  const nativeXau = resolveOrderFlowTarget('BINANCEF:XAUUSDT', mockBf, mockBs);
  assert.equal(nativeXau.mode, 'live');
  assert.equal(nativeXau.isProxy, false);
  assert.equal(nativeXau.align, 'none');

  const btc = resolveOrderFlowTarget('BINANCE:BTCUSDT', mockBf, mockBs);
  assert.equal(btc.venues.binanceF, 'BTCUSDT');
  assert.equal(btc.venues.bybitF, 'BTCUSDT');
  assert.equal(btc.venues.okxF, 'BTC-USDT-SWAP');
  assert.equal(btc.isProxy, false);

  const cbBtc = resolveOrderFlowTarget('COINBASE:BTC-USD', mockBf, mockBs);
  assert.equal(cbBtc.venues.binanceF, 'BTCUSDT');
  assert.equal(cbBtc.align, 'add');

  const yBtc = resolveOrderFlowTarget('YAHOO:BTC-USD', mockBf, mockBs);
  assert.equal(yBtc.mode, 'live');
  assert.equal(yBtc.venues.binanceF, 'BTCUSDT');

  const eur = resolveOrderFlowTarget('OANDA:EURUSD', mockBf, mockBs);
  assert.equal(eur.venues.binanceF, 'EURUSDUSDC');

  const nas = resolveOrderFlowTarget('EXNESS:USTEC', mockBf, mockBs);
  assert.equal(nas.venues.binanceF, 'QQQUSDT');
  assert.equal(nas.align, 'ratio');

  const tsla = resolveOrderFlowTarget('YAHOO:TSLA', mockBf, mockBs);
  assert.equal(tsla.mode, 'live');
  assert.equal(tsla.venues.binanceF, 'TSLAUSDT');

  const exoticFx = resolveOrderFlowTarget('EXNESS:GBPJPY', mockBf, mockBs);
  assert.equal(exoticFx.mode, 'oanda');
  assert.equal(exoticFx.oandaInst, 'GBP_JPY');

  const unknown = resolveOrderFlowTarget('YAHOO:MYSTERYINDEX', mockBf, mockBs);
  assert.equal(unknown.mode, 'structural');

  const formula = resolveOrderFlowTarget('FORMULA:GC=F/SI=F', mockBf, mockBs);
  assert.equal(formula.mode, 'structural');
});

test('computeBasis / mapPrice / unmapPrice support additive and ratio alignment', () => {
  const add = computeBasis(3647.2, 3646.4, 'add');
  assert.equal(add.mode, 'add');
  assert.ok(Math.abs(mapPrice(3646.4, add) - 3647.2) < 1e-6);
  assert.ok(Math.abs(unmapPrice(3647.2, add) - 3646.4) < 1e-6);

  const ratio = computeBasis(21000, 525, 'ratio');
  assert.equal(ratio.mode, 'ratio');
  assert.equal(ratio.ratio, 40);
  assert.equal(mapPrice(530, ratio), 21200);
  assert.equal(unmapPrice(21200, ratio), 530);

  // Safety guard upgrades large additive divergence into ratio scaling
  const guard = computeBasis(5000, 500, 'add');
  assert.equal(guard.mode, 'ratio');
});

test('aggregateBooks merges multi-venue depth normalized by OKX ctVal and basis', () => {
  const venueBooks = {
    binance: { bids: new Map([[3646.0, 10]]), asks: new Map([[3647.0, 8]]), ctVal: 1 },
    bybit: { bids: new Map([[3646.0, 5]]), asks: new Map([[3647.0, 4]]), ctVal: 1 },
    // OKX: 2000 contracts * ctVal 0.001 = 2 XAU
    okx: { bids: new Map([[3646.0, 2000]]), asks: new Map([[3647.0, 1000]]), ctVal: 0.001 },
  };
  const basis = computeBasis(3646.5, 3646.0, 'add');
  const agg = aggregateBooks(venueBooks, 0.5, basis, 3646.5);
  assert.equal(agg.bids.length, 1);
  assert.equal(agg.asks.length, 1);
  assert.equal(agg.bids[0].qty, 17);
  assert.equal(agg.asks[0].qty, 13);
  assert.ok(Math.abs(agg.bids[0].p - 3646.5) < 1e-6);
  assert.equal(agg.totalBidUsd, 17 * 3646.0);
  assert.equal(agg.totalAskUsd, 13 * 3647.0);
});

test('chooseBinStep picks clean monotonic bucket sizes', () => {
  const fine = chooseBinStep(40, 2, 'fine');
  const auto = chooseBinStep(40, 2, 'auto');
  const coarse = chooseBinStep(40, 2, 'coarse');
  assert.ok(fine > 0 && fine <= auto && auto <= coarse);
});

test('computeLiquidationClusters splits long below and short above price using OI', () => {
  const bars = [];
  for (let i = 0; i < 60; i++) {
    const c = 3640 + Math.sin(i / 6) * 8;
    bars.push({ time: 1700000000 + i * 300, open: c - 1, high: c + 2, low: c - 2, close: c, volume: 100 + i });
  }
  const res = computeLiquidationClusters(bars, 400_000_000, 0.65, 0.0001, 5, 3645);
  assert.ok(res.bins.length > 0);
  assert.ok(res.longTotalUsd > 0 && res.shortTotalUsd > 0);
  assert.ok(res.longTotalUsd > res.shortTotalUsd); // 65% long ratio
  for (const b of res.bins) {
    if (b.longUsd > 0) assert.ok(b.p < 3645);
    if (b.shortUsd > 0) assert.ok(b.p > 3645);
  }
});

test('computeStructuralLiquidity finds EQH/EQL stop pools and unfilled FVGs with zero lookahead', () => {
  const bars = [];
  for (let i = 0; i < 40; i++) {
    let h = 101, l = 99, c = 100;
    if (i === 8 || i === 22) { h = 110; l = 100; c = 105; }
    if (i === 15) { h = 102; l = 92; c = 96; }
    if (i === 35) { h = 103; l = 98; c = 102; }
    if (i === 36) { h = 109; l = 104; c = 108; } // gap between bar 34 high=101 and bar 36 low=104
    if (i >= 37) { h = 108; l = 105; c = 107; }  // stay above gap so it remains unfilled
    bars.push({ time: 1000 + i * 60, open: c - 0.5, high: h, low: l, close: c, volume: 500 });
  }
  const struct = computeStructuralLiquidity(bars);
  const eqh = struct.pools.find((p) => p.side === 'buy-side' && p.touches >= 2);
  assert.ok(eqh, 'should detect EQH pool at 110');
  assert.ok(struct.fvgs.some((f) => f.side === 'bull'), 'should detect unfilled bullish FVG');
});

test('palette LUT, formatter, and config normalization work safely', () => {
  assert.match(mapHeatColor(0, 'thermal', 0.5), /^rgba\(\d+,\d+,\d+,0\.500\)$/);
  assert.match(mapHeatColor(1, 'plasma', 1), /^rgba\(\d+,\d+,\d+,1\.000\)$/);
  assert.match(mapHeatColor(0.5, 'arctic', 0.8), /^rgba\(\d+,\d+,\d+,0\.800\)$/);
  assert.equal(fmtUsdCompact(12_500_000), '$12.5M');
  assert.equal(fmtUsdCompact(450_000), '$450K');
  assert.equal(fmtUsdCompact(1_250_000_000), '$1.25B');

  const cfg = normalizeOrderFlowCfg({ liquidity: true, opacity: 999, contrast: 1, palette: 'bogus', venues: { okx: false } });
  assert.equal(cfg.opacity, 95);
  assert.equal(cfg.contrast, 50);
  assert.equal(cfg.palette, 'bookmap');
  assert.equal(cfg.venues.okx, false);
  assert.equal(cfg.venues.binance, true);
  assert.equal(isOrderFlowActive(cfg), true);
  assert.equal(isOrderFlowActive(normalizeOrderFlowCfg({})), false);
});

test('enforceCausalBars strictly blocks future timestamps (anti-cheat)', () => {
  const bars = Array.from({ length: 10 }, (_, i) => ({
    time: 1000 + i * 60, utcTime: 1000 + i * 60, open: 100, high: 101, low: 99, close: 100, volume: 10,
  }));
  const res = enforceCausalBars(bars, 1000 + 4 * 60);
  assert.equal(res.bars.length, 5);
  assert.equal(res.blocked, 5);
  assert.equal(res.maxTime, 1000 + 4 * 60);
  assert.equal(res.clean, false);
});

test('buildCausalReplayState produces full Bookmap depth, liq, delta, bubbles, and ZERO lookahead', () => {
  const mkBars = (futureCrash) => {
    const out = [];
    for (let i = 0; i < 80; i++) {
      let c = 3640 + Math.sin(i / 5) * 12;
      let h = c + 4, l = c - 4, v = 120 + (i % 7 === 0 ? 220 : 0);
      if (i === 25 || i === 45) { h = 3662; l = 3648; c = 3655; } // EQH stop pool at 3662
      if (futureCrash && i >= 65) { c = 3400; h = 3420; l = 3380; v = 9000; } // massive future move
      out.push({ time: 1700000000 + i * 300, utcTime: 1700000000 + i * 300, open: c - 1, high: h, low: l, close: c, volume: v });
    }
    return out;
  };
  const cutoff = 1700000000 + 59 * 300;
  const calm = buildCausalReplayState(mkBars(false), { cutoffUtcSec: cutoff });
  const crash = buildCausalReplayState(mkBars(true), { cutoffUtcSec: cutoff });

  // STRICT ANTI-CHEAT: changing future bars [65..79] MUST produce identical output at bar 59!
  assert.equal(calm.audit.blocked, 20);
  assert.equal(crash.audit.blocked, 20);
  assert.equal(calm.columns.length, crash.columns.length);
  assert.equal(calm.latestBook.totalBidUsd, crash.latestBook.totalBidUsd);
  assert.equal(calm.latestBook.totalAskUsd, crash.latestBook.totalAskUsd);
  assert.equal(calm.liqData.longTotalUsd, crash.liqData.longTotalUsd);
  assert.equal(calm.trades.length, crash.trades.length);

  // Full feature parity in replay!
  assert.ok(calm.columns.length >= 50, 'should emit causal Bookmap columns');
  assert.ok(calm.latestBook.bids.length > 0 && calm.latestBook.asks.length > 0, 'should have resting bid & ask depth for side bars and DOM ladder');
  assert.ok(calm.liqData.bins.length > 0, 'should compute liquidation heatmap clusters');
  assert.ok(calm.barDelta.size >= 60, 'should compute candle delta strip');
  assert.ok(calm.trades.length > 0, 'should emit causal aggressive trade bubbles');
  assert.equal(roundGridStep(3646), 10);
  assert.equal(roundGridStep(49300), 500);
});

test('computeHeatScale resists single mega-wall outliers via percentile clipping + noise floor', () => {
  // 20 normal levels ($300K-$2M) + 1 freak $100M spoof wall
  const vals = [...Array.from({ length: 20 }, (_, i) => 200_000 + i * 100_000), 100_000_000];
  const scale = computeHeatScale(vals, { cutoffPct: 0.25, highPct: 0.95, contrast: 1.25 });
  assert.ok(scale.hi < 10_000_000, `upper cap (${scale.hi}) should clip $100M spoof outlier`);
  assert.equal(scale.norm(100_000), 0, 'values under noise floor must drop to transparent');
  assert.ok(scale.norm(1_500_000) > 0.5, 'normal $1.5M shelf must stay bright and legible');
  assert.equal(scale.norm(100_000_000), 1, 'outlier clamps cleanly to max intensity');

  // EMA smoothing damps sudden jumps between frames (even with default highPct=0.97)
  const smoothed = computeHeatScale(vals, { cutoffPct: 0.25, highPct: 0.95, prevCap: 500_000 });
  assert.ok(smoothed.hi > 500_000 && smoothed.hi < scale.hi);
  // Default highPct=0.97 still excludes a single freak $100M outlier on a 21-bin sample
  const defScale = computeHeatScale(vals);
  assert.ok(defScale.hi < 10_000_000);
});

test('computeLiveTimeAnchor preserves honest timestamps by default and supports opt-in snap', () => {
  const barUtc = Date.UTC(2026, 11, 29, 18, 15, 0) / 1000; // 11:45 PM IST
  const liveUtc = barUtc + 28 * 60;                        // 12:13 AM IST (+28m skew)
  const bars = [{ time: barUtc, utcTime: barUtc, close: 3551 }];
  const cols = [{ t: liveUtc, bids: new Map(), asks: new Map() }];
  const honest = computeLiveTimeAnchor(cols, bars, 60, 0);
  assert.equal(honest.skewed, true);
  assert.equal(honest.shiftSec, 0);

  const snapped = computeLiveTimeAnchor(cols, bars, 60, 0, true);
  assert.equal(snapped.skewed, true);
  assert.equal(liveUtc + snapped.shiftSec, barUtc + 60);

  const alignedCols = [{ t: barUtc + 30, bids: new Map(), asks: new Map() }];
  const aligned = computeLiveTimeAnchor(alignedCols, bars, 60, 0);
  assert.equal(aligned.skewed, false);
  assert.equal(aligned.shiftSec, 0);
});

test('aggregateHeatColumns max-pools colliding subpixel walls and bubble sizing avoids 1-trade blowup', () => {
  const pooled = aggregateHeatColumns([
    { x0: 10.1, x1: 10.8, alpha: 0.9, step: 1, maxUsd: 500, bids: [[100, 500]], asks: [[102, 200]] },
    { x0: 10.4, x1: 11.2, alpha: 0.8, step: 1, maxUsd: 900, bids: [[100, 900]], asks: [[102, 100]] },
  ]);
  assert.equal(pooled.length, 1);
  assert.equal(new Map(pooled[0].bids).get(100), 900, 'max-pooling keeps peak bid wall');
  assert.equal(new Map(pooled[0].asks).get(102), 200, 'max-pooling keeps peak ask wall');

  // Single $120K trade must NOT blow up into a giant 22px sphere
  const singleR = computeBubbleRadius(120_000, [120_000]);
  assert.ok(singleR < 11, `single $120K print radius (${singleR}) should stay compact`);
  const whaleR = computeBubbleRadius(4_000_000, [100_000, 150_000, 200_000, 300_000, 500_000, 4_000_000]);
  assert.ok(whaleR > singleR);

  assert.match(mapHeatColor(0.5, 'inferno', 0.9), /^rgba\(\d+,\d+,\d+,0\.900\)$/);
  const cfg = normalizeOrderFlowCfg({ palette: 'inferno', cutoff: 99, showBids: false, showAsks: true, debugHud: true });
  assert.equal(cfg.palette, 'inferno');
  assert.equal(cfg.cutoff, 75);
  assert.equal(cfg.showBids, false);
  assert.equal(cfg.showAsks, true);
  assert.equal(cfg.debugHud, true);
});
