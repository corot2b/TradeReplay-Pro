import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clampProgress,
  computeLoaderDelay,
  shouldSkipLoader,
  DEFAULT_MIN_DISPLAY_MS,
} from '../public/js/loader.js';

test('clampProgress bounds values cleanly between 0 and 1', () => {
  assert.equal(clampProgress(-0.5), 0);
  assert.equal(clampProgress(0), 0);
  assert.equal(clampProgress(0.45), 0.45);
  assert.equal(clampProgress(1.8), 1);
  assert.equal(clampProgress(Number.NaN), 0);
  assert.equal(clampProgress('bad'), 0);
});

test('shouldSkipLoader honors autostart=1 and reduced motion preference', () => {
  assert.equal(shouldSkipLoader({ search: '', reducedMotion: false }), false);
  assert.equal(shouldSkipLoader({ search: '?popout=1', reducedMotion: false }), false);
  assert.equal(shouldSkipLoader({ search: '?autostart=1', reducedMotion: false }), true);
  assert.equal(shouldSkipLoader({ search: '?foo=bar&autostart=1', reducedMotion: false }), true);
  assert.equal(shouldSkipLoader({ search: '', reducedMotion: true }), true);
});

test('computeLoaderDelay returns poised remaining hold time and skips cleanly', () => {
  assert.equal(computeLoaderDelay({ elapsedMs: 200, minDisplayMs: 950, skip: false }), 750);
  assert.equal(computeLoaderDelay({ elapsedMs: 1200, minDisplayMs: 950, skip: false }), 0);
  assert.equal(computeLoaderDelay({ elapsedMs: 10, minDisplayMs: DEFAULT_MIN_DISPLAY_MS, skip: true }), 0);
  assert.equal(computeLoaderDelay({ elapsedMs: -50, minDisplayMs: 500, skip: false }), 500);
});
