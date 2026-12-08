// Server-side trading execution, Prop Challenge enforcement, and portfolio analytics engine.
// Reuses PaperAccount and computeMetrics directly so frontend and backend share one math truth.

import { PaperAccount, PAPER_DEFAULTS } from '../public/js/paper.js';
import { computeMetrics } from '../public/js/metrics.js';

export function sessionIdFromScope(scope = 'live') {
  return String(scope).startsWith('replay:') ? String(scope).slice(7) : null;
}

export function evaluatePropChallenge(acct, session) {
  if (!session || session.mode !== 'prop') return null;
  const startBalance = Number(session.balance) > 0 ? Number(session.balance) : PAPER_DEFAULTS.balance;
  const maxDrawdownPct = Number(session.maxDrawdownPct) > 0 ? Number(session.maxDrawdownPct) : 10;
  const targetPct = Number(session.targetPct) > 0 ? Number(session.targetPct) : 8;
  const equity = acct.equity;
  const profitPct = ((equity - startBalance) / startBalance) * 100;
  const drawdownPct = Math.max(0, ((startBalance - equity) / startBalance) * 100);
  const status = drawdownPct >= maxDrawdownPct ? 'breached' : profitPct >= targetPct ? 'passed' : 'active';
  return {
    status,
    startBalance,
    equity,
    profitPct: Number(profitPct.toFixed(2)),
    drawdownPct: Number(drawdownPct.toFixed(2)),
    maxDrawdownPct,
    targetPct,
    reason: status === 'breached'
      ? `Prop drawdown limit (${maxDrawdownPct}%) reached`
      : status === 'passed'
        ? `Prop profit target (+${targetPct}%) achieved`
        : null,
  };
}

function loadAccount(db, userId, scope = 'live') {
  const saved = db.getPaperAccount(userId, scope);
  const sid = sessionIdFromScope(scope);
  const session = sid ? db.getSession(userId, sid) : null;
  const settings = !saved && session ? {
    ...(session.balance ? { balance: Number(session.balance) || PAPER_DEFAULTS.balance } : {}),
    ...(session.leverage != null ? { leverage: Number(session.leverage) || PAPER_DEFAULTS.leverage } : {}),
    ...(session.enforceMargin != null ? { enforceMargin: Boolean(session.enforceMargin) } : {}),
  } : {};
  return { acct: new PaperAccount(settings, saved), session };
}

/** Account leverage and margin enforcement are synced from client Account settings (1-500x). */
function applyClientMarginSettings(acct, leverage, enforceMargin) {
  const n = Number(leverage);
  if (Number.isFinite(n) && n >= 1 && n <= 500) acct.settings.leverage = n;
  if (enforceMargin !== undefined && enforceMargin !== null) acct.settings.enforceMargin = Boolean(enforceMargin);
}

function mapExecutions(acct, fills = [], order = null) {
  const rows = [];
  for (const f of fills) {
    if (f.rejected) continue;
    const trade = f.trade ? acct.trades.findLast((x) => x.id === f.trade) : null;
    rows.push({
      id: `${Date.now()}-${f.id || Math.random().toString(36).slice(2, 8)}`,
      orderId: f.orderId ?? order?.id ?? null,
      symbol: f.symbol,
      side: f.side,
      type: f.kind || 'fill',
      qty: f.qty,
      price: f.price,
      sl: order?.sl ?? null,
      tp: order?.tp ?? null,
      beR: order?.beR ?? null,
      reason: f.reason || 'Fill',
      pnl: trade ? trade.pnl : null,
      createdAt: Date.now(),
    });
  }
  return rows;
}

function syncSessionTrades(db, userId, session, acct, fills = []) {
  if (!session || !fills.length) return;
  const closed = fills.map((f) => (f.trade ? acct.trades.findLast((x) => x.id === f.trade) : null)).filter(Boolean);
  if (!closed.length) return;
  const existing = Array.isArray(session.trades) ? [...session.trades] : [];
  const seen = new Set(existing.map((t) => String(t.id)));
  let added = false;
  for (const trade of closed) {
    const key = String(trade.id);
    if (!seen.has(key)) {
      seen.add(key);
      existing.push(trade);
      added = true;
    }
  }
  if (added) db.upsertSession(userId, { ...session, trades: existing, updatedAt: Date.now() });
}

export function getTradingSnapshot(db, userId, scope = 'live') {
  const { acct, session } = loadAccount(db, userId, scope);
  return {
    scope,
    account: acct.toJSON(),
    stats: acct.stats(),
    equity: acct.equity,
    openPnl: acct.openPnl,
    propStatus: evaluatePropChallenge(acct, session),
  };
}

export function placeServerOrder(db, userId, scope, input, at = {}, leverage = null, enforceMargin = null) {
  return db.withTx(() => {
    const { acct, session } = loadAccount(db, userId, scope);
    applyClientMarginSettings(acct, leverage, enforceMargin);
    const prop = evaluatePropChallenge(acct, session);
    if (prop?.status === 'breached') {
      return { ok: false, error: prop.reason || 'Prop account breached: trading disabled', propStatus: prop };
    }
    const res = acct.placeOrder(input, at);
    if (!res.ok) return { ok: false, error: res.error, propStatus: prop };
    const state = acct.toJSON();
    db.savePaperAccount(userId, scope, state);
    db.recordExecutions(userId, scope, mapExecutions(acct, res.fills, res.order));
    syncSessionTrades(db, userId, session, acct, res.fills);
    return {
      ok: true,
      order: res.order,
      fills: res.fills,
      account: state,
      propStatus: evaluatePropChallenge(acct, session),
    };
  });
}

export function closeServerPosition(db, userId, scope, symbol, at = {}) {
  return db.withTx(() => {
    const { acct, session } = loadAccount(db, userId, scope);
    const res = acct.closePosition(symbol, at);
    if (!res.ok) return res;
    const state = acct.toJSON();
    db.savePaperAccount(userId, scope, state);
    db.recordExecutions(userId, scope, mapExecutions(acct, res.fills));
    syncSessionTrades(db, userId, session, acct, res.fills);
    return {
      ok: true,
      fills: res.fills,
      account: state,
      propStatus: evaluatePropChallenge(acct, session),
    };
  });
}

export function cancelServerOrder(db, userId, scope, id) {
  return db.withTx(() => {
    const { acct, session } = loadAccount(db, userId, scope);
    const ok = id === '*' ? (acct.cancelAll(), true) : acct.cancelOrder(id);
    if (!ok) return { ok: false, error: 'Order not found' };
    const state = acct.toJSON();
    db.savePaperAccount(userId, scope, state);
    return { ok: true, account: state, propStatus: evaluatePropChallenge(acct, session) };
  });
}

export function modifyServerOrder(db, userId, scope, id, changes = {}, at = {}, leverage = null, enforceMargin = null) {
  return db.withTx(() => {
    const { acct, session } = loadAccount(db, userId, scope);
    applyClientMarginSettings(acct, leverage, enforceMargin);
    const res = acct.modifyOrder(id, changes, at);
    if (!res.ok) return res;
    const state = acct.toJSON();
    db.savePaperAccount(userId, scope, state);
    db.recordExecutions(userId, scope, mapExecutions(acct, res.fills, res.order));
    syncSessionTrades(db, userId, session, acct, res.fills);
    return {
      ok: true,
      order: res.order,
      fills: res.fills,
      account: state,
      propStatus: evaluatePropChallenge(acct, session),
    };
  });
}

export function setServerBracket(db, userId, scope, { symbol, sl, tp, beR }) {
  return db.withTx(() => {
    const { acct, session } = loadAccount(db, userId, scope);
    const res = acct.setBracket(symbol, { sl, tp, beR });
    if (!res.ok) return res;
    const state = acct.toJSON();
    db.savePaperAccount(userId, scope, state);
    return { ok: true, account: state, propStatus: evaluatePropChallenge(acct, session) };
  });
}

export function resetServerAccount(db, userId, scope, settings = {}) {
  return db.withTx(() => {
    const { acct, session } = loadAccount(db, userId, scope);
    acct.reset(settings);
    const state = acct.toJSON();
    db.savePaperAccount(userId, scope, state);
    return { ok: true, account: state, propStatus: evaluatePropChallenge(acct, session) };
  });
}

export function buildPortfolioAnalytics(db, userId, { sessionId = null } = {}) {
  const sessions = db.listSessions(userId);
  const paperMap = db.listPaperAccounts(userId);
  let trades = [];
  let startBalance = PAPER_DEFAULTS.balance;

  if (sessionId) {
    const s = sessions.find((x) => x.id === sessionId);
    const rp = paperMap[`replay:${sessionId}`];
    if (s) startBalance = Number(s.balance) || 50000;
    trades = [...(Array.isArray(s?.trades) ? s.trades : []), ...(Array.isArray(rp?.trades) ? rp.trades : [])];
  } else {
    const sessionTrades = sessions.flatMap((s) => (Array.isArray(s.trades) ? s.trades : []));
    const accountTrades = Object.values(paperMap).flatMap((p) => (Array.isArray(p?.trades) ? p.trades : []));
    trades = [...sessionTrades, ...accountTrades];
    const baseSum = sessions.reduce((acc, s) => acc + (Number(s.balance) || 0), 0);
    if (baseSum > 0) startBalance = baseSum;
    else if (paperMap.live?.settings?.balance) startBalance = Number(paperMap.live.settings.balance) || PAPER_DEFAULTS.balance;
  }

  const metrics = computeMetrics(trades, { startBalance });
  const bySymbolMap = new Map();
  for (const t of metrics.trades) {
    const cur = bySymbolMap.get(t.symbol) || { symbol: t.symbol, trades: 0, wins: 0, losses: 0, netPnl: 0 };
    cur.trades += 1;
    if (t.pnl > 0) cur.wins += 1;
    else if (t.pnl < 0) cur.losses += 1;
    cur.netPnl += t.pnl;
    bySymbolMap.set(t.symbol, cur);
  }
  const bySymbol = [...bySymbolMap.values()].sort((a, b) => Math.abs(b.netPnl) - Math.abs(a.netPnl));

  return {
    metrics,
    bySymbol,
    sessionsCount: sessions.length,
    journalCount: db.listJournal(userId).length,
    executionsCount: db.listExecutions(userId, 500).length,
  };
}
