/** The visible chart interval in UTC, independent of the chart's exchange-time offset. */
export function captureVisibleUtcRange(timeScale, utcAt) {
  const range = timeScale?.getVisibleLogicalRange?.();
  if (!range) return null;
  const from = timeScale.logicalToTime(range.from);
  const to = timeScale.logicalToTime(range.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null;
  return { from: utcAt(from), to: utcAt(to) };
}

/** Restore a captured UTC interval on a new timeframe and its chart-time offset. */
export function restoreVisibleUtcRange(timeScale, range, chartTimeOffset = 0) {
  if (!range || !timeScale?.timeToLogical || !Number.isFinite(range.from) || !Number.isFinite(range.to)) return false;
  const from = timeScale.timeToLogical(range.from + chartTimeOffset);
  const to = timeScale.timeToLogical(range.to + chartTimeOffset);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return false;
  timeScale.setVisibleLogicalRange({ from, to });
  return true;
}
