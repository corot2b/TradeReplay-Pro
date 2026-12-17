import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { captureVisibleUtcRange, restoreVisibleUtcRange } from '../public/js/chart-time-range.js';
import { aggregateUtc, basePlan, tfById, utcBucket } from '../public/js/timeframes.js';
import { toExnessSymbol, exnessSymbolMeta } from '../public/js/exness-instruments.js';
import * as chartMath from '../public/js/chart-math.js';
import en from '../public/js/lang/en.js';

const chartEngineSrc = readFileSync(new URL('../public/js/chart-engine.js', import.meta.url), 'utf8');
const chartSettingsSrc = readFileSync(new URL('../public/js/chart-settings.js', import.meta.url), 'utf8');
const exnessStaticSrc = readFileSync(new URL('../public/js/exness-static.js', import.meta.url), 'utf8');
const datafeedSrc = readFileSync(new URL('../public/js/datafeed.js', import.meta.url), 'utf8');
const chartViewSrc = readFileSync(new URL('../public/js/chart-view.js', import.meta.url), 'utf8');
const appSrc = readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');

function extractSlice(source, startMarker, endMarker) {
  const from = source.indexOf(startMarker);
  const to = endMarker ? source.indexOf(endMarker, from) : source.length;
  if (from < 0 || to < 0) throw new Error(`Missing slice ${startMarker}..${endMarker}`);
  return source.slice(from, to);
}

function makeChartEngineHarness() {
  const makeEl = () => ({
    style: {},
    dataset: {},
    className: '',
    clientWidth: 800,
    clientHeight: 500,
    children: [],
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 500 }; },
    getContext() {
      return {
        canvas: { width: 800, height: 500 },
        setTransform() {}, clearRect() {}, fillRect() {}, beginPath() {}, moveTo() {},
        lineTo() {}, stroke() {}, fill() {}, save() {}, restore() {}, rect() {}, clip() {},
        fillText() {}, strokeRect() {}, setLineDash() {},
        measureText: (s) => ({ width: String(s).length * 7 }),
      };
    },
  });
  const doc = {
    hidden: false,
    createElement: () => makeEl(),
    addEventListener() {},
    removeEventListener() {},
  };
  const body = chartEngineSrc
    .replace(/^import \{[^}]+\} from '\.\/chart-math\.js';\n/m, '')
    .replace(/^export /gm, '');
  return runInNewContext(`${body}\n({ createChart, Chart, CandlestickSeries });`, {
    ...chartMath,
    document: doc,
    window: { devicePixelRatio: 1 },
    ResizeObserver: class { observe() {} disconnect() {} },
    AbortController,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setTimeout,
    clearTimeout,
    Math,
  });
}

test('TimeScale extrapolates past weekend/market gaps using bar interval rather than gap width', () => {
  const { createChart, CandlestickSeries } = makeChartEngineHarness();
  const chart = createChart({ clientWidth: 800, clientHeight: 500, append() {}, replaceChildren() {}, getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 500 }; } });
  const series = chart.addSeries(CandlestickSeries);

  // Regular 1h bars up to Friday 20:00 UTC, then a 51h weekend gap where the last pair spans 51h.
  // Before our fix, `times[n - 1] - times[n - 2]` treated rightOffset as +51h per bar!
  const friStart = 1734091200; // 2024-12-13 12:00 UTC
  const bars = [];
  for (let i = 0; i < 8; i++) {
    bars.push({ time: friStart + i * 3600, open: 2650, high: 2655, low: 2648, close: 2652 });
  }
  bars.push({ time: friStart + 7 * 3600 + 51 * 3600, open: 2652, high: 2656, low: 2650, close: 2654 });
  series.setData(bars);

  const ts = chart.timeScale();
  const lastBarTime = bars[bars.length - 1].time;
  const futureLogical = (bars.length - 1) + 10;
  const futureTime = ts.logicalToTime(futureLogical);
  assert.equal(futureTime, lastBarTime + 10 * 3600, 'rightOffset=10 must project +10h, not +510h across weekend');

  // Round-trip from 1h logical range to UTC and back onto 15m grid must stay aligned.
  ts.setVisibleLogicalRange({ from: 2, to: futureLogical });
  const utc = captureVisibleUtcRange(ts, (t) => t);

  const bars15m = [];
  for (let t = friStart; t <= friStart + 7 * 3600; t += 900) {
    bars15m.push({ time: t, open: 2650, high: 2655, low: 2648, close: 2652 });
  }
  for (let t = lastBarTime; t <= lastBarTime + 3 * 3600; t += 900) {
    bars15m.push({ time: t, open: 2652, high: 2656, low: 2650, close: 2654 });
  }
  const { createChart: _unused, CandlestickSeries: CS } = makeChartEngineHarness();
  const chart15 = _unused({ clientWidth: 800, clientHeight: 500, append() {}, replaceChildren() {}, getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 500 }; } });
  chart15.addSeries(CS).setData(bars15m);
  chart15.barInterval = 900;
  assert.equal(restoreVisibleUtcRange(chart15.timeScale(), utc, 0), true);
  const restored = captureVisibleUtcRange(chart15.timeScale(), (t) => t);
  assert.ok(Math.abs(restored.from - utc.from) <= 900);
  assert.ok(Math.abs(restored.to - utc.to) <= 900);
});

test('Exness static concurrent month stream delivers exact 1h vs 1m intervals without cross-contamination', async () => {
  const puts = [];
  const raw1m = Array.from({ length: 180 }, (_, i) => ({
    time: 1717200000 + i * 60, // 2024-06-01 00:00 UTC + i min
    open: 2300 + i * 0.01,
    high: 2301 + i * 0.01,
    low: 2299 + i * 0.01,
    close: 2300.5 + i * 0.01,
    volume: 10,
  }));
  const body = exnessStaticSrc
    .replace(/^import .*$/gm, '')
    .replace(/^export /gm, '');
  const ensureMonthRaw = runInNewContext(`${body}\nidbGet = mockIdbGet;\nidbPut = mockIdbPut;\nstreamExnessZip1m = mockStream;\nensureMonthRaw;`, {
    basePlan,
    aggregateUtc,
    tfById,
    utcBucket,
    toExnessSymbol,
    exnessSymbolMeta,
    URLSearchParams,
    AbortController,
    indexedDB: undefined,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    mockIdbGet: async () => null,
    mockIdbPut: async (_s, v) => puts.push(v),
    mockStream: async (_url, _prec, _sig, onPartial) => {
      await Promise.resolve();
      onPartial(raw1m.slice(0, 60));
      await new Promise((r) => setTimeout(r, 10));
      return raw1m;
    },
    setTimeout,
    clearTimeout,
  });

  // Start 1h first, 1m concurrently right after (same symbol + month)
  const [res1h, res1m] = await Promise.all([
    ensureMonthRaw('XAUUSD', '2024-06', '1h', 2),
    ensureMonthRaw('XAUUSD', '2024-06', '1m', 2),
  ]);
  assert.equal(res1h.length, 3, '1h request must receive 3 hourly bars');
  assert.equal(res1m.length, 180, '1m request must receive all 180 1m bars');
  assert.equal(res1h[1].time - res1h[0].time, 3600);
  assert.equal(res1m[1].time - res1m[0].time, 60);

  // Also test reversed order (1m first, 1h second) with partial/untilUtc waiter
  const [rev1m, rev1h] = await Promise.all([
    ensureMonthRaw('XAUUSD', '2024-05', '1m', 2, { untilUtc: 1717207200 }),
    ensureMonthRaw('XAUUSD', '2024-05', '1h', 2),
  ]);
  assert.equal(rev1m.length, 180);
  assert.equal(rev1h.length, 3);
  assert.equal(rev1h[1].time - rev1h[0].time, 3600);
  assert.ok(puts.length >= 2);
});

test('ExnessFeed.loadOlder honors custom page count for backfill while keeping 64 default', async () => {
  const feedSource = extractSlice(datafeedSrc, 'class ExnessFeed {', '\n/**');
  const calls = [];
  const ExnessFeed = runInNewContext(`${feedSource}\nExnessFeed;`, {
    basePlan,
    toExnessSymbol,
    exnessSymbolMeta,
    AbortController,
    URLSearchParams,
    localOffset: () => 0,
    dataMode: async () => 'server',
    historyReady: async () => true,
    apiUrl: (p) => `http://localhost/${p}`,
    getJson: async (url) => { calls.push(url); return { bars: [], more: false }; },
    exnessStaticInitial: async () => [],
    exnessStaticOlder: async () => ({ bars: [], done: true }),
    exnessStaticWindow: async () => ({ bars: [], more: false }),
  });
  const feed = new ExnessFeed('XAUUSD', tfById('15m'));
  await feed.loadOlder(1704067200);
  feed.canLoadMore = true;
  await feed.loadOlder(1704067200, { from: 1704000000, count: 512 });
  assert.equal(new URL(calls[0]).searchParams.get('count'), '64');
  assert.equal(new URL(calls[1]).searchParams.get('count'), '512');
});

test('ChartView live timeframe switch backfills scrolled history and replay mid-candle loads micro bars', async () => {
  const loadSrc = extractSlice(chartViewSrc, '  async load() {', '\n  /**');
  const resumeSrc = extractSlice(chartViewSrc, '  resumeReplayOn(bars) {', '\n  // --- paper trading');
  const setClockSrc = extractSlice(chartViewSrc, '  setReplayClock(clock) {', '\n  /** New data while replaying');
  const Proto = runInNewContext(
    `class MockView {\n${loadSrc}\n${setClockSrc}\n${resumeSrc}\n}\nMockView;`,
    {
      utcSeconds: (d) => (d ? Math.floor(Date.parse(d) / 1000) : null),
      t: (k) => k,
      Promise,
      setTimeout,
      clearTimeout,
      queueMicrotask,
      Math,
      Number,
      Infinity,
      settings: {},
      closeSettings() {},
      createFeed: (sym, tf) => MockViewState.makeFeed(sym, tf),
    },
  );
  const MockViewState = { makeFeed: null };

  // 1) Live timeframe switch from 1h scrolled back 2 days to 15m (which initially only returns newest 16h)
  const newestStart = 1717286400; // 2024-06-02 00:00
  const scrolledFrom = newestStart - 2 * 86400; // 2024-05-31 00:00
  const olderCalls = [];
  MockViewState.makeFeed = (_sym, tf) => ({
    initialContext: 0,
    canLoadMore: true,
    shift: 0,
    meta: () => ({ tzOffset: 0 }),
    loadInitial: async () => ({
      bars: Array.from({ length: 64 }, (_, i) => ({ time: newestStart + i * tf.sec, open: 100, high: 101, low: 99, close: 100 })),
      meta: { tzOffset: 0 },
    }),
    loadOlder: async (firstTime, opts) => {
      olderCalls.push({ firstTime, opts });
      const count = opts.count || 64;
      const start = Math.max(scrolledFrom - 4 * tf.sec, firstTime - count * tf.sec);
      const bars = [];
      for (let t = start; t < firstTime; t += tf.sec) {
        bars.push({ time: t, open: 100, high: 101, low: 99, close: 100 });
      }
      return bars;
    },
    subscribe() {},
    close() {},
  });

  let renderedFirst = null;
  const v = Object.assign(new Proto(), {
    state: { symbol: 'EXNESS:XAUUSD', tf: '15m', chartType: 'candles' },
    tf: tfById('15m'),
    meta: { tzOffset: 0 },
    loadGen: 0,
    live: new Map(),
    compareEntries: new Map(),
    main: { applyOptions() {}, setData() {} },
    drawings: { setContext() {}, setBars() {} },
    hooks: {},
    replay: null,
    _pendingVisibleUtc: { from: scrolledFrom, to: scrolledFrom + 12 * 3600 },
    _cacheReplayData() {},
    _replayCacheKey() { return 'k'; },
    _cachedReplayData() { return null; },
    pauseReplay() {},
    closeReplayMicro() {},
    q() { return { hidden: true }; },
    showError() {},
    setStatus() {},
    updateTitle() {},
    priceFormat() { return {}; },
    utcAt(time) { return time - (this.meta.tzOffset || 0); },
    renderAll() { renderedFirst = this.bars[0]?.time; },
    applyAlertLines() {},
    setExtended() {},
    loadOlderAhead() {},
    async startSessionReplay() {},
  });

  await v.load();
  assert.ok(olderCalls.length >= 1, 'live TF switch should backfill older history before renderAll');
  assert.ok(olderCalls[0].opts.count > 64, 'live TF backfill should request larger page sizes');
  assert.ok(renderedFirst <= scrolledFrom, `first bar (${renderedFirst}) must reach scrolled window (${scrolledFrom})`);

  // 2) resumeReplayOn with clock strictly inside forming 1h bar even when step === 3600 (>= tf.sec)
  const microCalls = [];
  let updated = 0;
  const bars1h = [
    { time: 1717200000, open: 2300, high: 2305, low: 2298, close: 2302 }, // 00:00..01:00
    { time: 1717203600, open: 2302, high: 2310, low: 2301, close: 2308 }, // 01:00..02:00 (forming at 01:30!)
  ];
  const rv = Object.assign(new Proto(), {
    tf: tfById('1h'),
    meta: { tzOffset: 0 },
    loadGen: 1,
    replay: { clock: 1717203600 + 1800, step: 3600 }, // mid-candle at 01:30 UTC
    hooks: {},
    utcAt(t) { return t; },
    pauseReplay() {},
    closeReplayMicro() {},
    _replayCacheKey() { return 'k'; },
    setStatus() {},
    loadReplayMicro(r, from) { microCalls.push({ r, from }); },
    updateReplayMicro() { updated += 1; },
  });
  rv.resumeReplayOn(bars1h);
  await Promise.resolve();
  assert.equal(rv.replay.idx, 0, '00:00 bar is the last closed bar when clock is 01:30');
  assert.equal(microCalls.length, 1, 'mid-candle resume must load micro bars even if step >= tf.sec');
  assert.equal(updated, 1);

  // 3) setReplayClock reveals bar and updates forming state cleanly
  rv.revealReplayTo = (idx) => { rv.replay.idx = idx; rv.bars = bars1h.slice(0, idx + 1); };
  rv.markDirty = () => {};
  rv.renderAll = () => {};
  rv.replay.all = bars1h;
  rv.replay.micro = null;
  const moved = rv.setReplayClock(1717203600 + 900);
  assert.equal(moved, true);
  assert.equal(microCalls.length, 2, 'setReplayClock mid-candle loads micro bars from forming bar start');
  assert.equal(microCalls[1].from, 1717203600);
});

test('chartCrosshairTimeLabel uses exchange timezone for daily bars without local day shift', () => {
  const settingsBody = chartSettingsSrc
    .replace(/^import .*$/gm, '')
    .replace(/^export /gm, '');
  const { chartCrosshairTimeLabel, DEFAULT_CHART_SETTINGS } = runInNewContext(
    `${settingsBody}\n({ chartCrosshairTimeLabel, DEFAULT_CHART_SETTINGS });`,
    {
      store: { get: () => null, set() {} },
      palette: () => ({ bg: '#000', text: '#fff', muted: '#888', border: '#333', up: '#0f0', down: '#f00' }),
      currentMode: () => 'dark',
      Intl,
      Date,
      Math,
      Number,
      JSON,
      Object,
    },
  );
  const dayMidnightUtc = 1734393600; // 2024-12-17 00:00:00 UTC
  const cs = structuredClone(DEFAULT_CHART_SETTINGS);
  cs.symbol.timezone = 'America/New_York';
  const dailyLabel = chartCrosshairTimeLabel(dayMidnightUtc, 0, cs, false, false);
  assert.match(dailyLabel, /17 Dec '24|Dec 17|2024/, `daily crosshair must stay on Dec 17, got: ${dailyLabel}`);
  assert.ok(!dailyLabel.includes('16 Dec'), `negative timezone must not shift daily bar to Dec 16, got: ${dailyLabel}`);
});

test('app.js multi-chart sync includes date range and replay sync with matching i18n keys', () => {
  const m = appSrc.match(/const DEFAULT_SYNC = (\{[^}]+\});/);
  assert.ok(m, 'DEFAULT_SYNC must exist in app.js');
  const defSync = runInNewContext(`(${m[1]})`);
  assert.equal(defSync.crosshair, true);
  assert.equal(defSync.time, true);
  assert.equal(defSync.replay, true);
  assert.ok(en['app.layout.time'] && en['app.layout.syncTimeTip']);
  assert.ok(en['app.layout.replay'] && en['app.layout.syncReplayTip']);
  assert.ok(appSrc.includes("check('time'"));
  assert.ok(appSrc.includes("check('replay'"));
  assert.ok(appSrc.includes('function syncTimeRange'));
  assert.ok(appSrc.includes('function syncReplayAcross'));
});
