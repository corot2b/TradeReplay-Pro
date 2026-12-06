// Trade-behaviour analysis and the strategy rule engine.
//
// Every number here comes from recorded trades. No trade is simulated and no counterfactual P&L
// is invented: "P&L impact" always means the actual P&L of the trades that showed the behaviour.
// Checks that need data the app does not have (a missing stop, an archived session's bars) are
// reported as unknown with their coverage, never guessed.
//
// Entry-quality checks only ever read bars up to and including the entry bar.

import { computeMetrics, normalizeTrade, sessionOfHour } from '../metrics.js';

const DAY = 86400000;
const isNum = Number.isFinite;

const DEFAULTS = {
  maxRiskPct: 2,
  maxTradesPerDay: 4,
  maxConsecutiveLosses: 3,
  maxDailyLossR: 3,
  revengeWindowMin: 15,
  overtradeWindowMin: 30,
  overtradeCount: 3,
  cutWinnerGapR: 1,
  oversizedLossR: 1.25,
};

function numFrom(text, re) {
  const m = String(text || '').match(re);
  if (!m) return null;
  const v = Number(m[1] ?? m[2]);
  return isNum(v) ? v : null;
}

/** A bare risk:reward ratio like "1:2.5", kept away from clock times such as 8:30. */
function ratioFrom(text) {
  const m = String(text || '').match(/\b([1-5](?:\.\d+)?)\s*[::]\s*(\d+(?:\.\d+)?)\b/);
  if (!m) return null;
  const v = Number(m[2]);
  return isNum(v) && v >= 0.5 && v <= 10 ? v : null;
}

/**
 * Reads structured rules from a JSON object or the trader's own rule text. Only what is clearly
 * written is extracted; the rest stays unparsed and is shown in the rule coverage list.
 */
export function parseStrategyRules(input) {
  const out = { rules: {}, source: 'none', unparsed: [] };
  if (input == null || input === '') return out;

  if (typeof input === 'object') {
    out.source = 'json';
    const r = input;
    const copy = (k, cast = Number) => {
      if (r[k] == null || r[k] === '') return;
      const v = cast(r[k]);
      if (isNum(v) || typeof v === 'boolean' || Array.isArray(v)) out.rules[k] = v;
    };
    copy('maxRiskPct');
    copy('minRR');
    copy('maxTradesPerDay');
    copy('maxConsecutiveLosses');
    copy('maxDailyLossR');
    copy('minSampleTrades');
    copy('maxHoldMinutes');
    copy('requireHTFAlignment', Boolean);
    copy('requireLiquiditySweep', Boolean);
    copy('sessions', (v) => (Array.isArray(v) ? v.map(String) : String(v).split(',').map((s) => s.trim()).filter(Boolean)));
    for (const [k, v] of Object.entries(r)) {
      if (!(k in out.rules) && v != null && v !== '') out.unparsed.push(k);
    }
    return out;
  }

  const text = String(input);
  const trimmed = text.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try { return parseStrategyRules(JSON.parse(trimmed)); } catch { /* fall through to text */ }
  }
  out.source = 'text';
  const set = (k, v) => { if (v != null) out.rules[k] = v; };
  set('maxRiskPct', numFrom(text, /risk\D{0,24}(\d+(?:\.\d+)?)\s*%/i));
  const rr = numFrom(text, /(?:rr|r:r|risk[\s-]?reward|reward)\D{0,16}(?:\d+(?:\.\d+)?\s*[::]\s*)?(\d+(?:\.\d+)?)/i);
  set('minRR', rr != null ? rr : ratioFrom(text));
  set('maxTradesPerDay', numFrom(text, /(\d+)\s*trades?\s*(?:per|a|each|\/)\s*day/i)
    || numFrom(text, /max(?:imum)?\s*(\d+)\s*trades?/i));
  set('maxConsecutiveLosses', numFrom(text, /(\d+)\s*(?:consecutive\s*)?loss(?:es)?\s*in\s*a\s*row/i)
    || numFrom(text, /stop(?:\s*trading)?\s*after\s*(\d+)\s*loss/i));
  set('maxDailyLossR', numFrom(text, /(?:daily|day)\s*loss\D{0,24}(\d+(?:\.\d+)?)\s*r\b/i));
  const sessions = [];
  if (/\blondon\b/i.test(text)) sessions.push('london');
  if (/\bnew\s*york|ny\b/i.test(text)) sessions.push('newyork');
  if (/\basia|tokyo\b/i.test(text)) sessions.push('asia');
  if (/\bsydney\b/i.test(text)) sessions.push('sydney');
  if (sessions.length) out.rules.sessions = sessions;

  const known = new Set(['maxRiskPct', 'minRR', 'maxTradesPerDay', 'maxConsecutiveLosses', 'maxDailyLossR', 'sessions']);
  for (const key of Object.keys(out.rules)) known.delete(key);
  if (Object.keys(out.rules).length === 0 && text.trim()) {
    out.unparsed.push('The strategy text has no measurable rule (risk %, RR, trades/day, loss limit).');
  }
  return out;
}

const confidenceOf = (n) => (n >= 20 ? 'high' : n >= 8 ? 'medium' : 'low');

function dayKey(ms) {
  if (!isNum(ms)) return 'unknown';
  return new Date(ms).toISOString().slice(0, 10);
}

function tradeRow(t, balance) {
  const r = t.risk && isNum(t.pnl) ? t.pnl / t.risk : null;
  return {
    ...t,
    r,
    riskPct: t.risk && balance > 0 ? (t.risk / balance) * 100 : null,
    day: dayKey(t.openTime),
    hour: isNum(t.openTime) ? new Date(t.openTime).getUTCHours() : null,
  };
}

/** Groups trades by their UTC open day. */
function byDay(rows) {
  const map = new Map();
  for (const t of rows) {
    const k = t.day;
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(t);
  }
  return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

function evidenceOf(rows) {
  return rows.slice(-8).map((t) => ({ id: t.id, time: t.openTime, symbol: t.symbol, side: t.side, pnl: t.pnl, r: t.r }));
}

function finding(o) {
  return {
    id: o.id,
    category: o.category || 'behaviour',
    severity: o.severity || 'observation',
    title: o.title,
    detail: o.detail || '',
    count: o.rows?.length || 0,
    tradeIds: (o.rows || []).map((t) => t.id),
    pnl: (o.rows || []).reduce((a, t) => a + (isNum(t.pnl) ? t.pnl : 0), 0),
    rSum: (o.rows || []).reduce((a, t) => a + (isNum(t.r) ? t.r : 0), 0),
    sampleSize: o.rows?.length || 0,
    confidence: confidenceOf(o.rows?.length || 0),
    evidence: evidenceOf(o.rows || []),
    advice: o.advice || '',
    rule: o.rule || null,
    window: o.window || null,
  };
}

/**
 * @param {object} input
 * @param {Array<object>} input.sessions  backtest sessions (each with trades[])
 * @param {string} [input.scope='session'] 'session' | 'all'
 * @param {string} [input.activeSessionId]
 * @param {string|object} [input.rulesInput] the strategy's rules
 * @param {Array<object>} [input.journal]
 * @param {Array<object>} [input.bars] Optional bars for the active session's symbol (entry checks)
 * @param {number} [input.tfSec]
 */
export function buildTradeAnalysis(input = {}) {
  const {
    sessions = [], scope = 'session', activeSessionId = null,
    rulesInput = null, journal = [], bars = null, tfSec = null,
  } = input;

  const chosen = scope === 'all'
    ? sessions
    : sessions.filter((s) => s.id === activeSessionId).slice(0, 1);
  const sourceSessions = chosen.length ? chosen : [];

  const raw = [];
  for (const s of sourceSessions) {
    for (const t of s.trades || []) {
      raw.push({ ...t, sessionId: s.id, sessionName: s.name, sessionMode: s.mode, strategy: t.strategy || s.strategy || '' });
    }
  }
  const startBalance = sourceSessions.reduce((a, s) => a + (Number(s.balance) || 0), 0) || 50000;
  const metrics = computeMetrics(raw, { startBalance });
  const balance = sourceSessions.length === 1 ? (Number(sourceSessions[0].balance) || 50000) : startBalance;
  const rows = metrics.trades.map((t) => tradeRow(t, balance)).sort((a, b) => a.openTime - b.openTime);

  const parsed = parseStrategyRules(rulesInput);
  const rules = parsed.rules;
  const ruleSource = parsed.source;
  const defaults = { ...DEFAULTS };
  const findings = [];
  const unknown = [];
  const evaluated = [];

  const ruleValue = (key, fallback) => (isNum(rules[key]) ? rules[key] : fallback);
  const ruleLabel = (key) => (isNum(rules[key]) ? 'strategy rule' : 'default check');

  if (!rows.length) {
    return {
      scope, sessionId: activeSessionId, sessions: sourceSessions.map((s) => ({ id: s.id, name: s.name, strategy: s.strategy || null })),
      sample: { trades: 0 }, metrics, findings, positives: [], mistakes: [], coverage: {
        ruleSource, parsedRules: rules, unparsed: parsed.unparsed,
        checks: 0, unknown: ['No closed trades in this scope.'],
      }, equity: [], progress: null, rules,
    };
  }

  // --- risk per trade --------------------------------------------------------
  const maxRisk = ruleValue('maxRiskPct', defaults.maxRiskPct);
  const risky = rows.filter((t) => t.riskPct != null && t.riskPct > maxRisk);
  if (risky.length) {
    findings.push(finding({
      id: 'risk-above-rule',
      category: 'risk',
      severity: isNum(rules.maxRiskPct) ? 'violation' : 'observation',
      title: `Risk above ${maxRisk}% on ${risky.length} trade${risky.length === 1 ? '' : 's'}`,
      detail: `Average risk on those trades was ${avg(risky.map((t) => t.riskPct)).toFixed(2)}% of the session balance (${ruleLabel('maxRiskPct')}).`,
      rows: risky,
      rule: `max risk ${maxRisk}%`,
      advice: `Cap risk at ${maxRisk}% before entry; position size from stop distance, not conviction.`,
    }));
  } else if (rows.some((t) => t.riskPct != null)) {
    evaluated.push(`Risk stayed within ${maxRisk}% on every trade with a recorded stop.`);
  }

  const noRisk = rows.filter((t) => t.riskPct == null);
  if (noRisk.length) {
    unknown.push(`${noRisk.length} trade${noRisk.length === 1 ? '' : 's'} had no recorded stop/risk, so risk-based rules could not be checked for them.`);
  }

  // --- daily loss limit ------------------------------------------------------
  const maxDailyLossR = ruleValue('maxDailyLossR', defaults.maxDailyLossR);
  const lossLimitTrades = [];
  for (const [, dayTrades] of byDay(rows)) {
    let cumR = 0;
    let breached = false;
    for (const t of dayTrades) {
      if (breached) lossLimitTrades.push(t);
      if (isNum(t.r)) cumR += t.r;
      if (cumR <= -maxDailyLossR) breached = true;
    }
  }
  if (lossLimitTrades.length) {
    findings.push(finding({
      id: 'daily-loss-limit',
      category: 'risk',
      severity: isNum(rules.maxDailyLossR) ? 'violation' : 'observation',
      title: `Trading continued after a ${maxDailyLossR}R daily loss`,
      detail: `${lossLimitTrades.length} later trade${lossLimitTrades.length === 1 ? '' : 's'} that day, ${money(sum(lossLimitTrades.map((t) => t.pnl)))} actual P&L.`,
      rows: lossLimitTrades,
      rule: `stop at -${maxDailyLossR}R for the day`,
      advice: 'Set the daily stop in advance and close the platform when it is hit.',
    }));
  }

  // --- trades per day --------------------------------------------------------
  const maxPerDay = ruleValue('maxTradesPerDay', defaults.maxTradesPerDay);
  const extraTrades = [];
  for (const [, dayTrades] of byDay(rows)) {
    if (dayTrades.length > maxPerDay) extraTrades.push(...dayTrades.slice(maxPerDay));
  }
  if (extraTrades.length) {
    findings.push(finding({
      id: 'trades-per-day',
      category: 'process',
      severity: isNum(rules.maxTradesPerDay) ? 'violation' : 'observation',
      title: `${extraTrades.length} trade${extraTrades.length === 1 ? '' : 's'} beyond ${maxPerDay} per day`,
      detail: `Actual P&L of the extra trades: ${money(sum(extraTrades.map((t) => t.pnl)))}.`,
      rows: extraTrades,
      rule: `max ${maxPerDay} trades per day`,
      advice: 'Write the day\'s maximum on the desk; stop when the quota is used.',
    }));
  }

  // --- consecutive losses ----------------------------------------------------
  const maxLosses = ruleValue('maxConsecutiveLosses', defaults.maxConsecutiveLosses);
  const afterLossRun = [];
  let run = 0;
  for (const t of rows) {
    if (run >= maxLosses) afterLossRun.push(t);
    if (t.pnl < 0) run++; else if (t.pnl > 0) run = 0;
  }
  if (afterLossRun.length) {
    findings.push(finding({
      id: 'after-loss-run',
      category: 'process',
      severity: isNum(rules.maxConsecutiveLosses) ? 'violation' : 'observation',
      title: `Kept trading after ${maxLosses} losses in a row`,
      detail: `${afterLossRun.length} trade${afterLossRun.length === 1 ? '' : 's'} followed the run; actual P&L ${money(sum(afterLossRun.map((t) => t.pnl)))}.`,
      rows: afterLossRun,
      rule: `pause after ${maxLosses} consecutive losses`,
      advice: 'Pause after the limit, review the last three setups, and resume only on the next valid signal.',
    }));
  }

  // --- revenge window (entry soon after a loss) -----------------------------
  const revenge = [];
  for (let i = 1; i < rows.length; i++) {
    const prev = rows[i - 1];
    const t = rows[i];
    if (prev.pnl < 0 && isNum(prev.closeTime) && isNum(t.openTime)
      && t.openTime >= prev.closeTime && t.openTime - prev.closeTime <= defaults.revengeWindowMin * 60000) {
      revenge.push(t);
    }
  }
  if (revenge.length >= 2) {
    const non = rows.filter((t) => !revenge.includes(t));
    const lossRate = (arr) => {
      const closed = arr.filter((t) => t.pnl !== 0);
      return closed.length ? (closed.filter((t) => t.pnl < 0).length / closed.length) * 100 : null;
    };
    const a = lossRate(revenge);
    const b = lossRate(non);
    findings.push(finding({
      id: 'revenge-window',
      category: 'psychology',
      severity: 'observation',
      title: `Re-entry within ${defaults.revengeWindowMin} minutes of a loss`,
      detail: `${revenge.length} trades, loss rate ${a?.toFixed(0)}%${b != null ? ` vs ${b.toFixed(0)}% for other entries` : ''}; actual P&L ${money(sum(revenge.map((t) => t.pnl)))}.`,
      rows: revenge,
      window: `${defaults.revengeWindowMin} min`,
      advice: 'Insert a fixed pause after every loss before the next entry is allowed.',
    }));
  }

  // --- overtrading burst -----------------------------------------------------
  const burst = [];
  for (let i = 0; i < rows.length; i++) {
    let n = 0;
    for (let j = i + 1; j < rows.length; j++) {
      if (rows[j].openTime - rows[i].openTime <= defaults.overtradeWindowMin * 60000) n++;
      else break;
    }
    if (n + 1 >= defaults.overtradeCount) burst.push(rows[i]);
  }
  const burstSet = [...new Set(burst)];
  if (burstSet.length) {
    findings.push(finding({
      id: 'overtrade-burst',
      category: 'process',
      severity: 'observation',
      title: `${defaults.overtradeCount}+ entries inside ${defaults.overtradeWindowMin} minutes`,
      detail: `${burstSet.length} burst${burstSet.length === 1 ? '' : 's'}; actual P&L ${money(sum(burstSet.map((t) => t.pnl)))}.`,
      rows: burstSet,
      window: `${defaults.overtradeWindowMin} min`,
      advice: 'One setup per burst: wait for the previous trade to resolve before scanning again.',
    }));
  }

  // --- oversized realised losses --------------------------------------------
  const oversized = rows.filter((t) => isNum(t.r) && t.r < -defaults.oversizedLossR);
  if (oversized.length) {
    findings.push(finding({
      id: 'oversized-loss',
      category: 'risk',
      severity: 'observation',
      title: `Losses larger than ${defaults.oversizedLossR}R`,
      detail: `${oversized.length} trade${oversized.length === 1 ? '' : 's'} closed below the planned risk, ${money(sum(oversized.map((t) => t.pnl)))} actual P&L. Worst ${Math.min(...oversized.map((t) => t.r)).toFixed(2)}R.`,
      rows: oversized,
      advice: 'Use a hard stop and do not widen it once the trade is open.',
    }));
  }

  // --- cut winners early -----------------------------------------------------
  const cut = rows.filter((t) => t.pnl > 0 && isNum(t.r) && isNum(t.mfeR)
    && t.mfeR - t.r >= defaults.cutWinnerGapR && t.r < t.mfeR * 0.6);
  if (cut.length) {
    findings.push(finding({
      id: 'cut-winners',
      category: 'exit',
      severity: 'observation',
      title: `Exited well before the favourable excursion on ${cut.length} winner${cut.length === 1 ? '' : 's'}`,
      detail: `Those trades reached ${avg(cut.map((t) => t.mfeR)).toFixed(2)}R at best but realised ${avg(cut.map((t) => t.r)).toFixed(2)}R. The gap is observed excursion at exit, not a prediction.`,
      rows: cut,
      advice: 'Decide the exit plan before entry; take partials only at planned levels.',
    }));
  }

  // --- held losers -----------------------------------------------------------
  const held = rows.filter((t) => t.pnl < 0 && isNum(t.maeR) && t.maeR > 1.5);
  if (held.length) {
    findings.push(finding({
      id: 'held-losers',
      category: 'exit',
      severity: 'observation',
      title: `Held losing trades through ${avg(held.map((t) => t.maeR)).toFixed(1)}R of adverse movement`,
      detail: `${held.length} trade${held.length === 1 ? '' : 's'}; actual P&L ${money(sum(held.map((t) => t.pnl)))}.`,
      rows: held,
      advice: 'Exit at the invalidation level; a wider stop after entry is a different trade.',
    }));
  }

  // --- outside the planned sessions -----------------------------------------
  if (Array.isArray(rules.sessions) && rules.sessions.length) {
    const allowed = new Set(rules.sessions.map((s) => s.toLowerCase()));
    const outside = rows.filter((t) => isNum(t.hour) && !allowed.has(sessionOfHour(t.hour).id));
    if (outside.length) {
      findings.push(finding({
        id: 'outside-session',
        category: 'process',
        severity: 'violation',
        title: `${outside.length} trade${outside.length === 1 ? '' : 's'} outside the planned sessions`,
        detail: `Planned: ${rules.sessions.join(', ')} (UTC session mapping). Actual P&L ${money(sum(outside.map((t) => t.pnl)))}.`,
        rows: outside,
        rule: rules.sessions.join(', '),
        advice: 'Trade only the sessions in the plan; the rest of the day is review time.',
      }));
    }
  }

  // --- optional entry-quality checks (bars up to the entry bar only) ---------
  let entryCoverage = null;
  if (Array.isArray(bars) && bars.length && tfSec) {
    entryCoverage = evaluateEntryQuality(rows, bars, tfSec);
    if (entryCoverage.checks) evaluated.push(`${entryCoverage.checks} entry-quality checks used only bars up to each entry.`);
    if (entryCoverage.unknown) unknown.push(entryCoverage.unknown);
    for (const f of entryCoverage.findings) findings.push(f);
  } else {
    unknown.push('Entry-quality checks (sweep, premium/discount at entry) need the session\'s candles; not loaded for archived trades.');
  }

  // --- positives -------------------------------------------------------------
  const positives = [];
  const riskOk = rows.filter((t) => t.riskPct != null && t.riskPct <= maxRisk);
  if (riskOk.length >= 3) {
    const share = (riskOk.length / rows.filter((t) => t.riskPct != null).length) * 100;
    positives.push({
      id: 'risk-discipline', title: 'Risk stayed inside the plan',
      detail: `${riskOk.length} of ${rows.filter((t) => t.riskPct != null).length} trades (${share.toFixed(0)}%) risked ${maxRisk}% or less.`,
      count: riskOk.length, sampleSize: riskOk.length, confidence: confidenceOf(riskOk.length), evidence: evidenceOf(riskOk),
    });
  }
  const controlledLosses = rows.filter((t) => t.pnl < 0 && isNum(t.maeR) && t.maeR <= 1);
  if (controlledLosses.length >= 3) {
    positives.push({
      id: 'controlled-losses', title: 'Losses stayed controlled',
      detail: `${controlledLosses.length} losing trades never went more than 1R against before the exit.`,
      count: controlledLosses.length, sampleSize: controlledLosses.length, confidence: confidenceOf(controlledLosses.length), evidence: evidenceOf(controlledLosses),
    });
  }
  const ranWinners = rows.filter((t) => t.pnl > 0 && isNum(t.mfeR) && isNum(t.r) && t.mfeR >= 1.5 && t.r >= t.mfeR * 0.6);
  if (ranWinners.length >= 3) {
    positives.push({
      id: 'let-winners-run', title: 'Winners were allowed to run',
      detail: `${ranWinners.length} winners captured at least 60% of their favourable excursion (average ${avg(ranWinners.map((t) => t.r)).toFixed(2)}R).`,
      count: ranWinners.length, sampleSize: ranWinners.length, confidence: confidenceOf(ranWinners.length), evidence: evidenceOf(ranWinners),
    });
  }
  const bestSession = [...(metrics.bySession || [])].filter((s) => s.total >= 5).sort((a, b) => (b.pnl || 0) - (a.pnl || 0))[0];
  if (bestSession && bestSession.pnl > 0) {
    positives.push({
      id: 'best-session', title: `Best session: ${bestSession.label}`,
      detail: `${bestSession.wins}W / ${bestSession.losses}L over ${bestSession.total} trades, ${money(bestSession.pnl)}. Sample ${bestSession.total}.`,
      count: bestSession.total, sampleSize: bestSession.total, confidence: confidenceOf(bestSession.total), evidence: [],
    });
  }
  const bestWeekday = [...(metrics.byWeekday || [])].filter((d) => d.total >= 5).sort((a, b) => (b.pnl || 0) - (a.pnl || 0))[0];
  if (bestWeekday && bestWeekday.pnl > 0) {
    positives.push({
      id: 'best-weekday', title: `Best weekday: ${bestWeekday.label}`,
      detail: `${money(bestWeekday.pnl)} over ${bestWeekday.total} trades (sample ${bestWeekday.total}).`,
      count: bestWeekday.total, sampleSize: bestWeekday.total, confidence: confidenceOf(bestWeekday.total), evidence: [],
    });
  }
  const cleanDays = byDay(rows).filter(([, list]) => list.length <= maxPerDay).length;
  const allDays = byDay(rows).length;
  if (allDays >= 3) {
    positives.push({
      id: 'day-quota', title: 'Stayed inside the daily trade quota',
      detail: `${cleanDays} of ${allDays} trading days (${((cleanDays / allDays) * 100).toFixed(0)}%) had ${maxPerDay} or fewer trades.`,
      count: cleanDays, sampleSize: allDays, confidence: confidenceOf(allDays), evidence: [],
    });
  }

  // --- progress --------------------------------------------------------------
  const equity = metrics.curveAll || [];
  const progress = buildProgress(rows, metrics);

  // --- mistakes first, most expensive first ---------------------------------
  const mistakes = findings
    .filter((f) => f.severity !== 'info')
    .sort((a, b) => (a.pnl - b.pnl) || (b.sampleSize - a.sampleSize));

  return {
    scope,
    sessionId: activeSessionId,
    sessions: sourceSessions.map((s) => ({ id: s.id, name: s.name, strategy: s.strategy || null })),
    sample: {
      trades: metrics.trades.length,
      wins: metrics.winCount,
      losses: metrics.lossCount,
      breakeven: metrics.beCount,
      from: rows[0]?.openTime || null,
      to: rows[rows.length - 1]?.closeTime || null,
      sessions: sourceSessions.length,
    },
    metrics,
    risk: {
      maxRiskPct: maxRisk,
      ruleSource,
      withRisk: rows.length - noRisk.length,
      withoutRisk: noRisk.length,
    },
    findings,
    positives,
    mistakes,
    coverage: {
      ruleSource,
      parsedRules: rules,
      unparsed: parsed.unparsed,
      checks: new Set(evaluated).size,
      evaluated,
      unknown: [...new Set(unknown)],
      entry: entryCoverage ? { checks: entryCoverage.checks, unknown: entryCoverage.unknown } : null,
    },
    rules,
    equity,
    progress,
  };
}

function avg(list) {
  return list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0;
}
function sum(list) {
  return list.reduce((a, b) => a + (isNum(b) ? b : 0), 0);
}
export function money(v) {
  const n = Number(v);
  if (!isNum(n)) return '—';
  const sign = n < 0 ? '-' : '';
  const a = Math.abs(n);
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e4) return `${sign}$${(a / 1e3).toFixed(1)}k`;
  return `${sign}$${a.toFixed(2)}`;
}

/** Bars up to each entry only. Returns findings for premium/discount entries and sweeps. */
function evaluateEntryQuality(rows, bars, tfSec) {
  const findings = [];
  let checks = 0;
  let matched = 0;
  const premiumBuys = [];
  const discountSells = [];
  const sweptEntries = [];
  const unsweptEntries = [];
  const barTimes = bars.map((b) => b.time);
  const indexAt = (ms) => {
    if (!isNum(ms)) return -1;
    const t = Math.floor(ms / 1000) - ((bars[0]?.time || 0) % tfSec);
    let lo = 0;
    let hi = barTimes.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (barTimes[mid] <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  };
  const sweepBefore = (i, dir) => {
    const from = Math.max(20, i - 12);
    for (let k = from; k < i; k++) {
      const b = bars[k];
      if (dir > 0) {
        let low = Infinity;
        for (let j = Math.max(0, k - 10); j < k; j++) low = Math.min(low, bars[j].low);
        if (b.low < low && b.close > low) return true;
      } else {
        let high = -Infinity;
        for (let j = Math.max(0, k - 10); j < k; j++) high = Math.max(high, bars[j].high);
        if (b.high > high && b.close < high) return true;
      }
    }
    return false;
  };
  for (const t of rows) {
    const i = indexAt(t.openTime);
    if (i < 25 || !isNum(t.entry)) continue;
    matched++;
    let hi = -Infinity;
    let lo = Infinity;
    for (let k = Math.max(0, i - 100); k < i; k++) { hi = Math.max(hi, bars[k].high); lo = Math.min(lo, bars[k].low); }
    const pos = hi > lo ? (t.entry - lo) / (hi - lo) : 0.5;
    checks++;
    if (t.side === 'buy' && pos > 0.7) premiumBuys.push(t);
    if (t.side === 'sell' && pos < 0.3) discountSells.push(t);
    if (sweepBefore(i, t.side === 'buy' ? 1 : -1)) sweptEntries.push(t); else unsweptEntries.push(t);
  }
  const dim = (list, id, title, advice, detail) => {
    if (list.length < 3) return;
    findings.push(finding({
      id, category: 'entry', severity: 'observation', title,
      detail: `${detail} ${list.length} trades, actual P&L ${money(sum(list.map((t) => t.pnl)))}.`,
      rows: list, advice,
    }));
  };
  dim(premiumBuys, 'buy-in-premium', 'Bought in the top 30% of the recent range',
    'For a discount-buy model, wait for the lower half of the dealing range.', 'Entry was in premium (last 100 bars before entry).');
  dim(discountSells, 'sell-in-discount', 'Sold in the bottom 30% of the recent range',
    'For a premium-sell model, wait for the upper half of the dealing range.', 'Entry was in discount (last 100 bars before entry).');

  if (sweptEntries.length >= 3 && unsweptEntries.length >= 3) {
    const wr = (list) => {
      const c = list.filter((t) => t.pnl !== 0);
      return c.length ? (c.filter((t) => t.pnl > 0).length / c.length) * 100 : null;
    };
    findings.push({
      id: 'entry-sweep',
      category: 'entry',
      severity: 'info',
      title: 'Entries after a liquidity sweep',
      detail: `${sweptEntries.length} trades after a sweep: ${wr(sweptEntries)?.toFixed(0)}% win rate, ${money(sum(sweptEntries.map((t) => t.pnl)))}. Without: ${unsweptEntries.length} trades, ${wr(unsweptEntries)?.toFixed(0)}%, ${money(sum(unsweptEntries.map((t) => t.pnl)))}.`,
      count: sweptEntries.length,
      sampleSize: sweptEntries.length + unsweptEntries.length,
      confidence: confidenceOf(sweptEntries.length),
      tradeIds: sweptEntries.map((t) => t.id),
      evidence: evidenceOf(sweptEntries),
      pnl: sum(sweptEntries.map((t) => t.pnl)),
      rSum: sum(sweptEntries.map((t) => t.r)),
      advice: '',
      rule: null, window: null,
    });
  }

  return {
    checks,
    matched,
    unknown: rows.length > matched ? `${rows.length - matched} trades had no matching bars at entry time and were excluded from entry checks.` : null,
    findings,
  };
}

function buildProgress(rows, metrics) {
  if (!rows.length) return null;
  const byWeek = new Map();
  for (const t of rows) {
    if (!isNum(t.closeTime)) continue;
    const d = new Date(t.closeTime);
    const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7)));
    const key = monday.toISOString().slice(0, 10);
    const b = byWeek.get(key) || { week: key, trades: 0, wins: 0, losses: 0, pnl: 0, rSum: 0, rCount: 0 };
    b.trades++;
    if (t.pnl > 0) b.wins++; else if (t.pnl < 0) b.losses++;
    b.pnl += t.pnl;
    if (isNum(t.r)) { b.rSum += t.r; b.rCount++; }
    byWeek.set(key, b);
  }
  const weeks = [...byWeek.values()].sort((a, b) => a.week.localeCompare(b.week)).map((w) => ({
    ...w,
    winRate: w.wins + w.losses ? (w.wins / (w.wins + w.losses)) * 100 : null,
    avgR: w.rCount ? w.rSum / w.rCount : null,
  }));
  // Compare the latest third with the first third only when both have enough trades.
  const third = Math.floor(rows.length / 3);
  let direction = 'unknown';
  let detail = 'Not enough trades to compare periods.';
  if (rows.length >= 12 && metrics.rCount >= 12) {
    const first = rows.slice(0, third);
    const last = rows.slice(-third);
    const avgR = (arr) => avg(arr.filter((t) => isNum(t.r)).map((t) => t.r));
    const a = avgR(first);
    const b = avgR(last);
    if (isNum(a) && isNum(b)) {
      const delta = b - a;
      direction = delta > 0.05 ? 'improving' : delta < -0.05 ? 'worsening' : 'flat';
      detail = `Average R on the first third ${a.toFixed(2)} → last third ${b.toFixed(2)} (sample ${first.length} / ${last.length}).`;
    }
  }
  return {
    weeks,
    direction,
    detail,
    equity: metrics.curveAll || [],
  };
}
