export function mergeOptions(target, patch) {
  for (const [key, value] of Object.entries(patch || {})) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (!target[key] || typeof target[key] !== 'object') target[key] = {};
      mergeOptions(target[key], value);
    } else target[key] = value;
  }
  return target;
}

export function timestamp(time) {
  if (typeof time === 'number') return time;
  if (typeof time === 'string') return Date.parse(time) / 1000;
  return Date.UTC(time.year, time.month - 1, time.day) / 1000;
}

export function lowerBound(values, value) {
  let lo = 0, hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid] < value) lo = mid + 1; else hi = mid;
  }
  return lo;
}

export function niceStep(span, count = 6) {
  const rough = Math.max(1e-12, span / count);
  const power = 10 ** Math.floor(Math.log10(rough));
  const unit = rough / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
}

export const logPrice = (price) => Math.sign(price) * Math.log1p(Math.abs(price));
export const expPrice = (value) => Math.sign(value) * Math.expm1(Math.abs(value));

export function validatePoints(points) {
  let previous = -Infinity;
  for (const point of points) {
    const time = timestamp(point.time);
    if (!Number.isFinite(time) || time <= previous) throw new Error('Chart times must be finite and strictly increasing');
    for (const key of ['open', 'high', 'low', 'close', 'value']) {
      if (point[key] != null && !Number.isFinite(point[key])) throw new Error(`Invalid chart ${key}`);
    }
    previous = time;
  }
}
