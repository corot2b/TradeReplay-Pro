// Fixed Gold & Black (Ember) appearance for dark and light modes.

import { store, withAlpha } from './util.js';
import { setChartPalette } from './chart-view.js';
import { setTrendColors } from './indicators.js';

const PALETTES = {
  dark: {
    accent: '#E3B264', bg: '#08090B', panel: '#0E1013', border: '#22252B', text: '#E9E4D9', muted: '#8D8779',
    chartBg: '#08090B', grid: '#16191E', scaleText: '#A9A395', crosshair: '#7C7568', up: '#34D399', down: '#FB6B76',
  },
  light: {
    accent: '#A66E1E', bg: '#F6F3EC', panel: '#FFFFFF', border: '#E4DED2', text: '#171512', muted: '#6E675B',
    chartBg: '#FAF8F3', grid: '#EDE8DE', scaleText: '#171512', crosshair: '#8C8477', up: '#17855C', down: '#C43B4B',
  },
};

const rgb = (hex) => {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.replace(/./g, '$&$&') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const toHex = (c) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
export const mix = (a, b, t) => { const x = rgb(a), y = rgb(b); return toHex(x.map((v, i) => v + (y[i] - v) * t)); };
const luminance = (hex) => {
  const [r, g, b] = rgb(hex).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export const currentMode = () => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');

/** The resolved Gold & Black palette for a mode, with derived candle defaults. */
export function palette(mode = currentMode()) {
  const p = { ...PALETTES[mode === 'light' ? 'light' : 'dark'] };
  p.wickUp ||= p.up;
  p.wickDown ||= p.down;
  p.line ||= p.accent;
  return p;
}

function cssVars(p, mode) {
  const dark = mode === 'dark';
  return {
    '--bg': p.bg,
    '--chart-bg': p.chartBg,
    '--panel': p.panel,
    '--panel-2': mix(p.panel, p.text, dark ? 0.07 : 0.05),
    '--hover': mix(p.panel, p.text, dark ? 0.09 : 0.06),
    '--border': p.border,
    '--text': p.text,
    '--text-strong': dark ? mix(p.text, '#FFFFFF', 0.4) : p.text,
    '--muted': p.muted,
    '--accent': p.accent,
    '--accent-hover': mix(p.accent, dark ? '#FFFFFF' : '#000000', 0.15),
    '--accent-text': dark ? mix(p.accent, '#FFFFFF', 0.18) : mix(p.accent, '#000000', 0.2),
    '--accent-soft': withAlpha(p.accent, dark ? 0.16 : 0.12),
    '--on-accent': luminance(p.accent) > 0.3 ? '#141414' : '#FFFFFF',
    '--up': dark ? p.up : mix(p.up, '#000000', 0.1),
    '--down': dark ? p.down : mix(p.down, '#000000', 0.08),
  };
}

const listeners = new Set();
export const onAppearanceChange = (fn) => listeners.add(fn);

/** Applies the active mode's Gold & Black palette to the page and every chart. */
export function applyAppearance() {
  const mode = currentMode();
  const dark = mode === 'dark';
  const p = palette(mode);
  const vars = cssVars(p, mode);
  const root = document.documentElement.style;
  for (const [k, v] of Object.entries(vars)) root.setProperty(k, v);
  store.set('paint', { mode, vars });
  setTrendColors(p.up, p.down);
  setChartPalette(mode, {
    bg: p.chartBg, text: p.scaleText, grid: p.grid, border: p.border, crosshair: p.crosshair,
    label: mix(p.chartBg, p.text, dark ? 0.22 : 0.85), separator: p.border, strong: p.text, level: p.muted,
  }, { up: p.up, down: p.down, wickUp: p.wickUp, wickDown: p.wickDown, line: p.line, accent: p.accent });
  for (const fn of listeners) fn(p, mode);
}
