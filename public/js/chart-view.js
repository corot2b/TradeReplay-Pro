// One chart cell: its own symbol, timeframe, data feed, indicators (built-in and scripts),
// compare symbols, drawings, alerts lines and legend. The app shell creates one per layout cell.
// Bar replay also lives here: the chart shows history up to a chosen candle and steps forward.

import * as LWC from './chart-engine.js';
import { captureVisibleUtcRange, restoreVisibleUtcRange } from './chart-time-range.js';
import { createFeed, tfById, parseSymbol, displayTicker, isCryptoSymbol, sourceName } from './datafeed.js';
import { tfIdOf } from './timeframes.js';
import { INDICATORS, PALETTE, UP, DOWN, defaultParams, indicatorLabel, optionLabel, heikinAshi, heikinAshiAt } from './indicators.js';
import { DrawingLayer, DRAW_COLORS, SIZE_TOOLS, SYMBOL_SIZE, TEXT_EDIT_TOOLS, TOOLS, isSymbol } from './drawings.js';
import { ShiftDragMeasure } from './shift-measure.js';
import { BarInspector, barChange, barIndexAt, placeBox } from './bar-inspector.js';
import { PriceAxisActions } from './price-axis-actions.js';
import { alertLineStyle, alertAtCoordinate, ALERT_LINE_ID_PREFIX } from './alert-line-style.js';
import { applyEntryVisibility, isHidden, setHiddenFlag, syncMarkers } from './entry-visibility.js';
import { closeFibPanel, fibPanelId, openFibPanel } from './fib-panel.js';
import { closeAvwapPanel, openAvwapPanel, avwapPanelId } from './avwap-panel.js';
import { closeVpPanel, openVpPanel, vpPanelId } from './vp-panel.js';
import { openDrawingSettingsModal, closeDrawingSettingsModal } from './drawing-settings-modal.js';
import { ChartEventsOverlay } from './chart-events.js';
import { closePointEditor, editablePoints, openPointEditor, pointEditorId, refreshPointEditor } from './point-editor.js';
import { STROKE_STYLES, STROKE_TOOLS, STROKE_WIDTH, clampWidth, strokeOf } from './stroke.js';
import { BandFill, Countdown, SessionBreaks, SessionZones, TradeLines, sessionConfig } from './primitives.js';
import { engine, scriptStore } from './scripts.js';
import { canRunCommunity } from './community.js';
import { LIMITS, coerceParams, normalizeColorInput, safeColor, validInputKey } from './script-sanitize.js';
import { bindSettingsSelects, closeSettingsSelects, positionSettingsPanel, readSettingsInput, renderSettingsInputs, settingsKeydown, settingsLayout, visibleParams } from './script-settings.js';
import { ScriptDrawings } from './script-drawings.js';
import { collectScriptNotices } from './script-notices.js';
import { esc, formatNumber, formatVolume, uid, withAlpha, fixed, decimalComma, store } from './util.js';
import { t, lang, locale } from './i18n.js';
import { createTemplates, drawingStyleOf, stylePatch } from './templates.js';
import { savedListHtml, bindSavedList, openPopover, closePopover, popoverOpen } from './saved-list.js';
import { askConfirm } from './confirm-dialog.js';
import { toExnessSymbol } from './exness-instruments.js';
import { startDownload, whenDownloaded, formatBytes, historyReady } from './history.js';
import {
  getChartSettings, resolvedSettingColors, chartCrosshairTimeLabel, chartTickLabel, dateParts,
} from './chart-settings.js';
import { planFromPositionDrawing } from './order-drawer.js';
import { formingReplayBar } from './replay-execution.js';
export { formingReplayBar } from './replay-execution.js';
import { chosenZone, clockSeconds, chartSeconds } from './time-display.js';
import { settings as appSettings } from './env.js';
import { futureTimes, extrapolateFutureTime, extrapolateFutureLogical } from './future-times.js';
import { VolumeProfileLayer } from './volume-profile-layer.js';
import { OrderFlowController, normalizeOrderFlowCfg } from './orderflow-ui.js';

const DAY = 86400;
const INDICATOR_MIN_MS = 50; // Batch expensive full-history calculations separately from candle motion.
const SCRIPT_MIN_MS = 250;   // user scripts re-run at most ~4 times per second per chart
const COMPARE_COLORS = ['#FF9800', '#E040FB', '#00BCD4', '#FFEB3B', '#4CAF50', '#F06292'];

/** A datetime-local value to UTC seconds ('2025-08-14T09:30'), or a date-only value at its start/end. */
export function utcSeconds(value, endOfDay = false) {
  if (!value) return null;
  const v = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T${endOfDay ? '23:59' : '00:00'}` : value.slice(0, 16);
  const ms = Date.parse(`${v}:00Z`);
  return Number.isFinite(ms) ? ms / 1000 : null;
}

/* Symbol key for matching an MT5 position (EURUSD, EURUSD.a) to a chart symbol (YAHOO:EURUSD=X). */
const marketKey = (symbol) => {
  const raw = String(symbol || '').toUpperCase();
  const base = raw.includes(':') ? raw.slice(raw.indexOf(':') + 1) : raw;
  return base.split(/[=.]/)[0].replace(/[^A-Z0-9]/g, '');
};

export const CHART_TYPES = ['candles', 'hollow', 'heikin', 'bars', 'line', 'linemarkers', 'stepline', 'area', 'baseline', 'columns']
  .map((id) => [id, t(`chart.type.${id}`)]);

export const THEMES = {
  dark: {
    bg: '#0F1012', text: '#A9A49B', grid: 'rgba(36, 39, 43, 0.5)', border: '#24272B',
    crosshair: '#7A766F', label: '#2B2E33', separator: '#24272B', strong: '#D9D5CD', level: '#8E8A82',
  },
  light: {
    bg: '#FCFBF8', text: '#1E1B17', grid: 'rgba(36, 39, 43, 0.07)', border: '#E7E2D8',
    crosshair: '#9A948A', label: '#0F1012', separator: '#E7E2D8', strong: '#0F1012', level: '#9A948A',
  },
};

let currentTheme = 'dark';
const VIEWS = new Set();

/** Saved layouts, indicator templates and drawing templates (#43), shared with the app shell. */
export const templates = createTemplates(store);

// --- Drawing templates: the popover from the drawing toolbar's bookmark button ---------------
const drawTpl = { view: null, id: null, bound: false };

function renderDrawTemplates(anchor) {
  const d = drawTpl.view?.drawings.selected;
  if (!d) { closeDrawTemplates(); return; }
  const tool = TOOLS[d.type]?.label || '';
  const items = templates.list('drawing', d.type).map((e) => ({ id: e.id, name: e.name, swatch: safeColor(e.data.color, null) }));
  const hasDefault = !!templates.defaultStyle(d.type);
  const el = openPopover(anchor, `
    <div class="pop-title">${esc(t('tpl.drawTitle', { tool }))}</div>
    ${savedListHtml({ items, placeholder: t('tpl.drawName'), empty: t('tpl.drawEmpty') })}
    <div class="pop-section"></div>
    <p class="pop-note">${esc(t(hasDefault ? 'tpl.defaultOn' : 'tpl.defaultHint', { tool }))}</p>
    <div class="tpl-defaults">
      <button type="button" class="btn-ghost" data-tpl-default="set">${esc(t('tpl.setDefault'))}</button>
      ${hasDefault ? `<button type="button" class="btn-ghost" data-tpl-default="reset">${esc(t('tpl.resetDefault'))}</button>` : ''}
    </div>`, { owner: '[data-db="tpl"]', className: 'tpl-draw' });
  drawTpl.id = d.id;
  if (drawTpl.bound) return;
  drawTpl.bound = true;
  const refresh = () => { const b = drawTpl.view?.q('[data-db="tpl"]'); if (b) renderDrawTemplates(b); };
  const selected = () => drawTpl.view?.drawings.selected || null;
  bindSavedList(el, {
    onApply: (id) => {
      const e = templates.get('drawing', id);
      if (e && selected()) drawTpl.view.drawings.updateSelected(stylePatch(e.data));
      closeDrawTemplates();
    },
    onDelete: async (id) => {
      const e = templates.get('drawing', id);
      if (e && await askConfirm(t('tpl.confirmDelete', { name: e.name }))) { templates.remove('drawing', id); refresh(); }
    },
    onSave: async (name) => {
      const cur = selected();
      if (!cur) return;
      const old = templates.find('drawing', name, cur.type);
      if (old && !await askConfirm(t('tpl.confirmReplace', { name: old.name }), { ok: t('tpl.replace'), danger: false })) return;
      if (selected() !== cur) return; // deselected while asking
      templates.save('drawing', name, drawingStyleOf(cur), cur.type);
      refresh();
    },
  });
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tpl-default]');
    const cur = selected();
    if (!b || !cur || !el.classList.contains('tpl-draw')) return;
    templates.setDefaultStyle(cur.type, b.dataset.tplDefault === 'set' ? drawingStyleOf(cur) : null);
    refresh();
  });
}

function closeDrawTemplates() {
  if (popoverOpen('tpl-draw')) closePopover();
  drawTpl.id = null;
}

// Test hook for the end-to-end tests (test/e2e.mjs), only when the page is opened with ?e2e.
if (typeof location !== "undefined" && new URLSearchParams(location.search).has("e2e")) window.__tradereplay = { views: () => [...VIEWS] };
export const currentThemeName = () => currentTheme;

function uiFontFamily() {
  const f = typeof document !== 'undefined' ? getComputedStyle(document.documentElement).getPropertyValue('--font').trim() : '';
  return f || "'TeX Gyre Adventor', 'Avant Garde', -apple-system, BlinkMacSystemFont, sans-serif";
}

function effectiveChartSettings(cs, view) {
  const symTz = cs?.symbol?.timezone;
  if ((!symTz || symTz === 'exchange') && view?.tzZone) {
    const tz = view.tzZone === 'utc' ? 'UTC' : view.tzZone;
    return { ...cs, symbol: { ...cs.symbol, timezone: tz } };
  }
  return cs;
}

function chartOptions(themeName, view = null) {
  const t = THEMES[themeName];
  const cs = getChartSettings();
  const effCs = effectiveChartSettings(cs, view);
  const col = resolvedSettingColors(cs);
  const styles = { solid: LWC.LineStyle.Solid, dashed: LWC.LineStyle.Dashed, dotted: LWC.LineStyle.SparseDotted };
  const bg = cs.canvas.bgType === 'gradient'
    ? { type: LWC.ColorType.VerticalGradient, topColor: col.bgColor, bottomColor: col.bgColor2 }
    : { type: LWC.ColorType.Solid, color: col.bgColor };
  const scaleSide = cs.scalesAndLines.scalesPlacement === 'left' ? 'left' : 'right';
  const showLeft = scaleSide === 'left';
  const margins = { top: cs.canvas.marginTop / 100, bottom: cs.canvas.marginBottom / 100 };
  const ticksVisible = cs.scalesAndLines.noOverlappingLabels !== false;
  return {
    layout: {
      background: bg,
      textColor: col.scaleTextColor,
      fontSize: cs.canvas.scaleFontSize,
      fontFamily: uiFontFamily(),
      panes: { separatorColor: t.separator, separatorHoverColor: alpha(CANDLES.accent, 0.3), enableResize: true },
    },
    grid: {
      vertLines: { visible: cs.canvas.vertGrid !== false, color: col.vertGridColor },
      horzLines: { visible: cs.canvas.horzGrid !== false, color: col.horzGridColor },
    },
    crosshair: {
      mode: LWC.CrosshairMode.Normal,
      vertLine: { color: col.crosshairColor, style: styles[cs.canvas.crosshairStyle] ?? LWC.LineStyle.Dashed, labelBackgroundColor: col.labelBg },
      horzLine: { color: col.crosshairColor, style: styles[cs.canvas.crosshairStyle] ?? LWC.LineStyle.Dashed, labelBackgroundColor: col.labelBg },
    },
    rightPriceScale: { visible: !showLeft, borderColor: col.scaleLineColor, scaleMargins: margins, ticksVisible, autoScale: !cs.scalesAndLines.lockRatio },
    leftPriceScale: { visible: showLeft, borderColor: col.scaleLineColor, scaleMargins: margins, ticksVisible, autoScale: !cs.scalesAndLines.lockRatio },
    localization: {
      locale,
      dateFormat: cs.scalesAndLines.dateFormat || "dd MMM 'yy",
      timeFormatter: (time) => {
        if (typeof time !== 'number') return '';
        return chartCrosshairTimeLabel(time, view?.meta?.tzOffset || 0, effCs, !view?.tf?.daily, view ? view.tf.sec < 60 : false);
      },
    },
    timeScale: {
      borderColor: col.scaleLineColor,
      rightOffset: cs.canvas.marginRight,
      minBarSpacing: cs.scalesAndLines.allowExtendedZoomOut ? 0.05 : 0.5,
      extrapolateTime: (lastTime, deltaLogical) => (view?.tf
        ? extrapolateFutureTime(lastTime, deltaLogical, view.tf, view.marketScheduleOpts())
        : Math.round(lastTime + deltaLogical * 60)),
      timeToFutureLogical: (lastTime, targetTime) => (view?.tf
        ? extrapolateFutureLogical(lastTime, targetTime, view.tf, view.marketScheduleOpts())
        : (targetTime - lastTime) / 60),
      tickTypeAt: (time, prev, timeVisible, secondsVisible) => {
        if (prev == null) return 2;
        const daily = !!view?.tf?.daily;
        const tzOff = view?.meta?.tzOffset || 0;
        const tzSet = daily ? 'exchange' : effCs.symbol.timezone;
        const cur = dateParts(time, tzOff, tzSet);
        const prv = dateParts(prev, tzOff, tzSet);
        if (cur.y !== prv.y) return 0;
        if (cur.m !== prv.m) return 1;
        if (cur.d !== prv.d || !timeVisible) return 2;
        return secondsVisible ? 4 : 3;
      },
      tickMarkFormatter: (time, tickMarkType) => {
        if (typeof time !== 'number') return null;
        return chartTickLabel(time, tickMarkType, view?.meta?.tzOffset || 0, effCs, !!view?.tf?.daily);
      },
    },
  };
}

// Series colors of the current theme (see theme.js).
let CANDLES = { up: UP, down: DOWN, wickUp: UP, wickDown: DOWN, line: '#E5484D', accent: '#E5484D' };
const alpha = withAlpha;

/** Applies a full palette from theme.js: chart colors for a mode, plus candle and line colors. */
export function setChartPalette(mode, chart, candles) {
  currentTheme = mode === 'light' ? 'light' : 'dark';
  THEMES[currentTheme] = { ...THEMES[currentTheme], ...chart };
  const changed = JSON.stringify(candles) !== JSON.stringify(CANDLES);
  CANDLES = { ...candles };
  for (const v of VIEWS) v.restyle(changed);
}

// Re-run scripts on every chart when a script is saved or deleted.
scriptStore.onChange((id) => {
  for (const v of VIEWS) {
    for (const entry of v.live.values()) {
      if (entry.script && (id === null || entry.inst.scriptId === id)) { entry.sig = null; entry.halted = false; v.runScript(entry, true); }
    }
  }
});

export const defaultIndicators = () => [
  { id: uid(), type: 'volume', params: {} },
];

/** A saved indicator, checked: it comes from storage or a pop-out link, so nothing in it is trusted. */
function normalizeIndicator(i) {
  const colors = {};
  if (i.colors && typeof i.colors === 'object') {
    for (const [k, c] of Object.entries(i.colors)) if (/^[A-Za-z_][\w]{0,40}$/.test(k) && safeColor(c, null)) colors[k] = safeColor(c);
  }
  const out = { ...i, id: typeof i.id === 'string' && i.id ? i.id.slice(0, 64) : uid(), colors };
  setHiddenFlag(out, i.hidden === true); // hidden from the legend's eye button
  if (i.type === 'script') {
    // The script declares its settings when it runs (applyScriptResult coerces them then); keep plain values.
    const params = {};
    for (const [k, v] of Object.entries(i.params && typeof i.params === 'object' ? i.params : {}).slice(0, LIMITS.inputs)) {
      if (validInputKey(k) && (typeof v === 'number' && Number.isFinite(v) || typeof v === 'boolean' || typeof v === 'string')) {
        params[k] = typeof v === 'string' ? v.slice(0, LIMITS.text) : v;
      }
    }
    out.scriptId = String(i.scriptId).slice(0, 64);
    out.params = params;
    if (out.strategy != null && typeof out.strategy !== 'object') delete out.strategy;
  } else {
    out.params = coerceParams(i.params, INDICATORS[i.type].params);
  }
  return out;
}

export function normalizeChartState(s = {}) {
  return {
    symbol: typeof s.symbol === 'string' && s.symbol ? s.symbol.slice(0, 100) : 'BINANCE:BTCUSDT',
    tf: tfIdOf(s.tf) || '1h', // any timeframe (timeframes.js); saved ids stay as they are
    chartType: CHART_TYPES.some(([k]) => k === s.chartType) ? s.chartType : 'candles',
    logScale: !!s.logScale,
    indicatorLegendCollapsed: s.indicatorLegendCollapsed === true,
    activeStrategy: typeof s.activeStrategy === 'string' && s.activeStrategy ? s.activeStrategy.slice(0, 64) : null, // the strategy shown on the chart
    indicators: (Array.isArray(s.indicators) ? s.indicators : defaultIndicators())
      .filter((i) => i && typeof i === 'object' && (i.type === 'script' ? (typeof i.scriptId === 'string' && i.scriptId) : Object.hasOwn(INDICATORS, i.type)))
      .map(normalizeIndicator),
    compares: Array.isArray(s.compares)
      ? s.compares.filter((c) => typeof c?.symbol === 'string' && c.symbol)
        .map((c) => ({ ...c, symbol: c.symbol.slice(0, 100), color: safeColor(c.color, COMPARE_COLORS[0]) }))
      : [],
    orderflow: normalizeOrderFlowCfg(s.orderflow),
  };
}

/** Deep copy of a chart state with fresh indicator ids (for new cells and pop-outs). */
export function cloneChartState(s, overrides = {}) {
  const copy = JSON.parse(JSON.stringify(s));
  const ids = new Map();
  copy.indicators = copy.indicators.map((i) => { const id = uid(); ids.set(i.id, id); return { ...i, id }; });
  if (copy.activeStrategy) copy.activeStrategy = ids.get(copy.activeStrategy) || null; // the same strategy, by its new id
  return { ...copy, ...overrides };
}

/** Charts ("symbol|timeframe") whose "a free Alpaca key gives years more" bar was closed: not again there until the app restarts. */
const alpacaHintClosed = new Set();

const ICON_GEAR = '<svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M19.4 13a7.5 7.5 0 0 0 0-2l2.1-1.6-2-3.5-2.5 1a7.4 7.4 0 0 0-1.7-1L15 3h-4l-.3 2.9a7.4 7.4 0 0 0-1.7 1l-2.5-1-2 3.5L6.6 11a7.5 7.5 0 0 0 0 2l-2.1 1.6 2 3.5 2.5-1a7.4 7.4 0 0 0 1.7 1L11 21h4l.3-2.9a7.4 7.4 0 0 0 1.7-1l2.5 1 2-3.5zM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z" transform="translate(-1 0)"/></svg>';
const ICON_X = '<svg viewBox="0 0 24 24" width="14" height="14"><path stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M6 6l12 12M18 6L6 18"/></svg>';
const ICON_CODE = '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M9 7l-5 5 5 5M15 7l5 5-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_MAX = '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const ICON_POP = '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M14 4h6v6M20 4l-8 8M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_TRASH = '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
const ICON_PLAY = '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M7.5 5.5h3v13h-3zM13.5 5.5h3v13h-3z" fill="currentColor"/></svg>';
const ICON_STEP = '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M6 5.5v13l9-6.5z" fill="currentColor"/><path d="M16.5 5.5h2.5v13h-2.5z" fill="currentColor"/></svg>';
const ICON_CUT = '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M12 3v18" stroke="currentColor" stroke-width="1.8" stroke-dasharray="2.5 2.5"/><path d="M5 9l-2 3 2 3M19 9l2 3-2 3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
// Market time that moves per real second while the replay plays. 1M is one minute,
// 1H one hour; the chart's own timeframe decides when a candle closes (5M step on a
// 15m chart closes three candles per tick).
export const REPLAY_STEPS = [
  [1, '1s'], [10, '10s'], [30, '30s'], [60, '1M'], [180, '3M'], [300, '5M'],
  [600, '10M'], [900, '15M'], [1800, '30M'], [3600, '1H'], [14400, '4H'], [86400, '1D'],
];
export const DEFAULT_REPLAY_STEP = 60;
// Playback multipliers for the dock's speed slider: 1 = one step per real second. The step
// (how much market time each tick adds) is separate, so the chart's candles stay the same.
export const REPLAY_SPEEDS = [1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20];

function mergeReplayBars(a = [], b = []) {
  const byTime = new Map();
  for (const bar of a) byTime.set(bar.time, bar);
  for (const bar of b) byTime.set(bar.time, bar);
  return [...byTime.values()].sort((x, y) => x.time - y.time);
}
const ICON_TO_LATEST = '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M6 7l5 5-5 5M12 7l5 5-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_BELL = '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
const EYE = '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>';
const eyeIcon = (extra = '') => `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${EYE}${extra}</svg>`;
const ICON_EYE = eyeIcon();
const ICON_EYE_OFF = eyeIcon('<path d="M4 4l16 16"/>');
// One sample of each line style, for the buttons in the drawing's toolbar.
const STROKE_ICONS = {
  solid: '<path d="M3 12h18"/>',
  dashed: '<path d="M2.5 12h4M10 12h4M17.5 12h4"/>',
  dotted: '<path d="M3.5 12h.01M8.5 12h.01M13.5 12h.01M18.5 12h.01" stroke-width="3"/>',
};
const strokeIcon = (style) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">${STROKE_ICONS[style]}</svg>`;
const ICON_TEMPLATE = '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M7 4h10a1 1 0 0 1 1 1v15l-6-4-6 4V5a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
const ICON_DUPLICATE = '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><rect x="8" y="8" width="12" height="12" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
const ICON_LOCK = '<svg viewBox="0 0 24 24" width="16" height="16"><rect x="5" y="11" width="14" height="9" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 11V8a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const ICON_UNLOCK = '<svg viewBox="0 0 24 24" width="16" height="16"><rect x="5" y="11" width="14" height="9" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 11V8a4 4 0 0 1 7.5-2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const ICON_EDIT = '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
const ICON_LABELS = '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M4 7V5h11v2M9.5 5v13M7.5 18h4M14 12h6M17 12v6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/**
 * A series' price format with p decimals. Lightweight Charts writes its scale with a dot, so where
 * the UI language writes a decimal comma (es, pt-BR) the scale and crosshair use one too.
 */
const priceFormatOf = (p) => (decimalComma
  ? { type: 'custom', minMove: 1 / 10 ** p, formatter: (v) => fixed(v, p) }
  : { type: 'price', precision: p, minMove: 1 / 10 ** p });

const sameBar = (a, b) => a.open === b.open && a.high === b.high && a.low === b.low && a.close === b.close && a.volume === b.volume;

function plotColor(inst, plot) {
  return inst.colors?.[plot.key] || (plot.color === 'auto' ? PALETTE[0] : plot.color) || '#4FA3F7';
}

/** Turns a script run result into an indicator definition the chart understands. */
export function scriptDef(res) {
  return {
    name: res.meta.name,
    short: res.meta.short || res.meta.name,
    overlay: res.meta.overlay,
    precision: res.meta.precision ?? undefined,
    script: true,
    strategy: !!res.meta.strategy,
    inputsInLegend: res.meta.inputsInLegend !== false,
    params: res.inputs.map((i) => ({
      key: i.key, label: i.title, def: i.def,
      type: i.type === 'number' ? undefined : i.type,
      options: i.options,
      group: i.group, inline: i.inline, hideLabel: i.hideLabel, tooltip: i.tooltip,
      min: i.min ?? -1e12, max: i.max ?? 1e12,
      step: i.step ?? (Number.isInteger(i.def) ? 1 : 0.01),
    })),
    plots: res.plots.map((p) => ({ key: p.key, title: p.title, color: p.color, colorsArr: p.colors, type: p.type, width: p.width, editable: p.editable !== false })),
    levels: res.hlines.map((h) => h.price),
    levelColors: res.hlines.map((h) => h.color),
    fills: res.fills.map((f) => ({ ...f, consts: res.consts })),
  };
}

// ---------------------------------------------------------------------------
// Indicator settings popover (one shared element for all charts)
// ---------------------------------------------------------------------------

const settings = { el: null, view: null, id: null, anchor: null, pos: null, drag: null };

function initSettings() {
  if (settings.el) return;
  settings.el = document.getElementById('ind-settings');
  const onEdit = (e) => settings.view?.onSettingsInput(settings.id, e.target);
  settings.el.addEventListener('input', onEdit);
  settings.el.addEventListener('change', onEdit);
  settings.el.addEventListener('keydown', (e) => settingsKeydown(e, settings.el, () => closeSettings(true)));
  settings.el.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'close') closeSettings(true);
    if (act === 'defaults') settings.view?.resetIndicator(settings.id);
  });
  settings.el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('input, select, textarea, button, .ss-select-menu')) return;
    closeSettingsSelects(); // a fixed dropdown menu would stay behind while the panel moves
    const panel = settings.el;
    settings.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: parseFloat(panel.style.left) || 0, top: parseFloat(panel.style.top) || 0 };
    settings.pos = { left: settings.drag.left, top: settings.drag.top };
    panel.classList.add('dragging');
    if (panel.setPointerCapture) panel.setPointerCapture(e.pointerId);
  });
  settings.el.addEventListener('pointermove', (e) => {
    const drag = settings.drag;
    if (!drag || drag.id !== e.pointerId) return;
    const x = Math.max(8, Math.min(drag.left + e.clientX - drag.x, window.innerWidth - settings.el.offsetWidth - 12));
    const y = Math.max(8, Math.min(drag.top + e.clientY - drag.y, window.innerHeight - settings.el.offsetHeight - 12));
    settings.pos = { left: x, top: y };
    settings.el.style.left = `${x}px`;
    settings.el.style.top = `${y}px`;
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    settings.el.addEventListener(type, (e) => {
      if (settings.drag?.id !== e.pointerId) return;
      settings.drag = null;
      settings.el.classList.remove('dragging');
    });
  }
  document.addEventListener('mousedown', (e) => {
    if (!settings.el.hidden && !settings.el.contains(e.target) && !e.target.closest('[data-act="settings"]')) closeSettings();
  });
  window.addEventListener('resize', () => {
    if (settings.el.hidden) return;
    if (settings.pos) {
      const x = Math.max(8, Math.min(settings.pos.left, window.innerWidth - settings.el.offsetWidth - 12));
      const y = Math.max(8, Math.min(settings.pos.top, window.innerHeight - settings.el.offsetHeight - 12));
      settings.pos = { left: x, top: y };
      settings.el.style.left = `${x}px`;
      settings.el.style.top = `${y}px`;
    } else if (settings.anchor) {
      positionSettingsPanel(settings.el, settings.anchor, { width: window.innerWidth, height: window.innerHeight });
    }
  });
}

export function closeSettings(restoreFocus = false) {
  closeSettingsSelects();
  if (settings.el) settings.el.hidden = true;
  if (restoreFocus && settings.anchor?.isConnected) settings.anchor.focus();
  settings.view = null;
  settings.id = null;
  settings.anchor = null;
  settings.pos = null;
  settings.drag = null;
}

export const settingsOpen = () => !!settings.el && !settings.el.hidden;

// ---------------------------------------------------------------------------

export class ChartView {
  /**
   * hooks: onActivate, onChange, onStatus, onUpdate, onCrosshair, onToolChange, onMaximize,
   *        onPopout, onSearch, onEditScript, onCreateAlert, onEditAlertLine — called with (view, ...)
   */
  constructor(host, state, hooks = {}) {
    initSettings();
    this.state = normalizeChartState(state);
    this.hooks = hooks;

    this.el = document.createElement('div');
    this.el.className = 'cell';
    const legendId = `indicator-legend-${uid()}`;
    this.el.innerHTML = `
      <div class="chart-host"></div>
      <div class="legend">
        <div class="lg-title"><span class="lg-logo" hidden></span><span class="lg-name"></span><span class="lg-mkt-status" hidden></span><span class="lg-meta"></span>
          <button class="lg-all" data-act="all-eye" hidden></button>
        </div>
        <div class="lg-ohlc"></div>
        <div class="lg-buy-sell" hidden>
          <button type="button" class="bs-btn is-sell" data-bs="sell">Sell</button>
          <button type="button" class="bs-btn is-buy" data-bs="buy">Buy</button>
        </div>
        <div class="lg-ind" id="${legendId}"></div>
        <button type="button" class="lg-toggle" aria-controls="${legendId} ${legendId}-panes" hidden>
          <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M6 15l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg><span hidden></span>
        </button>
      </div>
      <div class="pane-legends" id="${legendId}-panes"></div>
      <div class="draw-bar" hidden>
        <span class="db-grip" title="Drag toolbar" aria-hidden="true">
          <svg viewBox="0 0 12 18" width="10" height="16" fill="currentColor"><circle cx="3" cy="3" r="1.2"/><circle cx="9" cy="3" r="1.2"/><circle cx="3" cy="9" r="1.2"/><circle cx="9" cy="9" r="1.2"/><circle cx="3" cy="15" r="1.2"/><circle cx="9" cy="15" r="1.2"/></svg>
        </span>
        <button data-db="tpl" title="${t('tpl.drawButton')}" aria-label="${t('tpl.drawButton')}" aria-haspopup="dialog">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="6.5" height="6.5" rx="1.2"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.2"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.2"/><path d="M16.75 13.75v6M13.75 16.75h6" stroke-linecap="round"/></svg>
        </button>
        <span class="db-sep" aria-hidden="true"></span>
        <button type="button" class="db-pill-btn db-width-btn" data-db="width-pop" title="Line width, style &amp; color" aria-label="Line width, style and color">1px</button>
        <span class="db-sep" aria-hidden="true"></span>
        <button data-db="fib" title="${t('common.settings')}" aria-label="${t('common.settings')}">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="17" r="2"/></svg>
        </button>
        <span class="db-sep" aria-hidden="true"></span>
        <button data-db="lock" title="${t('draw.lock')}" aria-label="${t('draw.lock')}" aria-pressed="false">${ICON_UNLOCK}</button>
        <button data-db="delete" title="${t('chart.deleteDel')}" aria-label="${t('chart.deleteDel')}">${ICON_TRASH}</button>
        <button type="button" data-db="more-pop" title="More actions" aria-label="More actions">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><circle cx="6" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="18" cy="12" r="1.7"/></svg>
        </button>
        <div class="db-colors" hidden>${DRAW_COLORS.map((c) => `<button data-color="${c}" style="--c:${c}" aria-label="${t('chart.colorAria', { color: c })}"></button>`).join('')}</div>
        <div class="db-stroke" hidden>
          ${STROKE_STYLES.map((s) => `<button data-stroke="${s}" title="${t(`draw.style.${s}`)}" aria-label="${t(`draw.style.${s}`)}">${strokeIcon(s)}</button>`).join('')}
          <label class="db-width" title="${t('draw.width')}"><input type="number" min="${STROKE_WIDTH.min}" max="${STROKE_WIDTH.max}" step="1" aria-label="${t('draw.width')}">px</label>
        </div>
        <input class="db-text" placeholder="${t('draw.tool.text')}" maxlength="80" hidden>
        <label class="db-size" title="${t('chart.symbolSize')}" hidden>
          <input type="range" min="${SYMBOL_SIZE.min}" max="${SYMBOL_SIZE.max}" step="1" aria-label="${t('chart.symbolSize')}"><output></output>
        </label>
        <div class="db-trade" hidden>
          <button type="button" data-db="trade-buy" class="db-trade-btn is-buy" aria-label="Buy at price"></button>
          <button type="button" data-db="trade-sell" class="db-trade-btn is-sell" aria-label="Sell at price"></button>
        </div>
        <button data-db="alert" title="${t('chart.alertAtPrice')}" aria-label="${t('chart.alertAtPrice')}" hidden>${ICON_BELL}</button>
        <button data-db="labels" class="db-labels" aria-label="Toggle drawing labels" hidden>${ICON_LABELS}</button>
        <button data-db="edit" title="${t('draw.edit')}" aria-label="${t('draw.edit')}" hidden>${ICON_EDIT}</button>
        <button data-db="avwap" title="${t('common.settings')}" aria-label="${t('common.settings')}" hidden>${ICON_GEAR}</button>
        <button data-db="duplicate" title="${t('draw.duplicate')}" aria-label="${t('draw.duplicate')}" hidden>${ICON_DUPLICATE}</button>
      </div>
      <div class="hist-hint" hidden>
        <span class="ha-text"></span>
        <button data-hh="key" class="tb-btn ha-yes">${t('hist.alpacaAdd')}</button>
        <button data-hh="close" class="tb-btn" title="${t('common.close')}" aria-label="${t('common.close')}">×</button>
      </div>
      <div class="hist-ask" hidden>
        <span class="ha-text"></span>
        <button data-ha="yes" class="tb-btn ha-yes">${t('hist.download')}</button>
        <button data-ha="no" class="tb-btn">${t('hist.notNow')}</button>
      </div>
      <div class="hist-loading" hidden>${t('hist.loadingOlder')}</div>
      <div class="cell-tools">
        <button data-cell="max" title="${t('chart.maxTitle')}" aria-label="${t('chart.maxAria')}">${ICON_MAX}</button>
        <button data-cell="pop" title="${t('chart.popout')}" aria-label="${t('chart.popout')}">${ICON_POP}</button>
      </div>
      <button class="to-latest" hidden title="${t('chart.toLatest')}" aria-label="${t('chart.toLatest')}">${ICON_TO_LATEST}</button>
      <div class="scale-unit-badge" hidden></div>
      <div class="scale-modes-hud" hidden><button type="button" data-sm="auto" title="Auto scale (A)">A</button><button type="button" data-sm="log" title="Logarithmic (L)">L</button></div>
      <div class="paper-hud" hidden></div>
      <div class="trade-live-hud" hidden></div>
      <div class="bracket-pick-banner" hidden></div>
      <div class="overlay loading" hidden><div class="spinner"></div></div>
      <div class="overlay error" hidden></div>`;
    host.append(this.el);
    this.chartEl = this.el.querySelector('.chart-host');
    // The clock the labels use, read once: the settings dialog reloads the page after saving.
    this.tzZone = chosenZone();
    // Empty bars right of the last candle (issue #31), read once like the clock. They are also the
    // right margin the chart opens with; with none, the old 10-bar margin stays (without dates).
    this.futureBars = appSettings.futureBars;

    this.meta = { precision: 2, name: '', exchange: '', symbol: '', tzOffset: 0 };
    const initOpts = chartOptions(currentTheme, this);
    this.chart = LWC.createChart(this.chartEl, {
      ...initOpts,
      autoSize: true,
      // Month names and the crosshair's date in the UI language ('23 Nov '26'; 2026-11-23 in zh/ja).
      localization: {
        ...initOpts.localization,
        locale,
        ...(lang === 'en' ? {} : { dateFormat: 'yyyy-MM-dd' }),
      },
      timeScale: { ...initOpts.timeScale, rightOffset: this.futureBars || 10, barSpacing: 8, timeVisible: true, secondsVisible: false },
    });
    document.fonts?.ready.then(() => {
      if (!this.destroyed && this.chart) this.chart.applyOptions({ layout: { fontFamily: uiFontFamily() } });
    });
    this.main = null;
    this.bars = [];
    this.ha = [];
    this.feed = null;
    this.loadGen = 0;
    this.loadingOlder = false;
    this.lastCrosshair = null;
    this.hoveredAlertId = null;
    this.live = new Map();      // indicator id -> entry
    this.compareEntries = new Map();
    this.alertList = [];
    this.alertLines = []; this.extLine = null;
    this.constCache = new Map();
    this.rebuilding = false;
    this.status = 'connecting';
    this.seriesLen = 0;
    this.dirtyFrom = Infinity;
    this.flushTimer = null;
    this.lastFlush = 0;
    this.lastTickAt = 0;
    this.destroyed = false;
    this.replay = null;          // { all, idx, clock, playing, step, timer, end } while replaying
    this.replayPick = false;     // choosing the replay's first candle (kept for old links)
    this.replayEnd = null;       // a session's end date (UTC seconds): the replay pauses there
    this.sessionStart = null;    // a session's start date (UTC seconds): replay starts here; pre-start history stays visible
    this.sessionEnd = null;      // a session's end date (UTC seconds): nothing after it is shown
    this.session = null;         // the session being replayed (used when replay is restarted)
    this.pendingSession = null;  // a session to start once this chart finishes loading
    this.sessionPool = null;     // the session's loaded candles, before the replay takes its slice
    this.sessionTailTime = null; // oldest loaded bar before `end` filtering (for loadOlder when pool is empty)
    this.replayCache = new Map(); // symbol|tf|session -> the candles a replay already loaded (see _cacheReplayData)
    this.replayStepSec = DEFAULT_REPLAY_STEP; // market time added per real second
    this.replayRate = 1;         // replay ticks per real second (speed slider)
    this.loading = false;
    this.paperLines = new Map(); // id -> { spec, line } (paper-trading positions, stops, orders)
    this.liveLines = new Map();  // id -> { spec, line } (live MT5 open positions on the live chart)
    this.livePositions = [];     // the last MT5 snapshot, filtered by symbol when drawn
    this.paperFills = [];
    this.paperMarkers = null;
    this.paperSummary = null;
    this.bracketPick = null;
    this.drag = null;
    this.watermark = null;
    this.prevDayLine = null;
    this.highLine = null;
    this.lowLine = null;
    this.bidLine = null;
    this.askLine = null;
    this.lastQuote = null;
    this._candleTap = null;
    this._pendingVisibleUtc = null;
    this._fillRestoredWindow = false;

    this.drawings = new DrawingLayer({
      formatPrice: (v) => this.formatPrice(v),
      formatTime: (time) => chartCrosshairTimeLabel(
        time,
        this.meta?.tzOffset || 0,
        effectiveChartSettings(getChartSettings(), this),
        !this.tf?.daily,
        this.tf ? this.tf.sec < 60 : false,
      ),
      onToolChange: (t) => this.hooks.onToolChange?.(this, t),
      onSelect: (d) => this.showDrawBar(d),
      onHistoryChange: () => this.hooks.onDrawingHistory?.(this),
      theme: { bg: THEMES[currentTheme].bg, text: THEMES[currentTheme].strong },
      styleFor: (tool) => templates.defaultStyle(tool),
    });
    this.countdown = new Countdown(this, { up: CANDLES.up, down: CANDLES.down });
    this.orderflow = new OrderFlowController(this);
    this.countdown.enabled = getChartSettings().scalesAndLines.countdown !== false;
    this.sessionBreaks = new SessionBreaks(() => {
      const cs = getChartSettings();
      const col = resolvedSettingColors(cs);
      return {
        bars: this.bars,
        tzOffset: this.meta.tzOffset || 0,
        tfSec: this.tf.sec,
        timezone: cs.symbol.timezone || 'exchange',
        isCrypto: this.isCrypto,
        symbol: this.state.symbol,
        type: this.meta.type || '',
        enabled: cs.events?.sessionBreaks !== false,
        color: col.sessionBreaksColor,
        style: cs.events?.sessionBreaksStyle || 'dotted',
      };
    });
    // The future's time points: a series with no values on a hidden scale of its own, so only the
    // time scale sees them (labels, crosshair, drawings). this.bars never holds them (syncFuture).
    this.future = [];
    this.futureKey = '';
    this.futureSeries = this.chart.addSeries(LWC.LineSeries, {
      priceScaleId: 'wl-future', lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false,
    }, 0);

    VIEWS.add(this);
    this.bindEvents();
    this.rebuildSeries();
    this.applyChartChrome();
    this.priceAxisActions = new PriceAxisActions(this);
    this.eventsOverlay = new ChartEventsOverlay(this);
    for (const c of this.state.compares) this.startCompare(c);
  }

  // --- small helpers ---------------------------------------------------------
  q(sel) { return this.el.querySelector(sel); }
  get tf() { return tfById(this.state.tf); }
  get ticker() { return displayTicker(this.state.symbol); }
  get source() { return parseSymbol(this.state.symbol).source; }
  get isCrypto() { return isCryptoSymbol(this.state.symbol); }
  get lastBar() { return this.bars[this.bars.length - 1]; }
  mainValueAt(i) { return this.state.chartType === 'heikin' && this.ha[i] ? this.ha[i].close : this.bars[i]?.close; }

  // meta.compact: values in the trillions (crypto market cap) read as 2.04T, like volume.
  effectivePrecision() {
    const p = getChartSettings().symbol.precision;
    if (p && p !== 'default' && Number.isFinite(Number(p))) return Number(p);
    return this.meta.precision ?? 2;
  }

  priceFormat() {
    if (this.meta.compact) return { type: 'custom', formatter: formatVolume, minMove: 1 };
    return priceFormatOf(this.effectivePrecision());
  }

  formatPrice(v) { return this.meta.compact ? formatVolume(v) : formatNumber(v, this.effectivePrecision()); }

  indicatorFormat(def) {
    if (def.format === 'volume') return { type: 'custom', formatter: formatVolume, minMove: 1 };
    if (def.precision != null) return priceFormatOf(def.precision);
    return this.priceFormat();
  }

  formatIndicator(def, v) {
    if (!Number.isFinite(v)) return '—';
    if (def.format === 'volume') return formatVolume(v);
    if (def.precision != null) return formatNumber(v, def.precision);
    if (this.meta.compact) return formatVolume(v); // in the chart's own units (an EMA of TOTAL: 742.46B)
    const p = this.effectivePrecision();
    return formatNumber(v, Math.abs(v) < 1 && p < 4 ? 4 : p);
  }

  constArray(value, n) {
    const key = `${value}|${n}`;
    let a = this.constCache.get(key);
    if (!a) { a = new Array(n).fill(value); if (this.constCache.size > 50) this.constCache.clear(); this.constCache.set(key, a); }
    return a;
  }

  indexOfTime(t) {
    const b = this.bars;
    let lo = 0, hi = b.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (b[mid].time === t) return mid;
      if (b[mid].time < t) lo = mid + 1; else hi = mid - 1;
    }
    return -1;
  }

  indexAtOrBefore(t) {
    const b = this.bars;
    let lo = 0, hi = b.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (b[mid].time <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  /** Converts a chart time to real UTC seconds (charts show exchange or local time). */
  utcAt(time) { return time - (this.meta.tzOffset || 0); }

  /** (x, y) of a mouse event relative to the price pane, or null when outside its plot area. */
  paneCoords(e, allowOutside = false) {
    const pane = this.chart.panes()[0];
    const paneEl = pane?.getHTMLElement();
    if (!paneEl) return null;
    const x = e.clientX - this.chartEl.getBoundingClientRect().left - this.chart.leftWidth();
    const y = e.clientY - paneEl.getBoundingClientRect().top;
    if (!allowOutside && !(x >= 0 && x <= this.chart.timeScale().width() && y >= 0 && y <= pane.getHeight())) return null;
    return { x, y };
  }

  middleEraseTarget(e, hit) {
    if (!this.chartEl.contains(hit)) return null;
    const pane = this.chart.panes()[0]?.getHTMLElement();
    const point = !this.replayPick && !this.drag && pane?.contains(hit) ? this.paneCoords(e) : null;
    return { layer: this.drawings, host: this.chartEl, point };
  }

  /** (x, y) of a mouse event in the plot area of any pane (x from the time scale's left edge), or null. */
  plotPoint(e, clamp = false) {
    const r = this.chartEl.getBoundingClientRect();
    const ts = this.chart.timeScale();
    const left = this.chart.priceScale('left').width();
    let x = e.clientX - r.left - left, y = e.clientY - r.top;
    const w = ts.width(), h = r.height - ts.height();
    if (clamp) { x = Math.max(0, Math.min(w, x)); y = Math.max(0, Math.min(h, y)); }
    return x >= 0 && x <= w && y >= 0 && y <= h ? { x, y } : null;
  }

  /** Press-and-hold readout: crosshair, legend and a box with the candle under the pointer (bar-inspector.js). */
  inspectBarAt(e) {
    if (!this.main || !this.bars.length) return false;
    const p = this.plotPoint(e, true);
    if (!p) return false;
    const i = barIndexAt(this.chart.timeScale().coordinateToLogical(p.x), this.bars.length);
    if (i < 0) return false;
    const b = this.bars[i], pt = this.mainPoint(i);
    const pane = this.chart.panes()[0], paneEl = pane?.getHTMLElement();
    const py = paneEl ? e.clientY - paneEl.getBoundingClientRect().top : -1;
    const hover = py >= 0 && py <= pane.getHeight() ? this.main.coordinateToPrice(py) : null;
    this.chart.setCrosshairPosition(Number.isFinite(hover) ? hover : (pt.close ?? pt.value), pt.time, this.main);
    this.updateLegend({ time: pt.time });
    this.hooks.onCrosshair?.(this, { point: p, time: pt.time });

    let box = this.el.querySelector('.bar-inspect');
    if (!box) {
      box = document.createElement('div');
      box.className = 'bar-inspect';
      box.setAttribute('role', 'status');
      this.el.append(box);
    }
    const f = (v) => (Number.isFinite(v) ? this.formatPrice(v) : '—');
    const cls = b.close >= b.open ? 'up' : 'down';
    const c = barChange(b);
    const sign = c && c.change >= 0 ? '+' : '';
    const chg = c ? `${sign}${f(c.change)}${c.pct == null ? '' : ` (${sign}${fixed(c.pct, 2)}%)`}` : '—';
    const row = (label, value) => `<span>${esc(label)}</span><b class="${cls}">${value}</b>`;
    box.innerHTML = row(t('common.open'), f(b.open)) + row(t('common.high'), f(b.high))
      + row(t('common.low'), f(b.low)) + row(t('common.closePrice'), f(b.close)) + row(t('common.change'), chg);
    box.hidden = false;
    const cell = this.el.getBoundingClientRect(), host = this.chartEl.getBoundingClientRect();
    const at = placeBox(e.clientX - host.left, e.clientY - host.top, box.offsetWidth, box.offsetHeight,
      host.width - this.chart.priceScale('right').width(), host.height - this.chart.timeScale().height());
    box.style.left = `${at.left + host.left - cell.left}px`;
    box.style.top = `${at.top + host.top - cell.top}px`;
    return true;
  }

  endBarInspect() {
    const box = this.el.querySelector('.bar-inspect');
    if (box) box.hidden = true;
    if (this.destroyed) return;
    this.chart.clearCrosshairPosition();
    this.updateLegend(null);
    this.hooks.onCrosshair?.(this, { point: null, time: null });
  }

  /** Hit a visible alert line/title/price label, without stealing drawing or trading gestures. */
  alertLineHit(e) {
    const d = this.drawings;
    if (!this.hooks.onEditAlertLine || this.destroyed || this.rebuilding || this.replayPick || this.bracketPick || this.drag
      || !this.main || !this.bars.length || d.key !== this.state.symbol || d.tool !== 'cursor'
      || d.pending || d.drag || d.measuring || d.erasing || this.shiftMeasure?.session
      || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || (e.button != null && e.button > 0)
      || !this.q('.overlay.loading').hidden || !this.q('.overlay.error').hidden) return null;
    const pane = this.chart.panes()[0], paneEl = pane?.getHTMLElement();
    if (!paneEl) return null;
    const r = this.chartEl.getBoundingClientRect(), pr = paneEl.getBoundingClientRect();
    const left = this.chart.priceScale('left').width(), right = left + this.chart.timeScale().width();
    const x = e.clientX - r.left, y = e.clientY - pr.top;
    if (!(x >= left && x <= right + this.chart.priceScale('right').width() && y >= 0 && y < pane.getHeight())) return null;
    // Leave a title-sized strip plus the right scale available even when a drawing shares the level.
    const label = x >= right - Math.max(60, this.chart.options().layout.fontSize * 6);
    const a = alertAtCoordinate(this.alertList, this.state.symbol, y,
      (price) => this.main.priceToCoordinate(price), label ? 12 : 6, this.hoveredAlertId);
    if (!a) return null;
    if (x < right && this.paperHit(y)) return null;
    if (!label && d.hitTest(x - left, y)) return null; // ordinary drawing bodies retain priority
    return { id: a.id, label };
  }
  // --- events ----------------------------------------------------------------
  bindEvents() {
    this.shiftMeasure = new ShiftDragMeasure(this.chartEl, this.drawings, {
      canStart: (point) => !this.destroyed && !this.rebuilding && !this.replayPick && !this.bracketPick && !this.drag
        && this.drawings.tool === 'cursor' && !this.drawings.pending && !this.drawings.drag && this.q('.overlay.loading').hidden
        && (!point || !this.paperHit(point.y)),
      pointAt: (e, outside) => {
        const p = this.paneCoords(e, outside);
        if (!p) return null;
        return { x: Math.max(0, Math.min(this.chart.timeScale().width(), p.x)),
          y: Math.max(0, Math.min(this.chart.panes()[0].getHeight(), p.y)) };
      },
    });
    this.barInspector = new BarInspector(this.chartEl, {
      canStart: () => !this.destroyed && !this.rebuilding && !this.replayPick && !this.drag && !!this.main && this.bars.length > 0
        && this.drawings.tool === 'cursor' && !this.drawings.pending && !this.drawings.drag && !this.drawings.measuring
        && !this.drawings.erasing && !this.shiftMeasure?.session && this.q('.overlay.loading').hidden,
      // A hold on an alert line belongs to the alert (click to select, drag to move), not to the readout.
      inside: (e) => !!this.plotPoint(e) && !this.alertLineHit(e),
      show: (e) => this.inspectBarAt(e),
      end: () => this.endBarInspect(),
    });
    this.el.addEventListener('pointerdown', (e) => {
      if (!e.target.closest('.lg-toggle')) this.hooks.onActivate?.(this);
    }, true);

    // Clicks and drags for drawings are read from the DOM: the chart library drops a second click
    // within ~500 ms of the first, and dragging a drawing must not pan the chart.
    let down = null;
    const isDrawingTool = () => {
      const t = this.drawings.tool;
      return t && t !== 'cursor' && t !== 'pointer' && t !== 'dot';
    };
    this.chartEl.addEventListener('pointerdown', (e) => {
      if (down && down.pointerId !== e.pointerId && this.chart.pointers.has(down.pointerId)) { down.multi = true; return; }
      down = { x: e.clientX, y: e.clientY, time: Date.now(), pointerId: e.pointerId, maxDist: 0 };
      this.dragged = false;
      if (e.button !== 0) return;
      if (this.alertLineHit(e)?.label) return; // a title click must not begin a co-located drawing drag
      const p = this.paneCoords(e);
      if (!p || this.replayPick) return;
      if (this.bracketPick) {
        this.chart.applyOptions({ handleScroll: false, handleScale: false });
        return;
      }
      if (isDrawingTool()) {
        return;
      }
      if (e.pointerType === 'touch' && this.chart.crosshairActive) return;
      if (this.beginPaperDrag(p, e)) return;
      const isTouch = e.pointerType === 'touch';
      if (!this.drawings.beginDrag(p.x, p.y, isTouch)) return;
      e.preventDefault();
      e.stopPropagation();
      try { this.chartEl.setPointerCapture(e.pointerId); } catch {}
      this.chartEl.style.touchAction = 'none';
      this.chart.applyOptions({ handleScroll: false, handleScale: false });
      let dragRAF = 0;
      let latestMove = null;
      const move = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        const q = this.paneCoords(ev, true);
        if (!q) return;
        latestMove = { x: q.x, y: q.y, shift: ev.shiftKey };
        if (dragRAF) return;
        dragRAF = requestAnimationFrame(() => {
          dragRAF = 0;
          if (latestMove) {
            this.drawings.dragMove(latestMove.x, latestMove.y, latestMove.shift);
            if (this.drawings.selected && (this.drawings.selected.type === 'long' || this.drawings.selected.type === 'short')) {
              this.updateDrawBarTrade(this.drawings.selected);
              this.hooks.onDrawingSync?.(this, this.drawings.selected);
            }
          }
        });
      };
      const up = (ev) => {
        if (ev && ev.pointerId !== undefined && ev.pointerId !== e.pointerId) return;
        if (dragRAF) { cancelAnimationFrame(dragRAF); dragRAF = 0; }
        if (latestMove) this.drawings.dragMove(latestMove.x, latestMove.y, latestMove.shift);
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        try { this.chartEl.releasePointerCapture(e.pointerId); } catch {}
        this.chartEl.style.touchAction = '';
        if (this.drawings.drag?.moved) this.dragged = true;
        this.drawings.endDrag();
        this.chart.applyOptions({ handleScroll: true, handleScale: true });
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    }, true);

    // Drawing taps: use pointerup directly (mobile 'click' events are unreliable
    // because Lightweight Charts' internal touch handling consumes the gesture).
    this.chartEl.addEventListener('pointerup', (e) => {
      const start = down;
      if (!start) return;
      // Only process if this is the same pointer and it was a quick tap (not a drag)
      if (e.pointerId !== start.pointerId) return;
      const dist = Math.max(start.maxDist, Math.hypot(e.clientX - start.x, e.clientY - start.y));
      const elapsed = Date.now() - start.time;

      if (this.bracketPick) {
        this.chart.applyOptions({ handleScroll: true, handleScale: true });
        down = null;
        if (dist <= 20 && elapsed <= 600) {
          e.preventDefault();
          e.stopPropagation();
          const p = this.paneCoords(e);
          const px = p && this.main ? this.main.coordinateToPrice(p.y) : null;
          const kind = this.bracketPick;
          this.setBracketPick(null);
          if (Number.isFinite(px) && px > 0) this.hooks.onPaperAction?.(this, { kind: `set-${kind}`, price: px });
        }
        return;
      }

      if (isDrawingTool()) {
        if (start.multi || dist > 4 || elapsed > 500 || !this.paneCoords(e)) { down = null; return; }
        down = null;
        e.preventDefault();
        this.chart.flushCrosshair();
        const p = e.pointerType === 'touch' ? this.chart.crosshair?.point : this.paneCoords(e);
        if (!p) return;
        this.drawings.handleMove({ point: p, sourceEvent: e });
        this.drawings.handleClick({ point: p, shift: e.shiftKey ?? false });
        return;
      }

      if (this.chart.crosshairActive && !this.drawings.drag && !this.drag) {
        down = null;
        return;
      }

      // Triple-click (3 taps) on candles / plot area opens Chart Settings -> Symbol tab.
      if ((e.button == null || e.button === 0) && !this.drawings.drag && !this.drag && !this.dragged && dist <= 18 && elapsed <= 450
        && !e.target.closest('.legend, .pane-legends, .paper-hud, .trade-live-hud, .draw-bar, .cell-tools, .to-latest, .price-axis-actions, .scale-modes-hud, .scale-unit-badge, .lg-buy-sell')) {
        const p = this.paneCoords(e);
        if (p && !this.alertLineHit(e) && !this.drawings.hitTest(p.x, p.y, 12)) {
          const prev = this._candleTap;
          const now = Date.now();
          const count = prev && (now - prev.t) < 550 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 28 ? prev.count + 1 : 1;
          this._candleTap = { t: now, x: e.clientX, y: e.clientY, count };
          if (count >= 3) {
            this._candleTap = null;
            down = null;
            e.preventDefault();
            e.stopPropagation();
            this.hooks.onActivate?.(this);
            this.hooks.onChartSettings?.(this, 'symbol');
            return;
          }
        } else {
          this._candleTap = null;
        }
      } else {
        this._candleTap = null;
      }

      // On touch in cursor mode, require a double-tap on a drawing to select it for dragging.
      // Single tap on empty space deselects the current drawing.
      if (e.pointerType === 'touch' && !this.drawings.drag && !this.drag && !this.dragged && dist <= 18 && elapsed <= 600
        && !e.target.closest('.legend, .pane-legends, .paper-hud, .trade-live-hud, .draw-bar, .cell-tools, .to-latest, .price-axis-actions, .scale-modes-hud, .scale-unit-badge, .lg-buy-sell')) {
        down = null;
        const p = this.paneCoords(e);
        if (!p || this.replayPick) return;
        const alert = this.alertLineHit(e);
        if (alert) { e.preventDefault(); this.hooks.onEditAlertLine(this, alert.id); return; }
        const hit = this.drawings.hitTest(p.x, p.y, 22);
        const now = performance.now();
        const prevTap = this._lastDrawTap;
        if (hit) {
          if (prevTap && prevTap.id === hit && now - prevTap.at < 400) {
            this._lastDrawTap = null;
            this.drawings.select(hit);
          } else {
            this._lastDrawTap = { id: hit, at: now };
          }
        } else {
          this._lastDrawTap = null;
          if (this.drawings.selectedId) this.drawings.select(null);
        }
      }
    }, true);

    this.chartEl.addEventListener('pointercancel', () => {
      if (isDrawingTool()) {
        this.chart.applyOptions({ handleScroll: true, handleScale: true });
      }
      down = null;
    }, true);

    this.chartEl.addEventListener('pointermove', (e) => {
      if (down && down.pointerId === e.pointerId) down.maxDist = Math.max(down.maxDist, Math.hypot(e.clientX - down.x, e.clientY - down.y));
      if (!isDrawingTool() || this.replayPick) return;
      if (e.pointerType === 'touch') return; // the chart crosshair owns the relative touch position
      const p = this.paneCoords(e, true);
      if (p) {
        this.drawings.handleMove({ point: p, sourceEvent: e });
        this.chart.moveCrosshair(p, 0, e);
      }
    }, true);
    // Prevent Android/iOS browsers or chart's kinetic touch handler from hijacking drag (~0.2in in)
    this.chartEl.addEventListener('touchstart', (e) => {
      if (this.drawings.drag || this.drag || this.bracketPick) { e.preventDefault(); e.stopPropagation(); }
    }, { passive: false, capture: true });
    this.chartEl.addEventListener('touchmove', (e) => {
      if (this.drawings.drag || this.drag || this.bracketPick || isDrawingTool()) { e.preventDefault(); e.stopPropagation(); }
    }, { passive: false, capture: true });
    this.chartEl.addEventListener('dblclick', (e) => {
      const p = this.paneCoords(e);
      if (!p || this.replayPick || this.drawings.tool !== 'cursor') return;
      const id = this.drawings.hitTest(p.x, p.y, 18);
      if (!id) return;
      e.preventDefault();
      e.stopPropagation();
      // Double-click selects the drawing ONLY; open settings via the gear button on the drawing toolbar.
      this.drawings.select(id);
    });
    this.chartEl.addEventListener('click', (e) => {
      const start = down;
      down = null;
      // Drawing tools already handled in pointerup above
      if (isDrawingTool()) return;
      if (!start || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) return;
      if (this.dragged) { this.dragged = false; return; }
      if (this.replayPick) { this.pickReplayAt(this.paneCoords(e)); return; }
      const alert = this.alertLineHit(e);
      if (alert) { e.preventDefault(); this.hooks.onEditAlertLine(this, alert.id); return; }
      this.drawings.handleClick({ point: this.paneCoords(e), shift: e.shiftKey });
    }, true);

    this.chart.subscribeCrosshairMove((param) => {
      if (this.rebuilding) return;
      const real = !!param.sourceEvent; // false when another chart moved our crosshair
      if (real || !param.point) {
        const id = param.hoveredObjectId;
        this.hoveredAlertId = typeof id === 'string' && id.startsWith(ALERT_LINE_ID_PREFIX) ? id.slice(ALERT_LINE_ID_PREFIX.length) : null;
      }
      if (real || this.chart.drawingCrosshair) this.drawings.handleMove(param);
      if (this.replayPick) this.movePick(param);
      else if (real && !this.drag) {
        this.chartEl.style.cursor = this.bracketPick ? 'crosshair' : (param.point && this.paperHit(param.point.y, 8) ? 'ns-resize' : (!param.sourceEvent.buttons && this.alertLineHit(param.sourceEvent) ? 'pointer' : ''));
      }
      this.updateLegend(param);
      this.positionPaneLegends();
      if (this.paperLines.size) this.positionPaperHud();
      if (real || !param.point) this.hooks.onCrosshair?.(this, param);
    });

    const toLatest = this.q('.to-latest');
    toLatest.addEventListener('click', () => { this.chart.timeScale().scrollToRealTime(); toLatest.hidden = true; });
    this.chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      this.updateToLatest(range);
      this.loadOlderAhead(range);
      this.syncAlpacaHint(range);
      this.positionPaperHud();
      this.applyHighLowLines();
      this.eventsOverlay?.schedule();
      if (!this.loading && this.bars.length && Date.now() >= (this._suppressRangeUntil || 0)) {
        const cur = captureVisibleUtcRange(this.chart.timeScale(), (time) => this.utcAt(time));
        const tgt = this._syncTargetUtc;
        const matched = cur && tgt && Math.abs(cur.from - tgt.from) <= Math.max(1, this.tf.sec * 0.05)
          && Math.abs(cur.to - tgt.to) <= Math.max(1, this.tf.sec * 0.05);
        if (!matched) {
          this._syncTargetUtc = null;
          this.hooks.onTimeRange?.(this, cur);
        }
      }
    });
    this.q('.lg-buy-sell').addEventListener('click', (e) => {
      const side = e.target.closest('[data-bs]')?.dataset.bs;
      if (!side) return;
      e.stopPropagation();
      this.hooks.onActivate?.(this);
      this.hooks.onBuySellClick?.(this, side);
    });
    for (const type of ['pointerdown', 'dblclick']) {
      this.q('.lg-buy-sell').addEventListener(type, (e) => e.stopPropagation());
      this.q('.scale-modes-hud').addEventListener(type, (e) => e.stopPropagation());
    }
    this.q('.scale-modes-hud').addEventListener('click', (e) => {
      const act = e.target.closest('[data-sm]')?.dataset.sm;
      if (!act) return;
      e.stopPropagation();
      if (act === 'auto') {
        const sid = this.scaleId();
        const cur = this.chart.priceScale(sid).options().autoScale !== false;
        this.chart.priceScale(sid).applyOptions({ autoScale: !cur });
        this.syncScaleModesHud();
      } else if (act === 'log') {
        this.setLogScale(!this.state.logScale);
        this.hooks.onLogChange?.(this);
      }
    });
    this.chartEl.addEventListener('wheel', () => requestAnimationFrame(() => this.positionPaperHud()), { passive: true });
    this.chartEl.addEventListener('pointermove', (e) => {
      if (e.buttons > 0 && this.paperLines.size) requestAnimationFrame(() => this.positionPaperHud());
    }, { passive: true });

    this.bindPaperHudEvents();
    this.q('.hist-ask').addEventListener('click', (e) => { const b = e.target.closest('[data-ha]'); if (b) this.answerHistory(b.dataset.ha === 'yes'); });
    this.q('.hist-hint').addEventListener('click', (e) => {
      const b = e.target.closest('[data-hh]');
      if (!b) return;
      this.q('.hist-hint').hidden = true;
      if (b.dataset.hh === 'key') this.hooks.onAlpacaKey?.(this);
      else alpacaHintClosed.add(`${this.state.symbol}|${this.tf.id}`); // this chart only
    });

    this.resizeObserver = new ResizeObserver(() => { this.positionPaneLegends(); this.positionPaperHud(); this.eventsOverlay?.schedule(); });
    this.resizeObserver.observe(this.chartEl);
    this.chartEl.addEventListener('mouseup', () => requestAnimationFrame(() => { this.positionPaneLegends(); this.positionPaperHud(); this.eventsOverlay?.schedule(); }));

    const onLegendClick = (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      if (btn.dataset.act === 'all-eye') { this.setAllIndicatorsHidden(btn.getAttribute('aria-pressed') === 'true'); return; }
      const row = btn.closest('.lg-row');
      if (btn.dataset.act === 'rm-cmp') { this.removeCompare(row.dataset.cmp); return; }
      const id = row.dataset.id;
      if (btn.dataset.act === 'eye') this.setIndicatorHidden(id, !isHidden(this.live.get(id)?.inst));
      else if (btn.dataset.act === 'remove') this.removeIndicator(id);
      else if (btn.dataset.act === 'code') this.hooks.onEditScript?.(this, this.live.get(id)?.inst.scriptId);
      else this.openSettings(id, btn);
    };
    this.q('.legend').addEventListener('click', onLegendClick);
    this.q('.pane-legends').addEventListener('click', onLegendClick);

    const legendToggle = this.q('.lg-toggle');
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick', 'touchstart', 'touchend', 'wheel', 'keydown', 'keyup']) {
      legendToggle.addEventListener(type, (e) => e.stopPropagation());
    }
    legendToggle.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleIndicatorLegend();
    });

    this.q('.cell-tools').addEventListener('click', (e) => {
      const act = e.target.closest('[data-cell]')?.dataset.cell;
      if (act === 'max') this.hooks.onMaximize?.(this);
      if (act === 'pop') this.hooks.onPopout?.(this);
    });

    const bar = this.q('.draw-bar');
    const VP_TYPES = new Set(['vprofile', 'frvp', 'fvpr', 'anchoredVp', 'periodicVp', 'sessionVp', 'vrvp', 'sessionVpHd']);
    bar.addEventListener('click', (e) => {
      const color = e.target.closest('[data-color]')?.dataset.color;
      if (color) { this.drawings.updateSelected({ color }); return; }
      const style = e.target.closest('[data-stroke]')?.dataset.stroke;
      if (style) { this.drawings.updateSelected({ style }); return; }
      const act = e.target.closest('[data-db]')?.dataset.db;
      if (act === 'delete') { this.closeDbPop(); this.drawings.deleteSelected(); }
      if (act === 'duplicate') { this.closeDbPop(); this.drawings.duplicateSelected(); }
      if (act === 'tpl') {
        this.closeDbPop();
        const btn = e.target.closest('[data-db="tpl"]');
        if (popoverOpen('tpl-draw') && drawTpl.view === this) closeDrawTemplates();
        else { closeFibPanel(); closeAvwapPanel(); closeVpPanel(); closePointEditor(); drawTpl.view = this; renderDrawTemplates(btn); }
      }
      if (act === 'width-pop') {
        const btn = e.target.closest('[data-db="width-pop"]');
        this.toggleDbWidthPop(btn);
      }
      if (act === 'more-pop') {
        const btn = e.target.closest('[data-db="more-pop"]');
        this.toggleDbMorePop(btn);
      }
      if (act === 'lock') this.drawings.toggleLockSelected();
      if (act === 'labels') {
        const d = this.drawings.selected;
        if (d) this.drawings.updateSelected({ labels: d.labels === false ? undefined : false });
      }
      if (act === 'alert') {
        const d = this.drawings.selected;
        if (d) this.hooks.onCreateAlert?.(this, d.p1.price);
      }
      if (act === 'trade-buy' || act === 'trade-sell') {
        const d = this.drawings.selected;
        if (d) this.hooks.onDrawingTrade?.(this, d, act === 'trade-buy' ? 'buy' : 'sell');
      }
      if (act === 'fib') {
        this.closeDbPop();
        const anchor = e.target.closest('[data-db="fib"]');
        const sel = this.drawings.selected;
        if (sel && VP_TYPES.has(sel.type)) this.toggleVpPanel(anchor);
        else if (sel?.type === 'fib') this.toggleFibPanel(anchor);
        else if (sel?.type === 'avwap') this.toggleAvwapPanel(anchor);
        else if (sel) this.openDrawingStyleModal(sel);
      }
      if (act === 'avwap') this.toggleAvwapPanel(e.target.closest('[data-db="avwap"]'));
      if (act === 'edit') this.togglePointEditor(e.target.closest('[data-db="edit"]'));
    });

    // Drag grip so the floating drawing pill can be repositioned anywhere over the chart.
    const grip = bar.querySelector('.db-grip');
    grip?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX, startY = e.clientY;
      const r = bar.getBoundingClientRect();
      const pr = this.el.getBoundingClientRect();
      const origLeft = r.left - pr.left;
      const origTop = r.top - pr.top;
      bar.style.right = 'auto';
      bar.style.bottom = 'auto';
      bar.style.transform = 'none';
      bar.style.left = `${origLeft}px`;
      bar.style.top = `${origTop}px`;
      const onMove = (ev) => {
        const lx = Math.max(8, Math.min(pr.width - r.width - 8, origLeft + ev.clientX - startX));
        const ty = Math.max(8, Math.min(pr.height - r.height - 8, origTop + ev.clientY - startY));
        bar.style.left = `${lx}px`;
        bar.style.top = `${ty}px`;
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
    bar.querySelector('.db-text').addEventListener('input', (e) => this.drawings.updateSelected({ text: e.target.value }));
    bar.querySelector('.db-text').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
    const sizeEl = bar.querySelector('.db-size input');
    const commitSize = (v) => {
      if (v !== '' && Number.isFinite(Number(v))) this.drawings.updateSelected({ size: Number(v) });
    };
    sizeEl.addEventListener('input', (e) => commitSize(e.target.value));
    sizeEl.addEventListener('change', (e) => commitSize(e.target.value));
    const widthEl = bar.querySelector('.db-width input');
    const commitWidth = (v) => {
      if (v !== '' && Number.isFinite(Number(v))) this.drawings.updateSelected({ width: clampWidth(v) });
    };
    widthEl.addEventListener('input', (e) => commitWidth(e.target.value));
    widthEl.addEventListener('change', (e) => {
      commitWidth(e.target.value);
      const d = this.drawings.selected;
      if (d) widthEl.value = strokeOf(d).width;
    });
    widthEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
    bar.addEventListener('keydown', (e) => e.stopPropagation());
  }

  /** The gear on a selected Fib: its levels and options (fib-panel.js). The Fib keeps them in `d.fib`. */
  toggleFibPanel(anchor) {
    const d = this.drawings.selected;
    if (!d || d.type !== 'fib') return;
    if (fibPanelId() === d.id) { closeFibPanel(); return; }
    closeSettings();
    closeDrawTemplates();
    openFibPanel(anchor, d, {
      onChange: (fib) => this.drawings.updateSelected({ fib }),
      onReset: () => this.drawings.updateSelected({ fib: undefined, labels: undefined }),
      onCoordChange: (drawing) => this.drawings.updateSelected({ p1: drawing.p1, p2: drawing.p2 }),
    });
  }

  openDrawingStyleModal(d) {
    closeFibPanel();
    closeAvwapPanel();
    closeVpPanel();
    closeSettings();
    closeDrawTemplates();
    const title = TOOLS[d.type]?.label || 'Drawing';
    openDrawingSettingsModal(d, {
      title,
      onChange: (updated) => {
        if (!updated) return;
        this.drawings.updateSelected({
          color: updated.color,
          fillColor: updated.fillColor,
          lineWidth: updated.lineWidth,
          width: updated.lineWidth,
          showBorder: updated.showBorder,
          extendLeft: updated.extendLeft,
          extendRight: updated.extendRight,
          midline: updated.midline,
          midColor: updated.midColor,
          priceLabels: updated.priceLabels,
          timeLabels: updated.timeLabels,
          label: updated.label,
          textColor: updated.textColor,
          size: updated.size,
          p1: updated.p1,
          p2: updated.p2,
        });
      },
    });
  }

  toggleAvwapPanel(anchor) {
    const d = this.drawings.selected;
    if (!d || d.type !== 'avwap') return;
    if (avwapPanelId() === d.id) { closeAvwapPanel(); return; }
    closeFibPanel(); closeVpPanel(); closeSettings(); closeDrawTemplates();
    openAvwapPanel(anchor, d, {
      onChange: (avwap) => this.drawings.updateSelected({ avwap }),
      onReset: () => this.drawings.updateSelected({ avwap: undefined }),
    });
  }

  closeDbPop() {
    if (this._dbPop) { this._dbPop.remove(); this._dbPop = null; this._dbPopKind = null; }
    if (this._dbPopOutside) { document.removeEventListener('mousedown', this._dbPopOutside); this._dbPopOutside = null; }
  }

  _openDbPop(anchor, kind, html, bind) {
    if (this._dbPop && this._dbPopKind === kind) { this.closeDbPop(); return; }
    this.closeDbPop();
    closeDrawTemplates();
    const pop = document.createElement('div');
    pop.className = 'db-pop';
    pop.innerHTML = html;
    document.body.append(pop);
    this._dbPop = pop;
    this._dbPopKind = kind;
    bind?.(pop);
    const r = anchor.getBoundingClientRect();
    pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 224))}px`;
    pop.style.top = `${Math.max(8, Math.min(r.bottom + 8, window.innerHeight - pop.offsetHeight - 12))}px`;
    this._dbPopOutside = (e) => {
      if (!pop.contains(e.target) && !anchor.contains(e.target)) this.closeDbPop();
    };
    setTimeout(() => { if (this._dbPopOutside) document.addEventListener('mousedown', this._dbPopOutside); }, 0);
  }

  toggleDbWidthPop(anchor) {
    const d = this.drawings.selected;
    if (!d) return;
    const { style, width } = strokeOf(d);
    const curW = d.lineWidth || width || 1;
    const html = `
      <div class="db-pop-label">Line Width</div>
      <div class="db-pop-row">
        ${[1, 2, 3, 4].map((w) => `<button type="button" class="db-pop-chip${curW === w ? ' on' : ''}" data-pw="${w}">${w}px</button>`).join('')}
      </div>
      <div class="db-pop-label">Line Style</div>
      <div class="db-pop-row">
        ${['solid', 'dashed', 'dotted'].map((s) => `<button type="button" class="db-pop-chip${style === s ? ' on' : ''}" data-ps="${s}">${s[0].toUpperCase()}${s.slice(1)}</button>`).join('')}
      </div>
      <div class="db-pop-label">Color</div>
      <div class="db-pop-row">
        ${DRAW_COLORS.map((c) => `<button type="button" class="db-pop-swatch${d.color === c ? ' on' : ''}" data-pc="${c}" style="background:${c}" aria-label="Color ${c}"></button>`).join('')}
      </div>
    `;
    this._openDbPop(anchor, 'width', html, (pop) => {
      pop.addEventListener('click', (e) => {
        const pw = e.target.closest('[data-pw]')?.dataset.pw;
        if (pw) {
          const nw = clampWidth(Number(pw));
          this.drawings.updateSelected({ width: nw, lineWidth: nw });
          pop.querySelectorAll('[data-pw]').forEach((b) => b.classList.toggle('on', Number(b.dataset.pw) === nw));
          const btn = this.q('[data-db="width-pop"]');
          if (btn) btn.textContent = `${nw}px`;
        }
        const ps = e.target.closest('[data-ps]')?.dataset.ps;
        if (ps) {
          this.drawings.updateSelected({ style: ps });
          pop.querySelectorAll('[data-ps]').forEach((b) => b.classList.toggle('on', b.dataset.ps === ps));
        }
        const pc = e.target.closest('[data-pc]')?.dataset.pc;
        if (pc) {
          this.drawings.updateSelected({ color: pc });
          pop.querySelectorAll('[data-pc]').forEach((b) => b.classList.toggle('on', b.dataset.pc === pc));
        }
      });
    });
  }

  toggleDbMorePop(anchor) {
    const d = this.drawings.selected;
    if (!d) return;
    const html = `
      <button type="button" class="db-pop-item" data-pm="duplicate"><span>Duplicate</span></button>
      <button type="button" class="db-pop-item" data-pm="edit"${editablePoints(d).length ? '' : ' hidden'}><span>Coordinates</span></button>
      <button type="button" class="db-pop-item" data-pm="labels"${['long', 'short', 'avwap'].includes(d.type) ? '' : ' hidden'}><span>${d.labels === false ? 'Show labels' : 'Hide labels'}</span></button>
      <button type="button" class="db-pop-item" data-pm="alert"${d.type === 'hline' || d.type === 'hray' ? '' : ' hidden'}><span>Add price alert</span></button>
      <button type="button" class="db-pop-item" data-pm="settings"><span>Settings…</span></button>
      <button type="button" class="db-pop-item" data-pm="delete" style="color:#EF4444;"><span>Remove</span></button>
    `;
    this._openDbPop(anchor, 'more', html, (pop) => {
      pop.addEventListener('click', (e) => {
        const pm = e.target.closest('[data-pm]')?.dataset.pm;
        if (!pm) return;
        this.closeDbPop();
        if (pm === 'duplicate') this.drawings.duplicateSelected();
        else if (pm === 'edit') this.togglePointEditor(anchor);
        else if (pm === 'labels') this.drawings.updateSelected({ labels: d.labels === false ? undefined : false });
        else if (pm === 'alert') this.hooks.onCreateAlert?.(this, d.p1.price);
        else if (pm === 'settings') this.q('[data-db="fib"]')?.click();
        else if (pm === 'delete') this.drawings.deleteSelected();
      });
    });
  }

  /** The sliders icon on any Volume Profile drawing: Inputs | Style | Coordinates | Visibility modal (vp-panel.js). */
  toggleVpPanel(anchor) {
    const d = this.drawings.selected;
    const VP_TYPES = new Set(['vprofile', 'frvp', 'fvpr', 'anchoredVp', 'periodicVp', 'sessionVp', 'vrvp', 'sessionVpHd']);
    if (!d || !VP_TYPES.has(d.type)) return;
    if (vpPanelId() === d.id) { closeVpPanel(); return; }
    closeFibPanel();
    closeAvwapPanel();
    closeSettings();
    closeDrawTemplates();
    openVpPanel(anchor, d, {
      onChange: (vp) => this.drawings.updateSelected({ vp }),
      onReset: () => this.drawings.updateSelected({ vp: undefined }),
      onCoordChange: (drawing) => this.drawings.updateSelected({ p1: drawing.p1, p2: drawing.p2 }),
    });
  }

  /** Exact prices, dates and a label for the selected drawing (issue #6; point-editor.js). */
  openPointEditorFor(d, anchor) {
    if (!d || !editablePoints(d).length) return;
    closeFibPanel();
    closeAvwapPanel();
    closeVpPanel();
    closeSettings();
    closeDrawTemplates();
    openPointEditor(anchor, d, {
      title: TOOLS[d.type]?.label || '',
      daily: this.tf.daily,
      precision: this.meta?.precision ?? 2,
      decimalComma: (1.5).toLocaleString(locale).includes(','),
      toDisplay: (t) => clockSeconds(this.meta, t, this.tzZone, this.tf.daily),
      fromDisplay: (t) => chartSeconds(this.meta, t, this.tzZone, this.tf.daily),
      onChange: (patch) => this.drawings.updateSelected(patch),
    });
  }

  togglePointEditor(anchor) {
    const d = this.drawings.selected;
    if (!d) return;
    if (pointEditorId() === d.id) { closePointEditor(); return; }
    this.openPointEditorFor(d, anchor);
  }

  showDrawBar(d) {
    const bar = this.q('.draw-bar');
    bar.hidden = !d;
    if (!d || fibPanelId() !== d.id) closeFibPanel(); // the panel belongs to the Fib that was selected
    if (!d || avwapPanelId() !== d.id) closeAvwapPanel();
    if (!d || vpPanelId() !== d.id) closeVpPanel(); // likewise for a volume profile
    if (drawTpl.view === this && (!d || drawTpl.id !== d.id)) closeDrawTemplates(); // and the templates to that drawing
    if (!d || pointEditorId() !== d.id) closePointEditor();
    else refreshPointEditor(d); // dragged or edited: show the new values
    if (!d) { this.closeDbPop(); return; }
    bar.querySelectorAll('[data-color]').forEach((b) => b.classList.toggle('on', b.dataset.color === d.color));
    const text = bar.querySelector('.db-text');
    const symbol = isSymbol(d.type);
    const hasSize = SIZE_TOOLS.has(d.type);
    const hasText = TEXT_EDIT_TOOLS.has(d.type);
    text.hidden = true;
    if (hasText && document.activeElement !== text) text.value = d.text || '';
    const size = bar.querySelector('.db-size');
    size.hidden = true;
    if (hasSize) {
      const defSize = d.type === 'text' ? 14 : (symbol ? SYMBOL_SIZE.default : 13);
      const curSize = d.size ?? defSize;
      const range = size.querySelector('input');
      if (document.activeElement !== range) range.value = curSize;
      size.querySelector('output').textContent = `${curSize}px`;
      size.title = symbol ? t('chart.symbolSize') : 'Size (px)';
    }
    if (symbol && this.drawings.focusText) { // just placed: type its label straight away
      this.drawings.focusText = false;
      requestAnimationFrame(() => { text.focus(); });
    }
    const stroke = bar.querySelector('.db-stroke');
    stroke.hidden = true;
    if (!stroke.hidden) {
      const { style, width } = strokeOf(d);
      stroke.querySelectorAll('[data-stroke]').forEach((b) => b.classList.toggle('on', b.dataset.stroke === style));
      const input = stroke.querySelector('input');
      if (document.activeElement !== input) input.value = width;
    }
    bar.querySelector('[data-db="alert"]').hidden = true;
    bar.querySelector('.db-colors').hidden = true;
    const labels = bar.querySelector('[data-db="labels"]');
    labels.hidden = true;
    bar.querySelector('[data-db="fib"]').hidden = false;
    bar.querySelector('[data-db="avwap"]').hidden = true;
    bar.querySelector('[data-db="edit"]').hidden = true;
    const wBtn = bar.querySelector('[data-db="width-pop"]');
    if (wBtn) wBtn.textContent = `${d.lineWidth || strokeOf(d).width || 1}px`;
    const lock = bar.querySelector('[data-db="lock"]');
    lock.classList.toggle('on', !!d.locked);
    lock.innerHTML = d.locked ? ICON_LOCK : ICON_UNLOCK;
    lock.title = t(d.locked ? 'draw.unlock' : 'draw.lock');
    lock.setAttribute('aria-label', lock.title);
    lock.setAttribute('aria-pressed', String(!!d.locked));
    const shown = d.labels !== false;
    labels.classList.toggle('on', shown);
    labels.title = t(shown ? 'chart.labelsHide' : 'chart.labelsShow');
    labels.setAttribute('aria-pressed', String(shown));
    this.updateDrawBarTrade(d);
    if (d.type === 'long' || d.type === 'short') this.hooks.onDrawingSync?.(this, d);
    if (!d) this.closeDbPop();
  }

  updateDrawBarTrade(d = this.drawings.selected) {
    const box = this.q('.draw-bar .db-trade');
    if (!box) return;
    if (!d || (d.type !== 'long' && d.type !== 'short')) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    const p = this.effectivePrecision();
    const step = p >= 4 ? Number((10 ** -p).toFixed(p)) : p === 3 ? 0.1 : p === 2 ? 0.1 : 1;
    const rnd = (_, px) => Number(px.toFixed(Math.min(10, Math.max(p, 2))));
    const px = this.feed ? this.lastBar?.close : undefined;
    const typeLabel = (k) => (k === 'limit' ? t('paper.type.limit') : k === 'stop' ? t('paper.type.stop') : t('paper.type.market'));
    for (const side of ['buy', 'sell']) {
      const btn = box.querySelector(`[data-db="trade-${side}"]`);
      if (!btn) continue;
      const plan = planFromPositionDrawing(d, px, this.state.symbol, rnd, step, side);
      const native = (d.type === 'long' && side === 'buy') || (d.type === 'short' && side === 'sell');
      btn.classList.toggle('is-primary', native);
      btn.textContent = `${side === 'buy' ? t('common.buy') : t('common.sell')} · ${typeLabel(plan?.type || 'market')}`;
    }
  }

  // --- main series -------------------------------------------------------------
  scaleId() {
    return getChartSettings().scalesAndLines.scalesPlacement === 'left' ? 'left' : 'right';
  }

  seriesColors() {
    const cs = getChartSettings();
    const col = resolvedSettingColors(cs);
    return {
      ...col,
      bodyVisible: cs.symbol.bodyVisible !== false,
      borderVisible: !!cs.symbol.borderVisible,
      wickVisible: cs.symbol.wickVisible !== false,
      prevCloseColoring: !!cs.symbol.colorBasedOnPrevClose,
      line: CANDLES.line,
    };
  }

  mainPoint(i) {
    const b = this.bars[i];
    const sc = this.seriesColors();
    switch (this.state.chartType) {
      case 'line': case 'area': case 'linemarkers': case 'stepline': case 'baseline':
        return { time: b.time, value: b.close };
      case 'columns': {
        const prev = this.bars[i - 1];
        const up = prev ? b.close >= prev.close : b.close >= b.open;
        return { time: b.time, value: b.close, color: alpha(up ? sc.upColor : sc.downColor, 0.65) };
      }
      case 'heikin': {
        const h = this.ha[i];
        if (!sc.prevCloseColoring || !h) return h;
        const prev = this.ha[i - 1];
        const up = prev ? h.close >= prev.close : h.close >= h.open;
        return {
          ...h,
          color: sc.bodyVisible ? (up ? sc.upColor : sc.downColor) : 'rgba(0,0,0,0)',
          borderColor: up ? sc.borderUpColor : sc.borderDownColor,
          wickColor: up ? sc.wickUpColor : sc.wickDownColor,
        };
      }
      default: {
        const pt = { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close };
        if (sc.prevCloseColoring && i > 0) {
          const prev = this.bars[i - 1];
          const up = b.close >= prev.close;
          const hollow = this.state.chartType === 'hollow';
          pt.color = (!hollow && sc.bodyVisible) ? (up ? sc.upColor : sc.downColor) : 'rgba(0,0,0,0)';
          pt.borderColor = up ? sc.borderUpColor : sc.borderDownColor;
          pt.wickColor = up ? sc.wickUpColor : sc.wickDownColor;
        }
        return pt;
      }
    }
  }

  createMainSeries() {
    const cs = getChartSettings();
    const sc = this.seriesColors();
    const sl = cs.scalesAndLines;
    const symHidden = sl.symbolLabel === 'hidden';
    const common = {
      priceFormat: this.priceFormat(),
      autoscaleInfoProvider: this.autoscaleWithExt,
      priceScaleId: this.scaleId(),
      lastValueVisible: !symHidden,
      priceLineVisible: sl.symbolLabel === 'valueLine',
      priceLineColor: sc.symbolColor,
    };
    const upFill = sc.bodyVisible ? sc.upColor : 'rgba(0,0,0,0)';
    const downFill = sc.bodyVisible ? sc.downColor : 'rgba(0,0,0,0)';
    const candle = {
      upColor: upFill,
      downColor: downFill,
      borderVisible: sc.borderVisible || !sc.bodyVisible,
      borderUpColor: sc.borderUpColor,
      borderDownColor: sc.borderDownColor,
      wickVisible: sc.wickVisible,
      wickUpColor: sc.wickUpColor,
      wickDownColor: sc.wickDownColor,
    };
    const line = { ...common, color: sc.line, lineWidth: 2 };
    const c = this.chart;
    switch (this.state.chartType) {
      case 'bars': this.main = c.addSeries(LWC.BarSeries, { ...common, upColor: sc.upColor, downColor: sc.downColor }, 0); break;
      case 'line': this.main = c.addSeries(LWC.LineSeries, line, 0); break;
      case 'linemarkers': this.main = c.addSeries(LWC.LineSeries, { ...line, pointMarkersVisible: true, pointMarkersRadius: 2.5 }, 0); break;
      case 'stepline': this.main = c.addSeries(LWC.LineSeries, { ...line, lineType: LWC.LineType.WithSteps }, 0); break;
      case 'area':
        this.main = c.addSeries(LWC.AreaSeries, {
          ...common, lineColor: sc.line, lineWidth: 2, topColor: alpha(sc.line, 0.28), bottomColor: alpha(sc.line, 0.02),
        }, 0); break;
      case 'baseline':
        this.main = c.addSeries(LWC.BaselineSeries, {
          ...common, lineWidth: 2,
          baseValue: { type: 'price', price: this.baselinePrice() },
          topLineColor: sc.upColor, topFillColor1: alpha(sc.upColor, 0.28), topFillColor2: alpha(sc.upColor, 0.04),
          bottomLineColor: sc.downColor, bottomFillColor1: alpha(sc.downColor, 0.04), bottomFillColor2: alpha(sc.downColor, 0.28),
        }, 0); break;
      case 'columns': this.main = c.addSeries(LWC.HistogramSeries, { ...common, base: this.columnsBase() }, 0); break;
      case 'hollow':
        this.main = c.addSeries(LWC.CandlestickSeries, {
          ...common, ...candle, upColor: 'rgba(0,0,0,0)', borderVisible: true,
        }, 0); break;
      default: this.main = c.addSeries(LWC.CandlestickSeries, { ...common, ...candle }, 0);
    }
    this.main.attachPrimitive(this.drawings);
    this.main.attachPrimitive(this.countdown);
    this.main.attachPrimitive(this.sessionBreaks);
    this.orderflow?.attachSeries(this.main);
    c.panes()[0]?.setPreserveEmptyPane(true);
    this.prevDayLine = null;
    this.highLine = null;
    this.lowLine = null;
    this.bidLine = null;
    this.askLine = null;
    this.applyScaleMode();
    this.applyAlertLines();
    this.applyExtLine();
    this.applyAuxLines();
    this.applyWatermark();
    for (const x of this.paperLines.values()) x.line = null;
    this.applyPaperLines();
    for (const x of this.liveLines.values()) x.line = null;
    this.applyLiveLines();
    this.paperMarkers = null;
    this.applyPaperMarkers();
  }

  baselinePrice() {
    const b = this.bars;
    return b.length ? b[Math.max(0, b.length - 150)].close : 0;
  }

  columnsBase() {
    let min = Infinity;
    for (let i = Math.max(0, this.bars.length - 500); i < this.bars.length; i++) min = Math.min(min, this.bars[i].low);
    return Number.isFinite(min) ? min * 0.98 : 0;
  }

  applyScaleMode() {
    const mode = this.compareEntries.size
      ? LWC.PriceScaleMode.Percentage
      : this.state.logScale ? LWC.PriceScaleMode.Logarithmic : LWC.PriceScaleMode.Normal;
    this.main?.priceScale().applyOptions({ mode });
    this.syncScaleModesHud();
  }

  applyTheme() {
    const t = THEMES[currentTheme];
    this.chart.applyOptions(chartOptions(currentTheme, this));
    this.drawings.setTheme({ bg: t.bg, text: t.strong });
    this.applyChartChrome();
    this.applyWatermark();
    this.sessionBreaks?.requestUpdate();
  }

  /** Applies updated Chart Settings live without dropping loaded candles or drawings. */
  applyChartSettings({ seriesChanged = true } = {}) {
    if (this.destroyed) return;
    const cs = getChartSettings();
    const sc = this.seriesColors();
    const sl = cs.scalesAndLines;
    this.chart.applyOptions(chartOptions(currentTheme, this));
    this.countdown.colors = { up: sc.upColor, down: sc.downColor };
    this.countdown.setEnabled(sl.countdown !== false);
    this.sessionBreaks?.requestUpdate();
    this.applyChartChrome();
    this.applyWatermark();
    if (this.main) {
      const symHidden = sl.symbolLabel === 'hidden';
      const sid = this.scaleId();
      const baseOpts = {
        priceScaleId: sid,
        priceFormat: this.priceFormat(),
        lastValueVisible: !symHidden,
        priceLineVisible: sl.symbolLabel === 'valueLine',
        priceLineColor: sc.symbolColor,
      };
      if (this.state.chartType === 'candles' || this.state.chartType === 'heikin' || this.state.chartType === 'hollow') {
        const hollow = this.state.chartType === 'hollow';
        Object.assign(baseOpts, {
          upColor: (!hollow && sc.bodyVisible) ? sc.upColor : 'rgba(0,0,0,0)',
          downColor: sc.bodyVisible ? sc.downColor : 'rgba(0,0,0,0)',
          borderVisible: hollow || sc.borderVisible || !sc.bodyVisible,
          borderUpColor: sc.borderUpColor,
          borderDownColor: sc.borderDownColor,
          wickVisible: sc.wickVisible,
          wickUpColor: sc.wickUpColor,
          wickDownColor: sc.wickDownColor,
        });
      } else if (this.state.chartType === 'bars') {
        Object.assign(baseOpts, { upColor: sc.upColor, downColor: sc.downColor });
      }
      this.main.applyOptions(baseOpts);
    }
    const indVisible = sl.indLabels !== 'hidden';
    const sid = this.scaleId();
    for (const entry of this.live.values()) {
      for (const { api, plot } of entry.series) {
        const opts = {
          lastValueVisible: indVisible && !entry.def.scale && !entry.def.hideLastValue && plot.type !== 'dots',
        };
        if (!entry.def.scale) opts.priceScaleId = sid;
        api.applyOptions(opts);
      }
    }
    this.applyScaleMode();
    if (seriesChanged && this.bars.length) this.renderAll(false);
    this.applyAuxLines();
    this.applyAlertLines();
    this.applyPaperLines();
    this.renderPaperHud();
    this.renderLiveTradeHud();
    this.applyLiveLines();
    this.applyPaperMarkers();
    this.updateTitle();
    this.buildLegend();
    if (sl.countdown === false) this.priceAxisActions?.close();
  }

  applyChartChrome() {
    const cs = getChartSettings();
    const st = cs.statusLine;
    const cv = cs.canvas;
    const sl = cs.scalesAndLines;
    this.el.style.setProperty('--lg-bg-alpha', st.indBackground ? String((st.indBackgroundOpacity ?? 50) / 100) : '0');
    this.el.classList.toggle('lg-has-bg', !!st.indBackground && (st.indBackgroundOpacity ?? 50) > 0);
    this.el.dataset.navBtns = cv.navButtons || 'tap';
    this.el.dataset.paneBtns = cv.paneButtons || 'tap';
    this.el.dataset.currencyUnit = sl.currencyUnit || 'always';
    this.syncScaleModesHud();
    this.updateCurrencyBadge();
  }

  updateCurrencyBadge() {
    const badge = this.q('.scale-unit-badge');
    if (!badge) return;
    const mode = getChartSettings().scalesAndLines.currencyUnit || 'always';
    if (mode === 'hidden') { badge.hidden = true; return; }
    const tk = this.ticker || '';
    let unit = '';
    if (this.meta.compact) unit = 'USD';
    else if (tk.endsWith('USDT') || tk.endsWith('USDT.P')) unit = 'USDT';
    else if (tk.endsWith('USD') || tk.includes('/USD')) unit = 'USD';
    else if (tk.length === 6 && /^[A-Z]+$/.test(tk)) unit = tk.slice(3);
    else if (this.source === 'YAHOO' && !tk.includes('.')) unit = 'USD';
    badge.hidden = !unit;
    badge.textContent = unit;
  }

  syncScaleModesHud() {
    const hud = this.q('.scale-modes-hud');
    if (!hud) return;
    const mode = getChartSettings().scalesAndLines.scaleModes || 'tap';
    hud.hidden = mode === 'hidden';
    hud.dataset.mode = mode;
    const auto = this.chart?.priceScale(this.scaleId())?.options()?.autoScale !== false;
    hud.querySelector('[data-sm="auto"]')?.classList.toggle('on', auto);
    hud.querySelector('[data-sm="log"]')?.classList.toggle('on', !!this.state.logScale);
  }

  applyWatermark() {
    if (this.watermark) {
      try { this.watermark.detach(); } catch {}
      this.watermark = null;
    }
    const cs = getChartSettings();
    const wmMode = cs.canvas.watermark || 'replay';
    if (wmMode === 'off') return;
    if (wmMode === 'replay' && (!this.replay || cs.events.replayWatermark === false)) return;
    const pane = this.chart?.panes?.()[0];
    if (!pane) return;
    const col = resolvedSettingColors(cs).watermarkColor;
    const lines = wmMode === 'symbol'
      ? [{ text: `${this.ticker} · ${this.tf.label}`, color: alpha(col, 0.14), fontSize: 34 }]
      : [{ text: 'REPLAY MODE', color: alpha(col, 0.13), fontSize: 28 }, { text: `${this.ticker} · ${this.tf.label}`, color: alpha(col, 0.10), fontSize: 16 }];
    try {
      this.watermark = LWC.createTextWatermark(pane, { horzAlign: 'center', vertAlign: 'center', lines });
    } catch {}
  }

  _setAuxLine(prop, spec) {
    const cacheKey = `_${prop}Spec`;
    if (!this.main || !spec) {
      if (this[prop] && this.main) { try { this.main.removePriceLine(this[prop]); } catch {} }
      this[prop] = null;
      this[cacheKey] = null;
      return;
    }
    const prev = this[cacheKey];
    if (prev && prev.price === spec.price && prev.color === spec.color && prev.lineStyle === spec.lineStyle && prev.axisLabelVisible === spec.axisLabelVisible && prev.title === spec.title && prev.lineWidth === spec.lineWidth) return;
    this[cacheKey] = spec;
    if (this[prop]) this[prop].applyOptions(spec);
    else this[prop] = this.main.createPriceLine(spec);
  }

  applyAuxLines() {
    if (!this.main || !this.bars.length) {
      for (const k of ['prevDayLine', 'highLine', 'lowLine', 'bidLine', 'askLine']) this._setAuxLine(k, null);
      return;
    }
    const cs = getChartSettings();
    const sl = cs.scalesAndLines;
    const col = resolvedSettingColors(cs);
    // Previous day close
    let prevClose = null;
    if (sl.prevDayClose !== 'hidden') {
      const lastDay = Math.floor(this.lastBar.time / DAY);
      for (let i = this.bars.length - 2; i >= 0; i--) {
        if (Math.floor(this.bars[i].time / DAY) < lastDay) { prevClose = this.bars[i].close; break; }
      }
    }
    this._setAuxLine('prevDayLine', prevClose != null ? {
      price: prevClose, color: col.prevDayCloseColor, lineWidth: 1, lineStyle: LWC.LineStyle.Dashed,
      axisLabelVisible: sl.prevDayClose === 'valueLine', title: 'PDC',
    } : null);
    // Visible High & Low
    this.applyHighLowLines();
    // Bid & Ask
    if (sl.bidAsk === 'visible') {
      const last = this.lastBar.close;
      const bid = Number.isFinite(this.lastQuote?.bid) ? this.lastQuote.bid : last;
      const ask = Number.isFinite(this.lastQuote?.ask) ? this.lastQuote.ask : last;
      this._setAuxLine('bidLine', { price: bid, color: col.bidColor, lineWidth: 1, lineStyle: LWC.LineStyle.Solid, axisLabelVisible: true, title: 'Bid' });
      this._setAuxLine('askLine', { price: ask, color: col.askColor, lineWidth: 1, lineStyle: LWC.LineStyle.Solid, axisLabelVisible: true, title: 'Ask' });
    } else {
      this._setAuxLine('bidLine', null);
      this._setAuxLine('askLine', null);
    }
  }

  applyHighLowLines() {
    if (!this.main || !this.bars.length) return;
    const cs = getChartSettings();
    const sl = cs.scalesAndLines;
    if (sl.highLow === 'hidden') {
      this._setAuxLine('highLine', null);
      this._setAuxLine('lowLine', null);
      return;
    }
    const range = this.chart.timeScale().getVisibleLogicalRange();
    const from = Math.max(0, range ? Math.floor(range.from) : 0);
    const to = Math.min(this.bars.length - 1, range ? Math.ceil(range.to) : this.bars.length - 1);
    if (from > to) return;
    let hi = -Infinity, lo = Infinity;
    for (let i = from; i <= to; i++) {
      if (this.bars[i].high > hi) hi = this.bars[i].high;
      if (this.bars[i].low < lo) lo = this.bars[i].low;
    }
    const col = resolvedSettingColors(cs).highLowColor;
    const labelVis = sl.highLow === 'valueLine';
    this._setAuxLine('highLine', Number.isFinite(hi) ? { price: hi, color: col, lineWidth: 1, lineStyle: LWC.LineStyle.Dotted, axisLabelVisible: labelVis, title: 'H' } : null);
    this._setAuxLine('lowLine', Number.isFinite(lo) ? { price: lo, color: col, lineWidth: 1, lineStyle: LWC.LineStyle.Dotted, axisLabelVisible: labelVis, title: 'L' } : null);
  }

  /** New theme colors: chart chrome always; series only when candle/line colors changed. */
  restyle(seriesChanged) {
    this.priceAxisActions?.close();
    this.applyTheme();
    const sc = this.seriesColors();
    this.countdown.colors = { up: sc.upColor, down: sc.downColor };
    if (seriesChanged) this.rebuildSeries();
  }

  // --- indicators: shared series creation -------------------------------------------
  seriesPoint(entry, plot, i, time = this.bars[i]?.time) {
    const v = entry.out[plot.key]?.[i];
    if (!Number.isFinite(v)) return { time };
    const p = { time, value: v };
    if (plot.colorFn) p.color = plot.colorFn(i, entry.out, this.bars, plot.key);
    else if (plot.colorsArr?.[i]) p.color = plot.colorsArr[i];
    return p;
  }

  createEntrySeries(entry) {
    const { def, inst } = entry;
    const c = this.chart;
    const cs = getChartSettings();
    const indLabelVis = cs.scalesAndLines.indLabels !== 'hidden';
    const paneIndex = def.overlay ? 0 : c.panes().length;
    entry.series = [];
    for (const plot of def.plots) {
      const opts = {
        color: plotColor(inst, plot),
        priceLineVisible: false,
        lastValueVisible: indLabelVis && !def.scale && !def.hideLastValue && plot.type !== 'dots',
        priceFormat: this.indicatorFormat(def),
      };
      opts.priceScaleId = def.scale || this.scaleId();
      let api;
      if (plot.type === 'histogram') {
        api = c.addSeries(LWC.HistogramSeries, opts, paneIndex);
      } else {
        const lineOpts = { ...opts, lineWidth: plot.width ?? 2, crosshairMarkerRadius: 3 };
        if (plot.type === 'dots') Object.assign(lineOpts, { lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 2, crosshairMarkerVisible: false });
        if (plot.type === 'step') lineOpts.lineType = LWC.LineType.WithSteps;
        api = c.addSeries(LWC.LineSeries, lineOpts, paneIndex);
      }
      entry.series.push({ plot, api });
    }
    if (def.sessionOverlay && this.main) {
      const prim = new SessionZones(() => ({
        bars: this.bars,
        params: entry.inst.params,
        tzOffset: this.meta.tzOffset || 0,
        tfSec: this.tf.sec,
      }));
      this.main.attachPrimitive(prim);
      entry.fillPrims = [{ prim, target: this.main }];
      if (isHidden(inst)) applyEntryVisibility(entry);
      return;
    }
    const first = entry.series[0]?.api;
    if (!first) return;
    if (def.scale === 'volume') c.priceScale('volume', 0).applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    entry.levelLines = (def.levels || []).map((level, k) => first.createPriceLine({
      price: level, color: def.levelColors?.[k] || THEMES[currentTheme].level,
      lineWidth: 1, lineStyle: LWC.LineStyle.Dashed, axisLabelVisible: false,
    }));
    if (!def.overlay) first.getPane().setStretchFactor(0.3);
    entry.fillPrims = [];
    if (def.overlayPrimitive) {
      // Overlay primitives need a series with real data for price -> pixel conversion, so they
      // ride on the price series rather than on their own (often empty) indicator line.
      const target = this.main || first;
      const prim = def.overlayPrimitive(entry);
      target.attachPrimitive(prim);
      entry.fillPrims.push({ prim, target });
    }
    for (const f of def.fills || []) {
      const prim = new BandFill(() => this.fillArrays(entry, f), f);
      first.attachPrimitive(prim);
      entry.fillPrims.push({ prim, target: first });
    }
    if (def.vpLayer) {
      // A canvas layer of its own (volume profile): the anchor series stays invisible. The settings
      // are read through a getter on every frame, so editing them in the dialog applies at once
      // (onSettingsInput only re-sets the series data; it does not recreate series).
      const prim = new VolumeProfileLayer(this, () => ({ ...inst.params, ...def.vpLayer }));
      first.attachPrimitive(prim);
      entry.layerPrims = [{ prim, target: first }];
    }
    if (isHidden(inst)) applyEntryVisibility(entry); // hidden with the eye button: stays hidden when rebuilt
  }

  fillArrays(entry, f) {
    if (!entry.out) return null;
    const n = entry.outLen ?? this.bars.length;
    const arr = (k) => entry.out[k] ?? (f.consts && k in f.consts ? this.constArray(f.consts[k], n) : null);
    const a = arr(f.from), b = arr(f.to);
    return a && b ? { a, b } : null;
  }

  removeEntrySeries(entry) {
    this.clearScriptDrawings(entry);
    entry.noticeState = null;
    const was = this.rebuilding;
    this.rebuilding = true;
    try {
      for (const { prim, target } of entry.fillPrims || []) { try { target.detachPrimitive(prim); } catch { /* gone */ } }
      entry.fillPrims = [];
      for (const { prim, target } of entry.layerPrims || []) { try { target.detachPrimitive(prim); } catch { /* gone */ } }
      entry.layerPrims = [];
      entry.levelLines = [];
      try { entry.markersApi?.detach(); } catch { /* gone */ }
      entry.markersApi = null;
      try { entry.tradeMarkers?.detach(); } catch { /* gone */ }
      if (entry.tradeLines && entry.tradeTarget) { try { entry.tradeTarget.detachPrimitive(entry.tradeLines); } catch { /* gone */ } }
      entry.tradeMarkers = null;
      entry.tradeLines = null;
      entry.tradeTarget = null;
      for (const { api } of entry.series || []) { try { this.chart.removeSeries(api); } catch { /* gone */ } }
      entry.series = [];
    } finally {
      this.rebuilding = was;
    }
  }

  // --- built-in indicators ---------------------------------------------------------
  addBuiltinEntry(inst) {
    const def = INDICATORS[inst.type];
    inst.params = coerceParams(inst.params, def.params); // defaults for missing ones, each as its declared type
    const entry = { inst, def, series: [], out: null };
    this.createEntrySeries(entry);
    this.live.set(inst.id, entry);
    if (this.bars.length) this.computeAndSet(entry);
    return entry;
  }

  computeAndSet(entry) {
    if (entry.script) { entry.halted = false; this.runScript(entry, true); return; }
    entry.out = entry.def.calc(this.bars, entry.inst.params, { tfSec: this.tf.sec });
    entry.outLen = this.bars.length;
    for (const { plot, api } of entry.series) {
      api.setData(this.bars.map((_, i) => this.seriesPoint(entry, plot, i)));
    }
    for (const { prim } of entry.fillPrims || []) prim.requestUpdate?.();
  }

  // --- script indicators ---------------------------------------------------------------
  addScriptEntry(inst) {
    inst.params ||= {};
    const entry = { inst, script: true, def: null, series: [], out: null, sig: null, error: null, running: false, again: false, lastRun: 0, timer: null };
    this.live.set(inst.id, entry);
    this.runScript(entry, true);
    return entry;
  }

  hasScript(scriptId) {
    return [...this.live.values()].some((e) => e.script && e.inst.scriptId === scriptId);
  }

  addScript(scriptId) {
    const inst = { id: uid(), type: 'script', scriptId, params: {} };
    this.state.indicators.push(inst);
    this.addScriptEntry(inst).justAdded = true; // a strategy becomes the one on the chart (applyScriptResult)
    this.buildLegend();
    this.hooks.onChange?.(this);
  }

  /** Runs a script indicator in the worker; repeated calls while it runs are coalesced. */
  runScript(entry, now = false) {
    if (!this.bars.length || this.destroyed) return;
    if (entry.halted && !now) return; // it timed out; wait for an edit instead of retrying on every tick
    if (entry.running) { entry.again = true; return; }
    const wait = now ? 0 : Math.max(0, SCRIPT_MIN_MS - (performance.now() - entry.lastRun));
    if (wait > 0) {
      if (!entry.timer) entry.timer = setTimeout(() => { entry.timer = null; this.runScript(entry, true); }, wait);
      return;
    }
    const script = scriptStore.get(entry.inst.scriptId);
    // A community script installed earlier on the static website must not run there: without the
    // app's server, its worker has no CSP to cut it off from the internet (see community.js).
    const blocked = script?.community && !canRunCommunity();
    if (!script || blocked) {
      entry.error = blocked ? t('chart.err.communityDesktopOnly') : t('chart.err.scriptDeleted');
      this.removeEntrySeries(entry);
      entry.sig = null;
      this.buildLegend();
      return;
    }
    entry.running = true;
    entry.lastRun = performance.now();
    const times = this.bars.map((b) => b.time);
    const dataGen = this.dataGen;
    const noticeScope = JSON.stringify([script.code, entry.inst.params, this.state.symbol, this.tf.id, dataGen, times[0]]);
    engine().run(script.code, this.bars, entry.inst.params, { tfSec: this.tf.sec, symbol: this.state.symbol, tzOffset: this.meta.tzOffset, strategy: entry.inst.strategy }, entry.inst.scriptId)
      .then((res) => {
        if (this.destroyed || this.live.get(entry.inst.id) !== entry) return;
        if (dataGen !== this.dataGen) { entry.again = true; return; } // computed on bars the chart no longer shows: run again
        const hadError = !!entry.error;
        entry.error = null;
        entry.name = script.name;
        this.applyScriptResult(entry, res, times, hadError);
        // The notice extension is optional on legacy results; ordinary plot runs need none of it.
        if (Array.isArray(res.notices)) {
          entry.noticeState = collectScriptNotices(entry.noticeState, noticeScope, times.at(-1), res.notices,
            !!this.replay || isHidden(entry.inst) || !!entry.offChart);
          // One toast per run, however many notices it has; the app names the script and limits the rate.
          if (entry.noticeState.pending.length) this.hooks.onScriptNotices?.(this, entry, entry.noticeState.pending);
        } else entry.noticeState = null;
      })
      .catch((err) => {
        if (this.destroyed || this.live.get(entry.inst.id) !== entry) return;
        this.clearScriptDrawings(entry);
        entry.noticeState = null;
        if (err.restarted) { entry.again = true; return; } // another script hung; just try again
        entry.halted = !!err.halted; // timed out (scripts.js); the message is in the UI language
        entry.error = err.line ? t('chart.err.scriptLine', { line: err.line, message: err.message }) : err.message;
        this.buildLegend();
      })
      .finally(() => {
        entry.running = false;
        if (entry.again && !this.destroyed) { entry.again = false; this.runScript(entry); }
      });
  }

  applyScriptResult(entry, res, times, forceLegend) {
    const def = scriptDef(res);
    // Settings as the script now declares them: defaults for new inputs (so settings show them), and a
    // value saved for an input of another type (text last run, a number now…) is replaced, never reused.
    const params = coerceParams(entry.inst.params, def.params);
    const old = entry.inst.params || {};
    const changedParams = Object.keys(old).length !== def.params.length || def.params.some((p) => !Object.is(old[p.key], params[p.key]));
    entry.inst.params = params;
    const sig = JSON.stringify([def.overlay, def.plots.map((p) => [p.key, p.type, p.width]), def.levels, def.fills.map((f) => [f.from, f.to])]);
    const structural = sig !== entry.sig;
    if (structural) {
      this.removeEntrySeries(entry);
      entry.def = def;
      entry.sig = sig;
      this.createEntrySeries(entry);
    } else {
      entry.def = def;
      entry.series.forEach((s, k) => { s.plot = def.plots[k]; });
    }
    entry.out = Object.fromEntries(res.plots.map((p) => [p.key, p.values]));
    entry.outLen = times.length;
    for (const { plot, api } of entry.series) {
      if (!structural && !entry.inst.colors?.[plot.key]) api.applyOptions({ color: plot.color });
      api.setData(times.map((t, i) => this.seriesPoint(entry, plot, i, t)));
    }
    this.applyScriptDrawings(entry, res.drawings || [], times);
    // Markers go on the price series for overlays, else on the script's own first plot.
    const target = def.overlay ? this.main : entry.series[0]?.api;
    if (res.markers.length && target) {
      if (!entry.markersApi || entry.markersTarget !== target) {
        try { entry.markersApi?.detach(); } catch { /* gone */ }
        entry.markersApi = LWC.createSeriesMarkers(target, []);
        entry.markersTarget = target;
      }
      // In bar order (script-sanitize.js sorts them) and never past the bars this run had.
      entry.markerData = res.markers.filter((m) => times[m.i] != null)
        .map((m) => ({ time: times[m.i], position: m.position, shape: m.shape, color: m.color, text: m.text, size: m.size }));
    } else {
      entry.markerData = [];
    }
    syncMarkers(entry);
    if (res.strategy) this.applyStrategy(entry, res.strategy, times);
    // A strategy just added becomes the one on the chart (once its first run shows it's a strategy).
    if (entry.justAdded && res.strategy) this.state.activeStrategy = entry.inst.id;
    entry.justAdded = false;
    if (res.strategy && this.applyStrategyFocus()) forceLegend = true;
    if (structural || forceLegend) this.buildLegend();
    else this.updateLegend(this.lastCrosshair);
    if (changedParams) this.hooks.onChange?.(this);
    if (res.strategy) this.hooks.onStrategy?.(this, entry);
  }

  clearScriptDrawings(entry) {
    if (entry.drawPrim && entry.drawTarget) {
      try { entry.drawTarget.detachPrimitive(entry.drawPrim); } catch { /* series/chart already removed */ }
    }
    entry.drawPrim = null;
    entry.drawTarget = null;
    entry.drawData = [];
  }

  /** A script's draw.* output: on the price series for overlays, else on its own first plot (like markers). */
  applyScriptDrawings(entry, drawings, times) {
    const target = entry.def.overlay ? this.main : entry.series[0]?.api;
    if (!target || !drawings.length) { this.clearScriptDrawings(entry); return; }
    if (!entry.drawPrim || entry.drawTarget !== target) {
      this.clearScriptDrawings(entry);
      entry.drawTarget = target;
      entry.drawPrim = new ScriptDrawings(() => entry.drawData, () => THEMES[currentTheme]);
      target.attachPrimitive(entry.drawPrim);
    }
    entry.drawData = drawings.map((d) => ({ ...d, t1: times[d.i1], t2: times[d.i2] }));
    entry.drawPrim.setHidden(isHidden(entry.inst) || !!entry.offChart);
  }

  /** Trade markers and entry→exit lines on the price series for a backtest result. */
  applyStrategy(entry, report, times) {
    entry.report = report;
    entry.times = times;
    this.drawStrategy(entry);
  }

  /** The Strategy Tester's date-range test of this strategy while the tester shows it, if it's of this chart's symbol and timeframe. */
  rangeShown(entry) {
    const rg = entry.rangeShown;
    return rg && rg.viewKey === `${this.state.symbol}|${this.tf.id}` ? rg : null;
  }

  /**
   * Shows the Strategy Tester's date-range test of strategy `id` on the chart (its trades and numbers),
   * or, with null, the strategy's own result on the chart's bars again. The tester shows one or the
   * other; the chart shows the same.
   */
  showStrategyRange(id, result) {
    const entry = this.live.get(id);
    if (!entry || (entry.rangeShown || null) === (result || null)) return;
    entry.rangeShown = result || null;
    this.drawStrategy(entry);
    this.updateLegend(this.lastCrosshair);
  }

  /**
   * A strategy's trades on the chart: entry and exit markers, and lines from one to the other. From its
   * result on the chart's bars, or from the date-range test the tester shows: those trades on the bars
   * the chart has, by time (older ones appear as scrolling back loads their bars; this runs again after
   * every run of the strategy, so after every load too).
   */
  drawStrategy(entry) {
    if (!this.main || !entry.report) return;
    const rg = this.rangeShown(entry);
    const report = rg ? rg.report : entry.report;
    let timeAt = (i) => entry.times[i];
    let indexAt = (i) => (entry.times[i] != null ? i : null);
    if (rg) {
      const index = new Map(this.bars.map((b, k) => [b.time, k]));
      timeAt = (i) => (index.has(rg.times[i]) ? rg.times[i] : null);
      indexAt = (i) => index.get(rg.times[i]) ?? null;
    }
    if (!entry.tradeMarkers || entry.tradeTarget !== this.main) {
      try { entry.tradeMarkers?.detach(); } catch { /* gone */ }
      if (entry.tradeLines && entry.tradeTarget) { try { entry.tradeTarget.detachPrimitive(entry.tradeLines); } catch { /* gone */ } }
      entry.tradeMarkers = LWC.createSeriesMarkers(this.main, []);
      entry.tradeLines = new TradeLines(() => entry.tradeLineData);
      this.main.attachPrimitive(entry.tradeLines);
      entry.tradeTarget = this.main;
    }
    const SHORT = {
      'Take profit': 'TP', 'Stop loss': 'SL', Stop: t('chart.mk.stop'), 'Trailing stop': t('chart.mk.trail'),
      Reverse: t('chart.mk.reverse'), Close: t('chart.mk.close'),
    };
    const markers = report.markers.filter((m) => timeAt(m.i) != null).map((m) => {
      const long = m.side === 'long';
      if (m.kind === 'entry') {
        return { time: timeAt(m.i), position: long ? 'belowBar' : 'aboveBar', shape: long ? 'arrowUp' : 'arrowDown', color: long ? '#4FA3F7' : '#EC5246', text: m.id };
      }
      return { time: timeAt(m.i), position: long ? 'aboveBar' : 'belowBar', shape: long ? 'arrowDown' : 'arrowUp', color: '#E040FB', text: (Object.hasOwn(SHORT, m.reason) && SHORT[m.reason]) || m.reason };
    });
    markers.sort((a, b) => a.time - b.time);
    entry.tradeMarkerData = markers;
    entry.tradeLines.setHidden(isHidden(entry.inst) || !!entry.offChart);
    syncMarkers(entry);
    const trades = [];
    for (const tr of report.trades) {
      const ei = indexAt(tr.entryIndex), xi = indexAt(tr.exitIndex);
      if (ei != null && xi != null) trades.push({ ei, ep: tr.entryPrice, xi, xp: tr.exitPrice, win: tr.pnl > 0 });
    }
    entry.tradeLineData = { trades };
  }

  /** Strategy entries on this chart (for the Strategy Tester). */
  strategies() { return [...this.live.values()].filter((e) => e.def?.strategy); }

  /**
   * The one strategy shown on the chart: the one picked in the Strategy Tester, or the last added. The
   * others stay (they run, and the tester lists them) but draw nothing and have no legend row.
   */
  activeStrategy() {
    const all = this.strategies();
    return all.find((e) => e.inst.id === this.state.activeStrategy) || all[all.length - 1] || null;
  }

  setActiveStrategy(id) {
    if (!this.live.get(id)?.def?.strategy || id === this.activeStrategy()?.inst.id) return;
    this.state.activeStrategy = id;
    this.applyStrategyFocus();
    this.buildLegend();
    this.hooks.onChange?.(this);
  }

  /** Shows the active strategy on the chart and hides the others. → whether any changed. */
  applyStrategyFocus() {
    const active = this.activeStrategy();
    let changed = false;
    for (const e of this.strategies()) {
      const off = e !== active;
      if (!!e.offChart === off) continue;
      e.offChart = off;
      changed = true;
      applyEntryVisibility(e);
    }
    // For the legend's count, which reads only this (it never touches the chart or its entries).
    this.offChartIds = new Set(this.strategies().filter((e) => e.offChart).map((e) => e.inst.id));
    return changed;
  }

  setStrategyProps(id, props) {
    const entry = this.live.get(id);
    if (!entry) return;
    entry.inst.strategy = props;
    entry.halted = false;
    this.runScript(entry, true);
    this.hooks.onChange?.(this);
  }

  /** Scrolls the chart to show bars a..b (e.g. one backtest trade). */
  focusBars(a, b) {
    const pad = Math.max(10, Math.round((b - a) * 0.6));
    this.viewResetPending = null; // this view replaces the latest-bars one
    this.chart.timeScale().setVisibleLogicalRange({ from: a - pad, to: b + pad });
  }

  /** focusBars by time (a trade of a date-range backtest). False when the chart hasn't loaded that far back. */
  focusTimes(t1, t2) {
    const a = this.indexAtOrBefore(t1);
    if (a < 0 || this.bars[a].time < t1 - this.tf.sec) return false;
    this.focusBars(a, Math.max(a, this.indexAtOrBefore(t2)));
    return true;
  }

  /**
   * Backtests one of this chart's strategies over other bars (a date range): its code, inputs and
   * properties as on the chart, in a worker of its own (the chart's keeps running), without plots.
   * → the engine's result (its `strategy` is the report).
   */
  backtestBars(id, bars, { timeoutMs, meta = {} } = {}) {
    const entry = this.live.get(id);
    const script = entry && scriptStore.get(entry.inst.scriptId);
    if (!script) return Promise.reject(new Error(t('chart.err.scriptDeleted')));
    if (script.community && !canRunCommunity()) return Promise.reject(new Error(t('chart.err.communityDesktopOnly')));
    return engine().run(script.code, bars, entry.inst.params,
      { tfSec: this.tf.sec, symbol: this.state.symbol, tzOffset: meta.tzOffset, strategy: entry.inst.strategy, noPlots: true },
      `range:${entry.inst.scriptId}`, { timeoutMs });
  }

  // --- rebuild everything ------------------------------------------------------------
  removeIndicatorSeries(entry) {
    this.live.delete(entry.inst.id);
    clearTimeout(entry.timer);
    this.removeEntrySeries(entry);
  }

  /** Recreate every series in z-order: volume behind price, other overlays on top. */
  rebuildSeries() {
    this.hoveredAlertId = null;
    this.priceAxisActions?.close();
    this.shiftMeasure?.cancel();
    this.barInspector?.cancel();
    this.rebuilding = true;
    try {
      for (const entry of [...this.live.values()]) this.removeIndicatorSeries(entry);
      if (this.watermark) { try { this.watermark.detach(); } catch {} this.watermark = null; }
      if (this.main) {
        this.clearFuture(); // set again by renderAll, after the new main series has the bars
        this.main.detachPrimitive(this.drawings);
        this.main.detachPrimitive(this.countdown);
        this.alertLines = []; this.extLine = null;
        this.prevDayLine = this.highLine = this.lowLine = this.bidLine = this.askLine = null;
        try { this.chart.removeSeries(this.main); } catch { /* gone */ }
        this.main = null;
      }
      for (const inst of this.state.indicators) if (inst.type === 'volume') this.addBuiltinEntry(inst);
      this.createMainSeries();
      for (const inst of this.state.indicators) {
        if (inst.type === 'volume') continue;
        if (inst.type === 'script') this.addScriptEntry(inst); else this.addBuiltinEntry(inst);
      }
      if (this.bars.length) this.renderAll(false);
    } finally {
      this.rebuilding = false;
    }
    this.buildLegend();
  }

  // --- public actions (called by the app shell) ----------------------------------------
  setSymbol(full) {
    if (full === this.state.symbol) return;
    this.state.symbol = full;
    this._pendingVisibleUtc = null;
    this._fillRestoredWindow = false;
    this.load();
    this.hooks.onSymbol?.(this, full);
  }

  /** Any timeframe: '45m', '4h', or typed forms such as '45', '240', 'D' (see timeframes.js). */
  setTimeframe(tf) {
    const id = tfIdOf(tf);
    if (!id || id === this.state.tf) return;
    this._fillRestoredWindow = false;
    const keep = getChartSettings().scalesAndLines.keepTimeRange;
    if (!keep) {
      this._pendingVisibleUtc = null;
    } else if (!this._pendingVisibleUtc || (!this.loading && this.bars.length)) {
      const captured = captureVisibleUtcRange(this.chart.timeScale(), (time) => this.utcAt(time));
      if (captured) this._pendingVisibleUtc = captured;
    }
    this.state.tf = id;
    this.load();
    this.hooks.onTimeframe?.(this, id);
  }

  setChartType(type) {
    this.state.chartType = type;
    this.rebuildSeries();
    this.hooks.onChange?.(this);
  }

  setLogScale(on) {
    this.priceAxisActions?.close();
    this.state.logScale = on;
    this.applyScaleMode();
    this.hooks.onChange?.(this);
  }

  addIndicator(type) {
    const def = INDICATORS[type];
    const list = this.state.indicators;
    if (type === 'volume' && list.some((i) => i.type === 'volume')) return false;
    const inst = { id: uid(), type, params: defaultParams(type), colors: {} };
    for (const plot of def.plots) {
      if (plot.color !== 'auto') continue;
      const used = new Set(list.flatMap((i) => Object.values(i.colors || {})));
      inst.colors[plot.key] = PALETTE.find((c) => !used.has(c)) || PALETTE[list.length % PALETTE.length];
    }
    list.push(inst);
    if (type === 'volume') this.rebuildSeries();
    else { this.addBuiltinEntry(inst); this.buildLegend(); }
    this.hooks.onChange?.(this);
    return true;
  }

  /** The legend's eye button: hide or show an indicator on the chart without removing it. */
  setIndicatorHidden(id, hidden) {
    const entry = this.live.get(id);
    if (!entry) return;
    setHiddenFlag(entry.inst, hidden);
    applyEntryVisibility(entry);
    this.buildLegend();
    this.hooks.onChange?.(this);
  }

  /** Hides or shows every indicator and strategy at once (issue #19); each keeps its own eye. */
  setAllIndicatorsHidden(hidden) {
    for (const entry of this.live.values()) {
      setHiddenFlag(entry.inst, hidden);
      applyEntryVisibility(entry);
    }
    this.buildLegend();
    this.hooks.onChange?.(this);
  }

  /** Replaces every indicator and strategy at once (an indicator template, #43). */
  setIndicators(indicators, activeStrategy = null) {
    if (settings.view === this) closeSettings();
    const s = normalizeChartState({ indicators });
    this.state.indicators = s.indicators;
    this.state.activeStrategy = s.indicators.some((i) => i.id === activeStrategy) ? activeStrategy : null;
    this.rebuildSeries();
    this.applyStrategyFocus();
    this.hooks.onChange?.(this);
  }

  removeIndicator(id) {
    const entry = this.live.get(id);
    if (!entry) return;
    this.removeIndicatorSeries(entry);
    this.state.indicators = this.state.indicators.filter((i) => i.id !== id);
    if (this.state.activeStrategy === id) this.state.activeStrategy = null; // the last one left takes its place
    this.applyStrategyFocus();
    if (settings.view === this) closeSettings();
    this.buildLegend();
    this.hooks.onChange?.(this);
  }

  setTool(tool) { this.priceAxisActions?.close(); this.shiftMeasure?.cancel(); this.barInspector?.cancel(); this.drawings.setTool(tool); }
  cancelDrawing() { return this.drawings.cancel(); }
  deleteSelectedDrawing() { return this.drawings.deleteSelected(); }
  duplicateSelectedDrawing() { return this.drawings.duplicateSelected(); }
  undoDrawing() { return this.drawings.undo(); }
  redoDrawing() { return this.drawings.redo(); }
  clearDrawings() { this.drawings.clearAll(); }

  setActive(on) { if (!on) this.priceAxisActions?.close(); this.el.classList.toggle('active', on); }

  /** Shows a crosshair at the given UTC time (from another chart), or hides it. */
  showCrosshairAt(utc) {
    if (utc == null || !this.bars.length || !this.main) {
      this.chart.clearCrosshairPosition();
      this.updateLegend(null);
      return;
    }
    const i = this.indexAtOrBefore(utc + (this.meta.tzOffset || 0));
    // Another chart's crosshair in its empty future (issue #31): past this chart's last candle too.
    if (i === this.bars.length - 1 && utc + (this.meta.tzOffset || 0) >= this.bars[i].time + this.tf.sec) {
      this.chart.clearCrosshairPosition(); this.updateLegend(null); return;
    }
    const range = this.chart.timeScale().getVisibleLogicalRange();
    const offScreen = range && (i < Math.floor(range.from) || i > Math.ceil(range.to));
    if (i < 0 || offScreen) { this.chart.clearCrosshairPosition(); this.updateLegend(null); return; }
    const p = this.mainPoint(i);
    this.chart.setCrosshairPosition(p.close ?? p.value, p.time, this.main);
    this.updateLegend({ time: p.time });
  }

  visibleUtcRange() {
    if (this.loading || !this.bars.length) return null;
    return captureVisibleUtcRange(this.chart.timeScale(), (time) => this.utcAt(time));
  }

  syncToUtcRange(range, { backfill = true } = {}) {
    if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to)) return false;
    if (this.loading) {
      this._pendingVisibleUtc = { from: range.from, to: range.to };
      return false;
    }
    if (!this.bars.length) return false;
    const tz = this.meta?.tzOffset || 0;
    this.chart.barInterval = this.tf.sec;
    const spanSec = Math.max(this.tf.sec * 20, range.to - range.from);
    const maxSpanSec = this.tf.sec * 1500;
    const clampedFrom = spanSec > maxSpanSec ? range.to - maxSpanSec : range.from;
    const target = { from: clampedFrom, to: range.to };
    const cur = this.visibleUtcRange();
    if (cur && Math.abs(cur.from - target.from) < Math.max(1, this.tf.sec * 0.05)
      && Math.abs(cur.to - target.to) < Math.max(1, this.tf.sec * 0.05)) {
      return true;
    }
    this._syncTargetUtc = target;
    this._suppressRangeUntil = Date.now() + 150;
    if (!restoreVisibleUtcRange(this.chart.timeScale(), target, tz)) return false;
    const r = this.chart.timeScale().getVisibleLogicalRange();
    if (r && r.to - r.from < 20) this.chart.timeScale().setVisibleLogicalRange({ from: r.to - 20, to: r.to });
    if (backfill && target.from < this.bars[0].time - tz && !this.replay && this.feed?.canLoadMore && !this.loadingOlder && !this.feed?.pendingAsk) {
      const needCount = Math.min(512, Math.max(64, Math.ceil((this.bars[0].time - tz - target.from) / this.tf.sec) + 32));
      this.loadOlder({ from: target.from + tz, count: needCount });
    }
    return true;
  }

  /** Price-alert lines for this chart's symbol. */
  setAlerts(list) {
    this.alertList = list;
    this.applyAlertLines();
    this.applyExtLine();
  }

  applyAlertLines() {
    if (!this.main) return;
    for (const l of this.alertLines) { try { this.main.removePriceLine(l); } catch { /* gone */ } }
    if (getChartSettings().alerts.showLines === false) { this.alertLines = []; return; }
    // Dense 1px dots merge visually at fractional DPI and under the hover guide.
    // Keep the saved "dotted" id, but render separated, two-pixel dots for clear price levels.
    const styles = { solid: LWC.LineStyle.Solid, dashed: LWC.LineStyle.Dashed, dotted: LWC.LineStyle.SparseDotted };
    this.alertLines = this.alertList
      .filter((a) => a.active && a.symbol === this.state.symbol)
      .map((a) => ({ alert: a, line: alertLineStyle(a.line) }))
      .filter(({ line }) => line.visible)
      .map(({ alert, line }) => this.main.createPriceLine({
        id: `${ALERT_LINE_ID_PREFIX}${alert.id}`, price: alert.price, color: line.color, lineWidth: line.style === 'dotted' ? 2 : 1,
        lineStyle: styles[line.style], axisLabelVisible: true, title: t('chart.alertLine'),
      }));
  }

  /** Latest pre-market / after-hours / overnight trade of a stock, or null during the regular session. */
  setExtended(x) {
    if (!x && !this.ext) return;
    const label = !x ? '' : x.session === 0 ? 'Pre' : x.session === 2 ? 'Post' : 'Overnight';
    if (x && this.ext?.price === x.price && this.ext.label === label) return;
    this.ext = x ? { ...x, label } : null;
    this.applyExtLine();
    this.updateLegend(this.lastCrosshair);
  }

  applyExtLine() {
    if (!this.main) return;
    const opts = this.ext && {
      price: this.ext.price, color: CANDLES.accent, lineWidth: 1, lineStyle: LWC.LineStyle.Dashed,
      axisLabelVisible: true, title: t(`chart.ext.${this.ext.label.toLowerCase()}Short`),
    };
    if (this.extLine && opts) this.extLine.applyOptions(opts);
    else {
      if (this.extLine) { try { this.main.removePriceLine(this.extLine); } catch { /* gone */ } this.extLine = null; }
      if (opts) this.extLine = this.main.createPriceLine(opts);
    }
    // Re-run autoscale so the line is never off-screen (see autoscaleWithExt).
    this.main.applyOptions({ autoscaleInfoProvider: this.autoscaleWithExt });
  }

  /** Autoscale that also fits the extended-hours price, so its line can't sit off-screen. */
  autoscaleWithExt = (original) => {
    const res = original();
    const p = this.ext?.price;
    if (!res?.priceRange || !Number.isFinite(p)) return res;
    // Only while the latest bar is on screen; scrolled into history it would squash the candles.
    const r = this.chart.timeScale().getVisibleLogicalRange();
    if (!r || r.to < this.bars.length - 1) return res;
    return {
      ...res,
      priceRange: { minValue: Math.min(res.priceRange.minValue, p), maxValue: Math.max(res.priceRange.maxValue, p) },
    };
  };

  screenshot() {
    const canvas = this.chart.takeScreenshot(true);
    const ctx = canvas.getContext('2d');
    const scale = canvas.width / this.chartEl.clientWidth;
    ctx.save();
    ctx.scale(scale, scale);
    ctx.font = '600 14px -apple-system, "Segoe UI", Roboto, sans-serif';
    ctx.fillStyle = THEMES[currentTheme].strong;
    ctx.fillText(`${this.ticker} · ${this.tf.label} · ${this.meta.exchange || ''}`, 12, 22);
    ctx.restore();
    canvas.toBlob((blob) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${this.ticker.replace(/[^\w.-]/g, '')}_${this.state.tf}_${new Date().toISOString().slice(0, 10)}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    });
  }

  destroy() {
    this.closeDbPop();
    this.priceAxisActions?.destroy();
    this.eventsOverlay?.destroy();
    this.shiftMeasure?.destroy();
    if (this.watermark) { try { this.watermark.detach(); } catch {} this.watermark = null; }
    this.barInspector?.destroy();
    this.orderflow?.destroy();
    closeDrawingSettingsModal();
    this.destroyed = true;
    clearInterval(this.replay?.timer);
    VIEWS.delete(this);
    this.loadGen++;
    this.feed?.close();
    this.feed = null;
    for (const e of this.compareEntries.values()) e.feed?.close();
    for (const e of this.live.values()) clearTimeout(e.timer);
    cancelAnimationFrame(this.flushTimer);
    clearTimeout(this.indicatorTimer);
    this.resizeObserver.disconnect();
    this.replayCache?.clear();
    this.constCache?.clear();
    this.live?.clear();
    this.compareEntries?.clear();
    this.paperLines?.clear();
    this.liveLines?.clear();
    this.replay = null;
    this.bars = [];
    this.ha = [];
    if (settings.view === this) closeSettings();
    if (drawTpl.view === this) { closeDrawTemplates(); drawTpl.view = null; }
    // A live chart usually has a redraw queued for the next frame, and disposing it under that
    // redraw throws "Object is disposed" (seen when going from 8 charts to 1). Detach it now and
    // dispose it two frames later, after any queued redraw has run.
    this.el.remove();
    const chart = this.chart;
    requestAnimationFrame(() => requestAnimationFrame(() => { try { chart.remove(); } catch { /* already gone */ } }));
  }

  // --- compare symbols -----------------------------------------------------------------
  addCompare(full) {
    if (full === this.state.symbol || this.state.compares.some((c) => c.symbol === full)) return false;
    const used = new Set(this.state.compares.map((c) => c.color));
    const c = { symbol: full, color: COMPARE_COLORS.find((x) => !used.has(x)) || COMPARE_COLORS[0] };
    this.state.compares.push(c);
    this.startCompare(c);
    this.applyScaleMode();
    this.buildLegend();
    this.hooks.onChange?.(this);
    return true;
  }

  removeCompare(full) {
    const e = this.compareEntries.get(full);
    if (e) this.stopCompare(e);
    this.state.compares = this.state.compares.filter((c) => c.symbol !== full);
    this.applyScaleMode();
    this.buildLegend();
    this.hooks.onChange?.(this);
  }

  startCompare(c) {
    const entry = { c, feed: null, bars: [], tz: 0, lastPrice: null, error: null };
    entry.series = this.chart.addSeries(LWC.LineSeries, {
      color: c.color, lineWidth: 2, priceLineVisible: false, lastValueVisible: true, crosshairMarkerRadius: 3,
    }, 0);
    this.compareEntries.set(c.symbol, entry);
    this.loadCompare(entry);
  }

  loadCompare(entry) {
    entry.feed?.close();
    const feed = createFeed(entry.c.symbol, this.tf);
    entry.feed = feed;
    entry.lastPrice = null;
    feed.loadInitial().then((res) => {
      if (entry.feed !== feed) return;
      entry.bars = res.bars;
      entry.tz = res.meta?.tzOffset || 0;
      entry.error = null;
      this.renderCompare(entry);
      feed.subscribe({
        bars: (b) => {
          for (const nb of b) {
            const last = entry.bars[entry.bars.length - 1];
            if (!last || nb.time > last.time) entry.bars.push(nb);
            else if (nb.time === last.time) entry.bars[entry.bars.length - 1] = nb;
          }
          this.markDirty(this.bars.length - 1);
        },
        tick: (t) => { entry.lastPrice = t.price; this.markDirty(this.bars.length - 1); },
        status: () => {},
      });
    }).catch((err) => {
      if (entry.feed !== feed) return;
      entry.error = err.message;
      this.buildLegend();
    });
  }

  stopCompare(entry) {
    entry.feed?.close();
    entry.feed = null;
    try { this.chart.removeSeries(entry.series); } catch { /* gone */ }
    this.compareEntries.delete(entry.c.symbol);
  }

  /** Aligns the compare symbol to this chart's bars (its last close at or before each bar). */
  renderCompare(entry) {
    const n = this.bars.length;
    if (!entry.bars.length || !n) { entry.series.setData([]); return; }
    const off = (this.meta.tzOffset || 0) - entry.tz;
    const cb = entry.bars;
    const data = new Array(n);
    let j = -1;
    for (let i = 0; i < n; i++) {
      const t = this.bars[i].time - off;
      while (j + 1 < cb.length && cb[j + 1].time <= t) j++;
      data[i] = j >= 0 ? { time: this.bars[i].time, value: cb[j].close } : { time: this.bars[i].time };
    }
    if (entry.lastPrice != null && j === cb.length - 1) data[n - 1] = { time: this.bars[n - 1].time, value: entry.lastPrice };
    entry.series.setData(data);
    entry.value = data[n - 1]?.value;
  }

  // --- loading -----------------------------------------------------------------
  setStatus(s) {
    if (s !== 'replay') this.feedStatus = s;
    this.status = this.replay ? 'replay' : s === 'replay' ? this.feedStatus || 'connecting' : s;
    this.updateTitle();
    this.hooks.onStatus?.(this);
  }

  async load() {
    this._cacheReplayData();
    const previousMeta = this.meta;
    this.hoveredAlertId = null;
    this.priceAxisActions?.close();
    this.shiftMeasure?.cancel();
    this.barInspector?.cancel();
    const gen = ++this.loadGen;
    this.loading = true;
    this.orderflow?.suspend?.();
    this.pauseReplay();
    this.closeReplayMicro(this.replay);
    this.feed?.close();
    this.feed = null;
    if (settings.view === this) closeSettings();
    this.q('.hist-ask').hidden = true;
    this.q('.hist-hint').hidden = true;
    this.historyEnd = null;
    this.histAsk = null;
    this.histDeclined = false;
    this.q('.overlay.loading').hidden = false;
    this.showError(null);
    this.setStatus('connecting');
    this.updateTitle();
    this.hooks.onChange?.(this);

    const tf = this.tf;
    const f = createFeed(this.state.symbol, tf);
    const cacheKey = this._replayCacheKey();
    const cached = this.replay ? this._cachedReplayData(cacheKey, this.replay.clock) : null;
    try {
      let res;
      if (cached) {
        // This timeframe's replay candles are already in memory: paint them, no data request at all.
        res = { bars: cached.bars.slice(), meta: cached.meta };
        const restore = (name, value) => { try { f[name] = value; } catch { /* a getter-only feed */ } };
        restore('canLoadMore', cached.canLoadMore);
        restore('history', cached.history);
        restore('server', cached.server);
        restore('tzOffset', cached.tzOffset);
        restore('sessionOpen', cached.sessionOpen);
      } else {
        // Session launch binds its date after setting the symbol/timeframe in the same turn.
        await Promise.resolve();
        if (gen !== this.loadGen) { f.close(); return; }
        const session = this.session;
        const start = utcSeconds(session?.startDate);
        const end = utcSeconds(session?.endDate, true);
        const clock = this.replay?.clock ?? session?.cursor?.clock;
        const anchor = Number.isFinite(clock) && (start == null || clock >= start) && (end == null || clock <= end) ? clock : start;
        const context = f.initialContext ?? 500;
        if (this.replay && f.initialContext === 0 && typeof f.meta === 'function' && f.loadWindow) {
          // Exness starts live charts with just the latest page. During replay, load from the
          // preserved calendar window through the replay clock so a timeframe switch has enough
          // candles to restore both the same date range and the same replay position.
          const range = this._pendingVisibleUtc;
          const fromUtc = Math.min(range?.from ?? Infinity, anchor ?? Infinity) - 2 * tf.sec;
          const start = Number.isFinite(fromUtc) ? Math.max(0, fromUtc) : Math.max(0, anchor - 500 * tf.sec);
          const through = Math.max(anchor ?? start, range?.to ?? start);
          const count = Math.max(64, Math.min(5000, Math.ceil((through - start) / tf.sec) + 4));
          const w = await f.loadWindow(start + (f.shift || 0), count);
          if (gen !== this.loadGen) { f.close(); return; }
          if (w?.bars?.length) {
            res = { bars: w.bars, meta: f.meta?.() || {}, windowMore: w.more };
          } else {
            res = await f.loadInitial({ from: anchor != null ? anchor - Math.max(2, context) * tf.sec : null });
          }
        } else {
          res = await f.loadInitial({ from: anchor != null ? anchor - context * tf.sec : null });
        }
      }
      if (gen !== this.loadGen) { f.close(); return; }
      if (!res.bars?.length) throw new Error(t('chart.err.noData'));
      this.meta = { tzOffset: 0, ...res.meta };
      let bars = res.bars;
      let windowMore = cached ? !!cached.more : res.windowMore ?? null;
      if (!cached && this.replay && f.loadWindow && bars[0].time - (this.meta.tzOffset || 0) > this.replay.clock) {
        // Replaying far back (another timeframe): a window of downloaded history around that moment.
        const w = await f.loadWindow(this.replay.clock + (this.meta.tzOffset || 0) - 300 * tf.sec).catch(() => null);
        if (gen !== this.loadGen) { f.close(); return; }
        if (w?.bars.length) { bars = w.bars; windowMore = w.more; }
      }
      if (!cached && this.replay && windowMore == null) {
        // Replaying: fetch older candles until the replay's date is covered (a lower timeframe
        // starts with less history), then continue at that moment.
        const tz = this.meta.tzOffset || 0;
        for (let k = 0; k < 25 && f.canLoadMore && bars[0].time - tz + tf.sec > this.replay.clock; k++) {
          const older = await f.loadOlder(bars[0].time, { from: this.replay.clock + tz - 300 * tf.sec }).catch(() => []);
          if (gen !== this.loadGen) { f.close(); return; }
          if (!older.length) break;
          bars = older.concat(bars);
        }
      }
      if (!cached && !this.replay && this._pendingVisibleUtc?.from != null && bars.length && typeof f.loadOlder === 'function') {
        // Switching to a finer timeframe on a scrolled/zoomed live chart: fetch older candles down
        // to the preserved UTC window before rendering so the chart stays aligned instead of resetting to today.
        const tz = this.meta.tzOffset || 0;
        const pending = this._pendingVisibleUtc;
        const maxBackSec = tf.sec * 3500;
        const reachTo = pending.to ?? pending.from;
        const targetFrom = bars[0].time - tz <= reachTo
          ? Math.max(pending.from, reachTo - maxBackSec)
          : pending.from;
        const maxPages = bars[0].time - tz > reachTo ? 16 : 8;
        for (let k = 0; k < maxPages && f.canLoadMore && !f.pendingAsk && bars[0].time - tz > targetFrom; k++) {
          const needCount = Math.min(512, Math.max(64, Math.ceil((bars[0].time - tz - targetFrom) / tf.sec) + 32));
          const older = await f.loadOlder(bars[0].time, { from: targetFrom + tz, count: needCount }).catch(() => []);
          if (gen !== this.loadGen) { f.close(); return; }
          if (!older.length || older[0].time >= bars[0].time) break;
          bars = older.concat(bars);
        }
      }
      // Keep pre-start historical context so prior price action is visible, while dropping bars at/after `end`.
      this.sessionPool = null;
      this.sessionTailTime = bars[0]?.time ?? null;
      if (this.session && this.sessionStart != null) {
        const start = this.sessionStart, end = this.sessionEnd;
        bars = end == null ? bars : bars.filter((b) => this.utcAt(b.time) < end);
        this.sessionPool = bars.slice();
        // Before the session's replay begins, keep pre-start history + the starting candle: never the future.
        if (!this.replay) {
          const firstAtStart = bars.findIndex((b) => this.utcAt(b.time) >= start);
          bars = firstAtStart >= 0 ? bars.slice(0, firstAtStart + 1) : bars;
        }
      }
      this.bars = bars;
      if (this.replay) { this.resumeReplayOn(bars); if (this.replay) this.replay.more = !!windowMore; }
      this.feed = f;
      this.main.applyOptions({ priceFormat: this.priceFormat() });
      for (const entry of this.live.values()) {
        if (!entry.def) continue;
        for (const { api } of entry.series) api.applyOptions({ priceFormat: this.indicatorFormat(entry.def) });
      }
      if (this.state.chartType === 'baseline') this.main.applyOptions({ baseValue: { type: 'price', price: this.baselinePrice() } });
      if (this.state.chartType === 'columns') this.main.applyOptions({ base: this.columnsBase() });
      this.drawings.setContext(this.state.symbol, tf.sec);
      this.renderAll(true);
      if (!this.pendingSession) this.orderflow?.syncContext();
      // The first page is usable now; replay setup must not keep a full-chart spinner on it.
      this.q('.overlay.loading').hidden = true;
      this.updateTitle();
      this.applyAlertLines();
      this.setExtended(null); // a new symbol starts without an extended-hours price
      for (const e of this.compareEntries.values()) this.loadCompare(e);
      this.hooks.onChange?.(this);
      f.subscribe({
        bars: (b) => { if (this.feed === f) this.applyBars(b); },
        tick: (t) => { if (this.feed === f) this.applyTick(t); },
        status: (s) => { if (this.feed === f) this.setStatus(s); },
        extended: (x) => { if (this.feed === f) this.setExtended(x); },
      });
      // A backtesting session opened with an initial date: start its replay once the data is in.
      if (this.pendingSession) {
        const session = this.pendingSession;
        this.pendingSession = null;
        await this.startSessionReplay(session);
      }
    } catch (e) {
      if (gen !== this.loadGen) return;
      this._pendingVisibleUtc = null;
      this._fillRestoredWindow = false;
      f.close();
      if (this.feed === f) this.feed = null;
      if (this.replay) this.meta = previousMeta;
      this.bars = [];
      this.clearFuture();
      this.main.setData([]);
      this.dataGen = (this.dataGen || 0) + 1; // a script run still pending is for the bars just dropped
      for (const entry of this.live.values()) {
        for (const { api } of entry.series) api.setData([]);
        this.clearScriptDrawings(entry);
        entry.noticeState = null;
      }
      this.seriesLen = 0;
      this.drawings.setContext(this.state.symbol, tf.sec);
      this.drawings.setBars(this.bars, 10 ** -(this.meta?.precision ?? 2));
      this.setStatus('error');
      this.showError(e.message || String(e), e.code);
      this.updateTitle();
      this.hooks.onChange?.(this);
    } finally {
      if (gen === this.loadGen) {
        this.loading = false;
        this.q('.overlay.loading').hidden = true;
        if (this._fillRestoredWindow) {
          this._fillRestoredWindow = false;
          this.loadOlderAhead();
        }
      }
    }
  }

  /**
   * Prepends older bars (from: a chart time to reach, for a replay). Downloaded history that would be a
   * big download comes back as the feed's pendingAsk: scrolling asks once (only when automatic downloads
   * are off; small ones just happen), a replay's date asks in replayToDate.
   */
  loadOlder(opts) {
    // One at a time: each starts from the oldest bar the one before it left (a load ahead of the
    // scroll and a replay's search for its date could otherwise fetch the same bars twice).
    const run = (this.olderQueue || Promise.resolve()).catch(() => 0).then(() => this.loadOlderNow(opts));
    this.olderQueue = run;
    return run;
  }

  async loadOlderNow({ from = null, count } = {}) {
    if (this.destroyed || !this.bars.length) return 0;
    this.loadingOlder = true;
    const f = this.feed, gen = this.loadGen;
    const note = setTimeout(() => { if (gen === this.loadGen) this.q('.hist-loading').hidden = false; }, 400);
    let added = 0;
    try {
      const first = this.bars[0].time;
      const opts = count != null ? { from, count } : { from };
      const older = (await f.loadOlder(first, opts)).filter((b) => b.time < first);
      if (gen === this.loadGen && from == null && f.pendingAsk && !this.histDeclined) this.askHistory(f.pendingAsk, { resume: () => this.loadOlder() });
      // The short history Yahoo keeps for a US stock ran out (the bar saying so waits for its oldest bar to be on screen).
      if (gen === this.loadGen && from == null && !older.length && f.alpacaHint) { this.historyEnd = 'alpaca'; this.syncAlpacaHint(); }
      if (gen !== this.loadGen || this.feed !== f || this.destroyed || !older.length || !this.bars.length || this.bars[0].time !== first) return 0;
      this.bars = older.concat(this.bars);
      if (this.replay) {
        this.replay.all = older.concat(this.replay.all);
        this.replay.idx += older.length;
        this.orderflow?.onReplayStep();
      }
      this._suppressRangeUntil = Date.now() + 150;
      this.renderAll(false); // the chart keeps its scroll position when data is prepended
      if (from == null && this.viewResetPending) this.resetView(); // the latest bars, not yet drawn
      added = older.length;
      return added;
    } catch (e) {
      console.warn('Could not load older bars:', e);
      return 0;
    } finally {
      clearTimeout(note);
      this.q('.hist-loading').hidden = true;
      this.loadingOlder = false;
      // Scrolling: still near the oldest bar (a fast scroll, a wide zoom)? Load the next ones too.
      if (added && from == null && gen === this.loadGen) setTimeout(() => this.loadOlderAhead(), 0);
    }
  }

  /**
   * Scrolling back: older bars start loading while the oldest one is still three screens away (at least
   * 1,000 bars; a freshly opened chart so loads its next page in the background), so they're in before
   * the user gets to the edge, from whichever source. Stocks on the static website wait for the edge:
   * each of their pages costs Twelve Data credits.
   */
  loadOlderAhead(range = null) {
    if (this.destroyed || this.loading || this.loadingOlder || !this.feed?.canLoadMore || !this.bars.length) return;
    // Defer background history fetches during an active two-finger pinch so frame pacing stays locked.
    if (this.chart?.pointers?.size >= 2) return;
    const r = range || this.chart.timeScale().getVisibleLogicalRange();
    if (!r) return;
    const ahead = this.feed.initialContext === 0 ? 10 : this.feed.server === false ? 40 : Math.max(1000, 3 * (r.to - r.from));
    if (r.from < 0) {
      this.loadOlder({ count: Math.min(512, Math.max(64, Math.ceil(-r.from) + 64)) });
    } else if (r.from < ahead) {
      this.loadOlder();
    }
  }

  /**
   * The "a free Alpaca key gives years more" bar: once the short history Yahoo keeps for a US stock has
   * run out, while its oldest bar is on screen (not when the next bars are only being fetched ahead),
   * outside a replay, and unless it was closed for this chart. It goes away when scrolled clear of the start.
   */
  syncAlpacaHint(range = null) {
    if (this.destroyed) return;
    const box = this.q('.hist-hint');
    const r = range || (this.bars.length ? this.chart.timeScale().getVisibleLogicalRange() : null);
    const can = this.historyEnd === 'alpaca' && !this.replay && !!r && !alpacaHintClosed.has(`${this.state.symbol}|${this.tf.id}`);
    if (box.hidden && can && r.from <= 2) {
      box.querySelector('.ha-text').textContent = t('hist.alpacaHint', { symbol: this.ticker, tf: this.tf.id });
      box.hidden = false;
    } else if (!box.hidden && (!can || r.from > 40)) box.hidden = true;
  }

  /** The Alpaca key was added or removed: a stock chart whose history ran out may go further now. */
  alpacaKeyChanged() {
    this.historyEnd = null;
    this.q('.hist-hint').hidden = true;
    const f = this.feed;
    if (!f?.history || !('server' in f)) return; // stocks only (Yahoo's feed)
    f.canLoadMore = true;
    f.alpacaHint = false;
    this.loadOlderAhead();
  }

  /** The OANDA token was connected or removed: reload empty/errored OANDA charts or allow deeper history. */
  oandaKeyChanged() {
    if (this.source !== 'OANDA') return;
    if (!this.bars.length) { this.load(); return; }
    if (this.feed) { this.feed.canLoadMore = true; this.loadOlderAhead(); }
  }

  /**
   * A download that would be big: asked on the chart, without blocking it. Yes: it runs in the
   * background (with the downloads indicator) and resume() follows when it's done, if the chart
   * still shows the same thing. No: noThanks(), and scrolling won't ask again for this chart.
   */
  askHistory(ask, { resume = null, noThanks = null } = {}) {
    const box = this.q('.hist-ask');
    // ask.symbol: one symbol of a formula chart, whose history is what downloads.
    box.querySelector('.ha-text').textContent = t('hist.ask', { size: formatBytes(ask.bytes, locale), symbol: ask.symbol ? displayTicker(ask.symbol) : this.ticker, tf: this.tf.id });
    box.hidden = false;
    this.histAsk = { ask, resume, noThanks, symbol: ask.symbol || this.state.symbol, chart: this.state.symbol, tf: this.tf.id };
  }

  async answerHistory(yes) {
    const a = this.histAsk;
    this.histAsk = null;
    this.q('.hist-ask').hidden = true;
    if (!a) return;
    if (!yes) { this.histDeclined = true; a.noThanks?.(); return; }
    try {
      const { id } = await startDownload(a.symbol, a.tf, a.ask.from, a.ask.to ?? null);
      const state = await whenDownloaded(id);
      if (state === 'done' && this.state.symbol === a.chart && this.tf.id === a.tf) a.resume?.();
    } catch (e) {
      this.hooks.onReplay?.(this, 'notice', e.message);
    }
  }

  showError(msg, code) {
    const el = this.q('.overlay.error');
    el.hidden = !msg;
    if (!msg) return;
    const needsKey = code === 'NEEDS_KEY';
    const isOanda = this.source === 'OANDA';
    const ticker = esc(this.ticker);
    const title = needsKey
      ? (isOanda ? t('oanda.needsKeyTitle', { ticker }) : t('chart.err.needsKey', { ticker }))
      : t('chart.err.couldNotLoad', { ticker });
    const connectLabel = isOanda ? t('oanda.connectBtn') : t('chart.err.connectKey');
    const altLabel = !needsKey || isOanda ? t('chart.err.searchAnother') : t('chart.err.chartCrypto');
    const exnessSym = isOanda && needsKey ? `EXNESS:${toExnessSymbol(ticker)}` : null;
    el.innerHTML = `<div class="error-card"><b>${title}</b>
      <span>${esc(msg)}</span>
      <div class="error-actions">
        ${exnessSym ? `<button class="btn-primary" data-err="exness">${esc(t('oanda.tryExness', { sym: exnessSym }))}</button>` : ''}
        ${needsKey ? `<button class="${exnessSym ? 'btn-ghost' : 'btn-primary'}" data-err="key">${connectLabel}</button>` : ''}
        <button class="${needsKey ? 'btn-ghost' : 'btn-primary'}" data-err="search">${altLabel}</button>
      </div></div>`;
    el.querySelector('[data-err="search"]').addEventListener('click', () => this.hooks.onSearch?.(this));
    el.querySelector('[data-err="key"]')?.addEventListener('click', () => this.hooks.onSettings?.(this));
    el.querySelector('[data-err="exness"]')?.addEventListener('click', () => this.setSymbol(exnessSym));
  }

  // --- rendering & live updates ---------------------------------------------------
  /** newBars: the bars changed under the same view (a replay cutting or restoring the future): scripts run again, the view stays. */
  renderAll(resetView, newBars = false) {
    cancelAnimationFrame(this.flushTimer);
    this.flushTimer = null;
    this.dirtyFrom = Infinity;
    if (this.state.chartType === 'heikin') this.ha = heikinAshi(this.bars);
    if (resetView || newBars) this.dataGen = (this.dataGen || 0) + 1; // other bars altogether (symbol, timeframe, a replay's window)
    if (resetView || newBars) this.clearFuture(); // the old bars' future must not sit among the new bars
    this.main.setData(this.bars.map((_, i) => this.mainPoint(i)));
    for (const entry of this.live.values()) {
      // A script's lines hold the old bars until its worker answers. Cleared now, or their times stay on
      // the time scale next to the new ones, and the view jumps when they're replaced.
      if ((resetView || newBars) && entry.script) {
        for (const { api } of entry.series) api.setData([]);
        this.clearScriptDrawings(entry);
        entry.noticeState = null;
      }
      this.computeAndSet(entry);
    }
    for (const e of this.compareEntries.values()) this.renderCompare(e);
    this.seriesLen = this.bars.length;
    this.drawings.setBars(this.bars, 10 ** -(this.meta?.precision ?? 2));
    this.syncFuture();
    this.sessionBreaks?.requestUpdate();
    this.chart.barInterval = this.tf.sec;
    this.chart.applyOptions({ timeScale: { timeVisible: !this.tf.daily, secondsVisible: this.tf.sec < 60 } });
    if (resetView && this.bars.length && !this.restoreTimeframeRange()) this.resetView();
    this.applyAuxLines();
    this.applyWatermark();
    this.updateCurrencyBadge();
    this.updateLegend(this.lastCrosshair);
    this.applyPaperMarkers();
    this.positionPaperHud();
    this.updateToLatest();
    this.eventsOverlay?.schedule();
  }

  restoreTimeframeRange() {
    const range = this._pendingVisibleUtc;
    if (!range || !this.bars.length) return false;
    const tz = this.meta?.tzOffset || 0;
    this.chart.barInterval = this.tf.sec;
    const first = this.bars[0].time - tz;
    const last = this.bars[this.bars.length - 1].time - tz + this.tf.sec;
    if (range.to < first || range.from > last) return false;
    for (const series of [this.main, ...[...this.live.values()].flatMap((entry) => entry.series.map(({ api }) => api))]) {
      try { series.priceScale().applyOptions({ autoScale: true }); } catch { /* series without a scale */ }
    }
    this._suppressRangeUntil = Date.now() + 150;
    if (!restoreVisibleUtcRange(this.chart.timeScale(), range, tz, 20)) return false;
    this._pendingVisibleUtc = null;
    let r = this.chart.timeScale().getVisibleLogicalRange();
    if (r) {
      const maxRight = Math.max(20, Math.round((r.to - r.from) * 0.25));
      if (r.to > this.bars.length - 1 + maxRight && range.to > last) {
        const rightPad = Math.max(6, Math.min(maxRight, this.chart.timeScale().options().rightOffset ?? 10));
        r = { from: Math.min(r.from, this.bars.length - 1), to: this.bars.length - 1 + rightPad };
        this.chart.timeScale().setVisibleLogicalRange(r);
      }
      if (r.to - r.from < 20) this.chart.timeScale().setVisibleLogicalRange({ from: r.to - 20, to: r.to });
    }
    const visible = this.chart.timeScale().getVisibleLogicalRange();
    if (visible && visible.from < 0) this._fillRestoredWindow = true;
    return true;
  }

  /**
   * Show the latest bars with every price scale back on auto. Called for each new symbol or
   * timeframe: dragging a price axis turns its auto-scaling off, and the next symbol (at a
   * different price) would otherwise open into empty space.
   */
  resetView() {
    const n = this.bars.length;
    const series = [this.main];
    for (const entry of this.live.values()) for (const { api } of entry.series) series.push(api);
    for (const e of this.compareEntries.values()) if (e.series) series.push(e.series);
    for (const s of series) {
      try { s.priceScale().applyOptions({ autoScale: true }); } catch { /* series without a scale */ }
    }
    this.chart.timeScale().setVisibleLogicalRange({ from: Math.max(-5, n - 150), to: n + (this.futureBars || 10) });
    // The chart applies this range on its next frame, by bar number. Older bars prepended before that
    // frame would leave the view 1,000 bars back, so loadOlderNow sets it again while this is pending.
    const mark = this.viewResetPending = {};
    requestAnimationFrame(() => { if (this.viewResetPending === mark) this.viewResetPending = null; });
  }

  marketScheduleOpts() {
    return {
      crypto: this.isCrypto,
      symbol: this.state?.symbol || '',
      type: this.meta?.type || '',
      tzOffset: this.meta?.tzOffset || 0,
    };
  }

  /**
   * Keeps `futureBars` empty time points after the last bar (issue #31), none while replaying (the
   * replay must not show what comes next). Only a new last bar changes them: when it lands on the
   * first empty point, one point is appended; otherwise the few points are set again.
   */
  syncFuture() {
    if (!this.futureSeries) return;
    const sched = this.marketScheduleOpts();
    this.drawings.setExtrapolator(
      (baseTime, delta) => extrapolateFutureTime(baseTime, delta, this.tf, sched),
      (baseTime, targetTime) => extrapolateFutureLogical(baseTime, targetTime, this.tf, sched),
    );
    const count = this.replay ? 0 : this.futureBars;
    const last = this.bars[this.bars.length - 1];
    const key = count && last ? `${this.state.symbol}|${this.tf.id}|${count}|${last.time}|${sched.tzOffset}` : '';
    if (key === this.futureKey) {
      this.chart.futureStartTime = this.future.length ? this.future[0] : (last ? extrapolateFutureTime(last.time, 1, this.tf, sched) : null);
      return;
    }
    const prev = this.future;
    const next = key ? futureTimes(this.bars, this.tf, count, sched) : [];
    this.futureKey = key;
    this.future = next;
    this.chart.futureStartTime = next.length ? next[0] : (last ? extrapolateFutureTime(last.time, 1, this.tf, sched) : null);
    const shifted = next.length > 0 && next.length === prev.length && last.time === prev[0]
      && next.every((t, i) => i === next.length - 1 || t === prev[i + 1]);
    try {
      if (shifted) this.futureSeries.update({ time: next[next.length - 1] });
      else this.futureSeries.setData(next.map((time) => ({ time })));
    } catch (e) {
      console.warn('Future time points:', e);
      this.future = [];
    }
    this.drawings.setFuture(this.future);
  }

  /** Drops the empty future points (new bars on the way, or the main series rebuilt). */
  clearFuture() {
    if (!this.futureSeries || (!this.futureKey && !this.future.length)) return;
    this.futureKey = '';
    this.future = [];
    this.chart.futureStartTime = null;
    this.futureSeries.setData([]);
    this.drawings.setFuture([]);
  }

  /** The "go to the latest candle" button: shown while the newest candle is off the right edge (issue #7). */
  updateToLatest(range = this.chart.timeScale().getVisibleLogicalRange()) {
    const btn = this.q('.to-latest');
    const off = !!range && this.bars.length > 0 && !this.replay && range.to < this.bars.length - 1.5;
    if (btn.hidden !== !off) btn.hidden = !off;
    if (!off) return;
    // Just inside the corner of the price pane: left of the price scale, above the time scale.
    btn.style.right = `${(this.chart.priceScale('right').width() || 60) + 10}px`;
    btn.style.bottom = `${(this.chart.timeScale().height() || 28) + 10}px`;
  }

  /** Start time of the bar that a tick at chart time t belongs to, given the last bar's start. */
  bucketFor(t, lastTime) {
    const tf = this.tf;
    // Crypto feeds know their bar grid (it restarts each day at 00:00 UTC, like the exchange's);
    // stock feeds start a new session's first bar at its open.
    const own = this.feed?.bucketOf?.(t, lastTime);
    if (own != null) return own;
    if (tf.id === '1D') return Math.floor(t / DAY) * DAY;
    if (tf.id === '1M') {
      const d = new Date(t * 1000), l = new Date(lastTime * 1000);
      if (d.getUTCFullYear() === l.getUTCFullYear() && d.getUTCMonth() === l.getUTCMonth()) return lastTime;
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
    }
    return lastTime + Math.floor((t - lastTime) / tf.sec) * tf.sec;
  }

  /** A single trade: moves the current bar (or starts the next one) right away. */
  applyTick(tick) {
    if (this.replay || this.session) return;
    const { time, utcTime, price, volume = 0 } = tick || {};
    this.lastQuote = tick || null;
    const n = this.bars.length;
    if (!n || !Number.isFinite(price)) return;
    const last = this.bars[n - 1];
    // Some markets date the current bar ahead of the clock: futures trading from 18:00 New York
    // time belong to the next day's daily bar. A trade less than one bar before the last bar's
    // start still belongs to it; anything older is stale.
    if (time < last.time && last.time - time >= this.tf.sec) return;
    const bucket = time < last.time ? last.time : this.bucketFor(time, last.time);
    if (bucket === last.time) {
      this.bars[n - 1] = {
        ...last, close: price, high: Math.max(last.high, price), low: Math.min(last.low, price), volume: last.volume + volume,
      };
      this.markDirty(n - 1);
    } else if (bucket > last.time) {
      const instant = Number.isFinite(utcTime) ? utcTime : time - (Number.isFinite(this.meta.tzOffset) ? this.meta.tzOffset : 0);
      this.bars.push({ time: bucket, utcTime: instant + bucket - time, open: price, high: price, low: price, close: price, volume });
      this.markDirty(n);
    }
    this.lastTickAt = Date.now();
    this.orderflow?.onPriceTick();
  }

  /** Official bars (from a poll or the exchange's bar stream). Reconciles with tick-built bars. */
  applyBars(newBars) {
    if (this.replay || this.session || !this.bars.length || !newBars?.length) return;
    const first = newBars[0].time;
    // New bars that start long after the history ends mean the history was an old copy (issue #7):
    // gluing them on would hide the missing weeks. Load the history again instead (once per
    // symbol and timeframe every 10 minutes, in case the source keeps sending the old copy).
    const gap = first - this.bars[this.bars.length - 1].time;
    if (gap > Math.max(10 * 86400, 50 * this.tf.sec)) {
      const key = `${this.state.symbol}|${this.tf.id}`;
      if (this.gapReload?.key !== key || Date.now() - this.gapReload.t > 600000) {
        this.gapReload = { key, t: Date.now() };
        this.load();
        return;
      }
    }
    const lastNew = newBars[newBars.length - 1].time;
    const times = new Set(newBars.map((b) => b.time));
    // 24/5: the overnight history comes 15 minutes late, after candles built from live trades, so official
    // bars can be missing among them (the feed says when: lateBars). Then take the official tail too.
    const end = this.bars[this.bars.length - 1].time;
    const late = !!this.feed?.lateBars && newBars.some((b) => b.time < end && this.indexOfTime(b.time) < 0);

    for (let i = this.bars.length - 1; i >= 0 && this.bars[i].time >= first; i--) {
      const t = this.bars[i].time;
      if (late || (t <= lastNew && !times.has(t))) {
        // Bars built from ticks don't line up with the official ones: take the official tail.
        const ahead = this.bars.filter((b) => b.time > lastNew);
        this.bars = this.bars.filter((b) => b.time < first).concat(newBars.map((b) => ({ ...b })), ahead);
        this.renderAll(false);
        return;
      }
    }

    const fresh = Date.now() - this.lastTickAt < 15000;
    for (const nb of newBars) {
      const n = this.bars.length;
      const last = this.bars[n - 1];
      if (nb.time > last.time) { this.bars.push({ ...nb }); this.markDirty(n); continue; }
      const i = nb.time === last.time ? n - 1 : this.indexOfTime(nb.time);
      if (i < 0) continue;
      let b = nb;
      if (i === n - 1 && fresh) {
        const cur = this.bars[i]; // the streamed price is newer than a polled bar
        b = { ...nb, close: cur.close, high: Math.max(nb.high, cur.high), low: Math.min(nb.low, cur.low), volume: Math.max(nb.volume, cur.volume) };
      }
      if (!sameBar(this.bars[i], b) || (Number.isFinite(b.utcTime) && b.utcTime !== this.bars[i].utcTime)) { this.bars[i] = { ...b }; this.markDirty(i); }
    }
  }

  markDirty(i) {
    if (i < 0) return;
    this.dirtyFrom = Math.min(this.dirtyFrom, i);
    if (this.flushTimer) return;
    this.flushTimer = requestAnimationFrame(() => { this.flushTimer = null; this.flush(); });
  }

  flush() {
    if (this.destroyed || this.dirtyFrom === Infinity || !this.main || !this.bars.length) return;
    const from = Math.min(this.dirtyFrom, this.bars.length - 1);
    this.dirtyFrom = Infinity;
    this.lastFlush = performance.now();
    const prevLen = this.seriesLen;
    const n = this.bars.length;
    try {
      if (this.state.chartType === 'heikin') for (let i = from; i < n; i++) this.ha[i] = heikinAshiAt(this.bars, this.ha, i);
      for (let i = from; i < n; i++) this.main.update(this.mainPoint(i), i < prevLen - 1);
      this.indicatorDirtyFrom = Math.min(this.indicatorDirtyFrom ?? Infinity, from);
      if (!this.indicatorTimer) this.indicatorTimer = setTimeout(() => this.flushIndicators(), INDICATOR_MIN_MS);
      for (const e of this.compareEntries.values()) this.renderCompare(e);
      if (this.replay) this.orderflow?.onReplayStep();
      this.seriesLen = n;
    } catch (e) {
      console.warn('Live update fell back to a full redraw:', e);
      this.renderAll(false);
    }
    this.syncFuture(); // a new bar moves the empty future along; a tick inside the last bar does nothing
    this.drawings.setBars(this.bars, 10 ** -(this.meta?.precision ?? 2));
    this.applyAuxLines();
    this.updateLegend(this.lastCrosshair);
    this.positionPaperHud();
    this.hooks.onUpdate?.(this);
  }

  flushIndicators() {
    this.indicatorTimer = null;
    if (this.destroyed) return;
    const from = this.indicatorDirtyFrom ?? 0;
    this.indicatorDirtyFrom = Infinity;
    const n = this.bars.length;
    try {
      for (const entry of this.live.values()) {
        if (entry.script) { this.runScript(entry); continue; }
        entry.out = entry.def.calc(this.bars, entry.inst.params, { tfSec: this.tf.sec });
        entry.outLen = n;
        for (const { plot, api } of entry.series) {
          for (let i = from; i < n; i++) api.update(this.seriesPoint(entry, plot, i), true);
        }
        for (const { prim } of entry.fillPrims || []) prim.requestUpdate?.();
      }
    } catch (error) {
      console.warn('Indicator update recovered with a full redraw:', error);
      this.renderAll(false);
    }
  }

  // --- bar replay ---------------------------------------------------------------
  /** Cache key for a replay's candles: another timeframe keeps its own, a session keeps its own. */
  _replayCacheKey() {
    return `${this.state.symbol}|${this.state.tf}|${this.sessionStart ?? ''}|${this.sessionEnd ?? ''}`;
  }

  /** Keeps the replay's candles before a load replaces them, so coming back to this timeframe is instant. */
  _cacheReplayData() {
    const r = this.replay;
    if (!r?.key || !r.all?.length) return;
    this.replayCache.delete(r.key);
    this.replayCache.set(r.key, {
      bars: r.all.slice(),
      more: !!r.more,
      meta: { ...this.meta },
      canLoadMore: !!this.feed?.canLoadMore,
      history: !!this.feed?.history,
      server: !!this.feed?.server,
      tzOffset: this.feed?.tzOffset,
      sessionOpen: this.feed?.sessionOpen,
    });
    while (this.replayCache.size > 6) this.replayCache.delete(this.replayCache.keys().next().value);
  }

  /** The cached candles for `key` when they reach `clock` (UTC); null when that timeframe must load again. */
  _cachedReplayData(key, clock) {
    const c = this.replayCache.get(key);
    if (!c?.bars?.length || clock == null) return null;
    const tz = c.meta.tzOffset || 0;
    const first = c.bars[0].time - tz;
    const last = c.bars[c.bars.length - 1].time - tz + this.tf.sec;
    return clock >= first && clock <= last ? c : null;
  }

  /** UTC time at which the replay's current candle closes (the replay's "now"). */
  replayClock() { return this.utcAt(this.lastBar.time) + this.tf.sec; }

  /** Starts (or resumes) a replay from the leftmost candle in view, or from a calendar date (old links). */
  startReplayPick() {
    this.priceAxisActions?.close();
    this.shiftMeasure?.cancel();
    this.barInspector?.cancel();
    if (!this.bars.length || !this.feed) return false;
    if (this.replay) { this.toggleReplayPlay(); return true; }
    if (this.session) { this.startSessionReplay(this.session); return true; }
    const range = this.chart.timeScale().getVisibleLogicalRange();
    const from = range ? Math.max(0, Math.floor(range.from)) : 0;
    this.startReplay(Math.min(this.bars.length - 1, from));
    return true;
  }

  /** The dock and the header's replay button: resume the session, or replay from the current view. */
  beginReplay() { return this.startReplayPick(); }

  /**
   * Binds a backtesting session to this chart: its period, the step saved with it and the
   * last candle it stopped on. Pre-start historical candles stay visible for context.
   */
  beginSession(session) {
    if (!session) return;
    this.session = session;
    this.sessionStart = utcSeconds(session.startDate);
    this.sessionEnd = utcSeconds(session.endDate, true);
    this.replayEnd = session.endDate || null;
    if (Number(session.replayStep) > 0) this.replayStepSec = Number(session.replayStep);
    this.pendingSession = session;
    if (!this.loading) {
      if (this.feed && (this.bars.length || this.sessionPool?.length)) {
        this.pendingSession = null;
        this.startSessionReplay(session);
      } else {
        this.load();
      }
    }
  }

  /** Loads pre-start context + the session's window and starts replaying at its start (or saved cursor). */
  async startSessionReplay(session) {
    if (!session || !this.feed) return;
    let start = utcSeconds(session.startDate);
    if (start == null) {
      // Older or seeded sessions without startDate still launch into true isolated replay mode.
      const fallbackPool = this.sessionPool || this.bars || [];
      if (fallbackPool.length) {
        const backIdx = Math.max(0, fallbackPool.length - Math.min(200, Math.max(1, Math.floor(fallbackPool.length * 0.6))));
        start = this.utcAt(fallbackPool[backIdx].time);
      } else {
        start = Math.floor(Date.now() / 1000) - Math.max(this.tf.sec * 120, 5 * DAY);
      }
    }
    this.orderflow?.suspend?.();
    const visibleRange = this._pendingVisibleUtc;
    this._fillRestoredWindow = false;
    const end = utcSeconds(session.endDate, true);
    this.sessionStart = start;
    this.sessionEnd = end;
    this.replayEnd = session.endDate || null;
    const cursor = session.cursor;
    const resume = !!(cursor && Number.isFinite(cursor.clock)
      && cursor.clock >= start && (end == null || cursor.clock <= end));
    // Keep pre-start historical context before the first frame while dropping bars at/after `end`.
    const pool = this.sessionPool || this.bars;
    const inside = pool.filter((b) => end == null || this.utcAt(b.time) < end);
    let preview = -1;
    if (resume) {
      const next = inside.findIndex((b) => this.utcAt(b.time) + this.tf.sec > cursor.clock);
      preview = next < 0 ? inside.length - 1 : next - 1;
    } else {
      preview = inside.findIndex((b) => this.utcAt(b.time) >= start);
    }
    this.bars = resume || preview >= 0 ? inside.slice(0, preview + 1) : inside;
    this._pendingVisibleUtc = null;
    this.renderAll(true);
    this._fillRestoredWindow = false;

    // Fetch historical context before the start/cursor plus bars from the session start onward.
    const anchor = resume ? cursor.clock : start;
    const tz = this.meta.tzOffset || 0;
    const replayContext = this.feed.initialContext === 0 ? 500 : this.feed.initialContext ?? 500;
    const needFrom = Math.min(
      anchor - replayContext * this.tf.sec,
      visibleRange?.from ?? Infinity,
    );
    const gen = this.loadGen;
    // Same session and timeframe loaded before: its candles are still in memory, so start at once.
    const cached = this._cachedReplayData(this._replayCacheKey(), anchor);
    const cachedSource = cached && cached.meta.tzOffset === (this.meta.tzOffset || 0)
      && cached.bars[0].time - (cached.meta.tzOffset || 0) <= needFrom
      && cached.bars[cached.bars.length - 1].time - (cached.meta.tzOffset || 0) + this.tf.sec >= (visibleRange?.to ?? anchor)
      ? cached.bars.slice() : null;
    let w = null;
    let contiguous = true;
    let source;
    if (cachedSource) {
      source = cachedSource;
      w = { bars: [], more: !!cached.more };
    } else {
      this.q('.overlay.loading').hidden = false;
      try {
        const through = Math.max(anchor, visibleRange?.to ?? anchor);
        const windowCount = Math.max(64, Math.min(5000, Math.ceil((through - needFrom) / this.tf.sec) + 4));
        w = this.feed.loadWindow
          ? await this.feed.loadWindow(needFrom + tz, windowCount).catch(() => null)
          : null;
        if (gen !== this.loadGen || this.session !== session) return;
        if (this.feed.pendingAsk && !this.histDeclined && (!w?.bars?.length || this.utcAt(w.bars[0].time) > start)) {
          this.askHistory(this.feed.pendingAsk, { resume: () => this.startSessionReplay(session) });
        }
        contiguous = !w?.bars?.length || (pool.length && pool[0].time <= w.bars[w.bars.length - 1].time);
        source = w?.bars?.length ? (contiguous ? mergeReplayBars(w.bars, pool) : w.bars.slice()) : pool.slice();
        // Fallback for feeds without loadWindow: page backwards until pre-start context is covered.
        if (!w && this.feed.canLoadMore && (!source.length || this.utcAt(source[0].time) > needFrom)) {
          let cursorTime = source[0]?.time ?? (this.sessionTailTime ?? ((end ?? Date.now() / 1000) + tz + this.tf.sec));
          for (let k = 0; k < 25 && this.feed.canLoadMore && this.utcAt(cursorTime) > needFrom; k++) {
            const older = await this.feed.loadOlder(cursorTime, { from: needFrom + tz }).catch(() => []);
            if (gen !== this.loadGen || this.session !== session) return;
            if (!older.length) break;
            source = mergeReplayBars(older, source);
            if (source[0].time >= cursorTime) break;
            cursorTime = source[0].time;
          }
        }
      } finally {
        if (gen === this.loadGen && !this.loading) this.q('.overlay.loading').hidden = true;
      }
    }
    const all = source.filter((b) => end == null || this.utcAt(b.time) < end);
    const firstSession = all.findIndex((b) => this.utcAt(b.time) >= start);
    if (!all.length || firstSession < 0) {
      this.pendingSession = session;
      this.bars = [];
      this.renderAll(false, true);
      const notice = t('chart.replay.noCandles', { tf: this.tf.label });
      this.showError(notice);
      this.hooks.onReplay?.(this, 'notice', notice);
      return;
    }
    let i = firstSession;
    if (resume) {
      const next = all.findIndex((b) => this.utcAt(b.time) + this.tf.sec > cursor.clock);
      i = next < 0 ? all.length - 1 : next - 1;
      if (i < 0) {
        // No closed candle exists yet. Do not reveal a full candle at an earlier clock.
        this.pendingSession = session;
        this.bars = [];
        this.renderAll(false, true);
        this.showError(t('chart.replay.noCandles', { tf: this.tf.label }));
        return;
      }
    }
    // Keep all historical bars up to the active replay bar (never future candles after `i`).
    this.bars = all.slice(0, i + 1);
    this.renderAll(true);
    this.startReplay(i, all, { clock: resume ? cursor.clock : null, step: session.replayStep });
    if (visibleRange) {
      this._pendingVisibleUtc = visibleRange;
      this.restoreTimeframeRange();
    }
    this.replay.more = cachedSource
      ? !!cached.more
      : !!w?.more && (!contiguous || source[source.length - 1].time <= w.bars[w.bars.length - 1].time);
    this.sessionPool = null;
    this.sessionTailTime = null;
    this.syncReplayBar();
    if (!resume && firstSession === 0 && this.utcAt(all[0].time) > start + Math.max(this.tf.sec, 3600)) {
      const day = new Date(this.utcAt(all[0].time) * 1000).toISOString().slice(0, 10);
      this.hooks.onReplay?.(this, 'notice', `${t('chart.replay.tooFarBack')} (${day})`);
    }
  }

  /** A window replay running low: fetch the next window (in the background) and add it. */
  topUpReplay() {
    const r = this.replay;
    if (!r?.more || r.fetching || !this.feed?.loadWindow) return;
    r.fetching = true;
    const f = this.feed;
    const last = r.all[r.all.length - 1].time;
    f.loadWindow(last + this.tf.sec)
      .then((w) => {
        if (this.replay !== r || this.feed !== f || !w) return;
        const end = this.sessionEnd;
        const nextBars = w.bars.filter((b) => b.time > last && (end == null || this.utcAt(b.time) < end));
        r.all = r.all.concat(nextBars);
        r.more = w.more && nextBars.length > 0 && (end == null || this.utcAt(nextBars[nextBars.length - 1].time) + this.tf.sec < end);
        this.syncReplayBar();
      })
      .catch(() => { r.more = false; })
      .finally(() => { r.fetching = false; });
  }

  /** Replays from candle i: candles after it are hidden until played. */
  startReplay(i, all = this.replay?.all || this.bars, opts = {}) {
    if (!all.length) return;
    clearInterval(this.replay?.timer);
    this.closeReplayMicro(this.replay);
    const step = opts.step || this.replay?.step || this.replayStepSec || DEFAULT_REPLAY_STEP;
    const rate = opts.rate || this.replay?.rate || this.replayRate || 1;
    this.replayRate = rate;
    this.replayPick = false;
    this.replay = {
      all, idx: i, playing: false, step, rate, timer: null, clock: 0,
      end: utcSeconds(this.replayEnd, true), micro: null, fetching: false,
      key: this._replayCacheKey(), startTime: all[i].time,
    };
    this.bars = all.slice(0, i + 1);
    const range = this.chart.timeScale().getVisibleLogicalRange();
    const width = range ? Math.max(30, range.to - range.from) : 150;
    this.renderAll(false, true);
    this.viewResetPending = null; // this view replaces the latest-bars one
    this.chart.timeScale().setVisibleLogicalRange({ from: i - width * 0.8, to: i + width * 0.2 });
    this.replay.clock = opts.clock ?? this.replayClock();
    this.replay.startClock = this.replay.clock;
    // Update any resumed mid-candle forming bar before notifying trading so the initial replay price matches the clock.
    if (step < this.tf.sec || this.replay.clock > this.replayClock()) {
      this.updateReplayMicro(this.replay);
      if (step < this.tf.sec) {
        this.loadReplayMicro(this.replay, this.utcAt(this.bars[this.bars.length - 1].time));
      }
    }
    this.setStatus('replay');
    this.orderflow?.syncContext();
    this.hooks.onReplay?.(this, 'start');
  }

  /** Reveals every candle up to `last`, replacing any partially drawn one. */
  revealReplayTo(last) {
    const r = this.replay;
    if (!r || last <= r.idx) return;
    const from = r.idx + 1;
    for (let j = from; j <= last; j++) this.bars[j] = { ...r.all[j] };
    if (this.bars.length > last + 1) this.bars.length = last + 1;
    r.idx = last;
    this.markDirty(from);
  }

  /** Advances replay by the selected step interval (or jumps closed-market gaps). Returns false at end. */
  replayStep() {
    const r = this.replay;
    if (!r || this.replayPick || !this.feed) return false;
    if (r.more && r.all.length - r.idx < 500) this.topUpReplay();
    const lastBarEnd = this.utcAt(r.all[r.idx].time) + this.tf.sec;
    if (r.idx >= r.all.length - 1 && r.clock >= lastBarEnd) {
      if (r.more) return true; // the next window is on its way: wait for it
      this.pauseReplay();
      this.hooks.onReplay?.(this, 'end');
      return false;
    }
    // Jump over closed-market gaps so manual stepping never stalls between sessions.
    if (r.idx + 1 < r.all.length) {
      const nextStart = this.utcAt(r.all[r.idx + 1].time);
      if (r.clock < nextStart && (r.end == null || nextStart < r.end)) r.clock = nextStart;
    }
    return this.replayAdvance(r.step);
  }

  /** Goes back one candle (or drops the candle that is still forming), keeping the future loaded. */
  replayBack() {
    const r = this.replay;
    if (!r || this.replayPick || !this.feed) return false;
    this.pauseReplay();
    const forming = this.bars.length > r.idx + 1;
    const target = forming ? r.idx : r.idx - 1;
    if (target < 0) return false;
    this.closeReplayMicro(r);
    r.idx = target;
    this.bars = r.all.slice(0, target + 1);
    r.clock = this.utcAt(r.all[target].time) + this.tf.sec;
    this.orderflow?.onReplayStep();
    this.renderAll(false, true);
    if (r.step < this.tf.sec) this.loadReplayMicro(r, this.utcAt(r.all[target].time));
    this._scrollReplayIntoView();
    this.setStatus('replay');
    this.hooks.onReplay?.(this, 'clock', r.clock);
    return true;
  }

  /** Returns to the candle where this replay started. */
  replayRewind() {
    const r = this.replay;
    if (!r || this.replayPick || !this.feed) return false;
    const i = r.all.findIndex((b) => b.time === r.startTime);
    if (i < 0) return false;
    const more = r.more;
    this.pauseReplay();
    this.startReplay(i, r.all, { step: r.step, clock: r.startClock });
    if (this.replay) this.replay.more = more;
    return true;
  }

  /** Moves the replay's clock forward by `seconds` (one real second). */
  replayAdvance(seconds = this.replay?.step || DEFAULT_REPLAY_STEP) {
    const r = this.replay;
    if (!r || this.replayPick || !this.feed) return false;
    if (r.more && r.all.length - r.idx < 500) this.topUpReplay();
    let target = r.clock + seconds;
    if (r.end != null && target > r.end) target = r.end;
    let last = r.idx;
    while (last + 1 < r.all.length && this.utcAt(r.all[last + 1].time) + this.tf.sec <= target) last++;
    r.clock = target;
    if (last > r.idx) {
      const from = r.idx + 1;
      this.revealReplayTo(last);
      for (let j = from; j <= last; j++) this.hooks.onReplay?.(this, 'bar', this.bars[j]);
    }
    this.updateReplayMicro(r);
    this.orderflow?.onReplayStep();
    this.syncReplayBar();
    this.hooks.onReplay?.(this, 'clock', r.clock);
    const lastBar = r.all[r.all.length - 1];
    const done = (r.end != null && r.clock >= r.end)
      || (r.idx >= r.all.length - 1 && !r.more
        && this.utcAt(lastBar.time) + this.tf.sec <= r.clock);
    if (done) {
      this.pauseReplay();
      this.hooks.onReplay?.(this, 'end');
      return false;
    }
    return true;
  }

  async _topUpReplayNow() {
    const r = this.replay, f = this.feed;
    if (!r?.more || !f?.loadWindow) return false;
    if (r.fetching) {
      await new Promise((res) => setTimeout(res, 120));
      return r.all.length > 0;
    }
    r.fetching = true;
    const last = r.all[r.all.length - 1].time;
    try {
      const w = await f.loadWindow(last + this.tf.sec);
      if (this.replay !== r || this.feed !== f || !w) return false;
      const end = this.sessionEnd;
      const nextBars = w.bars.filter((b) => b.time > last && (end == null || this.utcAt(b.time) < end));
      r.all = r.all.concat(nextBars);
      r.more = w.more && nextBars.length > 0 && (end == null || this.utcAt(nextBars[nextBars.length - 1].time) + this.tf.sec < end);
      return nextBars.length > 0;
    } catch {
      r.more = false;
      return false;
    } finally {
      r.fetching = false;
    }
  }

  async _ensureReplayHorizon(targetUtc, maxWindows = 8) {
    const r = this.replay;
    let tries = 0;
    while (r && this.replay === r && r.more && tries < maxWindows) {
      const lastUtc = this.utcAt(r.all[r.all.length - 1].time) + this.tf.sec;
      if (lastUtc >= targetUtc) break;
      tries++;
      if (!(await this._topUpReplayNow())) break;
    }
  }

  _scrollReplayIntoView() {
    const r = this.replay;
    if (!r || !this.chart) return;
    const ts = this.chart.timeScale();
    const range = ts.getVisibleLogicalRange();
    if (!range) return;
    if (r.idx > range.to - 3 || r.idx < range.from) {
      const width = Math.max(30, range.to - range.from);
      ts.setVisibleLogicalRange({ from: r.idx - width * 0.8, to: r.idx + width * 0.2 });
    }
  }

  /** Jumps replay forward to 'next-day', 'next-session', or a 'custom' { hour24, minute } time. */
  async replayJump(mode, opts = {}) {
    const r = this.replay;
    if (!r || this.replayPick || !this.feed) return false;
    this.pauseReplay();
    const tz = this.meta.tzOffset || 0;
    const tzSetting = getChartSettings().symbol.timezone;
    let target = null;

    if (mode === 'next-day') {
      const curP = dateParts(r.clock + tz, tz, tzSetting);
      let i = r.idx + 1;
      for (let w = 0; w <= 8; w++) {
        while (i < r.all.length) {
          const b = r.all[i++];
          const p = dateParts(b.time, tz, tzSetting);
          if (p.y !== curP.y || p.m !== curP.m || p.d !== curP.d) {
            target = this.utcAt(b.time) + this.tf.sec;
            break;
          }
        }
        if (target != null || !r.more || !(await this._topUpReplayNow())) break;
      }
    } else if (mode === 'next-session') {
      const inst = this.state.indicators.find((x) => x.type === 'sessions');
      let { offMin, defs } = sessionConfig(inst?.params || defaultParams('sessions'), tz);
      if (!defs.length) ({ offMin, defs } = sessionConfig(defaultParams('sessions'), tz));
      const curDay = Math.floor((r.clock + offMin * 60) / DAY);
      const starts = [];
      for (let dOff = 0; dOff <= 14; dOff++) {
        for (const d of defs) {
          const sUtc = ((curDay + dOff) * DAY + d.startMin * 60) - offMin * 60;
          if (sUtc > r.clock + 1) starts.push(sUtc);
        }
      }
      starts.sort((a, b) => a - b);
      for (const sUtc of starts) {
        if (r.end != null && sUtc > r.end) break;
        await this._ensureReplayHorizon(sUtc + this.tf.sec);
        const bar = r.all.find((b, idx) => idx > r.idx && this.utcAt(b.time) + this.tf.sec > sUtc);
        if (bar && this.utcAt(bar.time) - sUtc < 4 * 3600) {
          target = Math.max(sUtc, this.utcAt(bar.time) + this.tf.sec);
          break;
        }
      }
    } else if (mode === 'custom') {
      const hour24 = Math.max(0, Math.min(23, Math.round(Number(opts.hour24) || 0)));
      const minute = Math.max(0, Math.min(59, Math.round(Number(opts.minute) || 0)));
      const curP = dateParts(r.clock + tz, tz, tzSetting);
      for (let dOff = 0; dOff <= 21; dOff++) {
        let cand = r.clock + dOff * DAY + ((hour24 * 60 + minute) - (curP.hh * 60 + curP.mm)) * 60 - curP.ss;
        const p1 = dateParts(cand + tz, tz, tzSetting);
        cand += ((hour24 - p1.hh) * 60 + (minute - p1.mm)) * 60 - p1.ss;
        if (cand <= r.clock + 1) continue;
        if (r.end != null && cand > r.end) break;
        await this._ensureReplayHorizon(cand + this.tf.sec);
        const bar = r.all.find((b, idx) => idx >= r.idx && this.utcAt(b.time) + this.tf.sec > cand);
        if (bar && this.utcAt(bar.time) - cand <= Math.max(this.tf.sec, 2 * 3600)) {
          target = cand;
          break;
        }
      }
    }

    if (this.replay !== r || this.destroyed) return false;
    if (target == null) {
      const lastBar = r.all[r.all.length - 1];
      target = this.utcAt(lastBar.time) + this.tf.sec;
    }
    if (r.end != null && target > r.end) target = r.end;
    const delta = target - r.clock;
    if (delta <= 0) return false;
    const ok = this.replayAdvance(delta);
    this._scrollReplayIntoView();
    return ok;
  }

  toggleReplayPlay() { if (this.replay?.playing) this.pauseReplay(); else this.playReplay(); }

  playReplay() {
    const r = this.replay;
    if (!r || r.playing || this.replayPick || !this.feed) return;
    if (r.idx >= r.all.length - 1 && !r.more) { this.hooks.onReplay?.(this, 'end'); return; }
    r.playing = true;
    this.startReplayTimer(r);
    this.syncReplayBar();
  }

  /** One replay tick per 1000 / rate ms: the step (market time per tick) never changes. */
  startReplayTimer(r) {
    clearInterval(r.timer);
    const interval = Math.max(50, Math.round(1000 / (r.rate || 1)));
    r.timer = setInterval(() => { if (!this.replayAdvance(r.step)) this.pauseReplay(); }, interval);
  }

  pauseReplay() {
    const r = this.replay;
    if (!r?.playing) return;
    r.playing = false;
    clearInterval(r.timer);
    r.timer = null;
    this.syncReplayBar();
    this.hooks.onReplay?.(this, 'pause');
  }

  /** One tick of the replay clock: 1s, 10s, 1M … (see REPLAY_STEPS). */
  setReplayStep(step) {
    const value = Number(step);
    if (!(value > 0)) return;
    this.replayStepSec = value;
    const r = this.replay;
    if (r) {
      r.step = value;
      if (value < this.tf.sec) {
        const want = this.microTimeframe(value);
        if (want && r.micro?.tf.id !== want.id) {
          this.closeReplayMicro(r);
          this.loadReplayMicro(r, this.utcAt(r.all[r.idx].time));
        }
        this.updateReplayMicro(r);
      }
    }
    this.hooks.onReplay?.(this, 'step', value);
  }

  /** Speed multiplier for the dock slider: replay ticks per real second (1 = normal). */
  setReplayRate(rate) {
    const value = Math.min(REPLAY_SPEEDS[REPLAY_SPEEDS.length - 1], Math.max(REPLAY_SPEEDS[0], Number(rate) || 1));
    this.replayRate = value;
    const r = this.replay;
    if (r) {
      r.rate = value;
      if (r.playing) this.startReplayTimer(r);
    }
    this.hooks.onReplay?.(this, 'rate', value);
  }

  // Kept for links and scripts written before the step picker.
  setReplaySpeed(speed) { this.setReplayStep(speed); }

  /** What to store with the session so it resumes on the same candle, at the same clock. */
  replayCursor() {
    const r = this.replay;
    if (!r) return null;
    const bar = this.bars[this.bars.length - 1];
    return {
      clock: Math.round(r.clock),
      idx: r.idx,
      barTime: bar?.time ?? null,
      price: bar?.close ?? null,
      tf: this.state.tf,
      symbol: this.state.symbol,
      updatedAt: Date.now(),
    };
  }

  /** The sub-timeframe that fits the replay step (or the finest below the chart for sub-minute steps). */
  microTimeframe(step = this.replay?.step || this.replayStepSec) {
    const subs = ['1D', '4h', '1h', '30m', '15m', '5m', '1m']
      .map((id) => tfById(id))
      .filter((t) => t && t.sec < this.tf.sec && this.tf.sec % t.sec === 0);
    return subs.find((t) => t.sec <= step) || subs[subs.length - 1] || null;
  }

  /**
   * Finer bars for the forming candle: checks downloaded history first, then falls back to the
   * feed's live bars (Yahoo's 7-day 1m, current-month crypto, or non-windowed exchanges).
   */
  async loadReplayMicro(r, from) {
    const effectiveStep = r.step < this.tf.sec ? r.step : 60;
    const micro = this.microTimeframe(effectiveStep);
    if (!micro || !this.feed) return;
    const formBar = r.all?.[r.idx + 1];
    const microFrom = formBar ? this.utcAt(formBar.time) : from;
    if (r._microTarget === microFrom) return;
    r._microTarget = microFrom;
    const feed = createFeed(this.state.symbol, micro);
    const chartFrom = Math.max(0, microFrom + (this.meta.tzOffset || 0));
    try {
      // loadWindow reads downloaded history; a fresh feed hasn't asked for it yet.
      if (!feed.history) feed.history = await historyReady();
      const microCount = Math.min(1500, Math.max(64, Math.ceil(this.tf.sec / micro.sec) + 2));
      const w = feed.loadWindow ? await feed.loadWindow(chartFrom, microCount).catch(() => null) : null;
      let bars = w?.bars || [];
      const more = !!w?.more;
      let initMeta = null;
      const baseShift = !micro.daily && this.tf.daily ? (feed.shift ?? feed.tzOffset ?? 0) : (this.meta.tzOffset || 0);
      if (!feed.loadWindow && (!bars.length || bars[bars.length - 1].time - baseShift + micro.sec <= r.clock)) {
        const init = await feed.loadInitial({ from: chartFrom }).catch(() => null);
        if (init?.bars?.length) {
          initMeta = init.meta;
          bars = mergeReplayBars(bars, init.bars);
        }
      }
      const curStep = r.step < this.tf.sec ? r.step : 60;
      if (this.replay !== r || r._microTarget !== microFrom || this.microTimeframe(curStep)?.id !== micro.id) { feed.close(); return; }
      if (!bars.length) { feed.close(); return; }
      const shift = !micro.daily && this.tf.daily ? (initMeta?.tzOffset ?? feed.shift ?? feed.tzOffset ?? 0) : (this.meta.tzOffset || 0);
      r.micro = { tf: micro, feed, bars, more, shift, fetching: false };
      this.updateReplayMicro(r);
    } catch { feed.close(); } finally {
      if (r._microTarget === microFrom) r._microTarget = null;
    }
  }

  topUpReplayMicro(r) {
    const m = r.micro;
    if (!m || m.fetching || !m.more || !m.feed?.loadWindow) return;
    m.fetching = true;
    const last = m.bars[m.bars.length - 1].time;
    m.feed.loadWindow(last + m.tf.sec)
      .then((w) => {
        if (this.replay !== r || r.micro !== m || !w) return;
        m.bars = m.bars.concat(w.bars.filter((b) => b.time > last));
        m.more = !!w.more && w.bars.length > 0;
      })
      .catch(() => { m.more = false; })
      .finally(() => { m.fetching = false; });
  }

  updateReplayMicro(r) {
    if (!r) return;
    const formIdx = r.idx + 1;
    if (formIdx >= r.all.length) return;
    const form = r.all[formIdx];
    const formStart = this.utcAt(form.time);
    const formEnd = formStart + this.tf.sec;
    if (r.clock <= formStart || r.clock >= formEnd) return;
    const m = r.micro;
    let open, high = -Infinity, low = Infinity, close, volume = 0, any = false;
    if (m?.bars.length) {
      const mShift = m.shift ?? (this.meta.tzOffset || 0);
      if (m.more && m.bars[m.bars.length - 1].time - mShift + m.tf.sec < formEnd) this.topUpReplayMicro(r);
      for (const b of m.bars) {
        const bStart = b.time - mShift;
        if (bStart < formStart) continue;
        if (bStart >= r.clock) break;
        const bEnd = bStart + m.tf.sec;
        const sub = bEnd <= r.clock ? b : formingReplayBar(b, (r.clock - bStart) / m.tf.sec);
        if (!any) open = sub.open;
        high = Math.max(high, sub.high);
        low = Math.min(low, sub.low);
        close = sub.close;
        volume += sub.volume || 0;
        any = true;
      }
    }
    if (!any) {
      const sub = formingReplayBar(form, (r.clock - formStart) / this.tf.sec);
      ({ open, high, low, close, volume } = sub);
    }
    const partial = { ...form, open, high, low, close, volume };
    if (this.bars.length === formIdx) this.bars.push(partial);
    else this.bars[formIdx] = partial;
    this.markDirty(formIdx);
  }

  closeReplayMicro(r) {
    if (!r) return;
    r._microTarget = null;
    if (!r.micro) return;
    try { r.micro.feed.close(); } catch { /* already gone */ }
    r.micro = null;
  }

  /** The controls live in the movable dock (js/replay-dock.js); nothing fixed here. */
  syncReplayBar() {}

  /** Leaves the replay (and its session) and reloads the live chart. */
  stopReplay() {
    this.session = null;
    this.pendingSession = null;
    this.sessionPool = null;
    this.sessionTailTime = null;
    this.sessionStart = null;
    this.sessionEnd = null;
    this.replayEnd = null;
    if (!this.replay) { this.hooks.onReplay?.(this, 'cancel'); return; }
    this.endReplay();
    this.load();
  }

  endReplay(notice) {
    clearInterval(this.replay?.timer);
    this.closeReplayMicro(this.replay);
    this.replay = null;
    this.applyWatermark();
    this.orderflow?.syncContext();
    this.setStatus(this.feedStatus || 'connecting');
    this.hooks.onReplay?.(this, 'stop', notice);
  }

  /** Starts replay on a chart at a specific UTC clock (used when syncing across multiple panes). */
  async startReplayAt(clock, { step } = {}) {
    if (!this.feed || !Number.isFinite(clock) || this.loading) return false;
    if (this.replay) return this.setReplayClock(clock);
    const gen = this.loadGen;
    const tz = this.meta.tzOffset || 0;
    const visibleRange = this.visibleUtcRange();
    let source = (this.sessionPool || this.bars || []).slice();
    const needFrom = Math.min(clock - 300 * this.tf.sec, visibleRange?.from ?? clock);
    if (!source.length || this.utcAt(source[0].time) > needFrom || this.utcAt(source[source.length - 1].time) + this.tf.sec < clock) {
      if (this.feed.loadWindow) {
        const through = Math.max(clock, visibleRange?.to ?? clock);
        const count = Math.max(128, Math.min(5000, Math.ceil((through - needFrom) / this.tf.sec) + 4));
        const w = await this.feed.loadWindow(Math.max(0, needFrom + tz), count).catch(() => null);
        if (gen !== this.loadGen || this.destroyed) return false;
        if (w?.bars?.length) source = mergeReplayBars(w.bars, source);
      } else if (this.feed.canLoadMore && typeof this.feed.loadOlder === 'function') {
        for (let k = 0; k < 16 && this.feed.canLoadMore && (!source.length || this.utcAt(source[0].time) > needFrom); k++) {
          const curFirst = source[0]?.time ?? (clock + tz + this.tf.sec);
          const older = await this.feed.loadOlder(curFirst, { from: needFrom + tz, count: 512 }).catch(() => []);
          if (gen !== this.loadGen || this.destroyed) return false;
          if (!older.length) break;
          source = mergeReplayBars(older, source);
        }
      }
    }
    if (!source.length || this.replay || this.destroyed || gen !== this.loadGen) return false;
    let i = source.length - 1;
    while (i >= 0 && source[i].time - tz + this.tf.sec > clock) i--;
    if (i < 0) return false;
    this.startReplay(i, source, { clock, step });
    if (visibleRange) {
      this._pendingVisibleUtc = visibleRange;
      this.restoreTimeframeRange();
    }
    if (clock > this.utcAt(source[i].time) + this.tf.sec && source[i + 1]) {
      this.setReplayClock(clock);
    }
    return true;
  }

  /** Synchronizes an active replay chart to an exact UTC clock from another chart pane. */
  setReplayClock(clock) {
    const r = this.replay;
    if (!r || !Number.isFinite(clock) || !r.all?.length) return false;
    if (r.more && r.all.length - r.idx < 500) this.topUpReplay();
    const tz = this.meta.tzOffset || 0;
    let targetIdx = r.all.length - 1;
    while (targetIdx >= 0 && r.all[targetIdx].time - tz + this.tf.sec > clock) targetIdx--;
    if (targetIdx < 0) return false;
    if (targetIdx > r.idx) {
      this.revealReplayTo(targetIdx);
    } else if (targetIdx < r.idx) {
      this.closeReplayMicro(r);
      r.idx = targetIdx;
      this.bars = r.all.slice(0, targetIdx + 1);
      this.renderAll(false, true);
    }
    r.clock = clock;
    const form = r.all[r.idx + 1];
    const formStart = form ? this.utcAt(form.time) : null;
    const midCandle = form && clock > formStart && clock < formStart + this.tf.sec;
    if (midCandle) {
      const m = r.micro;
      const mShift = m?.shift ?? tz;
      const hasRange = m?.bars?.length && (m.bars[0].time - mShift <= formStart)
        && (m.bars[m.bars.length - 1].time - mShift + m.tf.sec >= Math.min(clock, formStart + this.tf.sec));
      if (!m || !hasRange) {
        if (r._microTarget !== formStart) {
          this.closeReplayMicro(r);
          this.loadReplayMicro(r, formStart);
        }
      }
      this.updateReplayMicro(r);
    } else if (this.bars.length > r.idx + 1) {
      this.bars.length = r.idx + 1;
      this.markDirty(r.idx);
    }
    this.orderflow?.onReplayStep();
    this.setStatus('replay');
    return true;
  }

  /** New data while replaying (another symbol or timeframe): continue at the same moment. */
  resumeReplayOn(bars) {
    const clock = this.replay.clock;
    const tz = this.meta.tzOffset || 0;
    let i = bars.length - 1;
    while (i >= 0 && bars[i].time - tz + this.tf.sec > clock) i--;
    if (i < 0) throw new Error(t('chart.replay.noCandles', { tf: this.tf.label }));
    this.pauseReplay();
    this.closeReplayMicro(this.replay);
    this.replay.all = bars;
    this.replay.idx = i;
    this.replay.key = this._replayCacheKey();
    const origin = this.replay.startClock ?? clock;
    const start = bars.findLast(b => b.time - tz + this.tf.sec <= origin);
    this.replay.startTime = start?.time ?? bars[i].time;
    if (!start) this.replay.startClock = clock;
    this.bars = bars.slice(0, i + 1);
    const replay = this.replay, gen = this.loadGen;
    queueMicrotask(() => {
      if (this.replay !== replay || this.loadGen !== gen) return;
      this.replay.clock = clock;
      this.setStatus('replay');
      const form = bars[i + 1];
      const midCandle = form && clock > this.utcAt(form.time) && clock < this.utcAt(form.time) + this.tf.sec;
      if (this.replay.step < this.tf.sec || midCandle) {
        this.loadReplayMicro(this.replay, this.utcAt(bars[i].time));
        this.updateReplayMicro(this.replay);
      }
      this.hooks.onReplay?.(this, 'resume');
    });
  }

  // --- paper trading: interactive lines, pills, live money HUD and markers --------
  /**
   * lines: [{ id, kind, price, color, title, style: 'solid'|'dashed', drag, ... }]
   * summary: active open position summary for the on-screen + / - money HUD.
   */
  setPaperLines(lines, summary = null) {
    const next = new Map(lines.map((l) => [l.id, l]));
    for (const [id, x] of this.paperLines) {
      if (next.has(id)) continue;
      if (x.line && this.main) { try { this.main.removePriceLine(x.line); } catch { /* gone */ } }
      this.paperLines.delete(id);
    }
    for (const spec of lines) {
      const x = this.paperLines.get(spec.id);
      if (x) {
        if (this.drag?.id === spec.id) spec.price = x.spec.price;
        x.spec = spec;
      } else {
        this.paperLines.set(spec.id, { spec, line: null });
      }
    }
    this.paperSummary = summary;
    this.applyPaperLines();
    this.renderPaperHud();
    this.renderLiveTradeHud();
  }

  _paperKindVisible(kind) {
    const tr = getChartSettings().trading;
    if (kind === 'pos') return tr.showPositions !== false;
    if (kind === 'sl' || kind === 'tp' || kind === 'prev-sl' || kind === 'prev-tp') return tr.showBrackets !== false;
    return tr.showOrders !== false;
  }

  applyPaperLines() {
    if (!this.main) return;
    for (const [id, x] of this.paperLines) {
      if (this.drag?.id === id) continue; // being dragged
      if (!this._paperKindVisible(x.spec.kind)) {
        if (x.line) { try { this.main.removePriceLine(x.line); } catch {} x.line = null; }
        continue;
      }
      const { price, color } = x.spec;
      const opts = {
        price, color, title: '', lineWidth: 1, axisLabelVisible: true,
        lineStyle: LWC.LineStyle.Dotted,
      };
      if (x.line) x.line.applyOptions(opts);
      else x.line = this.main.createPriceLine(opts);
    }
  }

  setBracketPick(kind) {
    this.bracketPick = this.bracketPick === kind ? null : kind;
    const banner = this.q('.bracket-pick-banner');
    if (banner) {
      banner.hidden = !this.bracketPick;
      if (this.bracketPick) {
        const msg = this.bracketPick === 'sl' ? t('trade.hud.pickSl') : t('trade.hud.pickTp');
        banner.innerHTML = `<span class="bp-dot bp-${esc(this.bracketPick)}"></span><span>${esc(msg)}</span><button type="button" data-bp-cancel>${esc(t('common.cancel'))}</button>`;
      }
    }
    this.chartEl.style.cursor = this.bracketPick ? 'crosshair' : '';
  }

  bindPaperHudEvents() {
    const hud = this.q('.paper-hud');
    const live = this.q('.trade-live-hud');
    const banner = this.q('.bracket-pick-banner');

    banner?.addEventListener('click', (e) => {
      if (e.target.closest('[data-bp-cancel]')) this.setBracketPick(null);
    });

    const onActionClick = (e) => {
      const b = e.target.closest('[data-paper-act]');
      if (!b) return;
      e.stopPropagation();
      this.hooks.onPaperAction?.(this, { kind: b.dataset.paperAct, id: b.dataset.id });
    };

    live?.addEventListener('pointerdown', (e) => e.stopPropagation());
    live?.addEventListener('click', (e) => {
      const br = e.target.closest('[data-paper-bracket]');
      if (br) { e.stopPropagation(); this.setBracketPick(br.dataset.paperBracket); return; }
      onActionClick(e);
    });

    hud?.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const brBtn = e.target.closest('[data-paper-bracket]');
      if (brBtn) {
        e.preventDefault();
        e.stopPropagation();
        this._bracketViaPointer = true;
        this._handleBracketPillDown(brBtn.dataset.paperBracket, e);
        return;
      }
      if (e.target.closest('[data-paper-act]')) {
        e.stopPropagation();
        return;
      }
      const pill = e.target.closest('.paper-pill[data-paper-drag]');
      if (pill) this._trackPaperLineDrag(pill.dataset.paperId, e);
    });
    hud?.addEventListener('click', (e) => {
      const br = e.target.closest('[data-paper-bracket]');
      if (br) {
        e.stopPropagation();
        if (this._bracketViaPointer) { this._bracketViaPointer = false; return; }
        this.setBracketPick(br.dataset.paperBracket);
        return;
      }
      onActionClick(e);
    });
  }

  _handleBracketPillDown(kind, startEvent) {
    const sx = startEvent.clientX, sy = startEvent.clientY;
    let dragging = false;
    let tempLine = null;
    let tempPill = null;
    const prec = this.effectivePrecision();
    const color = kind === 'sl' ? '#FB6B76' : '#34D399';

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (tempLine && this.main) { try { this.main.removePriceLine(tempLine); } catch {} }
      tempPill?.remove();
      this.chartEl.style.touchAction = '';
      this.chart.applyOptions({ handleScroll: true, handleScale: true });
    };

    const onMove = (ev) => {
      if (ev.pointerId !== undefined && ev.pointerId !== startEvent.pointerId) return;
      const dist = Math.hypot(ev.clientX - sx, ev.clientY - sy);
      if (!dragging && dist < 8) return;
      if (!dragging) {
        dragging = true;
        this.chartEl.style.touchAction = 'none';
        this.chart.applyOptions({ handleScroll: false, handleScale: false });
        if (this.main) {
          tempLine = this.main.createPriceLine({ price: this.lastBar?.close || 0, color, lineWidth: 1, lineStyle: LWC.LineStyle.Dotted, axisLabelVisible: true, title: '' });
        }
        tempPill = document.createElement('div');
        tempPill.className = `paper-pill paper-pill-${kind}`;
        this.q('.paper-hud')?.append(tempPill);
      }
      const q = this.paneCoords(ev, true);
      if (!q || !this.main) return;
      const price = this.main.coordinateToPrice(q.y);
      if (!Number.isFinite(price) || price <= 0) return;
      const rounded = Number(price.toFixed(Math.max(prec, 2)));
      tempLine?.applyOptions({ price: rounded });
      const sum = this.paperSummary;
      let moneyTxt = '';
      if (sum && Number.isFinite(sum.avg)) {
        const sign = sum.side === 'buy' ? 1 : -1;
        const lineSpec = this.paperLines.get(`pos:${this.state.symbol}`)?.spec;
        const qAbs = lineSpec?.qty || 0;
        const m = (rounded - sum.avg) * qAbs * sign;
        moneyTxt = ` ${m < 0 ? '-' : '+'}$${Math.abs(m).toFixed(2)}`;
      }
      if (tempPill) {
        tempPill.style.top = `${q.y}px`;
        tempPill.innerHTML = `<span class="pp-grip" aria-hidden="true"><svg viewBox="0 0 6 10" width="6" height="10" fill="currentColor"><circle cx="1.5" cy="1.5" r="1"/><circle cx="4.5" cy="1.5" r="1"/><circle cx="1.5" cy="5" r="1"/><circle cx="4.5" cy="5" r="1"/><circle cx="1.5" cy="8.5" r="1"/><circle cx="4.5" cy="8.5" r="1"/></svg></span><span class="pp-tag">${kind.toUpperCase()}</span><span class="pp-val">${esc(this.formatPrice(rounded))}${esc(moneyTxt)}</span>`;
      }
    };

    const onUp = (ev) => {
      if (ev && ev.pointerId !== undefined && ev.pointerId !== startEvent.pointerId) return;
      const q = dragging ? this.paneCoords(ev, true) : null;
      const price = q && this.main ? this.main.coordinateToPrice(q.y) : null;
      cleanup();
      setTimeout(() => { this._bracketViaPointer = false; }, 0);
      if (!dragging) {
        this.setBracketPick(kind);
      } else if (Number.isFinite(price) && price > 0) {
        this.setBracketPick(null);
        this.hooks.onPaperAction?.(this, { kind: `set-${kind}`, price });
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  renderPaperHud() {
    const hud = this.q('.paper-hud');
    if (!hud) return;
    if (!this.paperLines.size) {
      hud.hidden = true;
      hud.innerHTML = '';
      return;
    }
    hud.hidden = false;
    const rows = [];
    const gripSvg = '<svg viewBox="0 0 6 10" width="6" height="10" fill="currentColor"><circle cx="1.5" cy="1.5" r="1"/><circle cx="4.5" cy="1.5" r="1"/><circle cx="1.5" cy="5" r="1"/><circle cx="4.5" cy="5" r="1"/><circle cx="1.5" cy="8.5" r="1"/><circle cx="4.5" cy="8.5" r="1"/></svg>';
    for (const [id, x] of this.paperLines) {
      const s = x.spec;
      if (!this._paperKindVisible(s.kind)) continue;
      if (s.kind === 'pos') {
        const upDown = s.pnl > 0 ? 'up' : s.pnl < 0 ? 'down' : '';
        rows.push(`
          <div class="paper-pill paper-pill-pos ${s.side === 'buy' ? 'is-long' : 'is-short'}" data-paper-id="${esc(id)}">
            <span class="pp-side">${s.side === 'buy' ? 'LONG' : 'SHORT'} ${esc(s.qtyText || '')}</span>
            <span class="pp-pnl ${upDown}">${esc(s.pnlText || '$0.00')}</span>
            ${!s.hasTp ? `<button type="button" class="pp-br pp-br-tp" data-paper-bracket="tp" title="${esc(t('trade.hud.setTpTip'))}">TP</button>` : ''}
            ${!s.hasSl ? `<button type="button" class="pp-br pp-br-sl" data-paper-bracket="sl" title="${esc(t('trade.hud.setSlTip'))}">SL</button>` : ''}
            <button type="button" class="pp-x" data-paper-act="close" title="${esc(t('trade.hud.closePos'))}" aria-label="${esc(t('trade.closePos'))}">×</button>
          </div>`);
      } else if (s.kind === 'sl' || s.kind === 'tp' || s.kind === 'prev-sl' || s.kind === 'prev-tp') {
        const isSl = s.kind === 'sl' || s.kind === 'prev-sl';
        const isPrev = s.kind.startsWith('prev-');
        const label = isSl ? 'SL' : 'TP';
        const clrAct = isPrev ? `clear-prev-${isSl ? 'sl' : 'tp'}` : `clear-${isSl ? 'sl' : 'tp'}`;
        const clrTip = isSl ? t('trade.hud.clearSl') : t('trade.hud.clearTp');
        const rr = !isSl && s.rrText ? ` · ${s.rrText}` : '';
        rows.push(`
          <div class="paper-pill paper-pill-${isSl ? 'sl' : 'tp'}${isPrev ? ' is-preview' : ''}" data-paper-id="${esc(id)}" data-paper-drag="1">
            <span class="pp-grip" aria-hidden="true">${gripSvg}</span>
            <span class="pp-tag">${label}</span>
            <span class="pp-val">${esc(s.pnlText || '')}${esc(rr)}</span>
            <span class="pp-px">${esc(s.pxText || '')}</span>
            <button type="button" class="pp-x" data-paper-act="${clrAct}" title="${esc(clrTip)}" aria-label="${esc(clrTip)}">×</button>
          </div>`);
      } else {
        const isPrev = s.kind === 'prev-entry';
        rows.push(`
          <div class="paper-pill paper-pill-ord${isPrev ? ' is-preview' : ''}" data-paper-id="${esc(id)}" data-paper-drag="1">
            <span class="pp-grip" aria-hidden="true">${gripSvg}</span>
            <span class="pp-tag">${esc(s.title || s.pxText || '')}</span>
            ${isPrev ? '' : `<button type="button" class="pp-x" data-paper-act="cancel" data-id="${esc(s.ordId || '')}" title="${esc(t('trade.cancelOrder'))}" aria-label="${esc(t('trade.cancelOrder'))}">×</button>`}
          </div>`);
      }
    }
    hud.innerHTML = rows.join('');
    if (!rows.length) hud.hidden = true;
    this.positionPaperHud();
  }

  renderLiveTradeHud() {
    const el = this.q('.trade-live-hud');
    if (!el) return;
    const sum = this.paperSummary;
    if (!sum || getChartSettings().trading.showLiveHud === false) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    const dirCls = sum.pnl > 0 ? 'up' : sum.pnl < 0 ? 'down' : '';
    const sideLabel = sum.side === 'buy' ? t('common.long').toUpperCase() : t('common.short').toUpperCase();
    el.hidden = false;
    el.innerHTML = `
      <span class="tlh-side ${sum.side === 'buy' ? 'buy' : 'sell'}">${esc(sideLabel)} ${esc(sum.qtyText)}</span>
      <span class="tlh-pnl ${dirCls}"><b>${esc(sum.pnlText)}</b>${sum.pctText ? ` <small>${esc(sum.pctText)}</small>` : ''}</span>
      <button type="button" class="tlh-btn tlh-tp${sum.tp != null ? ' set' : ''}" data-paper-bracket="tp" title="${esc(t('trade.hud.setTpTip'))}">
        ${sum.tp != null ? `<span class="tlh-k">TP</span><span>${esc(sum.tpMoney || '')}</span>` : `<span class="tlh-k">+ TP</span>`}
      </button>
      <button type="button" class="tlh-btn tlh-sl${sum.sl != null ? ' set' : ''}" data-paper-bracket="sl" title="${esc(t('trade.hud.setSlTip'))}">
        ${sum.sl != null ? `<span class="tlh-k">SL</span><span>${esc(sum.slMoney || '')}</span>` : `<span class="tlh-k">+ SL</span>`}
      </button>
      <button type="button" class="tlh-close" data-paper-act="close" title="${esc(t('trade.hud.closePos'))}" aria-label="${esc(t('trade.closePos'))}">×</button>`;
  }

  updatePaperDragHud(id) {
    const x = this.paperLines.get(id);
    if (!x) return;
    const s = x.spec;
    const pill = this.q(`.paper-hud .paper-pill[data-paper-id="${CSS.escape(id)}"]`);
    if (pill) {
      const val = pill.querySelector('.pp-val');
      const px = pill.querySelector('.pp-px');
      const rr = s.kind === 'tp' && s.rrText ? ` · ${s.rrText}` : '';
      if (val) val.textContent = `${s.pnlText || ''}${rr}`;
      if (px) px.textContent = `@ ${s.pxText || ''}`;
    }
    const live = this.q('.trade-live-hud');
    if (live && !live.hidden && (s.kind === 'sl' || s.kind === 'tp')) {
      const btn = live.querySelector(s.kind === 'sl' ? '.tlh-sl' : '.tlh-tp');
      if (btn) btn.innerHTML = `<span class="tlh-k">${s.kind.toUpperCase()}</span><span>${esc(s.pnlText || '')}</span>`;
    }
  }

  positionPaperHud() {
    if (!this.paperLines?.size) return;
    const hud = this.q('.paper-hud');
    if (!hud || hud.hidden || !this.main) return;
    const h = this.chartEl.clientHeight;
    for (const pill of hud.querySelectorAll('.paper-pill[data-paper-id]')) {
      const x = this.paperLines.get(pill.dataset.paperId);
      if (!x) continue;
      const y = this.main.priceToCoordinate(x.spec.price);
      if (y == null || y < 14 || y > h - 34) {
        pill.hidden = true;
      } else {
        pill.hidden = false;
        pill.style.top = `${y}px`;
      }
    }
  }

  /** Live MT5 open positions to mark on this chart (only the ones matching its symbol). */
  setLivePositions(list) {
    this.livePositions = Array.isArray(list) ? list : [];
    this.applyLiveLines();
  }

  applyLiveLines() {
    if (!this.main) return;
    const symbol = marketKey(this.state.symbol);
    const specs = [];
    if (getChartSettings().trading.showMt5Lines !== false) {
      for (const p of this.livePositions) {
        const price = Number(p?.openPrice);
        if (!p?.side || !(price > 0) || marketKey(p.symbol) !== symbol) continue;
        const volume = Number(p.volume);
        specs.push({
          id: `mt5-${specs.length}`,
          price,
          color: p.side === 'buy' ? '#2E7DD7' : '#EC5246',
          title: `${p.side.toUpperCase()} ${Number.isFinite(volume) ? volume : ''} @ ${this.formatPrice(price)}`,
        });
      }
    }
    const ids = new Set(specs.map((s) => s.id));
    for (const [id, x] of this.liveLines) {
      if (ids.has(id)) continue;
      if (x.line && this.main) { try { this.main.removePriceLine(x.line); } catch { /* gone */ } }
      this.liveLines.delete(id);
    }
    for (const spec of specs) {
      const x = this.liveLines.get(spec.id);
      const opts = {
        price: spec.price, color: spec.color, title: spec.title, lineWidth: 1, axisLabelVisible: true,
        lineStyle: LWC.LineStyle.Dashed,
      };
      if (x) x.line.applyOptions(opts);
      else this.liveLines.set(spec.id, { spec, line: this.main.createPriceLine(opts) });
    }
  }

  /** The draggable paper line within `tol` pixels of y, if any. */
  paperHit(y, tol = 10) {
    if (!this.main || !this.paperLines.size) return null;
    let best = null;
    for (const [id, x] of this.paperLines) {
      if (!x.spec.drag || !x.line) continue;
      const c = this.main.priceToCoordinate(x.spec.price);
      if (c == null) continue;
      const d = Math.abs(c - y);
      if (d <= tol && (!best || d < best.d)) best = { id, d };
    }
    return best?.id || null;
  }

  _trackPaperLineDrag(id, e) {
    const x = this.paperLines.get(id);
    if (!x || !this.main) return false;
    e.preventDefault();
    e.stopPropagation();
    const origPrice = x.spec.price;
    this.drag = { id, price: origPrice };
    try { this.chartEl.setPointerCapture(e.pointerId); } catch {}
    this.chartEl.style.touchAction = 'none';
    this.chart.applyOptions({ handleScroll: false, handleScale: false });
    const prec = this.effectivePrecision();
    const move = (ev) => {
      if (ev.pointerId !== undefined && ev.pointerId !== e.pointerId) return;
      const q = this.paneCoords(ev, true);
      if (!q) return;
      const price = this.main.coordinateToPrice(q.y);
      if (!Number.isFinite(price) || price <= 0) return;
      const rounded = Number(price.toFixed(Math.max(prec, 2)));
      this.drag.price = rounded;
      x.spec.price = rounded;
      x.line?.applyOptions({ price: rounded });
      this.dragged = true;
      this.hooks.onPaperDragPreview?.(this, id, rounded);
      this.positionPaperHud();
    };
    const up = (ev) => {
      if (ev && ev.pointerId !== undefined && ev.pointerId !== e.pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      try { this.chartEl.releasePointerCapture(e.pointerId); } catch {}
      this.chartEl.style.touchAction = '';
      this.chart.applyOptions({ handleScroll: true, handleScale: true });
      const { price } = this.drag;
      this.drag = null;
      this.chartEl.style.cursor = '';
      if (price !== origPrice) this.hooks.onPaperDrag?.(this, id, price);
      else this.applyPaperLines();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return true;
  }

  beginPaperDrag(p, e) {
    const tol = e?.pointerType === 'touch' ? 18 : 10;
    const id = this.paperHit(p.y, tol);
    if (!id) return false;
    return this._trackPaperLineDrag(id, e);
  }

  /** fills: [{ side, price, time (UTC seconds), reason }] for this chart's symbol: arrows on the candles. */
  setPaperFills(fills) {
    this.paperFills = fills;
    this.applyPaperMarkers();
  }

  applyPaperMarkers() {
    if (!this.main) return;
    if (getChartSettings().trading.showExecutions === false) {
      this.paperMarkers?.setMarkers([]);
      return;
    }
    if (!this.paperFills.length && !this.paperMarkers) return;
    if (!this.paperMarkers) this.paperMarkers = LWC.createSeriesMarkers(this.main, []);
    const tz = this.meta.tzOffset || 0;
    const markers = [];
    for (const f of this.paperFills) {
      if (f.time == null) continue;
      const i = this.indexAtOrBefore(f.time + tz);
      if (i < 0) continue;
      const buy = f.side === 'buy';
      markers.push({
        time: this.bars[i].time, position: buy ? 'belowBar' : 'aboveBar', shape: buy ? 'arrowUp' : 'arrowDown',
        color: buy ? '#4FA3F7' : '#EC5246', text: t(buy ? 'chart.fillBuy' : 'chart.fillSell', { qty: +f.qty.toPrecision(6) }),
      });
    }
    markers.sort((a, b) => a.time - b.time);
    this.paperMarkers.setMarkers(markers);
  }

  // --- legend ------------------------------------------------------------------
  toggleIndicatorLegend() {
    if (!this.state.indicators.length) return;
    this.state.indicatorLegendCollapsed = !this.state.indicatorLegendCollapsed;
    this.updateIndicatorLegend();
    this.hooks.onChange?.(this);
  }

  /** Only the labels collapse: series, indicator visibility and calculations stay untouched. */
  updateIndicatorLegend() {
    const collapsed = this.state.indicatorLegendCollapsed;
    const button = this.q('.lg-toggle');
    const count = this.state.indicators.filter((i) => !this.offChartIds?.has(i.id)).length; // strategies not on the chart don't count
    this.el.classList.toggle('indicators-collapsed', collapsed);
    button.hidden = count === 0;
    button.setAttribute('aria-expanded', String(!collapsed));
    button.title = t(collapsed ? 'chart.legendExpand' : 'chart.legendCollapse', { n: count });
    button.setAttribute('aria-label', button.title);
    button.querySelector('span').hidden = !collapsed;
    button.querySelector('span').textContent = String(count);
  }

  updateTitle() {
    const m = this.meta;
    const ticker = this.ticker;
    const st = getChartSettings().statusLine;
    const logo = this.q('.lg-logo');
    if (logo) {
      logo.hidden = !st.logo;
      logo.textContent = ticker.slice(0, 2).toUpperCase();
    }
    const nameEl = this.q('.lg-name');
    const named = m.name && m.name !== ticker && this.feed;
    if (!st.title) {
      nameEl.hidden = true;
    } else {
      nameEl.hidden = false;
      if (st.titleMode === 'ticker') nameEl.textContent = ticker;
      else if (st.titleMode === 'description') nameEl.textContent = named ? m.name : ticker;
      else nameEl.textContent = named ? `${ticker} · ${m.name}` : ticker;
    }
    const statusEl = this.q('.lg-mkt-status');
    if (statusEl) {
      statusEl.hidden = !st.openMarketStatus;
      statusEl.dataset.state = this.status || 'connecting';
      statusEl.textContent = this.replay ? 'Replay' : this.status === 'live' ? 'Open' : this.status === 'error' ? 'Error' : 'Delayed';
    }
    this.q('.lg-meta').textContent = `${this.tf.label} · ${(this.feed && m.exchange) || sourceName(this.state.symbol)}`;
    this.updateCurrencyBadge();
  }

  entryLabel(entry) {
    if (entry.def?.inputsInLegend === false) return entry.def.short || entry.def.name;
    const showInputs = getChartSettings().statusLine.indInputs;
    if (entry.def) return showInputs ? indicatorLabel(entry.def, entry.inst) : entry.def.name;
    return entry.name || scriptStore.get(entry.inst.scriptId)?.name || t('chart.script');
  }

  buildLegend() {
    const cs = getChartSettings();
    const st = cs.statusLine;
    const overlayBox = this.q('.lg-ind');
    const paneBox = this.q('.pane-legends');
    overlayBox.innerHTML = '';
    paneBox.innerHTML = '';
    overlayBox.hidden = !st.indTitles && !st.indValues;
    this.el.classList.toggle('lg-hide-ind-titles', !st.indTitles);
    this.el.classList.toggle('lg-hide-ind-vals', !st.indValues);
    const bsBox = this.q('.lg-buy-sell');
    if (bsBox) bsBox.hidden = !(st.buySellButtons || cs.trading.buySellButtons);
    for (const e of this.compareEntries.values()) {
      const row = document.createElement('div');
      row.className = 'lg-row';
      row.dataset.cmp = e.c.symbol;
      const dotColor = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\))$/i.test(String(e.c.color || '').trim()) ? e.c.color : '#4FA3F7';
      row.innerHTML = `<i class="lg-dot" style="background:${dotColor}"></i><span class="lg-name">${esc(displayTicker(e.c.symbol))}</span>
        <span class="lg-vals">${e.error ? `<span class="lg-err">${esc(e.error)}</span>` : ''}</span>
        <span class="lg-actions"><button data-act="rm-cmp" title="${t('common.remove')}" aria-label="${t('common.remove')}">${ICON_X}</button></span>`;
      overlayBox.append(row);
      e.row = row;
    }
    for (const entry of this.live.values()) {
      if (entry.offChart) { entry.row = null; entry.paneLegend = null; continue; } // a strategy not on the chart (activeStrategy)
      const row = document.createElement('div');
      const hidden = isHidden(entry.inst);
      row.className = hidden ? 'lg-row off' : 'lg-row';
      row.dataset.id = entry.inst.id;
      row.innerHTML = `<span class="lg-name">${esc(this.entryLabel(entry))}</span>
        <span class="lg-vals">${entry.error ? `<span class="lg-err">⚠ ${esc(entry.error)}</span>` : ''}</span>
        <span class="lg-actions">
          <button data-act="eye" title="${t(hidden ? 'chart.indShow' : 'chart.indHide')}" aria-label="${t(hidden ? 'chart.indShow' : 'chart.indHide')}" aria-pressed="${!hidden}">${hidden ? ICON_EYE_OFF : ICON_EYE}</button>
          ${entry.script ? `<button data-act="code" title="${t('chart.editScript')}" aria-label="${t('chart.editScript')}">${ICON_CODE}</button>` : ''}
          <button data-act="settings" title="${t('common.settings')}" aria-label="${t('common.settings')}">${ICON_GEAR}</button>
          <button data-act="remove" title="${t('common.remove')}" aria-label="${t('common.remove')}">${ICON_X}</button>
        </span>`;
      entry.row = row;
      entry.paneLegend = null;
      if (!entry.def || entry.def.overlay || !entry.series.length) {
        overlayBox.append(row);
      } else {
        const wrap = document.createElement('div');
        wrap.className = 'pane-legend';
        wrap.append(row);
        paneBox.append(wrap);
        entry.paneLegend = wrap;
      }
    }
    this.updateIndicatorLegend();
    // One eye for all of them (issue #19), once there are two or more: hides all while any is shown.
    const all = this.q('.lg-all');
    const entries = [...this.live.values()].filter((e) => !e.offChart);
    const anyShown = entries.some((e) => !isHidden(e.inst));
    all.hidden = entries.length < 2;
    all.innerHTML = anyShown ? ICON_EYE : ICON_EYE_OFF;
    all.title = t(anyShown ? 'chart.indHideAll' : 'chart.indShowAll');
    all.setAttribute('aria-label', all.title);
    all.setAttribute('aria-pressed', String(anyShown));
    this.updateLegend(this.lastCrosshair);
    requestAnimationFrame(() => this.positionPaneLegends());
  }

  positionPaneLegends() {
    if (this.destroyed) return;
    const top0 = this.chartEl.getBoundingClientRect().top;
    for (const entry of this.live.values()) {
      if (!entry.paneLegend) continue;
      let paneEl = null;
      try { paneEl = entry.series[0].api.getPane().getHTMLElement(); } catch { /* being removed */ }
      if (paneEl) entry.paneLegend.style.top = `${paneEl.getBoundingClientRect().top - top0 + 4}px`;
    }
  }

  updateLegend(param) {
    this.lastCrosshair = param;
    const cs = getChartSettings();
    const st = cs.statusLine;
    const ohlc = this.q('.lg-ohlc');
    const bars = this.bars;
    const bsBox = this.q('.lg-buy-sell');
    if (bsBox) {
      const showBs = !!(st.buySellButtons || cs.trading.buySellButtons) && bars.length > 0;
      bsBox.hidden = !showBs;
      if (showBs) {
        const last = bars[bars.length - 1].close;
        const bid = Number.isFinite(this.lastQuote?.bid) ? this.lastQuote.bid : last;
        const ask = Number.isFinite(this.lastQuote?.ask) ? this.lastQuote.ask : last;
        const sellBtn = bsBox.querySelector('[data-bs="sell"]');
        const buyBtn = bsBox.querySelector('[data-bs="buy"]');
        if (sellBtn) sellBtn.innerHTML = `<b>${esc(this.formatPrice(bid))}</b><small>SELL</small>`;
        if (buyBtn) buyBtn.innerHTML = `<b>${esc(this.formatPrice(ask))}</b><small>BUY</small>`;
      }
    }
    if (!bars.length) { ohlc.innerHTML = ''; return; }
    let i = bars.length - 1;
    if (param?.time != null) {
      const k = this.indexOfTime(param.time);
      if (k >= 0) i = k;
    }
    const b = bars[i];
    const prev = bars[i - 1];
    const cls = b.close >= b.open ? 'up' : 'down';
    const chg = prev ? b.close - prev.close : 0;
    const pct = prev ? (chg / prev.close) * 100 : 0;
    const sign = chg >= 0 ? '+' : '';
    const f = (v) => this.formatPrice(v);
    const parts = [];
    if (st.ohlc) {
      parts.push(`<span>O<b class="${cls}">${f(b.open)}</b></span>`,
        `<span>H<b class="${cls}">${f(b.high)}</b></span>`,
        `<span>L<b class="${cls}">${f(b.low)}</b></span>`,
        `<span>C<b class="${cls}">${f(b.close)}</b></span>`);
    }
    if (st.barChange) {
      parts.push(`<b class="${chg >= 0 ? 'up' : 'down'}">${sign}${f(chg)} (${sign}${fixed(pct, 2)}%)</b>`);
    }
    if (st.volume && Number.isFinite(b.volume)) {
      parts.push(`<span class="lg-vol">Vol <b>${formatVolume(b.volume)}</b></span>`);
    }
    if (st.lastDayChange) {
      const lastDay = Math.floor(b.time / DAY);
      let prevDayClose = null;
      for (let j = i - 1; j >= 0; j--) {
        if (Math.floor(bars[j].time / DAY) < lastDay) { prevDayClose = bars[j].close; break; }
      }
      if (prevDayClose) {
        const dp = ((b.close - prevDayClose) / prevDayClose) * 100;
        parts.push(`<span class="lg-daychg">1D <b class="${dp >= 0 ? 'up' : 'down'}">${dp >= 0 ? '+' : ''}${fixed(dp, 2)}%</b></span>`);
      }
    }
    if (this.ext) {
      const ref = bars[bars.length - 1].close; // last regular-session close
      const d = ((this.ext.price - ref) / ref) * 100;
      const name = t(`chart.ext.${this.ext.label.toLowerCase()}`); // Pre-market, After hours, Overnight
      parts.push(`<span class="lg-ext">${name}<b>${f(this.ext.price)}</b>
        <b class="${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '+' : ''}${fixed(d, 2)}%</b></span>`);
    }
    ohlc.innerHTML = parts.join('');
    ohlc.hidden = parts.length === 0;

    for (const entry of this.live.values()) {
      if (!entry.row || (!entry.out && !entry.def?.sessionOverlay) || entry.error) continue;
      if (isHidden(entry.inst)) { entry.row.querySelector('.lg-vals').innerHTML = ''; continue; }
      const k = entry.def?.sessionOverlay ? i : Math.min(i, (entry.outLen ?? bars.length) - 1);
      let html = '';
      if (entry.def?.sessionOverlay) {
        const boxes = entry.fillPrims?.[0]?.prim?._boxes || [];
        const active = boxes.filter((b) => k >= b.startIdx && k <= b.endIdx);
        html = active.map((b) => `<b style="color:${esc(b.color)}">${esc(b.label)}</b>`).join(' ');
      } else if (entry.def?.smc) {
        const data = entry.out?.smc;
        let ev = null;
        for (const e of data?.structure || []) if (e.to <= k) ev = e;
        if (ev) html = `<b style="color:${ev.dir > 0 ? '#089981' : '#F23645'}">${ev.kind} ${ev.dir > 0 ? '▲' : '▼'}</b>`;
      } else {
        html = entry.series.map(({ plot }) => {
          const v = entry.out[plot.key]?.[k];
          if (plot.optional && !Number.isFinite(v)) return '';
          let color = plot.colorFn && Number.isFinite(v) ? plot.colorFn(k, entry.out, bars, plot.key)
            : plot.colorsArr?.[k] || plotColor(entry.inst, plot);
          color = color.replace(/,\s*[\d.]+\)$/, ', 1)'); // legend text is always opaque
          return `<b style="color:${color}">${this.formatIndicator(entry.def, v)}</b>`;
        }).join('');
      }
      // A strategy's numbers: on the chart's bars, or of the date-range test the tester shows (with its dates).
      const rg = entry.report ? this.rangeShown(entry) : null;
      const s = (rg ? rg.report : entry.report)?.summary;
      if (s) {
        const pct = s.netProfitPct;
        const day = (sec) => new Date(sec * 1000).toISOString().slice(0, 10);
        const span = rg ? ` · ${esc(t('st.range.span', { from: day(rg.start), to: day(rg.end) }))}` : '';
        html += `<span class="lg-strat">${t('chart.stratTrades', { n: s.trades })} · <b class="${pct >= 0 ? 'up' : 'down'}">${pct >= 0 ? '+' : ''}${fixed(pct, 2)}%</b>${span}</span>`;
      }
      entry.row.querySelector('.lg-vals').innerHTML = html;
    }
    for (const e of this.compareEntries.values()) {
      if (!e.row || e.error) continue;
      const v = e.series.data?.()[i]?.value;
      e.row.querySelector('.lg-vals').innerHTML = Number.isFinite(v) ? `<b style="color:${e.c.color}">${formatNumber(v, v < 10 ? 4 : 2)}</b>` : '';
    }
  }

  // --- indicator settings ----------------------------------------------------------
  /** The settings panel's body (title, fields, actions); re-rendered when conditional fields flip. */
  settingsBody(entry) {
    const { inst, def } = entry;
    const colorPlots = def.plots.filter((p) => p.editable !== false && !p.colorFn && !p.colorsArr);
    return `
      <div class="pop-title" id="study-settings-title">${esc(def.name)}</div>
      ${renderSettingsInputs(def.params, inst.params, { optionLabel, normalizeColorInput })}
      ${colorPlots.map((p) => `
        <label class="pop-field"><span>${t('chart.plotColor', { title: esc(p.title) })}</span>
          <input type="color" data-color="${esc(p.key)}" aria-label="${esc(t('chart.plotColor', { title: p.title }))}" title="${esc(t('chart.plotColor', { title: p.title }))}" value="${normalizeColorInput(plotColor(inst, p)) || '#4FA3F7'}">
        </label>`).join('')}
      ${!def.params.length && !colorPlots.length ? `<p class="pop-note">${t('chart.noSettings')}</p>` : ''}
      <div class="pop-actions">
        <button class="btn-ghost" data-act="defaults">${t('chart.defaults')}</button>
        <button class="btn-primary" data-act="close">${t('common.done')}</button>
      </div>`;
  }

  openSettings(id, anchor) {
    initSettings();
    const entry = this.live.get(id);
    if (!entry?.def) return;
    const { inst, def } = entry;
    const el = settings.el;
    el.classList.toggle('script-settings-grouped', settingsLayout(def.params).grouped);
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-labelledby', 'study-settings-title');
    // The reusable renderer escapes script metadata and keeps the existing data-param edit path.
    closeSettingsSelects();
    el.innerHTML = this.settingsBody(entry);
    bindSettingsSelects(); // custom dropdowns (delegated; idempotent)
    el.hidden = false;
    settings.view = this;
    settings.id = id;
    settings.anchor = anchor;
    settings.pos = null;
    settings.drag = null;
    positionSettingsPanel(el, anchor, { width: window.innerWidth, height: window.innerHeight });
    el.querySelector('input:not([type="hidden"]), select, textarea, button')?.focus({ preventScroll: true });
  }

  onSettingsInput(id, t) {
    const entry = this.live.get(id);
    if (!entry?.def) return;
    if (t.dataset.param) {
      const spec = entry.def.params.find((p) => p.key === t.dataset.param);
      if (!spec) return;
      const v = readSettingsInput(spec, t, { normalizeColorInput, textLimit: LIMITS.text });
      t.setAttribute('aria-invalid', String(v === undefined));
      const current = Object.hasOwn(entry.inst.params, spec.key) ? entry.inst.params[spec.key] : undefined;
      if (v === undefined || v === (current ?? spec.def)) return;
      // Conditional fields (`when`): note what is shown now, so an edit that flips visibility
      // (e.g. Session → Custom) re-renders the panel, while typing in a shown field does not
      // (the caret would be lost).
      const shownBefore = entry.def.params.some((p) => p.when) ? visibleParams(entry.def.params, entry.inst.params).map((p) => p.key).join(',') : null;
      entry.inst.params[spec.key] = v;
      if (this.bars.length) this.computeAndSet(entry);
      const name = entry.row?.querySelector('.lg-name');
      if (name) name.textContent = this.entryLabel(entry);
      if (shownBefore !== null && visibleParams(entry.def.params, entry.inst.params).map((p) => p.key).join(',') !== shownBefore) {
        const el = settings.el, scrollTop = el.scrollTop;
        closeSettingsSelects();
        el.innerHTML = this.settingsBody(entry);
        el.scrollTop = scrollTop;
        if (settings.pos) { // a dragged panel stays where the user put it, clamped to the window
          const x = Math.max(8, Math.min(settings.pos.left, window.innerWidth - el.offsetWidth - 12));
          const y = Math.max(8, Math.min(settings.pos.top, window.innerHeight - el.offsetHeight - 12));
          el.style.left = `${x}px`;
          el.style.top = `${y}px`;
        } else if (settings.anchor) positionSettingsPanel(el, settings.anchor, { width: window.innerWidth, height: window.innerHeight });
        // Refocus the edited control (the swapped DOM dropped it): the dropdown button for
        // selects, else the control carrying this data-param, restoring the caret for text.
        const wrap = [...el.querySelectorAll('.ss-dropdown')].find((w) => w.dataset.select === spec.key);
        const ctl = wrap?.querySelector('.ss-select-btn') ?? [...el.querySelectorAll('[data-param]')].find((n) => n.dataset.param === spec.key);
        if (ctl) {
          ctl.focus({ preventScroll: true });
          if ((spec.type === 'text' || spec.type === 'textarea') && typeof ctl.value === 'string') {
            try { ctl.setSelectionRange(ctl.value.length, ctl.value.length); } catch { /* no caret API */ }
          }
        }
      }
    } else if (t.dataset.color) {
      const plot = entry.def.plots.find((p) => p.key === t.dataset.color && p.editable !== false && !p.colorFn && !p.colorsArr);
      const color = normalizeColorInput(t.value);
      if (!plot || !color || color === entry.inst.colors?.[plot.key]) return;
      entry.inst.colors = { ...entry.inst.colors, [plot.key]: color };
      entry.series.find((x) => x.plot.key === plot.key)?.api.applyOptions({ color });
    } else return;
    this.updateLegend(this.lastCrosshair);
    this.hooks.onChange?.(this);
  }

  resetIndicator(id) {
    const entry = this.live.get(id);
    if (!entry) return;
    entry.inst.params = entry.script ? {} : defaultParams(entry.inst.type);
    entry.inst.colors = {};
    closeSettings();
    this.rebuildSeries();
    this.hooks.onChange?.(this);
  }
}
