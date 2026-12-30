// Backframe — Trading Readiness & Behavior Audit Engine ("Don't Trade Until You Pass This Test").
// Pure, deterministic analytics computed strictly from closed trades with zero fabrication.
//
// Covers:
//   1) Post-Trade Window Behavior (after 1 loss, after 1 win, after 2L+ streak, after 2W+ streak)
//      across customizable cooldown windows (15m / 30m / 60m / 120m / 240m), plus tilt sizing
//      and counterfactual P&L excluding emotional entries.
//   2) Per-Strategy Sample Size Readiness & Strategy-Hopping detector.
//   3) Outlier / Lucky-Win Dependency Test (Net P&L & PF after removing best N trades).
//   4) Customizable Rule Adherence & "What-If" Leak Calculators (SL recorded, cooldown, daily loss
//      cap, max trades/day, allowed sessions, risk consistency) + Next-N Clean Trades tracker.
//   5) Mode Comparison (Backtest vs Prop Firm vs Paper Live vs MT5 Live).
//   6) Overall Honest Scorecard (X / 5) with transparent Pass / Fail / Pending states.

import { normalizeTrade, sessionOfHour, tzParts } from './metrics.js';

const MIN_MS = 60_000;
export const WINDOW_PRESETS_MIN = [15, 30, 60, 120, 240];
export const SAMPLE_TARGETS = [30, 50, 100];

export function defaultReadinessRules() {
  return {
    windowMin: 60,              // post-loss / post-win evaluation window (minutes)
    sampleTarget: 30,           // min trades per strategy for validation
    outlierCount: 2,            // remove top N winners for outlier test
    outlierMaxSharePct: 65,     // max allowed share of positive net P&L from top N trades
    minCompliancePct: 80,       // target rule-adherence %
    requireSl: true,            // trade must have initial stop / risk recorded
    maxTradesPerDay: 3,         // 0 disables rule
    dailyLossPct: 2,            // % of start balance; 0 disables rule
    tiltRiskMultiple: 1.5,      // flag risk > X * median risk; 0 disables rule
    allowedSessions: ['asia', 'london', 'newyork', 'out'], // default all allowed until narrowed
    cleanChallengeTarget: 25,   // "next N clean trades" discipline tracker
  };
}

export function normalizeReadinessRules(raw = {}) {
  const d = defaultReadinessRules();
  const num = (v, lo, hi, fb) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fb;
  };
  const validSessions = ['asia', 'london', 'newyork', 'out'];
  const allowed = Array.isArray(raw.allowedSessions)
    ? raw.allowedSessions.filter((s) => validSessions.includes(s))
    : d.allowedSessions;
  return {
    windowMin: Math.round(num(raw.windowMin, 5, 1440, d.windowMin)),
    sampleTarget: Math.round(num(raw.sampleTarget, 10, 500, d.sampleTarget)),
    outlierCount: Math.round(num(raw.outlierCount, 1, 5, d.outlierCount)),
    outlierMaxSharePct: num(raw.outlierMaxSharePct, 20, 100, d.outlierMaxSharePct),
    minCompliancePct: num(raw.minCompliancePct, 50, 100, d.minCompliancePct),
    requireSl: raw.requireSl !== false,
    maxTradesPerDay: Math.round(num(raw.maxTradesPerDay, 0, 50, d.maxTradesPerDay)),
    dailyLossPct: num(raw.dailyLossPct, 0, 50, d.dailyLossPct),
    tiltRiskMultiple: num(raw.tiltRiskMultiple, 0, 10, d.tiltRiskMultiple),
    allowedSessions: allowed.length ? allowed : validSessions,
    cleanChallengeTarget: Math.round(num(raw.cleanChallengeTarget, 5, 100, d.cleanChallengeTarget)),
  };
}

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function round2(n) {
  return Number.isFinite(n) ? Number(n.toFixed(2)) : 0;
}

function outcomeOf(t, beThreshold) {
  if (beThreshold > 0) {
    if (Math.abs(t.pnl) <= beThreshold) return 'be';
    return t.pnl > 0 ? 'win' : 'loss';
  }
  return t.pnl > 0 ? 'win' : t.pnl < 0 ? 'loss' : 'be';
}

function dedupeAndSort(rawTrades) {
  const norm = (Array.isArray(rawTrades) ? rawTrades : [])
    .map((t, i) => normalizeTrade(t, i))
    .filter(Boolean)
    .sort((a, b) => (a.closeTime - b.closeTime) || (a.openTime - b.openTime) || (a.index - b.index));
  const seen = new Set();
  const out = [];
  for (const t of norm) {
    const key = t.sessionId ? `${t.sessionId}::${t.rawId ?? t.id}` : String(t.rawId ?? t.id);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

function summarizeGroup(items, beThreshold, baselineRisk) {
  let wins = 0;
  let losses = 0;
  let be = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let netPnl = 0;
  let rSum = 0;
  let rCount = 0;
  const risks = [];
  let maxLoss = 0;

  for (const it of items) {
    const t = it.trade || it;
    const o = outcomeOf(t, beThreshold);
    if (o === 'win') wins++;
    else if (o === 'loss') losses++;
    else be++;
    netPnl += t.pnl;
    if (t.pnl > 0) grossProfit += t.pnl;
    else if (t.pnl < 0) {
      grossLoss -= t.pnl;
      if (t.pnl < maxLoss) maxLoss = t.pnl;
    }
    if (t.risk) {
      risks.push(t.risk);
      rSum += t.pnl / t.risk;
      rCount++;
    }
  }

  const total = items.length;
  const decided = wins + losses;
  const avgRisk = risks.length ? risks.reduce((a, b) => a + b, 0) / risks.length : null;
  return {
    total,
    wins,
    losses,
    be,
    winRate: decided > 0 ? round2((wins / decided) * 100) : null,
    netPnl: round2(netPnl),
    avgPnl: total > 0 ? round2(netPnl / total) : 0,
    grossProfit: round2(grossProfit),
    grossLoss: round2(grossLoss),
    profitFactor: grossLoss > 0 ? round2(grossProfit / grossLoss) : null,
    avgR: rCount > 0 ? round2(rSum / rCount) : null,
    avgRisk: avgRisk == null ? null : round2(avgRisk),
    riskMultiple: baselineRisk && avgRisk ? round2(avgRisk / baselineRisk) : null,
    worstTrade: round2(maxLoss),
    trades: items,
  };
}

function dayKeyOf(ms, timeZone) {
  const p = tzParts(ms, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

function computeBasicStats(rawTrades, startBalance, beThreshold) {
  const trades = dedupeAndSort(rawTrades);
  let wins = 0, losses = 0, be = 0, gp = 0, gl = 0, net = 0;
  let rSum = 0, rCount = 0;
  let eq = startBalance > 0 ? startBalance : 0;
  let peak = eq;
  let maxDdPct = 0;
  let maxDdMoney = 0;
  let prevClose = 0;
  let prevOutcome = null;
  let postLossCount = 0;
  let postLossPnl = 0;
  let slCount = 0;

  for (const t of trades) {
    const o = outcomeOf(t, beThreshold);
    if (o === 'win') wins++;
    else if (o === 'loss') losses++;
    else be++;
    net += t.pnl;
    if (t.pnl > 0) gp += t.pnl;
    else if (t.pnl < 0) gl -= t.pnl;
    if (t.risk) {
      slCount++;
      rSum += t.pnl / t.risk;
      rCount++;
    }
    eq += t.pnl;
    if (eq > peak) peak = eq;
    const dd = peak - eq;
    if (dd > maxDdMoney) maxDdMoney = dd;
    if (peak > 0 && (dd / peak) * 100 > maxDdPct) maxDdPct = (dd / peak) * 100;

    if (prevClose > 0 && t.openTime > 0 && prevOutcome === 'loss') {
      const gap = t.openTime - prevClose;
      if (gap >= 0 && gap <= 60 * MIN_MS) {
        postLossCount++;
        postLossPnl += t.pnl;
      }
    }
    if (t.closeTime > 0) prevClose = t.closeTime;
    prevOutcome = o;
  }

  const decided = wins + losses;
  return {
    total: trades.length,
    wins,
    losses,
    be,
    winRate: decided > 0 ? round2((wins / decided) * 100) : null,
    netPnl: round2(net),
    expectancy: trades.length ? round2(net / trades.length) : 0,
    profitFactor: gl > 0 ? round2(gp / gl) : null,
    avgR: rCount > 0 ? round2(rSum / rCount) : null,
    maxDdMoney: round2(maxDdMoney),
    maxDdPct: round2(maxDdPct),
    slPct: trades.length ? round2((slCount / trades.length) * 100) : null,
    postLossSharePct: trades.length ? round2((postLossCount / trades.length) * 100) : 0,
    postLossPnl: round2(postLossPnl),
  };
}

/** Compute post-trade window buckets for one specific window length in minutes. */
export function analyzePostTradeWindow(trades, windowMin = 60, beThreshold = 0, baselineRisk = null) {
  const windowMs = Math.max(1, windowMin) * MIN_MS;
  const afterLoss = [];
  const afterWin = [];
  const afterLossStreak = [];
  const afterWinStreak = [];
  const calm = [];

  let prev = null;
  let prevOutcome = null;
  let runType = null;
  let runLen = 0;
  let timedPairs = 0;
  let missingTimeCount = 0;

  for (const t of trades) {
    const o = outcomeOf(t, beThreshold);
    const hasPair = Boolean(prev && prev.closeTime > 0 && t.openTime > 0);
    const gapMs = hasPair ? t.openTime - prev.closeTime : null;

    if (!t.openTime || !t.closeTime) missingTimeCount++;

    if (prev && hasPair && gapMs >= 0) {
      timedPairs++;
      const entry = {
        trade: t,
        prevTrade: prev,
        gapMs,
        gapMin: round2(gapMs / MIN_MS),
        prevOutcome,
        prevStreak: runLen,
        riskRatio: baselineRisk && t.risk ? round2(t.risk / baselineRisk) : null,
        outcome: o,
      };
      if (gapMs <= windowMs) {
        if (prevOutcome === 'loss') {
          afterLoss.push(entry);
          if (runType === 'loss' && runLen >= 2) afterLossStreak.push(entry);
        } else if (prevOutcome === 'win') {
          afterWin.push(entry);
          if (runType === 'win' && runLen >= 2) afterWinStreak.push(entry);
        } else {
          calm.push(entry);
        }
      } else {
        calm.push(entry);
      }
    } else {
      calm.push({
        trade: t,
        prevTrade: prev,
        gapMs: null,
        gapMin: null,
        prevOutcome,
        prevStreak: runLen,
        riskRatio: baselineRisk && t.risk ? round2(t.risk / baselineRisk) : null,
        outcome: o,
      });
    }

    // Update streak AFTER evaluating current trade against prior state
    if (o === 'win' || o === 'loss') {
      if (o === runType) runLen++;
      else { runType = o; runLen = 1; }
    } else {
      runType = null;
      runLen = 0;
    }
    prev = t;
    prevOutcome = o;
  }

  const totalNet = round2(trades.reduce((s, t) => s + t.pnl, 0));
  const al = summarizeGroup(afterLoss, beThreshold, baselineRisk);
  const aw = summarizeGroup(afterWin, beThreshold, baselineRisk);
  const als = summarizeGroup(afterLossStreak, beThreshold, baselineRisk);
  const aws = summarizeGroup(afterWinStreak, beThreshold, baselineRisk);
  const cm = summarizeGroup(calm, beThreshold, baselineRisk);

  return {
    windowMin,
    timedPairs,
    missingTimeCount,
    baselineRisk: baselineRisk == null ? null : round2(baselineRisk),
    afterLoss: { ...al, netWithout: round2(totalNet - al.netPnl) },
    afterWin: { ...aw, netWithout: round2(totalNet - aw.netPnl) },
    afterLossStreak: { ...als, netWithout: round2(totalNet - als.netPnl) },
    afterWinStreak: { ...aws, netWithout: round2(totalNet - aws.netPnl) },
    calm: cm,
    totalNet,
  };
}

/**
 * Full 5-Test Readiness Audit + extra behavioral leak tools.
 * @param {Array<object>} rawTrades - trades in the active scope/filter
 * @param {object} [options]
 * @param {number} [options.startBalance]
 * @param {number} [options.breakevenThreshold]
 * @param {string} [options.timezone]
 * @param {object} [options.rules]
 * @param {object} [options.modeBuckets] - optional `{ backtest: {trades, startBalance}, prop: ..., paper: ..., mt5: ... }`
 */
export function computeReadinessReport(rawTrades, options = {}) {
  const startBalance = Number.isFinite(Number(options.startBalance)) && Number(options.startBalance) > 0
    ? Number(options.startBalance) : 0;
  const beThreshold = Math.max(0, Number(options.breakevenThreshold) || 0);
  const timeZone = String(options.timezone || 'UTC');
  const rules = normalizeReadinessRules(options.rules);
  const trades = dedupeAndSort(rawTrades);

  const totalNet = round2(trades.reduce((s, t) => s + t.pnl, 0));
  const grossProfit = round2(trades.filter((t) => t.pnl > 0).reduce((s, t) => s + t.pnl, 0));
  const grossLoss = round2(Math.abs(trades.filter((t) => t.pnl < 0).reduce((s, t) => s + t.pnl, 0)));
  const risksAll = trades.map((t) => t.risk).filter((r) => r != null && r > 0);
  const medianRisk = median(risksAll);

  // ---------------- TEST 1: Post-Trade Window Behavior ----------------
  const windows = WINDOW_PRESETS_MIN.includes(rules.windowMin)
    ? WINDOW_PRESETS_MIN
    : [...WINDOW_PRESETS_MIN, rules.windowMin].sort((a, b) => a - b);
  const windowMatrix = windows.map((wm) => {
    const r = analyzePostTradeWindow(trades, wm, beThreshold, medianRisk);
    return {
      windowMin: wm,
      afterLoss: { total: r.afterLoss.total, wins: r.afterLoss.wins, losses: r.afterLoss.losses, winRate: r.afterLoss.winRate, netPnl: r.afterLoss.netPnl, riskMultiple: r.afterLoss.riskMultiple },
      afterWin: { total: r.afterWin.total, wins: r.afterWin.wins, losses: r.afterWin.losses, winRate: r.afterWin.winRate, netPnl: r.afterWin.netPnl, riskMultiple: r.afterWin.riskMultiple },
    };
  });
  const activeWindow = analyzePostTradeWindow(trades, rules.windowMin, beThreshold, medianRisk);

  // ---------------- TEST 2: Sample Size & Strategy Readiness ----------------
  const stratMap = new Map();
  let stratSwitches = 0;
  let lastStrat = null;
  for (const t of trades) {
    const key = String(t.strategy || t.sessionName || 'Unassigned').trim() || 'Unassigned';
    if (lastStrat != null && key !== lastStrat) stratSwitches++;
    lastStrat = key;
    if (!stratMap.has(key)) stratMap.set(key, []);
    stratMap.get(key).push(t);
  }
  const strategies = [...stratMap.entries()].map(([name, list]) => {
    const sum = summarizeGroup(list, beThreshold, medianRisk);
    const status = list.length >= rules.sampleTarget
      ? 'validated'
      : list.length >= 10 ? 'building' : 'insufficient';
    return {
      name,
      total: list.length,
      wins: sum.wins,
      losses: sum.losses,
      be: sum.be,
      winRate: sum.winRate,
      netPnl: sum.netPnl,
      expectancy: sum.avgPnl,
      profitFactor: sum.profitFactor,
      avgR: sum.avgR,
      progressPct: Math.min(100, round2((list.length / rules.sampleTarget) * 100)),
      remaining: Math.max(0, rules.sampleTarget - list.length),
      status,
    };
  }).sort((a, b) => b.total - a.total);
  const topStrategy = strategies[0] || null;
  const strategyHopRatePct = trades.length > 1 ? round2((stratSwitches / (trades.length - 1)) * 100) : 0;

  // ---------------- TEST 3: Outlier / Best-N Dependency Test ----------------
  const winnersSorted = trades.filter((t) => t.pnl > 0).sort((a, b) => b.pnl - a.pnl);
  const removedWinners = winnersSorted.slice(0, rules.outlierCount);
  const removedSet = new Set(removedWinners);
  const removedSum = round2(removedWinners.reduce((s, t) => s + t.pnl, 0));
  const withoutOutliers = trades.filter((t) => !removedSet.has(t));
  const adjStats = summarizeGroup(withoutOutliers, beThreshold, medianRisk);
  const adjNetPnl = round2(totalNet - removedSum);
  const shareOfGrossPct = grossProfit > 0 ? round2((removedSum / grossProfit) * 100) : 0;
  const shareOfNetPct = totalNet > 0 ? round2((removedSum / totalNet) * 100) : null;

  const outlier = {
    outlierCount: rules.outlierCount,
    removedTrades: removedWinners.map((t) => ({
      id: t.id, symbol: t.symbol, pnl: round2(t.pnl), closeTime: t.closeTime, side: t.side,
    })),
    removedSum,
    rawNetPnl: totalNet,
    adjustedNetPnl: adjNetPnl,
    adjustedWinRate: adjStats.winRate,
    adjustedProfitFactor: adjStats.profitFactor,
    adjustedExpectancy: adjStats.avgPnl,
    shareOfGrossPct,
    shareOfNetPct,
    rawGrossProfit: grossProfit,
    rawGrossLoss: grossLoss,
  };

  // ---------------- TEST 4: Rule Adherence & What-If Leak Calculators ----------------
  const allowedSet = new Set(rules.allowedSessions);
  const dailyLimitMoney = rules.dailyLossPct > 0 && startBalance > 0
    ? (startBalance * rules.dailyLossPct) / 100 : 0;

  const ruleDefs = [
    { key: 'sl_set', label: `Initial SL recorded`, enabled: rules.requireSl, checked: 0, broken: 0, brokenPnl: 0 },
    { key: 'cooldown', label: `Post-loss cooldown (${rules.windowMin}m)`, enabled: true, checked: 0, broken: 0, brokenPnl: 0 },
    { key: 'daily_loss', label: `Daily loss cap (${rules.dailyLossPct}%)`, enabled: dailyLimitMoney > 0, checked: 0, broken: 0, brokenPnl: 0 },
    { key: 'max_trades', label: `Max trades/day (${rules.maxTradesPerDay})`, enabled: rules.maxTradesPerDay > 0, checked: 0, broken: 0, brokenPnl: 0 },
    { key: 'session', label: `Allowed session window`, enabled: allowedSet.size < 4, checked: 0, broken: 0, brokenPnl: 0 },
    { key: 'tilt_size', label: `No tilt sizing (≤${rules.tiltRiskMultiple}× median)`, enabled: rules.tiltRiskMultiple > 0 && medianRisk != null, checked: 0, broken: 0, brokenPnl: 0 },
  ];
  const ruleMap = Object.fromEntries(ruleDefs.map((r) => [r.key, r]));

  const dayState = new Map(); // dayKey -> { count, pnl }
  const tradeAudits = [];
  let prevClose = 0;
  let prevOut = null;
  let cfNoCooldown = 0;
  let cfDailyCap = 0;
  let cfMaxTrades = 0;
  let cfNoTiltSize = 0;
  let cfAllRules = 0;
  let fullyCleanCount = 0;
  let cleanTailStreak = 0;
  const brokenEntries = [];

  for (const t of trades) {
    const o = outcomeOf(t, beThreshold);
    const dk = dayKeyOf(t.openTime || t.closeTime, timeZone);
    const ds = dayState.get(dk) || { count: 0, pnl: 0 };
    const breaks = [];

    // 1) SL recorded
    if (ruleMap.sl_set.enabled) {
      ruleMap.sl_set.checked++;
      if (!t.risk) {
        ruleMap.sl_set.broken++;
        ruleMap.sl_set.brokenPnl += t.pnl;
        breaks.push('no_sl');
      }
    }

    // 2) Cooldown after loss
    let brokeCooldown = false;
    if (ruleMap.cooldown.enabled && prevClose > 0 && t.openTime > 0 && prevOut === 'loss') {
      const gap = t.openTime - prevClose;
      if (gap >= 0) {
        ruleMap.cooldown.checked++;
        if (gap <= rules.windowMin * MIN_MS) {
          brokeCooldown = true;
          ruleMap.cooldown.broken++;
          ruleMap.cooldown.brokenPnl += t.pnl;
          breaks.push(`cooldown_${Math.round(gap / MIN_MS)}m`);
        }
      }
    }

    // 3) Daily loss cap already breached BEFORE entering this trade
    let brokeDailyLoss = false;
    if (ruleMap.daily_loss.enabled) {
      ruleMap.daily_loss.checked++;
      if (ds.pnl <= -dailyLimitMoney) {
        brokeDailyLoss = true;
        ruleMap.daily_loss.broken++;
        ruleMap.daily_loss.brokenPnl += t.pnl;
        breaks.push('after_daily_loss');
      }
    }

    // 4) Max trades/day exceeded
    const nextTradeNum = ds.count + 1;
    let brokeMaxTrades = false;
    if (ruleMap.max_trades.enabled) {
      ruleMap.max_trades.checked++;
      if (nextTradeNum > rules.maxTradesPerDay) {
        brokeMaxTrades = true;
        ruleMap.max_trades.broken++;
        ruleMap.max_trades.brokenPnl += t.pnl;
        breaks.push(`trade_#${nextTradeNum}`);
      }
    }

    // 5) Allowed session window
    const openParts = tzParts(t.openTime || t.closeTime, timeZone);
    const sess = sessionOfHour(openParts.hour);
    let brokeSession = false;
    if (ruleMap.session.enabled) {
      ruleMap.session.checked++;
      if (!allowedSet.has(sess.id)) {
        brokeSession = true;
        ruleMap.session.broken++;
        ruleMap.session.brokenPnl += t.pnl;
        breaks.push(`outside_${sess.id}`);
      }
    }

    // 6) Tilt sizing (risk > multiple * medianRisk)
    let brokeTilt = false;
    if (ruleMap.tilt_size.enabled && t.risk) {
      ruleMap.tilt_size.checked++;
      if (t.risk > medianRisk * rules.tiltRiskMultiple) {
        brokeTilt = true;
        ruleMap.tilt_size.broken++;
        ruleMap.tilt_size.brokenPnl += t.pnl;
        breaks.push(`size_${(t.risk / medianRisk).toFixed(1)}x`);
      }
    }

    if (!brokeCooldown) cfNoCooldown += t.pnl;
    if (!brokeDailyLoss) cfDailyCap += t.pnl;
    if (!brokeMaxTrades) cfMaxTrades += t.pnl;
    if (!brokeTilt) cfNoTiltSize += t.pnl;
    const isClean = breaks.length === 0;
    if (isClean) {
      cfAllRules += t.pnl;
      fullyCleanCount++;
      cleanTailStreak++;
    } else {
      cleanTailStreak = 0;
      brokenEntries.push({ trade: t, breaks, dayTradeNum: nextTradeNum, sessionLabel: sess.label });
    }
    tradeAudits.push({ trade: t, breaks, isClean });

    ds.count = nextTradeNum;
    ds.pnl += t.pnl;
    dayState.set(dk, ds);
    if (t.closeTime > 0) prevClose = t.closeTime;
    prevOut = o;
  }

  const rulesOut = ruleDefs.map((r) => ({
    ...r,
    brokenPnl: round2(r.brokenPnl),
    followedPct: r.checked > 0 ? round2(((r.checked - r.broken) / r.checked) * 100) : null,
  }));
  const compliancePct = trades.length > 0 ? round2((fullyCleanCount / trades.length) * 100) : null;
  const lastN = tradeAudits.slice(-rules.cleanChallengeTarget);
  const lastNClean = lastN.filter((a) => a.isClean).length;

  const discipline = {
    rules: rulesOut,
    dailyLimitMoney: round2(dailyLimitMoney),
    totalTrades: trades.length,
    cleanCount: fullyCleanCount,
    brokenCount: trades.length - fullyCleanCount,
    compliancePct,
    cleanTailStreak,
    cleanChallengeTarget: rules.cleanChallengeTarget,
    lastNCount: lastN.length,
    lastNClean,
    brokenEntries: brokenEntries.reverse(),
    whatIf: {
      actualNet: totalNet,
      noCooldownNet: round2(cfNoCooldown),
      noCooldownDelta: round2(cfNoCooldown - totalNet),
      dailyCapNet: round2(cfDailyCap),
      dailyCapDelta: round2(cfDailyCap - totalNet),
      maxTradesNet: round2(cfMaxTrades),
      maxTradesDelta: round2(cfMaxTrades - totalNet),
      noTiltSizeNet: round2(cfNoTiltSize),
      noTiltSizeDelta: round2(cfNoTiltSize - totalNet),
      cleanOnlyNet: round2(cfAllRules),
      cleanOnlyDelta: round2(cfAllRules - totalNet),
    },
  };

  // ---------------- TEST 5: Backtest vs Live/Prop/Paper ----------------
  const mb = options.modeBuckets || {};
  const modeMeta = [
    { key: 'backtest', label: 'Backtest' },
    { key: 'prop', label: 'Prop Firm' },
    { key: 'paper', label: 'Paper Live' },
    { key: 'mt5', label: 'MT5 Live' },
  ];
  const modes = modeMeta.map(({ key, label }) => {
    const src = mb[key];
    const stats = src && Array.isArray(src.trades) && src.trades.length
      ? computeBasicStats(src.trades, Number(src.startBalance) || startBalance, beThreshold)
      : computeBasicStats([], startBalance, beThreshold);
    return { key, label, ...stats };
  });
  const activeModes = modes.filter((m) => m.total > 0);
  const btMode = modes.find((m) => m.key === 'backtest');
  const livePriority = ['mt5', 'prop', 'paper']
    .map((k) => modes.find((m) => m.key === k))
    .find((m) => m && m.total > 0) || null;
  const parityGap = btMode && btMode.total > 0 && livePriority
    ? {
      refLabel: btMode.label,
      liveLabel: livePriority.label,
      winRateDelta: btMode.winRate != null && livePriority.winRate != null ? round2(livePriority.winRate - btMode.winRate) : null,
      pfDelta: btMode.profitFactor != null && livePriority.profitFactor != null ? round2(livePriority.profitFactor - btMode.profitFactor) : null,
      expectancyDelta: round2(livePriority.expectancy - btMode.expectancy),
      ddDeltaPct: round2(livePriority.maxDdPct - btMode.maxDdPct),
      revengeDeltaPct: round2(livePriority.postLossSharePct - btMode.postLossSharePct),
    }
    : null;

  const modeCompare = { modes, activeModes, parityGap };

  // ---------------- OUT-OF-5 HONEST SCORECARD ----------------
  const hasTrades = trades.length > 0;
  const hasTimedRevenge = activeWindow.timedPairs > 0;
  const t1Status = !hasTrades || !hasTimedRevenge
    ? 'pending'
    : (activeWindow.afterLoss.total === 0 || (activeWindow.afterLoss.netPnl >= 0 && (activeWindow.afterLoss.riskMultiple == null || activeWindow.afterLoss.riskMultiple <= 1.25)))
      ? 'pass'
      : 'fail';
  const t1Detail = !hasTrades
    ? 'Close trades to audit post-loss entries.'
    : !hasTimedRevenge
      ? 'Need distinct open & close timestamps.'
      : activeWindow.afterLoss.total === 0
        ? `0 trades taken within ${rules.windowMin}m of a loss.`
        : `${activeWindow.afterLoss.total} trade(s) within ${rules.windowMin}m after loss · ${activeWindow.afterLoss.winRate ?? '—'}% WR · Net ${activeWindow.afterLoss.netPnl >= 0 ? '+' : '-'}$${Math.abs(activeWindow.afterLoss.netPnl).toFixed(2)}`;

  const t2Status = !topStrategy
    ? 'pending'
    : topStrategy.total >= rules.sampleTarget ? 'pass' : 'fail';
  const t2Detail = !topStrategy
    ? 'No strategy trades recorded yet.'
    : `${topStrategy.name}: ${topStrategy.total}/${rules.sampleTarget} trades (${strategyHopRatePct}% switch rate).`;

  const t3Status = trades.length < 5
    ? 'pending'
    : (totalNet > 0 && adjNetPnl > 0 && (shareOfNetPct == null || shareOfNetPct <= rules.outlierMaxSharePct))
      ? 'pass'
      : 'fail';
  const t3Detail = trades.length < 5
    ? `Need at least 5 trades (have ${trades.length}).`
    : `Ex-top ${rules.outlierCount}: ${adjNetPnl >= 0 ? '+' : '-'}$${Math.abs(adjNetPnl).toFixed(2)}${shareOfNetPct != null ? ` (top ${rules.outlierCount} = ${shareOfNetPct}% of net)` : ''}.`;

  const t4Status = !hasTrades
    ? 'pending'
    : compliancePct >= rules.minCompliancePct ? 'pass' : 'fail';
  const t4Detail = !hasTrades
    ? 'No trades to grade rule adherence.'
    : `${fullyCleanCount}/${trades.length} clean (${compliancePct}% vs ${rules.minCompliancePct}% target).`;

  const t5Status = !parityGap
    ? 'pending'
    : (livePriority.expectancy >= 0 && (parityGap.winRateDelta == null || parityGap.winRateDelta >= -10))
      ? 'pass'
      : 'fail';
  const t5Detail = !parityGap
    ? 'Needs trades in Backtest + one live/prop/paper account.'
    : `${parityGap.liveLabel} vs ${parityGap.refLabel}: WR ${parityGap.winRateDelta == null ? '—' : `${parityGap.winRateDelta >= 0 ? '+' : ''}${parityGap.winRateDelta}pp`}, Exp ${parityGap.expectancyDelta >= 0 ? '+' : ''}$${parityGap.expectancyDelta.toFixed(2)}.`;

  const tests = [
    { id: 'revenge', num: 1, title: `Post-Loss Control (${rules.windowMin}m)`, status: t1Status, detail: t1Detail },
    { id: 'sample', num: 2, title: `Sample Size (${rules.sampleTarget}+ trades)`, status: t2Status, detail: t2Detail },
    { id: 'outlier', num: 3, title: `Best ${rules.outlierCount} Trades Test`, status: t3Status, detail: t3Detail },
    { id: 'rules', num: 4, title: `Rule Discipline (≥${rules.minCompliancePct}%)`, status: t4Status, detail: t4Detail },
    { id: 'parity', num: 5, title: `Live vs Backtest Parity`, status: t5Status, detail: t5Detail },
  ];

  const passed = tests.filter((t) => t.status === 'pass').length;
  const failed = tests.filter((t) => t.status === 'fail').length;
  const pending = tests.filter((t) => t.status === 'pending').length;
  const verdict = passed >= 5
    ? 'Ready to Scale'
    : passed >= 4
      ? 'Almost Ready — Polish Final Leak'
      : passed >= 2
        ? 'Needs Psychology & Execution Work'
        : pending === 5
          ? 'Add Trades to Run Audit'
          : 'Pause Live Risk & Fix Fundamentals';

  return {
    totalTrades: trades.length,
    totalNet,
    medianRisk: medianRisk == null ? null : round2(medianRisk),
    rules,
    timeZone,
    scorecard: { passed, failed, pending, outOf: 5, verdict, tests },
    postTrade: { active: activeWindow, matrix: windowMatrix },
    sample: { strategies, topStrategy, stratSwitches, strategyHopRatePct, target: rules.sampleTarget },
    outlier,
    discipline,
    modeCompare,
  };
}
