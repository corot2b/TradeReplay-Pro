// App shell: layouts of several charts, the active chart, header/toolbar, side panel
// (watchlist, markets, alerts), search, indicators dialog, script editor, pop-out windows
// and keyboard shortcuts. Each chart is a ChartView.

import { parseSymbol, displayTicker, SOURCES, loadUniverse, extendedHours, overnightHours } from './datafeed.js';
import { tfById, tfIdOf } from './timeframes.js';
import { TimeframeBar, IntervalBox } from './timeframe-ui.js';
import { INDICATORS, CATEGORIES, categoryLabel } from './indicators.js';
import {
  ChartView, normalizeChartState, cloneChartState, closeSettings, settingsOpen, CHART_TYPES, templates,
} from './chart-view.js';
import { indicatorTemplateOf, indicatorsFromTemplate, layoutSnapshot } from './templates.js';
import { savedListHtml, bindSavedList } from './saved-list.js';
import { askConfirm, confirmOpen } from './confirm-dialog.js';
import { currentMode, applyAppearance, onAppearanceChange } from './theme.js';
import { TOOLS, MAGNET_MODES } from './drawings.js';
import { FavoriteToolsState, FavoriteToolsBar } from './favorite-tools.js';
import { MiddleMouseEraser } from './middle-mouse-eraser.js';
import { ReplayDock } from './replay-dock.js';
import { chartModeNow, setChartMode, hasChartFeature } from './chart-mode.js';
import { SymbolSearch, searchAll } from './search.js';
import { QuoteList } from './quote-list.js';
import {
  cleanList, isSection, sectionName, symbolsOf, addSection, renameSection, removeSection, moveEntry,
  loadWatchlists, addList, renameList, removeList, updateList, clickSort,
} from './watchlist.js';
import { resolveSymbols, addSymbols, bulkAddNotice } from './symbol-list.js';
import { isFormula, formulaEditText } from './formula.js';
import { MarketBrowser } from './market-browser.js';
import { MARKET_GROUPS } from './markets.js';
import { AlertManager, CONDITIONS, alertText, chime } from './alerts.js';
import { alertLineStyle } from './alert-line-style.js';
import { ScriptEditor } from './script-editor.js';
import { scriptStore, TEMPLATES } from './scripts.js';
import { createNoticeLimiter, noticeMessage } from './script-notices.js';
import {
  loadCommunity, communityHtml, communityCount, communityEntry, installedCopy, installCommunity, fetchCommunityCode,
  setCommunityView, likeUrl, isOfficial, authorLabel,
} from './community.js';
import { settings, apiUrl, dataMode, appVersion } from './env.js';
import { initOrderFlowMenu } from './orderflow-ui.js';
import { downloadFile } from './csv.js';
import { collectSetups, setupsFile, setupsFileName, readSetupsFile, replaceSetups, isSetupKey, SETUPS_MAX_BYTES } from './setups.js';
import { blockWrites, writeBlocked } from './storage-lock.js';
import { futureBarsSetting } from './future-times.js';
import { chosenZone, utcSuffix } from './time-display.js';
import { tdCheckKey } from './twelvedata.js';
import { checkForUpdate } from './update.js';
import { initHistoryUI, openHistorySettings, openOandaSettings, initOandaUI } from './history-ui.js';
import { Screener } from './screener.js';
import { BacktestDashboard } from './dashboard.js';
import { NewsPanel } from './news.js';
import { TradingPanel } from './trading.js';
import { initPickers, closePicker, pickerOpen } from './picker.js';
import { closeFibPanel, fibPanelId } from './fib-panel.js';
import { closePointEditor, pointEditorId } from './point-editor.js';
import { createBackNavigation } from './nav-back.js';
import { HeatmapPanel, groupName as sectorName } from './heatmap.js';
import { StrategyTester } from './strategy-tester.js';
import { OptionsPanel } from './options.js';
import { initVaultUI } from './vault-ui.js';
import { initAiCompanion } from './ai-companion.js';
import { openEmojiPicker, closeEmojiPicker } from './emoji-picker.js';
import { $, esc, store, formatNumber, smartDecimals, fixed, registerFlushHook } from './util.js';
import { workspaceStorageStatus } from './workspace-storage.js';
import { getChartSettings, setChartSettings, onChartSettingsChange } from './chart-settings.js';
import { SettingsDialog } from './settings-dialog.js';
import { initThemedSelects } from './themed-select.js';
import { drawingKeyAction } from './key-actions.js';
import { t, lang, locale, applyI18n, LANGUAGES, savedLang, setLang } from './i18n.js';
import {
  LAYOUTS, layoutOf, equalSizes, validSizes, sizesEntry, paneRects, dividers, moveDivider, resetSplit,
} from './layouts.js';

// index.html's text in the UI language, before any code below reads or rewrites it.
applyI18n();
// Every <select> opens the app's own list in place of the operating system's (js/themed-select.js).
initThemedSelects();

const POPOUT = new URLSearchParams(location.search).get('popout') === '1';
document.body.classList.add('wl-closed');
if (POPOUT) document.body.classList.add('popout');

// A layout's panes drawn in a 20 × 14 box, 1 apart.
const layoutIcon = (id) => {
  const l = layoutOf(id);
  const cell = (r) => {
    const x = r.x * 20 + (r.x > 0 ? 0.5 : 0), y = r.y * 14 + (r.y > 0 ? 0.5 : 0);
    const w = (r.x + r.w) * 20 - (r.x + r.w < 0.999 ? 0.5 : 0) - x, h = (r.y + r.h) * 14 - (r.y + r.h < 0.999 ? 0.5 : 0) - y;
    return `<rect x="${+x.toFixed(2)}" y="${+y.toFixed(2)}" width="${+w.toFixed(2)}" height="${+h.toFixed(2)}" rx="1.2" fill="none" stroke="currentColor" stroke-width="${l.n > 4 ? 1.2 : 1.4}"/>`;
  };
  return `<svg viewBox="-1 -1 22 16" width="22" height="16" aria-hidden="true">${paneRects(l, equalSizes(l)).map(cell).join('')}</svg>`;
};

const svg = (body) => `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">${body}</svg>`;
const S = 'stroke="currentColor" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round"';
const dot = (x, y) => `<circle cx="${x}" cy="${y}" r="2" fill="var(--bg)" ${S}/>`;
const TOOL_ICONS = {
  // Cursor
  cursor: svg(`<path d="M12 4v16M4 12h16" ${S}/>`),
  pointer: svg(`<path d="M6 4l12 8-5.5 1.5L10 19z" ${S}/>`),
  dot: svg(`<circle cx="12" cy="12" r="3" fill="currentColor"/><circle cx="12" cy="12" r="7" ${S} opacity=".4"/>`),
  eraser: svg(`<path d="M7 19h12M5 14l7-7 6 6-5 6H7z" ${S}/>`),

  // Lines
  trend: svg(`<path d="M5 19L19 5" ${S}/>${dot(5, 19)}${dot(19, 5)}`),
  ray: svg(`<path d="M5 19L21 3" ${S}/>${dot(5, 19)}${dot(12, 12)}`),
  extended: svg(`<path d="M2 22L22 2" ${S}/>${dot(8, 16)}${dot(16, 8)}`),
  arrow: svg(`<path d="M5 19L18 6M11 6h7v7" ${S}/>`),
  hline: svg(`<path d="M3 12h18" ${S}/>${dot(12, 12)}`),
  hray: svg(`<path d="M7 12h14" ${S}/>${dot(7, 12)}`),
  vline: svg(`<path d="M12 3v18" ${S}/>${dot(12, 12)}`),
  trendAngle: svg(`<path d="M4 18h16M4 18L17 6M11 18a7 7 0 0 0-2-5" ${S}/>`),
  infoLine: svg(`<path d="M4 17L16 5" ${S}/><rect x="12" y="13" width="9" height="6" rx="1" ${S}/>`),

  // Channels & Pitchforks
  channel: svg(`<path d="M3 15L15 3M9 21L21 9" ${S}/>`),
  regressionTrend: svg(`<path d="M4 17L20 7" ${S} stroke-dasharray="2 2"/><path d="M4 13L20 3M4 21L20 11" ${S}/>`),
  flatChannel: svg(`<path d="M4 15L20 9M4 19h16" ${S}/>`),
  disjointChannel: svg(`<path d="M4 12L20 6M4 17L20 19" ${S}/>`),
  pitchfork: svg(`<path d="M4 18L18 4M7 11l4 4 4 4M11 15L20 6M7 11L16 2" ${S}/>`),
  schiffPitchfork: svg(`<path d="M4 14L19 5M6 19L20 10M8 9L20 2" ${S}/>`),
  modSchiffPitchfork: svg(`<path d="M5 16L19 5M6 20L20 9M10 11L18 4" ${S}/>`),
  insidePitchfork: svg(`<path d="M4 18L19 5M7 9l6 6M9 17L19 8" ${S}/>`),

  // Fibonacci
  fib: svg(`<path d="M3 5h18M3 9.5h18M3 13h18M3 19h18" ${S}/>`),
  fibExtension: svg(`<path d="M4 18L10 8l4 5 6-8M4 6h16M4 11h16" ${S}/>`),
  fibTrendExt: svg(`<path d="M4 19l5-9 4 4 7-9M13 5h7M13 10h7" ${S}/>`),
  fibProjection: svg(`<path d="M4 17L11 7l5 4M5 4h14M5 11h14" ${S}/>`),
  fibChannel: svg(`<path d="M3 14L15 4M6 18L18 8M9 22L21 12" ${S}/>`),
  fibTimeZone: svg(`<path d="M5 4v16M8 4v16M12 4v16M18 4v16" ${S}/>`),
  fibFan: svg(`<path d="M4 19L19 5M4 19L20 10M4 19L20 15" ${S}/>`),
  fibArc: svg(`<path d="M6 17a6 6 0 0 1 12 0M3 17a9 9 0 0 1 18 0" ${S}/>`),
  fibCircle: svg(`<circle cx="12" cy="12" r="4" ${S}/><circle cx="12" cy="12" r="8" ${S}/>`),
  fibSpiral: svg(`<path d="M12 12a2 2 0 1 1 2 2 4 4 0 1 1-4-4 7 7 0 0 1 7 7" ${S}/>`),
  fibWedge: svg(`<path d="M4 18L19 6M4 18L20 16M11 12a7 7 0 0 1 3 5" ${S}/>`),
  fibExpansion: svg(`<path d="M4 18L11 7M3 6h18M3 14h18" ${S}/>`),

  // Shapes
  rect: svg(`<rect x="4.5" y="6.5" width="15" height="11" ${S}/>`),
  rotatedRect: svg(`<polygon points="4,14 15,5 20,10 9,19" ${S}/>`),
  circle: svg(`<circle cx="12" cy="12" r="7.5" ${S}/>`),
  ellipse: svg(`<ellipse cx="12" cy="12" rx="9" ry="5.5" ${S}/>`),
  triangle: svg(`<polygon points="12,5 20,19 4,19" ${S}/>`),
  polyline: svg(`<polyline points="4,17 9,7 15,15 20,6" ${S}/>`),
  polygon: svg(`<polygon points="12,4 20,9 17,19 7,19 4,9" ${S}/>`),
  curve: svg(`<path d="M4 18Q12 4 20 18" ${S}/>${dot(4, 18)}${dot(20, 18)}`),
  arc: svg(`<path d="M4 17a8 8 0 0 1 16 0" ${S}/>`),
  path: svg(`<path d="M4 18l5-8 5 4 5-8" ${S}/><path d="M16 6h3v3" ${S}/>`),
  brush: svg(`<path d="M4 19c2-4 5-5 8-8l5-5 2 2-5 5c-3 3-4 6-8 8z" ${S}/>`),
  highlighter: svg(`<path d="M6 18l9-9 4 4-9 9H6v-4z" ${S}/><path d="M4 20h6" ${S}/>`),
  arrowMarker: svg(`<path d="M4 16L17 6M12 5h6v6" ${S}/><circle cx="4" cy="16" r="2" fill="currentColor"/>`),
  arrowUp: svg(`<path d="M12 3.5l7 8h-4.2v9h-5.6v-9H5z" fill="currentColor"/>`),
  arrowDown: svg(`<path d="M12 20.5l7-8h-4.2v-9H9.2v9H5z" fill="currentColor"/>`),

  // Patterns
  xabcd: svg(`<polyline points="3,17 7,7 11,14 16,5 21,15" ${S}/>`),
  abcd: svg(`<polyline points="4,16 9,6 14,15 20,7" ${S}/>`),
  headShoulders: svg(`<polyline points="3,18 6,11 9,15 12,5 15,15 18,11 21,18" ${S}/>`),
  cyclicLines: svg(`<path d="M4 4v16M9.5 4v16M15 4v16M20.5 4v16" ${S} stroke-dasharray="3 2"/>`),
  timeCycles: svg(`<path d="M3 16a4.5 4.5 0 0 1 9 0 4.5 4.5 0 0 1 9 0" ${S}/>`),

  // Text & Notes
  text: svg(`<path d="M6 6h12M12 6v13" ${S}/>`),
  note: svg(`<rect x="5" y="4" width="14" height="16" rx="2" ${S}/><path d="M8 9h8M8 13h8M8 17h5" ${S}/>`),
  anchoredText: svg(`<path d="M7 6h10M12 6v9" ${S}/><circle cx="12" cy="18" r="2" ${S}/>`),
  anchoredNote: svg(`<rect x="5" y="4" width="14" height="11" rx="1.5" ${S}/><path d="M12 15v4M9 19h6" ${S}/>`),
  label: svg(`<path d="M4 7h11l5 5-5 5H4z" ${S}/>`),
  priceLabel: svg(`<path d="M4 8h11l5 4-5 4H4z" ${S}/><path d="M8 12h4" ${S}/>`),
  callout: svg(`<path d="M4 5h16v10H10l-4 4v-4H4z" ${S}/>`),
  comment: svg(`<path d="M4 6h16v10H8l-4 3z" ${S}/><path d="M8 10h8M8 13h5" ${S}/>`),
  stickyNote: svg(`<path d="M5 4h14v11l-5 5H5z" ${S}/><path d="M14 15v5" ${S}/>`),
  emojiMarker: svg(`<circle cx="12" cy="12" r="8" ${S}/><circle cx="9.5" cy="10" r="1" fill="currentColor"/><circle cx="14.5" cy="10" r="1" fill="currentColor"/><path d="M8.5 14a4 4 0 0 0 7 0" ${S}/>`),

  // Measurement
  measure: svg(`<path d="M4 20L20 4M4 14v6h6M20 10V4h-6" ${S}/>`),
  priceMeasure: svg(`<path d="M12 4v16M9 7l3-3 3 3M9 17l3 3 3-3" ${S}/>`),
  timeMeasure: svg(`<path d="M4 12h16M7 9l-3 3 3 3M17 9l3 3-3 3" ${S}/>`),
  priceRange: svg(`<path d="M5 5h14M5 19h14M12 5v14M9 8l3-3 3 3" ${S}/>`),
  dateRange: svg(`<path d="M5 5v14M19 5v14M5 12h14M16 9l3 3-3 3" ${S}/>`),
  datePriceRange: svg(`<rect x="5" y="5" width="14" height="14" ${S}/><path d="M5 19L19 5" ${S}/>`),

  // Trading Tools
  long: svg(`<rect x="4" y="4" width="16" height="8" ${S}/><rect x="4" y="12" width="16" height="6" ${S} stroke-dasharray="2 2"/><path d="M12 9V6" ${S}/>`),
  // Fixed-range volume profile: a histogram beside the selected range.
  vprofile: svg(`<path d="M4 21h16" ${S}/><rect x="6" y="13" width="3" height="7" fill="currentColor"/><rect x="11" y="7" width="3" height="13" fill="currentColor"/><rect x="16" y="10" width="3" height="10" fill="currentColor"/>`),
  short: svg(`<rect x="4" y="6" width="16" height="6" ${S} stroke-dasharray="2 2"/><rect x="4" y="12" width="16" height="8" ${S}/><path d="M12 15v3" ${S}/>`),
  riskReward: svg(`<rect x="5" y="5" width="14" height="7" ${S}/><rect x="5" y="12" width="14" height="7" ${S}/><path d="M9 9h6M9 16h6" ${S}/>`),
  barsPattern: svg(`<path d="M6 17V9M10 15V6M14 18v-7M18 13V5" ${S}/>`),
  ghostFeed: svg(`<path d="M5 16v-5M9 14V8M13 15V9M17 12V6" ${S} stroke-dasharray="2 2"/>`),
  forecast: svg(`<path d="M4 16l6-5 4 3 6-8" ${S}/><path d="M16 6h4v4" ${S}/>`),
  forecastRange: svg(`<path d="M4 14l6-4 10-4M10 10l10 6" ${S} stroke-dasharray="2 2"/><path d="M4 14h6" ${S}/>`),

  // Volume Profile
  frvp: svg(`<path d="M4 4v16M4 6h12M4 9.5h8M4 13h15M4 16.5h6M18 4v16" ${S}/>`),
  fvpr: svg(`<path d="M5 5h10M5 8.5h14M5 12h7M5 15.5h12M5 19h6" ${S}/><path d="M4 12h16" stroke="currentColor" stroke-width="2.2"/>`),
  anchoredVp: svg(`<path d="M6 5v15M6 7h10M6 11h14M6 15h8" ${S}/>${dot(6, 5)}`),
  periodicVp: svg(`<path d="M4 6h5M4 10h7M4 14h4M13 6h6M13 10h4M13 14h7" ${S}/><path d="M11 4v16" ${S} opacity=".4"/>`),
  sessionVp: svg(`<path d="M4 5v14M4 7h11M4 11h15M4 15h9" ${S}/><rect x="4" y="4" width="16" height="16" ${S} opacity=".35"/>`),
  vrvp: svg(`<path d="M20 6H9M20 9.5H13M20 13H6M20 16.5H12" ${S}/>`),
  sessionVpHd: svg(`<path d="M4 5h10M4 7.5h14M4 10h8M4 12.5h16M4 15h11M4 17.5h7" ${S}/>`),

  // Gann
  gannBox: svg(`<rect x="4" y="4" width="16" height="16" ${S}/><path d="M4 4l16 16M4 20L20 4M12 4v16M4 12h16" ${S}/>`),
  gannFan: svg(`<path d="M4 19L19 4M4 19L20 9M4 19L20 14M4 19L14 4M4 19L9 4" ${S}/>`),
  gannSquare: svg(`<rect x="4" y="4" width="16" height="16" ${S}/><polygon points="12,4 20,12 12,20 4,12" ${S}/>`),
  gannSquareFixed: svg(`<rect x="5" y="5" width="14" height="14" ${S}/><circle cx="12" cy="12" r="4" ${S}/>`),
  gannSquare9: svg(`<rect x="4" y="4" width="16" height="16" ${S}/><path d="M9 4v16M15 4v16M4 9h16M4 15h16" ${S}/>`),
  gannWheel: svg(`<circle cx="12" cy="12" r="8" ${S}/><path d="M12 4v16M4 12h16M6.3 6.3l11.4 11.4M17.7 6.3L6.3 17.7" ${S}/>`),

  // Elliott Wave
  elliottImpulse: svg(`<polyline points="3,18 7,9 10,13 14,5 17,10 21,4" ${S}/>`),
  elliottCorrection: svg(`<polyline points="4,7 10,16 15,10 20,18" ${S}/>`),
  elliottTriangle: svg(`<polyline points="4,17 8,7 12,15 16,9 20,12" ${S}/><path d="M4 17l16-5M8 7l12 5" ${S} opacity=".4"/>`),
  elliottDouble: svg(`<polyline points="3,16 7,8 10,13 14,7 17,12 21,6" ${S}/>`),
  elliottTriple: svg(`<polyline points="2,16 6,9 9,14 13,8 16,13 20,7 22,11" ${S}/>`),

  // Advanced Tools
  avwap: svg(`<path d="M5 17c4 0 5-7 9-7s3 3 6 3" ${S}/>${dot(5, 17)}<path d="M5 21v-4" ${S}/>`),
  vwap: svg(`<path d="M3 16c4 0 5-6 9-6s5 3 9 1" ${S}/><path d="M3 19h18" ${S} opacity=".35"/>`),
  sessionHL: svg(`<path d="M4 6h16M4 18h16M8 6v12" ${S} stroke-dasharray="2 2"/>`),
  prevDayHL: svg(`<path d="M4 7h16M4 17h16" ${S}/><path d="M12 7v10" ${S} opacity=".4"/>`),
  prevWeekHL: svg(`<path d="M4 6h16M4 18h16M4 12h16" ${S} stroke-dasharray="3 2"/>`),
  prevMonthHL: svg(`<rect x="4" y="5" width="16" height="14" ${S} opacity=".4"/><path d="M4 5h16M4 19h16" ${S}/>`),
  ohlcLevels: svg(`<path d="M4 6h7M13 10h7M4 14h7M13 18h7" ${S}/>`),
  srZone: svg(`<rect x="4" y="6" width="16" height="4" ${S}/><rect x="4" y="14" width="16" height="4" ${S}/>`),
  sdZone: svg(`<rect x="4" y="5" width="16" height="5" ${S}/><path d="M4 18h16" ${S}/>`),
  orderBlock: svg(`<rect x="4" y="7" width="10" height="7" ${S}/><path d="M14 10.5h6M14 7h6" ${S}/>`),
  fvgZone: svg(`<rect x="4" y="9" width="16" height="6" ${S} stroke-dasharray="2 2"/><path d="M4 6v4M20 14v4" ${S}/>`),
  liquidityZone: svg(`<path d="M4 8h16M4 12h16" ${S} stroke-dasharray="2 2"/><circle cx="8" cy="8" r="1.5" fill="currentColor"/><circle cx="15" cy="12" r="1.5" fill="currentColor"/>`),
};
// Magnet button: a horseshoe magnet, with none, one or two dots under it for off / weak / strong.
const magnetIcon = (mode) => svg(`<path d="M7 9v2a5 5 0 0 0 10 0V9" stroke="currentColor" stroke-width="3.4" fill="none"/>`
  + '<path d="M7 3.5v5M17 3.5v5" stroke="currentColor" stroke-width="3.4" fill="none" opacity=".5"/>'
  + (mode === 'off' ? '' : `<circle cx="${mode === 'weak' ? 12 : 9.5}" cy="20.5" r="1.4" fill="currentColor"/>`
    + (mode === 'strong' ? '<circle cx="14.5" cy="20.5" r="1.4" fill="currentColor"/>' : '')));
const MAGNET_LABEL = { off: t('app.tool.magnetOff'), weak: t('app.tool.magnetWeak'), strong: t('app.tool.magnetStrong') };
let magnetMode = MAGNET_MODES.includes(store.get('magnet', 'off')) ? store.get('magnet', 'off') : 'off';
const TOOL_KEYS = { trend: 'Alt+T', hline: 'Alt+H', vline: 'Alt+V', rect: 'Alt+R', fib: 'Alt+F', channel: 'Alt+C', measure: 'Alt+M', text: 'Alt+X', avwap: 'Alt+W', arrowUp: 'Alt+↑', arrowDown: 'Alt+↓', vprofile: 'Alt+P' };
const toolIcon = (id) => TOOL_ICONS[id] || TOOL_ICONS.trend;
const TOOL_GROUPS = [
  { id: 'cursor', label: 'Cursor', tools: ['cursor', 'pointer', 'dot', 'eraser'] },
  { id: 'lines', label: 'Lines', tools: ['trend', 'ray', 'extended', 'hline', 'vline', 'hray', 'trendAngle', 'infoLine', 'arrow'] },
  { id: 'channels', label: 'Channels', tools: ['channel', 'regressionTrend', 'flatChannel', 'disjointChannel', 'pitchfork', 'schiffPitchfork', 'modSchiffPitchfork', 'insidePitchfork'] },
  { id: 'fib', label: 'Fibonacci', tools: ['fib', 'fibExtension', 'fibTrendExt', 'fibProjection', 'fibChannel', 'fibTimeZone', 'fibFan', 'fibArc', 'fibCircle', 'fibSpiral', 'fibWedge', 'fibExpansion'] },
  { id: 'shapes', label: 'Shapes', tools: ['rect', 'rotatedRect', 'circle', 'ellipse', 'triangle', 'polyline', 'polygon', 'curve', 'arc', 'path', 'brush', 'highlighter', 'arrowMarker', 'arrowUp', 'arrowDown'] },
  { id: 'patterns', label: 'Patterns', tools: ['xabcd', 'abcd', 'headShoulders', 'cyclicLines', 'timeCycles'] },
  { id: 'text', label: 'Text & Notes', tools: ['text', 'note', 'anchoredText', 'anchoredNote', 'label', 'priceLabel', 'callout', 'comment', 'stickyNote', 'emojiMarker', 'priceNote'] },
  { id: 'measure', label: 'Measurement', tools: ['measure', 'priceMeasure', 'timeMeasure', 'priceRange', 'dateRange', 'datePriceRange'] },
  { id: 'positions', label: 'Trading Tools', tools: ['long', 'short', 'riskReward', 'barsPattern', 'ghostFeed', 'forecast', 'forecastRange'] },
  { id: 'vp', label: 'Volume Profile', tools: ['frvp', 'fvpr', 'anchoredVp', 'periodicVp', 'sessionVp', 'vrvp', 'sessionVpHd', 'vprofile'] },
  { id: 'gann', label: 'Gann', tools: ['gannBox', 'gannFan', 'gannSquare', 'gannSquareFixed', 'gannSquare9', 'gannWheel'] },
  { id: 'elliott', label: 'Elliott Wave', tools: ['elliottImpulse', 'elliottCorrection', 'elliottTriangle', 'elliottDouble', 'elliottTriple'] },
  { id: 'advanced', label: 'Advanced Tools', tools: ['avwap', 'vwap', 'sessionHL', 'prevDayHL', 'prevWeekHL', 'prevMonthHL', 'ohlcLevels', 'srZone', 'sdZone', 'orderBlock', 'fvgZone', 'liquidityZone'] },
];

const DEFAULT_WATCHLIST = [
  'BINANCE:BTCUSDT', 'BINANCE:ETHUSDT', 'BINANCE:SOLUSDT', 'BINANCEF:BTCUSDT',
  'YAHOO:AAPL', 'YAHOO:NVDA', 'YAHOO:TSLA', 'YAHOO:MSFT',
  'YAHOO:SPY', 'YAHOO:^GSPC', 'YAHOO:EURUSD=X', 'YAHOO:GC=F',
];

const STATUS_TEXT = {
  live: t('common.live'),
  polling: t('app.status.polling'),
  connecting: t('app.status.connecting'),
  reconnecting: t('app.status.reconnecting'),
  error: t('app.status.error'),
  replay: t('app.status.replay'),
};

const b64encode = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const b64decode = (b) => new TextDecoder().decode(Uint8Array.from(atob(b), (c) => c.charCodeAt(0)));

// ---------------------------------------------------------------------------
// Workspace (layout + every chart's settings)
// ---------------------------------------------------------------------------

function applyHash(state, hash) {
  if (hash.get('s')) state.symbol = hash.get('s');
  if (tfIdOf(hash.get('tf'))) state.tf = tfIdOf(hash.get('tf')); // any timeframe: 45m, 4h, 1D…
}

// What the charts in a layout share: date range, crosshair and replay on by default;
// symbol and timeframe off by default so panes can show aligned multi-timeframe views.
const DEFAULT_SYNC = { symbol: false, interval: false, crosshair: true, time: true, replay: true };

// The backtest and live-trading charts are separate workspaces (stored under different keys).
const CHART_MODE_LIVE_KEY = 'workspaceLive';
const workspaceKey = (mode) => (mode === 'live' ? CHART_MODE_LIVE_KEY : 'workspace');
let chartMode = POPOUT ? 'backtest' : chartModeNow();

function loadWorkspace(mode = chartMode, fromHash = true) {
  const hash = new URLSearchParams(location.hash.slice(1));
  if (POPOUT) {
    let st = null;
    try { st = hash.get('c') ? JSON.parse(b64decode(hash.get('c'))) : null; } catch { /* ignore */ }
    const s = normalizeChartState(st || {});
    applyHash(s, hash);
    return { layout: '1', active: 0, charts: [s] };
  }
  let w = store.get(workspaceKey(mode), null);
  if (!w || !Array.isArray(w.charts) || !w.charts.length) {
    // First time on this chart: start from the other workspace's active chart, or the app's saved one.
    const sibling = store.get(workspaceKey(mode === 'live' ? 'backtest' : 'live'), null);
    const base = sibling?.charts?.[sibling.active || 0] || store.get('state', {});
    w = { layout: '1', active: 0, charts: [base] };
  }
  w.charts = w.charts.map(normalizeChartState);
  if (!store.get('chartDefaultsVolOnly', false)) {
    const isOldFactory = (list) => Array.isArray(list)
      && list.length === 4
      && list[0]?.type === 'volume'
      && list[1]?.type === 'sessions'
      && list[2]?.type === 'ema' && Number(list[2]?.params?.length) === 21
      && list[3]?.type === 'rsi' && Number(list[3]?.params?.length) === 14;
    let migrated = false;
    for (const c of w.charts) {
      if (isOldFactory(c.indicators)) {
        c.indicators = [c.indicators[0]];
        migrated = true;
      }
    }
    if (migrated) store.set(workspaceKey(mode), w);
    store.set('chartDefaultsVolOnly', true);
  }
  w.layout = layoutOf(w.layout).id;
  w.active = Math.max(0, Math.min(w.active || 0, layoutOf(w.layout).n - 1));
  w.sync = { ...DEFAULT_SYNC, ...w.sync };
  if (fromHash) applyHash(w.charts[w.active], hash);
  return w;
}

let saveTimer = null;
function flushWorkspace() {
  if (writeBlocked('tradereplay.workspace')) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  ws.charts = ws.charts.map((s, i) => views[i]?.state || s);
  if (!POPOUT) store.set(workspaceKey(chartMode), ws);
  const a = activeView?.state;
  if (!a) return;
  const hash = POPOUT
    ? `c=${encodeURIComponent(b64encode(JSON.stringify(a)))}`
    : new URLSearchParams({ s: a.symbol, tf: a.tf }).toString();
  const nextUrl = `${location.pathname}${location.search}#${hash}`;
  history.replaceState(history.state, '', nextUrl);
  navBack?.notifyUrl(nextUrl);
}
function saveWorkspace() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushWorkspace, 150);
}
registerFlushHook(flushWorkspace);
registerFlushHook((meta) => {
  if (!meta?.quit) return;
  for (const v of views) if (v.drawings?.drag) v.drawings.endDrag();
});

/** Save right away (used before swapping workspaces; a pending timer would write to the new one). */
function persistWorkspace(mode = chartMode) {
  clearTimeout(saveTimer);
  saveTimer = null;
  ws.charts = ws.charts.map((s, i) => views[i]?.state || s);
  if (writeBlocked('tradereplay.workspace')) return;
  if (!POPOUT) store.set(workspaceKey(mode), ws);
}

// ---------------------------------------------------------------------------
// Charts & layout
// ---------------------------------------------------------------------------

const chartsEl = $('#charts');
const views = [];
let activeView = null;
let dashboard, sessionView, navBack;
let maximized = null;
let crosshairOwner = null;
let lastMt5 = null;

function applyMt5(state) {
  lastMt5 = state || null;
  const positions = chartMode === 'live' && hasChartFeature('live', 'livePositions')
    ? (lastMt5?.positions || []) : [];
  for (const v of views) v.setLivePositions(positions);
}
const allowNotice = createNoticeLimiter(); // notify() toasts, per script

// Resolve the real element under the pointer, even while the workspace owns pointer capture.
new MiddleMouseEraser(chartsEl, (event) => {
  const hit = document.elementFromPoint(event.clientX, event.clientY);
  const view = views.find((v) => !v.destroyed && v.el.contains(hit));
  if (!view) return null;
  const target = view.middleEraseTarget(event, hit);
  return target && { ...target, activate: () => setActive(view) };
});

function createView(state) {
  const v = new ChartView(chartsEl, state, {
    onActivate: (x) => setActive(x),
    onChange: (x) => {
      saveWorkspace();
      if (x === activeView) { syncHeader(); syncTitle(); watchlistList.setActive(x.state.symbol); marketsList.setActive(x.state.symbol); newsPanel.syncSymbol(); optionsPanel.syncSymbol(); }
      trading.onViewChange(x);
      if (!x.loading && x.bars.length) {
        if (x === activeView && syncSettings().time) {
          const r = x.visibleUtcRange();
          if (r) {
            for (const v of views) {
              if (v !== x && v._awaitingTimeSync && !v.loading && v.bars.length) {
                v._awaitingTimeSync = false;
                v.syncToUtcRange(r);
              }
            }
          }
        }
        if (x._awaitingTimeSync) {
          const ref = (activeView && activeView !== x && !activeView.loading ? activeView : views.find((v) => v !== x && !v.loading && !v._awaitingTimeSync))?.visibleUtcRange();
          if (ref) {
            x._awaitingTimeSync = false;
            if (syncSettings().time) x.syncToUtcRange(ref);
          }
        }
        if (syncSettings().replay && !x.replay && !x.session && !x.pendingSession && !syncingReplay) {
          const lead = (sessionView?.replay ? sessionView : activeView?.replay ? activeView : views.find((v) => v !== x && v.replay));
          if (lead?.replay && !x._startingSyncReplay) {
            x._startingSyncReplay = true;
            Promise.resolve(x.startReplayAt(lead.replay.clock, { step: lead.replay.step })).finally(() => { x._startingSyncReplay = false; });
          }
        }
      }
    },
    onScriptNotices: (x, entry, notices) => {
      // Named, and limited per script (on every chart it runs on), so one script can't flood the screen.
      const { show, more } = allowNotice(entry.inst.scriptId ?? entry.inst.id, notices.length);
      if (show) toast(noticeMessage(t, { script: entry.name, ticker: displayTicker(x.state.symbol), text: notices[0].text, more }));
    },
    onAlpacaKey: () => openAlpacaKey(),
    onStrategy: (view, entry) => {
      if (chartMode === 'backtest' && !marketHeatmap.isOpen) tester.onResult(view, entry);
    },
    onStatus: (x) => { if (x === activeView) syncStatus(); },
    onUpdate: (x) => { if (x === activeView) syncTitle(); trading.onChartUpdate(x); },
    onReplay: (x, event, payload) => {
      trading.onReplay(x, event, payload);
      if (event === 'bar' && x === sessionView && dashboard?.running) {
        const s = dashboard.running;
        s.replaySeconds = (s.replaySeconds || 0) + x.tf.sec;
        const day = new Date(x.utcAt(payload.time) * 1000).toISOString().slice(0,10);
        (s.days ??= {})[day] = true;
      }
      // Every tick of the replay clock (once a real second) saves where it stopped.
      if (event === 'clock' && x === sessionView && dashboard?.running) dashboard.checkpoint();
      if (event === 'step' && x === sessionView && dashboard?.running) {
        dashboard.running.replayStep = payload;
        dashboard.checkpoint();
      }
      syncReplayAcross(x, event, payload);
      if (x === activeView) { syncHeader(); syncStatus(); syncTitle(); }
      replayDock.sync();
    },
    onPaperDrag: (x, id, price) => trading.onDrag(x, id, price),
    onPaperDragPreview: (x, id, price) => trading.onDragPreview(x, id, price),
    onPaperAction: (x, act) => trading.onAction(x, act),
    onCrosshair: syncCrosshair,
    onTimeRange: (x, range) => syncTimeRange(x, range),
    onSymbol: (x, full) => chartChanged('symbol', x, full),
    onTimeframe: (x, tf) => chartChanged('interval', x, tf),
    onToolChange: (x, tool) => { if (x === activeView) setToolUI(tool); },
    onDrawingHistory: (x) => { if (x === activeView) syncDrawingHistory(); },
    onMaximize: (x) => setMaximized(maximized === x ? null : x),
    onPopout: popout,
    onSearch: (x) => { setActive(x); openSymbolSearch(x); },
    onEditScript: (x, id) => { if (id) editor.edit(id); },
    onSettings: (x) => (x?.source === 'OANDA' ? openOandaKey() : openSettings('data')),
    onChartSettings: (x, tab) => { setActive(x); settingsDialog.open(tab || 'symbol', x); },
    onDrawingTrade: (x, d, side) => { setActive(x); trading.orderDrawer?.open({ drawing: d, side }); },
    onDrawingSync: (x, d) => { if (x === activeView) trading.orderDrawer?.syncFromDrawingIfLinked(x, d); },
    onBuySellClick: (x, side) => { setActive(x); trading.orderDrawer?.open({ side }); },
    onLogChange: (x) => { if (x === activeView) syncHeader(); },
    onCreateAlert: (x, price) => openAlertDialog(x.state.symbol, price, x.effectivePrecision?.() ?? x.meta.precision),
    onEditAlertLine: (x, id) => { setActive(x); openAlertLineDialog(id); },
  });
  v.setAlerts(alerts.items);
  return v;
}

function newChartState() {
  const base = activeView?.state || ws.charts[0] || normalizeChartState();
  return cloneChartState(base, { symbol: base.symbol, compares: [] });
}

function applyLayout(id) {
  const layout = layoutOf(id);
  ws.layout = layout.id;
  while (ws.charts.length < layout.n) ws.charts.push(newChartState());
  while (views.length > layout.n) {
    const v = views.pop();
    if (v === activeView) activeView = null;
    v.destroy();
  }
  const sync = syncSettings();
  const refView = activeView;
  const refRange = sync.time ? refView?.visibleUtcRange() : null;
  const refReplayLead = sync.replay ? (sessionView?.replay ? sessionView : refView?.replay ? refView : views.find((x) => x.replay)) : null;
  for (let i = views.length; i < layout.n; i++) {
    const v = createView(ws.charts[i]);
    ws.charts[i] = v.state;
    if (refRange) {
      v._pendingVisibleUtc = refRange;
      v._awaitingTimeSync = true;
    }
    views.push(v);
    if (refReplayLead?.session) {
      v.beginSession({ ...refReplayLead.session, symbol: v.state.symbol, tf: v.state.tf, cursor: refReplayLead.replayCursor() });
    } else {
      v.load();
    }
  }
  chartsEl.dataset.layout = layout.id;
  paneSizes = validSizes(layout, savedSizes[layout.id]);
  renderPanes();
  setMaximized(null);
  setActive(views[Math.min(ws.active, layout.n - 1)], true);
  if (sync.time && views.length > 1) {
    const r = activeView?.visibleUtcRange();
    for (const v of views) {
      if (v === activeView) continue;
      if (r && !v.loading && v.bars.length) { v._awaitingTimeSync = false; v.syncToUtcRange(r); }
      else v._awaitingTimeSync = true;
    }
  }
  renderLayoutMenu();
  saveWorkspace();
}

// --- Chart workspaces: Backtest | Live ------------------------------------------------
// Each workspace is a full set of charts, kept under its own storage key, so changing the
// symbol or layout on one never moves the other.
function syncChartModeUI() {
  document.body.dataset.chartMode = chartMode;
  for (const b of document.querySelectorAll('[data-chart-mode]')) {
    const on = b.dataset.chartMode === chartMode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  }
}

function switchChartMode(next) {
  const mode = next === 'live' ? 'live' : 'backtest';
  if (mode === chartMode) { syncChartModeUI(); return; }
  persistWorkspace(chartMode);
  if (tester.isOpen) tester.close();
  if (marketHeatmap.isOpen) marketHeatmap.close();
  sessionView = null;
  for (const v of views) v.destroy();
  views.length = 0;
  activeView = null;
  chartMode = mode;
  setChartMode(mode); // keeps the dashboard's Backtesting / Live Trade switch in step
  ws = loadWorkspace(mode, false);
  applyLayout(ws.layout);
  syncChartModeUI();
  replayDock?.setMode(mode);
  applyMt5(lastMt5);
  fitHeader();
}

// --- Pane sizes ------------------------------------------------------------------------
// Panes are placed from layouts.js as fractions of the chart area (CSS turns them into
// positions), with a divider on every edge between panes. Dragging one resizes the panes on
// either side; double-clicking it makes that split equal again. Sizes are saved per layout.
const storedSizes = store.get('layoutSizes', null);
const savedSizes = storedSizes && typeof storedSizes === 'object' && !Array.isArray(storedSizes) ? storedSizes : {};
let paneSizes = [];
let splitEls = [];

function placeBox(el, r) {
  for (const k of ['x', 'y', 'w', 'h']) el.style.setProperty(`--${k}`, +r[k].toFixed(6));
}

function renderPanes() {
  const layout = layoutOf(ws.layout);
  paneRects(layout, paneSizes).forEach((r, i) => {
    const el = views[i]?.el;
    if (!el) return;
    placeBox(el, r);
    // The 1px line between panes is the gap on their right and bottom edges.
    el.style.setProperty('--gx', r.x + r.w < 0.9999 ? '1px' : '0px');
    el.style.setProperty('--gy', r.y + r.h < 0.9999 ? '1px' : '0px');
  });
  const list = dividers(layout, paneSizes);
  if (list.length !== splitEls.length || list.some((d, i) => splitEls[i].dataset.split !== d.id || splitEls[i].dataset.axis !== d.axis)) {
    for (const el of splitEls) el.remove();
    splitEls = list.map((d) => {
      const el = document.createElement('div');
      el.className = 'split';
      el.dataset.split = d.id;
      el.dataset.axis = d.axis;
      el.title = t('app.split');
      chartsEl.append(el);
      return el;
    });
  }
  list.forEach((d, i) => placeBox(splitEls[i], d));
}

function saveSizes() {
  if (POPOUT) return;
  savedSizes[ws.layout] = sizesEntry(layoutOf(ws.layout), paneSizes);
  store.set('layoutSizes', savedSizes);
}

chartsEl.addEventListener('pointerdown', (e) => {
  const el = e.target.closest?.('.split');
  if (!el || e.button !== 0) return;
  const layout = layoutOf(ws.layout);
  const d = dividers(layout, paneSizes).find((x) => x.id === el.dataset.split);
  if (!d) return;
  e.preventDefault();
  const along = d.axis === 'x' ? 'clientX' : 'clientY';
  const r = chartsEl.getBoundingClientRect();
  const box = { w: r.width, h: r.height };
  const from = e[along], start = d.axis === 'x' ? d.x * box.w : d.y * box.h;
  let at = from, frame = 0;
  // One update per frame: the charts resize (and redraw) as the panes change size.
  const apply = () => {
    frame = 0;
    paneSizes = moveDivider(layout, paneSizes, d.id, start + at - from, box);
    renderPanes();
  };
  const move = (ev) => { at = ev[along]; if (!frame) frame = requestAnimationFrame(apply); };
  const up = (ev) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    if (ev.type === 'pointerup') at = ev[along];
    cancelAnimationFrame(frame);
    apply();
    el.classList.remove('on');
    delete document.body.dataset.resizing;
    saveSizes();
  };
  try { el.setPointerCapture(e.pointerId); } catch { /* not a live pointer (synthetic events) */ }
  el.classList.add('on');
  document.body.dataset.resizing = d.axis;
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
});

chartsEl.addEventListener('dblclick', (e) => {
  const el = e.target.closest?.('.split');
  if (!el) return;
  paneSizes = resetSplit(layoutOf(ws.layout), paneSizes, el.dataset.split);
  renderPanes();
  saveSizes();
});

function setActive(v, force = false) {
  if (!v || (v === activeView && !force)) return;
  if (activeView && activeView !== v) {
    if (activeView.replay?.playing && syncSettings().replay) activeView.pauseReplay();
    activeView.cancelDrawing();
    activeView.setTool('cursor');
  }
  activeView = v;
  ws.active = views.indexOf(v);
  for (const x of views) x.setActive(x === v && views.length > 1);
  syncHeader();
  syncStatus();
  syncTitle();
  watchlistList.setActive(v.state.symbol);
  marketsList.setActive(v.state.symbol);
  setToolUI(v.drawings.tool);
  newsPanel.syncSymbol();
  optionsPanel.syncSymbol();
  tester.setView(v);
  trading.onViewChange(v);
  replayDock?.sync();
  saveWorkspace();
}

function setMaximized(v) {
  maximized = v;
  chartsEl.classList.toggle('has-max', !!v);
  for (const x of views) x.el.classList.toggle('max', x === v);
}

/** Mirror the crosshair (by real time) on the other charts. */
function syncCrosshair(src, param) {
  if ((views.length < 2 && !syncChannel) || !syncSettings().crosshair) return;
  if (param.point && param.time != null) {
    crosshairOwner = src;
    const utc = src.utcAt(param.time);
    for (const v of views) if (v !== src) v.showCrosshairAt(utc);
    syncChannel?.postMessage({ kind: 'crosshair', value: utc });
  } else if (crosshairOwner === src) {
    crosshairOwner = null;
    for (const v of views) if (v !== src) v.showCrosshairAt(null);
    syncChannel?.postMessage({ kind: 'crosshair', value: null });
  }
}

function popout(v) {
  const url = `${location.pathname}?popout=1#c=${encodeURIComponent(b64encode(JSON.stringify(v.state)))}`;
  const w = window.open(url, '_blank', 'popup=yes,width=1100,height=720');
  if (!w) toast(t('app.popupBlocked'));
}

// --- Sync across charts (Layout menu) ------------------------------------------------
// When the active chart's symbol, timeframe, time range, crosshair or replay changes and that kind
// of sync is on, every other chart follows, including pop-out windows (through a BroadcastChannel).
const syncSettings = () => (POPOUT ? { ...DEFAULT_SYNC, ...store.get('workspace', null)?.sync } : ws.sync);
const syncChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('tradereplay-sync') : null;
let following = false;
let syncingTime = false;
let syncingReplay = false;

function syncTimeRange(src, range, broadcast = true) {
  if (syncingTime || !range || !syncSettings().time) return;
  syncingTime = true;
  try {
    for (const v of views) if (v !== src) v.syncToUtcRange(range);
    if (broadcast) syncChannel?.postMessage({ kind: 'time', value: range });
  } finally {
    syncingTime = false;
  }
}

function syncReplayAcross(src, event, payload) {
  if (syncingReplay || views.length < 2 || !syncSettings().replay) return;
  syncingReplay = true;
  try {
    if (event === 'clock' || event === 'bar' || event === 'start' || event === 'resume') {
      const clock = src.replay?.clock;
      if (Number.isFinite(clock)) {
        for (const v of views) {
          if (v === src) continue;
          if (v.replay) {
            if (v.replay.playing) v.pauseReplay();
            v.setReplayClock(clock);
          } else if (!v.loading && v.bars.length && !v._startingSyncReplay) {
            v._startingSyncReplay = true;
            Promise.resolve(v.startReplayAt(clock, { step: src.replay?.step })).finally(() => { v._startingSyncReplay = false; });
          }
        }
      }
    } else if (event === 'pause') {
      for (const v of views) if (v !== src && v.replay?.playing) v.pauseReplay();
    } else if (event === 'stop' || event === 'cancel') {
      for (const v of views) if (v !== src && (v.replay || v.replayPick || v.session)) v.stopReplay();
    } else if (event === 'step') {
      for (const v of views) if (v !== src) v.setReplayStep(payload);
    } else if (event === 'rate') {
      for (const v of views) if (v !== src) v.setReplayRate(payload);
    }
  } finally {
    syncingReplay = false;
  }
}

function followAll(kind, value, src) {
  following = true; // the charts that follow must not broadcast in turn
  try {
    for (const v of views) {
      if (v === src) continue;
      if (kind === 'symbol') v.setSymbol(value); else v.setTimeframe(value);
    }
  } finally {
    following = false;
  }
}

function chartChanged(kind, v, value) {
  if (following || v !== activeView || !syncSettings()[kind]) return;
  followAll(kind, value, v);
  syncChannel?.postMessage({ kind, value });
}

if (syncChannel) {
  syncChannel.onmessage = (e) => {
    const { kind, value } = e.data || {};
    if ((kind === 'symbol' || kind === 'interval') && syncSettings()[kind]) followAll(kind, value, null);
    else if (kind === 'time' && syncSettings().time) syncTimeRange(null, value, false);
    else if (kind === 'crosshair' && syncSettings().crosshair) {
      for (const v of views) v.showCrosshairAt(value ?? null);
    }
  };
}

function setSync(kind, on) {
  ws.sync = { ...ws.sync, [kind]: on };
  saveWorkspace();
  renderLayoutMenu();
  if (!on || !activeView) {
    if (kind === 'crosshair' && !on) for (const v of views) v.showCrosshairAt(null);
    return;
  }
  // Turning it on brings every chart in line with the active one right away.
  if (kind === 'symbol') chartChanged('symbol', activeView, activeView.state.symbol);
  if (kind === 'interval') chartChanged('interval', activeView, activeView.state.tf);
  if (kind === 'time') {
    const range = activeView.visibleUtcRange();
    if (range) syncTimeRange(activeView, range);
  }
  if (kind === 'replay') {
    const lead = activeView.replay ? activeView : views.find((v) => v.replay);
    if (lead) syncReplayAcross(lead, 'start');
  }
}

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

// Timeframes (js/timeframe-ui.js): favourite buttons + ▾ menu, and the "Change interval" box
// that typing a number opens.
const tfBar = new TimeframeBar($('#tf-group'), {
  getTf: () => activeView?.state.tf,
  setTf: (id) => activeView?.setTimeframe(id),
  onResize: () => fitHeader(),
});
const intervalBox = new IntervalBox({
  apply: (id) => activeView?.setTimeframe(id),
  search: (text) => search.open('open', text),
});

$('#chart-type').innerHTML = CHART_TYPES.map(([k, label]) => `<option value="${k}">${label}</option>`).join('');

$('#ext-btn').addEventListener('click', () => {
  extendedHours.on = !extendedHours.on;
  // Reload intraday stock charts with (or without) pre/post-market bars.
  for (const v of views) {
    if (v.source === 'YAHOO' && !tfById(v.state.tf).daily) v.load();
  }
  syncHeader();
  toast(extendedHours.on ? t('app.ext.on') : t('app.ext.off'));
});

// 24/5: the overnight session as candles too (US stocks, with an Alpaca key). It adds to extended
// hours, so turning it on turns those on as well.
$('#night-btn').addEventListener('click', () => {
  const on = !(extendedHours.on && overnightHours.on);
  overnightHours.on = on;
  if (on) extendedHours.on = true;
  for (const v of views) {
    if (v.source === 'YAHOO' && !tfById(v.state.tf).daily) v.load();
  }
  syncHeader();
  toast(on ? t('app.night.on') : t('app.night.off'));
});

/**
 * Hides header button labels, a group at a time, until every button fits (rather than fixed
 * breakpoints, which break whenever a button is added or fonts differ).
 */
const topbar = $('.topbar');
const HEADER_STEPS = ['hdr-1', 'hdr-2', 'hdr-3', 'hdr-4', 'hdr-5', 'hdr-6'];
// If icons alone still don't fit, these move into the "⋯" menu, right-most first. The symbol,
// timeframes and chart type always stay on the bar.
const OVERFLOW = ['fullscreen-btn', 'wl-btn', 'shot-btn', 'pop-btn', 'theme-btn', 'settings-btn', 'price-line-btn', 'log-btn', 'ext-btn',
  'redo-btn', 'undo-btn',
  'layout-btn', 'alert-btn', 'hm-btn', 'st-btn', 'tr-btn', 'rp-btn', 'op-btn', 'nw-btn', 'sc-btn', 'ed-btn', 'ind-btn', 'hm-flow-btn', 'compare-btn'];
const moreBtn = $('#more-btn');
const moreMenu = $('#more-menu');
const overflows = () => topbar.scrollWidth > topbar.clientWidth;
const shown = (el) => el.offsetParent !== null;
function fitHeader() {
  topbar.classList.remove(...HEADER_STEPS, 'hdr-7', 'hdr-8');
  for (const el of topbar.querySelectorAll('.ovf')) el.classList.remove('ovf');
  moreBtn.hidden = true;
  for (const c of HEADER_STEPS) {
    if (!overflows()) break;
    topbar.classList.add(c);
  }
  if (overflows()) {
    moreBtn.hidden = false;
    for (const id of OVERFLOW) {
      if (!overflows()) break;
      const b = document.getElementById(id);
      if (b && shown(b)) b.classList.add('ovf'); // ones already hidden (Ext off, pop-out window...) stay out of the menu
    }
    if (overflows()) topbar.classList.add('hdr-7'); // phones: only the active timeframe (the ▾ lists them all)
    if (overflows()) topbar.classList.add('hdr-8'); // ultra-narrow viewports: condense mode switcher, symbol & chart type
    // Still overflowing (<= 360px)? Move chart-type into the overflow menu rather than clipping #more-btn.
    if (overflows()) {
      const ct = document.getElementById('chart-type');
      if (ct && shown(ct)) ct.classList.add('ovf');
    }
    // No divider left dangling before the spacer or another divider.
    for (const d of topbar.querySelectorAll('.divider')) {
      let n = d.nextElementSibling;
      while (n && !shown(n)) n = n.nextElementSibling;
      if (!n || n.matches('.divider, .spacer')) d.classList.add('ovf');
    }
  }
  if (moreBtn.hidden) moreMenu.hidden = true;
  else if (!moreMenu.hidden) renderMoreMenu();
}

const moreLabel = (b) => b.querySelector('span')?.textContent.trim() || b.title.split(/[:(：（]/)[0].trim() || b.textContent.trim();
function renderMoreMenu() {
  const ct = document.getElementById('chart-type');
  const items = OVERFLOW.toReversed().map((id) => document.getElementById(id))
    .filter((b) => b && b.classList.contains('ovf'))
    .map((b) => {
      const item = document.createElement('button');
      item.className = `more-item${b.classList.contains('on') ? ' on' : ''}`;
      item.dataset.for = b.id;
      item.disabled = b.disabled;
      item.title = b.title;
      item.setAttribute('role', 'menuitem');
      const icon = document.createElement('span');
      icon.className = 'more-icon';
      icon.append(...[...b.querySelectorAll('svg')].map((s) => s.cloneNode(true)));
      const label = document.createElement('span');
      label.textContent = moreLabel(b);
      item.append(icon, label);
      return item;
    });
  if (ct?.classList.contains('ovf')) {
    const row = document.createElement('div');
    row.className = 'more-item more-select-row';
    const lbl = document.createElement('span');
    lbl.textContent = ct.title || 'Chart type';
    const sel = document.createElement('select');
    sel.className = 'select more-select';
    sel.setAttribute('aria-label', ct.getAttribute('aria-label') || 'Chart type');
    for (const o of ct.options) sel.append(o.cloneNode(true));
    sel.value = ct.value;
    sel.addEventListener('change', () => {
      ct.value = sel.value;
      ct.dispatchEvent(new Event('change', { bubbles: true }));
      moreMenu.hidden = true;
    });
    row.append(lbl, sel);
    items.unshift(row);
  }
  moreMenu.replaceChildren(...items);
}
moreBtn.addEventListener('click', () => {
  if (!moreMenu.hidden) { moreMenu.hidden = true; return; }
  renderMoreMenu();
  openMenu(moreMenu, moreBtn);
});
moreMenu.addEventListener('click', (e) => {
  const item = e.target.closest('[data-for]');
  if (!item) return;
  moreMenu.hidden = true;
  document.getElementById(item.dataset.for).click();
});
new ResizeObserver(fitHeader).observe(topbar);
document.fonts?.ready.then(fitHeader);

function syncDrawingHistory() {
  for (const [id, enabled] of [['undo-btn', activeView?.drawings.canUndo], ['redo-btn', activeView?.drawings.canRedo]]) {
    const el = document.getElementById(id);
    if (el) el.disabled = !enabled;
    const item = moreMenu.querySelector(`[data-for="${id}"]`);
    if (item) item.disabled = !enabled;
  }
}

let orderFlowMenu = null;
function syncHeader() {
  syncDrawingHistory();
  const v = activeView;
  if (!v) return;
  $('#symbol-ticker').textContent = v.ticker;
  tfBar.sync(v.state.tf); // highlights it, adding a button if it isn't a favourite
  // Extended hours only matter for stocks on intraday timeframes.
  const intraday = !tfById(v.state.tf).daily;
  $('#ext-btn').hidden = !(v.source === 'YAHOO' && intraday);
  $('#ext-btn').classList.toggle('on', extendedHours.on);
  // 24/5 only where the server can add the overnight session (a US stock or ETF, with an Alpaca key).
  $('#night-btn').hidden = !(v.source === 'YAHOO' && intraday && typeof v.meta?.overnight === 'boolean');
  $('#night-btn').classList.toggle('on', extendedHours.on && overnightHours.on);
  $('#chart-type').value = v.state.chartType;
  orderFlowMenu?.refresh?.();
  queueMicrotask(fitHeader);
  $('#log-btn').classList.toggle('on', v.state.logScale);
  const plBtn = document.getElementById('price-line-btn');
  if (plBtn) plBtn.classList.toggle('on', getChartSettings().scalesAndLines?.symbolLabel === 'valueLine');
  $('#rp-btn').classList.toggle('on', !!(v.replay || v.replayPick));
  $('#rp-btn').title = v.replay || v.replayPick ? t('app.hdr.rpExit') : t('app.hdr.rpTip');
  const src = SOURCES[v.source];
  $('#source').textContent = v.source === 'FORMULA' ? t('formula.sourceNote')
    : src?.crypto
    ? t('app.src.crypto', { name: src.name })
    : v.source === 'VCI'
      ? t('app.src.vci')
      : modeNow === 'static'
        ? t('app.src.static')
        : t('app.src.yahoo');
}

// ---------------------------------------------------------------------------
// Data sources (static site vs optional server) and settings
// ---------------------------------------------------------------------------

let modeNow = null;
const IS_DESKTOP = navigator.userAgent.includes('Electron');
const settingsModal = $('#settings-modal');

function syncDataMode() {
  const btn = $('#data-mode');
  btn.hidden = !modeNow;
  if (modeNow === 'server') btn.textContent = IS_DESKTOP ? t('app.mode.desktop') : t('app.mode.server');
  else btn.textContent = settings.tdKey ? t('app.mode.tdKey') : t('app.mode.cryptoOnly');
  btn.classList.toggle('warn', modeNow === 'static' && !settings.tdKey);
}

// Language: "System default", then each language under its own name (so anyone can find theirs).
$('#set-lang').innerHTML = `<option value="">${esc(t('app.set.langSystem'))}</option>`
  + LANGUAGES.map((l) => `<option value="${l.id}">${esc(l.name)}</option>`).join('');

/** Settings, at the Alpaca key (the history section appears once the app's server has answered). */
async function openAlpacaKey() {
  openSettings();
  for (let k = 0; k < 30 && $('#set-history').hidden; k++) await new Promise((r) => setTimeout(r, 100));
  const input = $('#set-alpaca-id');
  if ($('#set-history').hidden || !input) return;
  input.scrollIntoView({ block: 'center' });
  input.focus();
}

function openOandaKey() {
  openSettings();
  const input = $('#set-oanda-token');
  if (!input) return;
  input.scrollIntoView({ block: 'center' });
  input.focus();
}

// A key added or removed (history-ui.js): stock charts whose history ran out try again, and the
// Strategy Tester's date ranges are tested again with it.
window.addEventListener('tradereplay:alpaca', () => {
  for (const v of views) v.alpacaKeyChanged();
  tester.resetRanges();
});
window.addEventListener('tradereplay:oanda', () => {
  for (const v of views) v.oandaKeyChanged();
});

function populateDataSourcesForm() {
  openHistorySettings(); // downloaded history: only with the app's own server
  openOandaSettings();
  $('#set-lang').value = savedLang() ?? '';
  const tz = $('#set-tz');
  tz.value = settings.chartTimeZone;
  if (!tz.value) tz.value = 'exchange';
  // "(UTC+2) Madrid": how far each zone is from UTC right now.
  for (const o of tz.options) {
    o.dataset.label ??= o.textContent;
    const suffix = o.value === 'utc' ? '' : utcSuffix(o.value);
    o.textContent = suffix ? `(${suffix}) ${o.dataset.label}` : o.dataset.label;
  }
  $('#set-future-bars').value = settings.futureBars;
  $('#set-td-key').value = settings.tdKey;
  $('#set-td-rate').value = settings.tdRate;
  $('#set-api').value = settings.apiBase;
  $('#set-status').textContent = '';
  $('#set-updates-row').hidden = !IS_DESKTOP;
  $('#set-updates').checked = store.get('updateCheck', true) !== false;
  // The running version, for bug reports (the desktop app and `npm start`; a static site has no server to ask).
  const ver = $('#set-version');
  ver.hidden = true;
  if (modeNow === 'server') {
    fetch(apiUrl('api/health')).then((r) => r.json()).then((j) => {
      if (j?.version) { ver.textContent = t('app.set.version', { version: j.version }); ver.hidden = false; }
    }).catch(() => {});
  }
  $('#set-status').className = 'form-note set-status';
  // The Twelve Data key is only for the static website; with a server (the desktop app, `npm start`) nothing needs a key.
  const isStatic = modeNow !== 'server';
  $('#set-static').hidden = !isStatic;
  $('#set-adv').hidden = !isStatic;
  $('#set-test').hidden = !isStatic;
  const storage = workspaceStorageStatus();
  $('#set-mode').textContent = `${storage.state === 'error' ? 'Save needs attention' : 'Workspace saved on this device'} · ${storage.location}${storage.error ? ` · ${storage.error}` : ''}`;
  openProxySettings(isStatic);
}

const settingsDialog = new SettingsDialog(settingsModal, {
  onOpenDataSources: () => populateDataSourcesForm(),
});

function openSettings(tab = 'data') {
  settingsDialog.open(tab, activeView);
  if (tab === 'data') {
    const isStatic = modeNow !== 'server';
    (isStatic ? $('#set-td-key') : $('#set-lang'))?.focus();
  }
}

onChartSettingsChange((cs) => {
  for (const v of views) v.applyChartSettings();
  const plBtn = document.getElementById('price-line-btn');
  if (plBtn) plBtn.classList.toggle('on', cs?.scalesAndLines?.symbolLabel === 'valueLine');
  newsPanel.applyEventPrefs();
  trading?.refresh?.();
});

// Network proxy: a setting of the desktop app itself (desktop/preload.cjs). A website goes through
// whatever proxy the browser uses, and `npm start` through the one in its TRADEREPLAY_PROXY variable.
const desktopApi = window.tradereplayDesktop || null;
let proxyLoaded = null;

async function openProxySettings(isStatic) {
  $('#set-proxy').hidden = !desktopApi;
  $('#set-proxy-web').hidden = !!desktopApi;
  $('#set-proxy-web').textContent = isStatic ? t('app.proxy.webStatic') : t('app.proxy.webServer');
  proxyLoaded = null;
  if (!desktopApi) return;
  const p = await desktopApi.getProxy().catch(() => null);
  if (!p) { $('#set-proxy').hidden = true; return; }
  proxyLoaded = p;
  $('#set-proxy-mode').value = p.mode;
  $('#set-proxy-server').value = p.server;
  syncProxyRow();
  showProxyNow(p);
}

function showProxyNow(p) {
  $('#set-proxy-now').textContent = p.active && p.active !== 'direct'
    ? t('app.proxy.now', { proxy: p.active }) : p.mode === 'off' ? '' : t('app.proxy.direct');
}

function syncProxyRow() {
  $('#set-proxy-row').hidden = $('#set-proxy-mode').value !== 'manual';
}

$('#set-proxy-mode').addEventListener('change', () => {
  syncProxyRow();
  if ($('#set-proxy-mode').value === 'manual') $('#set-proxy-server').focus();
});

// Why the desktop app can't use a proxy comes in English (lib/proxy.mjs): shown in the UI language.
const PROXY_ERRORS = {
  'Enter the proxy as host:port, e.g. 127.0.0.1:7890.': 'app.proxy.err.empty',
  'That isn\'t a proxy address. Use host:port, e.g. 127.0.0.1:7890.': 'app.proxy.err.invalid',
  'The proxy address needs a host.': 'app.proxy.err.host',
  'Enter only the proxy\'s host and port, no path.': 'app.proxy.err.path',
  'Add the proxy\'s port, e.g. 127.0.0.1:7890.': 'app.proxy.err.port',
  'Proxies that need a password aren\'t supported. Use a local proxy app, or "Use system proxy".': 'app.proxy.err.auth',
};
function proxyError(msg) {
  if (!msg) return t('app.proxy.failed');
  if (PROXY_ERRORS[msg]) return t(PROXY_ERRORS[msg]);
  const type = /^Unsupported proxy type "(.*)"\. Use http:\/\/, https:\/\/ or socks5:\/\/\.$/.exec(msg);
  return type ? t('app.proxy.err.scheme', { type: type[1] }) : msg;
}

/** Saves a changed proxy setting; false (with the reason shown) if it can't be used. */
async function saveProxySettings() {
  if (!desktopApi || !proxyLoaded) return true;
  const next = { mode: $('#set-proxy-mode').value, server: $('#set-proxy-server').value.trim() };
  if (next.mode === proxyLoaded.mode && next.server === proxyLoaded.server) return true;
  const r = await desktopApi.setProxy(next).catch((e) => ({ ok: false, error: e.message }));
  if (r?.ok) return true;
  const status = $('#set-status');
  status.textContent = proxyError(r?.error);
  status.className = 'form-note set-status bad';
  if (next.mode === 'manual') $('#set-proxy-server').focus();
  return false;
}

$('#settings-btn').addEventListener('click', () => settingsDialog.open(undefined, activeView));
$('#data-mode').addEventListener('click', () => openSettings('data'));
// A pop-out or another window changed the chart clock or future bars: reload it.
addEventListener('storage', (e) => { if (e.key === 'tradereplay.chartTimeZone' || e.key === 'tradereplay.futureBars') location.reload(); });
$('#set-test').addEventListener('click', async () => {
  const status = $('#set-status');
  const key = $('#set-td-key').value.trim();
  if (!key) { status.textContent = t('app.set.pasteKey'); status.className = 'form-note set-status bad'; return; }
  status.textContent = t('app.set.checking');
  status.className = 'form-note set-status';
  try {
    const u = await tdCheckKey(key);
    status.textContent = t('app.set.keyWorks', { plan: u.plan_category || t('app.set.plan'), used: u.current_usage ?? 0, limit: u.plan_limit ?? '?' });
    status.className = 'form-note set-status ok';
  } catch (e) {
    status.textContent = t('app.set.keyFailed', { error: e.message });
    status.className = 'form-note set-status bad';
  }
});
$('#settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!(await saveProxySettings())) return;
  settings.set('tdKey', $('#set-td-key').value.trim());
  settings.set('tdRate', Math.max(1, Math.round(Number($('#set-td-rate').value) || 8)));
  settings.set('apiBase', $('#set-api').value.trim());
  settings.set('chartTimeZone', $('#set-tz').value);
  settings.set('futureBars', futureBarsSetting($('#set-future-bars').value));
  setLang($('#set-lang').value || null); // '' = follow the system
  settingsModal.hidden = true;
  location.reload(); // simplest way to reconnect every chart with the new sources
});

// ---------------------------------------------------------------------------
// Setups file: export everything to one file, import it on another computer (js/setups.js)
// ---------------------------------------------------------------------------

const setupsChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('wickline-setups') : null;
const IMPORTED_FLAG = 'tradereplay.setupsImported'; // sessionStorage: the notice after the reload

/** Stops every save of a setup in this window and reloads it with the imported ones. */
function reloadWithImportedSetups() {
  blockWrites(isSetupKey);
  clearTimeout(saveTimer);
  // A pop-out keeps its own chart in the address; the main window's #s=…&tf= would override the imported chart.
  if (!POPOUT) history.replaceState(null, '', `${location.pathname}${location.search}`);
  location.reload();
}
// Another window imported setups: stop saving this window's old ones, and show the new ones.
setupsChannel?.addEventListener('message', (e) => { if (e.data === 'imported') reloadWithImportedSetups(); });

function setupsStatus(text, cls = '') {
  const status = $('#set-status');
  status.textContent = text;
  status.className = `form-note set-status${cls ? ` ${cls}` : ''}`;
}

$('#set-export').addEventListener('click', () => {
  clearTimeout(saveTimer);
  persistWorkspace(); // the charts as they are now, not as of the last save
  const now = new Date();
  const name = setupsFileName(now);
  downloadFile(name, JSON.stringify(setupsFile({ data: collectSetups(), appVersion: appVersion() || null, now })), 'application/json');
  setupsStatus(t('app.set.setupsExported', { file: name }), 'ok');
});

const importInput = $('#set-import-file');
$('#set-import').addEventListener('click', () => importInput.click());
importInput.addEventListener('change', async () => {
  const file = importInput.files?.[0];
  importInput.value = ''; // the same file can be picked again
  if (!file) return;
  setupsStatus('');
  if (file.size > SETUPS_MAX_BYTES) { setupsStatus(t('app.set.setupsBig'), 'bad'); return; }
  let read;
  try {
    read = readSetupsFile(await file.text());
  } catch (err) {
    const key = { big: 'app.set.setupsBig', newer: 'app.set.setupsNewer', empty: 'app.set.setupsEmpty' }[err?.code] || 'app.set.setupsBad';
    setupsStatus(t(key), 'bad');
    return;
  }
  const date = new Date(read.exported).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
  let ask = t('app.set.setupsAsk', { file: file.name.slice(0, 80), date });
  if (read.skipped) ask += ` ${t('app.set.setupsSkipped', { count: read.skipped })}`;
  if (!await askConfirm(ask, { ok: t('app.set.setupsReplace') })) return;
  setupsChannel?.postMessage('imported'); // pop-outs stop saving before the new setups land, then reload
  try {
    replaceSetups(read.data);
  } catch {
    setupsStatus(t('app.set.setupsFull'), 'bad'); // the old setups were put back
    return;
  }
  try { sessionStorage.setItem(IMPORTED_FLAG, '1'); } catch { /* no notice then */ }
  settingsModal.hidden = true;
  reloadWithImportedSetups();
});

try {
  if (sessionStorage.getItem(IMPORTED_FLAG)) {
    sessionStorage.removeItem(IMPORTED_FLAG);
    setTimeout(() => toast(t('app.set.setupsImported'), 3500), 300);
  }
} catch { /* no sessionStorage */ }

function syncStatus() {
  const s = activeView?.status || 'connecting';
  $('#status').className = `status ${s}`;
  $('#status-text').textContent = STATUS_TEXT[s] || s;
}

function syncTitle() {
  const v = activeView;
  if (!v) return;
  const last = v.lastBar;
  const prev = v.bars[v.bars.length - 2];
  if (!last || !v.feed) { document.title = `${v.ticker} · Backframe`; return; } // loading or failed
  if (v.replay) { document.title = t('app.titleReplay', { ticker: v.ticker, price: v.formatPrice(last.close) }); return; }
  const pct = prev ? ((last.close - prev.close) / prev.close) * 100 : 0;
  document.title = `${v.ticker} ${v.formatPrice(last.close)} ${pct >= 0 ? '▲' : '▼'}${fixed(Math.abs(pct), 2)}% · Backframe`;
}

let toastTimer;
function toast(msg, ms = 2400) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

$('#chart-type').addEventListener('change', (e) => activeView?.setChartType(e.target.value));
$('#log-btn').addEventListener('click', () => activeView?.setLogScale(!activeView.state.logScale));
$('#price-line-btn')?.addEventListener('click', () => {
  const cur = getChartSettings();
  const on = cur.scalesAndLines?.symbolLabel === 'valueLine';
  setChartSettings({
    ...cur,
    scalesAndLines: { ...cur.scalesAndLines, symbolLabel: on ? 'value' : 'valueLine' },
  }, { persist: true });
});
$('#undo-btn').addEventListener('click', () => activeView?.undoDrawing());
$('#redo-btn').addEventListener('click', () => activeView?.redoDrawing());
$('#shot-btn').addEventListener('click', () => activeView?.screenshot());
$('#chart-mode').addEventListener('click', (e) => {
  const b = e.target.closest('[data-chart-mode]');
  if (b) switchChartMode(b.dataset.chartMode);
});
$('#chart-mode').addEventListener('keydown', (e) => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  const buttons = [...e.currentTarget.querySelectorAll('[data-chart-mode]')];
  if (buttons.length < 2) return;
  e.preventDefault();
  const at = buttons.indexOf(document.activeElement);
  const next = e.key === 'Home' ? 0
    : e.key === 'End' ? buttons.length - 1
      : (Math.max(0, at) + (e.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
  buttons[next].focus();
  buttons[next].click();
});
document.addEventListener('tradereplay:chartmode', (e) => switchChartMode(e.detail?.mode));
document.addEventListener('tradereplay:mt5', (e) => applyMt5(e.detail));
$('#pop-btn').addEventListener('click', () => activeView && popout(activeView));
$('#compare-btn').addEventListener('click', () => search.open('compare'));
$('#wl-btn').addEventListener('click', () => {
  document.body.classList.toggle(window.innerWidth > 900 ? 'wl-closed' : 'wl-open');
});

// Theme: light/dark FX Replay Obsidian & Electric Blue palette (js/theme.js)
function syncThemeColor(mode = currentMode()) {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', mode === 'light' ? '#F5F6FA' : '#0A0B0E');
}
function applyTheme(name) {
  document.documentElement.dataset.theme = name;
  store.set('theme', name);
  syncThemeColor(name);
  applyAppearance();
}
syncThemeColor();
$('#theme-btn').addEventListener('click', () => applyTheme(currentMode() === 'light' ? 'dark' : 'light'));

const getNativeFullscreenElement = () => (
  document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || document.msFullscreenElement
);
const isPseudoFs = () => document.documentElement.classList.contains('is-pseudo-fs');
let pseudoFsTipShown = false;

function dispatchFsResize() {
  window.dispatchEvent(new Event('resize'));
  requestAnimationFrame(() => {
    fitHeader();
    window.dispatchEvent(new Event('resize'));
  });
}

function enterPseudoFullscreen() {
  document.documentElement.classList.add('is-pseudo-fs', 'is-fullscreen');
  syncFullscreen();
  dispatchFsResize();
  const isIos = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone = !!window.navigator.standalone || window.matchMedia?.('(display-mode: standalone)')?.matches;
  if (isIos && !isStandalone && !pseudoFsTipShown) {
    pseudoFsTipShown = true;
    toast('Full screen active. Tip: Share → Add to Home Screen hides Safari bars.', 4500);
  }
}

function exitPseudoFullscreen() {
  document.documentElement.classList.remove('is-pseudo-fs', 'is-fullscreen');
  syncFullscreen();
  dispatchFsResize();
}

function toggleFullscreen() {
  const doc = document;
  const docEl = doc.documentElement;
  const nativeEl = getNativeFullscreenElement();
  if (!nativeEl && !isPseudoFs()) {
    const req = docEl.requestFullscreen || docEl.webkitRequestFullscreen || docEl.mozRequestFullScreen || docEl.msRequestFullscreen;
    if (req) {
      try {
        const res = req.call(docEl);
        if (res && typeof res.then === 'function') {
          res.catch(() => enterPseudoFullscreen());
        } else {
          // Safari/WebKit may return undefined; fall back if native fullscreen did not engage.
          setTimeout(() => {
            if (!getNativeFullscreenElement() && !isPseudoFs()) enterPseudoFullscreen();
          }, 300);
        }
      } catch {
        enterPseudoFullscreen();
      }
    } else {
      enterPseudoFullscreen();
    }
    return;
  }
  if (nativeEl) {
    const exit = doc.exitFullscreen || doc.webkitExitFullscreen || doc.mozCancelFullScreen || doc.msExitFullscreen;
    if (exit) {
      try { Promise.resolve(exit.call(doc)).catch(() => exitPseudoFullscreen()); } catch { exitPseudoFullscreen(); }
    }
  }
  if (isPseudoFs()) exitPseudoFullscreen();
}

function syncFullscreen() {
  const docEl = document.documentElement;
  const nativeFs = !!getNativeFullscreenElement();
  if (nativeFs) docEl.classList.remove('is-pseudo-fs');
  const pseudoFs = isPseudoFs();
  const isFs = nativeFs || pseudoFs;
  docEl.classList.toggle('is-fullscreen', isFs);
  const label = isFs ? t('app.hdr.fullscreenExit') : t('app.hdr.fullscreen');
  for (const btn of [$('#fullscreen-btn'), document.querySelector('[data-fxr-act="fullscreen"]'), moreMenu.querySelector('[data-for="fullscreen-btn"]')]) {
    if (!btn) continue;
    btn.classList.toggle('on', isFs);
    btn.title = label;
    btn.setAttribute('aria-label', label);
  }
  const fab = $('#fs-exit-fab');
  if (fab) fab.hidden = !pseudoFs;
}

$('#fullscreen-btn')?.addEventListener('click', toggleFullscreen);
$('#fs-exit-fab')?.addEventListener('click', toggleFullscreen);
['fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange', 'MSFullscreenChange'].forEach((ev) => {
  document.addEventListener(ev, syncFullscreen);
});
syncFullscreen();

applyAppearance();

// Layout picker
const layoutMenu = $('#layout-menu');
orderFlowMenu = initOrderFlowMenu({
  button: $('#hm-flow-btn'),
  menu: $('#hm-flow-menu'),
  getView: () => activeView,
});
function renderLayoutMenu() {
  const sync = ws.sync || DEFAULT_SYNC;
  const linked = sync.symbol || sync.interval || sync.time || sync.replay;
  $('#layout-btn').innerHTML = `${layoutIcon(ws.layout)}<span>${esc(t('app.hdr.layout'))}</span>${linked ? `<i class="sync-dot" title="${esc(t('app.layout.synced'))}"></i>` : ''}`;
  $('#layout-btn').title = linked ? t('app.hdr.layoutTipSynced') : t('app.hdr.layoutTip');
  const check = (kind, label, hint) => `<label class="menu-check" title="${esc(hint)}">
      <input type="checkbox" data-sync="${kind}"${sync[kind] ? ' checked' : ''}><span>${esc(label)}</span></label>`;
  // One row per chart count, a button for each shape.
  const counts = [...new Set(LAYOUTS.map((l) => l.n))];
  layoutMenu.innerHTML = `<div class="menu-title">${esc(t('app.charts'))}</div>`
    + counts.map((n) => `<div class="layout-row"><span class="layout-n">${n}</span>${LAYOUTS.filter((l) => l.n === n).map((l) => `
      <button class="layout-pick${l.id === ws.layout ? ' on' : ''}" data-layout="${l.id}" title="${esc(l.title)}" aria-label="${esc(l.title)}">${layoutIcon(l.id)}</button>`).join('')}
    </div>`).join('')
    + `<div class="menu-sep"></div><div class="menu-title">${esc(t('app.layout.sync'))}</div>
    ${check('symbol', t('common.symbol'), t('app.layout.syncSymbolTip'))}
    ${check('interval', t('app.hdr.timeframe'), t('app.layout.syncIntervalTip'))}
    ${check('crosshair', t('app.layout.crosshair'), t('app.layout.syncCrosshairTip'))}
    ${check('time', t('app.layout.time'), t('app.layout.syncTimeTip'))}
    ${check('replay', t('app.layout.replay'), t('app.layout.syncReplayTip'))}`
    + (POPOUT ? '' : `<div class="menu-sep"></div><div class="menu-title">${esc(t('tpl.layouts'))}</div>
    <div class="tpl-box">${savedListHtml({
      items: templates.list('layout').map((e) => ({ id: e.id, name: e.name, note: layoutOf(e.data.layout).title })),
      placeholder: t('tpl.layoutName'),
      empty: t('tpl.layoutsEmpty'),
    })}</div>`);
}

// --- Saved layouts (#43): the whole chart area under a name ------------------------------
/** Replaces every chart with the saved ones: grid, symbols, timeframes, indicators, sync and pane sizes. */
function loadSavedLayout(entry) {
  const d = entry.data;
  const layout = layoutOf(d.layout);
  const charts = (Array.isArray(d.charts) ? d.charts : []).slice(0, 8)
    .filter((s) => s && typeof s === 'object').map((s) => cloneChartState(normalizeChartState(s)));
  if (!charts.length) return;
  setMaximized(null);
  for (const v of views.splice(0)) v.destroy();
  activeView = null;
  crosshairOwner = null;
  ws.charts = charts;
  ws.active = Math.max(0, Math.min(Number.isInteger(d.active) ? d.active : 0, layout.n - 1));
  ws.sync = { ...DEFAULT_SYNC, ...(d.sync && typeof d.sync === 'object' ? d.sync : {}) };
  if (d.sizes && typeof d.sizes === 'object') { savedSizes[layout.id] = d.sizes; store.set('layoutSizes', savedSizes); }
  applyLayout(layout.id);
  toast(t('tpl.layoutLoaded', { name: entry.name }));
}

bindSavedList(layoutMenu, {
  onApply: (id) => {
    const e = templates.get('layout', id);
    layoutMenu.hidden = true;
    if (e) loadSavedLayout(e);
  },
  onDelete: async (id) => {
    const e = templates.get('layout', id);
    if (e && await askConfirm(t('tpl.confirmDelete', { name: e.name }))) { templates.remove('layout', id); renderLayoutMenu(); }
  },
  onSave: async (name) => {
    const old = templates.find('layout', name);
    if (old && !await askConfirm(t('tpl.confirmReplace', { name: old.name }), { ok: t('tpl.replace'), danger: false })) return;
    const snap = layoutSnapshot({ ...ws, charts: views.map((v) => v.state) }, sizesEntry(layoutOf(ws.layout), paneSizes));
    const saved = templates.save('layout', name, snap);
    renderLayoutMenu();
    if (saved) toast(t('tpl.layoutSaved', { name: saved.name }));
  },
});

function openMenu(menu, anchor, { above = false, side = false } = {}) {
  menu.hidden = false;
  const r = anchor.getBoundingClientRect();
  if (side) {
    menu.style.left = `${r.right + 4}px`;
    menu.style.top = `${Math.min(r.top, window.innerHeight - menu.offsetHeight - 8)}px`;
  } else {
    menu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = above ? `${r.top - menu.offsetHeight - 4}px` : `${r.bottom + 4}px`;
  }
}

$('#layout-btn').addEventListener('click', () => {
  if (!layoutMenu.hidden) { layoutMenu.hidden = true; return; }
  const b = $('#layout-btn');
  openMenu(layoutMenu, b.classList.contains('ovf') ? moreBtn : b); // picked from the "⋯" menu
});
layoutMenu.addEventListener('click', (e) => {
  const b = e.target.closest('[data-layout]');
  if (!b) return;
  layoutMenu.hidden = true;
  applyLayout(b.dataset.layout);
});
layoutMenu.addEventListener('change', (e) => {
  const kind = e.target.dataset?.sync;
  if (kind) setSync(kind, e.target.checked);
});

document.addEventListener('mousedown', (e) => {
  for (const [menu, owner] of [[layoutMenu, '#layout-btn'], [toolMenu, '[data-more]'], [moreMenu, '#more-btn']]) {
    if (!menu.hidden && !menu.contains(e.target) && !e.target.closest(owner)) menu.hidden = true;
  }
});

// ---------------------------------------------------------------------------
// Drawing toolbar (grouped, with flyouts)
// ---------------------------------------------------------------------------

const toolMenu = $('#tool-menu');
const groupTool = store.get('toolGroups', {});
const currentOf = (g) => (g.tools.includes(groupTool[g.id]) ? groupTool[g.id] : g.tools[0]);
const toolTitle = (id) => `${TOOLS[id].label}${TOOL_KEYS[id] ? ` (${TOOL_KEYS[id]})` : ''}`;
const favoriteTools = new FavoriteToolsState();
const favoriteBar = new FavoriteToolsBar(chartsEl, { state: favoriteTools, icons: TOOL_ICONS, titleOf: toolTitle, onSelect: selectTool });
// Movable replay controls: backtest chart only (see CHART_FEATURES in chart-mode.js).
const replayDock = new ReplayDock(chartsEl, {
  getView: () => activeView,
  mode: chartMode,
  isEnabled: (mode) => hasChartFeature(mode, 'replayDock'),
});
favoriteTools.onChange((kind) => { if (kind === 'tools') syncFavoriteButtons(); });

function syncFavoriteButtons() {
  for (const button of toolMenu.querySelectorAll('[data-favorite]')) {
    const id = button.dataset.favorite;
    const on = favoriteTools.has(id);
    const title = t(on ? 'draw.favorites.remove' : 'draw.favorites.add', { tool: TOOLS[id].label });
    button.classList.toggle('on', on);
    button.classList.toggle('fav', on);
    button.classList.toggle('active', on);
    button.setAttribute('aria-pressed', String(on));
    button.setAttribute('aria-label', title);
    button.title = title;
  }
}

function renderToolbar() {
  $('#toolbar').innerHTML = TOOL_GROUPS.map((g) => {
    const tool = currentOf(g);
    const moreLabel = g.label ? `More ${g.label}` : esc(t('app.tool.more'));
    return `<div class="tool-group" data-group="${g.id}">
      <button data-tool="${tool}" title="${toolTitle(tool)}" aria-label="${TOOLS[tool].label}">${toolIcon(tool)}</button>
      ${g.tools.length > 1 ? `<button class="tool-more" data-more="${g.id}" title="${moreLabel}" aria-label="${moreLabel}"></button>` : ''}
    </div>`;
  }).join('') + `<div class="tool-sep"></div>
    <button id="magnet-btn" class="${magnetMode === 'off' ? '' : 'on'}" title="${esc(MAGNET_LABEL[magnetMode])}" aria-label="${esc(MAGNET_LABEL[magnetMode])}">${magnetIcon(magnetMode)}</button>
    <button id="clear-drawings" title="${esc(t('app.tool.clearAll'))}" aria-label="${esc(t('app.tool.clearAll'))}">${svg(`<path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" ${S}/>`)}</button>`;
  setToolUI(activeView?.drawings.tool || 'cursor');
}

function setToolUI(tool) {
  document.querySelectorAll('#toolbar [data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === tool));
  favoriteBar.setActive(tool);
  const selectors = new Set(['cursor', 'pointer', 'dot']);
  for (const v of views) v.chartEl.classList.toggle('drawing', v === activeView && !selectors.has(tool));
}

function selectTool(tool) {
  const g = TOOL_GROUPS.find((x) => x.tools.includes(tool));
  if (g && currentOf(g) !== tool) {
    groupTool[g.id] = tool;
    store.set('toolGroups', groupTool);
    renderToolbar();
  }
  if (tool === 'emojiMarker') {
    const anchor = document.querySelector('#toolbar [data-group="text"]') || $('#toolbar');
    if (anchor) {
      openEmojiPicker(anchor, (emoji) => {
        if (activeView?.drawings) activeView.drawings._nextEmoji = emoji;
        activeView?.setTool('emojiMarker');
        setToolUI('emojiMarker');
        toast(`Selected ${emoji} — click chart to place`);
      });
    }
  } else {
    closeEmojiPicker();
  }
  activeView?.setTool(tool);
  setToolUI(tool);
}

/** Magnet button: off → weak → strong → off, for every chart (new charts read the saved mode). */
function cycleMagnet() {
  magnetMode = MAGNET_MODES[(MAGNET_MODES.indexOf(magnetMode) + 1) % MAGNET_MODES.length];
  store.set('magnet', magnetMode);
  for (const v of views) v.drawings.setMagnet(magnetMode);
  renderToolbar();
  toast(MAGNET_LABEL[magnetMode]);
}

const TOOL_HINTS = {
  trend: 'Draw a diagonal support or resistance line between two points.',
  ray: 'Draw a line starting at one point and extending infinitely right.',
  extended: 'Draw a trendline extending infinitely in both directions.',
  hline: 'Mark a horizontal price level across the entire chart.',
  vline: 'Mark a vertical time line for a key session or event.',
  channel: 'Draw parallel trendlines to frame price channels.',
  fib: 'Plot Fibonacci retracement levels between swing high and low.',
  rect: 'Highlight a consolidation zone, order block, or demand/supply box.',
  measure: 'Measure price delta, percentage change, and bars between two points.',
  long: 'Plan a long trade with entry, stop-loss, target, and R:R ratio.',
  short: 'Plan a short trade with entry, stop-loss, target, and R:R ratio.',
  emojiMarker: 'Open the categorized emoji picker and pin reactions onto bars.',
  text: 'Place an editable text note directly on the chart.',
  avwap: 'Anchor Volume Weighted Average Price from any chosen bar.',
  vprofile: 'Plot volume distribution across price levels inside a range.',
};

$('#toolbar').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || !activeView) return;
  if (b.dataset.more) {
    const g = TOOL_GROUPS.find((x) => x.id === b.dataset.more);
    const cur = activeView?.drawings.tool || 'cursor';
    const renderRow = (id) => `<div class="dm-item${id === cur ? ' on' : ''}">
      <button type="button" class="dm-pick" data-pick="${id}">${toolIcon(id)}<span class="dm-label">${esc(TOOLS[id].label)}</span>${TOOL_KEYS[id] ? `<kbd class="dm-key">${esc(TOOL_KEYS[id])}</kbd>` : ''}</button>
      <button type="button" class="dm-info" data-info="${id}" title="${esc(TOOL_HINTS[id] || TOOLS[id].label)}" aria-label="About ${esc(TOOLS[id].label)}">i</button>
      <button type="button" class="dm-star" data-favorite="${id}"><svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M12 3.5l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.8l-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"/></svg></button>
    </div>`;
    const renderRows = (ids, heading = '') => {
      if (!ids.length) return `<div class="dm-section">No matching tools</div>`;
      return `${heading ? `<div class="dm-section">${esc(heading)}</div>` : ''}${ids.map(renderRow).join('')}`;
    };
    const renderGrouped = (q) => {
      if (!q) return renderRows(g.tools, g.label);
      return TOOL_GROUPS.map((grp) => {
        const hits = grp.tools.filter((id) => TOOLS[id].label.toLowerCase().includes(q) || id.toLowerCase().includes(q));
        return hits.length ? renderRows(hits, grp.label) : '';
      }).join('') || `<div class="dm-section">No matching tools</div>`;
    };
    toolMenu.innerHTML = `<div class="tool-menu-search"><input type="search" id="tool-search-input" placeholder="Search all tools..." autocomplete="off"></div><div id="tool-menu-list">${renderGrouped('')}</div>`;
    syncFavoriteButtons();
    openMenu(toolMenu, b.closest('.tool-group'), { side: true });
    const searchEl = toolMenu.querySelector('#tool-search-input');
    searchEl?.addEventListener('input', () => {
      const q = searchEl.value.trim().toLowerCase();
      toolMenu.querySelector('#tool-menu-list').innerHTML = renderGrouped(q);
      syncFavoriteButtons();
    });
    return;
  }
  if (b.dataset.tool) selectTool(b.dataset.tool);
  if (b.id === 'magnet-btn') cycleMagnet();
  if (b.id === 'clear-drawings') {
    if (!activeView.drawings.items.length) { toast(t('app.tool.none')); return; }
    const view = activeView;
    askConfirm(t('app.tool.confirmClear', { ticker: view.ticker }), { ok: t('common.remove') })
      .then((yes) => { if (yes && !view.destroyed) view.clearDrawings(); });
  }
});
toolMenu.addEventListener('click', (e) => {
  const star = e.target.closest('[data-favorite]');
  if (star) { e.stopPropagation(); favoriteTools.toggle(star.dataset.favorite); return; }
  const info = e.target.closest('[data-info]');
  if (info) {
    e.stopPropagation();
    const id = info.dataset.info;
    toast(`${TOOLS[id]?.label || id}: ${TOOL_HINTS[id] || 'Select and click on the chart to draw.'}`);
    return;
  }
  const b = e.target.closest('[data-pick]');
  if (!b) return;
  toolMenu.hidden = true;
  selectTool(b.dataset.pick);
});

// ---------------------------------------------------------------------------
// Indicators dialog (built-ins by category + your scripts)
// ---------------------------------------------------------------------------

const indModal = $('#ind-modal');
let indCat = 'All'; // a category id (English), also 'All', 'My scripts' and 'Community'
const catLabel = (c) => (c === 'All' ? t('common.all') : c === 'My scripts' ? t('app.ind.mine')
  : c === 'Community' ? t('app.ind.community') : c === 'Templates' ? t('tpl.indicators') : categoryLabel(c));

function renderIndicatorList() {
  const f = $('#ind-search').value.trim().toLowerCase();
  const cats = ['All', ...CATEGORIES, 'My scripts', 'Community', 'Templates'];
  $('#ind-cats').innerHTML = cats.map((c) => {
    const count = c === 'All' ? Object.keys(INDICATORS).length : c === 'My scripts' ? scriptStore.list().length
      : c === 'Community' ? (communityCount() ?? '') : c === 'Templates' ? templates.list('indicators').length
        : Object.values(INDICATORS).filter((d) => d.category === c).length;
    return `<button data-cat="${esc(c)}" class="${c === indCat ? 'on' : ''}">${esc(catLabel(c))}<small>${count}</small></button>`;
  }).join('');

  if (indCat === 'Community') {
    $('#ind-list').innerHTML = communityHtml(f);
    return;
  }
  if (indCat === 'Templates') {
    $('#ind-list').innerHTML = indicatorTemplatesHtml(f);
    return;
  }
  const match = (name, extra = '') => !f || name.toLowerCase().includes(f) || extra.toLowerCase().includes(f);
  let html = '';
  if (indCat === 'My scripts' || (indCat === 'All' && f)) {
    const scripts = scriptStore.list().filter((s) => match(s.name)).sort((a, b) => a.name.localeCompare(b.name));
    if (indCat === 'My scripts') {
      html += `<button class="ind-item ind-new" data-new="1"><span class="ind-name">${esc(t('app.ind.newScript'))}</span>
        <span class="ind-desc">${esc(t('app.ind.newScriptDesc'))}</span></button>`;
    }
    html += scripts.map((s) => `<div class="ind-item ind-script" data-script="${esc(s.id)}" role="button" tabindex="0">
        <span class="ind-name">${esc(s.name)}</span><span class="ind-desc">${esc(!s.community ? t('app.ind.yourScript') : isOfficial(s.community) ? t('app.ind.official')
          : t('app.ind.fromCommunity', { author: authorLabel(s.community) }))}</span>
        <button class="ind-edit" data-edit="${esc(s.id)}">${esc(t('common.edit'))}</button></div>`).join('');
    if (indCat === 'My scripts' && !scripts.length) html += `<div class="sr-empty">${esc(t('app.ind.noScripts'))}</div>`;
  }
  if (indCat !== 'My scripts') {
    html += Object.entries(INDICATORS)
      .filter(([, d]) => (indCat === 'All' || d.category === indCat) && match(d.name, `${d.short} ${d.description}`))
      .map(([key, d]) => `<button class="ind-item" data-type="${key}">
          <span class="ind-name">${esc(d.name)}</span>
          <span class="ind-desc">${esc(d.description)}${d.overlay ? '' : esc(t('app.ind.separatePane'))}</span>
        </button>`).join('');
  }
  $('#ind-list').innerHTML = html || `<div class="sr-empty">${esc(t('app.ind.noMatches'))}</div>`;
}

const rerenderIndicators = () => { if (!indModal.hidden) renderIndicatorList(); };

// --- Indicator templates (#43): a chart's indicators and strategies under a name -----------
/** Short names of a template's indicators, e.g. "Vol, EMA, RSI". */
function templateIndicatorNames(data) {
  const names = (Array.isArray(data?.indicators) ? data.indicators : []).map((i) => (i?.type === 'script'
    ? scriptStore.get(i.scriptId)?.name || t('app.ind.script')
    : INDICATORS[i?.type]?.short || INDICATORS[i?.type]?.name || '')).filter(Boolean);
  const text = names.join(', ');
  return text.length > 120 ? `${text.slice(0, 119)}…` : text;
}

function indicatorTemplatesHtml(filter) {
  const items = templates.list('indicators').filter((e) => !filter || e.name.toLowerCase().includes(filter))
    .map((e) => ({ id: e.id, name: e.name, note: templateIndicatorNames(e.data) }));
  return `<div class="tpl-box tpl-ind"><p class="pop-note">${esc(t('tpl.indHint'))}</p>${savedListHtml({
    items, placeholder: t('tpl.indName'), empty: t(filter ? 'app.ind.noMatches' : 'tpl.indEmpty'),
  })}</div>`;
}

bindSavedList($('#ind-list'), {
  onApply: (id) => {
    const e = templates.get('indicators', id);
    if (!e || !activeView) return;
    const { indicators, activeStrategy } = indicatorsFromTemplate(e.data);
    activeView.setIndicators(indicators, activeStrategy);
    indModal.hidden = true;
    toast(t('tpl.indApplied', { name: e.name }));
  },
  onDelete: async (id) => {
    const e = templates.get('indicators', id);
    if (e && await askConfirm(t('tpl.confirmDelete', { name: e.name }))) { templates.remove('indicators', id); renderIndicatorList(); }
  },
  onSave: async (name) => {
    if (!activeView) return;
    if (!activeView.state.indicators.length) { toast(t('tpl.indNone')); return; }
    const old = templates.find('indicators', name);
    if (old && !await askConfirm(t('tpl.confirmReplace', { name: old.name }), { ok: t('tpl.replace'), danger: false })) return;
    const saved = templates.save('indicators', name, indicatorTemplateOf(activeView.state));
    renderIndicatorList();
    if (saved) toast(t('tpl.indSaved', { name: saved.name }));
  },
});

function openIndicators() {
  indModal.hidden = false;
  $('#ind-search').value = '';
  renderIndicatorList();
  $('#ind-search').focus();
  loadCommunity({ onDone: rerenderIndicators }); // for the Community count
}

$('#ind-btn').addEventListener('click', openIndicators);
let indSearchTimer = 0; // re-render once typing pauses, not on every key
$('#ind-search').addEventListener('input', () => { clearTimeout(indSearchTimer); indSearchTimer = setTimeout(renderIndicatorList, 100); });
$('#ind-cats').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cat]');
  if (!b) return;
  indCat = b.dataset.cat;
  renderIndicatorList();
  if (indCat === 'Community') loadCommunity({ onDone: rerenderIndicators });
});
indModal.addEventListener('mousedown', (e) => { if (e.target === indModal) indModal.hidden = true; });
indModal.querySelector('.close').addEventListener('click', () => { indModal.hidden = true; });

/** Community list clicks: sort/filter, publish, retry, code, like, update, or add to the chart. */
async function onCommunityClick(e) {
  const target = e.target;
  const sort = target.closest('[data-cm-sort]'), kind = target.closest('[data-cm-kind]');
  if (sort || kind) { setCommunityView({ sort: sort?.dataset.cmSort, kind: kind?.dataset.cmKind }); renderIndicatorList(); return true; }
  if (target.closest('[data-cm-retry]')) { loadCommunity({ refresh: true, onDone: rerenderIndicators }); renderIndicatorList(); return true; }
  if (target.closest('[data-cm-publish]')) {
    indModal.hidden = true;
    editor.open();
    editor.print('info', t('app.ind.publishHint'));
    return true;
  }
  const like = target.closest('[data-cm-like]');
  if (like) { const s = communityEntry(like.dataset.cmLike); if (s) window.open(likeUrl(s), '_blank', 'noopener'); return true; }
  const code = target.closest('[data-cm-code]');
  if (code) {
    const s = communityEntry(code.dataset.cmCode);
    if (!s) return true;
    try {
      const copy = installedCopy(s);
      if (copy) { indModal.hidden = true; editor.edit(copy.id); return true; }
      const text = await fetchCommunityCode(s);
      indModal.hidden = true;
      if (await editor.confirmDiscard()) editor.loadTemplate({ name: t('app.ind.nameBy', { name: s.name, author: authorLabel(s) }), code: text });
      editor.open();
    } catch (err) { toast(err.message); }
    return true;
  }
  const upd = target.closest('[data-cm-update]');
  const row = target.closest('[data-comm]');
  if (!upd && !row) return false;
  const s = communityEntry(upd ? upd.dataset.cmUpdate : row.dataset.comm);
  if (!s) return true;
  if (upd && !await askConfirm(t('app.ind.confirmUpdate', { name: s.name }), { ok: t('comm.update') })) return true;
  try {
    const id = await installCommunity(s, { update: !!upd });
    if (upd) { toast(t('app.ind.updated', { name: s.name })); renderIndicatorList(); return true; }
    if (!activeView) return true;
    if (!activeView.hasScript(id)) activeView.addScript(id);
    indModal.hidden = true;
    toast(t('app.ind.addedBy', { name: s.name, author: authorLabel(s) }));
  } catch (err) { toast(err.message); }
  return true;
}

$('#ind-list').addEventListener('click', async (e) => {
  if (indCat === 'Community' && await onCommunityClick(e)) return;
  if (!activeView) return;
  const edit = e.target.closest('[data-edit]');
  if (edit) { indModal.hidden = true; editor.edit(edit.dataset.edit); return; }
  if (e.target.closest('[data-new]')) {
    indModal.hidden = true;
    if (await editor.confirmDiscard()) editor.loadTemplate(TEMPLATES[0]);
    editor.open();
    return;
  }
  const script = e.target.closest('[data-script]');
  if (script) {
    activeView.addScript(script.dataset.script);
    indModal.hidden = true;
    toast(t('app.ind.added', { name: scriptStore.get(script.dataset.script)?.name || t('app.ind.script') }));
    return;
  }
  const item = e.target.closest('[data-type]');
  if (!item) return;
  const added = activeView.addIndicator(item.dataset.type);
  indModal.hidden = true;
  toast(added ? t('app.ind.added', { name: INDICATORS[item.dataset.type].name }) : t('app.ind.volumeOn'));
});

// ---------------------------------------------------------------------------
// Script editor
// ---------------------------------------------------------------------------

const editor = new ScriptEditor({ getView: () => activeView, toast });
$('#ed-btn').addEventListener('click', () => editor.toggle());

// Paper trading and bar replay.
const trading = new TradingPanel({
  getView: () => activeView,
  getViews: () => views,
  toast,
  onPick: (full) => activeView?.setSymbol(full),
  evaluate: !POPOUT,
});
$('#tr-btn').addEventListener('click', () => trading.toggle());
$('#rp-btn').addEventListener('click', () => {
  const v = activeView;
  if (!v || chartMode !== 'backtest') return;
  if (v.replay || v.replayPick) v.stopReplay();
  else if (!v.startReplayPick()) toast(t('app.rp.wait'));
  syncHeader();
});

const tester = new StrategyTester({ getView: () => activeView, toast, browseStrategies: openIndicators, alpacaKey: openAlpacaKey });
const marketHeatmap = new HeatmapPanel({ onPick: full => {
  marketHeatmap.close();
  activeView?.setSymbol(full);
} });
$('#st-btn').addEventListener('click', () => {
  if (chartMode !== 'backtest') return;
  if (marketHeatmap.isOpen) marketHeatmap.close();
  tester.toggle();
});
$('#hm-btn').addEventListener('click', () => {
  if (tester.isOpen) tester.close();
  marketHeatmap.toggle();
});
onAppearanceChange(() => tester.applyTheme());

// Screener: rows open on the active chart.
const screener = new Screener({
  onPick: (full) => activeView?.setSymbol(full),
  getActiveSymbol: () => activeView?.state.symbol.replace(/^YAHOO:/, ''),
});
$('#sc-btn').addEventListener('click', () => screener.toggle());

// News: tickers open on the active chart; the symbol tab follows the active chart.
const newsPanel = new NewsPanel({
  onPick: (full) => activeView?.setSymbol(full),
  getActiveSymbol: () => activeView?.state.symbol,
});
$('#nw-btn').addEventListener('click', () => newsPanel.toggle());

// Options: the option chain of the active chart's symbol; a contract opens its own chart there.
const optionsPanel = new OptionsPanel({
  onPick: (full) => activeView?.setSymbol(full),
  getActiveSymbol: () => activeView?.state.symbol,
});
$('#op-btn').addEventListener('click', () => optionsPanel.toggle());
scriptStore.onChange(() => { if (!indModal.hidden) renderIndicatorList(); });

// ---------------------------------------------------------------------------
// Side panel: watchlist, markets, alerts
// ---------------------------------------------------------------------------

// Several named watchlists (public/js/watchlist.js), one shown at a time: "watchlists" holds them
// all, "watchlistActive" the shown one's id. A list saved before there were several ("watchlist",
// with its collapsed sections in "watchlistCollapsed") becomes the first one, unchanged. Those two
// keys keep a copy of the shown list, so an older version of the app still opens it.
const loaded = loadWatchlists({
  lists: store.get('watchlists', null),
  active: store.get('watchlistActive', null),
  legacy: store.get('watchlist', null),
  legacyCollapsed: store.get('watchlistCollapsed', []),
  fallback: DEFAULT_WATCHLIST,
  firstName: t('wl.list.numbered', { n: 1 }),
});
let watchLists = loaded.lists;
let activeListId = loaded.active;
const shownList = () => watchLists.find((l) => l.id === activeListId) || watchLists[0];
// The shown list: symbols and section headings in order; its collapsed sections by name.
let watchSymbols = shownList().list;
const collapsedSections = new Set(shownList().collapsed);
function saveWatchlists() {
  store.set('watchlists', watchLists);
  store.set('watchlistActive', activeListId);
  store.set('watchlist', watchSymbols);
  store.set('watchlistCollapsed', [...collapsedSections]);
}
const saveCollapsed = () => {
  watchLists = updateList(watchLists, activeListId, { collapsed: [...collapsedSections] });
  saveWatchlists();
};
const watchlistList = new QuoteList($('#wl-rows'), {
  onSelect: (full) => activeView?.setSymbol(full),
  onRemove: (full) => setWatchlist(watchSymbols.filter((s) => s !== full)),
  onMove: (from, to) => setWatchlist(moveEntry(watchSymbols, from, to)),
  sections: {
    onToggle: (name) => {
      if (collapsedSections.has(name)) collapsedSections.delete(name); else collapsedSections.add(name);
      saveCollapsed();
      setWatchlist(watchSymbols);
    },
    onRename: (name, to) => {
      const next = renameSection(watchSymbols, name, to);
      if (collapsedSections.delete(name)) { collapsedSections.add(next.name); saveCollapsed(); }
      setWatchlist(next.list);
    },
    onRemove: async (name) => {
      if (!await askConfirm(t('wl.confirmDeleteSection', { name }))) return;
      if (collapsedSections.delete(name)) saveCollapsed();
      setWatchlist(removeSection(watchSymbols, name));
    },
  },
  empty: t('app.wl.empty'),
  useCredits: true,
});

function setWatchlist(list) {
  watchSymbols = cleanList(list) || [];
  watchLists = updateList(watchLists, activeListId, { list: watchSymbols });
  saveWatchlists();
  watchlistList.setItems(watchSymbols.map((e) => (isSection(e)
    ? { section: sectionName(e), collapsed: collapsedSections.has(sectionName(e)) }
    : { full: e })));
  watchlistList.setActive(activeView?.state.symbol);
  marketsList.refreshStars();
}

// Markets: complete markets (every US stock and ETF, every crypto pair), curated lists, screeners.
const marketsList = new MarketBrowser($('#mk-rows'), $('#mk-count'), {
  onSelect: (full) => activeView?.setSymbol(full),
  onStar: (full) => {
    const on = watchSymbols.includes(full);
    setWatchlist(on ? watchSymbols.filter((s) => s !== full) : [...watchSymbols, full]);
    toast(on ? t('app.wl.removed', { ticker: displayTicker(full) }) : t('app.wl.added', { ticker: displayTicker(full) }));
  },
  isStarred: (full) => watchSymbols.includes(full),
});

const mkSelect = $('#mk-group');
const mkSector = $('#mk-sector');
const option = (g) => `<option value="${g.id}">${esc(g.title)}${g.items ? ` (${g.items.length})` : ''}</option>`;
function buildMarketSelect(server) {
  // Yahoo screeners need the server; on a static site the US lists are names only and
  // prices fill in from the live stream.
  const usLabel = server ? t('app.mk.complete') : t('app.mk.completeStatic');
  mkSelect.innerHTML = `
    <optgroup label="${esc(usLabel)}">${MARKET_GROUPS.filter((g) => g.universe).map(option).join('')}</optgroup>
    <optgroup label="${esc(t('app.mk.popular'))}">${MARKET_GROUPS.filter((g) => g.items).map(option).join('')}</optgroup>
    ${server ? `<optgroup label="${esc(t('app.mk.screeners'))}">${MARKET_GROUPS.filter((g) => g.screener).map(option).join('')}</optgroup>` : ''}`;
  mkSelect.value = store.get('marketGroup', 'all:us-stocks');
  if (!mkSelect.value) mkSelect.value = 'all:us-stocks';
}
buildMarketSelect(false);

// Popular ETFs first in the full ETF list (the source has no size or volume data).
const ETF_POPULAR = new Map((MARKET_GROUPS.find((g) => g.id === 'etfs')?.items || [])
  .map((it, i, a) => [it.full, a.length - i + 1e6]));
const universeCache = new Map(); // id -> { t, rows }

async function universeRows(id) {
  const hit = universeCache.get(id);
  if (hit && Date.now() - hit.t < 10 * 60 * 1000) return hit.rows;
  let rows = await loadUniverse(id);
  if (id === 'us-etfs') rows = rows.map((r) => ({ ...r, rank: ETF_POPULAR.get(r.full) || 0 }));
  universeCache.set(id, { t: Date.now(), rows });
  return rows;
}

let marketsSeq = 0;
let marketsLoaded = null;
async function loadMarketGroup() {
  const g = MARKET_GROUPS.find((x) => x.id === mkSelect.value) || MARKET_GROUPS[0];
  store.set('marketGroup', g.id);
  marketsLoaded = g.id;
  const seq = ++marketsSeq;
  $('#mk-filter').value = '';
  marketsList.filter = '';
  marketsList.sector = '';
  mkSector.hidden = true;
  const done = (rows) => {
    if (seq !== marketsSeq) return;
    marketsList.setRows(rows);
    const sectors = g.filterLabel ? marketsList.sectors() : [];
    mkSector.hidden = sectors.length < 2;
    mkSector.innerHTML = `<option value="">${esc(g.filterLabel || t('common.all'))}</option>`
      + sectors.map(([s, n]) => `<option value="${esc(s)}">${esc(sectorName(s))} (${n.toLocaleString(locale)})</option>`).join('');
    marketsList.setActive(activeView?.state.symbol);
  };
  if (g.items) {
    done(g.items.map((it, i, a) => ({ ...it, ticker: displayTicker(it.full), rank: a.length - i })));
    return;
  }
  marketsList.setMessage(g.universe ? t('app.mk.loading', { list: lang === 'en' ? g.title.toLowerCase() : g.title }) : t('common.loading'));
  try {
    if (g.universe) {
      done(await universeRows(g.universe));
    } else {
      const r = await fetch(apiUrl(`api/yahoo/screener?id=${encodeURIComponent(g.screener)}`));
      const rows = await r.json();
      if (!r.ok) throw new Error(rows?.error || t('common.error'));
      done(rows.map((q, i, a) => ({
        full: `YAHOO:${q.symbol}`, ticker: q.symbol, name: q.name, price: q.price, change: q.change, precision: q.precision, rank: a.length - i,
      })));
    }
  } catch (e) {
    if (seq === marketsSeq) marketsList.setMessage(t('app.mk.failed', { error: e.message }));
  }
}
mkSelect.addEventListener('change', loadMarketGroup);
mkSector.addEventListener('change', () => marketsList.setSector(mkSector.value));
$('#mk-sort').addEventListener('change', (e) => marketsList.setSort(e.target.value));
let filterTimer;
$('#mk-filter').addEventListener('input', (e) => {
  clearTimeout(filterTimer);
  filterTimer = setTimeout(() => marketsList.setFilter(e.target.value), 120);
});
$('#mk-filter').addEventListener('keydown', (e) => e.stopPropagation());

function showTab(tab) {
  store.set('sideTab', tab);
  document.querySelectorAll('.side-tabs [data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  document.querySelectorAll('.side-panel').forEach((p) => { p.hidden = p.dataset.panel !== tab; });
  if (tab === 'markets') {
    if (marketsLoaded !== mkSelect.value) loadMarketGroup();
    else marketsList.resume();
  } else {
    marketsList.stop(); // don't stream quotes for a hidden list
  }
}
document.querySelector('.side-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab]');
  if (b) showTab(b.dataset.tab);
});
$('#wl-add').addEventListener('click', () => search.open('add'));
$('#wl-sec-add').addEventListener('click', () => {
  const { list, name } = addSection(watchSymbols, t('wl.newSection'));
  setWatchlist(list);
  watchlistList.el.scrollTop = watchlistList.el.scrollHeight;
  watchlistList.editSection(name); // type its name right away
});
$('#wl-browse').addEventListener('click', () => showTab('markets'));

// Several watchlists (#55): pick one, add, rename (in place of the picker) and delete (never the last).
const listPicker = $('#wl-list');
const listName = $('#wl-list-name');
function renderListPicker() {
  listPicker.innerHTML = watchLists.map((l) => `<option value="${esc(l.id)}">${esc(l.name)}</option>`).join('');
  listPicker.value = activeListId;
  $('#wl-list-del').disabled = watchLists.length < 2;
}
function showList(id) {
  if (!watchLists.some((l) => l.id === id)) return;
  activeListId = id;
  collapsedSections.clear();
  for (const name of shownList().collapsed) collapsedSections.add(name);
  watchlistList.el.scrollTop = 0;
  setWatchlist(shownList().list);
  renderListPicker();
}
function editListName() {
  listName.value = shownList().name;
  listPicker.hidden = true;
  listName.hidden = false;
  listName.focus();
  listName.select();
}
function finishListName(save) {
  if (listName.hidden) return;
  listName.hidden = true;
  listPicker.hidden = false;
  if (save) { watchLists = renameList(watchLists, activeListId, listName.value); saveWatchlists(); }
  renderListPicker();
}
listPicker.addEventListener('change', () => showList(listPicker.value));
listName.addEventListener('keydown', (e) => {
  e.stopPropagation(); // typing a name mustn't trigger the chart's shortcuts
  if (e.key === 'Enter') finishListName(true);
  if (e.key === 'Escape') finishListName(false);
});
listName.addEventListener('blur', () => finishListName(true));
$('#wl-list-new').addEventListener('click', () => {
  const next = addList(watchLists, t('wl.list.numbered', { n: watchLists.length + 1 }));
  watchLists = next.lists;
  showList(next.id);
  editListName(); // type its name right away
});
$('#wl-list-rename').addEventListener('click', editListName);
$('#wl-list-del').addEventListener('click', async () => {
  const list = shownList();
  if (watchLists.length < 2 || !await askConfirm(t('wl.list.confirmDelete', { name: list.name }))) return;
  const next = removeList(watchLists, list.id, activeListId);
  watchLists = next.lists;
  showList(next.active);
});

// The change (#91) and % change headers: high to low, low to high, then the list's own order.
// One column is sorted at a time. The view only: the saved order stays.
let watchSort = { by: 'pct', mode: null };
const sortHeads = { abs: $('#wl-sort-abs'), pct: $('#wl-sort') };
for (const [by, head] of Object.entries(sortHeads)) {
  head.addEventListener('click', () => {
    watchSort = clickSort(watchSort, by);
    watchlistList.setSort(watchSort.mode, watchSort.by);
    for (const [col, h] of Object.entries(sortHeads)) {
      const mode = col === watchSort.by ? watchSort.mode : null;
      if (mode) h.dataset.sort = mode; else delete h.dataset.sort;
      h.querySelector('.wl-sort-arrow').textContent = mode === 'desc' ? '▼' : mode === 'asc' ? '▲' : '';
    }
  });
}

// ↑ ↓ move through the watchlist or the Markets list, whichever was clicked (or focused) last (#58).
let keyList = null; // 'watchlist' | 'markets' | null
const listOf = (el) => {
  const box = el instanceof Element ? el.closest('[data-panel], .side-tabs [data-tab]') : null;
  const which = box?.dataset.panel ?? box?.dataset.tab;
  return which === 'watchlist' || which === 'markets' ? which : null;
};
document.addEventListener('pointerdown', (e) => { keyList = listOf(e.target); }, true);
document.addEventListener('focusin', (e) => { const which = listOf(e.target); if (which) keyList = which; });
let stepTimer;
/** Moves the highlight one row (dir ±1) and opens that symbol like a click; false when no list is in play. */
function stepList(dir, repeat) {
  const list = keyList === 'markets' ? marketsList : keyList === 'watchlist' ? watchlistList : null;
  const rows = keyList === 'markets' ? $('#mk-rows') : $('#wl-rows');
  if (!list || rows.offsetParent === null) return false; // no list chosen, or it's hidden
  const full = list.step(dir);
  clearTimeout(stepTimer);
  // Holding the key flips through rows quickly; the chart loads once it settles.
  if (full && repeat) stepTimer = setTimeout(() => list.opts.onSelect(full), 150);
  else if (full) list.opts.onSelect(full);
  return true;
}

// Alerts
const alertModal = $('#alert-modal');
const alertLineModal = $('#alert-line-modal');
let alertSymbol = null;
let alertLineId = null;

function syncAlertLineFields(prefix) {
  const visible = $(`#${prefix}visible`).checked;
  $(`#${prefix}color`).disabled = !visible;
  $(`#${prefix}style`).disabled = !visible;
}

function fillAlertLineFields(prefix, value) {
  const line = alertLineStyle(value);
  $(`#${prefix}visible`).checked = line.visible;
  $(`#${prefix}color`).value = line.color;
  $(`#${prefix}style`).value = line.style;
  syncAlertLineFields(prefix);
}

function readAlertLineFields(prefix) {
  return alertLineStyle({ visible: $(`#${prefix}visible`).checked,
    color: $(`#${prefix}color`).value, style: $(`#${prefix}style`).value });
}

for (const prefix of ['al-line-', 'al-edit-line-']) {
  $(`#${prefix}visible`).addEventListener('change', () => syncAlertLineFields(prefix));
}

const alerts = new AlertManager({
  evaluate: !POPOUT,
  onTrigger: (a) => {
    const alCfg = getChartSettings().alerts;
    const what = alertText(a.condition, displayTicker(a.symbol), formatNumber(a.price, smartDecimals(a.price)));
    if (alCfg.sound !== false) chime();
    if (alCfg.toast !== false) {
      const card = document.createElement('div');
      card.className = 'alert-toast';
      card.innerHTML = `<b>🔔 ${esc(what)}</b><span>${esc(t('alert.now', { price: formatNumber(a.triggerPrice, smartDecimals(a.triggerPrice)) }))}${a.message ? ` · ${esc(a.message)}` : ''}</span><button aria-label="${esc(t('alert.dismiss'))}">×</button>`;
      card.querySelector('button').addEventListener('click', () => card.remove());
      card.addEventListener('click', (e) => { if (!e.target.closest('button')) { activeView?.setSymbol(a.symbol); card.remove(); } });
      $('#alert-toasts').prepend(card);
      setTimeout(() => card.remove(), 60000);
    }
    if (alCfg.desktop !== false && 'Notification' in window && Notification.permission === 'granted') {
      try { new Notification(`Backframe: ${what}`, { body: a.message || t('alert.notifyBody', { price: a.triggerPrice }), tag: a.id }); } catch { /* ignore */ }
    }
  },
  onChange: (items) => {
    for (const v of views) v.setAlerts(items);
    renderAlerts(items);
  },
});

function renderAlerts(items = alerts.items) {
  const active = items.filter((a) => a.active).length;
  const badge = $('#alert-count');
  badge.hidden = !active;
  badge.textContent = active;
  $('#al-rows').innerHTML = items.map((a) => {
    const price = formatNumber(a.price, smartDecimals(a.price));
    const meta = a.active ? t('alert.active') : t('alert.triggered', {
      time: new Date(a.triggeredAt).toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
      price: formatNumber(a.triggerPrice, smartDecimals(a.triggerPrice)),
    });
    return `<div class="al-row${a.active ? '' : ' done'}" data-al-sym="${esc(a.symbol)}">
      <div class="al-main"><b>${esc(displayTicker(a.symbol))}</b> ${esc(CONDITIONS[a.condition])} <b>${price}</b>
        ${a.message ? `<small>${esc(a.message)}</small>` : ''}<small class="${a.active ? 'up' : 'muted'}">${esc(meta)}</small></div>
      <div class="al-actions">
        <button data-al="line" data-id="${esc(a.id)}" title="${esc(t('alert.lineSettings'))}" aria-label="${esc(t('alert.lineSettings'))}">⚙</button>
        ${a.active ? '' : `<button data-al="rearm" data-id="${a.id}" title="${esc(t('alert.restart'))}">↻</button>`}
        <button data-al="del" data-id="${a.id}" title="${esc(t('common.delete'))}" aria-label="${esc(t('common.delete'))}">×</button>
      </div></div>`;
  }).join('') || `<div class="wl-empty">${esc(t('alert.empty'))}</div>`;
}

$('#al-rows').addEventListener('click', (e) => {
  const b = e.target.closest('[data-al]');
  if (b) {
    if (b.dataset.al === 'del') alerts.remove(b.dataset.id);
    if (b.dataset.al === 'rearm') alerts.rearm(b.dataset.id);
    if (b.dataset.al === 'line') openAlertLineDialog(b.dataset.id);
    return;
  }
  const row = e.target.closest('[data-al-sym]');
  if (row) activeView?.setSymbol(row.dataset.alSym);
});
$('#al-add').addEventListener('click', () => openAlertDialog());
$('#al-clear').addEventListener('click', () => alerts.clearTriggered());
$('#alert-btn').addEventListener('click', () => openAlertDialog());

function openAlertDialog(symbol = activeView?.state.symbol, price = null, precision = null) {
  if (!symbol) return;
  alertSymbol = symbol;
  $('#al-symbol').textContent = displayTicker(symbol);
  let p = price;
  if (p == null) {
    const v = views.find((x) => x.state.symbol === symbol && x.lastBar);
    p = v?.lastBar.close ?? watchlistList.lastPrice(symbol) ?? null;
  }
  const v = views.find((x) => x.state.symbol === symbol);
  const decimals = precision ?? (v?.effectivePrecision?.() ?? v?.meta.precision) ?? (p != null ? smartDecimals(p) : 2);
  $('#al-price').value = p != null ? Number(p).toFixed(decimals) : '';
  $('#al-msg').value = '';
  const alCfg = getChartSettings().alerts;
  fillAlertLineFields('al-line-', { visible: true, color: alCfg.defaultColor, style: alCfg.defaultStyle });
  closeAlertLineDialog();
  alertModal.hidden = false;
  $('#al-price').focus();
  $('#al-price').select();
}

$('#al-symbol').addEventListener('click', () => { alertModal.hidden = true; search.open('alert'); });
alertModal.addEventListener('mousedown', (e) => { if (e.target === alertModal) alertModal.hidden = true; });
alertModal.querySelectorAll('.close').forEach((b) => b.addEventListener('click', () => { alertModal.hidden = true; }));
$('#alert-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const price = Number($('#al-price').value);
  if (!alertSymbol || !Number.isFinite(price)) return;
  alerts.add({ symbol: alertSymbol, condition: $('#al-cond').value, price, message: $('#al-msg').value.trim(),
    line: readAlertLineFields('al-line-') });
  alertModal.hidden = true;
  toast(t('alert.set', { what: alertText($('#al-cond').value, displayTicker(alertSymbol), price) }));
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
});

function closeAlertLineDialog() {
  alertLineModal.hidden = true;
  alertLineId = null;
}

function openAlertLineDialog(id) {
  const a = alerts.items.find((x) => x.id === id);
  if (!a) return;
  alertLineId = id;
  alertModal.hidden = true;
  const precision = views.find((x) => x.state.symbol === a.symbol)?.meta.precision ?? 0;
  $('#al-edit-line-summary').textContent = `${displayTicker(a.symbol)} · ${formatNumber(a.price, Math.max(precision, smartDecimals(a.price)))}`;
  fillAlertLineFields('al-edit-line-', a.line);
  alertLineModal.hidden = false;
  $('#al-edit-line-visible').focus();
}

alertLineModal.addEventListener('mousedown', (e) => { if (e.target === alertLineModal) closeAlertLineDialog(); });
alertLineModal.querySelectorAll('.close').forEach((b) => b.addEventListener('click', closeAlertLineDialog));
$('#alert-line-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (alertLineId && !alertLineModal.hidden) alerts.updateLine(alertLineId, readAlertLineFields('al-edit-line-'));
  closeAlertLineDialog();
});

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

const search = new SymbolSearch({
  onSelect: (full, mode) => {
    if (mode === 'add') { setWatchlist([...watchSymbols, full]); toast(t('app.wl.added', { ticker: displayTicker(full) })); }
    else if (mode === 'compare') {
      if (activeView?.addCompare(full)) toast(t('app.cmp.on', { ticker: displayTicker(full) }));
      else toast(t('app.cmp.dup'));
    } else if (mode === 'alert') openAlertDialog(full);
    else if (mode === 'session') dashboard?.setSessionSymbol(full);
    else activeView?.setSymbol(full);
  },
  // A typed or pasted list (#56): each symbol through the same search, then one notice for all of them.
  onAddMany: async (tokens) => {
    const listId = activeListId;
    toast(t('wl.bulk.looking', { n: tokens.length }), 60000);
    const { found, missing } = await resolveSymbols(tokens, searchAll);
    const into = listId === activeListId ? watchSymbols : watchLists.find((l) => l.id === listId)?.list;
    if (!into) return;
    const { list, added, skipped } = addSymbols(into, found);
    if (added.length && listId === activeListId) setWatchlist(list);
    else if (added.length) { watchLists = updateList(watchLists, listId, { list }); saveWatchlists(); }
    toast(bulkAddNotice({ added: added.length, skipped, missing }), 6000);
  },
});
/** The symbol search for a chart: a formula chart's opens with its formula, to change it (#69). */
function openSymbolSearch(v = activeView) {
  const sym = v?.state.symbol;
  search.open('open', isFormula(sym) ? formulaEditText(sym) : '');
}
$('#symbol-btn').addEventListener('click', () => openSymbolSearch());

// ---------------------------------------------------------------------------
// Keyboard
// ---------------------------------------------------------------------------

const isTyping = (e) => e.target instanceof Element && !!e.target.closest('input, textarea, select, [contenteditable]');
const anyModal = () => !$('#search-modal').hidden || !indModal.hidden || !alertModal.hidden || !alertLineModal.hidden || !settingsModal.hidden;
// Allow two-finger pinch zoom only on the chart canvas, never on the outer app shell.
for (const type of ['touchstart', 'touchmove']) {
  document.addEventListener(type, (e) => {
    if (e.touches.length > 1 && !(e.target instanceof Element && e.target.closest('.chart-host, .tr-chart-engine'))) e.preventDefault();
  }, { passive: false, capture: true });
}
document.addEventListener('gesturestart', (e) => {
  if (!(e.target instanceof Element && e.target.closest('.chart-host, .tr-chart-engine'))) e.preventDefault();
}, { passive: false, capture: true });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (search.isOpen) { search.close(); return; }
    if (!indModal.hidden) { indModal.hidden = true; return; }
    if (!alertModal.hidden) { alertModal.hidden = true; return; }
    if (!alertLineModal.hidden) { closeAlertLineDialog(); return; }
    if (drawingKeyAction(e, { settingsOpen: !settingsModal.hidden }) === 'closeSettings') { settingsDialog.cancel(); return; }
    if (!layoutMenu.hidden || !toolMenu.hidden || !moreMenu.hidden) { layoutMenu.hidden = true; toolMenu.hidden = true; moreMenu.hidden = true; return; }
    if (tfBar.closeMenu()) return;
    if (settingsOpen()) { closeSettings(); return; }
    if (activeView?.cancelDrawing()) return;
    if (isPseudoFs()) { exitPseudoFullscreen(); return; }
    selectTool('cursor');
    return;
  }
  if (isTyping(e) || anyModal() || confirmOpen() || !activeView) return;
  // ↑ ↓ after clicking the watchlist or Markets: the previous / next symbol there (#58).
  if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey
    && stepList(e.key === 'ArrowDown' ? 1 : -1, e.repeat)) { e.preventDefault(); return; }
  // Drawings: delete, duplicate Ctrl+D, undo Ctrl+Z, redo Ctrl+Y or Ctrl+Shift+Z (Cmd on a Mac); see js/key-actions.js.
  const act = drawingKeyAction(e);
  if (act === 'delete' && activeView.deleteSelectedDrawing()) { e.preventDefault(); return; }
  if (act === 'duplicate' && activeView.duplicateSelectedDrawing()) { e.preventDefault(); return; }
  if (act === 'undo' && activeView.undoDrawing()) { e.preventDefault(); return; }
  if (act === 'redo' && activeView.redoDrawing()) { e.preventDefault(); return; }
  if (chartMode === 'backtest' && activeView.replay && !activeView.replayPick && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (e.key === 'ArrowRight') { activeView.pauseReplay(); activeView.replayStep(); e.preventDefault(); return; }
    if (e.key === 'ArrowDown') { activeView.toggleReplayPlay(); e.preventDefault(); return; }
  }
  if (e.altKey && e.key === 'Enter') {
    if (views.length > 1) setMaximized(maximized === activeView ? null : activeView);
    e.preventDefault();
    return;
  }
  if (e.altKey && !e.ctrlKey && !e.metaKey) {
    const k = e.key.toLowerCase();
    if (k === 'a') { openAlertDialog(); e.preventDefault(); return; }
    const tool = { t: 'trend', h: 'hline', v: 'vline', r: 'rect', f: 'fib', c: 'channel', m: 'measure', x: 'text', w: 'avwap', p: 'vprofile', arrowup: 'arrowUp', arrowdown: 'arrowDown' }[k];
    if (tool) { selectTool(tool); e.preventDefault(); }
    return;
  }
  if (e.key === '/' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); openIndicators(); return; }
  // A digit opens "Change interval" (45 → 45 minutes, then Enter); tickers
  // starting with a digit (7203.T) go on to symbol search from there. A letter opens the search.
  if (!e.ctrlKey && !e.metaKey && !e.shiftKey && /^[0-9]$/.test(e.key)) {
    e.preventDefault();
    intervalBox.open(e.key);
    return;
  }
  if (!e.ctrlKey && !e.metaKey && /^[a-z0-9^]$/i.test(e.key)) {
    e.preventDefault();
    search.open('open', e.key);
  }
});

// The status-bar clock, in the chart's clock when one is chosen (the exchange's own time is per chart).
function tickClock() {
  const zone = chosenZone();
  const now = new Date();
  const text = now.toLocaleTimeString(locale, {
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    ...(zone ? { timeZone: zone === 'utc' ? 'UTC' : zone } : {}),
  });
  const suffix = utcSuffix(zone);
  $('#clock').textContent = suffix ? `${text} ${suffix}` : text;
}
setInterval(tickClock, 1000);
tickClock();

window.addEventListener('hashchange', () => {
  if (POPOUT || !activeView || navBack?.shouldIgnoreHashChange()) return;
  const h = new URLSearchParams(location.hash.slice(1));
  if (tfIdOf(h.get('tf'))) activeView.setTimeframe(tfIdOf(h.get('tf')));
  if (h.get('s')) activeView.setSymbol(h.get('s'));
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

let ws = loadWorkspace();
renderToolbar();
setWatchlist(watchSymbols);
renderListPicker();
renderAlerts();
syncChartModeUI();
applyLayout(ws.layout);
dataMode().then((mode) => {
  modeNow = mode;
  document.body.dataset.mode = mode;
  buildMarketSelect(mode === 'server');
  syncDataMode();
  syncHeader();
  showTab(store.get('sideTab', 'markets'));
});
if (POPOUT) document.title = `${activeView.ticker} · Backframe`;

// Desktop app: tell the user when a newer version is on GitHub Releases (they can turn it off).
async function updateCheck() {
  const box = $('#update');
  if (!IS_DESKTOP || POPOUT || store.get('updateCheck', true) === false) { box.hidden = true; return; }
  let current;
  try { current = (await (await fetch(apiUrl('api/health'))).json()).version; } catch { return; }
  const rel = await checkForUpdate({ current, dismissed: store.get('updateDismissed', null) });
  if (!rel) { box.hidden = true; return; }
  $('#update-link').textContent = t('upd.available', { version: rel.version });
  $('#update-link').href = rel.url;
  box.hidden = false;
  $('#update-dismiss').onclick = () => { store.set('updateDismissed', rel.version); box.hidden = true; };
  selfUpdate(rel);
}

// The installed Windows app and the Linux AppImage update themselves (desktop/updater.mjs): the notice
// downloads the new version, then offers a restart (closing the app installs it too). Elsewhere, or
// if that fails, it stays a link to the release.
let selfRel = null;
async function selfUpdate(rel) {
  const d = window.tradereplayDesktop;
  if (selfRel || !d?.canSelfUpdate || !(await d.canSelfUpdate().catch(() => false))) return;
  selfRel = rel;
  const link = $('#update-link');
  const asLink = () => { link.textContent = t('upd.available', { version: rel.version }); link.href = rel.url; link.target = '_blank'; link.onclick = null; };
  d.onUpdateStatus((s) => {
    if (s.state === 'downloading') link.textContent = t('upd.downloading', { version: s.version || rel.version, pct: s.percent ?? 0 });
    else if (s.state === 'ready') {
      link.textContent = t('upd.ready', { version: s.version || rel.version });
      link.href = '#';
      link.removeAttribute('target');
      link.onclick = (e) => { e.preventDefault(); d.installUpdate(); };
    } else if (s.state === 'error' || s.state === 'none') { asLink(); selfRel = null; }
  });
  d.downloadUpdate().catch(() => { asLink(); selfRel = null; });
}
setTimeout(updateCheck, 5000);
// Downloaded history: the downloads indicator in the status bar (js/history-ui.js).
if (!POPOUT) { initHistoryUI({ openSettings }); initOandaUI(); }
setInterval(updateCheck, 12 * 3600 * 1000);
$('#set-updates').addEventListener('change', (e) => {
  store.set('updateCheck', e.target.checked);
  if (!e.target.checked) { window.tradereplayDesktop?.cancelUpdate?.()?.catch?.(() => {}); selfRel = null; } // opted out: stop a download and the install at quit
  updateCheck();
});

// Backtesting Dashboard (first screen when opening the website; click logo anytime to return).
if (!POPOUT) {
  dashboard = new BacktestDashboard({
    get paper() { return trading.live; },
    apiUrl,
    onPickSymbol: () => search.open('session'),
    getTf: () => activeView?.state.tf || '15m',
    getView: () => sessionView,
    onLaunchSession: (session) => {
      document.body.classList.add('wl-closed');
      document.body.classList.remove('wl-open');
      if (chartMode !== 'backtest') switchChartMode('backtest'); // sessions belong to the backtest chart
      if (activeView) {
        sessionView = activeView;
        syncingReplay = true;
        try {
          const targets = syncSettings().replay ? views : [activeView];
          for (const v of targets) if (v.replay || v.replayPick) v.stopReplay();
          if (session.symbol && session.symbol !== activeView.state.symbol) {
            activeView.setSymbol(session.symbol);
          }
          if (session.tf && tfIdOf(session.tf)) {
            activeView.setTimeframe(tfIdOf(session.tf));
          }
          // Bind the session's period and resume from its saved cursor (if any) once data is in.
          // Replay panes use their own isolated view.replayAccount, so never wipe live paper trades here.
          activeView.beginSession(session);
          if (syncSettings().replay) {
            const syncSym = syncSettings().symbol;
            const syncTf = syncSettings().interval;
            for (const v of views) {
              if (v === activeView) continue;
              if (syncSym && session.symbol && session.symbol !== v.state.symbol) v.setSymbol(session.symbol);
              if (syncTf && session.tf && tfIdOf(session.tf)) v.setTimeframe(tfIdOf(session.tf));
              v.beginSession({ ...session, symbol: v.state.symbol, tf: v.state.tf });
            }
          }
        } finally {
          syncingReplay = false;
        }
        syncHeader();
        saveWorkspace();
      }
    },
    onOpenChart: () => {
      document.body.classList.add('wl-closed');
      document.body.classList.remove('wl-open');
      activeView?.chart?.timeScale().fitContent();
    },
  });
  const dashBtn = $('#dash-btn');
  trading.onClosedTrade = (acct, trade, ownerView = null) => {
    const view = ownerView || views.find((v) => v?.replayAccount === acct) || (acct === sessionView?.replayAccount ? sessionView : null);
    if (!view && acct !== trading.live) return;
    dashboard?.recordTrade(trade, { sessionId: view?.session?.id || null });
    dashboard?.checkpoint();
  };
  dashBtn?.addEventListener('click', () => dashboard.show());
  dashBtn?.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); dashboard.show(); } });
  const analyticsBtn = $('#analytics-btn');
  analyticsBtn?.addEventListener('click', () => dashboard.openAnalytics());
}

// Encrypted on-device per-profile vault & login modal (OPFS folder + IndexedDB fallback).
initVaultUI();

// Every date, time, colour and select popup is the app's own panel (js/picker.js).
initPickers();

if (!POPOUT) {
  const chartVisible = () => !dashboard || dashboard.el.hidden;
  const hiddenStep = (id, getEl) => ({
    id,
    isOpen: () => { const el = getEl(); return !!(el && !el.hidden); },
    close: () => { const el = getEl(); if (el) el.hidden = true; },
  });
  const backSteps = [
    { id: 'confirm', isOpen: () => confirmOpen(), close: () => document.querySelector('.confirm-modal [data-confirm="no"]')?.click() },
    { id: 'od-journal', isOpen: () => !!document.querySelector('.od-journal-backdrop'), close: () => document.querySelector('.od-journal-backdrop .od-jm-close')?.click() },
    { id: 'picker', isOpen: () => pickerOpen(), close: () => closePicker(false) },
    { id: 'point-editor', isOpen: () => pointEditorId() != null, close: () => closePointEditor() },
    { id: 'fib-panel', isOpen: () => fibPanelId() != null, close: () => closeFibPanel() },
    { id: 'interval-box', isOpen: () => intervalBox.isOpen, close: () => intervalBox.close() },
    { id: 'tf-menu', isOpen: () => !!(tfBar.menu && !tfBar.menu.hidden), close: () => tfBar.closeMenu() },
    hiddenStep('ind-settings', () => $('#ind-settings')),
    hiddenStep('dl-pop', () => $('#dl-pop')),
    hiddenStep('layout-menu', () => layoutMenu),
    hiddenStep('tool-menu', () => toolMenu),
    hiddenStep('more-menu', () => moreMenu),
    hiddenStep('ed-new-menu', () => $('#ed-new-menu')),
    hiddenStep('price-axis-menu', () => document.querySelector('.price-axis-menu:not([hidden])')),
    hiddenStep('op-exp-menu', () => document.querySelector('.op-exp-menu:not([hidden])')),
    {
      id: 'od-menus',
      isOpen: () => !!(trading.orderDrawer?.isOpen && (trading.orderDrawer.unitMenuOpen || trading.orderDrawer.tagMenuOpen)),
      close: () => { trading.orderDrawer.unitMenuOpen = false; trading.orderDrawer.tagMenuOpen = false; trading.orderDrawer.sync(false); },
    },
    {
      id: 'dash-profile',
      isOpen: () => !!(dashboard && !dashboard.el.hidden && dashboard.el.querySelector('details.fxr-profile[open]')),
      close: () => { const p = dashboard?.el.querySelector('details.fxr-profile[open]'); if (p) p.open = false; },
    },
    { id: 'settings-pop', isOpen: () => settingsOpen(), close: () => closeSettings() },
    { id: 'search-modal', isOpen: () => search.isOpen, close: () => search.close() },
    {
      id: 'dash-account-modal',
      isOpen: () => !!(dashboard?.accountModal && !dashboard.accountModal.hidden),
      close: () => { clearTimeout(dashboard._syncPoll); dashboard.accountModal.hidden = true; },
    },
    { id: 'dash-prompt-modal', isOpen: () => !!(dashboard?.promptModal && !dashboard.promptModal.hidden), close: () => { dashboard.promptModal.hidden = true; } },
    { id: 'dash-edit-modal', isOpen: () => !!(dashboard?.editModal && !dashboard.editModal.hidden), close: () => { dashboard.editModal.hidden = true; } },
    { id: 'dash-session-modal', isOpen: () => !!(dashboard?.modal && !dashboard.modal.hidden), close: () => { dashboard.modal.hidden = true; } },
    {
      id: 'dash-mobile-rail',
      isOpen: () => !!(dashboard && !dashboard.el.hidden && dashboard.mobileRailOpen),
      close: () => { dashboard.mobileRailOpen = false; dashboard.el.classList.remove('mobile-rail-open'); },
    },
    hiddenStep('publish-modal', () => $('#publish-modal')),
    { id: 'settings-modal', isOpen: () => !settingsModal.hidden, close: () => settingsDialog.cancel() },
    { id: 'alert-line-modal', isOpen: () => !alertLineModal.hidden, close: () => closeAlertLineDialog() },
    hiddenStep('alert-modal', () => alertModal),
    hiddenStep('ind-modal', () => indModal),
    { id: 'order-drawer', isOpen: () => !!(chartVisible() && trading.orderDrawer?.isOpen), close: () => trading.orderDrawer.close() },
    { id: 'replay-pick', isOpen: () => !!(chartVisible() && activeView?.replayPick), close: () => { activeView?.stopReplay(); syncHeader(); } },
    { id: 'bracket-pick', isOpen: () => !!(chartVisible() && activeView?.bracketPick), close: () => activeView?.setBracketPick(null) },
    {
      id: 'drawing',
      isOpen: () => !!(chartVisible() && (activeView?.drawings?.pending || activeView?.drawings?.selected || (activeView?.drawings?.tool && !['cursor', 'pointer', 'dot'].includes(activeView.drawings.tool)))),
      close: () => { activeView?.cancelDrawing(); selectTool('cursor'); },
    },
    { id: 'wl-mobile', isOpen: () => !!(chartVisible() && document.body.classList.contains('wl-open')), close: () => document.body.classList.remove('wl-open') },
    ...[
      ['editor', editor],
      ['trading', trading],
      ['screener', screener],
      ['tester', tester],
      ['heatmap', marketHeatmap],
      ['news', newsPanel],
      ['options', optionsPanel],
    ].map(([id, p]) => ({ id, isOpen: () => !!(chartVisible() && p.isOpen), close: () => p.close() })),
    { id: 'maximized', isOpen: () => !!(chartVisible() && maximized), close: () => setMaximized(null) },
    { id: 'chart', isOpen: () => !!(dashboard && dashboard.el.hidden), close: () => dashboard.show() },
    {
      id: 'dash-subtab',
      isOpen: () => !!(dashboard && dashboard.subtab !== 'dashboard'),
      close: () => { dashboard.subtab = 'dashboard'; dashboard.render(); dashboard.animatePage?.(); },
    },
    {
      id: 'dash-rail',
      isOpen: () => !!(dashboard && !dashboard.el.hidden && dashboard.rail !== 'testing' && dashboard.rail !== 'live'),
      close: () => { dashboard.rail = dashboard.mode === 'live' ? 'live' : 'testing'; dashboard.subtab = 'dashboard'; dashboard.render(); dashboard.animatePage?.(); },
    },
  ];
  navBack = createBackNavigation({
    steps: backSteps,
    onExitPrompt: () => toast(t('nav.pressBackToExit')),
  });

  // Floating OpenRouter AI Companion with live chart/drawing inspection & encrypted vault.
  const roundPx = (n) => {
    const v = Number(n);
    if (!Number.isFinite(v)) return null;
    const abs = Math.abs(v);
    if (abs >= 1000) return Number(v.toFixed(2));
    if (abs >= 10) return Number(v.toFixed(3));
    return Number(v.toFixed(5));
  };

  const analyzeBarsAndDrawings = (view) => {
    const bars = Array.isArray(view?.bars) ? view.bars.slice(-120) : (Array.isArray(view?.drawings?.bars) ? view.drawings.bars.slice(-120) : []);
    const lastBar = bars.at(-1) || null;
    let hi = -Infinity, lo = Infinity, rangeSum = 0;
    for (const b of bars) {
      if (b.high > hi) hi = b.high;
      if (b.low < lo) lo = b.low;
      rangeSum += Math.max(0, (b.high || 0) - (b.low || 0));
    }
    const atr = bars.length ? rangeSum / bars.length : 0;
    const tol = Math.max(atr * 0.45, lastBar ? lastBar.close * 0.0018 : 0);

    // Detect simple fractal swing highs & lows and cluster nearby touches.
    const rawHighs = [], rawLows = [];
    for (let i = 2; i < bars.length - 2; i++) {
      const b = bars[i];
      if (b.high >= bars[i - 1].high && b.high >= bars[i - 2].high && b.high >= bars[i + 1].high && b.high >= bars[i + 2].high) rawHighs.push(b.high);
      if (b.low <= bars[i - 1].low && b.low <= bars[i - 2].low && b.low <= bars[i + 1].low && b.low <= bars[i + 2].low) rawLows.push(b.low);
    }
    const cluster = (pts) => {
      const groups = [];
      for (const p of pts) {
        const g = groups.find((x) => Math.abs(x.avg - p) <= tol);
        if (g) { g.sum += p; g.n++; g.avg = g.sum / g.n; }
        else groups.push({ sum: p, n: 1, avg: p });
      }
      return groups.sort((a, b) => b.n - a.n).slice(0, 5).map((g) => ({ price: roundPx(g.avg), touches: g.n }));
    };

    const touchStats = (price) => {
      if (!bars.length || !Number.isFinite(price)) return { wickTouches: null, bodyBreaks: null };
      let wickTouches = 0, bodyBreaks = 0;
      for (let i = 1; i < bars.length; i++) {
        const b = bars[i], p = bars[i - 1];
        if (b.low <= price + tol && b.high >= price - tol) wickTouches++;
        if ((p.close < price && b.close > price) || (p.close > price && b.close < price)) bodyBreaks++;
      }
      return { wickTouches, bodyBreaks };
    };

    const trend = (() => {
      if (bars.length < 10) return 'insufficient bars';
      const first = bars[bars.length - 10].close;
      const last = bars.at(-1).close;
      const diff = last - first;
      if (Math.abs(diff) < atr * 0.6) return 'ranging / sideways';
      return diff > 0 ? 'bullish momentum' : 'bearish momentum';
    })();

    const drawings = (view?.drawings?.items || []).slice(0, 25).map((d) => {
      const base = { type: d.type, label: d.text || d.label || '', aiAdded: Boolean(d.aiAdded) };
      if ((d.type === 'hline' || d.type === 'hray') && d.p1?.price != null) {
        const px = roundPx(d.p1.price);
        return { ...base, price: px, ...touchStats(d.p1.price) };
      }
      if (d.p1?.price != null && d.p2?.price != null) {
        const p1 = roundPx(d.p1.price), p2 = roundPx(d.p2.price);
        if (['rect', 'srZone', 'sdZone', 'orderBlock', 'fvgZone', 'liquidityZone'].includes(d.type)) {
          return { ...base, top: Math.max(p1, p2), bottom: Math.min(p1, p2) };
        }
        return { ...base, p1: { price: p1 }, p2: { price: p2 } };
      }
      return base;
    });

    const sessSlice = bars.slice(-Math.min(bars.length, 36));
    let sessionHigh = -Infinity, sessionLow = Infinity;
    for (const b of sessSlice) {
      if (b.high > sessionHigh) sessionHigh = b.high;
      if (b.low < sessionLow) sessionLow = b.low;
    }
    const recentBars = bars.slice(-12).map((b, i, arr) => ({
      barsBack: arr.length - 1 - i,
      open: roundPx(b.open),
      high: roundPx(b.high),
      low: roundPx(b.low),
      close: roundPx(b.close),
    }));

    return {
      barCount: bars.length,
      lastBar: lastBar ? { open: roundPx(lastBar.open), high: roundPx(lastBar.high), low: roundPx(lastBar.low), close: roundPx(lastBar.close) } : null,
      range: Number.isFinite(hi) && Number.isFinite(lo) ? { high: roundPx(hi), low: roundPx(lo) } : null,
      sessionHigh: Number.isFinite(sessionHigh) ? roundPx(sessionHigh) : null,
      sessionLow: Number.isFinite(sessionLow) ? roundPx(sessionLow) : null,
      atr: roundPx(atr),
      trend,
      swingHighs: cluster(rawHighs),
      swingLows: cluster(rawLows),
      recentBars,
      drawings,
    };
  };

  const snapAiPrice = (rawPrice, bars) => {
    const px = Number(rawPrice);
    const list = Array.isArray(bars) ? bars.slice(-120) : [];
    const last = Number(list.at(-1)?.close);
    if (!list.length || !Number.isFinite(last)) return px;
    let hi = -Infinity, lo = Infinity;
    const anchors = [last];
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (b.high > hi) hi = b.high;
      if (b.low < lo) lo = b.low;
      if (i >= 2 && i < list.length - 2) {
        if (b.high >= list[i - 1].high && b.high >= list[i + 1].high) anchors.push(b.high);
        if (b.low <= list[i - 1].low && b.low <= list[i + 1].low) anchors.push(b.low);
      }
    }
    if (!Number.isFinite(hi) || !Number.isFinite(lo)) return Number.isFinite(px) ? px : last;
    const span = Math.max(hi - lo, Math.abs(last) * 0.004);
    const minOk = lo - span * 0.5;
    const maxOk = hi + span * 0.5;
    if (!Number.isFinite(px) || px < minOk || px > maxOk) {
      let best = last, bestDist = Infinity;
      for (const a of anchors) {
        const clamped = Math.max(lo, Math.min(hi, Number.isFinite(px) ? px : last));
        const d = Math.abs(a - clamped);
        if (d < bestDist) { bestDist = d; best = a; }
      }
      return roundPx(best);
    }
    return roundPx(px);
  };

  const getAiAppContext = () => {
    const onChart = chartVisible();
    const viewName = onChart ? 'chart' : (dashboard?.rail === 'testing' || dashboard?.rail === 'live' ? (dashboard?.subtab || 'dashboard') : (dashboard?.rail || 'dashboard'));
    const ctx = {
      view: viewName,
      mode: chartModeNow(),
    };
    if (activeView) {
      const analysis = analyzeBarsAndDrawings(activeView);
      const inds = (activeView.state?.indicators || [])
        .map((i) => i?.name || i?.title || i?.type)
        .filter(Boolean);
      ctx.chart = {
        symbol: activeView.state?.symbol || activeView.symbol || '',
        tf: activeView.state?.tf || activeView.tf?.id || '',
        replayActive: Boolean(activeView.replay),
        replayPlaying: Boolean(activeView.replay?.playing),
        replayStep: Number(activeView.replay?.step || activeView.replayStepSec || 0) || null,
        indicators: inds,
        ...analysis,
      };
    }
    const activeSess = dashboard?.activeSession?.();
    if (activeSess) {
      const trs = activeSess.trades || [];
      const net = trs.reduce((s, tr) => s + (Number(tr.pnl) || 0), 0);
      const wins = trs.filter((tr) => (Number(tr.pnl) || 0) > 0).length;
      ctx.session = {
        id: activeSess.id,
        name: activeSess.name,
        symbol: activeSess.symbol,
        tf: activeSess.tf,
        mode: activeSess.mode || 'backtest',
        balance: roundPx((Number(activeSess.balance) || 0) + net),
        netPnl: roundPx(net),
        tradesCount: trs.length,
        winRate: trs.length ? Math.round((wins / trs.length) * 100) : null,
      };
      ctx.recentTrades = trs.filter(tr => tr?.pnl != null && Number.isFinite(Number(tr.pnl))).slice(-8).map(tr => ({
        id: tr.rawId ?? tr.id, exitTime: tr.exitTime, symbol: tr.symbol, side: tr.side, pnl: Number(tr.pnl),
      }));
    }
    if (Array.isArray(dashboard?.sessions)) {
      ctx.sessions = dashboard.sessions.slice(0, 15).map((sess) => {
        const trs = sess.trades || [];
        const net = trs.reduce((sum, tr) => sum + (Number(tr.pnl) || 0), 0);
        return {
          id: sess.id,
          name: sess.name,
          symbol: sess.symbol,
          tf: sess.tf,
          mode: sess.mode || 'backtest',
          balance: roundPx((Number(sess.balance) || 0) + net),
          netPnl: roundPx(net),
          tradesCount: trs.length,
          startDate: sess.startDate || '',
          active: activeSess ? String(activeSess.id) === String(sess.id) : false,
        };
      });
    }
    if (Array.isArray(dashboard?.strategies)) {
      ctx.strategies = dashboard.strategies.slice(0, 12).map((st) => ({ id: st.id, name: st.name, rules: st.rules || '' }));
    }
    if (Array.isArray(dashboard?.journal)) {
      ctx.journal = dashboard.journal.slice(0, 8).map((j) => ({ id: j.id, pair: j.pair || '', note: j.note || '' }));
    }
    try {
      const acct = activeView ? trading?.accountFor?.(activeView) : trading?.live;
      const posRaw = acct?.positions;
      const posList = Array.isArray(posRaw) ? posRaw : Object.entries(posRaw || {}).map(([symbol, p]) => ({ ...p, symbol: p.symbol || symbol }));
      if (posList.length) {
        ctx.openPositions = posList.slice(0, 8).map((p) => {
          const qty = Number(p.qty) || 0;
          const last = acct?.last?.[p.symbol] ?? p.avg ?? p.entry ?? p.price;
          const upnl = qty && Number.isFinite(Number(last)) && Number.isFinite(Number(p.avg))
            ? (Number(last) - Number(p.avg)) * qty
            : (p.pnl ?? p.upnl ?? 0);
          return {
            symbol: p.symbol,
            side: qty < 0 || p.side === 'sell' || p.side === 'short' ? 'short' : 'long',
            qty: Math.abs(qty),
            entry: roundPx(p.avg ?? p.entry ?? p.price),
            sl: p.sl != null ? roundPx(p.sl) : null,
            tp: p.tp != null ? roundPx(p.tp) : null,
            upnl: roundPx(upnl),
          };
        });
      }
      if (Array.isArray(acct?.orders) && acct.orders.length) {
        ctx.pendingOrders = acct.orders.slice(0, 8).map((o) => ({
          id: o.id,
          symbol: o.symbol,
          side: o.side,
          type: o.type,
          qty: o.qty,
          price: roundPx(o.price),
        }));
      }
    } catch { /* ignore */ }
    return ctx;
  };

  const runAiAppAction = async (act) => {
    try {
      if (act.type === 'open_view') {
        if (act.view === 'chart') {
          dashboard?.hide?.();
          return { ok: true, label: 'Opened Chart' };
        }
        if (dashboard) {
          dashboard.show();
          if (['dashboard', 'sessions', 'trades', 'analytics'].includes(act.view)) {
            dashboard.rail = dashboard.mode === 'live' ? 'live' : 'testing';
            dashboard.subtab = act.view;
          } else if (act.view === 'live') {
            switchChartMode('live');
            dashboard.rail = 'live';
            dashboard.subtab = 'dashboard';
          } else {
            dashboard.rail = act.view;
          }
          dashboard.render();
          dashboard.animatePage?.();
        }
        return { ok: true, label: `Opened ${act.view}` };
      }
      if (act.type === 'set_chart_mode') {
        switchChartMode(act.mode);
        return { ok: true, label: `Mode → ${act.mode}` };
      }
      if (act.type === 'create_session' && dashboard?.createSession) {
        const sym = act.symbol || activeView?.state?.symbol || 'BINANCE:BTCUSDT';
        const tf = act.tf || activeView?.state?.tf || '1h';
        const created = dashboard.createSession({ ...act, symbol: sym, tf }, { launch: act.launch !== false });
        return { ok: true, label: `Created "${created.name}" ($${Number(created.balance).toLocaleString()})` };
      }
      if (act.type === 'open_session' && dashboard?.launchSessionById) {
        const s = dashboard.launchSessionById(act.id || act.name);
        if (!s) return { ok: false, label: `Session not found: ${act.name || act.id}` };
        return { ok: true, label: `Opened "${s.name}"` };
      }
      if (act.type === 'update_session' && dashboard?.updateSessionById) {
        const s = dashboard.updateSessionById(act.id || act.name, act);
        if (!s) return { ok: false, label: 'Session not found' };
        return { ok: true, label: `Updated "${s.name}"` };
      }
      if (act.type === 'delete_session' && dashboard?.deleteSessionById) {
        const s = dashboard.deleteSessionById(act.id || act.name);
        if (!s) return { ok: false, label: `Session not found: ${act.name || act.id}` };
        return { ok: true, label: `Deleted "${s.name}"` };
      }
      if (act.type === 'replay_control' && activeView) {
        dashboard?.hide?.();
        if (chartMode !== 'backtest') switchChartMode('backtest');
        if (act.speed) activeView.setReplaySpeed?.(act.speed);
        if (act.command === 'play') {
          if (!activeView.replay) return { ok: false, label: 'Start a session first to play replay' };
          activeView.playReplay?.();
          return { ok: true, label: 'Replay playing' };
        }
        if (act.command === 'pause') {
          activeView.pauseReplay?.();
          return { ok: true, label: 'Replay paused' };
        }
        if (act.command === 'step') {
          if (!activeView.replay) return { ok: false, label: 'Start a session first to step' };
          activeView.pauseReplay?.();
          activeView.replayStep?.();
          return { ok: true, label: 'Stepped 1 bar' };
        }
        if (act.command === 'stop') {
          activeView.stopReplay?.();
          return { ok: true, label: 'Replay stopped' };
        }
        if (act.command === 'toggle') {
          if (!activeView.replay) return { ok: false, label: 'Start a session first' };
          activeView.toggleReplayPlay?.();
          return { ok: true, label: activeView.replay?.playing ? 'Replay playing' : 'Replay paused' };
        }
      }
      if (act.type === 'place_order' && activeView && trading?.place) {
        dashboard?.hide?.();
        const res = trading.place(activeView, {
          side: act.side,
          type: act.orderType || 'market',
          qty: act.qty,
          price: act.price ?? undefined,
          sl: act.sl ?? undefined,
          tp: act.tp ?? undefined,
          tags: act.tags?.length ? act.tags : undefined,
        });
        if (!res?.ok) return { ok: false, label: res?.error || 'Order rejected' };
        return { ok: true, label: `${act.side.toUpperCase()} ${act.qty} (${act.orderType})` };
      }
      if (act.type === 'set_sl_tp' && activeView && trading?.accountFor) {
        const acct = trading.accountFor(activeView);
        const sym = act.symbol || activeView.state?.symbol;
        const patch = {};
        if (act.sl !== undefined) patch.sl = act.sl;
        if (act.tp !== undefined) patch.tp = act.tp;
        const res = acct.setBracket(sym, patch);
        if (!res?.ok) return { ok: false, label: res?.error || 'Could not update SL/TP' };
        trading.changed?.(acct, activeView);
        return { ok: true, label: `Updated SL/TP on ${sym.split(':').pop()}` };
      }
      if (act.type === 'close_position' && activeView && trading?.accountFor) {
        const acct = trading.accountFor(activeView);
        const at = { price: trading.priceOf(activeView), time: trading.timeOf(activeView) };
        if (!act.symbol || act.symbol === 'ALL') {
          const fills = acct.closeAll(at);
          if (!fills.length) return { ok: false, label: 'No open positions' };
          trading.handleFills(acct, fills, { view: activeView });
          return { ok: true, label: `Closed ${fills.length} position${fills.length === 1 ? '' : 's'}` };
        }
        const matchSym = Object.keys(acct.positions || {}).find((k) => k === act.symbol || k.endsWith(`:${act.symbol}`)) || act.symbol;
        const res = acct.closePosition(matchSym, at);
        if (!res?.ok) return { ok: false, label: res?.error || 'No matching position' };
        trading.handleFills(acct, res.fills, { view: activeView });
        return { ok: true, label: `Closed ${matchSym.split(':').pop()}` };
      }
      if (act.type === 'cancel_order' && activeView && trading?.accountFor) {
        const acct = trading.accountFor(activeView);
        if (!act.id || act.id.toLowerCase() === 'all') {
          const n = acct.orders.length;
          acct.cancelAll();
          trading.changed?.(acct, activeView);
          return { ok: true, label: `Cancelled ${n} order${n === 1 ? '' : 's'}` };
        }
        const ok = acct.cancelOrder(act.id);
        trading.changed?.(acct, activeView);
        return { ok, label: ok ? `Cancelled ${act.id}` : `Order ${act.id} not found` };
      }
      if (act.type === 'add_strategy' && dashboard?.addStrategy) {
        const item = dashboard.addStrategy(act.name, act.rules);
        return item ? { ok: true, label: `Added strategy "${item.name}"` } : { ok: false, label: 'Missing strategy name' };
      }
      if (act.type === 'delete_strategy' && dashboard?.deleteStrategyById) {
        const item = dashboard.deleteStrategyById(act.id || act.name);
        return item ? { ok: true, label: `Deleted strategy "${item.name}"` } : { ok: false, label: 'Strategy not found' };
      }
      if (act.type === 'add_journal_note' && dashboard?.addJournalEntry) {
        const item = dashboard.addJournalEntry(act.pair || activeView?.state?.symbol?.split(':').pop() || 'Session Note', act.note);
        return item ? { ok: true, label: 'Saved to Journal' } : { ok: false, label: 'Empty journal note' };
      }
      if (act.type === 'delete_journal_note' && dashboard?.deleteJournalEntryById) {
        const item = dashboard.deleteJournalEntryById(act.id);
        return item ? { ok: true, label: 'Deleted journal note' } : { ok: false, label: 'Journal note not found' };
      }
      if (act.type === 'set_timeframe' && activeView && tfIdOf(act.tf)) {
        activeView.setTimeframe(tfIdOf(act.tf));
        syncHeader();
        return { ok: true, label: `TF → ${act.tf}` };
      }
      if (act.type === 'set_symbol' && activeView) {
        dashboard?.hide?.();
        activeView.setSymbol(act.symbol);
        syncHeader();
        return { ok: true, label: `Symbol → ${act.symbol}` };
      }
      if (act.type === 'add_indicator' && activeView) {
        const key = Object.keys(INDICATORS).find((k) => k.toLowerCase() === act.indicator.toLowerCase()) || act.indicator;
        if (!INDICATORS[key]) return { ok: false, label: `Unknown indicator: ${act.indicator}` };
        activeView.addIndicator(key);
        return { ok: true, label: `Added ${INDICATORS[key].name || key}` };
      }
      if (act.type === 'remove_indicator' && activeView) {
        const target = act.indicator.toLowerCase();
        const found = (activeView.state?.indicators || []).find((ind) =>
          String(ind.type || '').toLowerCase() === target
          || String(ind.name || '').toLowerCase().includes(target));
        if (!found) return { ok: false, label: `Indicator not active: ${act.indicator}` };
        activeView.removeIndicator(found.id);
        return { ok: true, label: `Removed ${found.name || found.type}` };
      }
      if (act.type === 'draw_hline' && activeView?.drawings) {
        dashboard?.hide?.();
        const bars = activeView.drawings.bars || [];
        const time = bars.at(-1)?.time;
        if (!Number.isFinite(time)) return { ok: false, label: 'Chart still loading' };
        const px = snapAiPrice(act.price, bars);
        const p = { time, price: px };
        const item = {
          id: crypto.randomUUID(),
          type: 'hline',
          p1: p,
          p2: { ...p },
          color: act.color || '#E4E4E7',
          text: act.label || 'Key Level',
          aiAdded: true,
        };
        activeView.drawings.items.push(item);
        activeView.drawings._changed?.(true);
        activeView.drawings._request?.();
        return { ok: true, label: `Drew ${act.label || 'Level'} @ ${roundPx(px)}` };
      }
      if (act.type === 'draw_zone' && activeView?.drawings) {
        dashboard?.hide?.();
        const bars = activeView.drawings.bars || [];
        if (bars.length < 2) return { ok: false, label: 'Chart still loading' };
        const t1 = bars[Math.max(0, bars.length - 30)].time;
        const t2 = bars.at(-1).time;
        const zTop = snapAiPrice(act.top, bars);
        const zBot = snapAiPrice(act.bottom, bars);
        const item = {
          id: crypto.randomUUID(),
          type: 'srZone',
          p1: { time: t1, price: Math.max(zTop, zBot) },
          p2: { time: t2, price: Math.min(zTop, zBot) },
          color: act.color || '#22C55E',
          text: act.label || 'AI Zone',
          aiAdded: true,
        };
        activeView.drawings.items.push(item);
        activeView.drawings._changed?.(true);
        activeView.drawings._request?.();
        return { ok: true, label: `Drew ${act.label || 'Zone'}` };
      }
      if (act.type === 'draw_trendline' && activeView?.drawings) {
        dashboard?.hide?.();
        const bars = activeView.drawings.bars || [];
        if (bars.length < 3) return { ok: false, label: 'Chart still loading' };
        const i1 = Math.max(0, bars.length - 1 - Math.min(bars.length - 1, act.barsBack1 || 30));
        const i2 = Math.max(0, bars.length - 1 - Math.min(bars.length - 1, act.barsBack2 || 0));
        const item = {
          id: crypto.randomUUID(),
          type: 'trendline',
          p1: { time: bars[i1].time, price: snapAiPrice(act.p1Price, bars) },
          p2: { time: bars[i2].time, price: snapAiPrice(act.p2Price, bars) },
          color: act.color || '#D4D4D8',
          text: act.label || 'AI Trendline',
          aiAdded: true,
        };
        activeView.drawings.items.push(item);
        activeView.drawings._changed?.(true);
        activeView.drawings._request?.();
        return { ok: true, label: `Drew ${act.label || 'Trendline'}` };
      }
      if (act.type === 'draw_circle' && activeView?.drawings) {
        dashboard?.hide?.();
        const bars = activeView.drawings.bars || [];
        if (bars.length < 3) return { ok: false, label: 'Chart still loading' };
        const back = Math.max(0, Math.min(bars.length - 1, act.barsBack || 0));
        const idx = bars.length - 1 - back;
        const barStep = Math.max(60, bars.at(-1).time - bars.at(-2).time);
        const radBars = Math.max(2, Math.min(18, act.radiusBars || 5));
        const slice = bars.slice(-Math.min(bars.length, 30));
        const avgRange = slice.reduce((s, b) => s + Math.max(0, b.high - b.low), 0) / Math.max(1, slice.length);
        const px = snapAiPrice(act.price, bars);
        const centerTime = bars[idx].time;
        const item = {
          id: crypto.randomUUID(),
          type: 'circle',
          p1: { time: centerTime, price: px },
          p2: { time: centerTime + barStep * radBars, price: px + Math.max(avgRange * 0.9, px * 0.002) },
          color: act.color || '#E4E4E7',
          text: act.label || 'Watch Area',
          aiAdded: true,
        };
        activeView.drawings.items.push(item);
        activeView.drawings._changed?.(true);
        activeView.drawings._request?.();
        return { ok: true, label: `Circled ${act.label || 'Area'} @ ${roundPx(px)}` };
      }
      if (act.type === 'draw_cross' && activeView?.drawings) {
        dashboard?.hide?.();
        const bars = activeView.drawings.bars || [];
        if (!bars.length) return { ok: false, label: 'Chart still loading' };
        const back = Math.max(0, Math.min(bars.length - 1, act.barsBack || 0));
        const idx = bars.length - 1 - back;
        const px = snapAiPrice(act.price, bars);
        const item = {
          id: crypto.randomUUID(),
          type: 'crossMark',
          p1: { time: bars[idx].time, price: px },
          p2: { time: bars[idx].time, price: px },
          size: 11,
          color: act.color || '#F43F5E',
          text: act.label || 'Key Spot',
          aiAdded: true,
        };
        activeView.drawings.items.push(item);
        activeView.drawings._changed?.(true);
        activeView.drawings._request?.();
        return { ok: true, label: `Marked ✕ ${act.label || 'Spot'} @ ${roundPx(px)}` };
      }
      if (act.type === 'draw_arrow' && activeView?.drawings) {
        dashboard?.hide?.();
        const bars = activeView.drawings.bars || [];
        if (!bars.length) return { ok: false, label: 'Chart still loading' };
        const back = Math.max(0, Math.min(bars.length - 1, act.barsBack || 0));
        const idx = bars.length - 1 - back;
        const px = snapAiPrice(act.price, bars);
        const isUp = act.direction !== 'down';
        const item = {
          id: crypto.randomUUID(),
          type: isUp ? 'arrowUp' : 'arrowDown',
          p1: { time: bars[idx].time, price: px },
          p2: { time: bars[idx].time, price: px },
          size: 13,
          color: act.color || (isUp ? '#22C55E' : '#F43F5E'),
          text: act.label || (isUp ? 'Long Bias' : 'Short Bias'),
          aiAdded: true,
        };
        activeView.drawings.items.push(item);
        activeView.drawings._changed?.(true);
        activeView.drawings._request?.();
        return { ok: true, label: `Marked ${isUp ? '↑' : '↓'} ${act.label || (isUp ? 'Long' : 'Short')}` };
      }
      if (act.type === 'clear_ai_drawings' && activeView?.drawings) {
        const before = activeView.drawings.items.length;
        activeView.drawings.items = activeView.drawings.items.filter((d) => !d.aiAdded);
        const removed = before - activeView.drawings.items.length;
        if (removed > 0) {
          activeView.drawings._changed?.(true);
          activeView.drawings._request?.();
        }
        return { ok: true, label: `Cleared ${removed} AI drawing${removed === 1 ? '' : 's'}` };
      }
      return { ok: false, label: act.type };
    } catch (err) {
      return { ok: false, label: `${act.type} failed${err?.message ? `: ${err.message}` : ''}` };
    }
  };

  initAiCompanion({ getContext: getAiAppContext, runAction: runAiAppAction });
}
