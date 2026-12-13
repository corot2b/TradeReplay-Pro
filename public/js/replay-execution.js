/** The same assumed OHLC path drives both the forming candle and replay fills. */
export function replayPath(bar) {
  return bar.close >= bar.open
    ? [bar.open, bar.low, bar.high, bar.close]
    : [bar.open, bar.high, bar.low, bar.close];
}

/** Partial bar at fraction [0, 1], without revealing future extrema. */
export function formingReplayBar(bar, frac) {
  const f = Math.min(1, Math.max(0, frac));
  if (f >= 1) return { ...bar };
  const path = replayPath(bar), progress = f * 3;
  const i = Math.min(2, Math.floor(progress));
  const close = path[i] + (path[i + 1] - path[i]) * (progress - i);
  const reached = [...path.slice(0, i + 1), close];
  return { ...bar, high: Math.max(...reached), low: Math.min(...reached), close, volume: (bar.volume || 0) * f };
}

// Start at the candle containing the account clock; do not scan the entire history each tick.
function firstBar(bars, clock, seconds, shift) {
  let lo = 0, hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (bars[mid].time - shift + seconds <= clock) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Execute only newly elapsed price segments, preserving wicks and excluding pre-entry prices. */
export function advanceReplayAccount(view, account, to) {
  const from = account.clock;
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return [];
  const symbol = view.state.symbol, fills = [];
  const shift = view.meta.tzOffset || 0;
  const micro = view.replay.micro;
  const walk = (a, b, kind, time) => {
    account.last[symbol] = b;
    if (account.hasWork(symbol)) fills.push(...account.walk(symbol, [[a, b, kind]], time));
  };
  const run = (bar, seconds, offset, begin, end) => {
    const start = bar.time - offset;
    if (begin <= start) walk(account.last[symbol] ?? bar.open, bar.open, 'gap', start);
    const path = replayPath(bar);
    for (let i = 0; i < 3; i++) {
      const a = start + seconds * i / 3, b = start + seconds * (i + 1) / 3;
      const left = Math.max(begin, a), right = Math.min(end, b);
      if (right <= left) continue;
      const price = (time) => path[i] + (path[i + 1] - path[i]) * ((time - a) / (b - a));
      walk(price(left), price(right), 'range', right);
    }
  };
  const bars = view.replay.all;
  for (let i = firstBar(bars, from, view.tf.sec, shift); i < bars.length; i++) {
    const bar = bars[i], start = bar.time - shift;
    if (start >= to) break;
    const begin = Math.max(from, start), end = Math.min(to, start + view.tf.sec);
    let cursor = begin;
    if (micro?.bars.length) {
      const offset = micro.shift ?? shift, seconds = micro.tf.sec;
      for (let j = firstBar(micro.bars, begin, seconds, offset); j < micro.bars.length; j++) {
        const sub = micro.bars[j], subStart = sub.time - offset;
        if (subStart >= end) break;
        if (subStart < start) continue;
        if (subStart > cursor) run(bar, view.tf.sec, shift, cursor, subStart);
        const subEnd = Math.min(end, subStart + seconds);
        run(sub, seconds, offset, Math.max(cursor, subStart), subEnd);
        cursor = subEnd;
      }
    }
    if (cursor < end) run(bar, view.tf.sec, shift, cursor, end);
  }
  account.clock = to;
  return fills;
}
