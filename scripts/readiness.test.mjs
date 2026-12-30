import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeReadinessReport,
  analyzePostTradeWindow,
  normalizeReadinessRules,
} from '../public/js/readiness.js';

const MIN = 60_000;
const BASE = Date.UTC(2026, 0, 5, 9, 0, 0); // Monday 09:00 UTC

function mkTrade(id, offsetOpenMin, offsetCloseMin, pnl, extra = {}) {
  return {
    id,
    symbol: extra.symbol || 'XAUUSD',
    side: extra.side || 'buy',
    entryTime: BASE + offsetOpenMin * MIN,
    exitTime: BASE + offsetCloseMin * MIN,
    pnl,
    risk: extra.risk ?? 100,
    strategy: extra.strategy || 'StratA',
    sessionId: extra.sessionId || 's1',
  };
}

test('post-trade window detects both 1h after-loss (revenge) and 1h after-win (opposite)', () => {
  const trades = [
    mkTrade('t1', 0, 10, -100),            // loss @ 09:10
    mkTrade('t2', 30, 45, -150, { risk: 200 }), // 20m after loss (within 1h!) + 2x risk
    mkTrade('t3', 60, 75, -100),           // 15m after 2nd loss -> ALSO in 2L+ streak!
    mkTrade('t4', 200, 220, 300),          // 125m later -> calm win
    mkTrade('t5', 250, 265, 250),          // 30m after win (within 1h!) -> win
    mkTrade('t6', 280, 295, -200),         // 15m after 2nd win -> in 2W+ streak!
  ];
  const r = computeReadinessReport(trades, { startBalance: 10_000, rules: { windowMin: 60 } });
  const aw = r.postTrade.active;

  assert.equal(aw.afterLoss.total, 2);
  assert.equal(aw.afterLoss.wins, 0);
  assert.equal(aw.afterLoss.losses, 2);
  assert.equal(aw.afterLoss.netPnl, -250);
  assert.equal(aw.afterLoss.netWithout, 250); // total is 0; removing -250 leaves +250

  assert.equal(aw.afterWin.total, 2);
  assert.equal(aw.afterWin.wins, 1);
  assert.equal(aw.afterWin.losses, 1);
  assert.equal(aw.afterWin.winRate, 50);
  assert.equal(aw.afterWin.netPnl, 50);

  assert.equal(aw.afterLossStreak.total, 1);
  assert.equal(aw.afterLossStreak.netPnl, -100);
  assert.equal(aw.afterWinStreak.total, 1);
  assert.equal(aw.afterWinStreak.netPnl, -200);
  assert.equal(aw.calm.total, 2);

  // Shorter 15m window only catches t3 (15m after loss) and t6 (15m after win)
  const w15 = analyzePostTradeWindow(r.postTrade.active.calm.trades.map((x) => x.trade).concat(
    aw.afterLoss.trades.map((x) => x.trade),
    aw.afterWin.trades.map((x) => x.trade),
  ).sort((a, b) => a.closeTime - b.closeTime), 15, 0, r.medianRisk);
  assert.equal(w15.afterLoss.total, 1);
  assert.equal(w15.afterWin.total, 1);

  assert.equal(r.scorecard.tests.find((t) => t.id === 'revenge').status, 'fail');
});

test('best-2 outlier test catches lucky profit dependency', () => {
  const trades = [
    mkTrade('w1', 0, 10, 1000),
    mkTrade('w2', 100, 110, 900),
    mkTrade('l1', 200, 210, -400),
    mkTrade('l2', 300, 310, -500),
    mkTrade('l3', 400, 410, -600),
  ];
  const r = computeReadinessReport(trades, { startBalance: 10_000, rules: { outlierCount: 2 } });
  assert.equal(r.outlier.rawNetPnl, 400);
  assert.equal(r.outlier.removedSum, 1900);
  assert.equal(r.outlier.adjustedNetPnl, -1500);
  assert.equal(r.scorecard.tests.find((t) => t.id === 'outlier').status, 'fail');
});

test('sample readiness, rule adherence, what-if caps, and mode parity all reconcile', () => {
  // 30 clean backtest trades spread across 15 days (2/day, never exceeding maxTradesPerDay=3)
  const btTrades = Array.from({ length: 30 }, (_, i) => {
    const dayOffset = Math.floor(i / 2) * 1440;
    const slotOffset = (i % 2) * 180;
    return mkTrade(`bt${i}`, dayOffset + slotOffset, dayOffset + slotOffset + 30, i % 5 === 0 ? -50 : 100, { strategy: 'ORB', risk: 100 });
  });
  // Add 3 bad extra trades on day 0 (trades #3, #4, #5!) including tilt size + missing SL
  const extraTrades = [
    mkTrade('d1', 360, 380, -80, { strategy: 'ORB', risk: 100 }),
    mkTrade('d2', 420, 440, -150, { strategy: 'ORB', risk: 250 }),
    mkTrade('d3', 450, 470, -70, { strategy: 'Scalp', risk: 0 }),
  ];
  const propTrades = [mkTrade('p1', 0, 20, -120, { strategy: 'ORB', sessionId: 'prop1' })];

  const r = computeReadinessReport([...btTrades, ...extraTrades], {
    startBalance: 10_000,
    rules: { sampleTarget: 30, maxTradesPerDay: 3, dailyLossPct: 2, tiltRiskMultiple: 1.5, windowMin: 60 },
    modeBuckets: {
      backtest: { trades: btTrades, startBalance: 10_000 },
      prop: { trades: propTrades, startBalance: 10_000 },
    },
  });

  assert.equal(r.sample.topStrategy.name, 'ORB');
  assert.equal(r.sample.topStrategy.status, 'validated');
  assert.equal(r.scorecard.tests.find((t) => t.id === 'sample').status, 'pass');
  assert.ok(r.discipline.rules.find((x) => x.key === 'max_trades').broken >= 1);
  assert.ok(r.discipline.rules.find((x) => x.key === 'tilt_size').broken >= 1);
  assert.ok(r.discipline.whatIf.maxTradesDelta > 0);
  assert.equal(r.modeCompare.parityGap.liveLabel, 'Prop Firm');
  assert.equal(r.scorecard.tests.find((t) => t.id === 'parity').status, 'fail');
  assert.equal(r.scorecard.outOf, 5);
});

test('empty and missing-timestamp trades degrade honestly to pending', () => {
  const empty = computeReadinessReport([]);
  assert.equal(empty.totalTrades, 0);
  assert.equal(empty.scorecard.pending, 5);
  assert.equal(empty.scorecard.passed, 0);

  const norm = normalizeReadinessRules({ windowMin: 99999, maxTradesPerDay: -5, allowedSessions: ['bogus'] });
  assert.equal(norm.windowMin, 1440);
  assert.equal(norm.maxTradesPerDay, 0);
  assert.equal(norm.allowedSessions.length, 4);
});
