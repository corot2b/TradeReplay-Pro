import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { tfById } from '../public/js/timeframes.js';

const source = readFileSync(new URL('../public/js/chart-view.js', import.meta.url), 'utf8');
const method = (signature, end) => source.slice(source.indexOf(signature), source.indexOf(end, source.indexOf(signature)));
const utc = method('export function utcSeconds(', '\n/* Symbol key').replace('export ', '');
const load = method('  async load() {', '\n  /**');
const resume = method('  resumeReplayOn(bars) {', '\n  // --- paper trading');
const sessionStart = method('  async startSessionReplay(session) {', '\n  /** A window replay');
const noop = () => {};

function setup(feed) {
  const Harness = runInNewContext(`${utc}\nclass Harness { ${load}\n${resume}\n${sessionStart} }\nHarness`, {
    createFeed: () => feed, settings: { view: null }, queueMicrotask, t: (key) => key,
    mergeReplayBars: (a, b) => [...a, ...b],
  });
  const view = Object.assign(new Harness(), {
    loadGen: 0, tf: tfById('1h'), state: { symbol: 'EXNESS:XAUUSD' }, hooks: {},
    bars: [], meta: { tzOffset: 0 }, session: { id: 'session-test', startDate: '2024-01-01' },
    replay: { clock: 1704074400, key: 'old-15m', all: [{ time: 1704067200 }], idx: 0, step: 3600 },
    _cacheReplayData: noop, pauseReplay: noop, closeReplayMicro: noop, clearFuture: noop, q: () => ({}),
    showError(message) { this.error = message; }, setStatus: noop, updateTitle: noop,
    _replayCacheKey: () => 'new-1h', _cachedReplayData: () => null,
    drawings: { setContext: noop, setBars: noop }, main: { setData: noop }, live: new Map(),
    utcAt(time) { return time - (this.meta.tzOffset || 0); },
    renderAll: noop,
    endReplay() { assert.fail('timeframe load must never end the replay'); },
  });
  return view;
}

test('timeframe network failure keeps the session, clock and replay data for retry', async () => {
  const view = setup({ close: noop, loadInitial: async () => { throw new Error('Network unavailable'); } });
  const replay = view.replay, session = view.session;
  await view.load();
  assert.equal(view.replay, replay);
  assert.equal(view.session, session);
  assert.equal(view.replay.clock, 1704074400);
  assert.equal(view.error, 'Network unavailable');
  assert.equal(view.loading, false);
  assert.equal(view.feed, null);
  assert.equal(view.bars.length, 0, 'failed timeframe cannot display live/future candles');
});

test('a timeframe without a completed candle keeps replay and original timezone intact', async () => {
  const view = setup({
    close: noop, initialContext: 0,
    loadInitial: async () => ({ bars: [{ time: 1704074400 + 3600, open: 100, high: 102, low: 99, close: 101 }], meta: { tzOffset: 3600 }, windowMore: false }),
  });
  const replay = view.replay, meta = view.meta;
  await view.load();
  assert.equal(view.replay, replay);
  assert.equal(view.meta, meta, 'old replay cache must retain its original timezone on failure');
  assert.equal(view.error, 'chart.replay.noCandles');
  assert.equal(view.bars.length, 0);
});

test('resume on another timeframe keeps exactly the same clock and hides future candles', async () => {
  const view = setup({ close: noop });
  const clock = view.replay.clock;
  const bars = [0, 1, 2, 3].map((i) => ({ time: 1704067200 + i * 3600 }));
  view.resumeReplayOn(bars);
  await Promise.resolve();
  assert.equal(view.replay.clock, clock);
  assert.equal(view.replay.idx, 1);
  assert.equal(view.bars.length, 2);
  assert.ok(view.bars.every((bar) => bar.time + view.tf.sec <= clock));
});

test('a stale timeframe resume microtask cannot update a newer replay', async () => {
  const view = setup({ close: noop });
  view.resumeReplayOn([{ time: 1704067200 }]);
  const newer = { clock: 1705000000 };
  view.replay = newer;
  view.loadGen++;
  await Promise.resolve();
  assert.equal(view.replay.clock, 1705000000);
});

test('Exness timeframe switch requests the saved UTC range through the replay clock', async () => {
  const clock = 1704110400;
  const range = { from: clock - 900 * 900, to: clock + 12 * 3600 };
  let request;
  let view;
  const feed = {
    initialContext: 0,
    shift: 19800,
    meta: () => ({ tzOffset: 19800 }),
    close: noop,
    async loadWindow(from, count) {
      request = { from, count };
      view.loadGen++; // Stop after observing the request, before the chart renders.
      throw new Error('request captured');
    },
  };
  view = setup(feed);
  view.tf = tfById('15m');
  view.meta = { tzOffset: 19800 };
  view.replay.clock = clock;
  view._pendingVisibleUtc = range;
  await view.load();
  const expectedFrom = range.from - 2 * view.tf.sec;
  const expectedThrough = Math.max(clock, range.to);
  assert.equal(request.from, expectedFrom + feed.shift);
  assert.equal(request.count, Math.max(64, Math.ceil((expectedThrough - expectedFrom) / view.tf.sec) + 4));
  assert.equal(view.replay.clock, clock);
});

test('empty session history retains the pending session instead of reopening the live chart', async () => {
  const feed = { close: noop, initialContext: 0, loadWindow: async () => ({ bars: [], more: false }) };
  const view = setup(feed);
  view.feed = feed;
  view.replay = null;
  view.bars = [{ time: 1600000000 }];
  const session = view.session;
  await view.startSessionReplay(session);
  assert.equal(view.session, session);
  assert.equal(view.pendingSession, session);
  assert.equal(view.bars.length, 0);
  assert.equal(view.error, 'chart.replay.noCandles');
});
