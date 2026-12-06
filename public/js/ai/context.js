// Builds the chart context the assistant reasons about.
//
// Facts come from the live ChartView: the bars it is actually showing (already truncated by the
// replay cursor), its timeframe, the replay clock, indicators with their current values, and the
// user's own drawings. The screenshot (see assistant panel) is a secondary visual check; the
// numbers here are the source of truth.
//
// Nothing in this file reads candles beyond the replay cursor: `view.bars` is the revealed part.

const isNum = Number.isFinite;

function compactBar(b, utcAt) {
  return {
    t: utcAt(b.time),
    o: round(b.open),
    h: round(b.high),
    l: round(b.low),
    c: round(b.close),
    v: isNum(b.volume) ? round(b.volume, 2) : null,
  };
}

function round(v, digits = 6) {
  if (!isNum(v)) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

function lastValue(arr) {
  if (!Array.isArray(arr)) return null;
  for (let i = arr.length - 1; i >= 0; i--) {
    if (isNum(arr[i])) return arr[i];
  }
  return null;
}

function indicatorSnapshot(view) {
  const out = [];
  if (!view?.live || !view.bars?.length) return out;
  const last = view.bars.length - 1;
  for (const entry of view.live.values()) {
    if (!entry || entry.script || !entry.def) continue;
    const def = entry.def;
    const values = [];
    for (const plot of def.plots || []) {
      const arr = entry.out?.[plot.key];
      let v = null;
      if (Array.isArray(arr)) {
        // Respect outLen: a calc may return shorter arrays on early bars.
        for (let i = Math.min(last, arr.length - 1); i >= 0; i--) {
          if (isNum(arr[i])) { v = arr[i]; break; }
        }
      }
      values.push({ plot: plot.key, label: plot.title || plot.key, value: round(v, 6) });
    }
    out.push({
      name: def.name,
      short: def.short || def.name,
      overlay: !!def.overlay,
      params: { ...entry.inst?.params },
      values: values.slice(0, 8),
    });
  }
  return out.slice(0, 24);
}

function drawingSnapshot(view) {
  const items = view?.drawings?.items || [];
  const out = [];
  for (const d of items.slice(0, 120)) {
    if (!d || !d.type) continue;
    const pts = [d.p1, d.p2, d.p3].filter(Boolean).map((p) => ({
      t: isNum(p.time) ? view.utcAt(p.time) : null,
      price: round(p.price, 6),
    }));
    out.push({
      id: d.id,
      type: d.type,
      text: d.text ? String(d.text).slice(0, 120) : null,
      color: d.color || null,
      points: pts,
    });
  }
  return out;
}

function visibleSnapshot(view) {
  const bars = view?.bars || [];
  if (!bars.length) return null;
  const range = view.chart?.timeScale?.().getVisibleLogicalRange?.();
  let from = 0;
  let to = bars.length - 1;
  if (range) {
    from = Math.max(0, Math.floor(range.from));
    to = Math.min(bars.length - 1, Math.ceil(range.to));
  }
  if (to < from) return null;
  const utcAt = (t) => view.utcAt(t);
  return {
    fromIndex: from,
    toIndex: to,
    barsOnScreen: to - from + 1,
    fromTime: utcAt(bars[from].time),
    toTime: utcAt(bars[to].time),
    high: round(Math.max(...bars.slice(from, to + 1).map((b) => b.high))),
    low: round(Math.min(...bars.slice(from, to + 1).map((b) => b.low))),
  };
}

/**
 * @param {object} view          active ChartView
 * @param {object} [options]
 * @param {number} [options.maxBars=240]  recent candles to include
 * @param {object} [options.account]      paper/replay account (positions, trades)
 * @param {object} [options.session]      backtest session being replayed
 * @param {object} [options.strategy]     { name, rules } of the selected strategy
 * @param {object} [options.concepts]     pre-computed concept summary (see concepts.js)
 * @param {object} [options.extra]        anything else the caller wants the model to see
 */
export function buildChartContext(view, options = {}) {
  const {
    maxBars = 240, account = null, session = null, strategy = null, concepts = null, extra = null,
  } = options;

  const base = {
    generatedAt: new Date().toISOString(),
    chartLoaded: false,
    symbol: null,
    ticker: null,
    exchange: null,
    timeframe: null,
    chartType: null,
    replay: null,
    session: session ? {
      id: session.id || null,
      name: session.name || null,
      strategy: session.strategy || null,
      startDate: session.startDate || null,
      endDate: session.endDate || null,
      balance: isNum(Number(session.balance)) ? Number(session.balance) : null,
      mode: session.mode || null,
    } : null,
    strategy: strategy ? { name: strategy.name || null, rules: strategy.rules || null } : null,
    visibleRange: null,
    lastPrice: null,
    lastBarTime: null,
    bars: [],
    indicators: [],
    drawings: [],
    concepts: concepts || null,
    tradeState: null,
    extra: extra || null,
  };

  if (!view || view.destroyed) return base;
  const bars = view.bars || [];
  const utcAt = (t) => view.utcAt(t);

  base.chartLoaded = !!view.main && bars.length > 0;
  base.symbol = view.state?.symbol || null;
  base.ticker = view.ticker || null;
  base.exchange = view.meta?.exchange || null;
  base.timeframe = view.tf ? { id: view.tf.id, label: view.tf.label, sec: view.tf.sec } : null;
  base.chartType = view.state?.chartType || null;

  if (view.replay) {
    const r = view.replay;
    const last = bars[bars.length - 1];
    base.replay = {
      active: true,
      playing: !!r.playing,
      clock: isNum(r.clock) ? r.clock : null,
      lastCandleTime: last ? utcAt(last.time) : null,
      lastCandleClosed: last ? utcAt(last.time) + (view.tf?.sec || 0) <= (r.clock || 0) : null,
      startTime: isNum(r.startTime) ? utcAt(r.startTime) : null,
      stepSec: r.step || null,
      canGoFurther: !!r.more,
    };
  } else if (view.session) {
    base.replay = { active: false, sessionPaused: true };
  }

  if (bars.length) {
    const n = Math.max(5, Math.min(600, maxBars | 0));
    const from = Math.max(0, bars.length - n);
    base.bars = bars.slice(from).map((b) => compactBar(b, utcAt));
    const last = bars[bars.length - 1];
    base.lastPrice = round(last.close, 6);
    base.lastBarTime = utcAt(last.time);
    base.lastCandleClosed = base.replay?.active
      ? base.replay.lastCandleClosed
      : true;
  }

  base.visibleRange = visibleSnapshot(view);
  base.indicators = indicatorSnapshot(view);
  base.drawings = drawingSnapshot(view);

  if (account && typeof account === 'object') {
    // PaperAccount keeps positions keyed by symbol; risk is the initial stop distance × size.
    const positions = Object.entries(account.positions || {})
      .filter(([, p]) => p && isNum(p.qty))
      .slice(0, 12)
      .map(([symbol, p]) => ({
        symbol,
        side: p.qty > 0 ? 'long' : 'short',
        qty: round(Math.abs(p.qty), 4),
        avg: round(p.avg, 6),
        openedAt: isNum(p.opened) ? p.opened : null,
        sl: round(p.sl, 6),
        tp: round(p.tp, 6),
        risk: isNum(p.riskPerUnit) ? round(Math.abs(p.riskPerUnit * p.qty), 6) : null,
      }));
    const trades = (account.trades || []).slice(-20).map((t) => ({
      id: t.id,
      symbol: t.symbol,
      side: t.side,
      qty: round(t.qty, 4),
      entry: round(t.entry, 6),
      exit: round(t.exit, 6),
      pnl: round(t.pnl, 2),
      pnlPct: round(t.pnlPct, 3),
      entryTime: isNum(t.entryTime) ? t.entryTime : null,
      exitTime: isNum(t.exitTime) ? t.exitTime : null,
      risk: round(t.risk, 6),
      maeR: round(t.maeR, 3),
      mfeR: round(t.mfeR, 3),
      tags: Array.isArray(t.tags) ? t.tags.slice(0, 6) : [],
      reason: t.reason || null,
    }));
    base.tradeState = {
      balance: round(isNum(account.cash) ? account.cash : account.settings?.balance, 2),
      equity: round(account.equity, 2),
      openPositions: positions,
      recentTrades: trades,
      closedCount: (account.trades || []).length,
    };
  }

  return base;
}

/** A short human-readable digest of the context, used in the chat header. */
export function contextDigest(ctx) {
  if (!ctx?.chartLoaded) return 'No chart data';
  const parts = [ctx.ticker || ctx.symbol, ctx.timeframe?.id].filter(Boolean);
  if (ctx.replay?.active) {
    const d = ctx.replay.lastCandleTime ? new Date(ctx.replay.lastCandleTime * 1000) : null;
    if (d) parts.push(`replay ${d.toISOString().slice(0, 16).replace('T', ' ')}Z`);
  }
  parts.push(`${ctx.bars?.length || 0} bars`);
  return parts.join(' · ');
}
