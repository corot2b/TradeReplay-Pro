// Pure filtering, session aggregation, streak, export, and formatting helpers for BacktestDashboard.
import { SESSIONS, WEEKDAYS, sessionOfHour, toMillis, tzParts } from './metrics.js';

const DAY_MS = 86400000;

export const COMMON_TIMEZONES = [
  'UTC',
  'local',
  'Asia/Kolkata',
  'America/New_York',
  'Europe/London',
  'Asia/Tokyo',
  'Australia/Sydney',
];

export function defaultFilters() {
  return {
    scopeMode: 'selected', // 'selected' | 'all' | 'custom'
    sessionIds: [],
    types: [],             // ['backtest', 'prop']
    assets: [],
    side: '',              // '' | 'buy' | 'sell'
    outcome: '',           // '' | 'win' | 'loss' | 'be'
    tags: [],
    sessionWindow: '',     // '' | 'out' | 'asia' | 'london' | 'newyork'
    strategies: [],
    days: [],              // array of 0..6 (Sun=0..Sat=6)
    timeFrom: '00:00',
    timeTo: '23:59',
    timezone: 'UTC',
    dateFrom: '',
    dateTo: '',
  };
}

export function formatHoldDuration(ms) {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return '—';
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  return hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
}

export function formatReplaySpan(seconds) {
  const n = Math.max(0, Math.floor(Number(seconds) || 0));
  if (!n) return '0s';
  if (n < 60) return `${n}s`;
  if (n < 3600) return `${Math.floor(n / 60)}m`;
  const mo = Math.floor(n / (30 * 86400));
  const d = Math.floor((n % (30 * 86400)) / 86400);
  const h = Math.floor((n % 86400) / 3600);
  const m = Math.floor((n % 3600) / 60);
  if (mo > 0) return `${mo} mo ${d} d ${h} hr`;
  if (d > 0) return `${d} d ${h} hr`;
  return `${h}h ${m}m`;
}

export function remainingDaysInfo(s) {
  if (!s?.startDate || !s?.endDate || s.endMode !== 'custom') {
    return { label: 'Automatic', pct: null, remaining: null };
  }
  const start = Date.parse(s.startDate);
  const end = Date.parse(s.endDate);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return { label: 'Custom range', pct: null, remaining: null };
  }
  const curSec = s.cursor?.clock ?? s.cursor?.barTime ?? s.cursor?.time;
  const cur = Number.isFinite(Number(curSec)) ? Number(curSec) * 1000 : start;
  const clamped = Math.max(start, Math.min(end, cur));
  const totalDays = Math.max(1, Math.round((end - start) / DAY_MS));
  const remaining = Math.max(0, Math.ceil((end - clamped) / DAY_MS));
  const pct = Math.min(100, Math.max(0, ((end - clamped) / (end - start)) * 100));
  return { label: `${remaining} days remaining`, totalDays, remaining, pct };
}

export function computeActivityStreak(sessions = [], journal = []) {
  const days = new Set();
  const mark = (ms) => {
    const t = toMillis(ms);
    if (!t) return;
    days.add(new Date(t).toISOString().slice(0, 10));
  };
  for (const s of sessions) {
    mark(s.updatedAt || s.createdAt);
    for (const d of Object.keys(s.days || {})) days.add(d);
    for (const tr of s.trades || []) mark(tr.exitTime || tr.entryTime);
  }
  for (const n of journal) mark(n.at);
  if (!days.size) return 0;

  // Count consecutive days ending at the most recent activity day (or today)
  const sorted = [...days].sort();
  let cur = Date.parse(`${sorted[sorted.length - 1]}T00:00:00Z`);
  let streak = 0;
  while (days.has(new Date(cur).toISOString().slice(0, 10))) {
    streak++;
    cur -= DAY_MS;
  }
  return streak;
}

export function collectOverviewData(sessions = [], scope = 'selected', range = 'lifetime', activeSessionId = null) {
  const selected = sessions.find((x) => x.id === activeSessionId) || sessions[0] || null;
  let targetSessions = [];
  if (scope === 'selected') targetSessions = selected ? [selected] : [];
  else if (scope === 'backtest') targetSessions = sessions.filter((s) => (s.mode || 'backtest') === 'backtest');
  else if (scope === 'prop') targetSessions = sessions.filter((s) => s.mode === 'prop');
  else targetSessions = [...sessions];

  const allTrades = [];
  let chartMs = 0;
  let replaySeconds = 0;
  const daysSet = new Set();
  const monthsMap = {};

  for (const s of targetSessions) {
    chartMs += Number(s.chartMs) || 0;
    replaySeconds += Number(s.replaySeconds) || 0;
    for (const d of Object.keys(s.days || {})) daysSet.add(d);
    for (const [m, v] of Object.entries(s.months || {})) {
      monthsMap[m] = (monthsMap[m] || 0) + (Number(v) || 0);
    }
    for (const t of s.trades || []) {
      allTrades.push({
        ...t,
        sessionId: s.id,
        strategy: t.strategy || s.strategy || '',
        sessionMode: s.mode || 'backtest',
        sessionName: s.name || '',
      });
    }
  }

  let cutoff = 0;
  const latestMs = allTrades.reduce((mx, t) => Math.max(mx, toMillis(t.exitTime || t.entryTime)), 0) || Date.now();
  if (range === '7d') cutoff = latestMs - 7 * DAY_MS;
  else if (range === '30d') cutoff = latestMs - 30 * DAY_MS;
  else if (range === '90d') cutoff = latestMs - 90 * DAY_MS;
  else if (range === 'ytd') cutoff = Date.UTC(new Date(latestMs).getUTCFullYear(), 0, 1);

  const trades = cutoff > 0
    ? allTrades.filter((t) => toMillis(t.exitTime || t.entryTime) >= cutoff)
    : allTrades;

  const startBalance = targetSessions.reduce((sum, s) => sum + (Number(s.balance) || 0), 0) || 50000;
  return {
    sessions: targetSessions,
    selected,
    trades,
    startBalance,
    chartMs,
    replaySeconds,
    daysCount: daysSet.size,
    months: monthsMap,
  };
}

function hhmmMinutes(hhmm, fallback) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return fallback;
  return Math.max(0, Math.min(1439, Number(m[1]) * 60 + Number(m[2])));
}

export function filterAnalyticsTrades(sessions = [], activeSessionId = null, filters = defaultFilters(), beThreshold = 0) {
  const f = { ...defaultFilters(), ...filters };
  const tz = f.timezone || 'UTC';

  // Determine session pool
  let pool = sessions;
  if (f.sessionIds?.length) {
    const idSet = new Set(f.sessionIds);
    pool = sessions.filter((s) => idSet.has(s.id));
  } else if (f.scopeMode === 'selected' && (!f.types || !f.types.length)) {
    const sel = sessions.find((x) => x.id === activeSessionId) || sessions[0];
    pool = sel ? [sel] : [];
  }
  if (f.types?.length) {
    const tSet = new Set(f.types);
    pool = pool.filter((s) => tSet.has(s.mode || 'backtest'));
  }

  const assetsAll = new Set();
  const tagsAll = new Set();
  const stratsAll = new Set();

  const rawList = [];
  for (const s of pool) {
    if (s.strategy) stratsAll.add(s.strategy);
    for (const tr of s.trades || []) {
      if (tr.symbol) assetsAll.add(String(tr.symbol));
      if (tr.strategy) stratsAll.add(String(tr.strategy));
      for (const tg of tr.tags || []) tagsAll.add(String(tg));
      rawList.push({
        ...tr,
        sessionId: s.id,
        sessionName: s.name,
        sessionMode: s.mode || 'backtest',
        strategy: tr.strategy || s.strategy || '',
        _sessionBal: Number(s.balance) || 0,
      });
    }
  }

  const fromMin = hhmmMinutes(f.timeFrom, 0);
  const toMin = hhmmMinutes(f.timeTo, 1439);
  const matched = rawList.filter((tr) => {
    const sym = String(tr.symbol || '');
    if (f.assets?.length && !f.assets.includes(sym)) return false;

    const sideRaw = String(tr.side || '').toLowerCase();
    const normSide = sideRaw === 'sell' || sideRaw === 'short' ? 'sell' : 'buy';
    if (f.side && f.side !== normSide) return false;

    if (tr.pnl == null || String(tr.pnl).trim() === '' || !Number.isFinite(Number(tr.pnl))) return false;
    const pnl = Number(tr.pnl);
    const outcome = beThreshold > 0
      ? (Math.abs(pnl) <= beThreshold ? 'be' : pnl > 0 ? 'win' : 'loss')
      : (pnl > 0 ? 'win' : pnl < 0 ? 'loss' : 'be');
    if (f.outcome && f.outcome !== outcome) return false;

    if (f.tags?.length) {
      const trTags = new Set(Array.isArray(tr.tags) ? tr.tags : []);
      if (!f.tags.some((tg) => trTags.has(tg))) return false;
    }
    if (f.strategies?.length && !f.strategies.includes(String(tr.strategy || ''))) return false;

    const closeMs = toMillis(tr.exitTime ?? tr.closeTime ?? tr.time ?? tr.closedAt);
    const openMs = toMillis(tr.entryTime ?? tr.openTime ?? tr.openedAt) || closeMs;
    const op = tzParts(openMs, tz);

    if (f.sessionWindow && sessionOfHour(op.hour).id !== f.sessionWindow) return false;
    if (f.days?.length && !f.days.includes(op.weekday)) return false;

    const mins = op.hour * 60 + op.minute;
    if (fromMin <= toMin ? mins < fromMin || mins > toMin : mins < fromMin && mins > toMin) return false;

    if (f.dateFrom || f.dateTo) {
      if (!closeMs) return false;
      const { year, month, day } = tzParts(closeMs, tz);
      const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      if ((f.dateFrom && date < f.dateFrom) || (f.dateTo && date > f.dateTo)) return false;
    }

    return true;
  });

  const startBalance = pool.reduce((sum, s) => sum + (Number(s.balance) || 0), 0) || 50000;

  // Build removable active chips
  const chips = [];
  if (f.scopeMode === 'all') {
    chips.push({ key: 'scopeMode', label: 'All sessions' });
  } else if (f.sessionIds?.length) {
    for (const id of f.sessionIds) {
      const s = sessions.find((x) => x.id === id);
      if (s) chips.push({ key: 'sessionIds', value: id, label: s.name });
    }
  } else if (pool[0]) {
    chips.push({ key: 'scopeInfo', label: pool[0].name, pinned: true });
  }
  for (const tp of f.types || []) chips.push({ key: 'types', value: tp, label: tp === 'prop' ? 'Prop Firm' : 'Backtesting' });
  for (const a of f.assets || []) chips.push({ key: 'assets', value: a, label: a });
  if (f.side) chips.push({ key: 'side', label: f.side === 'buy' ? 'Long / Buy' : 'Short / Sell' });
  if (f.outcome) chips.push({ key: 'outcome', label: f.outcome === 'win' ? 'Wins' : f.outcome === 'loss' ? 'Losses' : 'Breakeven' });
  for (const tg of f.tags || []) chips.push({ key: 'tags', value: tg, label: `#${tg}` });
  if (f.sessionWindow) {
    const lbl = SESSIONS.find((s) => s.id === f.sessionWindow)?.label || f.sessionWindow;
    chips.push({ key: 'sessionWindow', label: `Session: ${lbl}` });
  }
  for (const st of f.strategies || []) chips.push({ key: 'strategies', value: st, label: st });
  if (f.days?.length) {
    chips.push({ key: 'days', label: f.days.map((d) => WEEKDAYS[d]).join(', ') });
  }
  if (f.timeFrom !== '00:00' || f.timeTo !== '23:59') {
    chips.push({ key: 'time', label: `${f.timeFrom} – ${f.timeTo}` });
  }
  if (f.timezone && f.timezone !== 'UTC') chips.push({ key: 'timezone', label: f.timezone });
  if (f.dateFrom || f.dateTo) chips.push({ key: 'date', label: `${f.dateFrom || '…'} → ${f.dateTo || '…'}` });

  const filterCount = chips.filter((c) => !c.pinned).length;
  return {
    trades: matched,
    startBalance,
    pool,
    chips,
    filterCount,
    options: {
      assets: [...assetsAll].sort(),
      tags: [...tagsAll].sort(),
      strategies: [...stratsAll].sort(),
    },
  };
}

export function buildTradesCsv(trades = [], startBalance = 50000) {
  const escCsv = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = ['ID', 'Session', 'Mode', 'Strategy', 'Symbol', 'Side', 'Qty', 'Entry', 'Exit', 'PnL_USD', 'PnL_Pct', 'Risk_USD', 'R_Multiple', 'MAE_R', 'MFE_R', 'Duration', 'Tags', 'OpenTime', 'CloseTime'];
  const rows = [header.join(',')];
  for (const t of trades) {
    const rMult = t.risk ? (t.pnl / t.risk).toFixed(2) : '';
    const pct = t.pnlPct != null ? t.pnlPct.toFixed(2) : (startBalance > 0 ? ((t.pnl / startBalance) * 100).toFixed(2) : '');
    rows.push([
      t.id, t.sessionName || '', t.sessionMode || '', t.strategy || '',
      t.symbol, t.side, t.qty, t.entry ?? '', t.exit ?? '',
      t.pnl.toFixed(2), pct, t.risk ?? '', rMult,
      t.maeR ?? '', t.mfeR ?? '', formatHoldDuration(t.durationMs),
      (t.tags || []).join(';'),
      t.openTime ? new Date(t.openTime).toISOString() : '',
      t.closeTime ? new Date(t.closeTime).toISOString() : '',
    ].map(escCsv).join(','));
  }
  return rows.join('\n');
}

export function buildSummaryShareText(m, title = 'Backframe Report') {
  const wr = m.winRate == null ? '—' : `${m.winRate.toFixed(2)}%`;
  const pf = m.profitFactorLabel || '—';
  const sign = m.pnl >= 0 ? '+' : '-';
  const moneyStr = `${sign}$${Math.abs(m.pnl).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return [
    `${title}`,
    `Net P&L: ${moneyStr} (${m.pct >= 0 ? '+' : ''}${m.pct.toFixed(2)}%)`,
    `Balance: $${m.balance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    `Trades: ${m.trades.length} (${m.winCount}W / ${m.lossCount}L${m.beCount ? ` / ${m.beCount}BE` : ''})`,
    `Win Rate: ${wr} | Profit Factor: ${pf} | Expectancy: $${m.expectancy.toFixed(2)}`,
    `Max Drawdown: -${m.maxDdPct.toFixed(2)}% ($${m.maxDdMoney.toFixed(2)})`,
    m.avgR != null ? `Avg RR: ${m.avgR.toFixed(2)}R | Ideal Avg RR: ${m.idealAvgRR != null ? `${m.idealAvgRR.toFixed(2)}R` : '—'}` : '',
  ].filter(Boolean).join('\n');
}
