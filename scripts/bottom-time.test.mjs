import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import {
  futureTimes,
  futureLogical,
  futureTime,
  extrapolateFutureTime,
  extrapolateFutureLogical,
  isRolloverMarket,
} from '../public/js/future-times.js';
import { tfById } from '../public/js/timeframes.js';
import * as chartMath from '../public/js/chart-math.js';

const chartEngineSrc = readFileSync(new URL('../public/js/chart-engine.js', import.meta.url), 'utf8');
const chartSettingsSrc = readFileSync(new URL('../public/js/chart-settings.js', import.meta.url), 'utf8');
const drawingsSrc = readFileSync(new URL('../public/js/drawings.js', import.meta.url), 'utf8');

const IST = 19800; // +05:30

function makeChartEngineHarness() {
  const calls = { texts: [], rects: [] };
  const makeCtx = () => ({
    canvas: { width: 800, height: 500 },
    globalAlpha: 1,
    font: '',
    fillStyle: '',
    strokeStyle: '',
    textAlign: 'left',
    textBaseline: 'middle',
    setTransform() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
    stroke() {}, fill() {}, save() {}, restore() {}, rect() {}, clip() {},
    strokeRect() {}, setLineDash() {},
    roundRect(x, y, w, h) { this.fillRect(x, y, w, h); },
    fillRect(x, y, w, h) { calls.rects.push({ x, y, w, h, fill: this.fillStyle }); },
    fillText(text, x, y) { calls.texts.push({ text: String(text), x, y, alpha: this.globalAlpha, fill: this.fillStyle }); },
    measureText: (s) => ({ width: String(s).length * 7 }),
  });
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
    getContext: makeCtx,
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
  const mod = runInNewContext(`${body}\n({ createChart, Chart, CandlestickSeries });`, {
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
  return { ...mod, calls };
}

function loadChartTickLabel() {
  const settingsBody = chartSettingsSrc
    .replace(/^import .*$/gm, '')
    .replace(/^export /gm, '');
  return runInNewContext(`${settingsBody}\n({ chartTickLabel, DEFAULT_CHART_SETTINGS });`, {
    store: { get: () => null, set() {} },
    palette: () => ({ bg: '#000', text: '#fff', muted: '#888', border: '#333', up: '#0f0', down: '#f00' }),
    currentMode: () => 'dark',
    Intl, Date, Math, Number, JSON, Object,
  });
}

function makeDrawingHarness(bars, tf, { future = [], extrapolate = null, toFutureLogical = null, formatTime = null } = {}) {
  const slice = (start, end) => {
    const a = drawingsSrc.indexOf(start);
    const b = drawingsSrc.indexOf(end, a);
    if (a < 0 || b < 0) throw new Error(`Missing slice: ${start}..${end}`);
    return drawingsSrc.slice(a, b);
  };
  const timeAxisViewsSrc = slice('  timeAxisViews() {', '\n  // --- context');
  const setFutureSrc = slice('  setFuture(times)', '\n  setTheme(');
  const logicalSrc = slice('  logicalFromTime(t)', '\n  /**\n   * An anchored VWAP');
  const pointSrc = slice('  _point(x, y', '\n  /** Price on the line');
  const dragMoveSrc = slice('  dragMove(x, y, shift)', '\n  endDrag()');
  const cls = runInNewContext(`
    class TestDrawing {
      constructor(opts) {
        this.bars = opts.bars;
        this.tfSec = opts.tfSec;
        this.future = opts.future || [];
        this.extrapolate = opts.extrapolate || null;
        this.toFutureLogical = opts.toFutureLogical || null;
        this.formatTime = opts.formatTime || null;
        this.chart = opts.chart;
        this.series = opts.series;
        this.selected = null;
        this.pending = null;
        this.drag = null;
        this.shift = false;
        this.magnet = 'off';
      }
      _changed() {}
      _setHint() {}
      _magnetPrice() { return null; }
      _flat(_t, _a, p) { return p; }
      _posMinGap(p) { return Math.max(1e-4, Math.abs(p) * 1e-4); }
      _y(p) { return this.series.priceToCoordinate(p); }
      _x(t) { return this.chart.timeScale().logicalToCoordinate(this.logicalFromTime(t)); }
      _minPosRightTime(a, b) { return b > a ? b : a + this.tfSec; }
      _maxPosLeftTime(a, b) { return b < a ? b : a - this.tfSec; }
      _clampPosPrice(_t, _r, _e, p) { return p; }
      ${timeAxisViewsSrc}
      ${setFutureSrc}
      ${logicalSrc}
      ${pointSrc}
      ${dragMoveSrc}
    }
    TestDrawing;
  `, {
    futureLogical,
    futureTime,
    POINT_KEYS: ['p1', 'p2', 'p3'],
    DRAG_PX: 0,
    Math, Number, Date, String, Array,
  });

  // 10px per bar starting at logical 0
  const chart = {
    timeScale: () => ({
      logicalToCoordinate: (l) => l * 10,
      coordinateToLogical: (x) => x / 10,
    }),
  };
  const series = {
    priceToCoordinate: (p) => 500 - p,
    coordinateToPrice: (y) => 500 - y,
  };
  return new cls({ bars, tfSec: tf.sec, future, extrapolate, toFutureLogical, formatTime, chart, series });
}

test('XAUUSD market schedule detection excludes crypto', () => {
  assert.equal(isRolloverMarket({ symbol: 'EXNESS:XAUUSD', type: 'Spot Metal' }), true);
  assert.equal(isRolloverMarket({ symbol: 'OANDA:XAUUSD', type: 'Metal CFD' }), true);
  assert.equal(isRolloverMarket({ symbol: 'GC=F' }), true);
  assert.equal(isRolloverMarket({ symbol: 'EURUSD=X' }), true);
  assert.equal(isRolloverMarket({ symbol: 'EXNESS:BTCUSD', type: 'Crypto' }), false);
  assert.equal(isRolloverMarket({ symbol: 'BINANCE:BTCUSDT', crypto: true }), false);
  assert.equal(isRolloverMarket({ symbol: 'YAHOO:AAPL', type: 'Equity' }), false);
});

test('EXNESS:XAUUSD 5m skips the Nov 1 -> Nov 3 2025 US DST fallback weekend cleanly in IST', () => {
  const tf5m = tfById('5m');
  // Fri Oct 31 2025 20:55 UTC (16:55 EDT) = Sat Nov 1 2025 02:25 AM IST
  const friCloseUtc = Date.UTC(2025, 9, 31, 20, 55) / 1000;
  const lastChart = friCloseUtc + IST;
  const bars = [
    { time: lastChart - 300, open: 3990, high: 3992, low: 3989, close: 3991 },
    { time: lastChart, open: 3991, high: 3993, low: 3990, close: 3992 },
  ];
  const opts = { symbol: 'EXNESS:XAUUSD', type: 'Spot Metal', tzOffset: IST };

  // Works even with only 2 bars loaded (no 2-day sample required).
  const fut = futureTimes(bars, tf5m, 10, opts);
  // US falls back EDT->EST on Sun Nov 2 2025, so 18:00 EST reopen is Sun 23:00 UTC = Mon Nov 3 04:30 AM IST.
  const expectedOpenIst = Date.UTC(2025, 10, 2, 23, 0) / 1000 + IST;
  assert.equal(fut[0], expectedOpenIst);
  assert.equal(fut[1], expectedOpenIst + 300);
  for (const t of fut) {
    const d = new Date((t - IST) * 1000);
    assert.notEqual(d.getUTCDay(), 6, 'must never emit Saturday UTC bars');
    if (d.getUTCDay() === 0) assert.ok(d.getUTCHours() >= 23, 'Sunday EST bars must start at >= 23:00 UTC');
  }
});

test('EXNESS:XAUUSD skips daily 17:00-18:00 NY rollover across winter, summer, DST transition, UTC and 1D', () => {
  const optsIst = { symbol: 'EXNESS:XAUUSD', type: 'Spot Metal', tzOffset: IST };
  const optsUtc = { symbol: 'EXNESS:XAUUSD', type: 'Spot Metal', tzOffset: 0 };

  // Winter Mon->Tue daily break (2026-12-21 21:55 UTC = 03:25 IST Tue -> 23:00 UTC = 04:30 IST Tue)
  const monWinter = Date.UTC(2026, 11, 21, 21, 55) / 1000 + IST;
  assert.equal(
    futureTimes([{ time: monWinter }], tfById('5m'), 1, optsIst)[0],
    Date.UTC(2026, 11, 21, 23, 0) / 1000 + IST,
  );

  // Summer Mon->Tue daily break (2026-07-13 20:55 UTC = 02:25 IST Tue -> 22:00 UTC = 03:30 IST Tue)
  const monSummer = Date.UTC(2026, 6, 13, 20, 55) / 1000 + IST;
  assert.equal(
    futureTimes([{ time: monSummer }], tfById('5m'), 1, optsIst)[0],
    Date.UTC(2026, 6, 13, 22, 0) / 1000 + IST,
  );

  // UTC Friday close (2026-12-18 21:55 UTC -> Sun 2026-12-20 23:00 UTC, never Fri 22:xx/Sat/Sun morning)
  const friUtc = Date.UTC(2026, 11, 18, 21, 55) / 1000;
  assert.equal(
    futureTimes([{ time: friUtc }], tfById('5m'), 1, optsUtc)[0],
    Date.UTC(2026, 11, 20, 23, 0) / 1000,
  );

  // Spring-forward DST weekend (Fri Mar 6 2026 21:55 UTC EST -> Sun Mar 8 2026 22:00 UTC EDT)
  const friSpring = Date.UTC(2026, 2, 6, 21, 55) / 1000 + IST;
  assert.equal(
    futureTimes([{ time: friSpring }], tfById('5m'), 1, optsIst)[0],
    Date.UTC(2026, 2, 8, 22, 0) / 1000 + IST,
  );

  // 4h aligns back onto the 00:00 UTC 4h grid after Sunday reopen
  const fri4h = Date.UTC(2026, 11, 18, 20, 0) / 1000;
  assert.equal(
    futureTimes([{ time: fri4h }], tfById('4h'), 1, optsUtc)[0],
    Date.UTC(2026, 11, 21, 0, 0) / 1000,
  );

  // 1D skips Sunday even when historical bars contain a UTC Sunday-evening candle
  const dBars = [
    { time: Date.UTC(2026, 11, 13, 0, 0) / 1000 }, // Sun
    { time: Date.UTC(2026, 11, 18, 0, 0) / 1000 }, // Fri
  ];
  const dFut = futureTimes(dBars, tfById('1D'), 6, optsUtc);
  for (const t of dFut) {
    const wd = new Date(t * 1000).getUTCDay();
    assert.ok(wd >= 1 && wd <= 5, `1D future bar must be Mon-Fri, got ${new Date(t * 1000).toISOString()}`);
  }
});

test('extrapolateFutureTime and extrapolateFutureLogical round-trip cleanly across weekends', () => {
  const tf5m = tfById('5m');
  const opts = { symbol: 'EXNESS:XAUUSD', type: 'Spot Metal', tzOffset: IST };
  const base = Date.UTC(2025, 9, 31, 20, 55) / 1000 + IST; // Sat 01 Nov 2025 02:25 IST
  for (const k of [0, 1, 2, 5, 12, 50, 260, 300]) {
    const t = extrapolateFutureTime(base, k, tf5m, opts);
    assert.equal(extrapolateFutureLogical(base, t, tf5m, opts), k, `round-trip failed for k=${k}`);
  }
});

test('DrawingLayer snaps dragMove & legacy weekend anchors and formats corner pills with formatTime', () => {
  const tf5m = tfById('5m');
  const friClose = Date.UTC(2025, 9, 31, 20, 55) / 1000 + IST; // Sat 01 Nov 2025 02:25 IST
  const monOpen = Date.UTC(2025, 10, 2, 23, 5) / 1000 + IST;  // Mon 03 Nov 2025 04:35 IST
  const bars = [
    { time: friClose - 300, open: 3990, high: 3995, low: 3988, close: 3991 },
    { time: friClose, open: 3991, high: 3995, low: 3988, close: 3992 },
    { time: monOpen, open: 3992, high: 3998, low: 3990, close: 3995 },
    { time: monOpen + 300, open: 3995, high: 4000, low: 3993, close: 3997 },
  ];
  const opts = { symbol: 'EXNESS:XAUUSD', type: 'Spot Metal', tzOffset: IST };
  const d = makeDrawingHarness(bars, tf5m, {
    extrapolate: (base, k) => extrapolateFutureTime(base, k, tf5m, opts),
    toFutureLogical: (base, t) => extrapolateFutureLogical(base, t, tf5m, opts),
    formatTime: (t) => `FMT:${t}`,
  });

  // Legacy saved drawing sitting at 0.53 inside the 50h10m Fri->Mon gap (Sun 02 Nov '25 05:01 AM IST)
  const bogusSun = friClose + Math.round(0.53 * (monOpen - friClose));
  d.selected = {
    id: 'vp1', type: 'vprofile',
    p1: { time: bogusSun, price: 3995 },
    p2: { time: monOpen + 300, price: 3990 },
  };
  const views = d.timeAxisViews();
  assert.equal(views[0].text(), `FMT:${monOpen}`, 'legacy weekend timestamp must snap to real open candle');
  assert.equal(views[0].coordinate(), 20, 'pill x must match snapped candle index 2');

  // Horizontal line emits no time axis pill
  d.selected = { id: 'h1', type: 'hline', p1: { time: friClose, price: 3990 }, p2: { time: friClose, price: 3990 } };
  assert.equal(d.timeAxisViews().length, 0);

  // Dragging handle between bar 1 (x=10) and bar 2 (x=20) must snap strictly to bar 1 or bar 2
  const vp = {
    id: 'vp2', type: 'vprofile',
    p1: { time: friClose, price: 3995 },
    p2: { time: monOpen + 300, price: 3990 },
  };
  d.selected = vp;
  d.drag = { item: vp, handle: 'p1', start: { logical: 1, time: friClose, price: 3995 }, orig: structuredClone(vp), isTouch: false, x0: 10, y0: 105, moved: true };
  d.dragMove(13, 105, false); // 0.3 across the weekend gap -> must snap to bar 1 (friClose)
  assert.equal(vp.p1.time, friClose);
  d.dragMove(17, 105, false); // 0.7 across the weekend gap -> must snap to bar 2 (monOpen)
  assert.equal(vp.p1.time, monOpen);

  // Body drag with fractional start/pointer delta must keep every point on an exact candle
  d.drag = { item: vp, handle: 'body', start: { logical: 1.4, time: friClose, price: 3995 }, orig: { ...vp, p1: { time: friClose, price: 3995 }, p2: { time: monOpen, price: 3990 } }, isTouch: false, x0: 14, y0: 105, moved: true };
  d.dragMove(18, 105, false); // round(1.8) - round(1.4) = 2 - 1 = +1 bar
  assert.equal(vp.p1.time, monOpen);
  assert.equal(vp.p2.time, monOpen + 300);

  // Replay mode (future = []) placing/dragging past the last bar skips the closed weekend
  const replayDraw = makeDrawingHarness(bars.slice(0, 2), tf5m, {
    future: [],
    extrapolate: (base, k) => extrapolateFutureTime(base, k, tf5m, opts),
    toFutureLogical: (base, t) => extrapolateFutureLogical(base, t, tf5m, opts),
  });
  const futureBar = replayDraw.timeFromLogical(2);
  assert.equal(futureBar, Date.UTC(2025, 10, 2, 23, 0) / 1000 + IST);
  assert.equal(replayDraw.logicalFromTime(futureBar), 2);
});

test('chart paintTime uses tickTypeAt, dims future bars, avoids pill overlaps and extrapolates via market schedule', () => {
  const { createChart, CandlestickSeries, calls } = makeChartEngineHarness();
  const tf5m = tfById('5m');
  const opts = { symbol: 'EXNESS:XAUUSD', type: 'Spot Metal', tzOffset: IST };
  const friClose = Date.UTC(2025, 9, 31, 20, 55) / 1000 + IST;
  const bars = Array.from({ length: 10 }, (_, i) => ({
    time: friClose - (9 - i) * 300,
    open: 3990, high: 3995, low: 3988, close: 3992,
  }));
  const chart = createChart({
    clientWidth: 800, clientHeight: 500, append() {}, replaceChildren() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 500 }; },
  });
  chart.barInterval = 300;
  let tickTypeCalls = 0;
  chart.applyOptions({
    timeScale: {
      timeVisible: true,
      extrapolateTime: (lastTime, d) => extrapolateFutureTime(lastTime, d, tf5m, opts),
      timeToFutureLogical: (lastTime, target) => extrapolateFutureLogical(lastTime, target, tf5m, opts),
      tickTypeAt: () => { tickTypeCalls++; return 3; },
    },
    localization: { timeFormatter: () => 'CROSSHAIR_PILL' },
  });
  const series = chart.addSeries(CandlestickSeries);
  series.setData(bars);
  chart.futureStartTime = extrapolateFutureTime(friClose, 1, tf5m, opts);
  const ts = chart.timeScale();
  assert.equal(ts.logicalToTime(10), Date.UTC(2025, 10, 2, 23, 0) / 1000 + IST);
  assert.equal(ts.timeToLogical(ts.logicalToTime(10)), 10);

  // Two overlapping drawing pills: only the first should paint; crosshair suppresses colliding pills.
  series.attachPrimitive({
    timeAxisViews: () => [
      { coordinate: () => 200, text: () => 'Sat 01 Nov 2:25 AM', backColor: () => '#2962FF', textColor: () => '#FFF', visible: () => true },
      { coordinate: () => 210, text: () => 'Mon 03 Nov 4:35 AM', backColor: () => '#2962FF', textColor: () => '#FFF', visible: () => true },
      { coordinate: () => 450, text: () => 'OVERLAPPED_BY_CROSS', backColor: () => '#2962FF', textColor: () => '#FFF', visible: () => true },
    ],
  });
  chart.crosshair = { time: friClose, point: { x: 455, y: 100 }, paneIndex: 0 };
  ts.setVisibleLogicalRange({ from: 0, to: 15 });
  chart.paintTime();
  assert.ok(tickTypeCalls > 0, 'tickTypeAt must be used');
  assert.equal(calls.texts.filter((t) => t.text === 'Sat 01 Nov 2:25 AM').length, 1);
  assert.equal(calls.texts.filter((t) => t.text === 'Mon 03 Nov 4:35 AM').length, 0, 'overlapping second pill must be skipped');
  assert.equal(calls.texts.filter((t) => t.text === 'OVERLAPPED_BY_CROSS').length, 0, 'pill under crosshair must be hidden');
  assert.equal(calls.texts.filter((t) => t.text === 'CROSSHAIR_PILL').length, 1);
  assert.ok(calls.texts.some((t) => t.alpha < 1), 'future tick labels must still dim when futureStartTime is set');
});

test('chartTickLabel shows day label on intraday month boundaries and month label on daily charts', () => {
  const { chartTickLabel, DEFAULT_CHART_SETTINGS } = loadChartTickLabel();
  const cs = structuredClone(DEFAULT_CHART_SETTINGS);
  const nov1 = Date.UTC(2025, 10, 1, 0, 5) / 1000;
  assert.equal(chartTickLabel(nov1, 1, 0, cs, false), '1 Nov');
  assert.equal(chartTickLabel(nov1, 1, 0, cs, true), "Nov '25");
});
