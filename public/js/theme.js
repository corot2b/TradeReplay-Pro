// FX Replay inspired Obsidian & Electric Royal Blue palette with distinct semantic section tones.

import { store, withAlpha } from './util.js';
import { setChartPalette } from './chart-view.js';
import { setTrendColors } from './indicators.js';

const PALETTES = {
  dark: {
    accent: '#2563EB', bg: '#000000', panel: '#000000', surface: '#000000', border: '#1C1C1F',
    text: '#F3F4F6', text2: '#A1A1AA', muted: '#71717A',
    chartBg: '#000000', grid: '#111114', scaleText: '#8A8A94', crosshair: '#52525B',
    up: '#10B981', down: '#EF4444',
    tones: {
      backtest: '#2563EB',
      live: '#06B6D4',
      strategy: '#10B981',
      journal: '#EC4899',
      prop: '#F59E0B',
      ai: '#8B5CF6',
      edu: '#38BDF8',
      info: '#38BDF8',
    },
  },
  light: {
    accent: '#2563EB', bg: '#F5F6FA', panel: '#FFFFFF', surface: '#FFFFFF', border: '#E2E6EE',
    text: '#111827', text2: '#374151', muted: '#6B7280',
    chartBg: '#FFFFFF', grid: '#E5E7EB', scaleText: '#374151', crosshair: '#6B7280',
    up: '#059669', down: '#DC2626',
    tones: {
      backtest: '#2563EB',
      live: '#0891B2',
      strategy: '#059669',
      journal: '#DB2777',
      prop: '#D97706',
      ai: '#7C3AED',
      edu: '#0284C7',
      info: '#0284C7',
    },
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

/** The resolved palette for a mode, with derived candle defaults. */
export function palette(mode = currentMode()) {
  const p = { ...PALETTES[mode === 'light' ? 'light' : 'dark'] };
  p.wickUp ||= p.up;
  p.wickDown ||= p.down;
  p.line ||= p.accent;
  return p;
}

function cssVars(p, mode) {
  const dark = mode === 'dark';
  const vars = {
    '--bg': p.bg,
    '--chart-bg': p.chartBg,
    '--panel': p.panel,
    '--surface': p.surface,
    '--panel-2': dark ? '#08080A' : mix(p.panel, p.text, 0.05),
    '--hover': dark ? '#121215' : mix(p.panel, p.text, 0.06),
    '--border': p.border,
    '--text': p.text,
    '--text-2': p.text2,
    '--text-strong': dark ? '#FFFFFF' : '#030712',
    '--muted': p.muted,
    '--accent': p.accent,
    '--accent-hover': dark ? '#3B82F6' : '#1D4ED8',
    '--accent-text': dark ? '#60A5FA' : '#1D4ED8',
    '--accent-soft': withAlpha(p.accent, dark ? 0.16 : 0.12),
    '--on-accent': luminance(p.accent) > 0.35 ? '#0A0B0E' : '#FFFFFF',
    '--up': p.up,
    '--down': p.down,
  };
  for (const [k, hex] of Object.entries(p.tones || {})) {
    vars[`--tone-${k}`] = hex;
    vars[`--tone-${k}-soft`] = withAlpha(hex, dark ? 0.16 : 0.11);
    vars[`--tone-${k}-text`] = dark ? mix(hex, '#FFFFFF', 0.26) : mix(hex, '#000000', 0.12);
  }
  return vars;
}

const listeners = new Set();
export const onAppearanceChange = (fn) => listeners.add(fn);

/** Applies the active mode's palette to the page and every chart. */
export function applyAppearance() {
  const mode = currentMode();
  const dark = mode === 'dark';
  const p = palette(mode);
  const vars = cssVars(p, mode);
  const root = document.documentElement.style;
  for (const [k, v] of Object.entries(vars)) root.setProperty(k, v);
  store.set('paint', { v: 8, mode, vars });
  setTrendColors(p.up, p.down);
  setChartPalette(mode, {
    bg: p.chartBg, text: p.scaleText, grid: p.grid, border: p.border, crosshair: p.crosshair,
    label: mix(p.chartBg, p.text, dark ? 0.22 : 0.85), separator: p.border, strong: p.text, level: p.muted,
  }, { up: p.up, down: p.down, wickUp: p.wickUp, wickDown: p.wickDown, line: p.line, accent: p.accent });
  for (const fn of listeners) fn(p, mode);
}
