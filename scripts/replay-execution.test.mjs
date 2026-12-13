import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PaperAccount } from '../public/js/paper.js';
import { advanceReplayAccount, formingReplayBar } from '../public/js/replay-execution.js';

const symbol = 'BINANCE:BTCUSDT';
const candle = { time: 900, open: 100, high: 120, low: 80, close: 105 };

function setup({ side = 'buy', clock = 900, price = 100, sl, tp, bars = [candle], micro = null } = {}) {
  const account = new PaperAccount();
  account.clock = clock;
  assert.equal(account.placeOrder({ symbol, side, qty: 1, sl, tp }, { price, time: clock }).ok, true);
  const view = { state: { symbol }, tf: { sec: 900 }, meta: {}, replay: { all: bars, micro } };
  return { account, advance: (to) => advanceReplayAccount(view, account, to) };
}

for (const [side, tp, sl] of [['buy', 115, 75], ['sell', 85, 125]]) {
  test(`${side} TP fills at the wick even when the candle closes back inside`, () => {
    const { account, advance } = setup({ side, tp, sl });
    advance(960);
    advance(1800);
    assert.equal(account.positions[symbol], undefined);
    assert.equal(account.trades.length, 1);
    assert.equal(account.trades[0].reason, 'Take profit');
    assert.equal(account.trades[0].exit, tp);
    assert.equal(account.trades[0].pnl, 15);
  });
}

test('a single replay step catches a TP touch and retreat inside a forming candle', () => {
  const { account, advance } = setup({ tp: 115 });
  advance(1740);
  assert.equal(account.trades[0]?.exit, 115);
});

test('stop loss fills on a wick even when the close recovers', () => {
  const { account, advance } = setup({ sl: 85, tp: 115 });
  advance(1800);
  assert.equal(account.trades[0]?.reason, 'Stop loss');
  assert.equal(account.trades[0]?.exit, 85);
});

test('an order opened after the high does not use the earlier wick to fill TP', () => {
  const { account, advance } = setup({ clock: 1620, price: 114, tp: 118 });
  advance(1800);
  assert.ok(account.positions[symbol]);
  assert.equal(account.trades.length, 0);
  assert.equal(account.last[symbol], 105);
});

test('an order opened after the low does not use the earlier wick to fill SL', () => {
  const { account, advance } = setup({ clock: 1380, price: 104, sl: 85, tp: 125 });
  advance(1800);
  assert.ok(account.positions[symbol]);
  assert.equal(account.trades.length, 0);
});

test('finer candles preserve a TP touch between replay clock updates', () => {
  const micro = { tf: { sec: 60 }, shift: 0, bars: [
    { time: 900, open: 100, high: 118, low: 99, close: 102 },
    { time: 960, open: 102, high: 103, low: 100, close: 101 },
  ] };
  const { account, advance } = setup({ tp: 115, micro });
  advance(1020);
  assert.equal(account.trades[0]?.exit, 115);
});

test('finer candles determine which bracket is touched first', () => {
  const micro = { tf: { sec: 60 }, shift: 0, bars: [
    { time: 900, open: 100, high: 118, low: 99, close: 117 },
    { time: 960, open: 117, high: 120, low: 80, close: 105 },
  ] };
  const { account, advance } = setup({ sl: 85, tp: 115, micro });
  advance(1020);
  assert.equal(account.trades[0]?.reason, 'Take profit');
});

test('gaps fill a stop at the next open', () => {
  const bars = [{ time: 1800, open: 70, high: 80, low: 60, close: 75 }];
  const { account, advance } = setup({ sl: 85, bars });
  advance(1860);
  assert.equal(account.trades[0]?.exit, 70);
});

test('pending entry and TP execute in price order in the same candle', () => {
  const { account, advance } = setup();
  account.closePosition(symbol, { price: 100 });
  account.placeOrder({ symbol, side: 'buy', type: 'limit', qty: 1, price: 85, tp: 115 }, { price: 100, time: 900 });
  advance(1800);
  assert.equal(account.trades.at(-1)?.entry, 85);
  assert.equal(account.trades.at(-1)?.exit, 115);
});

test('repeated clocks and rewinds do not execute past prices', () => {
  const { account, advance } = setup({ tp: 125 });
  advance(1500);
  const saved = account.toJSON();
  assert.deepEqual(advance(1500), []);
  assert.deepEqual(advance(1200), []);
  assert.equal(account.clock, 1500);
  assert.deepEqual(account.toJSON(), saved);
});

test('an exact TP touch fills once and survives account save and restore', () => {
  const { account, advance } = setup({ tp: 120 });
  advance(1500);
  advance(1800);
  const restored = new PaperAccount({}, account.toJSON());
  assert.equal(restored.positions[symbol], undefined);
  assert.equal(restored.trades.length, 1);
  assert.equal(restored.trades[0].exit, 120);
  assert.equal(restored.cash, 100020);
});

test('timezone-shifted chart and finer candles execute in UTC', () => {
  const shift = 7200;
  const micro = { tf: { sec: 60 }, shift, bars: [
    { time: 8100, open: 100, high: 118, low: 99, close: 102 },
  ] };
  const account = new PaperAccount();
  account.clock = 900;
  account.placeOrder({ symbol, side: 'buy', qty: 1, tp: 115 }, { price: 100, time: 900 });
  const view = { state: { symbol }, tf: { sec: 900 }, meta: { tzOffset: shift }, replay: { all: [{ ...candle, time: 8100 }], micro } };
  advanceReplayAccount(view, account, 960);
  assert.equal(account.trades[0]?.exit, 115);
  assert.ok(account.trades[0].exitTime >= 900 && account.trades[0].exitTime <= 960);
});

test('forming candle prices follow the same path without showing future wicks', () => {
  assert.deepEqual(formingReplayBar(candle, 0), { ...candle, high: 100, low: 100, close: 100, volume: 0 });
  assert.equal(formingReplayBar(candle, 1 / 3).close, 80);
  assert.equal(formingReplayBar(candle, 1 / 3).high, 100);
  assert.equal(formingReplayBar(candle, 2 / 3).close, 120);
  assert.deepEqual(formingReplayBar(candle, 1), candle);
});
