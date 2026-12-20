import test from 'node:test';
import assert from 'node:assert/strict';

import { smcCompute } from '../public/js/smc.js';
import { calcVolumeProfile, detectVolumeNodes, volumeProfile, vpOf } from '../public/js/volume-profile.js';
import { strokeOf } from '../public/js/stroke.js';
import { cleanStyle } from '../public/js/templates.js';

function makeBar(time, open, high, low, close, volume = 100) {
  return { time, open, high, low, close, volume };
}

test('smcCompute tracks current active day start index and dayRange while keeping prior-day OBs', () => {
  const day1 = Date.UTC(2026, 0, 1, 0, 0, 0) / 1000;
  const day2 = Date.UTC(2026, 0, 2, 0, 0, 0) / 1000;
  const bars = [];
  // Day 1: create swing high/low + bearish candle + strong bullish displacement break -> OB on Day 1
  for (let i = 0; i < 12; i++) {
    const p = 100 + Math.sin(i * 0.6) * 4;
    bars.push(makeBar(day1 + i * 3600, p - 0.5, p + 1.5, p - 1.5, p + 0.5, 200));
  }
  bars.push(makeBar(day1 + 12 * 3600, 102, 102.5, 99.5, 100, 300)); // bearish candle (candidate bullish OB)
  bars.push(makeBar(day1 + 13 * 3600, 100, 112, 99.8, 111.5, 500)); // displacement break above Day 1 swing high
  bars.push(makeBar(day1 + 14 * 3600, 111.5, 113, 110.5, 112, 250));
  // Day 2: current active session day
  bars.push(makeBar(day2 + 0 * 3600, 112, 115, 111, 114, 180));
  bars.push(makeBar(day2 + 1 * 3600, 114, 118, 113, 117, 220));
  bars.push(makeBar(day2 + 2 * 3600, 117, 119, 115, 116, 190));

  const out = smcCompute(bars, { swingLength: 2 });
  assert.equal(out.dayStartIdx, 15, 'dayStartIdx should point to first bar of Day 2');
  assert.equal(out.dayRange.low, 111, 'dayRange.low should come from Day 2 only');
  assert.equal(out.dayRange.high, 119, 'dayRange.high should come from Day 2 only');
  assert.equal(out.dayRange.eq, 115, 'dayRange.eq should be 50% of Day 2 range');
  assert.ok(out.obs.some((z) => z.start < out.dayStartIdx), 'prior-day Order Blocks must be retained');
});

test('detectVolumeNodes finds HVN and LVN in a bimodal profile', () => {
  // Two strong volume peaks separated by a clear low-volume valley
  const vols = [5, 12, 40, 95, 100, 75, 22, 8, 10, 28, 80, 92, 60, 15, 4];
  const bins = vols.map((vol, i) => ({ low: 100 + i, high: 101 + i, price: 100.5 + i, vol }));
  const { hvn, lvn } = detectVolumeNodes(bins, 'vol', 'price');
  assert.ok(hvn.length >= 2, 'should detect at least two high-volume nodes');
  assert.ok(lvn.length >= 1, 'should detect at least one low-volume node');
  const lvnPrice = lvn[0].price;
  assert.ok(lvnPrice >= 106 && lvnPrice <= 110, `expected LVN in valley (106..110), got ${lvnPrice}`);
});

test('calcVolumeProfile handles ranges extending into future and zero-volume feeds', () => {
  const t0 = 1700000000;
  const bars = [];
  for (let i = 0; i < 20; i++) {
    const base = i < 8 ? 100 : i < 12 ? 106 : 112;
    const vol = i < 8 ? 120 : i < 12 ? 10 : 140;
    bars.push(makeBar(t0 + i * 300, base, base + 2, base - 2, base + 0.5, vol));
  }
  // Range extends far past the last candle
  const prof = calcVolumeProfile(bars, t0, t0 + 100 * 300, { rows: 16 });
  assert.ok(prof && prof.hasVolume, 'overlapping range extending past last candle must still compute');
  assert.ok(Array.isArray(prof.hvn) && prof.hvn.length >= 1, 'should include HVN array');
  assert.ok(Array.isArray(prof.lvn), 'should include LVN array');
  assert.equal(prof.barCount, 20);

  // Completely future range returns null cleanly
  const futureProf = calcVolumeProfile(bars, t0 + 50 * 300, t0 + 80 * 300, { rows: 16 });
  assert.equal(futureProf, null);

  // Zero-volume fallback uses time-at-price honestly
  const noVolBars = bars.map((b) => ({ ...b, volume: 0 }));
  const tap = calcVolumeProfile(noVolBars, t0, t0 + 19 * 300, { rows: 16 });
  assert.ok(tap && tap.hasVolume && tap.timeAtPrice === true);

  // volumeProfile also returns hvn/lvn
  const vp = volumeProfile(bars, 0, 50, { bins: 16 });
  assert.ok(vp && Array.isArray(vp.hvn) && Array.isArray(vp.lvn));
});

test('vpOf preserves POC/VAH/VAL/HVN/LVN colors and flags', () => {
  const cfg = vpOf({
    vp: {
      pocColor: '#FF0055',
      vahColor: '#00FFAA',
      valColor: '#3366FF',
      hvn: false,
      hvnColor: '#FFAA00',
      lvn: true,
      lvnColor: '#CC00FF',
    },
  });
  assert.equal(cfg.pocColor, '#FF0055');
  assert.equal(cfg.vahColor, '#00FFAA');
  assert.equal(cfg.valColor, '#3366FF');
  assert.equal(cfg.hvn, false);
  assert.equal(cfg.hvnColor, '#FFAA00');
  assert.equal(cfg.lvn, true);
  assert.equal(cfg.lvnColor, '#CC00FF');

  const fallback = vpOf({ vp: { pocColor: 'not-a-color' } });
  assert.equal(fallback.pocColor, '#E5E7EB');
  assert.equal(fallback.hvn, true);
  assert.equal(fallback.lvn, true);
});

test('strokeOf honors lineWidth and cleanStyle preserves showBorder', () => {
  assert.equal(strokeOf({ type: 'rect', lineWidth: 5 }).width, 5);
  assert.equal(strokeOf({ type: 'rect', width: 3, lineWidth: 5 }).width, 3);
  const styled = cleanStyle({
    color: '#4FA3F7',
    fillColor: '#1E293B',
    lineWidth: 3,
    showBorder: false,
    midline: true,
    midColor: '#F59E0B',
  });
  assert.equal(styled.showBorder, false);
  assert.equal(styled.fillColor, '#1E293B');
  assert.equal(styled.lineWidth, 3);
  assert.equal(styled.midline, true);
  assert.equal(styled.midColor, '#F59E0B');
});
