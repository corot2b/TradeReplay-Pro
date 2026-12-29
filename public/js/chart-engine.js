// Backframe Charts: project-owned Canvas2D rendering, axes, panes and gestures.
// Price data is never interpolated; only viewport motion follows the display's animation frames.
import { mergeOptions, timestamp, lowerBound, niceStep, logPrice, expPrice, validatePoints } from './chart-math.js';

export const ColorType = { Solid: 'solid', VerticalGradient: 'gradient' };
export const LineStyle = { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3, SparseDotted: 4 };
export const LineType = { Simple: 0, WithSteps: 1, Curved: 2 };
export const CrosshairMode = { Normal: 0, Magnet: 1, Hidden: 2 };
export const PriceScaleMode = { Normal: 0, Logarithmic: 1, Percentage: 2, IndexedTo100: 3 };
export const CandlestickSeries = 'candles', BarSeries = 'bars', LineSeries = 'line';
export const AreaSeries = 'area', BaselineSeries = 'baseline', HistogramSeries = 'histogram';
const DASH = [[], [2, 3], [6, 4], [10, 5], [1, 5]];
const finite = Number.isFinite;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const valueOf = (point) => point?.close ?? point?.value;
const VOL_FMT = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const dprOf = () => Math.min(2, window.devicePixelRatio || 1);

class PriceScale {
  constructor(chart, pane, id) {
    this.chart = chart; this.pane = pane; this.id = id;
    this.config = { autoScale: true, mode: 0, scaleMargins: { top: 0.1, bottom: 0.1 } };
    this.low = 0; this.high = 1; this.base = 1;
  }
  options() { return this.config; }
  applyOptions(options) { mergeOptions(this.config, options); this.chart.invalidate(); }
  width() {
    const side = this.id === 'left' ? 'leftPriceScale' : 'rightPriceScale';
    return (this.id === 'left' || this.id === 'right') && this.chart.config[side].visible !== false ? (this.id === 'left' ? 76 : 80) : 0;
  }
  transform(value) {
    if (this.config.mode === 1) return logPrice(value);
    if (this.config.mode === 2) return (value / this.base - 1) * 100;
    if (this.config.mode === 3) return value / this.base * 100;
    return value;
  }
  inverse(value) {
    if (this.config.mode === 1) return expPrice(value);
    if (this.config.mode === 2) return (value / 100 + 1) * this.base;
    if (this.config.mode === 3) return value / 100 * this.base;
    return value;
  }
  compute() {
    if (this.config.autoScale === false && this.initialized) return;
    let low = Infinity, high = -Infinity, base = null;
    for (const series of this.pane.series()) {
      if (series.priceScale() !== this || series.config.visible === false) continue;
      const [from, to] = series.visibleIndexes();
      let min = Infinity, max = -Infinity;
      for (let i = from; i < to; i++) {
        const point = series.points[i];
        const lo = point.low ?? valueOf(point), hi = point.high ?? valueOf(point);
        if (finite(lo) && finite(hi)) { min = Math.min(min, lo); max = Math.max(max, hi); base ??= valueOf(point); }
      }
      if (series.kind === HistogramSeries && finite(min)) {
        min = Math.min(min, series.config.base ?? 0); max = Math.max(max, series.config.base ?? 0);
      }
      const provider = series.config.autoscaleInfoProvider;
      if (provider && finite(min)) {
        const info = provider(() => ({ priceRange: { minValue: min, maxValue: max } }));
        if (info?.priceRange) { min = info.priceRange.minValue; max = info.priceRange.maxValue; }
      }
      if (finite(min) && finite(max)) { low = Math.min(low, min); high = Math.max(high, max); }
    }
    if (!finite(low)) return;
    this.base = base || 1;
    low = this.transform(low); high = this.transform(high);
    if (high < low) [low, high] = [high, low];
    if (high - low < 1e-12) { const pad = Math.max(Math.abs(low) * 0.005, 0.0001); low -= pad; high += pad; }
    this.low = low; this.high = high; this.initialized = true;
  }
  priceToCoordinate(value) {
    if (!finite(value)) return null;
    const { top = 0.1, bottom = 0.1 } = this.config.scaleMargins;
    const height = this.pane.height, usable = Math.max(1, height * (1 - top - bottom));
    const ratio = (this.transform(value) - this.low) / (this.high - this.low);
    return height * top + (this.config.invertScale ? ratio : 1 - ratio) * usable;
  }
  coordinateToPrice(y) {
    const { top = 0.1, bottom = 0.1 } = this.config.scaleMargins;
    const ratio = (y - this.pane.height * top) / Math.max(1, this.pane.height * (1 - top - bottom));
    return this.inverse(this.low + (this.config.invertScale ? ratio : 1 - ratio) * (this.high - this.low));
  }
}

class Pane {
  constructor(chart) {
    this.chart = chart; this.weight = 1; this.height = 0; this.top = 0; this.scales = new Map(); this.watermarks = new Set();
    this.element = document.createElement('div');
    this.element.className = 'tr-chart-pane';
    Object.assign(this.element.style, { position: 'absolute', left: '0', width: '100%', overflow: 'hidden' });
    this.base = document.createElement('canvas'); this.overlay = document.createElement('canvas');
    for (const canvas of [this.base, this.overlay]) {
      Object.assign(canvas.style, { position: 'absolute', top: '0', left: '0', width: '100%', height: '100%', pointerEvents: 'none' });
      this.element.append(canvas);
    }
    chart.root.append(this.element);
  }
  series() { return this.chart.series.filter((series) => series.pane === this); }
  getHTMLElement() { return this.element; }
  getHeight() { return this.height; }
  setHeight(height) { this.weight = Math.max(0.05, height / Math.max(1, this.chart.height)); this.chart.invalidate(); }
  setStretchFactor(weight) { this.weight = Math.max(0.05, weight); this.chart.invalidate(); }
  setPreserveEmptyPane(value) { this.preserve = value; }
  paneIndex() { return this.chart.paneList.indexOf(this); }
}

class TimeScale {
  constructor(chart) { this.chart = chart; this.listeners = new Set(); this.timeListeners = new Set(); this.range = null; }
  options() { return this.chart.config.timeScale; }
  applyOptions(options) { mergeOptions(this.options(), options); this.chart.invalidate(); }
  width() { return Math.max(1, this.chart.width - this.chart.leftWidth() - this.chart.rightWidth()); }
  height() { return 28; }
  getVisibleLogicalRange() { this.chart.syncTimes(); this.ensureRange(); return this.range ? { ...this.range } : null; }
  ensureRange() {
    if (!this.range && this.chart.times.length) {
      const to = this.chart.times.length - 1 + (this.options().rightOffset ?? 6);
      this.range = { from: to - this.width() / (this.options().barSpacing || 8), to };
    }
  }
  clampRange(range, preserveRight = false) {
    const n = this.chart.times.length;
    if (!n) return range;
    const span = this.chart.limitSpan(range.to - range.from);
    // Keep at least a portion of real bars visible so panning/zooming never strands the viewport in blank space.
    const minOverlap = Math.min(n, Math.max(2, span * 0.12));
    const maxFrom = n - minOverlap;
    const minTo = preserveRight ? 0 : minOverlap - 1;
    let from = range.from, to = range.to;
    if (preserveRight) from = to - span;
    else if (to - from !== span) {
      const mid = (from + to) / 2;
      from = mid - span / 2;
      to = mid + span / 2;
    }
    if (from > maxFrom) { from = maxFrom; to = from + span; }
    if (to < minTo) { to = minTo; from = to - span; }
    return { from, to };
  }
  setVisibleLogicalRange(range, { preserveRight = false } = {}) {
    if (!range || !finite(range.from) || !finite(range.to) || range.to <= range.from) return;
    this.chart.syncTimes();
    this.range = this.clampRange(range, preserveRight); this.chart.rangeChanged = true; this.chart.invalidate();
  }
  spacing() { this.ensureRange(); return this.range ? this.width() / (this.range.to - this.range.from) : (this.options().barSpacing || 8); }
  logicalToCoordinate(logical) { this.chart.syncTimes(); this.ensureRange(); return this.range ? (logical - this.range.from) * this.spacing() : null; }
  coordinateToLogical(x) { this.chart.syncTimes(); this.ensureRange(); return this.range ? this.range.from + x / this.spacing() : null; }
  timeToLogical(time) {
    this.chart.syncTimes();
    const times = this.chart.times, t = timestamp(time), n = times.length;
    if (!n) return null;
    const index = lowerBound(times, t);
    const step = this.chart.barInterval > 0 ? this.chart.barInterval : (this.chart.barStep || 60);
    if (index === 0) return (t - times[0]) / step;
    if (index === n) {
      const toLog = this.options().timeToFutureLogical;
      if (toLog) return n - 1 + toLog(times[n - 1], t);
      return n - 1 + (t - times[n - 1]) / step;
    }
    if (times[index] === t) return index;
    return index - 1 + (t - times[index - 1]) / (times[index] - times[index - 1]);
  }
  logicalToTime(logical) {
    this.chart.syncTimes();
    const times = this.chart.times, n = times.length;
    if (!n || logical == null) return null;
    const step = this.chart.barInterval > 0 ? this.chart.barInterval : (this.chart.barStep || 60);
    if (logical < 0) return times[0] + logical * step;
    if (logical >= n - 1) {
      const extrap = this.options().extrapolateTime;
      if (extrap && logical > n - 1) return extrap(times[n - 1], logical - (n - 1));
      return times[n - 1] + (logical - n + 1) * step;
    }
    const i = Math.floor(logical);
    return times[i] + (logical - i) * (times[i + 1] - times[i]);
  }
  timeToCoordinate(time) { const index = this.timeToLogical(time); return index == null ? null : this.logicalToCoordinate(index); }
  coordinateToTime(x) { return this.logicalToTime(Math.round(this.coordinateToLogical(x))); }
  getVisibleRange() { const range = this.getVisibleLogicalRange(); return range ? { from: this.logicalToTime(range.from), to: this.logicalToTime(range.to) } : null; }
  setVisibleRange(range) { this.setVisibleLogicalRange({ from: this.timeToLogical(range.from), to: this.timeToLogical(range.to) }); }
  fitContent() { if (this.chart.times.length) this.setVisibleLogicalRange({ from: -1, to: Math.max(1, this.chart.times.length) }); }
  scrollPosition() { return this.range ? this.range.to - this.chart.times.length + 1 : 0; }
  scrollToRealTime() { this.scrollToPosition(this.options().rightOffset ?? 6); }
  scrollToPosition(position) {
    const range = this.getVisibleLogicalRange();
    if (range) { const to = this.chart.times.length - 1 + position; this.setVisibleLogicalRange({ from: to - range.to + range.from, to }); }
  }
  subscribeVisibleLogicalRangeChange(fn) { this.listeners.add(fn); }
  unsubscribeVisibleLogicalRangeChange(fn) { this.listeners.delete(fn); }
  subscribeVisibleTimeRangeChange(fn) { this.timeListeners.add(fn); }
  unsubscribeVisibleTimeRangeChange(fn) { this.timeListeners.delete(fn); }
}

class Series {
  constructor(chart, pane, kind, options) {
    this.chart = chart; this.pane = pane; this.kind = kind; this.points = []; this.times = [];
    this.config = mergeOptions({ visible: true, color: '#4e8cff', upColor: '#26a69a', downColor: '#ef5350', lineWidth: 2, priceScaleId: 'right', priceFormat: { precision: 2 }, priceLineVisible: true, lastValueVisible: true }, options);
    this.primitives = new Set(); this.lines = new Set(); this.markerLayers = new Set();
  }
  setData(points) {
    validatePoints(points);
    this.points = points.slice(); this.times = points.map((point) => timestamp(point.time));
    this.chart.timesDirty = true; this.chart.invalidate();
  }
  update(point, historical = false) {
    validatePoints([point]);
    const time = timestamp(point.time), n = this.times.length, index = lowerBound(this.times, time);
    if (index < n - 1 && !historical) throw new Error('Historical chart updates must be explicit');
    if (this.times[index] === time) this.points[index] = point;
    else { this.times.splice(index, 0, time); this.points.splice(index, 0, point); this.chart.timesDirty = true; }
    this.chart.invalidate();
  }
  data() { return this.points.slice(); }
  dataByIndex(index) { return this.points[index] || null; }
  atTime(time) { const i = lowerBound(this.times, time); return this.times[i] === time ? this.points[i] : undefined; }
  options() { return this.config; }
  applyOptions(options) { mergeOptions(this.config, options); this.chart.invalidate(); }
  priceScale() { return this.chart.scaleFor(this.pane, this.config.priceScaleId || 'right'); }
  priceToCoordinate(price) { return this.priceScale().priceToCoordinate(price); }
  coordinateToPrice(y) { return this.priceScale().coordinateToPrice(y); }
  getPane() { return this.pane; }
  moveToPane(index) { this.pane = this.chart.ensurePane(index); this.chart.invalidate(); }
  priceFormatter() { return { format: (value) => this.format(value) }; }
  format(value) {
    const format = this.config.priceFormat;
    if (format?.formatter) return format.formatter(value);
    if (format?.type === 'volume') return VOL_FMT.format(value);
    return value.toFixed(clamp(format?.precision ?? 2, 0, 12));
  }
  visibleIndexes() {
    const range = this.chart.time.getVisibleLogicalRange();
    if (!range) return [0, 0];
    return [Math.max(0, lowerBound(this.times, this.chart.time.logicalToTime(range.from)) - 1), Math.min(this.points.length, lowerBound(this.times, this.chart.time.logicalToTime(range.to)) + 2)];
  }
  attachPrimitive(primitive) {
    if (this.primitives.has(primitive)) return;
    this.primitives.add(primitive);
    primitive.attached?.({ chart: this.chart, series: this, requestUpdate: () => {
      const bottom = primitive.paneViews?.().some((view) => view.zOrder?.() === 'bottom');
      this.chart.invalidate(bottom ? 'all' : 'overlay');
    } });
    this.chart.invalidate();
  }
  detachPrimitive(primitive) { if (this.primitives.delete(primitive)) primitive.detached?.(); this.chart.invalidate(); }
  createPriceLine(options) {
    const line = { config: { ...options }, options() { return this.config; }, applyOptions: (patch) => { mergeOptions(line.config, patch); this.chart.invalidate(); } };
    this.lines.add(line); this.chart.invalidate(); return line;
  }
  removePriceLine(line) { this.lines.delete(line); this.chart.invalidate(); }
  barsInLogicalRange(range) { return { barsBefore: range.from, barsAfter: this.points.length - range.to - 1, from: this.chart.time.logicalToTime(range.from), to: this.chart.time.logicalToTime(range.to) }; }
}

class Chart {
  constructor(host, options) {
    this.host = host; this.series = []; this.paneList = []; this.times = []; this.timesDirty = false;
    this.width = host.clientWidth || 800; this.height = host.clientHeight || 400;
    this.config = mergeOptions({
      layout: { background: { type: 'solid', color: '#0f1012' }, textColor: '#aaa', fontSize: 12, fontFamily: 'sans-serif', panes: { separatorColor: '#25282e' } },
      grid: { vertLines: { visible: true, color: '#22262c' }, horzLines: { visible: true, color: '#22262c' } },
      rightPriceScale: { visible: true }, leftPriceScale: { visible: false },
      timeScale: { rightOffset: 6, barSpacing: 8, minBarSpacing: 0.5 },
      crosshair: { mode: 0, vertLine: { visible: true, color: '#727985', style: 2, labelBackgroundColor: '#343944' }, horzLine: { visible: true, color: '#727985', style: 2, labelBackgroundColor: '#343944' } },
      localization: {}, handleScroll: true, handleScale: true,
    }, options);
    this.crosshairListeners = new Set(); this.clickListeners = new Set(); this.pointers = new Map();
    this.crosshair = null; this.crosshairActive = false; this.longPressTimer = null; this.lastTouchId = null;
    this.root = document.createElement('div'); this.root.className = 'tr-chart-engine'; this.root.dataset.engine = 'tradereplay';
    Object.assign(this.root.style, {
      position: 'relative', width: '100%', height: '100%', overflow: 'hidden',
      touchAction: 'none', userSelect: 'none', webkitUserSelect: 'none', webkitTouchCallout: 'none',
    });
    host.append(this.root); this.time = new TimeScale(this);
    this.timeCanvas = document.createElement('canvas');
    Object.assign(this.timeCanvas.style, { position: 'absolute', bottom: '0', left: '0', width: '100%', height: '28px', pointerEvents: 'none' });
    this.root.append(this.timeCanvas);
    this.events = new AbortController(); this.fullDirty = true; this.overlayDirty = true;
    this.stats = { frames: 0, baseFrames: 0, lastRenderMs: 0, maxRenderMs: 0 };
    this.bindGestures();
    this.observer = new ResizeObserver(() => {
      const width = host.clientWidth, height = host.clientHeight;
      if (width > 0 && height > 0 && (width !== this.width || height !== this.height)) {
        this.width = width; this.height = height; this.rect = null; this.invalidate();
      }
    });
    this.observer.observe(host);
    this.ensurePane(0); this.invalidate();
  }
  ensurePane(index) { while (this.paneList.length <= index) this.paneList.push(new Pane(this)); return this.paneList[index]; }
  panes() { return this.paneList; }
  options() { return this.config; }
  timeScale() { return this.time; }
  scaleFor(pane, id) {
    if (!pane.scales.has(id)) {
      const scale = new PriceScale(this, pane, id);
      mergeOptions(scale.config, this.config[id === 'left' ? 'leftPriceScale' : 'rightPriceScale']);
      pane.scales.set(id, scale);
    }
    return pane.scales.get(id);
  }
  priceScale(id, paneIndex = 0) { return this.scaleFor(this.ensurePane(paneIndex), id); }
  leftWidth() { return this.config.leftPriceScale.visible ? 76 : 0; }
  rightWidth() { return this.config.rightPriceScale.visible !== false ? 80 : 0; }
  primaryPriceSeries(pane, preferredSide = null) {
    if (!pane) return null;
    const list = pane.series().filter((s) => s.config.visible !== false && s.points?.length);
    const isPrice = (s) => s.config.priceFormat?.type !== 'volume' && s.config.priceScaleId !== 'wl-future' && s.config.priceScaleId !== 'volume';
    const isPrimaryKind = (s) => s.kind === CandlestickSeries || s.kind === BarSeries || s.kind === LineSeries || s.kind === AreaSeries || s.kind === BaselineSeries;
    if (preferredSide) {
      const exact = list.find((s) => isPrice(s) && s.config.priceScaleId === preferredSide && isPrimaryKind(s))
        || list.find((s) => isPrice(s) && s.config.priceScaleId === preferredSide);
      if (exact) return exact;
    }
    return list.find((s) => isPrice(s) && (s.config.priceScaleId === 'right' || !s.config.priceScaleId) && (s.kind === CandlestickSeries || s.kind === BarSeries))
      || list.find((s) => isPrice(s) && (s.config.priceScaleId === 'right' || s.config.priceScaleId === 'left') && isPrimaryKind(s))
      || list.find((s) => isPrice(s) && (s.config.priceScaleId === 'right' || s.config.priceScaleId === 'left'))
      || list.find((s) => isPrice(s))
      || list[0]
      || pane.series().find((s) => s.config.visible !== false)
      || null;
  }
  addSeries(kind, options = {}, paneIndex = 0) {
    const series = new Series(this, this.ensurePane(paneIndex), kind, options);
    this.series.push(series); this.invalidate(); return series;
  }
  removeSeries(series) {
    for (const primitive of series.primitives) primitive.detached?.();
    this.series = this.series.filter((item) => item !== series);
    this.paneList = this.paneList.filter((pane, index) => {
      if (index === 0 || pane.preserve || pane.series().length) return true;
      pane.element.remove(); return false;
    });
    this.timesDirty = true; this.invalidate();
  }
  applyOptions(options) {
    mergeOptions(this.config, options);
    for (const pane of this.paneList) {
      for (const side of ['left', 'right']) if (options[`${side}PriceScale`]) this.scaleFor(pane, side).applyOptions(options[`${side}PriceScale`]);
    }
    if (this.config.crosshair.mode === 2) this.clearCrosshairPosition();
    if (this.config.handleScroll === false) this.cancelLongPress();
    if (this.config.handleScroll === false && this.config.handleScale === false) this.clearPointers();
    this.invalidate();
  }
  resize(width, height) { this.width = width; this.height = height; this.invalidate(); }
  syncTimes() {
    if (!this.timesDirty) return;
    this.timesDirty = false;
    const old = this.times, first = old[0], last = old.at(-1);
    // Fast path: avoid Set/sort allocations when one primary series drives the timeline or all series share it.
    let primary = null;
    for (const s of this.series) if (s.times.length > (primary?.times.length || 0)) primary = s;
    let merged = primary ? primary.times : [];
    if (this.series.length > 1 && primary) {
      let allSubset = true;
      for (const s of this.series) {
        if (s === primary || !s.times.length) continue;
        if (s.times.length !== primary.times.length || s.times[0] !== primary.times[0] || s.times.at(-1) !== primary.times.at(-1)) {
          allSubset = false; break;
        }
      }
      if (!allSubset) {
        const set = new Set(primary.times);
        for (const s of this.series) if (s !== primary) for (let i = 0; i < s.times.length; i++) set.add(s.times[i]);
        merged = Array.from(set).sort((a, b) => a - b);
      } else {
        merged = primary.times.slice();
      }
    } else if (primary) {
      merged = primary.times.slice();
    }
    this.times = merged;
    let step = this.barInterval > 0 ? this.barInterval : 60;
    if (!this.barInterval && this.times.length > 1) {
      let min = Infinity;
      for (let i = 1; i < this.times.length; i++) {
        const d = this.times[i] - this.times[i - 1];
        if (d > 0 && d < min) min = d;
      }
      if (Number.isFinite(min)) step = min;
    }
    this.barStep = Math.max(1, step);
    if (this.time.range && old.length && this.times.length) {
      const idx = lowerBound(this.times, first);
      const hasFirst = this.times[idx] === first;
      const shift = hasFirst ? idx : 0;
      const follow = this.time.range.to >= old.length - 2 + (this.config.timeScale.rightOffset || 0);
      const appended = this.times.at(-1) > last ? this.times.length - old.length - shift : 0;
      const delta = shift + (follow ? Math.max(0, appended) : 0);
      if (delta !== 0) {
        this.time.range = { from: this.time.range.from + delta, to: this.time.range.to + delta };
        // Keep active pan/pinch gesture anchored to the same real bars when older history prepends mid-gesture.
        if (this.gesture?.range) {
          this.gesture.range = { from: this.gesture.range.from + delta, to: this.gesture.range.to + delta };
        }
      }
    }
    this.rangeChanged = true;
  }
  invalidate(layer = 'all') {
    if (this.removed) return;
    if (layer === 'all') this.fullDirty = true;
    this.overlayDirty = true;
    if (this.frame == null) this.frame = requestAnimationFrame((time) => this.render(time));
  }
  context(canvas, height) {
    const dpr = dprOf();
    const width = Math.round(this.width * dpr), h = Math.round(height * dpr);
    if (canvas.width !== width || canvas.height !== h) { canvas.width = width; canvas.height = h; }
    const ctx = canvas.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = `${this.config.layout.fontSize}px ${this.config.layout.fontFamily}`;
    ctx.lineCap = 'butt'; ctx.textBaseline = 'middle'; return ctx;
  }
  layout() {
    const total = this.paneList.reduce((sum, pane) => sum + pane.weight, 0);
    const available = Math.max(1, this.height - this.time.height());
    let top = 0;
    for (const pane of this.paneList) {
      pane.top = top; pane.height = available * pane.weight / total;
      pane.element.style.top = `${top}px`; pane.element.style.height = `${pane.height}px`;
      top += pane.height;
    }
    for (const series of this.series) series.priceScale();
    for (const pane of this.paneList) for (const scale of pane.scales.values()) scale.compute();
  }
  render(frameTime) {
    this.frame = null;
    if (this.removed) return;
    const started = performance.now(); this.syncTimes(); this.time.ensureRange();
    if (this.motion) this.advanceMotion(frameTime);
    const full = this.fullDirty; this.fullDirty = false; this.overlayDirty = false;
    if (full) this.layout();
    if (full && this.crosshair?.price != null) {
      const cross = this.crosshair, pane = this.paneList[cross.paneIndex];
      const series = this.primaryPriceSeries(pane);
      if (series) cross.point = { x: this.time.timeToCoordinate(cross.time), y: series.priceToCoordinate(cross.price) };
    }
    if (this.pointerEvent !== undefined) {
      const event = this.pointerEvent; this.pointerEvent = undefined;
      if (this.crosshairActive && this.config.crosshair.mode !== 2) this.applyCrosshairEvent(event);
    }
    if (this.rangeChanged) {
      this.rangeChanged = false;
      const range = this.time.getVisibleLogicalRange();
      for (const fn of this.time.listeners) fn(range);
      for (const fn of this.time.timeListeners) fn(this.time.getVisibleRange());
    }
    for (const pane of this.paneList) {
      if (full) this.paintBase(pane);
      this.paintOverlay(pane);
    }
    this.paintTime();
    if (full) this.stats.baseFrames++;
    this.stats.frames++; this.stats.lastRenderMs = performance.now() - started;
    this.stats.maxRenderMs = Math.max(this.stats.maxRenderMs, this.stats.lastRenderMs);
    if (this.motion || this.fullDirty || this.overlayDirty) this.invalidate(this.fullDirty ? 'all' : 'overlay');
  }
  background(ctx, height) {
    const bg = this.config.layout.background;
    if (bg.type === 'gradient') {
      const gradient = ctx.createLinearGradient(0, 0, 0, height);
      gradient.addColorStop(0, bg.topColor || '#111'); gradient.addColorStop(1, bg.bottomColor || '#08090b'); ctx.fillStyle = gradient;
    } else ctx.fillStyle = bg.color || '#0f1012';
    ctx.fillRect(0, 0, this.width, height);
  }
  target(ctx, pane) {
    return {
      useMediaCoordinateSpace: (fn) => { ctx.save(); fn({ context: ctx, mediaSize: { width: this.time.width(), height: pane.height } }); ctx.restore(); },
      useBitmapCoordinateSpace: (fn) => {
        const dpr = dprOf();
        ctx.save(); ctx.scale(1 / dpr, 1 / dpr);
        fn({ context: ctx, horizontalPixelRatio: dpr, verticalPixelRatio: dpr, bitmapSize: { width: this.time.width() * dpr, height: pane.height * dpr }, mediaSize: { width: this.time.width(), height: pane.height } }); ctx.restore();
      },
    };
  }
  paintPrimitives(ctx, pane, bottom) {
    const target = this.target(ctx, pane);
    for (const series of pane.series()) {
      if (series.config.visible === false) continue;
      for (const primitive of series.primitives) {
        primitive.updateAllViews?.();
        for (const view of primitive.paneViews?.() || []) {
          if ((view.zOrder?.() === 'bottom') === bottom) view.renderer?.()?.draw?.(target);
        }
      }
    }
  }
  paintBase(pane) {
    const ctx = this.context(pane.base, pane.height);
    this.background(ctx, pane.height);
    const left = this.leftWidth(), width = this.time.width();
    ctx.save(); ctx.translate(left, 0); ctx.beginPath(); ctx.rect(0, 0, width, pane.height); ctx.clip();
    this.paintGrid(ctx, pane); this.paintPrimitives(ctx, pane, true);
    for (const watermark of pane.watermarks) this.paintWatermark(ctx, pane, watermark.config);
    for (const series of pane.series()) if (series.config.visible !== false) this.paintSeries(ctx, series);
    ctx.restore(); this.paintAxes(ctx, pane);
    if (pane.paneIndex()) { ctx.fillStyle = this.config.layout.panes.separatorColor; ctx.fillRect(0, 0, this.width, 1); }
  }
  paintGrid(ctx, pane) {
    const width = this.time.width(), grid = this.config.grid;
    ctx.lineWidth = 1; ctx.setLineDash([]);
    if (grid.vertLines.visible !== false) {
      ctx.strokeStyle = grid.vertLines.color;
      const step = Math.max(1, Math.ceil(110 / this.time.spacing()));
      const range = this.time.getVisibleLogicalRange();
      if (range) for (let i = Math.ceil(range.from / step) * step; i <= range.to; i += step) {
        const x = Math.round(this.time.logicalToCoordinate(i)) + 0.5;
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, pane.height); ctx.stroke();
      }
    }
    if (grid.horzLines.visible !== false) {
      ctx.strokeStyle = grid.horzLines.color;
      for (let y = 45; y < pane.height; y += 65) { ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(width, y + 0.5); ctx.stroke(); }
    }
  }
  paintSeries(ctx, series) {
    const [from, to] = series.visibleIndexes(), options = series.config;
    const spacing = this.time.spacing(), body = Math.max(1, Math.min(70, spacing * 0.72));
    if (series.kind === CandlestickSeries || series.kind === BarSeries || series.kind === HistogramSeries) {
      // At extreme zoom-out combine all candles sharing a pixel, preserving OHLC extrema.
      const wickBuckets = new Map();
      const bodyBuckets = new Map();
      const borderBuckets = new Map();
      const half = body / 2;
      const pushRect = (map, color, x, y, w, h) => {
        let list = map.get(color);
        if (!list) { list = []; map.set(color, list); }
        list.push(x, y, w, h);
      };
      const pushLine = (map, color, x1, y1, x2, y2) => {
        let list = map.get(color);
        if (!list) { list = []; map.set(color, list); }
        list.push(x1, y1, x2, y2);
      };
      let bucket = null;
      const baseCoord = series.kind === HistogramSeries ? series.priceToCoordinate(options.base ?? 0) : 0;
      const collect = (point, x) => {
        if (!point || !finite(valueOf(point))) return;
        if (series.kind === HistogramSeries) {
          const y = series.priceToCoordinate(point.value);
          pushRect(bodyBuckets, point.color || options.color, Math.round(x - half), Math.min(y, baseCoord), body, Math.max(1, Math.abs(y - baseCoord)));
          return;
        }
        const up = point.close >= point.open;
        const color = up ? (point.color || options.upColor) : (point.color || options.downColor);
        const open = series.priceToCoordinate(point.open), close = series.priceToCoordinate(point.close);
        const high = series.priceToCoordinate(point.high), low = series.priceToCoordinate(point.low);
        if (options.wickVisible !== false || series.kind === BarSeries) {
          const wc = up ? (point.wickColor || options.wickUpColor || color) : (point.wickColor || options.wickDownColor || color);
          pushLine(wickBuckets, wc, x, high, x, low);
        }
        if (series.kind === BarSeries) {
          pushLine(wickBuckets, color, x - half, open, x, open);
          pushLine(wickBuckets, color, x, close, x + half, close);
        } else {
          const y = Math.min(open, close), h = Math.max(1, Math.abs(open - close)), bx = Math.round(x - half), bw = Math.max(1, body);
          if (color !== 'transparent') pushRect(bodyBuckets, color, bx, y, bw, h);
          if (options.borderVisible !== false) {
            const bc = point.borderColor || (up ? options.borderUpColor : options.borderDownColor) || color;
            pushRect(borderBuckets, bc, bx + 0.5, y + 0.5, Math.max(0, bw - 1), Math.max(0, h - 1));
          }
        }
      };
      for (let i = from; i < to; i++) {
        const point = series.points[i], x = this.time.timeToCoordinate(point.time);
        if (spacing < 1 && series.kind !== HistogramSeries && finite(point.close)) {
          const pixel = Math.round(x);
          if (bucket?.x === pixel) { bucket.point.high = Math.max(bucket.point.high, point.high); bucket.point.low = Math.min(bucket.point.low, point.low); bucket.point.close = point.close; }
          else { if (bucket) collect(bucket.point, bucket.x); bucket = { x: pixel, point: { ...point } }; }
        } else collect(point, x);
      }
      if (bucket) collect(bucket.point, bucket.x);
      ctx.lineWidth = 1; ctx.setLineDash([]);
      for (const [color, segs] of wickBuckets) {
        ctx.strokeStyle = color; ctx.beginPath();
        for (let i = 0; i < segs.length; i += 4) { ctx.moveTo(segs[i], segs[i + 1]); ctx.lineTo(segs[i + 2], segs[i + 3]); }
        ctx.stroke();
      }
      for (const [color, rects] of bodyBuckets) {
        ctx.fillStyle = color; ctx.beginPath();
        for (let i = 0; i < rects.length; i += 4) ctx.rect(rects[i], rects[i + 1], rects[i + 2], rects[i + 3]);
        ctx.fill();
      }
      for (const [color, rects] of borderBuckets) {
        ctx.strokeStyle = color; ctx.beginPath();
        for (let i = 0; i < rects.length; i += 4) ctx.rect(rects[i], rects[i + 1], rects[i + 2], rects[i + 3]);
        ctx.stroke();
      }
    } else {
      const runs = []; let run = [];
      for (let i = from; i < to; i++) {
        const point = series.points[i], value = valueOf(point);
        if (!finite(value)) { if (run.length) runs.push(run); run = []; continue; }
        run.push([this.time.timeToCoordinate(point.time), series.priceToCoordinate(value), point]);
      }
      if (run.length) runs.push(run);
      for (const points of runs) {
        const path = () => {
          ctx.beginPath();
          points.forEach(([x, y], i) => {
            if (!i) ctx.moveTo(x, y);
            else { if (options.lineType === 1) ctx.lineTo(x, points[i - 1][1]); ctx.lineTo(x, y); }
          });
        };
        if (series.kind === AreaSeries || series.kind === BaselineSeries) {
          const baseline = series.kind === BaselineSeries ? series.priceToCoordinate(options.baseValue?.price ?? 0) : paneHeight(series);
          const gradient = ctx.createLinearGradient(0, 0, 0, paneHeight(series));
          gradient.addColorStop(0, options.topColor || options.topFillColor1 || 'rgba(78,140,255,0.35)');
          gradient.addColorStop(1, options.bottomColor || options.bottomFillColor2 || 'rgba(78,140,255,0)');
          if (series.kind === BaselineSeries) {
            for (const upper of [true, false]) {
              ctx.save(); ctx.beginPath(); ctx.rect(0, upper ? 0 : baseline, this.time.width(), upper ? baseline : paneHeight(series) - baseline); ctx.clip();
              path(); ctx.lineTo(points.at(-1)[0], baseline); ctx.lineTo(points[0][0], baseline); ctx.closePath();
              ctx.fillStyle = upper ? (options.topFillColor1 || 'rgba(38,166,154,0.25)') : (options.bottomFillColor1 || 'rgba(239,83,80,0.25)'); ctx.fill(); ctx.restore();
            }
          } else { path(); ctx.lineTo(points.at(-1)[0], baseline); ctx.lineTo(points[0][0], baseline); ctx.closePath(); ctx.fillStyle = gradient; ctx.fill(); }
        }
        if (options.lineVisible !== false) {
          path(); ctx.strokeStyle = options.lineColor || options.color || options.topLineColor || '#4e8cff';
          ctx.lineWidth = options.lineWidth || 2; ctx.setLineDash(DASH[options.lineStyle] || []); ctx.stroke(); ctx.setLineDash([]);
        }
        if (options.pointMarkersVisible) {
          ctx.fillStyle = options.color;
          for (const [x, y] of points) { ctx.beginPath(); ctx.arc(x, y, options.pointMarkersRadius || 2.5, 0, Math.PI * 2); ctx.fill(); }
        }
      }
    }
    this.paintPriceLines(ctx, series);
    for (const layer of series.markerLayers) for (const marker of layer.markers) this.paintMarker(ctx, series, marker);
  }
  paintPriceLines(ctx, series) {
    const options = series.config;
    let last;
    for (let i = series.points.length - 1; i >= 0; i--) if (finite(valueOf(series.points[i]))) { last = series.points[i]; break; }
    const lines = [...series.lines].map((line) => line.config);
    if (last && options.priceLineVisible !== false) lines.push({ price: valueOf(last), color: options.priceLineColor || options.color, lineStyle: options.priceLineStyle ?? 2, lineWidth: 1 });
    for (const line of lines) {
      if (line.lineVisible === false) continue;
      const y = series.priceToCoordinate(line.price); if (!finite(y)) continue;
      ctx.strokeStyle = line.color || options.color; ctx.lineWidth = line.lineWidth || 1; ctx.setLineDash(DASH[line.lineStyle] || []);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(this.time.width(), y); ctx.stroke(); ctx.setLineDash([]);
      if (line.title) { ctx.fillStyle = line.color; ctx.textAlign = 'right'; ctx.fillText(line.title, this.time.width() - 6, y - 9); }
    }
  }
  paintAxes(ctx, pane) {
    const layout = this.config.layout;
    for (const side of ['left', 'right']) {
      const scale = this.scaleFor(pane, side), width = scale.width(); if (!width) continue;
      const series = this.primaryPriceSeries(pane, side) || pane.series().find((series) => series.priceScale() === scale && series.config.visible !== false);
      const start = side === 'left' ? 0 : this.width - width;
      ctx.strokeStyle = this.config[`${side}PriceScale`].borderColor || '#292d34'; ctx.lineWidth = 1; ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(side === 'left' ? width - 0.5 : start + 0.5, 0); ctx.lineTo(side === 'left' ? width - 0.5 : start + 0.5, pane.height); ctx.stroke();
      if (!series) continue;
      const low = Math.min(scale.coordinateToPrice(20), scale.coordinateToPrice(pane.height - 20));
      const high = Math.max(scale.coordinateToPrice(20), scale.coordinateToPrice(pane.height - 20));
      const step = niceStep(high - low, Math.max(2, pane.height / 65));
      ctx.fillStyle = layout.textColor; ctx.textAlign = side === 'left' ? 'right' : 'left';
      let count = 0;
      for (let price = Math.ceil(low / step) * step; price <= high && count++ < 100; price += step) {
        const y = scale.priceToCoordinate(price);
        const text = scale.config.mode === 2 ? `${scale.transform(price).toFixed(2)}%` : series.format(price);
        ctx.fillText(text, side === 'left' ? width - 7 : start + 7, y, width - 12);
      }
    }
  }
  label(ctx, y, text, background, side = 'right', textColor = '#fff') {
    const width = side === 'left' ? this.leftWidth() : this.rightWidth(); if (!width || !finite(y)) return;
    const x = side === 'left' ? 0 : this.width - width;
    y = clamp(y, 9, ctx.canvas.height / dprOf() - 9);
    ctx.fillStyle = background || '#343944'; ctx.fillRect(x, y - 9, width, 18);
    ctx.fillStyle = textColor; ctx.textAlign = side === 'left' ? 'right' : 'left';
    ctx.fillText(String(text), side === 'left' ? width - 6 : x + 6, y, width - 10);
  }
  paintOverlay(pane) {
    const ctx = this.context(pane.overlay, pane.height); ctx.clearRect(0, 0, this.width, pane.height);
    ctx.save(); ctx.translate(this.leftWidth(), 0); ctx.beginPath(); ctx.rect(0, 0, this.time.width(), pane.height); ctx.clip();
    this.paintPrimitives(ctx, pane, false);
    const cross = this.crosshair;
    if (cross?.point && this.config.crosshair.mode !== 2) {
      const { vertLine, horzLine } = this.config.crosshair;
      if (vertLine.visible !== false) this.stroke(ctx, cross.point.x, 0, cross.point.x, pane.height, this.crosshairActive ? { ...vertLine, style: LineStyle.Dotted } : vertLine);
      if (cross.paneIndex === pane.paneIndex() && horzLine.visible !== false) this.stroke(ctx, 0, cross.point.y, this.time.width(), cross.point.y, this.crosshairActive ? { ...horzLine, style: LineStyle.Dotted } : horzLine);
      if (cross.paneIndex === pane.paneIndex() && this.crosshairActive) {
        ctx.beginPath(); ctx.arc(cross.point.x, cross.point.y, 4, 0, Math.PI * 2);
        ctx.fillStyle = this.config.crosshair.horzLine.labelBackgroundColor || '#343944'; ctx.fill();
        ctx.strokeStyle = this.config.layout.textColor; ctx.lineWidth = 1; ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cross.point.x - 2, cross.point.y); ctx.lineTo(cross.point.x + 2, cross.point.y);
        ctx.moveTo(cross.point.x, cross.point.y - 2); ctx.lineTo(cross.point.x, cross.point.y + 2); ctx.stroke();
      }
    }
    ctx.restore();
    for (const series of pane.series()) {
      if (series.config.visible === false) continue;
      const side = series.config.priceScaleId === 'left' ? 'left' : 'right';
      const last = series.points.at(-1), value = valueOf(last);
      if (finite(value) && series.config.lastValueVisible !== false) {
        const up = last.close >= last.open;
        this.label(ctx, series.priceToCoordinate(value), series.format(value), series.kind === CandlestickSeries || series.kind === BarSeries ? (up ? series.config.upColor : series.config.downColor) : series.config.color, side);
      }
      for (const line of series.lines) if (line.config.axisLabelVisible !== false) this.label(ctx, series.priceToCoordinate(line.config.price), series.format(line.config.price), line.config.color, side);
      for (const primitive of series.primitives) for (const view of primitive.priceAxisViews?.() || []) {
        if (view.visible?.() !== false) this.label(ctx, view.coordinate(), view.text(), view.backColor?.(), side, view.textColor?.());
      }
    }
    if (cross?.point && cross.paneIndex === pane.paneIndex()) {
      const series = this.primaryPriceSeries(pane);
      if (series && this.config.crosshair.horzLine.labelVisible !== false) {
        const side = series.config.priceScaleId === 'left' ? 'left' : 'right';
        const priceVal = series.coordinateToPrice(cross.point.y);
        if (finite(priceVal)) {
          this.label(ctx, cross.point.y, series.format(priceVal), this.config.crosshair.horzLine.labelBackgroundColor, side);
        }
      }
    }
  }
  stroke(ctx, x1, y1, x2, y2, options) {
    ctx.strokeStyle = options.color; ctx.lineWidth = options.width || 1; ctx.setLineDash(DASH[options.style] || []);
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); ctx.setLineDash([]);
  }
  paintMarker(ctx, series, marker) {
    const time = timestamp(marker.time), point = series.atTime(time); if (!point) return;
    const x = this.time.timeToCoordinate(time); if (x < -20 || x > this.time.width() + 20) return;
    const above = marker.position !== 'belowBar';
    const value = marker.position === 'inBar' ? valueOf(point) : above ? (point.high ?? valueOf(point)) : (point.low ?? valueOf(point));
    const y = series.priceToCoordinate(value) + (marker.position === 'inBar' ? 0 : above ? -14 : 14);
    const r = 4 * (marker.size || 1); ctx.fillStyle = marker.color || '#4e8cff'; ctx.beginPath();
    if (marker.shape === 'circle') ctx.arc(x, y, r, 0, Math.PI * 2);
    else if (marker.shape === 'square') ctx.rect(x - r, y - r, r * 2, r * 2);
    else { const direction = marker.shape === 'arrowDown' ? 1 : -1; ctx.moveTo(x, y + direction * r); ctx.lineTo(x - r, y - direction * r); ctx.lineTo(x + r, y - direction * r); ctx.closePath(); }
    ctx.fill(); if (marker.text) { ctx.textAlign = 'center'; ctx.fillText(marker.text, x, y + (above ? -11 : 11)); }
  }
  paintWatermark(ctx, pane, options) {
    if (options.visible === false) return;
    const lines = options.lines || [], total = lines.reduce((sum, line) => sum + (line.fontSize || 30) * 1.25, 0);
    let y = pane.height / 2 - total / 2;
    for (const line of lines) {
      const size = line.fontSize || 30; ctx.font = `${line.fontStyle || ''} ${size}px ${line.fontFamily || this.config.layout.fontFamily}`;
      ctx.fillStyle = line.color || 'rgba(128,128,128,0.12)'; ctx.textAlign = 'center'; y += size * 0.625;
      ctx.fillText(line.text, this.time.width() / 2, y); y += size * 0.625;
    }
    ctx.font = `${this.config.layout.fontSize}px ${this.config.layout.fontFamily}`;
  }
  latestCandleBadge(ctx, tickFmt, timeVisible, secondsVisible, minAxisX, maxAxisX) {
    if (this.config.timeScale.lastCandleTimeVisible === false || !this.times.length) return null;
    const series = this.primaryPriceSeries(this.paneList[0]);
    if (!series) return null;
    let lastPoint = null, lastTime = null;
    for (let i = series.points.length - 1; i >= 0; i--) {
      const point = series.points[i];
      if (finite(valueOf(point))) {
        lastPoint = point;
        lastTime = timestamp(point.time);
        break;
      }
    }
    if (!finite(lastTime)) return null;
    const coord = this.time.timeToCoordinate(lastTime);
    const x = coord == null ? NaN : minAxisX + coord;
    if (!finite(x) || x < minAxisX || x > maxAxisX) return null;
    const date = new Date(lastTime * 1000);
    const tickType = timeVisible ? (secondsVisible ? 4 : 3) : 2;
    const text = tickFmt?.(lastTime, tickType) || (timeVisible ? date.toISOString().slice(11, secondsVisible ? 19 : 16) : date.toISOString().slice(0, 10));
    if (!text) return null;
    const isSolid = (color) => typeof color === 'string' && color.trim() !== '' && color !== 'transparent' && !/rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0(?:\.0+)?\s*\)/i.test(color);
    let bg = this.config.crosshair.vertLine.labelBackgroundColor || '#343944';
    if (series.kind === CandlestickSeries || series.kind === BarSeries) {
      const up = lastPoint.close >= lastPoint.open;
      const color = up
        ? (isSolid(series.config.upColor) ? series.config.upColor : isSolid(series.config.borderUpColor) ? series.config.borderUpColor : series.config.wickUpColor)
        : (isSolid(series.config.downColor) ? series.config.downColor : isSolid(series.config.borderDownColor) ? series.config.borderDownColor : series.config.wickDownColor);
      if (isSolid(color)) bg = color;
    } else if (isSolid(series.config.color)) {
      bg = series.config.color;
    } else if (isSolid(series.config.lineColor)) {
      bg = series.config.lineColor;
    }
    const baseFont = `${this.config.layout.fontSize}px ${this.config.layout.fontFamily}`;
    const font = `600 ${Math.max(10, this.config.layout.fontSize - 1)}px ${this.config.layout.fontFamily}`;
    ctx.font = font;
    const width = Math.min(this.time.width(), ctx.measureText(text).width + 12);
    ctx.font = baseFont;
    const left = clamp(x - width / 2, minAxisX, Math.max(minAxisX, maxAxisX - width));
    return { x, left, width, right: left + width, text, bg, font, baseFont };
  }
  paintTime() {
    const ctx = this.context(this.timeCanvas, 28); this.background(ctx, 28);
    const range = this.time.getVisibleLogicalRange(); if (!range) return;
    ctx.fillStyle = this.config.layout.textColor; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.strokeStyle = this.config.timeScale.borderColor || '#292d34'; ctx.beginPath(); ctx.moveTo(0, 0.5); ctx.lineTo(this.width, 0.5); ctx.stroke();
    const step = Math.max(1, Math.ceil(105 / this.time.spacing()));
    const n = this.times.length;
    const endIdx = Math.ceil(range.to);
    const startIdx = Math.max(0, Math.ceil(range.from / step) * step);
    const timeAt = (idx) => (idx >= 0 && idx < n ? this.times[idx] : this.time.logicalToTime(idx));
    const timeVisible = this.config.timeScale.timeVisible;
    const secondsVisible = this.config.timeScale.secondsVisible;
    const tickFmt = this.config.timeScale.tickMarkFormatter;
    const tickTypeAt = this.config.timeScale.tickTypeAt;
    const futureStart = this.futureStartTime;
    const minAxisX = this.leftWidth();
    const maxAxisX = this.width - this.rightWidth();
    const minX = minAxisX + 24;
    const maxX = maxAxisX - 24;
    const lastBadge = this.latestCandleBadge(ctx, tickFmt, timeVisible, secondsVisible, minAxisX, maxAxisX);
    if (n > 0) {
      const placed = lastBadge ? [[lastBadge.left - 2, lastBadge.right + 2]] : [];
      const ticks = [];
      for (let i = startIdx; i <= endIdx; i += step) {
        const time = timeAt(i);
        if (!finite(time)) continue;
        const previous = timeAt(i - step);
        const date = new Date(time * 1000);
        const prevDate = finite(previous) ? new Date(previous * 1000) : date;
        const tickType = tickTypeAt
          ? tickTypeAt(time, finite(previous) ? previous : null, timeVisible, secondsVisible)
          : (!finite(previous) ? 2 : date.getUTCFullYear() !== prevDate.getUTCFullYear() ? 0 : date.getUTCMonth() !== prevDate.getUTCMonth() ? 1 : date.getUTCDate() !== prevDate.getUTCDate() || !timeVisible ? 2 : secondsVisible ? 4 : 3);
        const label = tickFmt?.(time, tickType) || (timeVisible ? date.toISOString().slice(11, secondsVisible ? 19 : 16) : date.toISOString().slice(0, 10));
        const x = minAxisX + this.time.logicalToCoordinate(i);
        if (x > minX && x < maxX) {
          const w = ctx.measureText(label).width;
          ticks.push({ i, x, label, tickType, half: w / 2 + 5, isFuture: futureStart != null ? time >= futureStart : i >= n });
        }
      }
      // Prefer date/month/year boundary ticks if adjacent labels would collide.
      const ordered = ticks.slice().sort((a, b) => (a.tickType < 3 ? 0 : 1) - (b.tickType < 3 ? 0 : 1) || a.x - b.x);
      for (const tk of ordered) {
        const l = tk.x - tk.half, r = tk.x + tk.half;
        if (placed.some(([pl, pr]) => l < pr && r > pl)) continue;
        placed.push([l, r]);
        if (tk.isFuture) ctx.globalAlpha = 0.68;
        ctx.fillText(tk.label, tk.x, 14);
        if (tk.isFuture) ctx.globalAlpha = 1;
      }
    }
    // Date/time pills for selected drawings' corner anchors (Corner A / Corner B)
    const pillBoxes = lastBadge ? [[lastBadge.left - 2, lastBadge.right + 2]] : [];
    const cross = this.crosshair;
    const crossText = cross?.time != null && cross.point != null && this.config.crosshair.vertLine.labelVisible !== false
      && finite(minAxisX + cross.point.x) && (minAxisX + cross.point.x) >= minAxisX && (minAxisX + cross.point.x) <= maxAxisX
      ? (this.config.localization.timeFormatter ? this.config.localization.timeFormatter(cross.time) : new Date(cross.time * 1000).toISOString().slice(0, 16).replace('T', ' '))
      : null;
    if (crossText) {
      ctx.font = `${this.config.layout.fontSize}px ${this.config.layout.fontFamily}`;
      const cw = Math.min(this.time.width(), ctx.measureText(crossText).width + 14);
      const cl = clamp(minAxisX + cross.point.x - cw / 2, minAxisX, Math.max(minAxisX, maxAxisX - cw));
      pillBoxes.push([cl - 2, cl + cw + 2]);
    }
    if (lastBadge) {
      ctx.fillStyle = lastBadge.bg;
      if (typeof ctx.roundRect === 'function') {
        ctx.beginPath();
        ctx.roundRect(lastBadge.left, 3, lastBadge.width, 22, 4);
        ctx.fill();
      } else {
        ctx.fillRect(lastBadge.left, 3, lastBadge.width, 22);
      }
      const tickX = Math.round(clamp(lastBadge.x, lastBadge.left + 2, lastBadge.left + lastBadge.width - 2)) + 0.5;
      ctx.strokeStyle = lastBadge.bg;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(tickX, 0);
      ctx.lineTo(tickX, 4);
      ctx.stroke();
      ctx.lineWidth = 1;
      ctx.font = lastBadge.font;
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(lastBadge.text, lastBadge.left + lastBadge.width / 2, 14);
      ctx.font = lastBadge.baseFont;
    }
    for (const series of this.series) {
      if (series.config.visible === false) continue;
      for (const primitive of series.primitives) {
        for (const view of primitive.timeAxisViews?.() || []) {
          if (view.visible?.() === false) continue;
          const text = String(view.text?.() || '');
          if (!text) continue;
          const relX = view.coordinate?.();
          if (!finite(relX)) continue;
          const x = minAxisX + relX;
          if (x < minAxisX - 2 || x > maxAxisX + 2) continue;
          ctx.font = '600 10.5px -apple-system, "Segoe UI", Roboto, sans-serif';
          const boxWidth = Math.min(Math.max(40, this.time.width()), ctx.measureText(text).width + 14);
          const left = clamp(x - boxWidth / 2, minAxisX, Math.max(minAxisX, maxAxisX - boxWidth));
          const right = left + boxWidth;
          if (pillBoxes.some(([pl, pr]) => left < pr && right > pl)) continue;
          pillBoxes.push([left - 2, right + 2]);
          ctx.fillStyle = view.backColor?.() || '#2962FF';
          const r = 4, y = 2, h = 23;
          ctx.beginPath();
          ctx.roundRect ? ctx.roundRect(left, y, boxWidth, h, r) : ctx.rect(left, y, boxWidth, h);
          ctx.fill();
          ctx.fillStyle = view.textColor?.() || '#FFFFFF';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(text, left + boxWidth / 2, y + h / 2);
        }
      }
    }
    ctx.font = `${this.config.layout.fontSize}px ${this.config.layout.fontFamily}`;
    if (crossText) {
      const x = minAxisX + cross.point.x;
      const boxWidth = Math.min(this.time.width(), ctx.measureText(crossText).width + 14);
      const left = clamp(x - boxWidth / 2, minAxisX, Math.max(minAxisX, maxAxisX - boxWidth));
      ctx.fillStyle = this.config.crosshair.vertLine.labelBackgroundColor || '#343944';
      ctx.fillRect(left, 1, boxWidth, 26);
      ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(crossText, left + boxWidth / 2, 14);
    }
  }
  crosshairParam(event) {
    if (!event) return { point: undefined, time: undefined, seriesData: new Map(), sourceEvent: event };
    this.rect ||= this.root.getBoundingClientRect();
    const x = event.clientX - this.rect.left - this.leftWidth(), y = event.clientY - this.rect.top;
    const pane = this.paneList.find((pane) => y >= pane.top && y < pane.top + pane.height);
    if (!pane || x < 0 || x > this.time.width()) return { point: undefined, seriesData: new Map(), sourceEvent: event };
    const logical = Math.round(this.time.coordinateToLogical(x)), time = this.time.logicalToTime(logical);
    const seriesData = new Map();
    for (const series of this.series) { const point = series.atTime(time); if (point) seriesData.set(series, point); }
    const series = this.primaryPriceSeries(pane);
    return { point: { x, y: y - pane.top }, price: series?.coordinateToPrice(y - pane.top), time, logical, paneIndex: pane.paneIndex(), seriesData, sourceEvent: event.sourceEvent || event };
  }
  subscribeCrosshairMove(fn) { this.crosshairListeners.add(fn); }
  unsubscribeCrosshairMove(fn) { this.crosshairListeners.delete(fn); }
  subscribeClick(fn) { this.clickListeners.add(fn); }
  unsubscribeClick(fn) { this.clickListeners.delete(fn); }
  setCrosshairPosition(price, time, series) {
    const point = { x: this.time.timeToCoordinate(time), y: series.priceToCoordinate(price) };
    const seriesData = new Map(); for (const item of this.series) { const value = item.atTime(timestamp(time)); if (value) seriesData.set(item, value); }
    this.crosshair = { point, price, time, logical: this.time.timeToLogical(time), seriesData, paneIndex: series.pane.paneIndex() };
    for (const fn of this.crosshairListeners) fn(this.crosshair); this.invalidate('overlay');
  }
  setDrawingCrosshair(active) {
    this.drawingCrosshair = active;
    this.motion = null;
    this.clearPointers();
    if (active) {
      this.crosshairActive = true;
      const pane = this.paneList[0];
      if (!this.crosshair?.point || this.crosshair.paneIndex !== 0) {
        this.moveCrosshair({ x: this.time.width() / 2, y: (pane?.height || this.height - 28) / 2 }, 0);
      }
    } else {
      this.clearCrosshairPosition();
    }
    this.invalidate('overlay');
  }
  moveCrosshair(point, paneIndex = 0, sourceEvent = null) {
    const pane = this.paneList[paneIndex];
    if (!pane) return;
    this.rect ||= this.root.getBoundingClientRect();
    this.applyCrosshairEvent({
      clientX: this.rect.left + this.leftWidth() + clamp(point.x, 0, this.time.width()),
      clientY: this.rect.top + pane.top + clamp(point.y, 0, Math.max(0, pane.height - 1)),
      sourceEvent,
    });
    this.invalidate('overlay');
  }
  flushCrosshair() {
    if (this.pointerEvent === undefined) return;
    const event = this.pointerEvent; this.pointerEvent = undefined;
    this.applyCrosshairEvent(event);
  }
  clearPointers() {
    this.cancelLongPress();
    const ids = [...this.pointers.keys()];
    this.pointers.clear();
    this.gesture = null;
    this.lastTouchId = null;
    for (const id of ids) if (this.root.hasPointerCapture(id)) this.root.releasePointerCapture(id);
  }
  pruneTouchPointers(keepId = null) {
    for (const [id, ptr] of this.pointers) {
      if (ptr.type === 'touch' && id !== keepId) this.pointers.delete(id);
    }
    if (!this.pointers.size) {
      this.cancelLongPress();
      this.gesture = null;
      this.lastTouchId = null;
    } else if (this.pointers.size === 1 && keepId != null && this.gesture?.distance) {
      const p = this.pointers.get(keepId);
      const range = this.time.getVisibleLogicalRange();
      delete this.gesture.distance;
      delete this.gesture.mid;
      if (p && range) {
        this.gesture.range = range;
        this.gesture.x = p.x; this.gesture.y = p.y; this.gesture.lastX = p.x;
      }
      this.gesture.crosshairLock = this.crosshairActive && !this.gesture.axis;
      this.gesture.multi = !!this.gesture.pinched;
      this.lastTouchId = keepId;
      if (this.crosshair?.point && p) this.gesture.cursor = { ...this.crosshair.point, paneIndex: this.crosshair.paneIndex, x0: p.x, y0: p.y };
    }
  }
  cancelLongPress() {
    if (this.longPressTimer == null) return;
    clearTimeout(this.longPressTimer);
    this.longPressTimer = null;
  }
  applyCrosshairEvent(event) {
    const param = this.crosshairParam(event);
    this.crosshair = param.point ? param : null;
    for (const fn of this.crosshairListeners) fn(param);
  }
  clearCrosshairPosition() {
    this.crosshairActive = false; this.pointerEvent = undefined; this.crosshair = null;
    for (const fn of this.crosshairListeners) fn({ seriesData: new Map() }); this.invalidate('overlay');
  }
  bindGestures() {
    const signal = this.events.signal;
    this.root.addEventListener('contextmenu', (event) => event.preventDefault(), { signal });
    this.root.addEventListener('pointerdown', (event) => {
      if (event.defaultPrevented || event.button > 0) return;
      // Drawing tools consume pointerup, so they must not leave chart pointers captured or tracked.
      if (this.config.handleScroll === false && this.config.handleScale === false) return;
      this.cancelLongPress();
      this.motion = null; this.rect = this.root.getBoundingClientRect();
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, type: event.pointerType });
      if (event.pointerType === 'touch') this.lastTouchId = event.pointerId;
      try { this.root.setPointerCapture(event.pointerId); } catch { /* synthetic or stale pointer */ }
      const range = this.time.getVisibleLogicalRange(); if (!range) return;
      const gesture = this.gesture = {
        range, x: event.clientX, y: event.clientY, time: performance.now(), lastX: event.clientX,
        velocity: 0, moved: false, maxDist: 0, tapSlop: event.pointerType === 'touch' ? 20 : 4,
        crosshairLock: false, activatedCrosshair: false, event, startEvent: event,
      };
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()]; this.gesture.distance = Math.hypot(a.x - b.x, a.y - b.y); this.gesture.mid = (a.x + b.x) / 2 - this.rect.left - this.leftWidth();
        gesture.multi = true;
      }
      const localX = event.clientX - this.rect.left, localY = event.clientY - this.rect.top;
      const pane = this.paneList.find((p) => localY >= p.top && localY < p.top + p.height);
      if (localX >= this.width - this.rightWidth() || localX < this.leftWidth()) {
        const scale = pane && this.scaleFor(pane, localX < this.leftWidth() ? 'left' : 'right');
        if (scale) gesture.axis = { scale, low: scale.low, high: scale.high };
      } else if (pane && this.config.handleScroll !== false) {
        if (this.crosshairActive && this.pointers.size === 1) {
          this.flushCrosshair();
          gesture.crosshairLock = true;
          if (this.crosshair?.point) gesture.cursor = { ...this.crosshair.point, paneIndex: this.crosshair.paneIndex, x0: event.clientX, y0: event.clientY };
        } else {
          const scale = pane.scales.get('right') || pane.scales.get('left') || [...pane.scales.values()][0];
          if (scale) {
            const margins = scale.config.scaleMargins || {};
            gesture.price = { scale, low: scale.low, high: scale.high, autoScale: scale.config.autoScale,
              height: Math.max(1, pane.height * (1 - (margins.top ?? 0.1) - (margins.bottom ?? 0.1))) };
          }
          if (this.pointers.size === 1 && this.config.crosshair.mode !== 2) {
            this.longPressTimer = setTimeout(() => {
              this.longPressTimer = null;
              if (this.removed || this.gesture !== gesture || this.pointers.size !== 1 || gesture.axis || this.config.crosshair.mode === 2) return;
              if (gesture.maxDist > gesture.tapSlop) return;
              // Restore any tiny sub-slop tremor so the chart freezes where long-press began.
              this.motion = null;
              this.time.setVisibleLogicalRange(gesture.range);
              if (gesture.price) {
                gesture.price.scale.config.autoScale = gesture.price.autoScale;
                gesture.price.scale.low = gesture.price.low;
                gesture.price.scale.high = gesture.price.high;
              }
              this.crosshairActive = true;
              gesture.crosshairLock = true;
              gesture.activatedCrosshair = true;
              this.pointerEvent = undefined;
              this.applyCrosshairEvent(gesture.startEvent);
              if (this.crosshair?.point) gesture.cursor = { ...this.crosshair.point, paneIndex: this.crosshair.paneIndex, x0: gesture.startEvent.clientX, y0: gesture.startEvent.clientY };
              this.invalidate('overlay');
            }, 380);
          }
        }
      }
    }, { signal });
    this.root.addEventListener('pointermove', (event) => {
      if (this.pointers.has(event.pointerId)) this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, type: event.pointerType });
      const gesture = this.gesture;
      if (gesture && this.pointers.has(event.pointerId)) {
        gesture.event = event;
        const dist = Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y);
        if (dist > gesture.maxDist) gesture.maxDist = dist;
        if (dist > 3) gesture.moved = true;
        if (dist > gesture.tapSlop) this.cancelLongPress();
        if (this.pointers.size === 2 && this.config.handleScale !== false) {
          this.cancelLongPress();
          this.pointerEvent = undefined;
          const [a, b] = [...this.pointers.values()];
          const rawDistance = Math.hypot(a.x - b.x, a.y - b.y);
          const tw = Math.max(1, this.time.width());
          const mid = clamp((a.x + b.x) / 2 - this.rect.left - this.leftWidth(), 0, tw);
          if (!gesture.distance) {
            gesture.distance = Math.max(24, rawDistance);
            gesture.mid = mid;
            gesture.range = this.time.getVisibleLogicalRange() || gesture.range;
          }
          gesture.pinched = true;
          gesture.multi = true;
          const minDistance = Math.min(gesture.distance, 24);
          const distance = Math.max(minDistance, rawDistance);
          const span = this.limitSpan((gesture.range.to - gesture.range.from) * gesture.distance / distance);
          const anchor = gesture.range.from + gesture.mid / tw * (gesture.range.to - gesture.range.from);
          this.time.setVisibleLogicalRange({ from: anchor - mid / tw * span, to: anchor + (1 - mid / tw) * span });
        } else if (gesture.axis && this.config.handleScale !== false) {
          const { scale, low, high } = gesture.axis, factor = Math.exp((event.clientY - gesture.y) / 150), mid = (low + high) / 2;
          scale.config.autoScale = false; scale.low = mid - (high - low) / 2 * factor; scale.high = mid + (high - low) / 2 * factor; this.invalidate();
        } else if (gesture.crosshairLock && this.pointers.size === 1) {
          if (event.pointerType === 'touch' && gesture.cursor) {
            const cursor = gesture.cursor, pane = this.paneList[cursor.paneIndex];
            this.pointerEvent = {
              clientX: this.rect.left + this.leftWidth() + clamp(cursor.x + event.clientX - cursor.x0, 0, this.time.width()),
              clientY: this.rect.top + pane.top + clamp(cursor.y + event.clientY - cursor.y0, 0, Math.max(0, pane.height - 1)),
              sourceEvent: event,
            };
          } else this.pointerEvent = event;
          this.invalidate('overlay');
        } else if (this.config.handleScroll !== false && this.pointers.size === 1 && dist > gesture.tapSlop) {
          const tw = Math.max(1, this.time.width());
          const dx = (event.clientX - gesture.x) / tw * (gesture.range.to - gesture.range.from);
          this.time.setVisibleLogicalRange({ from: gesture.range.from - dx, to: gesture.range.to - dx });
          const dy = event.clientY - gesture.y;
          if (gesture.price && Math.abs(dy) > 8) {
            const { scale, low, high, height } = gesture.price;
            const shift = dy * (high - low) / height;
            scale.config.autoScale = false; scale.low = low + shift; scale.high = high + shift;
            this.invalidate();
          }
          const now = performance.now(), dt = Math.max(1, now - gesture.time);
          gesture.velocity = (event.clientX - gesture.lastX) / dt; gesture.lastX = event.clientX; gesture.time = now;
        }
      } else if (this.crosshairActive && !this.pointers.size && !gesture?.axis && event.pointerType !== 'touch') {
        this.pointerEvent = event;
        this.invalidate('overlay');
      }
    }, { signal });
    const release = (event) => {
      if (!this.pointers.has(event.pointerId)) return;
      this.cancelLongPress();
      this.flushCrosshair();
      const gesture = this.gesture; this.pointers.delete(event.pointerId);
      if (this.root.hasPointerCapture(event.pointerId)) this.root.releasePointerCapture(event.pointerId);
      if (gesture && !this.pointers.size) {
        const wasTap = !gesture.multi && gesture.maxDist <= gesture.tapSlop && event.type !== 'pointercancel';
        if (this.crosshairActive) {
          if (wasTap && !gesture.activatedCrosshair && !this.drawingCrosshair) this.clearCrosshairPosition();
        } else {
          if (!gesture.multi && !gesture.moved && event.type !== 'pointercancel') for (const fn of this.clickListeners) fn(this.crosshairParam(event));
          if (!gesture.multi && !gesture.pinched && gesture.moved && !gesture.axis && event.pointerType === 'touch' && this.config.handleScroll !== false && Math.abs(gesture.velocity) > 0.05 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
            this.motion = { velocity: gesture.velocity, time: performance.now() }; this.invalidate();
          }
        }
        this.gesture = null;
      } else if (this.pointers.size === 1) {
        const [id] = [...this.pointers.entries()][0];
        this.lastTouchId = id;
        this.pruneTouchPointers(id);
        if (this.gesture) this.gesture.multi = true;
      }
    };
    const cancelPointer = (event) => release({ pointerId: event.pointerId, pointerType: event.pointerType, clientX: event.clientX, clientY: event.clientY, type: 'pointercancel' });
    const touchCount = () => {
      let n = 0;
      for (const ptr of this.pointers.values()) if (ptr.type === 'touch') n++;
      return n;
    };
    const keepSingleTouch = (touch = null) => {
      if (touchCount() <= 1) return;
      let keep = null;
      if (touch && Number.isFinite(touch.clientX) && Number.isFinite(touch.clientY)) {
        let bestDist = Infinity;
        for (const [id, ptr] of this.pointers) {
          if (ptr.type !== 'touch') continue;
          const d = Math.hypot(ptr.x - touch.clientX, ptr.y - touch.clientY);
          if (d < bestDist) { bestDist = d; keep = id; }
        }
      }
      if (keep == null) {
        keep = this.pointers.has(this.lastTouchId)
          ? this.lastTouchId
          : [...this.pointers.entries()].filter(([, ptr]) => ptr.type === 'touch').at(-1)?.[0] ?? null;
      }
      this.pruneTouchPointers(keep);
    };
    for (const type of ['pointerup', 'pointercancel']) this.root.addEventListener(type, release, { signal });
    this.root.addEventListener('lostpointercapture', cancelPointer, { signal });
    globalThis.window?.addEventListener?.('pointerup', release, { signal });
    globalThis.window?.addEventListener?.('pointercancel', release, { signal });
    globalThis.window?.addEventListener?.('blur', () => this.clearPointers(), { signal });
    let singleTouchMoves = 0;
    document.addEventListener('touchstart', (e) => { singleTouchMoves = e.touches.length; if (e.touches.length === 1) keepSingleTouch(e.touches[0]); }, { signal, capture: true, passive: true });
    document.addEventListener('touchmove', (e) => {
      singleTouchMoves = e.touches.length;
      if (e.touches.length === 1 && touchCount() > 1) {
        const touch = e.touches[0];
        queueMicrotask(() => { if (singleTouchMoves === 1 && touchCount() > 1) keepSingleTouch(touch); });
      }
    }, { signal, capture: true, passive: true });
    for (const type of ['touchend', 'touchcancel']) {
      document.addEventListener(type, (e) => {
        singleTouchMoves = e.touches.length;
        if (e.touches.length === 0) queueMicrotask(() => { if (touchCount()) this.pruneTouchPointers(null); });
      }, { signal, capture: true, passive: true });
    }
    this.root.addEventListener('pointerleave', () => { if (!this.pointers.size) { this.cancelLongPress(); this.rect = null; this.pointerEvent = undefined; } }, { signal });
    this.root.addEventListener('wheel', (event) => {
      if (this.config.handleScale === false) return;
      event.preventDefault(); this.motion = null; this.rect = this.root.getBoundingClientRect();
      const range = this.time.getVisibleLogicalRange(); if (!range) return;
      const tw = Math.max(1, this.time.width());
      const x = clamp(event.clientX - this.rect.left - this.leftWidth(), 0, tw);
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY) && this.config.handleScroll !== false) {
        const delta = event.deltaX / this.time.spacing(); this.time.setVisibleLogicalRange({ from: range.from + delta, to: range.to + delta });
      } else {
        const span = this.limitSpan((range.to - range.from) * Math.exp(clamp(event.deltaY, -100, 100) * 0.002));
        const anchor = range.from + x / tw * (range.to - range.from);
        this.time.setVisibleLogicalRange({ from: anchor - span * x / tw, to: anchor + span * (1 - x / tw) });
      }
    }, { signal, passive: false });
    this.root.addEventListener('dblclick', (event) => {
      const rect = this.root.getBoundingClientRect();
      if (event.clientX - rect.left >= this.width - this.rightWidth()) {
        for (const pane of this.paneList) for (const scale of pane.scales.values()) scale.config.autoScale = true;
        this.invalidate();
      }
    }, { signal });
    document.addEventListener('visibilitychange', () => {
      this.motion = null;
      if (document.hidden) this.clearPointers();
      if (document.hidden && this.frame != null) { cancelAnimationFrame(this.frame); this.frame = null; }
      else if (!document.hidden) this.invalidate();
    }, { signal });
  }
  limitSpan(span) { return clamp(span, 5, this.time.width() / Math.max(0.01, this.config.timeScale.minBarSpacing)); }
  advanceMotion(time) {
    const motion = this.motion, dt = Math.min(40, Math.max(0, time - motion.time)); motion.time = time;
    const delta = motion.velocity * dt / this.time.spacing(), range = this.time.range;
    if (range) {
      const next = this.time.clampRange({ from: range.from - delta, to: range.to - delta });
      if (Math.abs(next.from - range.from) < 1e-6) this.motion = null;
      this.time.range = next; this.rangeChanged = true; this.fullDirty = true;
    }
    motion.velocity *= Math.exp(-dt / 180);
    if (Math.abs(motion.velocity) < 0.01) this.motion = null;
  }
  takeScreenshot(includeCrosshair = false) {
    if (this.frame != null) { cancelAnimationFrame(this.frame); this.frame = null; }
    this.fullDirty = true; this.render(performance.now());
    const dpr = dprOf(), canvas = document.createElement('canvas');
    canvas.width = Math.round(this.width * dpr); canvas.height = Math.round(this.height * dpr);
    const ctx = canvas.getContext('2d');
    for (const pane of this.paneList) { ctx.drawImage(pane.base, 0, pane.top * dpr); if (includeCrosshair) ctx.drawImage(pane.overlay, 0, pane.top * dpr); }
    ctx.drawImage(this.timeCanvas, 0, (this.height - 28) * dpr); return canvas;
  }
  remove() {
    this.removed = true; this.motion = null; this.cancelLongPress(); cancelAnimationFrame(this.frame);
    this.observer.disconnect(); this.events.abort();
    for (const series of this.series) {
      for (const primitive of series.primitives) primitive.detached?.();
      series.primitives.clear(); series.lines.clear(); series.markerLayers.clear();
      series.points = []; series.times = [];
    }
    for (const pane of this.paneList) {
      pane.base.width = 0; pane.base.height = 0;
      pane.overlay.width = 0; pane.overlay.height = 0;
      pane.scales.clear(); pane.watermarks.clear();
    }
    this.timeCanvas.width = 0; this.timeCanvas.height = 0;
    this.pointers.clear(); this.gesture = null; this.times = [];
    this.time.listeners.clear(); this.time.timeListeners.clear();
    this.clickListeners.clear(); this.crosshairListeners.clear();
    this.root.remove(); this.series = []; this.paneList = [];
  }
}

const paneHeight = (series) => series.pane.height;
export const createChart = (host, options = {}) => new Chart(host, options);
export function createSeriesMarkers(series, markers = []) {
  const layer = {
    markers: markers.slice(),
    setMarkers(markers) { this.markers = markers.slice(); series.chart.invalidate(); },
    applyOptions(options) { this.config = { ...this.config, ...options }; series.chart.invalidate(); },
    detach() { series.markerLayers.delete(layer); series.chart.invalidate(); },
  };
  series.markerLayers.add(layer); series.chart.invalidate(); return layer;
}
export function createTextWatermark(pane, options) {
  const watermark = {
    config: mergeOptions({}, options),
    applyOptions(patch) { mergeOptions(this.config, patch); pane.chart.invalidate(); },
    detach() { pane.watermarks.delete(watermark); pane.chart.invalidate(); },
  };
  pane.watermarks.add(watermark); pane.chart.invalidate(); return watermark;
}
