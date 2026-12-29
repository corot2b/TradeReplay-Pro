// Binance closes are inclusive millisecond timestamps. A chart bucket is real
// only once all its distinct component klines have closed without a gap.
const intervals = new Map([[86400, '1d'], [14400, '4h'], [7200, '2h'], [3600, '1h'],
  [1800, '30m'], [900, '15m'], [300, '5m'], [180, '3m'], [60, '1m']]);

function component(tfSec) {
  return [...intervals.keys()].find(sec => tfSec >= sec && tfSec % sec === 0);
}

export function klineInterval(tfSec) {
  return intervals.get(component(tfSec)) || '1m';
}

export function closedDeltas(rows, tfSec, cutoffMs) {
  const unit = component(tfSec);
  const deltas = new Map();
  if (!unit || !Number.isFinite(cutoffMs)) return deltas;
  const seen = new Set();
  for (const row of rows) {
    const open = +row[0] / 1000;
    const total = +row[5], buy = +row[9], price = +row[4];
    if (!Number.isInteger(open) || open % unit || seen.has(open) ||
        +row[6] !== (open + unit) * 1000 - 1 || +row[6] >= cutoffMs ||
        ![total, buy, price].every(Number.isFinite) || buy < 0 || total < buy || price <= 0) continue;
    const start = Math.floor(open / tfSec) * tfSec;
    if ((start + tfSec) * 1000 > cutoffMs) continue;
    seen.add(open);
    const d = deltas.get(start) || { endSec: start + tfSec, count: 0, buyVol: 0, sellVol: 0,
      delta: 0, usd: 0, totalUsd: 0, isReal: true };
    d.count++;
    d.buyVol += buy;
    d.sellVol += total - buy;
    d.delta = d.buyVol - d.sellVol;
    d.usd += (2 * buy - total) * price;
    d.totalUsd += total * price;
    deltas.set(start, d);
  }
  for (const [start, d] of deltas) if (d.count !== tfSec / unit) deltas.delete(start);
  return deltas;
}
