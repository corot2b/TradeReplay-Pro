// Continuous observation: a small, local, event-driven rules engine.
//
// It never runs inference per candle. It looks at coarse events — a trade closing, the replay
// clock moving, the chart context changing — and applies the trader's own rules (or clearly
// labelled default checks). A finding is written to the server with a dedupe key and a cooldown,
// so the same risk breach does not become a stream of alerts. The model is only asked to explain
// an alert when the trader opens it, or when observation is online and the finding is severe.

import { store as settings } from '../util.js';
import * as api from './client.js';

const STORE_KEY = 'aiObservation';
const DEFAULTS = {
  enabled: false,
  voice: true,
  notifications: false,
  maxRiskPct: 2,
  maxDailyLossR: 3,
  maxConsecutiveLosses: 3,
  revengeWindowMin: 15,
  cooldowns: {
    'risk.open': 10 * 60000,
    'stop.missing': 30 * 60000,
    'trade.oversized': 15 * 60000,
    'daily.loss': 60 * 60000,
    'loss.run': 30 * 60000,
    'trade.revenge': 15 * 60000,
    'chart.replay': 60 * 60000,
  },
};

export function loadObservationSettings() {
  const saved = settings.get(STORE_KEY, null);
  if (!saved || typeof saved !== 'object') return { ...DEFAULTS, cooldowns: { ...DEFAULTS.cooldowns } };
  return {
    ...DEFAULTS,
    ...saved,
    cooldowns: { ...DEFAULTS.cooldowns, ...(saved.cooldowns || {}) },
  };
}

export function saveObservationSettings(state) {
  settings.set(STORE_KEY, state);
}

export class ObservationEngine {
  constructor({ onAlert = () => {}, onState = () => {} } = {}) {
    this.settings = loadObservationSettings();
    this.onAlert = onAlert;
    this.onState = onState;
    this.startedAt = null;
    this.lastCheckAt = null;
    this.lastEventAt = null;
    this.lastAlertAt = null;
    this.events = 0;
    this.recent = [];
    this._cooldown = new Map();
    this._timer = null;
    this._lastKey = null;
    this._pending = Promise.resolve();
    // A saved "on" resumes watching on the next visit; the panel shows the activity dot.
    if (this.settings.enabled) this.start();
  }

  get active() { return !!this.settings.enabled; }

  setSettings(patch) {
    this.settings = { ...this.settings, ...patch, cooldowns: this.settings.cooldowns };
    saveObservationSettings(this.settings);
    if (patch.enabled === true) this.start();
    if (patch.enabled === false) this.stop();
    this.onState(this.state());
  }

  start() {
    if (!this.settings.enabled) return;
    this.startedAt = Date.now();
    if (!this._timer) this._timer = setInterval(() => this.onState(this.state()), 5000);
    this.onState(this.state());
  }

  stop() {
    this.startedAt = null;
    clearInterval(this._timer);
    this._timer = null;
    this.onState(this.state());
  }

  state() {
    return {
      active: this.active && !!this.startedAt,
      startedAt: this.startedAt,
      lastCheckAt: this.lastCheckAt,
      lastEventAt: this.lastEventAt,
      lastAlertAt: this.lastAlertAt,
      events: this.events,
      recent: this.recent.slice(0, 12),
      voice: !!this.settings.voice,
      notifications: !!this.settings.notifications,
    };
  }

  _touch(kind) {
    this.events++;
    this.lastEventAt = Date.now();
    this.recent.unshift({ kind, at: this.lastEventAt });
    this.recent = this.recent.slice(0, 20);
  }

  /**
   * Coarse chart check, called by the panel every few seconds while observing. Only reads the
   * snapshot passed in (open positions, balance, replay state); no per-candle inference.
   */
  checkChart(ctx, rules = {}) {
    if (!this.active) return [];
    this.lastCheckAt = Date.now();
    const out = [];
    if (!ctx || ctx.chartLoaded === false) return out;
    this._touch('chart');
    const maxRisk = Number(rules.maxRiskPct) > 0 ? Number(rules.maxRiskPct) : this.settings.maxRiskPct;
    const positions = ctx.tradeState?.openPositions || [];
    const balance = Number(ctx.tradeState?.balance) || 0;
    for (const p of positions) {
      if (p.risk != null && balance > 0) {
        const pct = (p.risk / balance) * 100;
        if (pct > maxRisk) {
          out.push(this._alert({
            kind: 'risk.open',
            dedupeKey: `risk.open:${p.symbol}:${p.openedAt ?? ''}`,
            severity: 'warning',
            title: `Open position risks ${pct.toFixed(2)}%`,
            detail: `${p.side} ${p.symbol} risk ${p.risk.toFixed(2)} vs the ${maxRisk}% limit.`,
            evidence: { symbol: p.symbol, risk: p.risk, balance, riskPct: pct },
          }));
        }
      }
      if (p.sl == null && p.risk == null) {
        out.push(this._alert({
          kind: 'stop.missing',
          dedupeKey: `stop.missing:${p.symbol}:${p.openedAt ?? ''}`,
          severity: 'notice',
          title: 'Open position without a stop',
          detail: `${p.side} ${p.symbol} has no recorded stop, so the risk is unknown.`,
          evidence: { symbol: p.symbol, side: p.side },
        }));
      }
    }
    return out;
  }

  /** Called once per closed trade (from the app's closed-trade event). */
  checkTrade(trade, ctx = null, rules = {}, previousTrade = null) {
    if (!this.active || !trade) return [];
    const out = [];
    this._touch('trade');
    const risk = Number(trade.risk);
    const pnl = Number(trade.pnl);
    const r = risk > 0 && Number.isFinite(pnl) ? pnl / risk : null;
    if (Number.isFinite(r) && r < -1.25) {
      out.push(this._alert({
        kind: 'trade.oversized',
        dedupeKey: `trade.oversized:${trade.id}`,
        severity: 'warning',
        title: `Loss beyond plan: ${r.toFixed(2)}R`,
        detail: `${trade.symbol} ${trade.side} closed at ${r.toFixed(2)}R (${money(pnl)}).`,
        evidence: { tradeId: trade.id, r, pnl, risk },
      }));
    }

    if (previousTrade && Number(previousTrade.pnl) < 0 && trade.entryTime && previousTrade.exitTime) {
      const gap = trade.entryTime - previousTrade.exitTime;
      if (gap >= 0 && gap <= this.settings.revengeWindowMin * 60000) {
        out.push(this._alert({
          kind: 'trade.revenge',
          dedupeKey: `trade.revenge:${trade.id}`,
          severity: 'notice',
          title: `Re-entry ${Math.round(gap / 60000)} min after a loss`,
          detail: `${trade.symbol} ${trade.side}. Watch for revenge sizing.`,
          evidence: { tradeId: trade.id, previousId: previousTrade.id, gapMs: gap },
        }));
      }
    }

    const sessionTrades = ctx?.sessionTrades;
    if (Array.isArray(sessionTrades) && sessionTrades.length) {
      const maxDaily = Number(rules.maxDailyLossR) > 0 ? Number(rules.maxDailyLossR) : this.settings.maxDailyLossR;
      const day = trade.exitTime ? new Date(trade.exitTime).toISOString().slice(0, 10) : null;
      if (day) {
        let dayR = 0;
        for (const t of sessionTrades) {
          if (!t.exitTime || new Date(t.exitTime).toISOString().slice(0, 10) !== day) continue;
          const rr = Number(t.risk) > 0 && Number.isFinite(Number(t.pnl)) ? Number(t.pnl) / Number(t.risk) : null;
          if (rr != null) dayR += rr;
        }
        if (dayR <= -maxDaily) {
          out.push(this._alert({
            kind: 'daily.loss',
            dedupeKey: `daily.loss:${day}`,
            severity: 'critical',
            title: `Daily loss limit reached (${dayR.toFixed(2)}R)`,
            detail: `The plan stops at -${maxDaily}R for the day. Consider closing the session.`,
            evidence: { day, dayR, maxDaily },
          }));
        }
      }
      let run = 0;
      const sorted = [...sessionTrades].sort((a, b) => (a.exitTime || 0) - (b.exitTime || 0));
      for (const t of sorted) {
        if (Number(t.pnl) < 0) run++; else if (Number(t.pnl) > 0) run = 0;
      }
      const limit = Number(rules.maxConsecutiveLosses) > 0 ? Number(rules.maxConsecutiveLosses) : this.settings.maxConsecutiveLosses;
      if (run >= limit) {
        out.push(this._alert({
          kind: 'loss.run',
          dedupeKey: `loss.run:${trade.id}`,
          severity: 'warning',
          title: `${run} losses in a row`,
          detail: `Your plan pauses at ${limit}. Review before the next entry.`,
          evidence: { run, limit, tradeId: trade.id },
        }));
      }
    }
    return out;
  }

  noteReplay(event, view) {
    if (!this.active || event !== 'start') return;
    this._touch('replay');
    this._alert({
      kind: 'chart.replay',
      dedupeKey: `chart.replay:${view?.state?.symbol || ''}:${view?.sessionStart ?? ''}`,
      severity: 'info',
      title: 'Replay started',
      detail: `${view?.ticker || 'Chart'} ${view?.tf?.label || ''}. Observation is watching for rule breaks.`,
      evidence: { symbol: view?.state?.symbol, tf: view?.tf?.id },
    });
  }

  _alert(a) {
    const last = this._cooldown.get(a.kind) || 0;
    const cd = this.settings.cooldowns[a.kind] ?? 0;
    const now = Date.now();
    if (now - last < cd) return null;
    this._cooldown.set(a.kind, now);
    this.lastAlertAt = now;
    this.recent.unshift({ kind: a.kind, at: now, title: a.title });
    this.recent = this.recent.slice(0, 20);
    // Persist asynchronously; the toast does not wait for the server.
    this._pending = this._pending
      .then(() => api.addObservation({ ...a, cooldownMs: cd }))
      .then((out) => {
        if (out?.deduped) return;
        const observation = { ...a, id: out?.id || null, createdAt: now };
        this.onAlert(observation, this.settings);
      })
      .catch(() => { /* offline: the local alert still reaches the panel */ });
    return a;
  }
}

function money(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return `${n < 0 ? '-' : ''}$${Math.abs(n).toFixed(2)}`;
}
