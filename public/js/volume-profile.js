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
export function calcVolumeProfile(bars, startTime, endTime, opts = {}) {
  if (!bars || !bars.length) return null;
  const rows = Math.max(8, Math.min(200, opts.rows || 24));
  const vaPct = Math.max(10, Math.min(99, opts.valueAreaPct || 70)) / 100;

  const slice = bars.filter((b) => {
    if (startTime != null && b.time < startTime) return false;
    if (endTime != null && b.time > endTime) return false;
    return true;
  });
  if (!slice.length) return null;

  let minLow = Infinity;
  let maxHigh = -Infinity;
  let totalVolume = 0;
  for (const b of slice) {
    if (b.low < minLow) minLow = b.low;
    if (b.high > maxHigh) maxHigh = b.high;
    if (b.volume > 0) totalVolume += b.volume;
  }

  const hasVolume = totalVolume > 0;
  if (!Number.isFinite(minLow) || !Number.isFinite(maxHigh) || maxHigh <= minLow) {
    return null;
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

  for (const b of slice) {
    const vol = hasVolume ? (b.volume || 0) : 0;
    if (vol <= 0) continue;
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

  return {
    bins,
    minLow,
    maxHigh,
    totalVolume,
    hasVolume,
    maxBinVol,
    poc: bins[pocIdx].mid,
    vah: bins[hiIdx].high,
    val: bins[loIdx].low,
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

  const prof = calcVolumeProfile(bars, t1, t2, {
    rows: d.vpRows || 24,
    valueAreaPct: d.vpVaPct || 70,
  });

  const x1 = t1 != null ? xOf(t1) : 0;
  const x2 = t2 != null ? xOf(t2) : size.width;
  const leftX = isVrvp ? size.width - 140 : Math.min(x1 ?? 0, x2 ?? size.width);
  const rightX = isVrvp ? size.width : Math.max(x1 ?? 0, x2 ?? size.width);
  const boxW = Math.max(40, Math.min(180, rightX - leftX || 120));

  ctx.save();
  if (!prof || !prof.hasVolume) {
    // Draw bounding box with clear limitation notice (never fake volume)
    const yTop = d.p1 ? yOf(d.p1.price) : 40;
    const yBot = d.p2 ? yOf(d.p2.price) : size.height - 40;
    if (yTop != null && yBot != null) {
      ctx.strokeStyle = rgba(d.color || '#4FA3F7', 0.6);
      ctx.setLineDash([4, 4]);
      ctx.strokeRect(leftX, Math.min(yTop, yBot), boxW, Math.abs(yBot - yTop) || 60);
      ctx.setLineDash([]);
      ctx.fillStyle = d.color || '#4FA3F7';
      ctx.font = '11px system-ui, sans-serif';
      ctx.fillText('No volume data in feed', leftX + 6, Math.min(yTop, yBot) + 16);
    }
    ctx.restore();
    return;
  }

  const opacity = d.opacity ?? 0.55;
  const upColor = d.upColor || '#26a69a';
  const downColor = d.downColor || '#ef5350';
  const extendLines = d.extendRight !== false;

  // Draw histogram bars
  for (const bin of prof.bins) {
    const yHi = yOf(bin.high);
    const yLo = yOf(bin.low);
    if (yHi == null || yLo == null) continue;
    const h = Math.max(1, Math.abs(yLo - yHi) - 1);
    const y = Math.min(yHi, yLo);
    const totalW = prof.maxBinVol > 0 ? (bin.total / prof.maxBinVol) * boxW : 0;
    const upW = bin.total > 0 ? totalW * (bin.up / bin.total) : 0;
    const dnW = totalW - upW;

    if (upW > 0) {
      ctx.fillStyle = rgba(upColor, opacity);
      ctx.fillRect(leftX, y, upW, h);
    }
    if (dnW > 0) {
      ctx.fillStyle = rgba(downColor, opacity);
      ctx.fillRect(leftX + upW, y, dnW, h);
    }
  }

  // Draw POC, VAH, VAL lines
  const lineEnd = extendLines ? size.width : leftX + boxW;
  const drawLevel = (price, color, label, dash = []) => {
    const y = yOf(price);
    if (y == null) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.setLineDash(dash);
    ctx.beginPath();
    ctx.moveTo(leftX, y);
    ctx.lineTo(lineEnd, y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = color;
    ctx.font = '10px system-ui, sans-serif';
    ctx.fillText(`${label} ${price.toFixed(2)}`, leftX + 4, y - 3);
  };

  drawLevel(prof.poc, '#FF9800', 'POC');
  drawLevel(prof.vah, '#4FA3F7', 'VAH', [4, 3]);
  drawLevel(prof.val, '#4FA3F7', 'VAL', [4, 3]);

  ctx.restore();
}
