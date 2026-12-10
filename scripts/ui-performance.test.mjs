import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createChart, CandlestickSeries, HistogramSeries } from '../public/js/chart-engine.js';

function platform(t, { scale = .25, dpr = 3, width = 1440 } = {}) {
  const frames = new Map();
  let nextFrame = 0;
  class Element extends EventTarget {
    constructor(tag) {
      super(); this.tagName = tag; this.style = {}; this.dataset = {}; this.children = [];
      this.clientWidth = width; this.clientHeight = 800; this.width = 300; this.height = 150;
      const calls = [];
      this.ctx = new Proxy({ canvas: this, calls, measureText: (s) => ({ width: String(s).length * 6 }) }, {
        get: (obj, key) => key in obj ? obj[key] : (...args) => calls.push([key, ...args]),
      });
    }
    append(...children) { this.children.push(...children); }
    remove() {}
    getContext() { return this.ctx; }
    getBoundingClientRect() { return { top: 0, left: 0, width, height: 800 }; }
  }
  class Path {
    constructor() { this.commands = []; }
    moveTo(...args) { this.commands.push(['moveTo', ...args]); }
    lineTo(...args) { this.commands.push(['lineTo', ...args]); }
    rect(...args) { this.commands.push(['rect', ...args]); }
  }
  const viewport = Object.assign(new EventTarget(), { scale });
  const document = Object.assign(new EventTarget(), { hidden: false, createElement: (tag) => new Element(tag) });
  const globals = {
    document, window: { devicePixelRatio: dpr, visualViewport: viewport }, Path2D: Path,
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (fn) => { frames.set(++nextFrame, fn); return nextFrame; },
    cancelAnimationFrame: (id) => frames.delete(id), matchMedia: () => ({ matches: false }),
  };
  const previous = Object.fromEntries(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, globals);
  const chart = createChart(new Element('div'), { grid: { vertLines: { visible: false }, horzLines: { visible: false } } });
  const flush = () => { const queued = [...frames.values()]; frames.clear(); queued.forEach(fn => fn(performance.now())); };
  t.after(() => {
    chart.remove();
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
  });
  return { chart, viewport, document, frames, flush, Path };
}

const bars = (n) => Array.from({ length: n }, (_, i) => ({ time: 1704067200 + i * 60, open: 2000, high: 2005 + i % 7, low: 1995 - i % 7, close: i % 2 ? 2001 : 1999, volume: i + 1 }));

test('desktop overview uses physical display pixels consistently for canvas, primitives and screenshots', (t) => {
  const { chart, viewport, flush } = platform(t);
  const series = chart.addSeries(CandlestickSeries);
  series.setData(bars(20)); flush();
  const pane = chart.panes()[0];
  assert.equal(pane.base.width, 1080);
  let bitmap;
  chart.target(pane.base.ctx, pane).useBitmapCoordinateSpace((space) => { bitmap = space; });
  assert.equal(bitmap.horizontalPixelRatio, .75);
  assert.equal(bitmap.bitmapSize.width, chart.timeScale().width() * .75);
  const screenshot = chart.takeScreenshot(true);
  assert.equal(screenshot.width, 1080);
  assert.equal(screenshot.height, 600);
  viewport.scale = .5;
  viewport.dispatchEvent(new Event('resize')); flush();
  assert.equal(pane.base.width, 2160, 'zooming must resize the backing canvas');
});

test('covered and background charts retain market data without scheduling frames', (t) => {
  const { chart, document, frames, flush } = platform(t);
  const series = chart.addSeries(CandlestickSeries);
  series.setData(bars(3)); flush();
  const before = chart.stats.frames;
  chart.setVisible(false);
  series.update({ ...bars(3)[2], close: 2004 });
  assert.equal(frames.size, 0);
  assert.equal(series.data().at(-1).close, 2004);
  assert.equal(chart.stats.frames, before);
  chart.setVisible(true);
  assert.equal(frames.size, 1); flush();
  assert.equal(chart.stats.frames, before + 1);
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  series.update({ ...bars(3)[2], close: 2003 });
  assert.equal(frames.size, 0, 'new ticks must not resume a background frame loop');
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange')); flush();
  assert.equal(series.data().at(-1).close, 2003);
});

test('dense candlesticks draw one column per physical pixel without changing OHLC data or dropping extrema', (t) => {
  const { chart, flush, Path } = platform(t, { scale: 1, width: 180 });
  const data = bars(2000);
  const series = chart.addSeries(CandlestickSeries, { priceLineVisible: false });
  series.setData(data);
  chart.timeScale().setVisibleLogicalRange({ from: 0, to: 2000 }); flush();
  assert.deepEqual(series.data(), data);
  const calls = chart.panes()[0].base.ctx.calls;
  assert.equal(calls.filter(([name, path]) => name === 'stroke' && path instanceof Path).length, 0, 'dense candles must avoid path tessellation');
  const columns = calls.filter(([name, , , width]) => name === 'fillRect' && width === 1 / chart.pixelRatio());
  assert.ok(columns.length <= 2 * (chart.timeScale().width() * chart.pixelRatio() + 2));
  const ys = columns.flatMap(([, , y, , height]) => [y, y + height]);
  assert.ok(ys.includes(series.priceToCoordinate(2011)), 'highest wick survives zoom-out');
  assert.ok(ys.includes(series.priceToCoordinate(1989)), 'lowest wick survives zoom-out');
});

test('regular candlesticks batch strokes while bounding individual path complexity', (t) => {
  const { chart, flush, Path } = platform(t, { scale: 1, width: 1400 });
  const series = chart.addSeries(CandlestickSeries, { priceLineVisible: false });
  series.setData(bars(500));
  chart.timeScale().setVisibleLogicalRange({ from: 0, to: 500 }); flush();
  const strokes = chart.panes()[0].base.ctx.calls.filter(([name, path]) => name === 'stroke' && path instanceof Path);
  assert.ok(strokes.length > 0 && strokes.length < 20, 'strokes scale with bounded batches rather than candle count');
  assert.ok(strokes.every(([, path]) => path.commands.length < 1000), 'one huge path can stall the GPU');
});

test('desktop canvas resolution remains unchanged outside overview scaling', (t) => {
  const { chart, flush } = platform(t, { scale: 1, dpr: 2 });
  flush();
  assert.equal(chart.panes()[0].base.width, 2880);
});

test('dense volume and signed histograms preserve both extrema with bounded drawing work', (t) => {
  const { chart, flush, Path } = platform(t, { scale: 1, width: 180 });
  const data = Array.from({ length: 2000 }, (_, i) => ({ time: 1704067200 + i * 60, value: i % 2 ? 10 : -10 }));
  const series = chart.addSeries(HistogramSeries, { priceLineVisible: false });
  series.setData(data);
  chart.timeScale().setVisibleLogicalRange({ from: 0, to: 2000 }); flush();
  assert.deepEqual(series.data(), data);
  const calls = chart.panes()[0].base.ctx.calls;
  assert.equal(calls.filter(([name, path]) => name === 'fill' && path instanceof Path).length, 0);
  const columns = calls.filter(([name, , , width]) => name === 'fillRect' && width === 1 / chart.pixelRatio());
  assert.ok(columns.length > 0 && columns.length <= 2 * (chart.timeScale().width() * chart.pixelRatio() + 2));
  const ys = columns.flatMap(([, , y, , height]) => [y, y + height]);
  for (const value of [-10, 10]) assert.ok(ys.some(y => Math.abs(y - series.priceToCoordinate(value)) < 1e-8));
});

test('quote bursts update current values without forced layout and clean up completed flashes', () => {
  const source = readFileSync(new URL('../public/js/quote-list.js', import.meta.url), 'utf8');
  const handlers = {};
  const classes = new Set(['wl-price']);
  const price = { classList: { add: (c) => classes.add(c), remove: (...cs) => cs.forEach(c => classes.delete(c)), contains: (c) => classes.has(c) } };
  Object.defineProperty(price, 'offsetWidth', { get() { assert.fail('quotes must never force layout to restart a flash'); } });
  const change = {};
  const row = { querySelector: (selector) => selector === '.wl-price' ? price : change };
  const el = { addEventListener: (name, fn) => { handlers[name] = fn; }, querySelector: () => row };
  const QuoteList = runInNewContext(`${source.slice(source.indexOf('export class QuoteList')).replace('export ', '')}\nQuoteList;`, {
    QuoteStream: class {}, CSS: { escape: (s) => s }, formatNumber: (v) => v.toFixed(2), fixed: (v) => v.toFixed(2),
  });
  const list = new QuoteList(el, {});
  for (let i = 0; i < 300; i++) list.paint('XAUUSD', { price: 2000 + i, change: 1, precision: 2 }, 'up');
  assert.equal(price.textContent, '2299.00');
  assert.ok(classes.has('flash-up'));
  handlers.animationend({ target: price });
  assert.ok(!classes.has('flash-up'));
  const marketSource = readFileSync(new URL('../public/js/market-browser.js', import.meta.url), 'utf8');
  const MarketBrowser = runInNewContext(`${marketSource.slice(marketSource.indexOf('export class MarketBrowser')).replace('export ', '')}\nMarketBrowser;`, {
    CSS: { escape: (s) => s }, formatNumber: (v) => v.toFixed(2), fixed: (v) => v.toFixed(2),
  });
  const market = Object.assign(Object.create(MarketBrowser.prototype), { inner: el, quotes: new Map(), all: [], view: [{ full: 'XAUUSD', price: 2000, precision: 2 }] });
  for (let i = 0; i < 300; i++) market.onQuote('XAUUSD', { price: 2000 + i, change: 1, precision: 2 });
  assert.equal(price.textContent, '2299.00');
});
