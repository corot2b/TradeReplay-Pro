// Deterministic market concepts for the assistant: everything is computed from real candles.
//
// The SMC indicator already finds pivots, BOS/CHoCH, order blocks, fair value gaps and equal
// highs/lows. This module reuses that exact computation and adds the concepts the assistant
// needs on top: fair-value-gap fill state and consequent encroachment, liquidity sweeps,
// buy-side / sell-side liquidity, breaker and mitigation blocks, premium/discount and SMT
// divergence against a correlated series.
//
// Pure and stateless: no repainting, no future candles. Every concept is confirmed at a bar
// index, and `confirmed` is true only once that bar has closed.

import { smcCompute } from '../smc.js';

const isNum = Number.isFinite;
const idPart = (v) => (isNum(v) ? v.toFixed(6).replace(/\.?0+$/, '') : 'x');

const MAX = {
  fvg: 90, ob: 60, breaker: 30, mitigation: 30, structure: 60,
  sweep: 30, liquidity: 30, smt: 12, zone: 6,
};

function atrOf(bars, i, len = 14) {
  if (i < 1) return bars[i]?.high - bars[i]?.low || 0;
  let sum = 0;
  let count = 0;
  for (let k = Math.max(1, i - len + 1); k <= i; k++) {
    const b = bars[k];
    const pc = bars[k - 1].close;
    sum += Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
    count++;
  }
  return count ? sum / count : 0;
}

/** How far price traded into a zone after it formed. Returns { touched, through, depth }. */
function zoneTrade(bars, zone, from) {
  const top = Math.max(zone.top, zone.bottom);
  const bottom = Math.min(zone.top, zone.bottom);
  let touched = false;
  let through = false;
  let depth = 0;
  for (let i = Math.max(0, from); i < bars.length; i++) {
    const b = bars[i];
    const enters = b.low <= top && b.high >= bottom;
    if (enters) touched = true;
    if (zone.dir > 0) {
      if (b.low <= bottom) through = true;
      if (enters) depth = Math.max(depth, (top - Math.max(b.low, bottom)) / Math.max(top - bottom, 1e-9));
    } else {
      if (b.high >= top) through = true;
      if (enters) depth = Math.max(depth, (Math.min(b.high, top) - bottom) / Math.max(top - bottom, 1e-9));
    }
  }
  return { touched, through, depth: Math.max(0, Math.min(1, depth)) };
}

function makeSwingList(bars, swingLength) {
  const smc = smcCompute(bars, {
    swingLength, showStructure: true, showOrderBlocks: true, showFVG: true, showLiquidity: true, showSwings: true,
  });
  return smc;
}

/** Every confirmed pivot (strict local high/low), including the first one of each kind. */
function pivotsOf(bars, len) {
  const highs = [];
  const lows = [];
  const n = bars.length;
  for (let i = len; i < n - len; i++) {
    let high = true;
    let low = true;
    for (let j = i - len; j <= i + len; j++) {
      if (j === i) continue;
      if (bars[j].high >= bars[i].high) high = false;
      if (bars[j].low <= bars[i].low) low = false;
      if (!high && !low) break;
    }
    if (high) highs.push({ i, price: bars[i].high, kind: 'high' });
    if (low) lows.push({ i, price: bars[i].low, kind: 'low' });
  }
  return { highs, lows };
}

export function computeConcepts(bars, options = {}) {
  const {
    swingLength = 10,
    tzOffset = 0,
    correlated = null,       // { symbol, bars } for SMT divergence
    correlatedName = '',
    maxAgeBars = 900,
  } = options;

  const n = bars?.length || 0;
  const empty = {
    timeframeSec: options.tfSec || null,
    barsAnalyzed: n,
    lastTime: n ? bars[n - 1].time : null,
    lastPrice: n ? bars[n - 1].close : null,
    bias: 'neutral',
    dealingRange: null,
    counts: {},
    lastStructure: null,
    nearest: { above: [], below: [] },
    list: [],
  };
  if (n < 6) return empty;

  const smc = makeSwingList(bars, swingLength);
  const last = n - 1;
  const lastClose = bars[last].close;
  const utc = (t) => (isNum(t) ? t - (tzOffset || 0) : null);
  const oldest = Math.max(0, last - maxAgeBars);

  const list = [];
  const push = (c) => {
    if (!c || c.toIndex < oldest) return;
    list.push(c);
  };

  const srcLabel = options.symbol || 'chart';

  // --- fair value gaps -------------------------------------------------------
  for (const z of smc.fvgs) {
    const confirmIdx = z.start + 2;
    if (confirmIdx > last) continue;
    const trade = zoneTrade(bars, z, confirmIdx + 1);
    const status = trade.through ? 'filled' : trade.touched ? 'partially_filled' : 'unfilled';
    const size = Math.abs(z.top - z.bottom);
    const ce = z.dir > 0 ? z.bottom + size * 0.5 : z.top - size * 0.5;
    const reached = z.dir > 0 ? (bars[last].low <= ce) : (bars[last].high >= ce);
    push({
      id: `fvg:${z.dir > 0 ? 'bull' : 'bear'}:${bars[z.start].time}:${idPart((z.top + z.bottom) / 2)}`,
      kind: 'fvg',
      label: `${z.dir > 0 ? 'Bullish' : 'Bearish'} FVG`,
      dir: z.dir,
      confirmed: confirmIdx < last,
      status,
      fromIndex: z.start,
      toIndex: z.end,
      fromTime: bars[z.start].time,
      toTime: bars[z.end]?.time ?? bars[last].time,
      utcFrom: utc(bars[z.start].time),
      utcTo: utc(bars[z.end]?.time ?? bars[last].time),
      confirmTime: bars[confirmIdx].time,
      top: Math.max(z.top, z.bottom),
      bottom: Math.min(z.top, z.bottom),
      price: (z.top + z.bottom) / 2,
      ce,
      ceReached: reached,
      detail: `${status.replace('_', ' ')}; size ${size.toFixed(Math.max(2, Math.min(6, String(size).length)))}; CE ${ce.toFixed(4)}${reached ? ' (traded into)' : ''}`,
      evidence: [`3-candle imbalance`, `body ${(z.top).toFixed(4)}–${(z.bottom).toFixed(4)}`, `${Math.round(trade.depth * 100)}% traded through`],
      source: srcLabel,
    });
  }

  // --- order blocks: fresh / mitigated / breaker / mitigation -----------------
  for (const z of smc.obs) {
    const confirmIdx = z.start + 1;
    if (confirmIdx > last) continue;
    const trade = zoneTrade(bars, z, confirmIdx + 1);
    const status = trade.through ? 'invalidated' : trade.touched ? 'mitigated' : 'fresh';
    const kind = trade.through ? 'breaker' : trade.touched ? 'mitigation' : 'ob';
    const dir = trade.through ? -z.dir : z.dir;
    const label = trade.through
      ? (z.dir > 0 ? 'Bearish breaker (failed demand)' : 'Bullish breaker (failed supply)')
      : trade.touched
        ? (z.dir > 0 ? 'Mitigated demand block' : 'Mitigated supply block')
        : (z.dir > 0 ? 'Bullish order block' : 'Bearish order block');
    push({
      id: `${kind}:${z.dir > 0 ? 'bull' : 'bear'}:${bars[z.start].time}:${idPart((z.top + z.bottom) / 2)}`,
      kind,
      label,
      dir,
      confirmed: confirmIdx < last,
      status,
      fromIndex: z.start,
      toIndex: z.end,
      fromTime: bars[z.start].time,
      toTime: bars[z.end]?.time ?? bars[last].time,
      utcFrom: utc(bars[z.start].time),
      utcTo: utc(bars[z.end]?.time ?? bars[last].time),
      confirmTime: bars[confirmIdx].time,
      top: Math.max(z.top, z.bottom),
      bottom: Math.min(z.top, z.bottom),
      price: (z.top + z.bottom) / 2,
      detail: `${status}; ${Math.round(trade.depth * 100)}% traded into`,
      evidence: ['last opposing candle before the break', `zone ${(z.top).toFixed(4)}–${(z.bottom).toFixed(4)}`],
      source: srcLabel,
    });
  }

  // --- market structure ------------------------------------------------------
  for (const e of smc.structure) {
    push({
      id: `structure:${e.kind}:${bars[e.from].time}:${bars[e.to].time}:${idPart(e.price)}`,
      kind: 'structure',
      label: `${e.kind} ${e.dir > 0 ? 'up' : 'down'}`,
      dir: e.dir,
      confirmed: e.to < last,
      status: e.to < last ? 'confirmed' : 'forming',
      fromIndex: e.from,
      toIndex: e.to,
      fromTime: bars[e.from].time,
      toTime: bars[e.to].time,
      utcFrom: utc(bars[e.from].time),
      utcTo: utc(bars[e.to].time),
      confirmTime: bars[e.to].time,
      price: e.price,
      top: e.price,
      bottom: e.price,
      detail: `close ${e.dir > 0 ? 'above' : 'below'} swing at ${e.price.toFixed(4)}`,
      evidence: [`swing at bar ${e.from}`, `break bar ${e.to}`],
      source: srcLabel,
    });
  }

  // --- swings (as labels only, structure carries the lines) -------------------
  const lastStructure = smc.structure.length ? smc.structure[smc.structure.length - 1] : null;

  // --- equal highs / lows + liquid pools -------------------------------------
  for (const q of smc.liq) {
    push({
      id: `liquidity:${q.kind}:${bars[q.i1].time}:${bars[q.i2].time}:${idPart(q.price)}`,
      kind: q.kind === 'EQH' ? 'eqh' : 'eql',
      label: q.kind === 'EQH' ? 'Equal highs (buy-side liquidity)' : 'Equal lows (sell-side liquidity)',
      dir: q.kind === 'EQH' ? -1 : 1,
      confirmed: q.i2 <= last,
      status: 'untapped',
      fromIndex: q.i1,
      toIndex: q.i2,
      fromTime: bars[q.i1].time,
      toTime: bars[q.i2].time,
      utcFrom: utc(bars[q.i1].time),
      utcTo: utc(bars[q.i2].time),
      confirmTime: bars[q.i2].time,
      price: q.price,
      top: q.price,
      bottom: q.price,
      detail: q.kind === 'EQH' ? 'Resting buy-side liquidity above' : 'Resting sell-side liquidity below',
      evidence: [`two swing ${q.kind === 'EQH' ? 'highs' : 'lows'} at the same level`],
      source: srcLabel,
    });
  }

  // --- liquidity sweeps: wick beyond a swing, close back inside --------------
  const sweepLookahead = Math.max(12, Math.min(80, swingLength * 3));
  const pivots = pivotsOf(bars, swingLength);
  const swingHighs = pivots.highs;
  const swingLows = pivots.lows;
  const addSweep = (s, i, side) => {
    const b = bars[i];
    push({
      id: `sweep:${side}:${bars[s.i].time}:${b.time}:${idPart(s.price)}`,
      kind: 'sweep',
      label: side === 'bsl' ? 'Buy-side liquidity sweep' : 'Sell-side liquidity sweep',
      dir: side === 'bsl' ? -1 : 1,
      confirmed: i < last,
      status: i < last ? 'confirmed' : 'forming',
      fromIndex: s.i,
      toIndex: i,
      fromTime: bars[s.i].time,
      toTime: b.time,
      utcFrom: utc(bars[s.i].time),
      utcTo: utc(b.time),
      confirmTime: b.time,
      price: s.price,
      top: side === 'bsl' ? b.high : s.price,
      bottom: side === 'bsl' ? s.price : b.low,
      detail: `wick ${side === 'bsl' ? 'above' : 'below'} ${s.price.toFixed(4)}, closed back inside`,
      evidence: [`swing at bar ${s.i}`, `sweep bar ${i}`, `close ${b.close.toFixed(4)}`],
      source: srcLabel,
    });
  };
  for (const s of swingHighs.slice(-20)) {
    for (let i = s.i + swingLength; i <= Math.min(last, s.i + swingLength + sweepLookahead); i++) {
      if (bars[i].high > s.price && bars[i].close < s.price) { addSweep(s, i, 'bsl'); break; }
    }
  }
  for (const s of swingLows.slice(-20)) {
    for (let i = s.i + swingLength; i <= Math.min(last, s.i + swingLength + sweepLookahead); i++) {
      if (bars[i].low < s.price && bars[i].close > s.price) { addSweep(s, i, 'ssl'); break; }
    }
  }

  // --- unswept swing levels as BSL / SSL -------------------------------------
  const unsweptHighs = swingHighs.filter((s) => !smc.structure.some((e) => e.from === s.i && e.dir > 0)).slice(-6);
  const unsweptLows = swingLows.filter((s) => !smc.structure.some((e) => e.from === s.i && e.dir < 0)).slice(-6);
  for (const s of unsweptHighs) {
    if (s.price <= lastClose) continue;
    push({
      id: `bsl:${bars[s.i].time}:${idPart(s.price)}`,
      kind: 'bsl', label: 'Buy-side liquidity', dir: -1, confirmed: true, status: 'resting',
      fromIndex: s.i, toIndex: last, fromTime: bars[s.i].time, toTime: bars[last].time,
      utcFrom: utc(bars[s.i].time), utcTo: utc(bars[last].time), confirmTime: bars[s.i + swingLength]?.time ?? null,
      price: s.price, top: s.price, bottom: s.price,
      detail: `Swing high ${s.price.toFixed(4)} not yet swept`,
      evidence: ['untapped swing high'], source: srcLabel,
    });
  }
  for (const s of unsweptLows) {
    if (s.price >= lastClose) continue;
    push({
      id: `ssl:${bars[s.i].time}:${idPart(s.price)}`,
      kind: 'ssl', label: 'Sell-side liquidity', dir: 1, confirmed: true, status: 'resting',
      fromIndex: s.i, toIndex: last, fromTime: bars[s.i].time, toTime: bars[last].time,
      utcFrom: utc(bars[s.i].time), utcTo: utc(bars[last].time), confirmTime: bars[s.i + swingLength]?.time ?? null,
      price: s.price, top: s.price, bottom: s.price,
      detail: `Swing low ${s.price.toFixed(4)} not yet swept`,
      evidence: ['untapped swing low'], source: srcLabel,
    });
  }

  // --- premium / discount dealing range -------------------------------------
  const recentHighs = swingHighs.filter((s) => s.i >= oldest);
  const recentLows = swingLows.filter((s) => s.i >= oldest);
  let dealingRange = null;
  if (recentHighs.length && recentLows.length) {
    const hi = recentHighs[recentHighs.length - 1];
    const lo = recentLows[recentLows.length - 1];
    if (hi.price > lo.price) {
      const eq = (hi.price + lo.price) / 2;
      const from = Math.min(hi.i, lo.i);
      const where = lastClose > eq ? 'premium' : lastClose < eq ? 'discount' : 'equilibrium';
      dealingRange = {
        high: hi.price, low: lo.price, eq, fromIndex: from, toIndex: last,
        fromTime: bars[from].time, toTime: bars[last].time,
        utcFrom: utc(bars[from].time), utcTo: utc(bars[last].time),
        current: where,
      };
      push({
        id: `zone:premium:${bars[from].time}:${idPart(eq)}`,
        kind: 'premium', label: 'Premium zone', dir: -1, confirmed: true, status: 'active',
        fromIndex: from, toIndex: last, fromTime: bars[from].time, toTime: bars[last].time,
        utcFrom: utc(bars[from].time), utcTo: utc(bars[last].time), confirmTime: bars[Math.max(hi.i, lo.i)].time,
        top: hi.price, bottom: eq, price: eq,
        detail: `Upper half of ${lo.price.toFixed(4)}–${hi.price.toFixed(4)}; equilibrium ${eq.toFixed(4)}`,
        evidence: ['last confirmed swing high and low'], source: srcLabel,
      });
      push({
        id: `zone:discount:${bars[from].time}:${idPart(eq)}`,
        kind: 'discount', label: 'Discount zone', dir: 1, confirmed: true, status: 'active',
        fromIndex: from, toIndex: last, fromTime: bars[from].time, toTime: bars[last].time,
        utcFrom: utc(bars[from].time), utcTo: utc(bars[last].time), confirmTime: bars[Math.max(hi.i, lo.i)].time,
        top: eq, bottom: lo.price, price: eq,
        detail: `Lower half of ${lo.price.toFixed(4)}–${hi.price.toFixed(4)}; equilibrium ${eq.toFixed(4)}`,
        evidence: ['last confirmed swing high and low'], source: srcLabel,
      });
    }
  }

  // --- SMT divergence against a correlated instrument -----------------------
  if (correlated?.bars?.length >= 10) {
    const cb = correlated.bars;
    const corrPivots = pivotsOf(cb, swingLength);
    const tfSec = options.tfSec || (n > 1 ? Math.abs(bars[1].time - bars[0].time) : 60);
    const corrHighs = corrPivots.highs;
    const corrLows = corrPivots.lows;
    const findCorr = (list, t) => list.find((s) => Math.abs(cb[s.i].time - t) <= tfSec * 3);

    const highPairs = [];
    for (let i = 1; i < swingHighs.length; i++) highPairs.push([swingHighs[i - 1], swingHighs[i]]);
    const lowPairs = [];
    for (let i = 1; i < swingLows.length; i++) lowPairs.push([swingLows[i - 1], swingLows[i]]);

    for (const [p1, p2] of highPairs.slice(-6)) {
      if (!(p2.price > p1.price)) continue;
      const c1 = findCorr(corrHighs, bars[p1.i].time);
      const c2 = findCorr(corrHighs, bars[p2.i].time);
      if (!c1 || !c2 || !(c2.price < c1.price)) continue;
      push({
        id: `smt:bear:${bars[p2.i].time}:${idPart(p2.price)}`,
        kind: 'smt', label: 'Bearish SMT divergence', dir: -1, confirmed: true, status: 'confirmed',
        fromIndex: p2.i, toIndex: last, fromTime: bars[p2.i].time, toTime: bars[last].time,
        utcFrom: utc(bars[p2.i].time), utcTo: utc(bars[last].time), confirmTime: bars[p2.i + swingLength]?.time ?? bars[p2.i].time,
        price: p2.price, top: p2.price, bottom: p2.price,
        detail: `${options.symbol || 'Chart'} made a higher high (${p1.price.toFixed(4)} → ${p2.price.toFixed(4)}) while ${correlatedName || correlated.symbol || 'correlated'} made a lower high (${c1.price.toFixed(4)} → ${c2.price.toFixed(4)}).`,
        evidence: [`primary swing ${p1.i} → ${p2.i}`, `correlated swing ${c1.i} → ${c2.i}`],
        source: srcLabel,
      });
    }
    for (const [p1, p2] of lowPairs.slice(-6)) {
      if (!(p2.price < p1.price)) continue;
      const c1 = findCorr(corrLows, bars[p1.i].time);
      const c2 = findCorr(corrLows, bars[p2.i].time);
      if (!c1 || !c2 || !(c2.price > c1.price)) continue;
      push({
        id: `smt:bull:${bars[p2.i].time}:${idPart(p2.price)}`,
        kind: 'smt', label: 'Bullish SMT divergence', dir: 1, confirmed: true, status: 'confirmed',
        fromIndex: p2.i, toIndex: last, fromTime: bars[p2.i].time, toTime: bars[last].time,
        utcFrom: utc(bars[p2.i].time), utcTo: utc(bars[last].time), confirmTime: bars[p2.i + swingLength]?.time ?? bars[p2.i].time,
        price: p2.price, top: p2.price, bottom: p2.price,
        detail: `${options.symbol || 'Chart'} made a lower low (${p1.price.toFixed(4)} → ${p2.price.toFixed(4)}) while ${correlatedName || correlated.symbol || 'correlated'} made a higher low (${c1.price.toFixed(4)} → ${c2.price.toFixed(4)}).`,
        evidence: [`primary swing ${p1.i} → ${p2.i}`, `correlated swing ${c1.i} → ${c2.i}`],
        source: srcLabel,
      });
    }
  }

  // --- summary ---------------------------------------------------------------
  // Keep the newest N of each capped kind (chronological input => drop the oldest).
  const kept = [];
  const byKind = new Map();
  for (const c of list) {
    if (!byKind.has(c.kind)) byKind.set(c.kind, []);
    byKind.get(c.kind).push(c);
  }
  for (const [kind, arr] of byKind) {
    const cap = MAX[kind];
    if (!cap || arr.length <= cap) { kept.push(...arr); continue; }
    kept.push(...arr.slice(arr.length - cap));
  }

  const counts = {};
  for (const c of kept) counts[c.kind] = (counts[c.kind] || 0) + 1;

  const levelsAbove = kept
    .filter((c) => isNum(c.price) && c.price > lastClose && ['bsl', 'eqh', 'ob', 'fvg', 'breaker', 'premium'].includes(c.kind))
    .sort((a, b) => a.price - b.price).slice(0, 5)
    .map((c) => ({ kind: c.kind, label: c.label, price: c.price, time: c.utcFrom }));
  const levelsBelow = kept
    .filter((c) => isNum(c.price) && c.price < lastClose && ['ssl', 'eql', 'ob', 'fvg', 'breaker', 'discount'].includes(c.kind))
    .sort((a, b) => b.price - a.price).slice(0, 5)
    .map((c) => ({ kind: c.kind, label: c.label, price: c.price, time: c.utcFrom }));

  let bias = 'neutral';
  if (lastStructure) bias = lastStructure.dir > 0 ? 'bullish' : 'bearish';
  const lastSweep = [...kept].reverse().find((c) => c.kind === 'sweep');
  if (lastSweep && lastSweep.toIndex > (lastStructure?.to ?? -1)) bias = lastSweep.dir > 0 ? 'bullish' : 'bearish';

  return {
    timeframeSec: options.tfSec || null,
    barsAnalyzed: n,
    lastTime: utc(bars[last].time),
    lastPrice: lastClose,
    bias,
    dealingRange,
    lastStructure: lastStructure ? {
      kind: lastStructure.kind, dir: lastStructure.dir, price: lastStructure.price,
      time: utc(bars[lastStructure.to].time), fromTime: utc(bars[lastStructure.from].time),
    } : null,
    counts,
    nearest: { above: levelsAbove, below: levelsBelow },
    list: kept.sort((a, b) => (a.toIndex - b.toIndex) || (a.fromIndex - b.fromIndex)),
  };
}

/** A compact summary for the model: counts + the newest concepts, no rendering data. */
export function conceptSummary(concepts, limit = 24) {
  if (!concepts) return null;
  const recent = [...concepts.list]
    .filter((c) => ['fvg', 'ob', 'breaker', 'mitigation', 'structure', 'sweep', 'smt', 'eqh', 'eql'].includes(c.kind))
    .sort((a, b) => (b.toIndex - a.toIndex))
    .slice(0, limit)
    .map((c) => ({
      kind: c.kind,
      label: c.label,
      dir: c.dir,
      status: c.status,
      price: c.price,
      top: c.top,
      bottom: c.bottom,
      time: c.utcTo ?? c.utcFrom,
      confirmed: c.confirmed,
      detail: c.detail,
    }));
  return {
    bias: concepts.bias,
    counts: concepts.counts,
    lastPrice: concepts.lastPrice,
    dealingRange: concepts.dealingRange,
    nearest: concepts.nearest,
    recent,
  };
}
