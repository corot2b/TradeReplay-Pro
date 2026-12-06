// The assistant's own chart drawings.
//
// These are a separate layer from the user's DrawingLayer: their own ids, their own show/hide
// state, and a distinct look (gold dashed outlines plus an "AI" tag). A concept can be accepted
// into the user's real drawings, which copies it once and records the id so it is never copied
// twice. The layer draws whatever the concept engine currently finds; on a new candle the panel
// asks it to update, so old levels do not linger and new ones appear.
//
// Like the SMC overlay it is a series primitive riding on the price series, so boxes pan and
// zoom with the candles and use the real price scale.

import { store as settings } from '../util.js';

const GOLD = '#D4AF37';
const BULL = '#3FB68B';
const BEAR = '#E0574F';
const NEUTRAL = '#9A958A';

const DEFAULT_KINDS = {
  fvg: true, ob: true, breaker: true, mitigation: true, structure: true,
  sweep: true, eqh: true, eql: true, bsl: true, ssl: true,
  premium: false, discount: false, smt: true,
};

export const AI_CONCEPT_KINDS = [
  { key: 'fvg', label: 'Fair value gaps' },
  { key: 'ob', label: 'Order blocks' },
  { key: 'breaker', label: 'Breaker blocks' },
  { key: 'mitigation', label: 'Mitigation blocks' },
  { key: 'structure', label: 'Structure (BOS/CHoCH)' },
  { key: 'sweep', label: 'Liquidity sweeps' },
  { key: 'eqh', label: 'Equal highs' },
  { key: 'eql', label: 'Equal lows' },
  { key: 'bsl', label: 'Buy-side liquidity' },
  { key: 'ssl', label: 'Sell-side liquidity' },
  { key: 'premium', label: 'Premium zone' },
  { key: 'discount', label: 'Discount zone' },
  { key: 'smt', label: 'SMT divergence' },
];

const storageKey = (symbol) => `aiDrawings.${symbol || 'chart'}`;

export function loadAISettings(symbol) {
  const saved = settings.get(storageKey(symbol), null);
  if (!saved || typeof saved !== 'object') return { hidden: false, kinds: { ...DEFAULT_KINDS }, hiddenIds: [], acceptedIds: [] };
  const kinds = { ...DEFAULT_KINDS, ...(saved.kinds || {}) };
  return {
    hidden: !!saved.hidden,
    kinds,
    hiddenIds: Array.isArray(saved.hiddenIds) ? saved.hiddenIds.slice(0, 4000) : [],
    acceptedIds: Array.isArray(saved.acceptedIds) ? saved.acceptedIds.slice(0, 4000) : [],
  };
}

export function saveAISettings(symbol, state) {
  settings.set(storageKey(symbol), {
    hidden: !!state.hidden,
    kinds: { ...state.kinds },
    hiddenIds: state.hiddenIds.slice(-4000),
    acceptedIds: state.acceptedIds.slice(-4000),
  });
}

/** Maps a concept to a normal user drawing (rect / trend / hline), used by "Accept". */
export function conceptToDrawing(c) {
  if (!c) return null;
  const color = c.kind === 'smt'
    ? GOLD
    : c.dir > 0 ? BULL : c.dir < 0 ? BEAR : NEUTRAL;
  const base = { id: crypto.randomUUID(), color, aiConceptId: c.id, ai: true, text: `AI · ${c.label}` };
  const p1 = { time: c.fromTime, price: c.top ?? c.price };
  const p2 = { time: c.toTime ?? c.fromTime, price: c.bottom ?? c.price };
  if (['fvg', 'ob', 'breaker', 'mitigation', 'premium', 'discount'].includes(c.kind)) {
    return { ...base, type: 'rect', p1, p2: { ...p2, price: c.bottom } };
  }
  if (c.kind === 'structure') {
    return { ...base, type: 'trend', p1: { time: c.fromTime, price: c.price }, p2: { time: c.toTime, price: c.price } };
  }
  if (c.kind === 'smt') {
    return { ...base, type: 'text', p1: { time: c.fromTime, price: c.price }, p2: { time: c.fromTime, price: c.price } };
  }
  return { ...base, type: 'hline', p1: { time: c.toTime ?? c.fromTime, price: c.price }, p2: { time: c.toTime ?? c.fromTime, price: c.price } };
}

export class AIDrawingLayer {
  /**
   * @param {() => {concepts: object|null, settings: object}} getData
   * @param {{onPick?: (id, x, y) => void, formatPrice?: (v:number) => string}} hooks
   */
  constructor(getData, hooks = {}) {
    this.getData = getData;
    this.hooks = hooks;
    this.chart = null;
    this.series = null;
    this._request = null;
    this._hits = [];
    this._zoneHits = [];
    this._markHits = [];
    this._views = [
      { zOrder: () => 'bottom', renderer: () => ({ draw: (t) => this.drawZones(t) }) },
      { zOrder: () => 'top', renderer: () => ({ draw: (t) => this.drawMarks(t) }) },
    ];
  }

  attached({ chart, series, requestUpdate }) {
    this.chart = chart;
    this.series = series;
    this._request = requestUpdate;
  }

  detached() {
    this.chart = null;
    this.series = null;
    this._request = null;
    this._hits = [];
    this._zoneHits = [];
    this._markHits = [];
  }

  updateAllViews() {}
  paneViews() { return this._views; }
  requestUpdate() { this._request?.(); }

  /** The concept under a media-space point, or null. Uses geometry from the last frame. */
  pickAt(x, y) {
    const hit = (list) => {
      for (let i = list.length - 1; i >= 0; i--) {
        const h = list[i];
        if (x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h) return h.id;
      }
      return null;
    };
    return hit(this._markHits) || hit(this._zoneHits);
  }

  _frame() {
    if (!this.chart || !this.series) return null;
    const d = this.getData?.();
    if (!d?.concepts?.list?.length) return null;
    const range = this.chart.timeScale().getVisibleLogicalRange();
    if (!range) return null;
    return { concepts: d.concepts, state: d.settings || { hidden: false, kinds: DEFAULT_KINDS }, from: Math.floor(range.from) - 2, to: Math.ceil(range.to) + 2 };
  }

  _visible(c, state) {
    if (state.hidden) return false;
    if ((state.kinds || {})[c.kind] === false) return false;
    if (c.kind === 'premium' || c.kind === 'discount') return (state.kinds || {})[c.kind] === true;
    if ((state.hiddenIds || []).includes(c.id)) return false;
    return true;
  }

  _color(c) {
    if (c.kind === 'smt') return GOLD;
    if (c.kind === 'structure') return c.dir > 0 ? BULL : BEAR;
    return c.dir > 0 ? BULL : c.dir < 0 ? BEAR : NEUTRAL;
  }

  drawZones(target) {
    const f = this._frame();
    if (!f) return;
    const { concepts, state, from, to } = f;
    const ts = this.chart.timeScale();
    const pad = (ts.options()?.barSpacing || 6) * 0.3;
    const zoneKinds = new Set(['fvg', 'ob', 'breaker', 'mitigation', 'premium', 'discount']);
    this._zoneHits = [];

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      for (const c of concepts.list) {
        if (!zoneKinds.has(c.kind) || !this._visible(c, state)) continue;
        if (c.toIndex < from || c.fromIndex > to) continue;
        const x1 = ts.logicalToCoordinate(c.fromIndex);
        const x2 = ts.logicalToCoordinate(c.toIndex);
        if (x1 == null || x2 == null) continue;
        const top = this.series.priceToCoordinate(c.top);
        const bottom = this.series.priceToCoordinate(c.bottom);
        if (top == null || bottom == null) continue;
        const x = Math.min(x1, x2);
        const w = Math.max(2, Math.abs(x2 - x1));
        const y = Math.min(top, bottom);
        const h = Math.max(1, Math.abs(bottom - top));
        const col = this._color(c);
        const dim = c.status === 'filled' || c.status === 'invalidated';
        ctx.save();
        ctx.fillStyle = rgba(col, c.kind === 'premium' || c.kind === 'discount' ? 0.04 : dim ? 0.03 : 0.08);
        ctx.fillRect(x - pad, y, w + pad * 2, h);
        ctx.strokeStyle = rgba(GOLD, dim ? 0.22 : 0.5);
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(x - pad + 0.5, y + 0.5, Math.max(1, w + pad * 2 - 1), Math.max(1, h - 1));
        ctx.restore();
        this._zoneHits.push({ id: c.id, x: x - pad, y, w: w + pad * 2, h });
        if (h >= 10 && y >= 2 && y + 15 <= mediaSize.height) tag(ctx, c.label, x - pad + 2, y + 1, rgba(GOLD, 0.9), '#161512', mediaSize);
      }
    });
  }

  drawMarks(target) {
    const f = this._frame();
    if (!f) return;
    const { concepts, state, from, to } = f;
    const ts = this.chart.timeScale();
    const lineKinds = new Set(['structure', 'sweep', 'eqh', 'eql', 'bsl', 'ssl', 'smt']);
    this._markHits = [];

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      for (const c of concepts.list) {
        if (!lineKinds.has(c.kind) || !this._visible(c, state)) continue;
        if (c.toIndex < from || c.fromIndex > to) continue;
        const x1 = ts.logicalToCoordinate(c.fromIndex);
        const x2 = ts.logicalToCoordinate(c.toIndex);
        const y = this.series.priceToCoordinate(c.price);
        if (x1 == null || x2 == null || y == null) continue;
        const col = this._color(c);
        ctx.save();
        ctx.strokeStyle = rgba(col, c.kind === 'smt' ? 0.9 : 0.62);
        ctx.lineWidth = c.kind === 'structure' ? 1.3 : 1;
        ctx.setLineDash(c.kind === 'structure' ? [6, 3] : [2, 3]);
        ctx.beginPath();
        ctx.moveTo(x1, y);
        ctx.lineTo(Math.max(x1 + 4, x2), y);
        ctx.stroke();
        ctx.restore();
        const tagText = c.kind === 'smt' ? `AI · ${c.dir > 0 ? 'SMT bull' : 'SMT bear'}` : c.label;
        if (y >= 14 && y <= mediaSize.height - 4) tag(ctx, tagText, Math.max(x1, x2) + 3, y, rgba(GOLD, 0.9), '#161512', mediaSize);
        this._markHits.push({ id: c.id, x: Math.min(x1, x2), y: y - 8, w: Math.max(14, Math.abs(x2 - x1)), h: 16 });
      }
    });
  }
}

function rgba(hex, a) {
  const v = String(hex).replace('#', '');
  const r = parseInt(v.slice(0, 2), 16);
  const g = parseInt(v.slice(2, 4), 16);
  const b = parseInt(v.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

function tag(ctx, text, x, y, bg, fg, mediaSize) {
  if (!text) return;
  ctx.save();
  ctx.font = '700 9px Inter, system-ui, sans-serif';
  const t = String(text).slice(0, 46);
  const w = Math.min(170, ctx.measureText(t).width + 8);
  const bx = Math.max(2, Math.min(mediaSize.width - w - 2, x));
  const by = Math.max(2, Math.min(mediaSize.height - 14, y));
  ctx.fillStyle = bg;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(bx, by, w, 13, 2);
  else ctx.rect(bx, by, w, 13);
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(t, bx + 4, by + 7);
  ctx.restore();
}
