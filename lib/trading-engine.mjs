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

function isPlainObj(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function finiteOrNull(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function rawTradeId(trade, sessionId = null) {
  if (trade?.rawId !== undefined && trade?.rawId !== null && String(trade.rawId) !== '') {
    return String(trade.rawId);
  }
  const id = String(trade?.id ?? '');
  if (sessionId && id.startsWith(`${sessionId}:`)) {
    return id.slice(sessionId.length + 1);
  }
  return id;
}

function tradeFingerprint(t) {
  return [
    String(t?.symbol || '').toUpperCase(),
    String(t?.side || '').toLowerCase(),
    Number(t?.qty) || 0,
    Number(t?.entry) || 0,
    Number(t?.exit) || 0,
    Number(t?.exitTime) || 0,
    Number(t?.pnl) || 0,
  ].join('|');
}

function scopeTradeForSession(trade, sessionId) {
  const rawId = rawTradeId(trade, sessionId);
  return {
    ...trade,
    id: sessionId ? `${sessionId}:${rawId || tradeFingerprint(trade)}` : String(trade.id ?? rawId),
    ...(rawId ? { rawId } : {}),
    ...(sessionId ? { sessionId } : {}),
  };
}

function mergeSessionTradeList(existing = [], incoming = [], sessionId = null) {
  const out = [];
  const seenIds = new Set();
  const seenFp = new Set();
  const pushOne = (t) => {
    if (!isPlainObj(t) || !Number.isFinite(Number(t.pnl))) return false;
    const rawId = rawTradeId(t, sessionId);
    const idKey = rawId ? `${sessionId || ''}:${rawId}` : '';
    const fp = tradeFingerprint(t);
    if ((idKey && seenIds.has(idKey)) || seenFp.has(fp)) return false;
    if (idKey) seenIds.add(idKey);
    seenFp.add(fp);
    out.push(sessionId ? scopeTradeForSession(t, sessionId) : t);
    return true;
  };
  for (const t of Array.isArray(existing) ? existing : []) pushOne(t);
  let added = false;
  for (const t of Array.isArray(incoming) ? incoming : []) {
    if (pushOne(t)) added = true;
  }
  out.sort((a, b) => (Number(a.exitTime) || 0) - (Number(b.exitTime) || 0));
  return { trades: out, added };
}

function mapExecutions(acct, fills = [], order = null, scope = 'live') {
  const rows = [];
  const now = Date.now();
  for (const f of Array.isArray(fills) ? fills : []) {
    if (!isPlainObj(f) || f.rejected) continue;
    const sym = String(f.symbol || '').trim().slice(0, 64);
    const side = String(f.side || '').trim().slice(0, 16);
    if (!sym || !side) continue;
    const trade = f.trade ? acct.trades.findLast((x) => String(x.id) === String(f.trade)) : null;
    const stableId = f.id ? `exec:${scope}:${String(f.id).slice(0, 96)}` : `${now}-${Math.random().toString(36).slice(2, 10)}`;
    rows.push({
      id: stableId,
      orderId: f.orderId ?? order?.id ?? null,
      symbol: sym,
      side,
      type: String(f.kind || 'fill').slice(0, 32),
      qty: Number.isFinite(Number(f.qty)) ? Number(f.qty) : 0,
      price: finiteOrNull(f.price),
      sl: finiteOrNull(order?.sl ?? f.sl),
      tp: finiteOrNull(order?.tp ?? f.tp),
      beR: finiteOrNull(order?.beR ?? f.beR),
      reason: f.reason ? String(f.reason).slice(0, 160) : 'Fill',
      pnl: trade ? finiteOrNull(trade.pnl) : finiteOrNull(f.pnl),
      createdAt: finiteOrNull(f.time) || now,
    });
  }
  return rows;
}

function syncSessionTrades(db, userId, session, acct, fills = [], extraTrades = []) {
  if (!session) return;
  const fromFills = (Array.isArray(fills) ? fills : [])
    .map((f) => (f?.trade ? acct.trades.findLast((x) => String(x.id) === String(f.trade)) : null))
    .filter(Boolean);
  const incoming = [...fromFills, ...(Array.isArray(extraTrades) ? extraTrades : [])];
  if (!incoming.length) return;
  const { trades, added } = mergeSessionTradeList(session.trades, incoming, session.id);
  if (added) db.upsertSession(userId, { ...session, trades, updatedAt: Date.now() });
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
  if (!isPlainObj(input)) return { ok: false, error: 'Order payload must be an object.' };
  return db.withTx(() => {
    const { acct, session } = loadAccount(db, userId, scope);
    applyClientMarginSettings(acct, leverage, enforceMargin);
    const prop = evaluatePropChallenge(acct, session);
    if (prop?.status === 'breached') {
      return { ok: false, error: prop.reason || 'Prop account breached: trading disabled', propStatus: prop };
    }
    const res = acct.placeOrder(input, isPlainObj(at) ? at : {});
    if (!res.ok) return { ok: false, error: res.error, propStatus: prop };
    const state = acct.toJSON();
    db.savePaperAccount(userId, scope, state);
    db.recordExecutions(userId, scope, mapExecutions(acct, res.fills, res.order, scope));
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
  const sym = String(symbol || '').trim().slice(0, 64);
  if (!sym) return { ok: false, error: 'Symbol is required.' };
  return db.withTx(() => {
    const { acct, session } = loadAccount(db, userId, scope);
    const res = acct.closePosition(sym, isPlainObj(at) ? at : {});
    if (!res.ok) return res;
    const state = acct.toJSON();
    db.savePaperAccount(userId, scope, state);
    db.recordExecutions(userId, scope, mapExecutions(acct, res.fills, null, scope));
    syncSessionTrades(db, userId, session, acct, res.fills);
    return {
      ok: true,
      fills: res.fills,
      account: state,
      propStatus: evaluatePropChallenge(acct, session),
    };
  });
}

export function closeAllServerPositions(db, userId, scope, at = {}) {
  return db.withTx(() => {
    const { acct, session } = loadAccount(db, userId, scope);
    const atPrices = isPlainObj(at?.atPrices) ? at.atPrices : {};
    const time = finiteOrNull(at?.time) ?? undefined;
    const fallbackPrice = finiteOrNull(at?.price) ?? undefined;
    const symbols = Object.keys(acct.positions || {});
    if (!symbols.length) {
      return {
        ok: true,
        fills: [],
        account: acct.toJSON(),
        propStatus: evaluatePropChallenge(acct, session),
      };
    }
    const allFills = [];
    for (const sym of symbols) {
      const px = finiteOrNull(atPrices[sym]) ?? fallbackPrice;
      const res = acct.closePosition(sym, { price: px, time });
      if (res?.ok && Array.isArray(res.fills)) allFills.push(...res.fills);
    }
    const state = acct.toJSON();
    db.savePaperAccount(userId, scope, state);
    db.recordExecutions(userId, scope, mapExecutions(acct, allFills, null, scope));
    syncSessionTrades(db, userId, session, acct, allFills);
    return {
      ok: true,
      fills: allFills,
      account: state,
      propStatus: evaluatePropChallenge(acct, session),
    };
  });
}

export function syncServerFills(db, userId, scope, payload = {}) {
  if (!isPlainObj(payload)) return { ok: false, error: 'Invalid sync payload.' };
  return db.withTx(() => {
    const { acct: currentAcct, session } = loadAccount(db, userId, scope);
    let acct = currentAcct;
    if (isPlainObj(payload.account)) {
      const incoming = payload.account;
      const settings = isPlainObj(incoming.settings) ? incoming.settings : {};
      const next = new PaperAccount(settings, incoming);
      // Guard against stale snapshots wiping out trades already stored on the server.
      if (Array.isArray(currentAcct.trades) && currentAcct.trades.length) {
        const merged = mergeSessionTradeList(currentAcct.trades, next.trades, null).trades;
        next.trades = merged;
      }
      acct = next;
    }
    applyClientMarginSettings(acct, payload.leverage, payload.enforceMargin);
    const fills = Array.isArray(payload.fills) ? payload.fills.slice(0, 500) : [];
    const extraTrades = Array.isArray(payload.trades) ? payload.trades.slice(0, 500) : [];
    const state = acct.toJSON();
    db.savePaperAccount(userId, scope, state);
    if (fills.length) db.recordExecutions(userId, scope, mapExecutions(acct, fills, null, scope));
    syncSessionTrades(db, userId, session, acct, fills, extraTrades);
    return {
      ok: true,
      account: state,
      propStatus: evaluatePropChallenge(acct, session),
    };
  });
}

export function cancelServerOrder(db, userId, scope, id) {
  const orderId = String(id || '').trim();
  if (!orderId) return { ok: false, error: 'Order id is required.' };
  return db.withTx(() => {
    const { acct, session } = loadAccount(db, userId, scope);
    const ok = orderId === '*' ? (acct.cancelAll(), true) : acct.cancelOrder(orderId);
    if (!ok) return { ok: false, error: 'Order not found' };
    const state = acct.toJSON();
    db.savePaperAccount(userId, scope, state);
    return { ok: true, account: state, propStatus: evaluatePropChallenge(acct, session) };
  });
}

export function modifyServerOrder(db, userId, scope, id, changes = {}, at = {}, leverage = null, enforceMargin = null) {
  const orderId = String(id || '').trim();
  if (!orderId) return { ok: false, error: 'Order id is required.' };
  if (!isPlainObj(changes)) return { ok: false, error: 'Changes payload must be an object.' };
  return db.withTx(() => {
    const { acct, session } = loadAccount(db, userId, scope);
    applyClientMarginSettings(acct, leverage, enforceMargin);
    const res = acct.modifyOrder(orderId, changes, isPlainObj(at) ? at : {});
    if (!res.ok) return res;
    const state = acct.toJSON();
    db.savePaperAccount(userId, scope, state);
    db.recordExecutions(userId, scope, mapExecutions(acct, res.fills, res.order, scope));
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

export function setServerBracket(db, userId, scope, payload = {}) {
  if (!isPlainObj(payload)) return { ok: false, error: 'Bracket payload must be an object.' };
  const sym = String(payload.symbol || '').trim().slice(0, 64);
  if (!sym) return { ok: false, error: 'Symbol is required.' };
  return db.withTx(() => {
    const { acct, session } = loadAccount(db, userId, scope);
    const res = acct.setBracket(sym, { sl: payload.sl, tp: payload.tp, beR: payload.beR });
    if (!res.ok) return res;
    const state = acct.toJSON();
    db.savePaperAccount(userId, scope, state);
    return { ok: true, account: state, propStatus: evaluatePropChallenge(acct, session) };
  });
}

export function resetServerAccount(db, userId, scope, settings = {}) {
  const cleanSettings = isPlainObj(settings) ? settings : {};
  return db.withTx(() => {
    const { acct, session } = loadAccount(db, userId, scope);
    acct.reset(cleanSettings);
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
    trades = mergeSessionTradeList(s?.trades, rp?.trades, sessionId).trades;
  } else {
    const sessionIds = new Set(sessions.map((s) => String(s.id)));
    const combined = [];
    for (const s of sessions) {
      const rp = paperMap[`replay:${s.id}`];
      const merged = mergeSessionTradeList(s?.trades, rp?.trades, String(s.id)).trades;
      combined.push(...merged);
    }
    for (const [scope, p] of Object.entries(paperMap)) {
      if (!Array.isArray(p?.trades) || !p.trades.length) continue;
      if (scope.startsWith('replay:')) {
        const sid = scope.slice(7);
        if (sessionIds.has(sid)) continue;
        combined.push(...mergeSessionTradeList([], p.trades, sid).trades);
      } else {
        combined.push(...mergeSessionTradeList([], p.trades, scope).trades);
      }
    }
    trades = combined;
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
