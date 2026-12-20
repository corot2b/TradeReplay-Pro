// Line style (solid, dashed, dotted) and thickness for the line drawings. Pure functions, shared by
// the canvas renderer (drawings.js) and the drawing's toolbar (chart-view.js).

export const STROKE_STYLES = ['solid', 'dashed', 'dotted'];
export const STROKE_WIDTH = { min: 1, max: 20, default: 2 };

/** Drawings whose line or border can be styled and resized in thickness. */
export const STROKE_TOOLS = new Set([
  'trend', 'ray', 'extended', 'arrow', 'channel', 'hline', 'hray', 'vline', 'avwap', 'priceNote',
  'trendAngle', 'infoLine', 'regressionTrend', 'flatChannel', 'disjointChannel',
  'pitchfork', 'schiffPitchfork', 'modSchiffPitchfork', 'insidePitchfork',
  'fibExtension', 'fibTrendExt', 'fibProjection', 'fibChannel', 'fibTimeZone', 'fibFan',
  'fibArc', 'fibCircle', 'fibSpiral', 'fibWedge', 'fibExpansion',
  'rect', 'rotatedRect', 'circle', 'ellipse', 'triangle', 'polyline', 'polygon', 'curve', 'arc',
  'path', 'brush', 'highlighter', 'arrowMarker', 'priceRange', 'dateRange', 'datePriceRange',
  'gannBox', 'gannFan', 'gannSquare', 'gannSquareFixed', 'gannSquare9', 'gannWheel',
  'xabcd', 'abcd', 'headShoulders', 'elliottImpulse', 'elliottCorrection', 'elliottTriangle',
  'elliottDouble', 'elliottTriple', 'cyclicLines', 'timeCycles',
  'riskReward', 'barsPattern', 'ghostFeed', 'forecast', 'forecastRange', 'priceMeasure', 'timeMeasure',
  'vwap', 'sessionHL', 'prevDayHL', 'prevWeekHL', 'prevMonthHL', 'ohlcLevels',
  'srZone', 'sdZone', 'orderBlock', 'fvgZone', 'liquidityZone',
]);

/** Thickness a tool draws with until the user picks one. */
const DEFAULT_WIDTH = { vline: 1.5, rect: 1 };

/** A thickness the canvas can draw: a whole number of pixels from 1 to 20. */
export const clampWidth = (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(STROKE_WIDTH.min, Math.min(STROKE_WIDTH.max, n)) : STROKE_WIDTH.default;
};

/** Canvas dash pattern for a style. Gaps grow with the thickness so thick lines stay readable. */
export function dashFor(style, width) {
  const k = Math.max(1, width);
  if (style === 'dashed') return [4 * k + 2, 3 * k + 1];
  if (style === 'dotted') return [k, 2 * k];
  return [];
}

/** { style, width, dash } of a drawing; anything missing or invalid (saved data) falls back to the default. */
export function strokeOf(d) {
  const style = STROKE_STYLES.includes(d?.style) ? d.style : 'solid';
  const fallback = DEFAULT_WIDTH[d?.type] ?? STROKE_WIDTH.default;
  const rawW = Number.isFinite(d?.width) ? d.width : (Number.isFinite(d?.lineWidth) ? d.lineWidth : fallback);
  const width = Math.max(STROKE_WIDTH.min, Math.min(STROKE_WIDTH.max, rawW));
  return { style, width, dash: dashFor(style, width) };
}
