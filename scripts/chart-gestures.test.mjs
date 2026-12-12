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
  setPointerCapture(id) { this.captures.add(id); }
  hasPointerCapture(id) { return this.captures.has(id); }
  releasePointerCapture(id) { this.captures.delete(id); }
}

globalThis.document = Object.assign(new EventTarget(), { createElement: () => new Element() });
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};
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
