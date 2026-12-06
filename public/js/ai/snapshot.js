// Renders the visible chart to a PNG data URL for the model's visual check.
//
// This deliberately draws from the same bar array the chart is showing (the replay-truncated
// one), not from a DOM screenshot: no overlays are captured, the numbers cannot disagree with the
// candles, and it works in pop-outs and on any device. Facts still come from context.js; this
// image only helps the model read shape.

const W = 960;
const H = 540;
const M = { left: 10, right: 66, top: 34, bottom: 22 };

const BULL = '#3FB68B';
const BEAR = '#E0574F';
const GRID = 'rgba(217,213,205,0.10)';
const TEXT = '#D9D5CD';
const MUTED = '#8E8A82';
const GOLD = '#D4AF37';

function fmtPrice(v) {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  const digits = a >= 1000 ? 2 : a >= 100 ? 2 : a >= 1 ? 3 : 5;
  return v.toLocaleString('en-US', { maximumFractionDigits: digits });
}

function fmtTime(sec, tfSec) {
  try {
    const d = new Date(sec * 1000);
    const date = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    if (tfSec >= 86400) return date;
    return `${date} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  } catch { return ''; }
}

export function renderChartSnapshot(view, concepts = null) {
  if (typeof document === 'undefined' || !view?.bars?.length) return null;
  const bars = view.bars;
  const range = view.chart?.timeScale?.().getVisibleLogicalRange?.();
  let from = range ? Math.max(0, Math.floor(range.from)) : Math.max(0, bars.length - 160);
  let to = range ? Math.min(bars.length - 1, Math.ceil(range.to)) : bars.length - 1;
  if (to <= from) { from = Math.max(0, bars.length - 160); to = bars.length - 1; }
  const visible = bars.slice(from, to + 1);
  if (!visible.length) return null;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // background
  ctx.fillStyle = '#0E0F11';
  ctx.fillRect(0, 0, W, H);

  const plotW = W - M.left - M.right;
  const plotH = H - M.top - M.bottom;
  let lo = Infinity;
  let hi = -Infinity;
  for (const b of visible) { if (b.low < lo) lo = b.low; if (b.high > hi) hi = b.high; }
  if (concepts?.list) {
    for (const c of concepts.list) {
      if (!['fvg', 'ob', 'breaker', 'premium', 'discount'].includes(c.kind)) continue;
      if (c.toIndex < from || c.fromIndex > to) continue;
      if (Number.isFinite(c.top)) hi = Math.max(hi, c.top);
      if (Number.isFinite(c.bottom)) lo = Math.min(lo, c.bottom);
    }
  }
  const pad = (hi - lo) * 0.07 || Math.max(hi * 0.001, 1);
  hi += pad;
  lo -= pad;
  const yOf = (p) => M.top + ((hi - p) / (hi - lo)) * plotH;
  const xOf = (i) => M.left + ((i - from + 0.5) / visible.length) * plotW;
  const step = plotW / visible.length;

  // grid + price axis
  ctx.font = '11px Inter, system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  for (let g = 0; g <= 4; g++) {
    const p = lo + ((hi - lo) * g) / 4;
    const y = yOf(p);
    ctx.strokeStyle = GRID;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(M.left, y + 0.5);
    ctx.lineTo(W - M.right, y + 0.5);
    ctx.stroke();
    ctx.fillStyle = MUTED;
    ctx.textAlign = 'left';
    ctx.fillText(fmtPrice(p), W - M.right + 6, y);
  }

  // time labels (first, middle, last)
  ctx.fillStyle = MUTED;
  ctx.textAlign = 'center';
  for (const idx of [0, Math.floor(visible.length / 2), visible.length - 1]) {
    const b = visible[idx];
    ctx.fillText(fmtTime(view.utcAt(b.time), view.tf?.sec || 60), xOf(from + idx), H - 10);
  }

  // AI concept zones
  if (concepts?.list) {
    for (const c of concepts.list) {
      if (!['fvg', 'ob', 'breaker', 'mitigation', 'premium', 'discount'].includes(c.kind)) continue;
      if (c.toIndex < from || c.fromIndex > to) continue;
      const x1 = xOf(Math.max(from, c.fromIndex));
      const x2 = xOf(Math.min(to, c.toIndex));
      const yt = yOf(c.top);
      const yb = yOf(c.bottom);
      const col = c.dir > 0 ? BULL : c.dir < 0 ? BEAR : MUTED;
      ctx.save();
      ctx.fillStyle = hexA(col, 0.10);
      ctx.fillRect(Math.min(x1, x2), Math.min(yt, yb), Math.max(2, Math.abs(x2 - x1)), Math.max(1, Math.abs(yb - yt)));
      ctx.strokeStyle = hexA(GOLD, 0.55);
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(Math.min(x1, x2) + 0.5, Math.min(yt, yb) + 0.5, Math.max(1, Math.abs(x2 - x1) - 1), Math.max(1, Math.abs(yb - yt) - 1));
      ctx.restore();
    }
  }

  // candles
  const bodyW = Math.max(1.5, Math.min(10, step * 0.62));
  for (let i = 0; i < visible.length; i++) {
    const b = visible[i];
    const x = xOf(from + i);
    const up = b.close >= b.open;
    const col = up ? BULL : BEAR;
    ctx.strokeStyle = col;
    ctx.fillStyle = col;
    ctx.lineWidth = Math.max(1, Math.min(2, step * 0.12));
    ctx.beginPath();
    ctx.moveTo(x, yOf(b.high));
    ctx.lineTo(x, yOf(b.low));
    ctx.stroke();
    const y1 = yOf(Math.max(b.open, b.close));
    const y2 = yOf(Math.min(b.open, b.close));
    ctx.fillRect(x - bodyW / 2, y1, bodyW, Math.max(1, y2 - y1));
  }

  // last price
  const last = visible[visible.length - 1];
  const ly = yOf(last.close);
  ctx.save();
  ctx.strokeStyle = hexA(TEXT, 0.45);
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.moveTo(M.left, ly);
  ctx.lineTo(W - M.right, ly);
  ctx.stroke();
  ctx.restore();
  ctx.fillStyle = last.close >= last.open ? BULL : BEAR;
  ctx.fillRect(W - M.right, ly - 8, M.right, 16);
  ctx.fillStyle = '#0E0F11';
  ctx.textAlign = 'left';
  ctx.font = '700 11px Inter, system-ui, sans-serif';
  ctx.fillText(fmtPrice(last.close), W - M.right + 5, ly);

  // header
  ctx.textAlign = 'left';
  ctx.font = '700 13px Inter, system-ui, sans-serif';
  ctx.fillStyle = TEXT;
  const sym = view.ticker || view.state?.symbol || '';
  const when = view.replay ? `replay ${fmtTime(view.utcAt(last.time), view.tf?.sec || 60)}Z` : 'live chart';
  ctx.fillText(`${sym} · ${view.tf?.label || view.state?.tf || ''} · ${when}`, M.left, 18);

  ctx.textAlign = 'right';
  ctx.font = '600 10px Inter, system-ui, sans-serif';
  ctx.fillStyle = MUTED;
  ctx.fillText('TradeReplay Pro · chart snapshot rendered from the candles on screen', W - M.right, 18);

  try {
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

function hexA(hex, a) {
  const v = hex.replace('#', '');
  return `rgba(${parseInt(v.slice(0, 2), 16)},${parseInt(v.slice(2, 4), 16)},${parseInt(v.slice(4, 6), 16)},${a})`;
}
