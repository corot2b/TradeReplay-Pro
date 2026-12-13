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
  pointer(chart, 'pointerdown', 2, 360, 190, 'touch');
  pointer(chart, 'pointermove', 2, 420, 120, 'touch');
  pointer(chart, 'pointerup', 2, 420, 120, 'touch');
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
