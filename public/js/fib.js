// Fibonacci retracement settings. Pure functions: the saved shape of a Fib drawing's options, the
// price of a level (linear or on a log scale), reading and showing a level typed by the user, and the
// edits the settings panel makes. fib-panel.js renders the pure-black modal; drawings.js renders levels.

export const FIB_DEFAULT_LEVELS = [
  { value: 0, color: '#8E8A82' }, { value: 0.705, color: '#10B981' },
  { value: 0.382, color: '#FF9800' }, { value: 0.5, color: '#EF4444' },
  { value: 0.7, color: '#9CA3AF' }, { value: 0.79, color: '#38BDF8' },
  { value: 1, color: '#8E8A82' }, { value: 1.618, color: '#8E8A82' },
  { value: 2.618, color: '#8E8A82' }, { value: 3.618, color: '#8E8A82' },
  { value: 4.236, color: '#8E8A82' }, { value: 1.272, color: '#8E8A82' },
  { value: 1.414, color: '#8E8A82' }, { value: 2.272, color: '#8E8A82' },
  { value: 2.414, color: '#8E8A82' }, { value: 2, color: '#8E8A82' },
  { value: 3, color: '#8E8A82' }, { value: 3.272, color: '#8E8A82' },
  { value: 4.272, color: '#8E8A82' }, { value: 4, color: '#8E8A82' },
  { value: 4.618, color: '#8E8A82' }, { value: 4.414, color: '#8E8A82' },
  { value: 4.764, color: '#8E8A82' },
];

const DEFAULT_ON = new Set([0, 0.5, 0.705, 0.79, 1]);

export const FIB_OPTIONS = ['trend', 'showLevel', 'showPrice', 'fill', 'extendLeft', 'extendRight', 'log', 'useOneColor'];
const OPTION_DEFAULTS = {
  trend: true, showLevel: true, showPrice: true, fill: true,
  extendLeft: false, extendRight: false, log: false, useOneColor: false,
};

export const FIB_LIMITS = { maxLevels: 24, maxAbs: 1000 };
const NEW_LEVEL_COLOR = '#8E8A82';
const EXTENSIONS = [1.272, 1.618, 2, 2.618, 3.618, 4.236];

const isColor = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
const clampValue = (v) => Math.max(-FIB_LIMITS.maxAbs, Math.min(FIB_LIMITS.maxAbs, v));

export function fibOf(d) {
  const saved = d?.fib && typeof d.fib === 'object' ? d.fib : {};
  const cfg = {};
  const legacyHidden = d?.labels === false;
  for (const key of FIB_OPTIONS) {
    const fallback = legacyHidden && (key === 'showLevel' || key === 'showPrice') ? false : OPTION_DEFAULTS[key];
    cfg[key] = typeof saved[key] === 'boolean' ? saved[key] : fallback;
  }
  cfg.trendColor = isColor(saved.trendColor) ? saved.trendColor : '#8E8A82';
  cfg.lineWidth = Number.isFinite(saved.lineWidth) ? Math.max(1, Math.min(5, Math.round(saved.lineWidth))) : 2;
  cfg.lineStyle = ['solid', 'dashed', 'dotted'].includes(saved.lineStyle) ? saved.lineStyle : 'solid';
  cfg.oneColor = isColor(saved.oneColor) ? saved.oneColor : '#3B82F6';
  cfg.bgOpacity = Number.isFinite(saved.bgOpacity) ? Math.max(0, Math.min(100, Math.round(saved.bgOpacity))) : 12;

  const levels = Array.isArray(saved.levels)
    ? saved.levels.filter((l) => l && Number.isFinite(l.value)).slice(0, FIB_LIMITS.maxLevels)
      .map((l) => ({ value: clampValue(l.value), color: isColor(l.color) ? l.color : NEW_LEVEL_COLOR, on: l.on !== false }))
    : null;
  cfg.levels = levels ?? FIB_DEFAULT_LEVELS.map((l) => ({ ...l, on: DEFAULT_ON.has(l.value) }));
  return cfg;
}

export const activeLevels = (cfg) => cfg.levels.filter((l) => l.on).sort((a, b) => a.value - b.value);

export function levelPrice(price1, price2, value, log = false) {
  if (log && price1 > 0 && price2 > 0) return Math.exp(Math.log(price2) + (Math.log(price1) - Math.log(price2)) * value);
  return price2 + (price1 - price2) * value;
}

export function parseLevel(text) {
  let s = String(text ?? '').trim().replace(',', '.');
  const percent = s.endsWith('%');
  if (percent) s = s.slice(0, -1).trim();
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const n = Number(s) / (percent ? 100 : 1);
  return Number.isFinite(n) ? clampValue(Math.round(n * 1e6) / 1e6) : null;
}

export const formatLevel = (value) => String(+Number(value).toFixed(4));

export function labelText(cfg, value, priceText) {
  if (cfg.showLevel && cfg.showPrice) return `${formatLevel(value)} (${priceText})`;
  if (cfg.showLevel) return formatLevel(value);
  if (cfg.showPrice) return priceText;
  return '';
}

export function setLevel(cfg, index, patch) {
  if (!cfg.levels[index]) return cfg;
  const next = { ...cfg.levels[index] };
  if ('value' in patch && Number.isFinite(patch.value)) next.value = clampValue(patch.value);
  if ('color' in patch && isColor(patch.color)) next.color = patch.color;
  if ('on' in patch) next.on = !!patch.on;
  return { ...cfg, levels: cfg.levels.map((l, i) => (i === index ? next : l)) };
}

export function addLevel(cfg) {
  if (cfg.levels.length >= FIB_LIMITS.maxLevels) return cfg;
  const have = new Set(cfg.levels.map((l) => l.value));
  const value = EXTENSIONS.find((v) => !have.has(v)) ?? 0;
  return { ...cfg, levels: [...cfg.levels, { value, color: NEW_LEVEL_COLOR, on: true }] };
}

export function removeLevel(cfg, index) {
  return { ...cfg, levels: cfg.levels.filter((_, i) => i !== index) };
}

export function setOption(cfg, key, on) {
  return FIB_OPTIONS.includes(key) ? { ...cfg, [key]: !!on } : cfg;
}
