import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PaperAccount } from '../public/js/paper.js';

// The controllers register storage listeners at import; no DOM is needed for replay execution.
globalThis.window = new EventTarget();
const { ChartView } = await import('../public/js/chart-view.js');
const { TradingPanel, paperLines } = await import('../public/js/trading.js');

function setup() {
  const view = Object.create(ChartView.prototype);
  const panel = Object.create(TradingPanel.prototype);
  const symbol = 'BINANCE:BTCUSDT';
  const first = { time: 0, open: 100, high: 100, low: 100, close: 100 };
  const second = { time: 900, open: 100, high: 120, low: 80, close: 105 };
  Object.assign(view, {
    state: { symbol, tf: '15m' }, meta: {}, feed: {},
    bars: [first], replay: { idx: 0, all: [first, second], clock: 900, step: 60 },
    replayAccount: new PaperAccount(), markDirty() {}, syncReplayBar() {}, pauseReplay() {},
    hooks: { onReplay: (v, event, payload) => panel.onReplay(v, event, payload) },
  });
  Object.assign(panel, {
    getView: () => view, toast() {}, refresh() {}, changed() {},
  });
  view.replayAccount.clock = 900;
  return { view, panel, symbol, account: view.replayAccount };
}

test('chart clock updates then candle completion close TP and remove its chart lines', () => {
  const { view, symbol, account } = setup();
  account.placeOrder({ symbol, side: 'buy', qty: 1, tp: 115 }, { price: 100, time: 900 });
  view.replayAdvance(60);
  assert.ok(account.positions[symbol]);
  view.replayAdvance(840);
  assert.equal(account.positions[symbol], undefined);
  assert.equal(account.trades[0]?.exit, 115);
  assert.equal(account.trades.length, 1);
  assert.equal(account.last[symbol], view.lastBar.close);
  assert.deepEqual(paperLines(account, symbol), []);
});

test('a trade opened during replay ignores earlier high when the candle completes', () => {
  const { view, symbol, account } = setup();
  view.replayAdvance(720);
  const entry = view.lastBar.close;
  assert.equal(entry, 114);
  account.placeOrder({ symbol, side: 'buy', qty: 1, tp: 118 }, { price: entry, time: 1620 });
  view.replayAdvance(180);
  assert.ok(account.positions[symbol]);
  assert.equal(account.trades.length, 0);
});
