// Volume Profile calculations and canvas rendering for FRVP, FVPR, Anchored VP,
// Periodic VP, Session VP, and Visible Range VP (VRVP).
// Uses actual OHLCV bar data from the chart's datafeed; never fabricates volume.

/**
 * Calculate volume profile distribution across price bins for a set of bars.
 * @param {Array} bars - OHLCV bars [{ time, open, high, low, close, volume }]
 * @param {number|null} startTime - inclusive start timestamp (null = from first bar)
 * @param {number|null} endTime - inclusive end timestamp (null = to last bar)
 * @param {object} opts - { rows: 24, valueAreaPct: 70 }
 */
/**
 * Detect High Volume Nodes (HVN) and Low Volume Nodes (LVN) from price bins.
 * Uses a 3-bin smoothing kernel [0.25, 0.5, 0.25] to avoid single-bin noise,
 * returning up to 3 strongest HVNs and 3 deepest LVNs inside the populated range.
 */
export function detectVolumeNodes(bins, volKey = 'vol', midKey = 'price') {
  const n = Array.isArray(bins) ? bins.length : 0;
  if (n < 3) return { hvn: [], lvn: [] };
  const raw = bins.map((b) => Math.max(0, Number(b?.[volKey]) || 0));
  let first = -1, last = -1;
  for (let i = 0; i < n; i++) {
    if (raw[i] > 0) {
      if (first === -1) first = i;
      last = i;
    }
  }
  if (first === -1 || last - first < 2) return { hvn: [], lvn: [] };

  const sm = new Array(n).fill(0);
  let maxS = 0, sum = 0, cnt = 0;
  for (let i = first; i <= last; i++) {
    const l = i > first ? raw[i - 1] : raw[i];
    const c = raw[i];
    const r = i < last ? raw[i + 1] : raw[i];
    sm[i] = l * 0.25 + c * 0.5 + r * 0.25;
    if (sm[i] > maxS) maxS = sm[i];
    sum += sm[i];
    cnt++;
  }
  if (!(maxS > 0) || cnt < 3) return { hvn: [], lvn: [] };
  const mean = sum / cnt;

  const hvns = [];
  const lvns = [];
  for (let i = first + 1; i < last; i++) {
    const prev = sm[i - 1], cur = sm[i], next = sm[i + 1];
    const isPeak = cur >= prev && cur >= next && (cur > prev || cur > next);
    const isValley = cur <= prev && cur <= next && (cur < prev || cur < next);
    const b = bins[i];
    const price = Number.isFinite(b[midKey]) ? b[midKey] : (b.low + b.high) / 2;
    if (isPeak && cur >= Math.max(mean * 1.12, maxS * 0.52)) {
      hvns.push({ idx: i, price, low: b.low, high: b.high, vol: raw[i], score: cur });
    } else if (isValley && cur <= Math.min(mean * 0.9, maxS * 0.48)) {
      lvns.push({ idx: i, price, low: b.low, high: b.high, vol: raw[i], score: cur });
    }
  }

  // Fallback if distribution is unimodal/smooth: pick strongest non-POC peak or quietest interior bin
  if (!hvns.length) {
    let best = -1;
    for (let i = first; i <= last; i++) {
      if (best === -1 || sm[i] > sm[best]) best = i;
    }
    if (best >= 0) {
      const b = bins[best];
      hvns.push({ idx: best, price: Number.isFinite(b[midKey]) ? b[midKey] : (b.low + b.high) / 2, low: b.low, high: b.high, vol: raw[best], score: sm[best] });
    }
  }
  if (!lvns.length && last - first >= 4) {
    let lowIdx = -1;
    for (let i = first + 1; i < last; i++) {
      if (sm[i] <= mean * 0.9 && (lowIdx === -1 || sm[i] < sm[lowIdx])) lowIdx = i;
    }
    if (lowIdx >= 0) {
      const b = bins[lowIdx];
      lvns.push({ idx: lowIdx, price: Number.isFinite(b[midKey]) ? b[midKey] : (b.low + b.high) / 2, low: b.low, high: b.high, vol: raw[lowIdx], score: sm[lowIdx] });
    }
  }

  const spread = (arr, limit) => {
    const out = [];
    for (const item of arr) {
      if (out.some((o) => Math.abs(o.idx - item.idx) <= 1)) continue;
      out.push({ price: item.price, low: item.low, high: item.high, vol: item.vol });
      if (out.length >= limit) break;
    }
    return out;
  };

  hvns.sort((a, b) => b.score - a.score);
  lvns.sort((a, b) => a.score - b.score);
  return { hvn: spread(hvns, 3), lvn: spread(lvns, 3) };
}

export function calcVolumeProfile(bars, startTime, endTime, opts = {}) {
  if (!bars || !bars.length) return null;
  const rows = Math.max(8, Math.min(200, opts.rows || 24));
  const vaPct = Math.max(10, Math.min(99, opts.valueAreaPct || 70)) / 100;

  let slice = bars.filter((b) => {
    if (startTime != null && b.time < startTime) return false;
    if (endTime != null && b.time > endTime) return false;
    return true;
  });
  if (opts.session && opts.session !== 'all') {
    const win = opts.session === 'asia' ? [0, 8] : opts.session === 'london' ? [7, 16] : opts.session === 'ny' ? [13, 21] : null;
    if (win) {
      const [h0, h1] = win;
      slice = slice.filter((b) => {
        const t = Number.isFinite(b.utcTime) ? b.utcTime : b.time;
        const h = new Date(t * 1000).getUTCHours();
        return h >= h0 && h < h1;
      });
    }
  }
  const maxC = Number(opts.maxCandles) || 0;
  if (maxC > 0 && slice.length > maxC) slice = slice.slice(-Math.floor(maxC));
  if (!slice.length) return null;

  let minLow = Infinity;
  let maxHigh = -Infinity;
  let anyVolume = false;
  for (const b of slice) {
    if (!Number.isFinite(b.low) || !Number.isFinite(b.high)) continue;
    if (b.low < minLow) minLow = b.low;
    if (b.high > maxHigh) maxHigh = b.high;
    if (Number.isFinite(b.volume) && b.volume > 0) anyVolume = true;
  }

  if (!Number.isFinite(minLow) || !Number.isFinite(maxHigh)) return null;
  if (maxHigh <= minLow) {
    const pad = Math.max(Math.abs(minLow) * 1e-4, 0.01);
    minLow -= pad;
    maxHigh += pad;
  }

  const step = (maxHigh - minLow) / rows;
  const bins = Array.from({ length: rows }, (_, i) => ({
    low: minLow + i * step,
    high: minLow + (i + 1) * step,
    mid: minLow + (i + 0.5) * step,
    up: 0,
    down: 0,
    total: 0,
  }));

  let totalVolume = 0;
  for (const b of slice) {
    if (!Number.isFinite(b.low) || !Number.isFinite(b.high)) continue;
    const vol = anyVolume ? (Number.isFinite(b.volume) && b.volume > 0 ? b.volume : 0) : 1;
    if (vol <= 0) continue;
    totalVolume += vol;
    const isUp = b.close >= b.open;
    const i0 = Math.max(0, Math.min(rows - 1, Math.floor((b.low - minLow) / step)));
    const i1 = Math.max(0, Math.min(rows - 1, Math.floor((b.high - minLow) / step)));
    const span = i1 - i0 + 1;
    const perBin = vol / span;
    for (let i = i0; i <= i1; i++) {
      if (isUp) bins[i].up += perBin;
      else bins[i].down += perBin;
      bins[i].total += perBin;
    }
  }

  let pocIdx = 0;
  let maxBinVol = 0;
  for (let i = 0; i < rows; i++) {
    if (bins[i].total > maxBinVol) {
      maxBinVol = bins[i].total;
      pocIdx = i;
    }
  }

  // Value Area: expand outward from POC until vaPct of totalVolume is covered
  let vaVol = bins[pocIdx].total;
  let loIdx = pocIdx;
  let hiIdx = pocIdx;
  const targetVol = totalVolume * vaPct;
  while (vaVol < targetVol && (loIdx > 0 || hiIdx < rows - 1)) {
    const upVol = hiIdx < rows - 1 ? bins[hiIdx + 1].total : -1;
    const dnVol = loIdx > 0 ? bins[loIdx - 1].total : -1;
    if (upVol >= dnVol && hiIdx < rows - 1) {
      hiIdx++;
      vaVol += bins[hiIdx].total;
    } else if (loIdx > 0) {
      loIdx--;
      vaVol += bins[loIdx].total;
    } else {
      break;
    }
  }

  const { hvn, lvn } = detectVolumeNodes(bins, 'total', 'mid');

  return {
    bins,
    minLow,
    maxHigh,
    totalVolume,
    hasVolume: totalVolume > 0,
    timeAtPrice: !anyVolume,
    maxBinVol,
    poc: bins[pocIdx].mid,
    vah: bins[hiIdx].high,
    val: bins[loIdx].low,
    hvn,
    lvn,
    barCount: slice.length,
    startTime: slice[0].time,
    endTime: slice[slice.length - 1].time,
  };
}

/**
 * Draw a volume profile on the chart canvas.
 */
export function drawVolumeProfile(ctx, size, d, bars, xOf, yOf, rgba) {
  const isVrvp = d.type === 'vrvp';
  const isAnchored = d.type === 'anchoredVp';
  const isSession = d.type === 'sessionVp' || d.type === 'sessionVpHd' || d.type === 'periodicVp';

  let t1 = null;
  let t2 = null;
  if (isVrvp) {
    // Visible range: bars whose x coordinate falls within [0, size.width]
    const vis = bars.filter((b) => {
      const x = xOf(b.time);
      return x != null && x >= 0 && x <= size.width;
    });
    if (vis.length) {
      t1 = vis[0].time;
      t2 = vis[vis.length - 1].time;
    }
  } else if (isAnchored) {
    t1 = d.p1?.time ?? null;
    t2 = d.p2?.time ?? null;
  } else if (isSession) {
    // Last N bars representing a session/period
    const count = d.type === 'periodicVp' ? 48 : 24;
    const anchorIdx = d.p1?.time ? bars.findIndex((b) => b.time >= d.p1.time) : Math.max(0, bars.length - count);
    const startIdx = Math.max(0, anchorIdx >= 0 ? anchorIdx : bars.length - count);
    const endIdx = Math.min(bars.length - 1, startIdx + count);
    if (bars[startIdx]) t1 = bars[startIdx].time;
    if (bars[endIdx]) t2 = bars[endIdx].time;
  } else {
    // FRVP / FVPR: fixed range between p1.time and p2.time
    if (d.p1 && d.p2) {
      t1 = Math.min(d.p1.time, d.p2.time);
      t2 = Math.max(d.p1.time, d.p2.time);
    }
  }

  const cfg = vpOf(d);
  if (!cfg.showProfile) return;

  const prof = calcVolumeProfile(bars, t1, t2, {
    rows: cfg.rowMode === 'rows' ? cfg.rows : (d.vpRows || 24),
    valueAreaPct: cfg.vaPercent || d.vpVaPct || 70,
    session: cfg.session,
    maxCandles: cfg.maxCandles,
  });

  const x1 = t1 != null ? xOf(t1) : 0;
  const x2 = t2 != null ? xOf(t2) : size.width;
  const leftX = isVrvp ? size.width - 140 : Math.min(x1 ?? 0, x2 ?? size.width);
  const rightX = isVrvp ? size.width : Math.max(x1 ?? 0, x2 ?? size.width);
  const rawSpan = Math.max(40, rightX - leftX || 120);
  const boxW = isVrvp ? Math.max(40, Math.min(180, rawSpan)) : Math.max(24, rawSpan * (cfg.width / 100));
  const alignRight = cfg.placement === 'right';
  const baseX = alignRight ? rightX : leftX;

  ctx.save();
  if (cfg.showBg) {
    const yTop = d.p1 ? yOf(d.p1.price) : 0;
    const yBot = d.p2 ? yOf(d.p2.price) : size.height;
    if (yTop != null && yBot != null) {
      ctx.fillStyle = rgba(cfg.bgColor || cfg.box, 0.1);
      ctx.fillRect(leftX, Math.min(yTop, yBot), rawSpan, Math.abs(yBot - yTop));
    }
  }
  const setBounds = (b) => {
    try {
      Object.defineProperty(d, '_vpBounds', { value: b, writable: true, configurable: true, enumerable: false });
    } catch { /* frozen object */ }
  };

  if (!prof || !prof.hasVolume) {
    // Draw draggable bounding box even when range sits in future blank space beyond the last candle.
    const yA = d.p1 ? yOf(d.p1.price) : null;
    const yB = d.p2 ? yOf(d.p2.price) : null;
    const yTopRaw = yA ?? 40;
    const yBotRaw = yB ?? (yA != null ? yA + 120 : size.height - 40);
    const boxTop = Math.min(yTopRaw, yBotRaw);
    const boxH = Math.max(60, Math.abs(yBotRaw - yTopRaw));
    if (d.showBorder !== false || cfg.histBox) {
      ctx.strokeStyle = rgba(cfg.histBox ? cfg.histBoxColor : (d.color || '#4FA3F7'), 0.65);
      ctx.setLineDash([4, 4]);
      ctx.strokeRect(leftX, boxTop, rawSpan, boxH);
      ctx.setLineDash([]);
    }
    ctx.fillStyle = d.color || '#4FA3F7';
    ctx.font = '11px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(bars?.length ? 'No candles in range' : 'No volume data in feed', leftX + 6, boxTop + 8);
    setBounds({ left: leftX, right: rightX, top: boxTop, bottom: boxTop + boxH, lineEnd: rightX, levelPrices: [] });
    ctx.restore();
    return;
  }

  const opacity = d.opacity ?? 0.68;
  const upColor = cfg.up || d.upColor || '#26C6DA';
  const downColor = cfg.down || d.downColor || '#E91E63';
  const vaUpColor = cfg.vaUp || upColor;
  const vaDownColor = cfg.vaDown || downColor;
  const extendLines = d.extendRight !== false;
  const showBoxBorder = d._selected || (d.showBorder !== false && cfg.histBox);

  const yHiBox = yOf(prof.maxHigh);
  const yLoBox = yOf(prof.minLow);
  const boxTop = yHiBox != null && yLoBox != null ? Math.min(yHiBox, yLoBox) : 0;
  const boxBot = yHiBox != null && yLoBox != null ? Math.max(yHiBox, yLoBox) : size.height;

  if (showBoxBorder && yHiBox != null && yLoBox != null) {
    ctx.strokeStyle = d._selected ? '#2962FF' : rgba(cfg.histBoxColor || cfg.box, 0.78);
    ctx.lineWidth = d._selected ? 1.5 : 1;
    ctx.strokeRect(leftX, boxTop, rawSpan, Math.max(1, boxBot - boxTop));
  }

  // Draw histogram bars
  for (const bin of prof.bins) {
    const yHi = yOf(bin.high);
    const yLo = yOf(bin.low);
    if (yHi == null || yLo == null) continue;
    const h = Math.max(1, Math.abs(yLo - yHi) - 1);
    const y = Math.min(yHi, yLo);
    const totalW = prof.maxBinVol > 0 ? (bin.total / prof.maxBinVol) * boxW : 0;
    const inVa = bin.mid >= prof.val && bin.mid <= prof.vah;
    const cUp = inVa ? vaUpColor : upColor;
    const cDn = inVa ? vaDownColor : downColor;
    const startX = alignRight ? baseX - totalW : baseX;

    if (cfg.volume === 'total') {
      ctx.fillStyle = rgba(cUp, opacity);
      ctx.fillRect(startX, y, totalW, h);
    } else {
      const upW = bin.total > 0 ? totalW * (bin.up / bin.total) : 0;
      const dnW = totalW - upW;
      if (upW > 0) {
        ctx.fillStyle = rgba(cUp, opacity);
        ctx.fillRect(startX, y, upW, h);
      }
      if (dnW > 0) {
        ctx.fillStyle = rgba(cDn, opacity);
        ctx.fillRect(startX + upW, y, dnW, h);
      }
    }

    if (cfg.showValues && h >= 9 && bin.total > 0) {
      ctx.fillStyle = cfg.valuesColor || '#E5E7EB';
      ctx.font = '10px system-ui, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = alignRight ? 'right' : 'left';
      const valTxt = bin.total >= 1e3 ? `${(bin.total / 1e3).toFixed(1)}K` : String(Math.round(bin.total));
      ctx.fillText(valTxt, alignRight ? baseX - 3 : baseX + 3, y + h / 2);
    }
  }

  // Draw POC, VAH, VAL, HVN, LVN lines
  const lineEnd = extendLines ? size.width : rightX;
  const levelPrices = [];
  const drawLevel = (price, color, label, dash = [], lw = 1.5, tagRight = false) => {
    const y = yOf(price);
    if (y == null) return;
    levelPrices.push(price);
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.setLineDash(dash);
    ctx.beginPath();
    ctx.moveTo(leftX, y);
    ctx.lineTo(lineEnd, y);
    ctx.stroke();
    ctx.setLineDash([]);
    if (cfg.priceLabels !== false) {
      ctx.fillStyle = color;
      ctx.font = '600 10px system-ui, sans-serif';
      ctx.textAlign = tagRight ? 'right' : 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`${label} ${price.toFixed(2)}`, tagRight ? Math.min(rightX - 4, lineEnd - 4) : leftX + 4, y - 3);
    }
  };

  if (cfg.poc) drawLevel(prof.poc, cfg.pocColor || '#E5E7EB', prof.timeAtPrice ? 'POC (time)' : 'POC', [], 1.8);
  if (cfg.vah) drawLevel(prof.vah, cfg.vahColor || '#9CA3AF', 'VAH', [4, 3], 1.4);
  if (cfg.val) drawLevel(prof.val, cfg.valColor || '#9CA3AF', 'VAL', [4, 3], 1.4);
  if (cfg.hvn && Array.isArray(prof.hvn)) {
    for (const node of prof.hvn) {
      if (Math.abs(node.price - prof.poc) <= (prof.maxHigh - prof.minLow) / Math.max(8, prof.bins.length) * 0.6) continue;
      drawLevel(node.price, cfg.hvnColor || '#F59E0B', 'HVN', [6, 3], 1.2, true);
    }
  }
  if (cfg.lvn && Array.isArray(prof.lvn)) {
    for (const node of prof.lvn) {
      drawLevel(node.price, cfg.lvnColor || '#A855F7', 'LVN', [2, 4], 1.2, true);
    }
  }

  setBounds({ left: leftX, right: Math.max(rightX, leftX + rawSpan), top: boxTop, bottom: boxBot, lineEnd, levelPrices });
  ctx.restore();
}

// --- Upstream volume profile math (VP_DEFAULTS, vpOf, volumeProfile) ---
// Fixed-range volume profile: the pure math, shared by the drawing renderer and the tests.
// The renderer is modelled on the approach in TradingView's Apache-2.0 volume-profile plugin
// example (bitmap coordinate space for crisp bars); the code here is original, and the profile
// data is computed from the chart's bars (the example only draws data handed to it).

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Standard normal CDF (Abramowitz & Stegun 7.1.26, error < 1e-7). The repo has a more precise
// normCdf in lib/options.mjs, but that is server-only; this copy keeps the browser module standalone.
function normCdf(x) {
  const z = Math.abs(x), t = 1 / (1 + 0.2316419 * z);
  const p = t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const cdf = 1 - (Math.exp(-z * z / 2) * p) / Math.sqrt(2 * Math.PI);
  return x >= 0 ? cdf : 1 - cdf;
}

/** A profile drawing's settings, kept in `d.vp` (the same shape fib.js uses for `d.fib`). */
export const VP_DEFAULTS = {
  placement: 'left', width: 30,
  rowMode: 'rows', rows: 24, ticks: 1, volume: 'updown', vaPercent: 70, distribution: 'uniform',
  session: 'all', maxCandles: 0,
  showProfile: true, showValues: false, valuesColor: '#9CA3AF',
  vah: true, val: true, poc: true,
  hvn: true, lvn: true,
  vahColor: '#9CA3AF', valColor: '#9CA3AF', pocColor: '#E5E7EB',
  hvnColor: '#F59E0B', lvnColor: '#A855F7',
  devPoc: false, devPocColor: '#9CA3AF',
  devVa: false, devVaColor: '#26C6DA',
  histBox: true, histBoxColor: '#2962FF',
  showBg: false, bgColor: '#1E222D',
  priceLabels: true,
  up: '#26C6DA', down: '#E91E63', vaUp: '#00ACC1', vaDown: '#EC407A', box: '#8E8A82',
};

const isColor = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
const clampInt = (v, lo, hi) => clamp(Math.round(v), lo, hi);

/** Complete, safe settings for a saved drawing: anything missing or junk falls back to the default. */
export function vpOf(d) {
  const saved = d?.vp && typeof d.vp === 'object' ? d.vp : {};
  const cfg = {};
  cfg.width = Number.isFinite(saved.width) ? clampInt(saved.width, 1, 2000) : VP_DEFAULTS.width;
  cfg.rows = Number.isFinite(saved.rows) ? clampInt(saved.rows, 1, 500) : VP_DEFAULTS.rows;
  cfg.ticks = Number.isFinite(saved.ticks) ? clampInt(saved.ticks, 1, 500) : VP_DEFAULTS.ticks;
  cfg.vaPercent = Number.isFinite(saved.vaPercent) ? clampInt(saved.vaPercent, 1, 100) : VP_DEFAULTS.vaPercent;
  cfg.maxCandles = Number.isFinite(saved.maxCandles) ? clampInt(saved.maxCandles, 0, 10000) : VP_DEFAULTS.maxCandles;
  cfg.session = ['all', 'asia', 'london', 'ny'].includes(saved.session) ? saved.session : VP_DEFAULTS.session;
  cfg.rowMode = saved.rowMode === 'rows' || saved.rowMode === 'ticks' ? saved.rowMode : VP_DEFAULTS.rowMode;
  cfg.volume = saved.volume === 'total' ? 'total' : 'updown';
  cfg.distribution = saved.distribution === 'normal' ? 'normal' : 'uniform';
  for (const key of ['showProfile', 'showValues', 'vah', 'val', 'poc', 'hvn', 'lvn', 'devPoc', 'devVa', 'histBox', 'showBg', 'priceLabels']) {
    cfg[key] = typeof saved[key] === 'boolean' ? saved[key] : VP_DEFAULTS[key];
  }
  cfg.placement = saved.placement === 'left' || saved.placement === 'right' ? saved.placement : VP_DEFAULTS.placement;
  for (const key of ['up', 'down', 'vaUp', 'vaDown', 'box', 'valuesColor', 'pocColor', 'vahColor', 'valColor', 'hvnColor', 'lvnColor', 'devPocColor', 'devVaColor', 'histBoxColor', 'bgColor']) {
    cfg[key] = isColor(saved[key]) ? saved[key] : VP_DEFAULTS[key];
  }
  return cfg;
}

/**
 * Distribute each bar's volume over price buckets and find POC / value area.
 * `from` and `to` are bar indexes (inclusive) and may arrive in either order.
 * Returns null when there are no bars to profile.
 *
 * A bar's volume is split by how much of each bucket its high-low range covers; a one-price bar
 * puts all of its volume in the bucket containing that price. The value area grows from POC one
 * bucket at a time, always taking the fuller neighbour, until it holds `valueArea` of the volume.
 */
export function volumeProfile(bars, from, to, options = {}) {
  let first = clamp(Math.floor(Math.min(from, to)), 0, bars.length - 1);
  const last = clamp(Math.floor(Math.max(from, to)), 0, bars.length - 1);
  if (!Number.isFinite(first) || !Number.isFinite(last) || last < first || !bars.length) return null;
  const maxC = Number(options.maxCandles) || 0;
  if (maxC > 0 && last - first + 1 > maxC) first = Math.max(0, last - Math.floor(maxC) + 1);
  const sessWin = options.session === 'asia' ? [0, 8] : options.session === 'london' ? [7, 16] : options.session === 'ny' ? [13, 21] : null;
  const inSess = (b) => {
    if (!sessWin) return true;
    const t = Number.isFinite(b?.utcTime) ? b.utcTime : b?.time;
    const h = new Date(t * 1000).getUTCHours();
    return h >= sessWin[0] && h < sessWin[1];
  };

  let min = Infinity, max = -Infinity;
  for (let i = first; i <= last; i++) {
    const b = bars[i];
    if (!b || !Number.isFinite(b.low) || !Number.isFinite(b.high)) continue;
    min = Math.min(min, b.low, b.high);
    max = Math.max(max, b.low, b.high);
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  if (max === min) { // a flat range still gets usable buckets
    const pad = Math.max(Math.abs(min) * 1e-4, 0.01);
    min -= pad; max += pad;
  }
  // TradingView anchors rows to the tick grid, not the raw data range: align the base down and the
  // top up to whole ticks so row boundaries fall on round prices.
  const tick = Number.isFinite(options.tickSize) && options.tickSize > 0 ? options.tickSize : 0;
  if (tick) {
    min = Math.floor(min / tick) * tick;
    max = Math.ceil(max / tick) * tick;
    if (max === min) max = min + tick;
  }

  const bins = Number.isFinite(options.rowHeight) && options.rowHeight > 0
    ? clamp(Math.ceil((max - min) / options.rowHeight), 1, 500)
    : clamp(Math.floor(options.bins ?? 24), 1, 500);
  const target = clamp(options.valueArea ?? 0.7, 0.01, 1);
  const width = (max - min) / bins;
  const buckets = Array.from({ length: bins }, (_, i) => ({ low: min + i * width, high: min + (i + 1) * width, vol: 0, up: 0, down: 0 }));

  // Feeds for forex/indices often report volume 0. Fall back to one unit per bar (Market Profile's
  // time-at-price idea, like anchoredVwap) so the profile is still meaningful instead of all-zero.
  let anyVolume = false;
  for (let i = first; i <= last; i++) { const b = bars[i]; if (inSess(b) && Number.isFinite(b?.volume) && b.volume > 0) { anyVolume = true; break; } }
  let total = 0;
  for (let i = first; i <= last; i++) {
    const b = bars[i];
    if (!b || !inSess(b) || !Number.isFinite(b.low) || !Number.isFinite(b.high)) continue;
    const w = anyVolume ? (Number.isFinite(b.volume) && b.volume > 0 ? b.volume : 0) : 1;
    if (w <= 0) continue;
    const lo = Math.min(b.low, b.high), hi = Math.max(b.low, b.high);
    const side = b.close >= b.open ? 'up' : 'down';
    total += w;
    if (hi === lo) {
      const bucket = buckets[clamp(Math.floor((lo - min) / width), 0, bins - 1)];
      bucket.vol += w; bucket[side] += w;
      continue;
    }
    const k0 = clamp(Math.floor((lo - min) / width), 0, bins - 1), k1 = clamp(Math.floor((hi - min) / width), 0, bins - 1);
    for (let k = k0; k <= k1; k++) {
      const bucket = buckets[k];
      const from = Math.max(lo, bucket.low), to = Math.min(hi, bucket.high);
      const overlap = to - from;
      if (overlap <= 0) continue;
      let fraction = overlap / (hi - lo);
      if (options.distribution === 'normal') {
        // Assume trades cluster at the bar's midpoint with σ = one sixth of its range (≈ ±3σ spans it).
        const mean = (lo + hi) / 2, sigma = (hi - lo) / 6;
        const denom = normCdf(3) - normCdf(-3);
        const share = (normCdf((to - mean) / sigma) - normCdf((from - mean) / sigma)) / denom;
        if (Number.isFinite(share) && share >= 0) fraction = share;
      }
      const add = w * fraction;
      bucket.vol += add; bucket[side] += add;
    }
  }

  const points = buckets.map((b) => ({ price: (b.low + b.high) / 2, vol: b.vol, up: b.up, down: b.down, low: b.low, high: b.high }));
  let poc = 0;
  for (let i = 1; i < bins; i++) if (buckets[i].vol > buckets[poc].vol) poc = i;

  let left = poc, right = poc, area = buckets[poc].vol;
  const need = total * target;
  while (area < need && (left > 0 || right < bins - 1)) {
    const lv = left > 0 ? buckets[left - 1].vol : -1;
    const rv = right < bins - 1 ? buckets[right + 1].vol : -1;
    if (rv > lv) { right++; area += buckets[right].vol; }
    else if (lv >= 0) { left--; area += buckets[left].vol; }
    else break;
  }

  for (let i = 0; i < bins; i++) points[i].va = i >= left && i <= right;
  const { hvn, lvn } = detectVolumeNodes(points, 'vol', 'price');

  return {
    points, poc: points[poc].price, val: buckets[left].low, vah: buckets[right].high,
    hvn, lvn,
    total, min, max, width, from: first, to: last, valueArea: area,
    timeAtPrice: !anyVolume, // no bar had volume: rows count bars, not volume
  };
}
