// Backframe — the single source of truth for every trading statistic.
//
// Definitions follow closed-trade analytics (and FX Replay's documented behaviour):
//   win rate      = wins / (wins + losses)            breakeven trades excluded
//   profit factor = gross profit / gross loss         no losing trades => null ("—")
//   expectancy    = net P&L / every closed trade      breakeven included
//   max drawdown  = deepest peak-to-trough equity fall, as % of that peak
//   avg drawdown  = mean depth of drawdown episodes (peak -> recovery)
//   sessions/hours/weekdays group by the trade's OPEN time in the active timezone (default UTC)
//   R-multiples use the initial stop distance recorded when the position opened
//
// Open positions and deposits/withdrawals never enter these figures. MT5 deal P&L
// already includes commission, swap and fee; paper-trade P&L already includes commission.

const DAY_MS = 86400000;

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WD_MAP = Object.fromEntries(WEEKDAYS.map((w, i) => [w, i]));

export const SESSIONS = [
  { id: 'out', label: 'Out of session', from: 21, to: 24 },
  { id: 'asia', label: 'Asia', from: 0, to: 7 },
  { id: 'london', label: 'London', from: 7, to: 12 },
  { id: 'newyork', label: 'New York', from: 12, to: 21 },
];

export const MAE_BINS = [
  '0.0', '0.2', '0.4', '0.6', '0.8', '1.0', '1.2', '1.4',
  '1.6', '1.8', '2.0', '2.2', '2.4', '2.6', '2.8', '>=3.0',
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

const TZ_FORMATTERS = new Map();
function getTzFormatter(timeZone) {
  const key = timeZone || 'UTC';
  if (!TZ_FORMATTERS.has(key)) {
    try {
      TZ_FORMATTERS.set(key, new Intl.DateTimeFormat('en-US', {
        timeZone: key === 'local' ? undefined : key,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }));
    } catch {
      TZ_FORMATTERS.set(key, new Intl.DateTimeFormat('en-US', {
        timeZone: 'UTC',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }));
    }
  }
  return TZ_FORMATTERS.get(key);
}

/** Extract calendar/clock components of a timestamp in UTC or an IANA timezone. */
export function tzParts(ms, timeZone = 'UTC') {
  const d = new Date(ms || 0);
  if (!timeZone || timeZone === 'UTC' || timeZone === 'Etc/UTC') {
    return {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      weekday: d.getUTCDay(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
    };
  }
  const parts = getTzFormatter(timeZone).formatToParts(d);
  let year = 1970, month = 1, day = 1, weekday = 0, hour = 0, minute = 0;
  for (const p of parts) {
    if (p.type === 'year') year = Number(p.value);
    else if (p.type === 'month') month = Number(p.value);
    else if (p.type === 'day') day = Number(p.value);
    else if (p.type === 'hour') hour = Number(p.value) % 24;
    else if (p.type === 'minute') minute = Number(p.value);
    else if (p.type === 'weekday') weekday = WD_MAP[p.value.slice(0, 3)] ?? 0;
  }
  return { year, month, day, weekday, hour, minute };
}

/** One closed trade, normalised. Returns null for anything without a finite P&L. */
export function normalizeTrade(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.pnl == null || String(raw.pnl).trim() === '') return null;
  const pnl = Number(raw.pnl);
  if (!Number.isFinite(pnl)) return null;
  const closeTime = toMillis(raw.exitTime ?? raw.closeTime ?? raw.time ?? raw.closedAt);
  const openTime = toMillis(raw.entryTime ?? raw.openTime ?? raw.openedAt) || closeTime;
  const side = String(raw.side || '').toLowerCase();
  const risk = Number(raw.risk ?? raw.initialRisk);
  const maeR = Number(String(raw.maeR ?? '').trim() || NaN);
  const mfeR = Number(String(raw.mfeR ?? '').trim() || NaN);
  const pnlPctRaw = Number(String(raw.pnlPct ?? '').trim() || NaN);
  const tags = Array.isArray(raw.tags)
    ? raw.tags.map((x) => String(x || '').trim()).filter(Boolean)
    : typeof raw.tags === 'string' && raw.tags.trim()
      ? raw.tags.split(',').map((x) => x.trim()).filter(Boolean)
      : [];
  const durationMs = openTime && closeTime && closeTime >= openTime ? closeTime - openTime : null;
  return {
    index,
    id: raw.id ?? raw.ticket ?? `t${index}`,
    rawId: raw.rawId ?? null,
    symbol: String(raw.symbol || '—'),
    side: side === 'sell' || side === 'short' ? 'sell' : 'buy',
    qty: Number(raw.qty ?? raw.volume) || 0,
    entry: raw.entry == null ? null : Number(raw.entry),
    exit: raw.exit == null ? null : Number(raw.exit),
    pnl,
    pnlPct: Number.isFinite(pnlPctRaw) ? pnlPctRaw : null,
    openTime,
    closeTime,
    durationMs,
    risk: Number.isFinite(risk) && risk > 0 ? risk : null,
    maeR: Number.isFinite(maeR) ? maeR : null,
    mfeR: Number.isFinite(mfeR) ? mfeR : null,
    tags,
    reason: raw.reason ?? null,
    strategy: raw.strategy ?? null,
    sessionId: raw.sessionId ?? null,
    sessionName: raw.sessionName ?? null,
    sessionMode: raw.sessionMode ?? null,
  };
}

const emptyBucket = () => ({ total: 0, wins: 0, losses: 0, be: 0, pos: 0, neg: 0, pnl: 0, rSum: 0, rCount: 0 });

function addToBucket(b, t, outcome) {
  b.total++;
  b.pnl += t.pnl;
  // Breakeven tolerance affects counts; gross cash totals include every fill.
  if (t.pnl > 0) b.pos += t.pnl;
  else b.neg -= t.pnl;
  if (outcome === 'win') b.wins++;
  else if (outcome === 'loss') b.losses++;
  else b.be++;
  if (t.risk) {
    b.rSum += t.pnl / t.risk;
    b.rCount++;
  }
}

function finishBucket(b) {
  return {
    ...b,
    // FX Replay: breakeven trades are excluded from the win-rate denominator.
    pct: b.wins + b.losses ? (b.wins / (b.wins + b.losses)) * 100 : null,
    avg: b.total ? b.pnl / b.total : 0,
    avgRR: b.rCount ? b.rSum / b.rCount : null,
    profitFactor: b.neg > 0 ? b.pos / b.neg : null,
  };
}

function monthLabel(key) {
  const [y, m] = key.split('-');
  const name = new Date(Date.UTC(Number(y), Number(m) - 1, 1))
    .toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  return `${name} '${y.slice(2)}`;
}

function dateLabel(key) {
  return new Date(`${key}T00:00:00Z`)
    .toLocaleString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function streakStats(trades, outcomeOf) {
  const runs = { win: [], loss: [] };
  let type = null;
  let length = 0;
  const flush = () => {
    if (type && length) runs[type].push(length);
    type = null;
    length = 0;
  };
  for (const t of trades) {
    const o = outcomeOf(t);
    const next = o === 'win' ? 'win' : o === 'loss' ? 'loss' : null;
    if (!next) { flush(); continue; } // a scratch/BE trade ends a run
    if (next === type) length++;
    else { flush(); type = next; length = 1; }
  }
  const currentStreak = type ? { type, length } : null;
  flush();
  const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);
  return {
    maxWinStreak: runs.win.length ? Math.max(...runs.win) : 0,
    maxLossStreak: runs.loss.length ? Math.max(...runs.loss) : 0,
    avgWinStreak: mean(runs.win),
    avgLossStreak: mean(runs.loss),
    currentStreak,
  };
}

function resamplePnlCurve(points, bucketMs) {
  if (!bucketMs || points.length <= 2) return points;
  const map = new Map();
  for (const pt of points) {
    const key = pt.t ? Math.floor(pt.t / bucketMs) * bucketMs : 0;
    map.set(key, pt);
  }
  const out = [...map.values()];
  return out.length >= 2 ? out : points;
}

/**
 * Every statistic the dashboard shows, from a list of closed trades.
 * @param {Array<object>} rawTrades
 * @param {{ startBalance?: number, breakevenThreshold?: number, timezone?: string }} [options]
 */
export function computeMetrics(rawTrades, options = {}) {
  const normalized = (Array.isArray(rawTrades) ? rawTrades : [])
    .map((t, i) => normalizeTrade(t, i))
    .filter(Boolean)
    .sort((a, b) => (a.closeTime - b.closeTime) || (a.index - b.index));

  // Duplicate ids (e.g. one position re-sent by the connector) must not double-count,
  // while identically numbered trades from different sessions (both `t2`) must both be kept.
  const seen = new Set();
  const trades = normalized.filter((t) => {
    const key = t.sessionId ? `${t.sessionId}::${t.rawId ?? t.id}` : String(t.rawId ?? t.id);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const startBalance = Number.isFinite(Number(options.startBalance)) && Number(options.startBalance) > 0
    ? Number(options.startBalance) : 0;
  const beThreshold = Math.max(0, Number(options.breakevenThreshold) || 0);
  const timeZone = String(options.timezone || 'UTC');
  const outcomeOf = (t) => {
    if (beThreshold > 0) return Math.abs(t.pnl) <= beThreshold ? 'be' : (t.pnl > 0 ? 'win' : 'loss');
    return t.pnl > 0 ? 'win' : t.pnl < 0 ? 'loss' : 'be';
  };

  const wins = [];
  const losses = [];
  const breakeven = [];
  for (const t of trades) {
    const o = outcomeOf(t);
    if (o === 'win') wins.push(t);
    else if (o === 'loss') losses.push(t);
    else breakeven.push(t);
  }

  const grossProfit = trades.filter((t) => t.pnl > 0).reduce((a, t) => a + t.pnl, 0);
  const grossLoss = Math.abs(trades.filter((t) => t.pnl < 0).reduce((a, t) => a + t.pnl, 0));
  const netPnl = trades.reduce((a, t) => a + t.pnl, 0);
  const winPnlSum = wins.reduce((a, t) => a + t.pnl, 0);
  const lossPnlAbsSum = Math.abs(losses.reduce((a, t) => a + t.pnl, 0));
  const avgWin = wins.length ? winPnlSum / wins.length : 0;
  const avgLoss = losses.length ? lossPnlAbsSum / losses.length : 0;
  const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : null;
  const winRate = wins.length + losses.length ? (wins.length / (wins.length + losses.length)) * 100 : null;
  const expectancy = trades.length ? netPnl / trades.length : 0;
  const payoffRatio = avgLoss > 0 ? avgWin / avgLoss : null;

  // --- equity curve, P&L time series, and drawdown measured from running peak ---
  const equityPts = [startBalance];
  const pnlPts = [0];
  const ddSeries = [0]; // % below the peak at each closed trade, 0 at a new high
  const ddMoneySeries = [0];
  const ddLabels = ['Start'];
  const curvePoints = [{
    t: trades[0]?.openTime || trades[0]?.closeTime || Date.now(),
    pnl: 0,
    equity: startBalance,
    label: 'Start',
  }];
  const episodes = [];
  let equity = startBalance;
  let cumPnl = 0;
  let peak = startBalance;
  let maxDdMoney = 0;
  let maxDdPct = 0;
  let open = null;

  // Account % return per trade relative to running equity before trade (or startBalance)
  const tradeRetPcts = new Map();

  for (const t of trades) {
    const preEq = equity > 0 ? equity : startBalance;
    const retPct = preEq > 0 ? (t.pnl / preEq) * 100 : (t.pnlPct ?? 0);
    tradeRetPcts.set(t, retPct);

    equity += t.pnl;
    cumPnl += t.pnl;
    equityPts.push(equity);
    pnlPts.push(cumPnl);

    const cp = tzParts(t.closeTime || t.openTime, timeZone);
    const lbl = t.closeTime
      ? `${new Date(t.closeTime).toLocaleString('en-US', { month: 'short', day: 'numeric', timeZone: timeZone === 'local' ? undefined : (timeZone || 'UTC') })} · ${String(cp.hour).padStart(2, '0')}:${String(cp.minute).padStart(2, '0')}`
      : t.symbol;
    ddLabels.push(lbl);
    curvePoints.push({ t: t.closeTime || t.openTime, pnl: cumPnl, equity, label: lbl });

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
  if (open) episodes.push(open);

  const closedEpisodes = episodes.filter((e) => e.recoveryTime);
  const avgDdPct = episodes.length
    ? episodes.reduce((a, e) => a + -e.troughPct, 0) / episodes.length : 0;
  const avgDdMoney = episodes.length
    ? episodes.reduce((a, e) => a + -e.troughMoney, 0) / episodes.length : 0;
  const avgRecoveryDays = closedEpisodes.length
    ? closedEpisodes.reduce((a, e) => a + Math.max(0, e.recoveryTime - e.troughTime) / DAY_MS, 0) / closedEpisodes.length
    : null;
  const currentDdPct = ddSeries[ddSeries.length - 1] || 0;
  const currentDdMoney = ddMoneySeries[ddMoneySeries.length - 1] || 0;
  const equityHigh = Math.max(startBalance, ...equityPts);
  const equityLow = Math.min(startBalance, ...equityPts);

  // --- per-symbol, per-side, per-time, per-month-YTD buckets ----------------------
  const bySymbol = new Map();
  const sideStats = { buy: emptyBucket(), sell: emptyBucket() };
  const byHour = new Map();
  const byWeekday = WEEKDAYS.map((label) => ({ label, ...emptyBucket() }));
  const byMonth = new Map();
  const byDate = new Map();
  const bySession = new Map(SESSIONS.map((s) => [s.id, { id: s.id, label: s.label, ...emptyBucket() }]));
  const yearMonthMap = new Map(); // year -> { year, months: Array(12), ytdPnl }

  let runningEqMonth = startBalance;
  for (const t of trades) {
    const o = outcomeOf(t);
    if (!bySymbol.has(t.symbol)) bySymbol.set(t.symbol, { label: t.symbol, ...emptyBucket() });
    addToBucket(bySymbol.get(t.symbol), t, o);
    addToBucket(sideStats[t.side], t, o);

    // Time-of-day, weekday & session stats follow the OPEN time (FX Replay); calendar follows close.
    const op = tzParts(t.openTime || t.closeTime, timeZone);
    const hb = byHour.get(op.hour) ?? byHour.set(op.hour, {
      hour: op.hour,
      label: `${String(op.hour).padStart(2, '0')}:00`,
      ...emptyBucket(),
    }).get(op.hour);
    addToBucket(hb, t, o);

    addToBucket(byWeekday[op.weekday], t, o);
    addToBucket(bySession.get(sessionOfHour(op.hour).id), t, o);

    const cl = tzParts(t.closeTime || t.openTime, timeZone);
    const ymKey = `${cl.year}-${String(cl.month).padStart(2, '0')}`;
    const mb = byMonth.get(ymKey) ?? byMonth.set(ymKey, { key: ymKey, label: monthLabel(ymKey), ...emptyBucket() }).get(ymKey);
    addToBucket(mb, t, o);

    const dateKey = `${cl.year}-${String(cl.month).padStart(2, '0')}-${String(cl.day).padStart(2, '0')}`;
    const db = byDate.get(dateKey) ?? byDate.set(dateKey, {
      key: dateKey,
      label: dateLabel(dateKey),
      weekday: WEEKDAYS[cl.weekday],
      ...emptyBucket(),
    }).get(dateKey);
    addToBucket(db, t, o);

    if (!yearMonthMap.has(cl.year)) {
      yearMonthMap.set(cl.year, {
        year: cl.year,
        months: Array.from({ length: 12 }, (_, mIdx) => ({ month: mIdx + 1, pnl: 0, trades: 0, startEq: null })),
        ytdPnl: 0,
        startEq: runningEqMonth,
      });
    }
    const yr = yearMonthMap.get(cl.year);
    const cell = yr.months[cl.month - 1];
    if (cell.startEq == null) cell.startEq = runningEqMonth > 0 ? runningEqMonth : startBalance;
    cell.pnl += t.pnl;
    cell.trades += 1;
    yr.ytdPnl += t.pnl;
    runningEqMonth += t.pnl;
  }

  const byYear = [...yearMonthMap.values()]
    .sort((a, b) => b.year - a.year)
    .map((yr) => ({
      year: yr.year,
      ytdPnl: yr.ytdPnl,
      ytdPctInitial: startBalance > 0 ? (yr.ytdPnl / startBalance) * 100 : null,
      ytdPctCurrent: yr.startEq > 0 ? (yr.ytdPnl / yr.startEq) * 100 : null,
      months: yr.months.map((c) => ({
        ...c,
        pctInitial: c.trades && startBalance > 0 ? (c.pnl / startBalance) * 100 : null,
        pctCurrent: c.trades && c.startEq > 0 ? (c.pnl / c.startEq) * 100 : null,
      })),
    }));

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

  // --- Period gain/loss anchored to the latest closed trade date ----------------
  const anchorMs = trades.length ? (trades[trades.length - 1].closeTime || trades[trades.length - 1].openTime) : Date.now();
  const anchorP = tzParts(anchorMs, timeZone);
  const anchorDayKey = `${anchorP.year}-${String(anchorP.month).padStart(2, '0')}-${String(anchorP.day).padStart(2, '0')}`;
  const anchorMonthKey = `${anchorP.year}-${String(anchorP.month).padStart(2, '0')}`;
  const weekAgoMs = anchorMs - 7 * DAY_MS;
  const dayPnl = calendar[anchorDayKey]?.pnl ?? 0;
  const weekPnl = trades.filter((t) => (t.closeTime || t.openTime) >= weekAgoMs).reduce((s, t) => s + t.pnl, 0);
  const monthPnl = byMonth.get(anchorMonthKey)?.pnl ?? 0;

  // --- R-multiples & excursion (MAE / MFE) analytics ---------------------------
  const rTrades = trades.filter((t) => t.risk);
  const rValues = rTrades.map((t) => t.pnl / t.risk);
  const avgR = rValues.length ? rValues.reduce((a, b) => a + b, 0) / rValues.length : null;
  const maxR = rValues.length ? Math.max(...rValues) : null;
  const winR = rTrades.filter((t) => outcomeOf(t) === 'win').map((t) => t.pnl / t.risk);
  const avgWinR = winR.length ? winR.reduce((a, b) => a + b, 0) / winR.length : null;
  const maxWinR = winR.length ? Math.max(...winR) : null;

  const mfeTrades = trades.filter((t) => t.mfeR != null);
  const mfeValues = mfeTrades.map((t) => t.mfeR);
  const idealAvgRR = mfeValues.length ? mfeValues.reduce((a, b) => a + b, 0) / mfeValues.length : null;
  const maxIdealRR = mfeValues.length ? Math.max(...mfeValues) : null;

  const couldHaveTrades = losses.filter((t) => t.mfeR != null && t.mfeR > 0);
  const couldHaveProfitBeCount = couldHaveTrades.length;
  const couldHaveProfitMaxIdealRR = couldHaveTrades.length
    ? Math.max(...couldHaveTrades.map((t) => t.mfeR))
    : null;

  const maeTrades = trades.filter((t) => t.maeR != null);
  const maeHistogram = MAE_BINS.map((label) => ({ label, count: 0 }));
  for (const t of maeTrades) {
    const idx = Math.min(MAE_BINS.length - 1, Math.floor(Math.max(0, t.maeR) / 0.2 + 1e-9));
    maeHistogram[idx].count += 1;
  }

  const winMae = wins.filter((t) => t.maeR != null).map((t) => t.maeR);
  const winDrawdown = {
    count: winMae.length,
    avgRR: winMae.length ? winMae.reduce((a, b) => a + b, 0) / winMae.length : null,
    minRR: winMae.length ? Math.min(...winMae) : null,
    maxRR: winMae.length ? Math.max(...winMae) : null,
  };

  // --- % return & duration stats split by Wins vs Losers -----------------------
  const winRetPcts = wins.map((t) => tradeRetPcts.get(t) ?? 0);
  const lossRetPcts = losses.map((t) => tradeRetPcts.get(t) ?? 0);
  const bestWinPct = winRetPcts.length ? Math.max(...winRetPcts) : 0;
  const avgWinPct = winRetPcts.length ? winRetPcts.reduce((a, b) => a + b, 0) / winRetPcts.length : 0;
  const worstLossPct = lossRetPcts.length ? Math.min(...lossRetPcts) : 0;
  const avgLossPct = lossRetPcts.length ? lossRetPcts.reduce((a, b) => a + b, 0) / lossRetPcts.length : 0;

  const winDurations = wins.map((t) => t.durationMs).filter((d) => d != null && d > 0);
  const lossDurations = losses.map((t) => t.durationMs).filter((d) => d != null && d > 0);
  const allDurations = trades.map((t) => t.durationMs).filter((d) => d != null && d > 0);
  const meanOrNull = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);

  const winSizes = wins.map((t) => t.pnl);
  const lossSizes = losses.map((t) => -t.pnl);
  const stdDev = (list) => {
    if (list.length < 2) return 0;
    const mean = list.reduce((a, b) => a + b, 0) / list.length;
    return Math.sqrt(list.reduce((a, b) => a + (b - mean) ** 2, 0) / (list.length - 1));
  };

  return {
    trades, wins, losses, breakeven, startBalance, beThreshold, timeZone,
    netPnl, pnl: netPnl,
    pct: startBalance > 0 ? (netPnl / startBalance) * 100 : 0,
    balance: startBalance + netPnl,
    grossProfit, grossLoss, profitFactor,
    profitFactorLabel: profitFactor == null ? '—' : profitFactor.toFixed(2),
    winRate, winCount: wins.length, lossCount: losses.length, beCount: breakeven.length,
    avgWin, avgLoss, payoffRatio, expectancy,
    bestTrade: wins.length ? Math.max(...wins.map((t) => t.pnl)) : 0,
    worstTrade: losses.length ? Math.min(...losses.map((t) => t.pnl)) : 0,
    bestWinPct, avgWinPct, worstLossPct, avgLossPct,
    equityPts, pnlPts, ddSeries, ddMoneySeries, ddLabels, ddEpisodes: episodes,
    curveAll: curvePoints,
    curveDay: resamplePnlCurve(curvePoints, DAY_MS),
    curveHour: resamplePnlCurve(curvePoints, 3600000),
    curve15m: resamplePnlCurve(curvePoints, 900000),
    maxDdPct, maxDdMoney, avgDdPct, avgDdMoney, currentDdPct, currentDdMoney,
    avgRecoveryDays, ddFrequency: episodes.length,
    equityHigh, equityLow,
    ...streakStats(trades, outcomeOf),
    byHour: [...byHour.values()].sort((a, b) => a.hour - b.hour).map(finishBucket),
    byWeekday: byWeekday.map(finishBucket),
    byMonth: byMonthRows,
    byDate: byDateRows,
    byYear,
    bySession: SESSIONS.map((s) => finishBucket(bySession.get(s.id))),
    bySymbol: [...bySymbol.values()].map(finishBucket).sort((a, b) => b.total - a.total),
    buyPct: trades.length ? (sideStats.buy.total / trades.length) * 100 : 0,
    sellPct: trades.length ? (sideStats.sell.total / trades.length) * 100 : 0,
    sideStats: { buy: finishBucket(sideStats.buy), sell: finishBucket(sideStats.sell) },
    bestDay, worstDay, bestWeekday, worstWeekday, calendar,
    dayPnl, weekPnl, monthPnl,
    rCount: rTrades.length, avgR, maxR, avgWinR, maxWinR, rSeries: rValues,
    idealAvgRR, maxIdealRR, idealRSeries: mfeValues,
    couldHaveProfitBeCount, couldHaveProfitMaxIdealRR,
    couldHaveSeries: couldHaveTrades.map((t) => t.mfeR),
    maeHistogram, maeCount: maeTrades.length,
    winDrawdown,
    winStdDev: stdDev(winSizes), lossStdDev: stdDev(lossSizes),
    avgHoldMs: meanOrNull(allDurations),
    avgWinHoldMs: meanOrNull(winDurations),
    avgLossHoldMs: meanOrNull(lossDurations),
  };
}
