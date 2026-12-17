import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createChart } from '../public/js/chart-engine.js';

class Element extends EventTarget {
  style = {};
  dataset = {};
  captures = new Set();
  append() {}
  remove() {}
  getBoundingClientRect() { return { left: 0, top: 0 }; }
  getContext() {
    return new Proxy({}, { get: (_, prop) => (prop === 'measureText' ? () => ({ width: 20 }) : () => {}) });
  }
  setPointerCapture(id) { this.captures.add(id); }
  hasPointerCapture(id) { return this.captures.has(id); }
  releasePointerCapture(id) { this.captures.delete(id); }
}

const rafCallbacks = [];
let rafSeq = 0;
function flushFrames() {
  while (rafCallbacks.length) rafCallbacks.shift()(performance.now());
}

globalThis.window = { devicePixelRatio: 1 };
globalThis.document = Object.assign(new EventTarget(), { createElement: () => new Element() });
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
globalThis.requestAnimationFrame = (cb) => { rafCallbacks.push(cb); return ++rafSeq; };
globalThis.cancelAnimationFrame = (id) => { void id; rafCallbacks.length = 0; };
globalThis.matchMedia = () => ({ matches: true });

function setup(t) {
  const chart = createChart(new Element(), {});
  chart.timeScale().setVisibleLogicalRange({ from: 0, to: 100 });
  chart.layout();
  t.after(() => chart.remove());
  return chart;
}

function pointer(chart, type, id, x, y = 100, pointerType = 'touch') {
  const event = Object.assign(new Event(type, { cancelable: true }), {
    pointerId: id, clientX: x, clientY: y, pointerType, button: 0,
  });
  chart.root.dispatchEvent(event);
}

for (const pointerType of ['mouse', 'touch']) {
  test(`${pointerType} pans after drawing taps whose releases are consumed by the drawing layer`, (t) => {
    const chart = setup(t);
    for (let id = 1; id <= 3; id++) {
      chart.applyOptions({ handleScroll: false, handleScale: false });
      pointer(chart, 'pointerdown', id, 100 + id * 50, 100, pointerType);
      // ChartView handles pointerup in capture phase, restores options and stops propagation.
      chart.applyOptions({ handleScroll: true, handleScale: true });
    }
    assert.equal(chart.pointers.size, 0);
    assert.equal(chart.root.captures.size, 0);
    const before = chart.timeScale().getVisibleLogicalRange();
    pointer(chart, 'pointerdown', 4, 200, 100, pointerType);
    pointer(chart, 'pointermove', 4, 300, 100, pointerType);
    const after = chart.timeScale().getVisibleLogicalRange();
    assert.ok(after.from < before.from, 'dragging right must pan the timeline');
    assert.equal(after.to - after.from, before.to - before.from);
    pointer(chart, 'pointerup', 4, 300, 100, pointerType);
    assert.equal(chart.pointers.size, 0);
  });
}

test('two active touches still pinch zoom', (t) => {
  const chart = setup(t);
  pointer(chart, 'pointerdown', 1, 200);
  pointer(chart, 'pointerdown', 2, 400);
  pointer(chart, 'pointermove', 2, 500);
  const range = chart.timeScale().getVisibleLogicalRange();
  assert.ok(range.to - range.from < 100);
  pointer(chart, 'pointerup', 2, 500);
  pointer(chart, 'pointerup', 1, 200);
  assert.equal(chart.pointers.size, 0);
});

test('price-axis scaling still works when scrolling alone is disabled', (t) => {
  const chart = setup(t);
  chart.applyOptions({ handleScroll: false });
  const scale = chart.priceScale('right');
  const span = scale.high - scale.low;
  pointer(chart, 'pointerdown', 1, 790);
  pointer(chart, 'pointermove', 1, 790, 180);
  assert.ok(scale.high - scale.low > span);
  pointer(chart, 'pointercancel', 1, 790, 180);
  assert.equal(chart.pointers.size, 0);
});

test('hover and normal pan keep the crosshair hidden', (t) => {
  const chart = setup(t);
  pointer(chart, 'pointermove', 0, 300, 150, 'mouse');
  flushFrames();
  assert.equal(chart.crosshair, null);
  assert.equal(chart.crosshairActive, false);

  const before = chart.timeScale().getVisibleLogicalRange();
  pointer(chart, 'pointerdown', 1, 200, 150, 'touch');
  pointer(chart, 'pointermove', 1, 280, 150, 'touch');
  flushFrames();
  assert.equal(chart.crosshair, null);
  assert.ok(chart.timeScale().getVisibleLogicalRange().from < before.from);
  pointer(chart, 'pointerup', 1, 280, 150, 'touch');
});

test('long press shows crosshair, drag moves only crosshair, and single tap dismisses to pan', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const chart = setup(t);
  const startRange = chart.timeScale().getVisibleLogicalRange();

  pointer(chart, 'pointerdown', 1, 250, 140, 'touch');
  assert.equal(chart.crosshair, null);
  t.mock.timers.tick(400);
  flushFrames();

  assert.equal(chart.crosshairActive, true);
  assert.deepEqual(chart.crosshair?.point, { x: 250, y: 140 });

  // Moving finger without lifting moves the crosshair only, keeping the chart range fixed.
  pointer(chart, 'pointermove', 1, 360, 190, 'touch');
  flushFrames();
  assert.deepEqual(chart.crosshair?.point, { x: 360, y: 190 });
  assert.deepEqual(chart.timeScale().getVisibleLogicalRange(), startRange);

  // Lifting finger leaves the long-pressed crosshair visible.
  pointer(chart, 'pointerup', 1, 360, 190, 'touch');
  flushFrames();
  assert.equal(chart.crosshairActive, true);
  assert.deepEqual(chart.crosshair?.point, { x: 360, y: 190 });

  // A subsequent drag moves only the crosshair and still does not pan the chart.
  pointer(chart, 'pointerdown', 2, 100, 260, 'touch');
  assert.deepEqual(chart.crosshair?.point, { x: 360, y: 190 }, 'new touch must not relocate the cursor');
  pointer(chart, 'pointermove', 2, 160, 190, 'touch');
  pointer(chart, 'pointerup', 2, 160, 190, 'touch');
  flushFrames();
  assert.equal(chart.crosshairActive, true);
  assert.deepEqual(chart.crosshair?.point, { x: 420, y: 120 });
  assert.deepEqual(chart.timeScale().getVisibleLogicalRange(), startRange);

  // A single tap/click dismisses the crosshair so normal panning resumes.
  pointer(chart, 'pointerdown', 3, 420, 120, 'touch');
  pointer(chart, 'pointerup', 3, 426, 124, 'touch');
  flushFrames();
  assert.equal(chart.crosshairActive, false);
  assert.equal(chart.crosshair, null);

  pointer(chart, 'pointerdown', 4, 200, 150, 'touch');
  pointer(chart, 'pointermove', 4, 300, 150, 'touch');
  flushFrames();
  assert.ok(chart.timeScale().getVisibleLogicalRange().from < startRange.from);
  assert.equal(chart.crosshair, null);
  pointer(chart, 'pointerup', 4, 300, 150, 'touch');
});

test('lifting right after long press keeps crosshair visible until next single click', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const chart = setup(t);

  pointer(chart, 'pointerdown', 1, 300, 160, 'touch');
  t.mock.timers.tick(400);
  pointer(chart, 'pointerup', 1, 303, 162, 'touch');
  flushFrames();
  assert.equal(chart.crosshairActive, true);
  assert.deepEqual(chart.crosshair?.point, { x: 300, y: 160 });

  pointer(chart, 'pointerdown', 2, 303, 162, 'touch');
  pointer(chart, 'pointerup', 2, 303, 162, 'touch');
  flushFrames();
  assert.equal(chart.crosshairActive, false);
  assert.equal(chart.crosshair, null);
});

test('stale touch pointers recover via lostpointercapture and hardware touch counts so 1-finger pan never gets stuck zooming', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const chart = setup(t);

  // Long press to activate crosshair, then simulate a lost pointer release leaving pointer 1 orphaned.
  pointer(chart, 'pointerdown', 1, 250, 140, 'touch');
  t.mock.timers.tick(400);
  flushFrames();
  assert.equal(chart.crosshairActive, true);
  chart.root.dispatchEvent(Object.assign(new Event('lostpointercapture'), { pointerId: 1, pointerType: 'touch', clientX: 250, clientY: 140 }));
  assert.equal(chart.pointers.size, 0);

  // Even if another touch somehow leaks without pointerup, touchend with 0 touches + touchstart(1) recover cleanly.
  pointer(chart, 'pointerdown', 2, 260, 150, 'touch');
  assert.equal(chart.pointers.size, 1);
  // Simulate a subsequent 1-finger tap while ghost pointer 2 is still in chart.pointers:
  pointer(chart, 'pointerdown', 3, 270, 160, 'touch');
  document.dispatchEvent(Object.assign(new Event('touchstart'), { touches: [{ identifier: 3 }] }));
  assert.equal(chart.pointers.size, 1);
  assert.equal(chart.gesture.distance, undefined);
  pointer(chart, 'pointerup', 3, 275, 165, 'touch');
  flushFrames();

  // Crosshair dismisses on single tap and 1-finger pan works instead of zooming in/out.
  assert.equal(chart.crosshairActive, false);
  assert.equal(chart.crosshair, null);
  const before = chart.timeScale().getVisibleLogicalRange();
  pointer(chart, 'pointerdown', 4, 200, 150, 'touch');
  pointer(chart, 'pointermove', 4, 300, 150, 'touch');
  const after = chart.timeScale().getVisibleLogicalRange();
  assert.ok(after.from < before.from);
  assert.equal(after.to - after.from, before.to - before.from);
  pointer(chart, 'pointerup', 4, 300, 150, 'touch');

  // Empty touchend also sweeps any remaining stale touch pointers.
  pointer(chart, 'pointerdown', 5, 220, 150, 'touch');
  document.dispatchEvent(Object.assign(new Event('touchend'), { touches: [] }));
  t.mock.timers.tick(0);
  return Promise.resolve().then(() => {
    assert.equal(chart.pointers.size, 0);
  });
});

test('disabling scroll and scale clears active pointers so chart gestures do not lock up', (t) => {
  const chart = setup(t);
  pointer(chart, 'pointerdown', 1, 200, 150, 'touch');
  assert.equal(chart.pointers.size, 1);
  chart.applyOptions({ handleScroll: false, handleScale: false });
  assert.equal(chart.pointers.size, 0);
  assert.equal(chart.gesture, null);
});

test('drawing crosshair appears on selection and uses relative drags without moving the chart', (t) => {
  const chart = setup(t);
  chart.setDrawingCrosshair(true);
  const start = { ...chart.crosshair.point }, range = chart.timeScale().getVisibleLogicalRange();
  assert.equal(chart.crosshairActive, true);
  pointer(chart, 'pointerdown', 1, 90, 80);
  pointer(chart, 'pointermove', 1, 130, 110);
  pointer(chart, 'pointerup', 1, 130, 110);
  assert.deepEqual(chart.crosshair.point, { x: start.x + 40, y: start.y + 30 });
  pointer(chart, 'pointerdown', 2, 600, 70);
  pointer(chart, 'pointermove', 2, 620, 60);
  pointer(chart, 'pointerup', 2, 620, 60);
  assert.deepEqual(chart.crosshair.point, { x: start.x + 60, y: start.y + 20 });
  pointer(chart, 'pointerdown', 3, 90, 80);
  pointer(chart, 'pointerup', 3, 90, 80);
  assert.equal(chart.crosshairActive, true, 'placement tap keeps the drawing cursor');
  assert.deepEqual(chart.timeScale().getVisibleLogicalRange(), range);
  assert.equal(chart.pointers.size, 0);
  chart.setDrawingCrosshair(false);
  assert.equal(chart.crosshair, null);
});

test('pinch preserves its logical midpoint and price coordinates and continues smoothly after one finger lifts', (t) => {
  const chart = setup(t);
  const scale = chart.priceScale('right');
  scale.low = 90; scale.high = 110; scale.initialized = true;
  const anchor = chart.timeScale().coordinateToLogical(300);
  const priceY = scale.priceToCoordinate(100);
  pointer(chart, 'pointerdown', 1, 200);
  pointer(chart, 'pointerdown', 2, 400);
  pointer(chart, 'pointermove', 2, 500);
  assert.ok(Math.abs(chart.timeScale().coordinateToLogical(350) - anchor) < 1e-10);
  flushFrames();
  assert.equal(scale.priceToCoordinate(100), priceY);
  pointer(chart, 'pointerup', 2, 500);
  const range = chart.timeScale().getVisibleLogicalRange();
  pointer(chart, 'pointermove', 1, 240);
  assert.ok(chart.timeScale().getVisibleLogicalRange().from < range.from);
  assert.equal(chart.timeScale().getVisibleLogicalRange().to - chart.timeScale().getVisibleLogicalRange().from, range.to - range.from);
  pointer(chart, 'pointerup', 1, 240);
});

test('crosshair in right-side whitespace still supplies a date/time', (t) => {
  const chart = setup(t), series = chart.addSeries('candles');
  series.setData([{ time: 1700000000, open: 100, high: 110, low: 90, close: 101 },
    { time: 1700000060, open: 101, high: 110, low: 90, close: 102 }]);
  chart.timeScale().setVisibleLogicalRange({ from: 0, to: 10 });
  chart.layout();
  const param = chart.crosshairParam({ clientX: 400, clientY: 100 });
  assert.ok(param.time > 1700000060);
  assert.ok(Number.isFinite(param.price));
});

test('pinch-out damps near-zero finger collapse and release does not launch horizontal inertia', (t) => {
  const chart = setup(t);
  chart.applyOptions({ timeScale: { minBarSpacing: 0.05 } });
  pointer(chart, 'pointerdown', 1, 150, 150, 'touch');
  pointer(chart, 'pointerdown', 2, 350, 150, 'touch');
  // Pinch inward nearly together (4px): must be damped by >=24px floor rather than 50x explosion
  pointer(chart, 'pointermove', 1, 248, 150, 'touch');
  pointer(chart, 'pointermove', 2, 252, 150, 'touch');
  const pinched = chart.timeScale().getVisibleLogicalRange();
  assert.ok(pinched.to - pinched.from < 900, `expected bounded zoom-out span, got ${pinched.to - pinched.from}`);

  // Simulate Android touchmove firing with touches.length === 1 right before pointerup(2), keeping finger 1
  document.dispatchEvent(Object.assign(new Event('touchmove'), { touches: [{ identifier: 1, clientX: 248, clientY: 150 }] }));
  pointer(chart, 'pointerup', 2, 252, 150, 'touch');
  assert.equal(chart.pointers.size, 1);
  assert.equal(chart.gesture.multi, true);
  pointer(chart, 'pointermove', 1, 258, 150, 'touch');
  pointer(chart, 'pointerup', 1, 258, 150, 'touch');
  assert.equal(chart.motion, null, 'releasing after pinch must not start horizontal momentum fling');
  const after = chart.timeScale().getVisibleLogicalRange();
  assert.deepEqual(after, pinched, 'small post-pinch lift jitter must stay anchored cleanly');
});
