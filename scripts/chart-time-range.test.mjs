import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captureVisibleUtcRange, restoreVisibleUtcRange } from '../public/js/chart-time-range.js';

/** A linear time scale, like a chart with evenly spaced bars. */
function scale(start, step) {
  let range = { from: 0, to: 100 };
  return {
    setVisibleLogicalRange(r) { range = { ...r }; },
    getVisibleLogicalRange() { return { ...range }; },
    logicalToTime(logical) { return start + logical * step; },
    timeToLogical(time) { return (time - start) / step; },
    get range() { return range; },
  };
}

test('capture converts chart times to UTC instants', () => {
  const shift = 19800; // an intraday Exness chart in UTC+5:30
  const chart = scale(1700000000 + shift, 900);
  chart.setVisibleLogicalRange({ from: 10, to: 20 });
  assert.deepEqual(captureVisibleUtcRange(chart, (t) => t - shift), {
    from: 1700000000 + 10 * 900,
    to: 1700000000 + 20 * 900,
  });
});

test('restore keeps the same UTC window across timeframe and timezone offset', () => {
  const shift = 19800;
  const source = scale(1700000000 + shift, 900);
  source.setVisibleLogicalRange({ from: 10, to: 20 });
  const utc = captureVisibleUtcRange(source, (t) => t - shift);

  const target = scale(1700000000, 3600); // hourly bars, exchange time (no shift)
  assert.equal(restoreVisibleUtcRange(target, utc, 0), true);
  assert.deepEqual(target.range, { from: 10 / 4, to: 20 / 4 });
});

test('restore applies the target chart offset when going back to an intraday chart', () => {
  const utc = { from: 1700009000, to: 1700018000 };
  const target = scale(1700000000 + 19800, 900);
  assert.equal(restoreVisibleUtcRange(target, utc, 19800), true);
  assert.deepEqual(target.range, { from: 10, to: 20 });
});

test('capture and restore reject unusable ranges', () => {
  assert.equal(captureVisibleUtcRange(null, (t) => t), null);
  const chart = scale(0, 60);
  chart.getVisibleLogicalRange = () => ({ from: 5, to: 5 });
  assert.equal(captureVisibleUtcRange(chart, (t) => t), null);
  assert.equal(restoreVisibleUtcRange(chart, null), false);
  assert.equal(restoreVisibleUtcRange(chart, { from: 10, to: 10 }), false);
  assert.equal(restoreVisibleUtcRange(chart, { from: 10, to: 20 }, 0), true);
});
