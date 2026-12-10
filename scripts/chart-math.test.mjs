import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lowerBound, timestamp, validatePoints, logPrice, expPrice, niceStep, mergeOptions } from '../public/js/chart-math.js';

test('time lookup handles gaps, exact timestamps and both boundaries', () => {
  const times = [100, 160, 280, 400];
  assert.deepEqual([90, 100, 170, 400, 500].map((time) => lowerBound(times, time)), [0, 0, 2, 3, 4]);
  assert.equal(timestamp({ year: 2026, month: 12, day: 9 }), Date.UTC(2026, 11, 9) / 1000);
});
test('log price mapping roundtrips positive, zero and negative prices', () => {
  for (const price of [-100, -0.01, 0, 0.01, 4000, 100000]) assert.ok(Math.abs(expPrice(logPrice(price)) - price) < Math.max(1e-9, Math.abs(price) * 1e-10));
});
test('rejects duplicate, unsorted and invalid price input before rendering', () => {
  assert.throws(() => validatePoints([{ time: 10, close: 2 }, { time: 10, close: 3 }]));
  assert.throws(() => validatePoints([{ time: 20 }, { time: 10 }]));
  assert.throws(() => validatePoints([{ time: 10, value: NaN }]));
  assert.doesNotThrow(() => validatePoints([{ time: 10 }, { time: 20, value: 0 }]));
});
test('partial style changes retain unrelated configuration', () => {
  const options = { axis: { visible: true, color: 'red' } };
  mergeOptions(options, { axis: { color: 'blue' } });
  assert.deepEqual(options, { axis: { visible: true, color: 'blue' } });
  assert.equal(niceStep(900, 6), 200);
});
