// TradeReplay Pro — the single source of truth for every trading statistic.
//
// Definitions follow closed-trade analytics (and FX Replay's documented behaviour):
//   win rate      = wins / (wins + losses)            breakeven trades excluded
//   profit factor = gross profit / gross loss         no losing trades => null ("—")
//   expectancy    = net P&L / every closed trade      breakeven included
//   max drawdown  = deepest peak-to-trough equity fall, as % of that peak
//   avg drawdown  = mean depth of drawdown episodes (peak -> recovery)
//   sessions/hours/weekdays group by the trade's OPEN time, in UTC
//   R-multiples use the initial stop distance recorded when the position opened
//
// Open positions and deposits/withdrawals never enter these figures. MT5 deal P&L
// already includes commission, swap and fee; paper-trade P&L already includes commission.

const DAY_MS = 86400000;

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// Exclusive UTC windows, checked in this order so the London/New York overlap counts
// as New York (the busiest part of the day). FX Replay does not publish its boundaries.
export const SESSIONS = [
  { id: 'out', label: 'Out of session', from: 21, to: 24 },
  { id: 'asia', label: 'Asia', from: 0, to: 7 },
  { id: 'london', label: 'London', from: 7, to: 12 },
  { id: 'newyork', label: 'New York', from: 12, to: 21 },
];

/** Trade times arrive as epoch seconds (MT5, paper, replay) or milliseconds. */
export function toMillis(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n > 1e12 ? n : n * 1000;
}

export function sessionOfHour(hour) {
  return SESSIONS.find((s) => hour >= s.from && hour < s.to) || SESSIONS[0];
}

/** One closed trade, normalised. Returns null for anything without a finite P&L. */
export function normalizeTrade(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const pnl = Number(raw.pnl);
  if (!Number.isFinite(pnl)) return null;
  const closeTime = toMillis(raw.exitTime ?? raw.closeTime ?? raw.time ?? raw.closedAt);
  const openTime = toMillis(raw.entryTime ?? raw.openTime ?? raw.openedAt) || closeTime;
  const side = String(raw.side || '').toLowerCase();
  const risk = Number(raw.risk ?? raw.initialRisk);
  const maeR = Number(raw.maeR);
  const mfeR = Number(raw.mfeR);
  return {
    index,
    id: raw.id ?? raw.ticket ?? `t${index}`,
    symbol: String(raw.symbol || '—'),
    side: side === 'sell' || side === 'short' ? 'sell' : 'buy',
    qty: Number(raw.qty ?? raw.volume) || 0,
    entry: raw.entry == null ? null : Number(raw.entry),
    exit: raw.exit == null ? null : Number(raw.exit),
    pnl,
    openTime,
    closeTime,
    risk: Number.isFinite(risk) && risk > 0 ? risk : null,
    maeR: Number.isFinite(maeR) ? maeR : null,
    mfeR: Number.isFinite(mfeR) ? mfeR : null,
  };
}

const emptyBucket = () => ({ total: 0, wins: 0, losses: 0, be: 0, pos: 0, neg: 0, pnl: 0 });

function addToBucket(b, pnl) {
  b.total++;
  b.pnl += pnl;
  if (pnl > 0) { b.wins++; b.pos += pnl; }
  else if (pnl < 0) { b.losses++; b.neg += -pnl; }
  else b.be++;
}

function finishBucket(b) {
  return {
    ...b,
    // FX Replay: breakeven trades are excluded from the win-rate denominator.
    pct: b.wins + b.losses ? (b.wins / (b.wins + b.losses)) * 100 : null,
    avg: b.total ? b.pnl / b.total : 0,
  };
}

function monthLabel(key) {
  const [y, m] = key.split('-');
  const name = new Date(Date.UTC(Number(y), Number(m) - 1, 1))
    .toLocaleString('en-US', { month: 'short' });
  return `${name} '${y.slice(2)}`;
}

function dateLabel(key) {
  return new Date(`${key}T00:00:00Z`)
    .toLocaleString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function streakStats(trades) {
  const runs = { win: [], loss: [] };
  let type = null;
  let length = 0;
  const flush = () => {
    if (type && length) runs[type].push(length);
    type = null;
    length = 0;
  };
  for (const t of trades) {
    const next = t.pnl > 0 ? 'win' : t.pnl < 0 ? 'loss' : null;
    if (!next) { flush(); continue; } // a scratch trade ends a run
    if (next === type) length++;
    else { flush(); type = next; length = 1; }
  }
  flush();
  const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);
  return {
    maxWinStreak: runs.win.length ? Math.max(...runs.win) : 0,
    maxLossStreak: runs.loss.length ? Math.max(...runs.loss) : 0,
    avgWinStreak: mean(runs.win),
    avgLossStreak: mean(runs.loss),
    currentStreak: type ? { type, length } : null,
  };
}

/**
 * Every statistic the dashboard shows, from a list of closed trades.
 * @param {Array<object>} rawTrades
 * @param {{ startBalance?: number }} [options]
 */
export function computeMetrics(rawTrades, options = {}) {
  const normalized = (Array.isArray(rawTrades) ? rawTrades : [])
    .map((t, i) => normalizeTrade(t, i))
    .filter(Boolean)
    .sort((a, b) => (a.closeTime - b.closeTime) || (a.index - b.index));

  // Duplicate ids (e.g. one position re-sent by the connector) must not double-count.
  const seen = new Set();
  const trades = normalized.filter((t) => {
    const key = String(t.id);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const startBalance = Number.isFinite(Number(options.startBalance)) && Number(options.startBalance) > 0
    ? Number(options.startBalance) : 0;

  const wins = trades.filter((t) => t.pnl > 0);
  const losses = trades.filter((t) => t.pnl < 0);
  const breakeven = trades.filter((t) => t.pnl === 0);
  const grossProfit = wins.reduce((a, t) => a + t.pnl, 0);
  const grossLoss = Math.abs(losses.reduce((a, t) => a + t.pnl, 0));
  const netPnl = trades.reduce((a, t) => a + t.pnl, 0);
  const avgWin = wins.length ? grossProfit / wins.length : 0;
  const avgLoss = losses.length ? grossLoss / losses.length : 0;
  const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : null;
  const winRate = wins.length + losses.length ? (wins.length / (wins.length + losses.length)) * 100 : null;
  const expectancy = trades.length ? netPnl / trades.length : 0;
  const payoffRatio = avgLoss > 0 ? avgWin / avgLoss : null;

  // --- equity curve and drawdown, measured from the running peak ------------------
  const equityPts = [startBalance];
  const ddSeries = [0]; // % below the peak at each closed trade, 0 at a new high
  const ddMoneySeries = [0];
  const episodes = [];
  let equity = startBalance;
  let peak = startBalance;
  let maxDdMoney = 0;
  let maxDdPct = 0;
  let open = null;

  for (const t of trades) {
    equity += t.pnl;
    equityPts.push(equity);
    if (equity > peak) peak = equity;
    const ddMoney = equity - peak; // <= 0
    const ddPct = peak > 0 ? (ddMoney / peak) * 100 : 0;
    ddSeries.push(ddPct);
    ddMoneySeries.push(ddMoney);
    if (-ddMoney > maxDdMoney) maxDdMoney = -ddMoney;
    if (-ddPct > maxDdPct) maxDdPct = -ddPct;

    if (ddMoney < 0) {
      if (!open) {
        open = { peak, troughMoney: ddMoney, troughPct: ddPct, troughTime: t.closeTime };
      } else if (ddMoney < open.troughMoney) {
        open.troughMoney = ddMoney;
        open.troughPct = ddPct;
        open.troughTime = t.closeTime;
      }
    } else if (open) {
      open.recoveryTime = t.closeTime;
      episodes.push(open);
      open = null;
    }
  }
  if (open) episodes.push(open); // still underwater when the data ends

  const closedEpisodes = episodes.filter((e) => e.recoveryTime);
  const avgDdPct = episodes.length
    ? episodes.reduce((a, e) => a + -e.troughPct, 0) / episodes.length : 0;
  const avgDdMoney = episodes.length
    ? episodes.reduce((a, e) => a + -e.troughMoney, 0) / episodes.length : 0;
  const avgRecoveryDays = closedEpisodes.length
    ? closedEpisodes.reduce((a, e) => a + (e.recoveryTime - e.troughTime) / DAY_MS, 0) / closedEpisodes.length
    : null;
  const currentDdPct = ddSeries[ddSeries.length - 1] || 0;
  const equityHigh = Math.max(startBalance, ...equityPts);
  const equityLow = Math.min(startBalance, ...equityPts);

  // --- per-symbol, per-side, per-time buckets ------------------------------------
  const bySymbol = new Map();
  const sideStats = { buy: emptyBucket(), sell: emptyBucket() };
  const byHour = new Map();
  const byWeekday = WEEKDAYS.map((label) => ({ label, ...emptyBucket() }));
  const byMonth = new Map();
  const byDate = new Map();
  const bySession = new Map(SESSIONS.map((s) => [s.id, { id: s.id, label: s.label, ...emptyBucket() }]));

  for (const t of trades) {
    if (!bySymbol.has(t.symbol)) bySymbol.set(t.symbol, { label: t.symbol, ...emptyBucket() });
    addToBucket(bySymbol.get(t.symbol), t.pnl);
    addToBucket(sideStats[t.side], t.pnl);

    // Time-of-day stats follow the OPEN time (FX Replay), the calendar follows the close.
    const when = new Date(t.openTime || t.closeTime);
    const hour = when.getUTCHours();
    const hb = byHour.get(hour) ?? byHour.set(hour, { hour, label: `${String(hour).padStart(2, '0')}:00`, ...emptyBucket() }).get(hour);
    addToBucket(hb, t.pnl);

    const wd = byWeekday[when.getUTCDay()];
    addToBucket(wd, t.pnl);

    addToBucket(bySession.get(sessionOfHour(hour).id), t.pnl);

    const closed = new Date(t.closeTime || t.openTime);
    const monthKey = `${closed.getUTCFullYear()}-${String(closed.getUTCMonth() + 1).padStart(2, '0')}`;
    const mb = byMonth.get(monthKey) ?? byMonth.set(monthKey, { key: monthKey, label: monthLabel(monthKey), ...emptyBucket() }).get(monthKey);
    addToBucket(mb, t.pnl);

    const dateKey = `${closed.getUTCFullYear()}-${String(closed.getUTCMonth() + 1).padStart(2, '0')}-${String(closed.getUTCDate()).padStart(2, '0')}`;
    const db = byDate.get(dateKey) ?? byDate.set(dateKey, { key: dateKey, label: dateLabel(dateKey), weekday: WEEKDAYS[closed.getUTCDay()], ...emptyBucket() }).get(dateKey);
    addToBucket(db, t.pnl);
  }

  const byMonthRows = [...byMonth.values()].sort((a, b) => a.key.localeCompare(b.key)).map(finishBucket);
  const byDateRows = [...byDate.values()].sort((a, b) => a.key.localeCompare(b.key)).map(finishBucket);
  const tradedDates = byDateRows.filter((r) => r.total);
  const bestDay = tradedDates.length ? tradedDates.reduce((a, b) => (b.pnl > a.pnl ? b : a)) : null;
  const worstDay = tradedDates.length ? tradedDates.reduce((a, b) => (b.pnl < a.pnl ? b : a)) : null;
  const tradedWeekdays = byWeekday.filter((r) => r.total);
  const bestWeekday = tradedWeekdays.length ? tradedWeekdays.reduce((a, b) => (b.pnl > a.pnl ? b : a)) : null;
  const worstWeekday = tradedWeekdays.length ? tradedWeekdays.reduce((a, b) => (b.pnl < a.pnl ? b : a)) : null;

  const calendar = {};
  for (const row of byDateRows) calendar[row.key] = row;

  // --- R-multiples: only trades with a recorded initial stop distance ------------
  const rTrades = trades.filter((t) => t.risk);
  const rValues = rTrades.map((t) => t.pnl / t.risk);
  const avgR = rValues.length ? rValues.reduce((a, b) => a + b, 0) / rValues.length : null;
  const winR = rTrades.filter((t) => t.pnl > 0).map((t) => t.pnl / t.risk);
  const avgWinR = winR.length ? winR.reduce((a, b) => a + b, 0) / winR.length : null;
  const maxWinR = winR.length ? Math.max(...winR) : null;

  const winSizes = wins.map((t) => t.pnl);
  const lossSizes = losses.map((t) => -t.pnl);
  const stdDev = (list) => {
    if (list.length < 2) return 0;
    const mean = list.reduce((a, b) => a + b, 0) / list.length;
    return Math.sqrt(list.reduce((a, b) => a + (b - mean) ** 2, 0) / (list.length - 1));
  };

  const avgHoldMs = (() => {
    const spans = trades
      .filter((t) => t.openTime && t.closeTime && t.closeTime > t.openTime)
      .map((t) => t.closeTime - t.openTime);
    return spans.length ? spans.reduce((a, b) => a + b, 0) / spans.length : null;
  })();

  return {
    trades, wins, losses, breakeven, startBalance,
    netPnl, pnl: netPnl,
    pct: startBalance > 0 ? (netPnl / startBalance) * 100 : 0,
    balance: startBalance + netPnl,
    grossProfit, grossLoss, profitFactor,
    profitFactorLabel: profitFactor == null ? '—' : profitFactor.toFixed(2),
    winRate, winCount: wins.length, lossCount: losses.length, beCount: breakeven.length,
    avgWin, avgLoss, payoffRatio, expectancy,
    bestTrade: wins.length ? Math.max(...wins.map((t) => t.pnl)) : 0,
    worstTrade: losses.length ? Math.min(...losses.map((t) => t.pnl)) : 0,
    equityPts, ddSeries, ddMoneySeries, ddEpisodes: episodes,
    maxDdPct, maxDdMoney, avgDdPct, avgDdMoney, currentDdPct,
    avgRecoveryDays, ddFrequency: episodes.length,
    equityHigh, equityLow,
    ...streakStats(trades),
    byHour: [...byHour.values()].sort((a, b) => a.hour - b.hour).map(finishBucket),
    byWeekday: byWeekday.map(finishBucket),
    byMonth: byMonthRows,
    byDate: byDateRows,
    bySession: SESSIONS.map((s) => finishBucket(bySession.get(s.id))),
    bySymbol: [...bySymbol.values()].map(finishBucket).sort((a, b) => b.total - a.total),
    buyPct: trades.length ? (sideStats.buy.total / trades.length) * 100 : 0,
    sellPct: trades.length ? (sideStats.sell.total / trades.length) * 100 : 0,
    sideStats: { buy: finishBucket(sideStats.buy), sell: finishBucket(sideStats.sell) },
    bestDay, worstDay, bestWeekday, worstWeekday, calendar,
    rCount: rTrades.length, avgR, avgWinR, maxWinR,
    winStdDev: stdDev(winSizes), lossStdDev: stdDev(lossSizes),
    avgHoldMs,
  };
}
