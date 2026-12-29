import test from 'node:test';
import assert from 'node:assert/strict';
import { PaperAccount } from '../public/js/paper.js';
import { closedDeltas, klineInterval } from '../public/js/orderflow-delta.js';
import { buildCausalReplayState } from '../public/js/orderflow-replay.js';
import { OrderFlowFeed } from '../public/js/orderflow-feed.js';
import { applyStorageChanges } from '../public/js/workspace-snapshot.js';
import { TradeReplayDB } from '../lib/db.mjs';
import { buildPortfolioAnalytics, evaluatePropChallenge, placeServerOrder } from '../lib/trading-engine.mjs';

test('depth is stable across rolling window boundaries, edits invalidate only dependent columns', () => {
  const bars = Array.from({ length: 400 }, (_, i) => ({
    time: i * 60, open: 100, high: 101 + i % 4, low: 99 - i % 3, close: 100.5, volume: i + 1,
  }));
  const opts = { depthCache: new Map() };
  const early = buildCausalReplayState(bars.slice(0, -1), opts);
  const later = buildCausalReplayState(bars, opts);
  assert.deepEqual(early.columns.slice(1), later.columns.slice(0, -1));
  assert.deepEqual(buildCausalReplayState(bars).columns, later.columns);
  const previous = later.columns.at(-2);
  bars.at(-1).volume *= 10;
  const edited = buildCausalReplayState(bars, opts);
  assert.equal(previous, edited.columns.at(-2));
  assert.notDeepEqual(edited.columns.at(-1), later.columns.at(-1));
  assert.equal(opts.depthCache.size, 120);
});

test('non-native intervals require every closed component, excluding duplicates and malformed candles', () => {
  const rows = [0, 1, 2, 3].map(i => [i * 60000, 0, 0, 0, 100, 10, (i + 1) * 60000 - 1, 0, 0, 9]);
  assert.equal(klineInterval(240), '1m');
  assert.equal(klineInterval(600), '5m');
  assert.equal(closedDeltas([...rows, rows[0]], 240, 240000).get(0).delta, 32);
  assert.equal(closedDeltas(rows, 240, 239999).size, 0);
  rows[2][6] = null;
  assert.equal(closedDeltas([...rows, rows[0]], 240, 240000).size, 0);
});

test('venue changes exclude OI and clear old delta and CVD', () => {
  const feed = new OrderFlowFeed(() => {});
  feed.oiByVenue = { binance: 100, bybit: 20, okx: 30 };
  feed.recordTrade(60000, 10, 30, true, 'BY');
  feed.setVenueEnabled('bybit', false);
  feed.recordTrade(120000, 10, 30, true, 'BY');
  assert.equal(feed.oiUsd, 130);
  assert.equal(feed.barDelta.size, 0);
  assert.equal(feed.sessionCvd, 0);
  feed.setVenueEnabled('binance', false);
  assert.equal(feed.oiUsd, 30);
});

test('resting order triggering across an invalid bracket is rejected and snapshot stays independent', () => {
  const acct = new PaperAccount({ slippage: 1 });
  acct.placeOrder({ symbol: 'TEST', qty: 1, type: 'stop', side: 'buy', price: 105, tp: 106 }, { price: 100 });
  const snapshot = acct.toJSON();
  const fills = acct.tick('TEST', 108, 123);
  assert.equal(fills[0].rejected, true);
  assert.equal(acct.positions.TEST, undefined);
  assert.equal(snapshot.orders.length, 1);
  assert.equal(snapshot.last.TEST, 100);
});

test('a peak drawdown breach persists after recovery and open losses still count', () => {
  const session = { mode: 'prop', balance: 1000, maxDrawdownPct: 10 };
  const acct = { trades: [{ pnl: 100 }, { pnl: -120 }, { pnl: 100 }], equity: 1080 };
  assert.equal(evaluatePropChallenge(acct, session).status, 'breached');
  assert.equal(evaluatePropChallenge({ equity: 900 }, session).status, 'breached');
});

test('a quota error restores replaced and deleted keys and removes new keys', () => {
  const data = new Map([['a', 'old'], ['b', 'old']]);
  const storage = {
    setItem(k, v) { if (k === 'full') throw new Error('quota'); data.set(k, v); },
    removeItem: k => data.delete(k), getItem: k => data.get(k),
  };
  assert.throws(() => applyStorageChanges(storage, [['a', 'new'], ['b', null], ['c', 'new'], ['full', 'x']]), /quota/);
  assert.deepEqual([...data], [['a', 'old'], ['b', 'old']]);
});

test('SQLite keeps paper executions per user and removes deleted session accounts even in a mixed batch', () => {
  const db = new TradeReplayDB();
  try {
    for (const id of ['audit1', 'audit2']) {
      db.createUser({ id, username: id, displayName: id, passwordHash: 'unused' });
      const result = placeServerOrder(db, id, 'live', { symbol: 'TEST', side: 'buy', qty: 1 }, { price: 100, time: 123 });
      assert.ok(result.ok);
      assert.equal(db.listExecutions(id).length, 1);
      assert.equal(db.listExecutions(id)[0].pnl, null);
    }
    const paper = { 'replay:s': { trades: [{ id: 't1', pnl: 5 }] } };
    db.syncSnapshot('audit1', { sessions: [{ id: 's', updatedAt: 20, trades: [{ id: 's:t1', pnl: 5 }] }], paper });
    db.syncSnapshot('audit1', { sessions: [{ id: 's', updatedAt: 10 }], paper: { 'replay:s': { trades: [] } } });
    assert.equal(db.getPaperAccount('audit1', 'replay:s').trades.length, 1);
    assert.equal(buildPortfolioAnalytics(db, 'audit1').metrics.netPnl, 5);
    db.syncSnapshot('audit1', { sessions: [], paper });
    assert.equal(db.getPaperAccount('audit1', 'replay:s'), null);
    assert.equal(buildPortfolioAnalytics(db, 'audit1').metrics.netPnl, 0);
  } finally { db.close(); }
});
