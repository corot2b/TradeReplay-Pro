// The Paper trading ledger + live/replay execution controller.
// Replaces the old ticket form & chart quick-trade buttons with OrderDrawer + on-chart SL/TP/P&L HUD.

import { PaperAccount, PAPER_DEFAULTS, ORDER_TYPES } from './paper.js';
import { OrderDrawer, contractSizeFor } from './order-drawer.js';
import { QuoteStream, displayTicker } from './datafeed.js';
import { $, esc, store, fixed, registerFlushHook } from './util.js';
import { t, locale } from './i18n.js';
import { getChartSettings } from './chart-settings.js';
import { askConfirm } from './confirm-dialog.js';
import { evaluatePropChallenge } from './prop-challenge.js';
import { backendTradingCall } from './backend-sync.js';
import { advanceReplayAccount } from './replay-execution.js';

const COLORS = { long: '#34D399', short: '#FB6B76', sl: '#FB6B76', tp: '#34D399', order: '#E3B264' };
const REFRESH_MS = 250;

export const money = (v, sign = false, dollar = false) => {
  if (v == null || !Number.isFinite(v)) return '—';
  const s = Math.abs(v).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const prefix = `${v < 0 ? '-' : sign && v > 0 ? '+' : ''}${dollar ? '$' : ''}`;
  return `${prefix}${s}`;
};
const pct = (v) => (v == null || !Number.isFinite(v) ? '—' : `${v < 0 ? '-' : v > 0 ? '+' : ''}${fixed(Math.abs(v), 2)}%`);
const cls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
export const fmtQty = (q) => (Number.isFinite(q) ? Math.abs(q).toLocaleString(locale, { maximumFractionDigits: 8, useGrouping: false }) : '—');
export const fmtPrice = (p, prec = null) => {
  if (p == null || !Number.isFinite(p)) return '—';
  const d = prec != null ? Math.min(8, Math.max(0, prec)) : (p >= 1000 ? 2 : p >= 1 ? 2 : p >= 0.01 ? 4 : 8);
  return p.toLocaleString(locale, { minimumFractionDigits: d, maximumFractionDigits: d });
};
const fmtSizeTag = (sym, qty) => {
  const cs = contractSizeFor(sym);
  if (cs > 1 && qty >= cs * 0.01) {
    const lots = qty / cs;
    return `${fmtQty(Number(lots.toFixed(2)))}L`;
  }
  return fmtQty(qty);
};
const fmtTime = (s) => (s == null ? '—' : new Date(s * 1000).toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }));
const REASON = {
  Market: t('trade.reason.market'), Limit: t('trade.reason.limit'), Stop: t('trade.reason.stop'), Close: t('trade.reason.close'),
  'Stop loss': t('trade.reason.sl'), 'Take profit': t('trade.reason.tp'),
};
const WHY = { 'Stop loss': t('trade.why.sl'), 'Take profit': t('trade.why.tp'), Limit: t('trade.why.limit'), Stop: t('trade.why.stop') };
const sideType = (base, side, type) => `${base}${side === 'buy' ? 'buy' : 'sell'}${type === 'stop' ? 'Stop' : type === 'market' ? 'Market' : 'Limit'}`;

/** Chart lines for one symbol of an account: position, SL, TP, working orders, and metadata for chart pills. */
export function paperLines(acct, symbol, prec = 2) {
  const lines = [];
  const p = acct.positions[symbol];
  if (p) {
    const long = p.qty > 0;
    const u = acct.unrealized(symbol);
    const at = (price) => (price - p.avg) * p.qty;
    const slMoney = p.sl != null ? at(p.sl) : null;
    lines.push({
      id: `pos:${symbol}`, kind: 'pos', sym: symbol, price: p.avg,
      color: long ? COLORS.long : COLORS.short, style: 'solid', drag: false,
      side: long ? 'buy' : 'sell', qty: Math.abs(p.qty), qtyText: fmtSizeTag(symbol, p.qty),
      pxText: fmtPrice(p.avg, prec), pnl: u, pnlText: money(u, true, true),
      pctText: acct.last[symbol] ? pct(((acct.last[symbol] - p.avg) / p.avg) * 100 * (long ? 1 : -1)) : '',
      hasSl: p.sl != null, hasTp: p.tp != null,
      title: t(long ? 'trade.line.long' : 'trade.line.short', { qty: fmtQty(p.qty), pnl: money(u, true, true) }),
    });
    if (p.sl != null) {
      lines.push({
        id: `sl:${symbol}`, kind: 'sl', sym: symbol, price: p.sl, avg: p.avg, signedQty: p.qty,
        color: COLORS.sl, style: 'dashed', drag: true,
        pxText: fmtPrice(p.sl, prec), pnl: slMoney, pnlText: money(slMoney, true, true),
        title: t('trade.line.sl', { pnl: money(slMoney, true, true) }),
      });
    }
    if (p.tp != null) {
      const tpMoney = at(p.tp);
      const rr = slMoney != null && slMoney < 0 && tpMoney > 0 ? `${fixed(tpMoney / -slMoney, 1)}R` : '';
      lines.push({
        id: `tp:${symbol}`, kind: 'tp', sym: symbol, price: p.tp, avg: p.avg, signedQty: p.qty,
        color: COLORS.tp, style: 'dashed', drag: true,
        pxText: fmtPrice(p.tp, prec), pnl: tpMoney, pnlText: money(tpMoney, true, true), rrText: rr,
        title: t('trade.line.tp', { pnl: money(tpMoney, true, true) }),
      });
    }
  }
  for (const o of acct.orders) {
    if (o.symbol !== symbol) continue;
    lines.push({
      id: `ord:${o.id}`, kind: 'ord', ordId: o.id, sym: symbol, price: o.price,
      side: o.side, type: o.type, qtyText: fmtSizeTag(symbol, o.qty), pxText: fmtPrice(o.price, prec),
      color: COLORS.order, style: 'dashed', drag: true,
      title: t(sideType('trade.line.', o.side, o.type), { qty: fmtQty(o.qty) }),
    });
  }
  return lines;
}

export function positionSummary(acct, symbol, prec = 2) {
  const p = acct.positions[symbol];
  if (!p) return null;
  const long = p.qty > 0;
  const u = acct.unrealized(symbol);
  const at = (price) => (price - p.avg) * p.qty;
  const last = acct.last[symbol];
  return {
    sym: symbol,
    side: long ? 'buy' : 'sell',
    qtyText: fmtSizeTag(symbol, p.qty),
    avg: p.avg,
    avgText: fmtPrice(p.avg, prec),
    pnl: u,
    pnlText: money(u, true, true),
    pctText: last ? pct(((last - p.avg) / p.avg) * 100 * (long ? 1 : -1)) : '',
    sl: p.sl,
    slText: p.sl != null ? fmtPrice(p.sl, prec) : null,
    slMoney: p.sl != null ? money(at(p.sl), true, true) : null,
    tp: p.tp,
    tpText: p.tp != null ? fmtPrice(p.tp, prec) : null,
    tpMoney: p.tp != null ? money(at(p.tp), true, true) : null,
    beMoved: Boolean(p.beMoved),
  };
}

export class TradingPanel {
  /** evaluate: false in pop-out windows (only the main window fills live paper orders). */
  constructor({ getView, getViews, toast, onPick, evaluate = true }) {
    this.getView = getView;
    this.getViews = getViews;
    this.toast = toast;
    this.onPick = onPick;
    this.evaluate = evaluate;
    this.el = $('#trading');
    this.content = $('#tr-content');
    this.live = new PaperAccount({}, store.get('paper', null));
    this.tab = 'positions';
    this.resetArmed = 0;
    this.lastRefresh = 0;
    this.refreshTimer = null;
    this.saveTimer = null;
    this.stream = evaluate ? new QuoteStream((full, q) => this.onQuote(full, q.price), { useCredits: true }) : null;
    this.streamed = new Set();
    this._syncQueues = new Map();

    const workspace = $('.workspace') || document.body;
    this.orderDrawer = new OrderDrawer({
      host: workspace,
      getView: () => this.view,
      getAccount: (v) => this.accountFor(v),
      getLeverage: () => this.accountFor(this.view).settings.leverage,
      roundPrice: (sym, px) => this.roundPrice(sym, px),
      formatPrice: (v, px) => fmtPrice(px, v?.effectivePrecision?.() ?? v?.meta?.precision),
      onPlace: (v, o) => this.place(v, o),
      onPreviewChange: () => this.refresh(true),
      toast: this.toast,
    });

    this.el.querySelector('.st-tabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-tr-tab]');
      if (!b) return;
      this.tab = b.dataset.trTab;
      this.render();
    });
    $('#tr-close').addEventListener('click', () => this.close());
    this.content.addEventListener('click', (e) => this.onTableClick(e));
    this.content.addEventListener('submit', (e) => { e.preventDefault(); this.saveSettings(); });
    this.content.addEventListener('keydown', (e) => { if (e.key !== 'Escape') e.stopPropagation(); });
    const handle = this.el.querySelector('.ed-resize');
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const move = (ev) => this.setHeight(window.innerHeight - ev.clientY - 28);
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.dispatchEvent(new Event('resize')); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
    this.setHeight(store.get('tradingHeight', 300), false);
    window.addEventListener('storage', (e) => {
      if (e.key !== 'tradereplay.paper') return;
      clearTimeout(this.saveTimer);
      this.live = new PaperAccount({}, store.get('paper', null));
      this.syncStream();
      this.refresh(true);
    });
    const flushAll = () => {
      this.save(true);
      this._saveReplayAccount(this.view);
    };
    window.addEventListener('beforeunload', flushAll);
    window.addEventListener('pagehide', flushAll);
    registerFlushHook(flushAll);
    this.syncStream();
  }

  get isOpen() { return !this.el.hidden; }

  open() {
    this.el.hidden = false;
    document.body.classList.add('trading-open');
    window.dispatchEvent(new Event('resize'));
    this.refresh(true);
  }

  close() {
    this.el.hidden = true;
    document.body.classList.remove('trading-open');
    window.dispatchEvent(new Event('resize'));
    this.refresh(true);
  }

  toggle() { if (this.isOpen) this.close(); else this.open(); }

  setHeight(h, save = true) {
    const height = Math.round(Math.max(220, Math.min(window.innerHeight * 0.8, h)));
    this.el.style.height = `${height}px`;
    if (save) store.set('tradingHeight', height);
  }

  /** The account trades on this chart go to: its replay's practice account, or the paper account. */
  accountFor(view) { return view?.replay && view.replayAccount ? view.replayAccount : this.live; }
  get view() { return this.getView(); }
  get account() { return this.accountFor(this.view); }

  priceOf(view) { return view?.feed ? view.lastBar?.close : undefined; }
  roundPrice(symbol, price) {
    const v = [this.view, ...this.getViews()].find((x) => x?.state.symbol === symbol && x.bars.length);
    const prec = v ? (v.effectivePrecision?.() ?? v.meta.precision ?? 2) : 2;
    const d = Math.min(10, Math.max(prec, 3 - Math.floor(Math.log10(Math.abs(price) || 1))));
    return Number(price.toFixed(d));
  }

  timeOf(view) {
    if (view?.replay) return Math.round(view.replay.clock ?? view.utcAt(view.lastBar.time));
    return Math.floor(Date.now() / 1000);
  }

  // --- prices ------------------------------------------------------------------

  onQuote(full, price) {
    if (!this.live.hasWork(full) && !this.live.last[full]) return;
    this.handleFills(this.live, this.live.tick(full, price, Math.floor(Date.now() / 1000)));
  }

  onChartUpdate(view) {
    if (!this.evaluate || view.replay || !view.feed || !view.lastBar) return;
    const sym = view.state.symbol;
    if (this.streamed.has(sym)) { if (view === this.view) this.refresh(); return; }
    const fills = this.live.tick(sym, view.lastBar.close, Math.floor(Date.now() / 1000));
    if (fills.length) this.handleFills(this.live, fills);
    else if (this.live.positions[sym] || view === this.view) this.refresh();
  }

  scopeFor(view) {
    if (!view?.replay) return 'live';
    return view.session?.id ? `replay:${view.session.id}` : null;
  }

  _saveReplayAccount(view = this.view) {
    if (!this.evaluate || !view?.replayAccount || !view?.session?.id) return;
    store.set(`replayPaper_${view.session.id}`, view.replayAccount.toJSON());
  }

  _enqueueSync(scope, task) {
    const prev = this._syncQueues.get(scope) || Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    this._syncQueues.set(scope, next);
    next.finally(() => {
      if (this._syncQueues.get(scope) === next) this._syncQueues.delete(scope);
    });
    return next;
  }

  _ownerViewFor(acct, fallback = null) {
    if (fallback?.replayAccount === acct) return fallback;
    if (acct === this.live) return null;
    const views = this.getViews?.() || [];
    return views.find((v) => v?.replayAccount === acct) || (this.view?.replayAccount === acct ? this.view : null);
  }

  _syncBackend(view, acct, action, body, snapBefore = null) {
    if (!this.evaluate || (acct !== this.live && acct !== this._ownerViewFor(acct, view)?.replayAccount)) return;
    const ownerView = this._ownerViewFor(acct, view);
    const scope = acct === this.live ? 'live' : this.scopeFor(ownerView);
    if (acct !== this.live && !scope?.startsWith('replay:')) return;
    const rollbackSnap = snapBefore || acct.toJSON();
    const closed = acct.trades.slice(rollbackSnap.trades.length);
    const revision = acct.syncRevision || 0;
    return this._enqueueSync(scope, async () => {
      try {
        // A rejection also invalidates dependent actions queued against the
        // optimistic account. Never reapply a stale snapshot after rollback.
        if ((acct.syncRevision || 0) !== revision) return;
        const res = await backendTradingCall(action, {
          scope,
          leverage: acct.settings.leverage,
          enforceMargin: acct.settings.enforceMargin,
          ...body,
        });
        if (!res || res.ok) {
          if (ownerView?.replayAccount === acct && this.scopeFor(ownerView) === scope) {
            for (const trade of closed) this.onClosedTrade?.(acct, trade, ownerView);
          }
          return res;
        }
        acct.syncRevision = revision + 1;
        // Server rejected (e.g. Prop drawdown breached): roll back local optimistic state.
        Object.assign(acct, new PaperAccount(rollbackSnap.settings, rollbackSnap));
        if (res.error) this.toast(res.error);
        if (acct === this.live) this.save(true);
        else if (ownerView?.replayAccount === acct && this.scopeFor(ownerView) === scope) this._saveReplayAccount(ownerView);
        else store.set(`replayPaper_${scope.slice(7)}`, acct.toJSON());
        this.refresh(true);
        return res;
      } catch {
        return null;
      }
    });
  }

  _syncPassiveFills(acct, ownerView, fills, closedTrades) {
    if (!this.evaluate || !fills.length) return;
    const scope = acct === this.live ? 'live' : this.scopeFor(ownerView);
    if (acct !== this.live && !scope?.startsWith('replay:')) return;
    const revision = acct.syncRevision || 0;
    const payload = {
      scope,
      fills,
      trades: closedTrades,
      account: acct.toJSON(),
      leverage: acct.settings.leverage,
      enforceMargin: acct.settings.enforceMargin,
    };
    return this._enqueueSync(scope, async () => {
      try {
        if ((acct.syncRevision || 0) !== revision) return;
        const res = await backendTradingCall('sync-fills', payload);
        if (res?.propStatus?.status === 'breached' && res.propStatus.reason) {
          this.toast(res.propStatus.reason);
        }
        return res;
      } catch {
        return null;
      }
    });
  }

  onReplay(view, event, payload) {
    const sym = view.state.symbol;
    if (event === 'start') {
      const sid = view.session?.id;
      const saved = sid ? store.get(`replayPaper_${sid}`, null) : null;
      const { balance, commission, slippage, leverage, enforceMargin } = this.live.settings;
      const baseBal = view.session?.balance ? Number(view.session.balance) : balance;
      // Keep the margin settings saved with this replay; only a new session takes session/live settings.
      const config = { balance: baseBal, commission, slippage };
      if (!saved) {
        config.leverage = view.session?.leverage != null ? Number(view.session.leverage) : leverage;
        config.enforceMargin = view.session?.enforceMargin != null ? Boolean(view.session.enforceMargin) : Boolean(enforceMargin);
      }
      view.replayAccount = new PaperAccount(config, saved);
      view.replayAccount.last[sym] = view.lastBar?.close;
      view.replayAccount.clock = view.replay.clock;
      if (!saved) this.toast(t('trade.toast.replayStart', { balance: money(baseBal, false, true) }));
    } else if (event === 'bar' && view.replayAccount) {
      const acct = view.replayAccount;
      const start = view.utcAt(payload.time);
      const end = start + view.tf.sec;
      const fills = advanceReplayAccount(view, acct, end);
      this.handleFills(acct, fills, { view });
    } else if (event === 'clock' && view.replayAccount && view.lastBar) {
      const acct = view.replayAccount;
      const px = view.lastBar.close;
      if (Number.isFinite(px) && payload > (acct.clock ?? 0)) {
        const fills = advanceReplayAccount(view, acct, payload);
        if (fills.length) this.handleFills(acct, fills, { view });
      } else if (Number.isFinite(px)) {
        if (Number.isFinite(payload) && payload < (acct.clock ?? Infinity)) {
          acct.clock = payload;
        }
        acct.last[sym] = px;
      }
    } else if (event === 'resume' && view.replayAccount) {
      view.replayAccount.last[sym] = view.lastBar?.close;
    } else if (event === 'stop') {
      const acct = view.replayAccount;
      this._saveReplayAccount(view);
      view.replayAccount = null;
      if (payload) this.toast(payload);
      else if (acct && (acct.trades.length || Object.keys(acct.positions).length)) {
        const s = acct.stats();
        const open = Object.keys(acct.positions).length;
        const result = acct.equity - acct.settings.balance;
        const vars = { n: s.trades, win: s.winRate?.toFixed(0), open, result: money(result, true, true) };
        this.toast(t(!open ? 'trade.toast.replayDone' : s.trades ? 'trade.toast.replayDoneOpen' : 'trade.toast.replayDoneOnlyOpen', vars));
      }
    } else if (event === 'end') {
      this.toast(t('trade.toast.replayEnd'));
    } else if (event === 'notice') {
      this.toast(payload);
    }
    this.refresh(true);
  }

  onViewChange() { this.refresh(true); }

  // --- orders ------------------------------------------------------------------

  place(view, o) {
    if (!view) return { ok: false };
    if (view.replayPick) { this.toast(t('trade.toast.pickStart')); return { ok: false }; }
    if (!view.lastBar || !view.feed) { this.toast(t('trade.toast.waitChart')); return { ok: false }; }
    const acct = this.accountFor(view);
    const challenge = view.replay && evaluatePropChallenge(acct, view.session);
    if (challenge?.status === 'breached') {
      this.toast(challenge.reason);
      return { ok: false, error: challenge.reason };
    }
    const snap = acct.toJSON();
    const at = { price: this.priceOf(view), time: this.timeOf(view) };
    const orderIn = { ...o, symbol: view.state.symbol };
    const res = acct.placeOrder(orderIn, at);
    if (!res.ok) { this.toast(res.error); return res; }
    if (!res.fills.length) {
      this.toast(t(sideType('trade.toast.placed.', o.side, o.type), { qty: fmtQty(o.qty), symbol: displayTicker(view.state.symbol), price: fmtPrice(res.order.price, view.meta?.precision) }));
      this.changed(acct, view);
    } else this.handleFills(acct, res.fills, { view, skipBackendSync: true });
    if (acct === this.accountFor(view)) {
      this._syncBackend(view, acct, 'order', { order: orderIn, atPrice: at.price, time: at.time }, snap);
    }
    return res;
  }

  onDragPreview(view, id, price) {
    const colon = id.indexOf(':');
    const [kind, key] = [id.slice(0, colon), id.slice(colon + 1)];
    if (kind === 'prev') {
      this.orderDrawer?.applyChartPreview(`prev-${key}`, price, true);
      const spec = view.paperLines.get(id)?.spec;
      if (spec) {
        const match = this.orderDrawer?.getPreviewLines(view).find((l) => l.id === id);
        if (match) spec.pnlText = match.pnlText;
        spec.pxText = fmtPrice(price, view.meta?.precision);
        view.updatePaperDragHud?.(id);
      }
      return;
    }
    const spec = view.paperLines.get(id)?.spec;
    if (!spec) return;
    if ((kind === 'sl' || kind === 'tp') && Number.isFinite(spec.avg) && Number.isFinite(spec.signedQty)) {
      const m = (price - spec.avg) * spec.signedQty;
      spec.pnlText = money(m, true, true);
      if (kind === 'tp') {
        const acct = this.accountFor(view);
        const p = acct.positions[key];
        const slM = p?.sl != null ? (p.sl - p.avg) * p.qty : null;
        spec.rrText = slM != null && slM < 0 && m > 0 ? `${fixed(m / -slM, 1)}R` : '';
      }
    }
    spec.pxText = fmtPrice(price, view.meta?.precision);
    view.updatePaperDragHud?.(id);
  }

  /** A paper line or pill was dragged to a new price: commit SL, TP, working order, or preview. */
  onDrag(view, id, price) {
    const colon = id.indexOf(':');
    const [kind, key] = [id.slice(0, colon), id.slice(colon + 1)];
    if (kind === 'prev') {
      this.orderDrawer?.applyChartPreview(`prev-${key}`, price, false);
      return;
    }
    const acct = this.accountFor(view);
    const snapBefore = acct.toJSON();
    let res;
    if (kind === 'sl' || kind === 'tp') {
      res = acct.setBracket(key, { [kind]: price });
      if (res?.ok) this._syncBackend(view, acct, 'bracket', { symbol: key, [kind]: price }, snapBefore);
    } else if (kind === 'ord') {
      const at = { price: this.priceOf(view), time: this.timeOf(view) };
      res = acct.modifyOrder(key, { price }, at);
      if (res?.ok) this._syncBackend(view, acct, 'modify', { id: key, changes: { price }, atPrice: at.price, time: at.time }, snapBefore);
    }
    if (res && !res.ok) this.toast(res.error);
    if (res?.fills?.length) this.handleFills(acct, res.fills, { view, skipBackendSync: true });
    else this.changed(acct, view);
  }

  /** Direct chart pill / tap actions (set-sl, set-tp, clear-sl, clear-tp, close, cancel). */
  async onAction(view, act) {
    if (!view || !act) return;
    const sym = view.state.symbol;
    const acct = this.accountFor(view);
    if (act.kind === 'set-sl' || act.kind === 'set-tp') {
      const key = act.kind.slice(4);
      const rounded = this.roundPrice(sym, act.price);
      const snapBefore = acct.toJSON();
      const r = acct.setBracket(sym, { [key]: rounded });
      if (!r.ok) { this.toast(r.error); return; }
      this._syncBackend(view, acct, 'bracket', { symbol: sym, [key]: rounded }, snapBefore);
      this.changed(acct, view);
      return;
    }
    if (act.kind === 'clear-sl' || act.kind === 'clear-tp') {
      const field = act.kind.slice(6);
      const snapBefore = acct.toJSON();
      acct.setBracket(sym, { [field]: null });
      this._syncBackend(view, acct, 'bracket', { symbol: sym, [field]: null }, snapBefore);
      this.changed(acct, view);
      return;
    }
    if (act.kind === 'clear-prev-sl' || act.kind === 'clear-prev-tp') {
      this.orderDrawer?.applyChartPreview(act.kind.slice(6), null);
      return;
    }
    if (act.kind === 'close') {
      if (getChartSettings().trading.confirmClose) {
        const ok = await askConfirm({
          title: t('trade.closePos'),
          message: `Close position on ${displayTicker(sym)}?`,
          confirmText: t('trade.closePos'),
          tone: 'danger',
        });
        if (!ok) return;
      }
      const snapBefore = acct.toJSON();
      const at = { price: this.priceOf(view), time: this.timeOf(view) };
      const r = acct.closePosition(sym, at);
      if (!r.ok) this.toast(r.error);
      else {
        this._syncBackend(view, acct, 'close', { symbol: sym, atPrice: at.price, time: at.time }, snapBefore);
        this.handleFills(acct, r.fills, { view, skipBackendSync: true });
      }
      return;
    }
    if (act.kind === 'cancel' && act.id) {
      const snapBefore = acct.toJSON();
      acct.cancelOrder(act.id);
      this._syncBackend(view, acct, 'cancel', { id: act.id }, snapBefore);
      this.changed(acct, view);
    }
  }

  handleFills(acct, fills, opts = {}) {
    const ownerView = this._ownerViewFor(acct, opts?.view || null);
    const closedTrades = [];
    for (const f of fills) {
      if (f.kind === 'breakeven') {
        this.toast(t('trade.toast.breakeven', { price: fmtPrice(f.price, (ownerView || this.view)?.meta?.precision) }));
        continue;
      }
      if (f.trade) {
        const trade = acct.trades.findLast((x) => x.id === f.trade);
        if (trade) {
          closedTrades.push(trade);
          if (!opts?.skipBackendSync || acct === this.live) this.onClosedTrade?.(acct, trade, ownerView);
        }
      }
      if (f.rejected) { this.toast(t('trade.toast.rejected', { qty: fmtQty(f.order.qty), symbol: displayTicker(f.symbol) })); continue; }
      const why = WHY[f.reason];
      const vars = { qty: fmtQty(f.qty), symbol: displayTicker(f.symbol), price: fmtPrice(f.price, (ownerView || this.view)?.meta?.precision), why };
      if (f.side === 'buy') this.toast(why ? t('trade.toast.boughtWhy', vars) : t('trade.toast.bought', vars));
      else this.toast(why ? t('trade.toast.soldWhy', vars) : t('trade.toast.sold', vars));
    }
    if (fills.length) {
      this.changed(acct, ownerView);
      if (!opts?.skipBackendSync) this._syncPassiveFills(acct, ownerView, fills, closedTrades);
    } else this.refresh();
  }

  changed(acct, view = null) {
    if (acct === this.live) { this.save(); this.syncStream(); }
    else {
      const ownerView = this._ownerViewFor(acct, view);
      if (ownerView) this._saveReplayAccount(ownerView);
    }
    this.refresh(true);
  }

  save(now = false) {
    if (!this.evaluate) return;
    clearTimeout(this.saveTimer);
    if (now) { store.set('paper', this.live.toJSON()); return; }
    this.saveTimer = setTimeout(() => store.set('paper', this.live.toJSON()), 300);
  }

  syncStream() {
    if (!this.stream) return;
    this.streamed = new Set([...Object.keys(this.live.positions), ...this.live.orders.map((o) => o.symbol)]);
    this.stream.setSymbols([...this.streamed]);
  }

  // --- drawing -----------------------------------------------------------------

  refresh(force = false) {
    if (!force) {
      if (this.refreshTimer) return;
      const wait = Math.max(0, REFRESH_MS - (performance.now() - this.lastRefresh));
      if (wait > 0) { this.refreshTimer = setTimeout(() => { this.refreshTimer = null; this.refresh(true); }, wait); return; }
    }
    clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    this.lastRefresh = performance.now();
    const active = this.view;
    for (const v of this.getViews()) {
      const acct = this.accountFor(v);
      const sym = v.state.symbol;
      const prec = v.effectivePrecision?.() ?? v.meta?.precision ?? 2;
      const lines = paperLines(acct, sym, prec);
      if (v === active && this.orderDrawer?.isOpen) {
        const prev = this.orderDrawer.getPreviewLines(v).map((p) => ({ ...p, pxText: fmtPrice(p.price, prec) }));
        lines.push(...prev);
      }
      if (!this.evaluate && acct === this.live) for (const l of lines) l.drag = false;
      v.setPaperLines(lines, positionSummary(acct, sym, prec));
      v.setPaperFills(acct.fills.filter((f) => f.symbol === sym).slice(-300));
    }
    this.orderDrawer?._syncDerived(!this.orderDrawer.isOpen || this.orderDrawer.state.type === 'market', false);
    if (this.isOpen) this.render();
  }

  render() {
    const acct = this.account;
    const view = this.view;
    const replay = !!view?.replay;
    const n = { positions: Object.keys(acct.positions).length, orders: acct.orders.length, history: acct.trades.length };
    this.el.querySelectorAll('[data-tr-tab]').forEach((b) => {
      b.classList.toggle('on', b.dataset.trTab === this.tab);
      const c = n[b.dataset.trTab];
      const badge = b.querySelector('span');
      if (badge) badge.textContent = c || '';
    });
    $('#tr-account').innerHTML = `${replay ? `<span class="tr-badge" title="${esc(t('trade.badge.replayTip'))}">${esc(t('trade.badge.replay'))}</span>` : ''}
      <span>${esc(t('trade.equity'))} <b>${money(acct.equity, false, true)}</b></span>
      <span>${esc(t('trade.openPnl'))} <b class="${cls(acct.openPnl)}">${money(acct.openPnl, true, true)}</b></span>
      <span>${esc(t('trade.realized'))} <b class="${cls(acct.realized)}">${money(acct.realized, true, true)}</b></span>`;
    const html = this.tab === 'orders' ? this.ordersHtml(acct)
      : this.tab === 'history' ? this.historyHtml(acct)
        : this.tab === 'account' ? this.accountHtml(acct, replay)
          : this.positionsHtml(acct);
    if (this.tab === 'account' && this.content.querySelector('form') && this.content.contains(document.activeElement)) return;
    if (html !== this.lastHtml) { this.content.innerHTML = html; this.lastHtml = html; }
  }

  positionsHtml(acct) {
    const rows = Object.entries(acct.positions).map(([sym, p]) => {
      const last = acct.last[sym];
      const u = acct.unrealized(sym);
      const long = p.qty > 0;
      const bracket = (k, v) => (v != null
        ? `${fmtPrice(v)} <button class="tr-x" data-tr="clear-${k}" data-sym="${esc(sym)}" title="${esc(t('common.remove'))}">×</button>`
        : `<button class="tr-add" data-tr="add-${k}" data-sym="${esc(sym)}" title="${esc(k === 'sl' ? t('trade.addSlTip') : t('trade.addTpTip'))}">${esc(k === 'sl' ? t('trade.addSl') : t('trade.addTp'))}</button>`);
      return `<tr>
        <td><button class="tr-sym" data-tr="open" data-sym="${esc(sym)}">${esc(displayTicker(sym))}</button></td>
        <td class="${long ? 'up' : 'down'}">${esc(long ? t('common.long') : t('common.short'))}</td>
        <td class="num">${fmtQty(p.qty)}</td>
        <td class="num">${fmtPrice(p.avg)}</td>
        <td class="num">${fmtPrice(last)}</td>
        <td class="num ${cls(u)}">${money(u, true, true)}</td>
        <td class="num ${cls(u)}">${pct(((last - p.avg) / p.avg) * 100 * Math.sign(p.qty))}</td>
        <td class="num">${bracket('sl', p.sl)}</td>
        <td class="num">${bracket('tp', p.tp)}</td>
        <td class="act"><button class="tb-btn" data-tr="close" data-sym="${esc(sym)}">${esc(t('trade.closePos'))}</button></td>
      </tr>`;
    }).join('');
    if (!rows) return `<div class="st-empty"><b>${esc(t('trade.empty.positions'))}</b><span>${t('trade.empty.positionsHelp')}</span><button type="button" class="btn-primary st-empty-cta" data-tr="new-order">${esc(t('trade.order.openBtn'))}</button></div>`;
    return `<table class="tr-table"><thead><tr><th>${esc(t('common.symbol'))}</th><th>${esc(t('trade.col.side'))}</th><th class="num">${esc(t('trade.col.qty'))}</th><th class="num">${esc(t('trade.col.avg'))}</th><th class="num">${esc(t('common.last'))}</th>
      <th class="num">${esc(t('trade.col.pnl'))}</th><th class="num">%</th><th class="num">${esc(t('trade.sl'))}</th><th class="num">${esc(t('trade.tp'))}</th><th class="act">
      <button class="tb-btn" data-tr="close-all">${esc(t('trade.closeAll'))}</button></th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  ordersHtml(acct) {
    const rows = acct.orders.map((o) => `<tr>
      <td><button class="tr-sym" data-tr="open" data-sym="${esc(o.symbol)}">${esc(displayTicker(o.symbol))}</button></td>
      <td class="${o.side === 'buy' ? 'up' : 'down'}">${esc(o.side === 'buy' ? t('common.buy') : t('common.sell'))}</td>
      <td>${esc(ORDER_TYPES[o.type])}</td>
      <td class="num">${fmtQty(o.qty)}</td>
      <td class="num">${fmtPrice(o.price)}</td>
      <td class="num">${fmtPrice(o.sl)}</td>
      <td class="num">${fmtPrice(o.tp)}</td>
      <td class="num">${fmtPrice(acct.last[o.symbol])}</td>
      <td class="act"><button class="tb-btn" data-tr="cancel" data-id="${esc(o.id)}">${esc(t('trade.cancelOrder'))}</button></td>
    </tr>`).join('');
    if (!rows) return `<div class="st-empty"><b>${esc(t('trade.empty.orders'))}</b><span>${t('trade.empty.ordersHelp')}</span><button type="button" class="btn-primary st-empty-cta" data-tr="new-order">${esc(t('trade.order.openBtn'))}</button></div>`;
    return `<table class="tr-table"><thead><tr><th>${esc(t('common.symbol'))}</th><th>${esc(t('trade.col.side'))}</th><th>${esc(t('trade.col.type'))}</th><th class="num">${esc(t('trade.col.qty'))}</th><th class="num">${esc(t('common.price'))}</th>
      <th class="num">${esc(t('trade.sl'))}</th><th class="num">${esc(t('trade.tp'))}</th><th class="num">${esc(t('common.last'))}</th><th class="act">
      <button class="tb-btn" data-tr="cancel-all">${esc(t('trade.cancelAll'))}</button></th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  historyHtml(acct) {
    const rows = [...acct.trades].reverse().slice(0, 300).map((x) => `<tr>
      <td>${fmtTime(x.exitTime)}</td>
      <td><button class="tr-sym" data-tr="open" data-sym="${esc(x.symbol)}">${esc(displayTicker(x.symbol))}</button></td>
      <td class="${x.side === 'long' ? 'up' : 'down'}">${esc(x.side === 'long' ? t('common.long') : t('common.short'))}</td>
      <td class="num">${fmtQty(x.qty)}</td>
      <td class="num">${fmtPrice(x.entry)}</td>
      <td class="num">${fmtPrice(x.exit)}</td>
      <td class="num ${cls(x.pnl)}">${money(x.pnl, true, true)}</td>
      <td class="num ${cls(x.pnl)}">${pct(x.pnlPct)}</td>
      <td>${esc(REASON[x.reason] || x.reason)}</td>
    </tr>`).join('');
    if (!rows) return `<div class="st-empty"><b>${esc(t('trade.empty.history'))}</b><span>${t('trade.empty.historyHelp')}</span></div>`;
    return `<table class="tr-table"><thead><tr><th>${esc(t('trade.col.closed'))}</th><th>${esc(t('common.symbol'))}</th><th>${esc(t('trade.col.side'))}</th><th class="num">${esc(t('trade.col.qty'))}</th><th class="num">${esc(t('trade.col.entry'))}</th>
      <th class="num">${esc(t('trade.col.exit'))}</th><th class="num">${esc(t('trade.col.pnl'))}</th><th class="num">%</th><th>${esc(t('trade.col.exitReason'))}</th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  accountHtml(acct, replay) {
    const s = acct.stats();
    const st = acct.settings;
    const cell = (label, value, c = '') => `<div class="tr-stat"><span>${esc(label)}</span><b class="${c}">${value}</b></div>`;
    const ret = ((acct.equity - st.balance) / st.balance) * 100;
    const stats = `<div class="tr-stats">
      ${cell(t('trade.startBalance'), money(st.balance, false, true))}
      ${cell(t('trade.equity'), money(acct.equity, false, true))}
      ${cell(t('trade.return'), pct(ret), cls(ret))}
      ${cell(t('trade.cash'), money(acct.cash, false, true))}
      ${cell(t('trade.openPnl'), money(acct.openPnl, true, true), cls(acct.openPnl))}
      ${cell(t('trade.closedTrades'), s.trades)}
      ${cell(t('trade.winRate'), s.winRate == null ? '—' : `${fixed(s.winRate, 1)}%`)}
      ${cell(t('trade.profitFactor'), s.profitFactor == null ? '—' : fixed(s.profitFactor, 2))}
      ${cell(t('trade.avgWinLoss'), `${money(s.avgWin, false, true)} / ${money(s.avgLoss, false, true)}`)}
    </div>`;
    // A replay's balance is fixed by the session and commission/slippage follow the live account,
    // but its leverage drives the buying-power check, so it must be adjustable per replay too.
    const armed = Date.now() - this.resetArmed < 3000;
    if (replay) return `${stats}<form class="tr-settings">
      <label class="tr-chk"><input name="enforceMargin" type="checkbox"${st.enforceMargin ? ' checked' : ''}><span>Enforce margin</span></label>
      <label><span>${esc(t('trade.leverage'))}</span><input name="leverage" type="number" min="1" max="500" step="any" value="${st.leverage}" title="${esc(t('trade.leverageTip'))}"></label>
      <button class="tb-btn" type="submit">${esc(t('trade.saveSettings'))}</button>
    </form>
    <p class="muted tr-note">${esc(t('trade.replayNote'))} · ${st.enforceMargin ? `margin limit active (${st.leverage}× equity)` : 'margin limit off (FX Replay default)'}.</p>`;
    return `${stats}<form class="tr-settings">
      <label><span>${esc(t('trade.startBalance'))}</span><input name="balance" type="number" min="1" step="any" value="${st.balance}"></label>
      <label><span>${esc(t('trade.commission'))}</span><input name="commission" type="number" min="0" max="5" step="any" value="${st.commission}" title="${esc(t('trade.commissionTip'))}"></label>
      <label><span>${esc(t('trade.slippage'))}</span><input name="slippage" type="number" min="0" max="5" step="any" value="${st.slippage}" title="${esc(t('trade.slippageTip'))}"></label>
      <label class="tr-chk"><input name="enforceMargin" type="checkbox"${st.enforceMargin ? ' checked' : ''}><span>Enforce margin</span></label>
      <label><span>${esc(t('trade.leverage'))}</span><input name="leverage" type="number" min="1" max="500" step="any" value="${st.leverage}" title="${esc(t('trade.leverageTip'))}"></label>
      <button class="tb-btn" type="submit">${esc(t('trade.saveSettings'))}</button>
      <button class="tb-btn tr-reset${armed ? ' armed' : ''}" type="button" data-tr="reset">${esc(armed ? t('trade.resetConfirm') : t('trade.reset'))}</button>
    </form>
    <p class="muted tr-note">${esc(t('trade.currencyNote'))}</p>`;
  }

  saveSettings() {
    const f = this.content.querySelector('.tr-settings');
    if (!f) return;
    const replay = !!this.view?.replay;
    if (replay) {
      const acct = this.view?.replayAccount;
      if (!acct || !f.elements.leverage) return;
      const x = Number(f.elements.leverage.value);
      acct.settings.leverage = Number.isFinite(x) ? Math.min(500, Math.max(1, x)) : PAPER_DEFAULTS.leverage;
      acct.settings.enforceMargin = Boolean(f.elements.enforceMargin?.checked);
      this.toast(t('trade.toast.settingsSaved'));
      document.activeElement?.blur();
      this.changed(acct);
      return;
    }
    const v = (k, min, max) => { const x = Number(f.elements[k].value); return Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : PAPER_DEFAULTS[k]; };
    const next = {
      balance: v('balance', 1, 1e12),
      commission: v('commission', 0, 5),
      slippage: v('slippage', 0, 5),
      leverage: v('leverage', 1, 500),
      enforceMargin: Boolean(f.elements.enforceMargin?.checked),
    };
    if (next.balance !== this.live.settings.balance) this.live.cash += next.balance - this.live.settings.balance;
    Object.assign(this.live.settings, next);
    this.toast(t('trade.toast.settingsSaved'));
    document.activeElement?.blur();
    this.changed(this.live);
  }

  onTableClick(e) {
    const b = e.target.closest('[data-tr]');
    if (!b) return;
    const view = this.view;
    const acct = this.account;
    const sym = b.dataset.sym;
    const act = b.dataset.tr;
    const at = (s) => ({ price: view?.state.symbol === s ? this.priceOf(view) : undefined, time: this.timeOf(view) });
    if (act === 'new-order') { this.orderDrawer?.open(); return; }
    if (act === 'open') { this.onPick(sym); return; }
    if (view?.replayPick && acct !== this.live) { this.toast(t('trade.toast.pickStart')); return; }
    if (act === 'close') {
      const snapBefore = acct.toJSON();
      const o = at(sym);
      const r = acct.closePosition(sym, o);
      if (!r.ok) this.toast(r.error);
      else {
        this._syncBackend(view, acct, 'close', { symbol: sym, atPrice: o.price, time: o.time }, snapBefore);
        this.handleFills(acct, r.fills, { view, skipBackendSync: true });
      }
      return;
    }
    if (act === 'close-all') {
      const syms = Object.keys(acct.positions);
      if (!syms.length) return;
      const snapBefore = acct.toJSON();
      const tNow = this.timeOf(view);
      const atPrices = {};
      for (const s of syms) {
        const px = view?.state.symbol === s ? this.priceOf(view) : acct.last[s];
        if (Number.isFinite(px)) atPrices[s] = px;
      }
      const fills = acct.closeAll({ atPrices, time: tNow });
      this._syncBackend(view, acct, 'close-all', { atPrices, time: tNow }, snapBefore);
      this.handleFills(acct, fills, { view, skipBackendSync: true });
      return;
    }
    if (act === 'cancel') {
      const snapBefore = acct.toJSON();
      acct.cancelOrder(b.dataset.id);
      this._syncBackend(view, acct, 'cancel', { id: b.dataset.id }, snapBefore);
      this.changed(acct, view);
      return;
    }
    if (act === 'cancel-all') {
      const snapBefore = acct.toJSON();
      acct.cancelAll();
      this._syncBackend(view, acct, 'cancel', { id: '*' }, snapBefore);
      this.changed(acct, view);
      return;
    }
    if (act === 'clear-sl' || act === 'clear-tp') {
      const k = act.slice(6);
      const snapBefore = acct.toJSON();
      acct.setBracket(sym, { [k]: null });
      this._syncBackend(view, acct, 'bracket', { symbol: sym, [k]: null }, snapBefore);
      this.changed(acct, view);
      return;
    }
    if (act === 'add-sl' || act === 'add-tp') {
      const p = acct.positions[sym];
      const last = acct.last[sym] ?? p.avg;
      const away = (act === 'add-sl') === (p.qty > 0) ? 0.99 : 1.01;
      const px = this.roundPrice(sym, last * away);
      const k = act.slice(4);
      const snapBefore = acct.toJSON();
      const r = acct.setBracket(sym, { [k]: px });
      if (!r.ok) this.toast(r.error);
      else this._syncBackend(view, acct, 'bracket', { symbol: sym, [k]: px }, snapBefore);
      this.changed(acct, view);
      return;
    }
    if (act === 'reset') {
      if (Date.now() - this.resetArmed < 3000) {
        this.resetArmed = 0;
        const snapBefore = this.live.toJSON();
        this.live.reset();
        this._syncBackend(view, this.live, 'reset', {}, snapBefore);
        this.toast(t('trade.toast.reset', { balance: money(this.live.settings.balance, false, true) }));
        this.changed(this.live, view);
      } else {
        this.resetArmed = Date.now();
        this.render();
        setTimeout(() => this.render(), 3100);
      }
    }
  }
}
