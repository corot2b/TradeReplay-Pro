// Which chart workspace the app is showing: the backtest chart or the live-trading chart.
// Each workspace keeps its own symbol, timeframe, indicators, drawings and layout, so a change
// on one chart never moves the other. Features are enabled per workspace too: a tool added to
// one chart stays off the other until it is switched on for both in CHART_FEATURES.

import { notifySync } from './util.js';

export const CHART_MODES = ['backtest', 'live'];
export const CHART_MODE_KEY = 'tradereplay.chartMode';
const LEGACY_MODE_KEY = 'tradereplay.mt5Mode';

export const CHART_FEATURES = {
  replayDock: { backtest: true, live: false },     // the movable replay controls
  livePositions: { backtest: false, live: true },  // MT5 open positions as lines
};

export function cleanChartMode(mode) {
  return CHART_MODES.includes(mode) ? mode : null;
}

export function chartModeNow() {
  try {
    return cleanChartMode(localStorage.getItem(CHART_MODE_KEY))
      || cleanChartMode(localStorage.getItem(LEGACY_MODE_KEY))
      || 'backtest';
  } catch { return 'backtest'; }
}

/** Saves the choice for the dashboard too, then tells the open screens. */
export function setChartMode(mode) {
  const next = cleanChartMode(mode) || 'backtest';
  const before = chartModeNow();
  try {
    localStorage.setItem(CHART_MODE_KEY, next);
    localStorage.setItem(LEGACY_MODE_KEY, next); // the dashboard's Backtesting / Live Trade switch
    notifySync(CHART_MODE_KEY, next);
  } catch { /* private mode */ }
  if (before !== next && typeof document !== 'undefined') {
    document.dispatchEvent(new CustomEvent('tradereplay:chartmode', { detail: { mode: next } }));
  }
  return next;
}

export function hasChartFeature(mode, feature) {
  return !!CHART_FEATURES[feature]?.[cleanChartMode(mode) || 'backtest'];
}
