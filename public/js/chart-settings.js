// Chart Settings store, defaults, presets/templates and formatters for Symbol, Status line,
// Scales and lines, Canvas, Trading, Alerts and Events tabs.

import { store } from './util.js';
import { palette, currentMode } from './theme.js';

const KEY = 'chartSettings';
const TPL_KEY = 'chartSettingsTemplates';

export const SYSTEM_TZ = (() => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
})();

export const TIMEZONES = [
  { id: 'exchange', label: 'Exchange (Default)' },
  { id: 'local', label: `Local (${SYSTEM_TZ})` },
  { id: 'UTC', label: '(UTC) Coordinated Universal Time' },
  { id: 'America/New_York', label: '(UTC-5) New York' },
  { id: 'America/Chicago', label: '(UTC-6) Chicago' },
  { id: 'Europe/London', label: '(UTC+0) London' },
  { id: 'Europe/Frankfurt', label: '(UTC+1) Frankfurt' },
  { id: 'Asia/Dubai', label: '(UTC+4) Dubai' },
  { id: 'Asia/Kolkata', label: '(UTC+5:30) Kolkata' },
  { id: 'Asia/Singapore', label: '(UTC+8) Singapore' },
  { id: 'Asia/Shanghai', label: '(UTC+8) Shanghai' },
  { id: 'Asia/Tokyo', label: '(UTC+9) Tokyo' },
  { id: 'Australia/Sydney', label: '(UTC+10) Sydney' },
];

export const DEFAULT_CHART_SETTINGS = Object.freeze({
  symbol: {
    colorBasedOnPrevClose: false,
    bodyVisible: true,
    upColor: null,
    downColor: null,
    borderVisible: false,
    borderUpColor: null,
    borderDownColor: null,
    wickVisible: true,
    wickUpColor: null,
    wickDownColor: null,
    precision: 'default',
    timezone: 'exchange',
  },
  statusLine: {
    logo: false,
    title: true,
    titleMode: 'both', // 'description' | 'ticker' | 'both'
    openMarketStatus: true,
    ohlc: true,
    barChange: true,
    volume: false,
    lastDayChange: false,
    buySellButtons: false,
    indTitles: true,
    indInputs: false,
    indValues: true,
    indBackground: true,
    indBackgroundOpacity: 50,
  },
  scalesAndLines: {
    currencyUnit: 'always', // 'always' | 'hover' | 'hidden'
    scaleModes: 'tap', // 'tap' | 'always' | 'hidden'
    lockRatio: false,
    priceToBarRatio: '',
    scalesPlacement: 'auto', // 'auto' | 'right' | 'left'
    noOverlappingLabels: true,
    plusButton: true,
    countdown: true,
    symbolLabel: 'valueLine', // 'valueLine' | 'value' | 'hidden'
    symbolColor: null,
    symbolSubMode: 'scale', // 'scale' | 'value'
    prevDayClose: 'hidden', // 'hidden' | 'valueLine' | 'line'
    prevDayCloseColor: '#64748B',
    indLabels: 'value', // 'value' | 'nameValue' | 'hidden'
    highLow: 'hidden', // 'hidden' | 'valueLine' | 'line'
    highLowColor: '#38BDF8',
    bidAsk: 'hidden', // 'hidden' | 'visible'
    bidColor: '#3B82F6',
    askColor: '#F43F5E',
    dayOfWeek: true,
    dateFormat: "dd MMM 'yy", // "dd MMM 'yy" | 'yyyy-MM-dd' | 'dd/MM/yyyy' | 'MM/dd/yyyy'
    timeFormat: '12h', // '12h' | '24h'
    keepTimeRange: true, // keep the visible UTC window when changing interval
    allowExtendedZoomOut: false,
  },
  canvas: {
    bgType: 'solid', // 'solid' | 'gradient'
    bgColor: null,
    bgColor2: '#111318',
    vertGrid: true,
    vertGridColor: null,
    horzGrid: true,
    horzGridColor: null,
    crosshairColor: null,
    crosshairStyle: 'dashed', // 'dashed' | 'solid' | 'dotted'
    watermark: 'replay', // 'off' | 'replay' | 'symbol'
    watermarkColor: null,
    scaleTextColor: null,
    scaleFontSize: 12,
    scaleLineColor: null,
    navButtons: 'tap', // 'tap' | 'always' | 'hidden'
    paneButtons: 'tap', // 'tap' | 'always' | 'hidden'
    marginTop: 10,
    marginBottom: 8,
    marginRight: 10,
  },
  trading: {
    buySellButtons: false,
    showPositions: true,
    showOrders: true,
    showBrackets: true,
    showExecutions: true,
    showLiveHud: true,
    showMt5Lines: true,
    confirmClose: false,
  },
  alerts: {
    showLines: true,
    sound: true,
    toast: true,
    desktop: true,
    defaultColor: '#3B82F6',
    defaultStyle: 'dashed',
  },
  events: {
    sessionBreaks: true,
    sessionBreaksColor: null,
    sessionBreaksStyle: 'dotted', // 'dotted' | 'dashed' | 'solid'
    breakingBadges: true,
    nextCountdown: true,
    highImpactOnly: true,
    replayWatermark: true,
  },
});

export const cloneSettings = (src) => JSON.parse(JSON.stringify(src));

export function normalizeChartSettings(raw = {}) {
  const base = cloneSettings(DEFAULT_CHART_SETTINGS);
  if (!raw || typeof raw !== 'object') return base;
  for (const sec of Object.keys(base)) {
    const src = raw[sec];
    if (!src || typeof src !== 'object') continue;
    for (const k of Object.keys(base[sec])) {
      if (k in src && src[k] !== undefined) base[sec][k] = src[k];
    }
  }
  base.canvas.marginTop = Math.max(0, Math.min(45, Number(base.canvas.marginTop) || 0));
  base.canvas.marginBottom = Math.max(0, Math.min(45, Number(base.canvas.marginBottom) || 0));
  base.canvas.marginRight = Math.max(0, Math.min(100, Number(base.canvas.marginRight) || 0));
  base.canvas.scaleFontSize = Math.max(9, Math.min(18, Number(base.canvas.scaleFontSize) || 12));
  base.statusLine.indBackgroundOpacity = Math.max(0, Math.min(100, Number(base.statusLine.indBackgroundOpacity ?? 50)));
  // Keep Trading quick buttons and Status line buy/sell toggle synchronized when loaded.
  if (raw?.statusLine && !('buySellButtons' in (raw.trading || {}))) {
    base.trading.buySellButtons = !!base.statusLine.buySellButtons;
  } else if (raw?.trading && !('buySellButtons' in (raw.statusLine || {}))) {
    base.statusLine.buySellButtons = !!base.trading.buySellButtons;
  }
  return base;
}

let current = normalizeChartSettings(store.get(KEY, null));
const listeners = new Set();

export const getChartSettings = () => current;
export const onChartSettingsChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

export function setChartSettings(next, { persist = true } = {}) {
  current = normalizeChartSettings(next);
  if (persist) store.set(KEY, current);
  for (const fn of listeners) fn(current);
  return current;
}

/** Resolved active palette values for unset (`null`) chart setting colors. */
export function resolvedSettingColors(settings = current) {
  const mode = currentMode();
  const p = palette(mode);
  const dark = mode === 'dark';
  const s = settings.symbol;
  const c = settings.canvas;
  const sl = settings.scalesAndLines;
  return {
    upColor: s.upColor || p.up,
    downColor: s.downColor || p.down,
    borderUpColor: s.borderUpColor || s.upColor || p.up,
    borderDownColor: s.borderDownColor || s.downColor || p.down,
    wickUpColor: s.wickUpColor || s.upColor || p.up,
    wickDownColor: s.wickDownColor || s.downColor || p.down,
    bgColor: c.bgColor || p.chartBg,
    bgColor2: c.bgColor2 || (dark ? '#111318' : '#E5E7EB'),
    vertGridColor: c.vertGridColor || p.grid,
    horzGridColor: c.horzGridColor || p.grid,
    crosshairColor: c.crosshairColor || p.crosshair,
    watermarkColor: c.watermarkColor || (dark ? '#2563EB' : '#2563EB'),
    scaleTextColor: c.scaleTextColor || p.scaleText,
    scaleLineColor: c.scaleLineColor || p.border,
    symbolColor: sl.symbolColor || p.up,
    prevDayCloseColor: sl.prevDayCloseColor || p.muted,
    highLowColor: sl.highLowColor || p.accent,
    bidColor: sl.bidColor || '#3B82F6',
    askColor: sl.askColor || p.down,
    sessionBreaksColor: settings.events?.sessionBreaksColor || (dark ? '#2B3A55' : '#CBD5E1'),
    labelBg: dark ? '#1B1F2A' : '#111827',
    separator: p.border,
    accent: p.accent,
  };
}

// --- Saved chart-settings templates ---------------------------------------------------------
export function loadSettingTemplates() {
  const raw = store.get(TPL_KEY, []);
  return Array.isArray(raw) ? raw.filter((t) => t && typeof t.name === 'string' && t.settings) : [];
}

export function saveSettingTemplate(name, settings = current) {
  const clean = String(name || '').trim().slice(0, 48);
  if (!clean) return loadSettingTemplates();
  const list = loadSettingTemplates().filter((x) => x.name.toLowerCase() !== clean.toLowerCase());
  list.unshift({ name: clean, settings: cloneSettings(normalizeChartSettings(settings)) });
  store.set(TPL_KEY, list.slice(0, 20));
  return list;
}

export function deleteSettingTemplate(name) {
  const list = loadSettingTemplates().filter((x) => x.name !== name);
  store.set(TPL_KEY, list);
  return list;
}

// --- Timezone / date / 12h-24h chart time formatters --------------------------------------
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dtfCache = new Map();

function datePartsInZone(ms, timeZone) {
  const key = timeZone;
  let fmt = dtfCache.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      weekday: 'short',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      hourCycle: 'h23',
    });
    dtfCache.set(key, fmt);
  }
  const parts = {};
  for (const p of fmt.formatToParts(new Date(ms))) {
    if (p.type !== 'literal') parts[p.type] = p.value;
  }
  return {
    y: Number(parts.year),
    m: Number(parts.month),
    d: Number(parts.day),
    dow: parts.weekday || '',
    hh: Number(parts.hour) % 24,
    mm: Number(parts.minute),
    ss: Number(parts.second),
  };
}

export function dateParts(chartTimeSec, tzOffsetSec, tzSetting) {
  if (!tzSetting || tzSetting === 'exchange') {
    const dt = new Date(chartTimeSec * 1000);
    return {
      y: dt.getUTCFullYear(),
      m: dt.getUTCMonth() + 1,
      d: dt.getUTCDate(),
      dow: DAYS[dt.getUTCDay()],
      hh: dt.getUTCHours(),
      mm: dt.getUTCMinutes(),
      ss: dt.getUTCSeconds(),
    };
  }
  const utcMs = (chartTimeSec - (tzOffsetSec || 0)) * 1000;
  const zone = tzSetting === 'local' ? SYSTEM_TZ : tzSetting;
  try {
    return datePartsInZone(utcMs, zone);
  } catch {
    return dateParts(chartTimeSec, tzOffsetSec, 'exchange');
  }
}

export function formatChartDate(p, dateFormat) {
  const pad = (n) => String(n).padStart(2, '0');
  const yy = String(p.y).slice(-2);
  switch (dateFormat) {
    case 'yyyy-MM-dd': return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
    case 'dd/MM/yyyy': return `${pad(p.d)}/${pad(p.m)}/${p.y}`;
    case 'MM/dd/yyyy': return `${pad(p.m)}/${pad(p.d)}/${p.y}`;
    default: return `${pad(p.d)} ${MONTHS[p.m - 1] || ''} '${yy}`;
  }
}

export function formatChartTime(p, timeFormat, withSeconds = false) {
  const pad = (n) => String(n).padStart(2, '0');
  const sec = withSeconds ? `:${pad(p.ss)}` : '';
  if (timeFormat === '12h') {
    const ampm = p.hh >= 12 ? 'PM' : 'AM';
    const h12 = p.hh % 12 || 12;
    return `${h12}:${pad(p.mm)}${sec} ${ampm}`;
  }
  return `${pad(p.hh)}:${pad(p.mm)}${sec}`;
}

export function chartCrosshairTimeLabel(chartTimeSec, tzOffsetSec, settings = current, showTime = true, withSeconds = false) {
  if (!Number.isFinite(chartTimeSec)) return '';
  const p = dateParts(chartTimeSec, tzOffsetSec, !showTime ? 'exchange' : settings.symbol.timezone);
  const dow = settings.scalesAndLines.dayOfWeek && p.dow ? `${p.dow} ` : '';
  const dStr = `${dow}${formatChartDate(p, settings.scalesAndLines.dateFormat)}`;
  if (!showTime) return dStr;
  return `${dStr} ${formatChartTime(p, settings.scalesAndLines.timeFormat, withSeconds)}`;
}

export function chartTickLabel(chartTimeSec, tickMarkType, tzOffsetSec, settings = current, daily = false) {
  if (!Number.isFinite(chartTimeSec)) return null;
  const p = dateParts(chartTimeSec, tzOffsetSec, daily ? 'exchange' : settings.symbol.timezone);
  const pad = (n) => String(n).padStart(2, '0');
  // 0=Year, 1=Month, 2=DayOfMonth, 3=Time, 4=TimeWithSeconds
  if (tickMarkType === 0) return String(p.y);
  if (tickMarkType === 1 && daily) return `${MONTHS[p.m - 1]} '${String(p.y).slice(-2)}`;
  if (tickMarkType === 1 || tickMarkType === 2) {
    if (settings.scalesAndLines.dateFormat === 'yyyy-MM-dd') return `${pad(p.m)}-${pad(p.d)}`;
    if (settings.scalesAndLines.dateFormat === 'MM/dd/yyyy') return `${pad(p.m)}/${pad(p.d)}`;
    return `${p.d} ${MONTHS[p.m - 1]}`;
  }
  return formatChartTime(p, settings.scalesAndLines.timeFormat, tickMarkType === 4);
}
