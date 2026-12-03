// TradeReplay Pro — Backtesting Dashboard & Analytics Suite
import {
  equityAreaSvg, profitFactorRingSvg, donutSvg, radarSvg,
  bilateralBarSvg, drawdownBarSvg, divergingRowsSvg, multiLineSimSvg, SIM_PALETTE,
} from './fxr-charts.js';
import { computeMetrics } from './metrics.js';
import { chartModeNow, setChartMode } from './chart-mode.js';
import { displayTicker } from './datafeed.js';
import { notifySync, registerFlushHook } from './util.js';
import { getCurrentUser, logoutAccount } from './backend-sync.js';

const SESSIONS_KEY = 'tradereplay.sessions';
const STRATEGIES_KEY = 'tradereplay.strategies';
const JOURNAL_KEY = 'tradereplay.journal';
const ACCOUNTS_KEY = 'tradereplay.mt5Accounts';

const DEFAULT_SESSIONS = [
  {
    id: 'default-xau',
    name: 'GC CHART - NY Replay',
    symbol: 'YAHOO:GC=F',
    tf: '15m',
    balance: 50000,
    mode: 'backtest',
    strategy: 'Pre Asia liquidity',
    description: 'Testing liquidity sweeps & FVG continuation on 15m/5m.',
    createdAt: Date.now() - 86400000 * 3,
  },
  {
    id: 'default-eurusd',
    name: 'EUR/USD Prop Challenge',
    symbol: 'YAHOO:EURUSD=X',
    tf: '15m',
    balance: 100000,
    mode: 'prop',
    strategy: 'London Breakout',
    description: 'Phase 1 Prop Firm rules: 8% target, 5% max daily loss.',
    createdAt: Date.now() - 86400000 * 2,
  },
  {
    id: 'default-btc',
    name: 'BTC/USDT Swing Replay',
    symbol: 'BINANCE:BTCUSDT',
    tf: '1h',
    balance: 25000,
    mode: 'backtest',
    strategy: 'AVWAP + BOS',
    description: 'High timeframe anchored VWAP trend continuation.',
    createdAt: Date.now() - 3600000 * 6,
  },
];

const DEFAULT_STRATEGIES = [
  { id: 's1', name: 'Pre Asia Liquidity + FVG', rules: 'Sweep of Asia H/L -> 5m CHoCH -> FVG entry with 1:3 RR.' },
  { id: 's2', name: 'AVWAP + Market Structure', rules: 'Anchor VWAP on key swing -> Enter retest on volume spike.' },
];

const loadList = (k, fb) => {
  try {
    const raw = localStorage.getItem(k);
    if (!raw) return [...fb];
    const p = JSON.parse(raw);
    return Array.isArray(p) ? p : [...fb];
  } catch { return [...fb]; }
};
const saveList = (k, list) => {
  if (globalThis.__trLoggingOut) return;
  try {
    localStorage.setItem(k, JSON.stringify(list));
    notifySync(k, list);
  } catch {}
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => {
  const v = Number(n) || 0;
  return `${v < 0 ? '-' : ''}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const ICO = {
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.66 0-1.25.4-1.51 1z"/>',
  theme: '<circle cx="12" cy="12" r="9"/><path d="M12 3v18a9 9 0 0 0 0-18z" fill="currentColor" stroke="none"/>',
  fullscreen: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none"/>',
  arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  chevLeft: '<path d="M15 6l-6 6 6 6"/>',
  chevRight: '<path d="M9 6l6 6-6 6"/>',
  dashboard: '<rect x="3" y="3" width="8" height="8" rx="1.8"/><rect x="13" y="3" width="8" height="8" rx="1.8"/><rect x="3" y="13" width="8" height="8" rx="1.8"/><rect x="13" y="13" width="8" height="8" rx="1.8"/>',
  live: '<circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/><path d="M16.24 7.76a6 6 0 0 1 0 8.48M7.76 16.24a6 6 0 0 1 0-8.48M19.07 4.93a10 10 0 0 1 0 14.14M4.93 19.07a10 10 0 0 1 0-14.14"/>',
  sessions: '<path d="M12 3L3 8l9 5 9-5-9-5z"/><path d="M3 13l9 5 9-5"/><path d="M3 18l9 5 9-5"/>',
  trades: '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>',
  analytics: '<path d="M4 19V5M4 19h16M8 15l4-5 3 3 5-6"/>',
  performance: '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
  drawdown: '<path d="M3 7l6 6 4-4 8 8"/><path d="M15 17h6v-6"/>',
  simulation: '<path d="M2 12h4l2.5-6 5 12 2.5-6H22"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trophy: '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6M18 9h1.5a2.5 2.5 0 0 0 0-5H18M4 22h16M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20 7 22M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20 17 22M18 2H6v7a6 6 0 0 0 12 0V2z"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
};
const svgIcon = (name, size = 15) => `<svg class="fxr-ico" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICO[name] || ''}</svg>`;

export class BacktestDashboard {
  constructor({ paper, onLaunchSession, onOpenChart, apiUrl, onPickSymbol, getTf, getView }) {
    this.paper = paper;
    this.onLaunchSession = onLaunchSession;
    this.onOpenChart = onOpenChart;
    this.apiUrl = apiUrl;
    this.onPickSymbol = onPickSymbol;
    this.getTf = getTf;
    this.getView = getView;
    this.mode = chartModeNow();
    this.mt5 = null;
    this.mt5Poll = null;
    this.accounts = loadList(ACCOUNTS_KEY, []);
    this.activeAccountId = localStorage.getItem('tradereplay.mt5Active') || this.accounts[0]?.id || null;
    this.rail = 'testing';
    this.subtab = 'dashboard'; // dashboard | sessions | trades | analytics
    this.analyticsTab = 'performance'; // performance | drawdown | simulation
    this.sessions = loadList(SESSIONS_KEY, DEFAULT_SESSIONS);
    this.sessions.sort((a,b) => b.createdAt - a.createdAt);
    document.addEventListener('visibilitychange', () => this.checkpoint());
    window.addEventListener('pagehide', () => this.checkpoint());
    window.addEventListener('beforeunload', () => this.checkpoint());
    registerFlushHook(() => this.checkpoint());
    setInterval(() => this.checkpoint(), 15000);
    this.activeSessionId = this.sessions[0]?.id || null;
    this.strategies = loadList(STRATEGIES_KEY, DEFAULT_STRATEGIES);
    this.journal = loadList(JOURNAL_KEY, []);
    this.calDate = new Date();
    this.mcPaths = null;
    this.mcParams = null;
    this.slScenarios = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60];
    this.slHidden = new Set();
    this.slFocus = null;
    this.rrScenarios = [1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0];
    this.rrHidden = new Set();
    this.rrFocus = null;

    this.el = this._buildRoot();
    document.body.appendChild(this.el);
    this.modal = this._buildModal();
    document.body.appendChild(this.modal);
    this.accountModal = this._buildAccountModal();
    document.body.appendChild(this.accountModal);
    this._tooltip = this._buildTooltip();
    document.body.appendChild(this._tooltip);
    this.render();
    // The overlay is visible from the start (the app opens on the dashboard), so begin live sync here too.
    if (this.mode === 'live') this.startMt5Poll();
    // The chart's Backtest | Live switch is the same choice as this dashboard's mode.
    this.onChartMode = (e) => {
      const mode = e.detail?.mode;
      if (mode === this.mode || (mode !== 'live' && mode !== 'backtest')) return;
      this.mode = mode;
      this.rail = 'testing';
      this.subtab = 'dashboard';
      this.analyticsTab = 'performance';
      this.render();
      if (mode === 'live') this.startMt5Poll(); else this.stopMt5Poll();
    };
    document.addEventListener('tradereplay:chartmode', this.onChartMode);
  }

  _buildRoot() {
    const el = document.createElement('section');
    el.id = 'dashboard-overlay';
    el.className = 'dash-overlay';
    el.setAttribute('aria-label', 'TradeReplay Pro Backtesting Platform');
    const user = getCurrentUser();
    const avatarTxt = esc((user?.displayName || user?.username || 'T').slice(0, 1).toUpperCase());
    const userHead = user
      ? `<div class="fxr-profile-user"><b>${esc(user.displayName || user.username)}</b><small>@${esc(user.username)}</small></div>`
      : '';
    const logoutBtn = user
      ? `<button type="button" class="fxr-logout-btn" data-fxr-act="logout">Log out</button>`
      : '';
    el.innerHTML = `
      <header class="fxr-topbar">
        <div class="fxr-top-left">
          <details class="fxr-profile">
            <summary class="fxr-avatar" aria-label="Profile: choose Backtesting or Live Analysis" title="Account & mode">${avatarTxt}</summary>
            <nav aria-label="Account mode">
              ${userHead}
              <button data-acct-mode="backtest" ${this.mode === 'backtest' ? 'aria-current="true"' : ''}>Backtesting</button>
              <button data-acct-mode="live" ${this.mode === 'live' ? 'aria-current="true"' : ''}>Live Trade</button>
              ${logoutBtn}
            </nav>
          </details>
          <div class="fxr-brand-lockup">
            <img src="favicon.png" alt="" class="brand-logo" width="22" height="22">
            <span>TradeReplay<span class="brand-pro">PRO</span></span>
          </div>
        </div>
        <div class="fxr-top-right">
          <button class="fxr-icon-btn" data-rail="settings" aria-label="Settings" title="Settings">${svgIcon('settings', 16)}</button>
          <button class="fxr-icon-btn" data-fxr-act="theme" aria-label="Toggle theme" title="Toggle Theme">${svgIcon('theme', 16)}</button>
          <button class="fxr-icon-btn" data-fxr-act="fullscreen" aria-label="Fullscreen" title="Fullscreen">${svgIcon('fullscreen', 16)}</button>
          <button class="fxr-pill-blue" data-fxr-act="chart"><span>Go to chart</span>${svgIcon('play', 12)}</button>
        </div>
      </header>
      <main class="fxr-main" id="fxr-main"></main>
    `;

    el.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      const card = e.target.closest('.fxr-card, .fxr-hero-opt, .fxr-live-connection');
      if (!card) return;
      const r = card.getBoundingClientRect();
      card.style.setProperty('--gx', `${Math.round(e.clientX - r.left)}px`);
      card.style.setProperty('--gy', `${Math.round(e.clientY - r.top)}px`);
    });

    const profile = el.querySelector('.fxr-profile');
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && profile.open) {
        profile.open = false;
        profile.querySelector('summary').focus();
        e.stopPropagation();
      }
    });
    el.addEventListener('click', (e) => {
      if (!profile.contains(e.target)) profile.open = false;
      // Scoped to the profile menu: <body data-mode> belongs to the app's data source.
      const modePick = e.target.closest('[data-acct-mode]');
      if (modePick && profile.contains(modePick)) {
        this.mode = modePick.dataset.acctMode;
        this.rail = 'testing';
        this.subtab = 'dashboard';
        this.analyticsTab = 'performance';
        setChartMode(this.mode); // the chart workspace follows the same Backtesting / Live Trade choice
        if (profile.open) { profile.open = false; profile.querySelector('summary').focus(); }
        this.render();
        this.animatePage();
        if (this.mode === 'live') this.startMt5Poll(); else this.stopMt5Poll();
        return;
      }
      const railBtn = e.target.closest('[data-rail]');
      if (railBtn) {
        const r = railBtn.dataset.rail;
        this.rail = r;
        el.querySelector('[data-rail][aria-current]')?.removeAttribute('aria-current');
        railBtn.setAttribute('aria-current', 'page');
        this.render();
        this.animatePage();
        return;
      }
      const tab = e.target.closest('[data-subtab], [data-seg]');
      if (tab) {
        if (tab.classList.contains('on')) return;
        const group = tab.parentElement;
        const from = group.querySelector('.on').getBoundingClientRect();
        const scroll = group.scrollLeft;
        const attr = tab.hasAttribute('data-seg') ? 'data-seg' : 'data-subtab';
        this[attr === 'data-seg' ? 'analyticsTab' : 'subtab'] = tab.getAttribute(attr);
        this.render();
        const selected = el.querySelector(`[${attr}].on`);
        selected.parentElement.scrollLeft = scroll;
        selected.focus({ preventScroll: true });
        const main = el.querySelector('#fxr-main');
        main.scrollTop = 0;
        if (matchMedia('(prefers-reduced-motion: no-preference)').matches) {
          const to = selected.getBoundingClientRect();
          selected.style.setProperty('--glass-x', `${from.left - to.left}px`);
          selected.style.setProperty('--glass-scale', from.width / to.width);
          selected.classList.add('fxr-glide');
          this.animatePage();
          selected.addEventListener('animationend', () => selected.classList.remove('fxr-glide'), { once: true });
        }
        return;
      }

      const act = e.target.closest('[data-fxr-act]')?.dataset.fxrAct;
      if (act === 'logout') { logoutAccount(); return; }
      if (act === 'chart') {
        // Backtesting: the chart belongs to the selected session, so its closed trades count there.
        if (this.mode === 'backtest' && !this.running) {
          this.running = this.sessions.find((x) => x.id === this.activeSessionId) || this.sessions[0] || null;
          if (this.running) this.checkpoint();
        }
        this.hide(); this._animateChartReturn(); this.onOpenChart?.(); return;
      }
      if (act === 'add-account') { this.openAccountModal(); return; }
      const syncAccount = e.target.closest('[data-account-sync]')?.dataset.accountSync;
      if (syncAccount) {
        this.openAccountModal(this.accounts.find((a) => a.id === syncAccount) || null);
        return;
      }
      const dropAccount = e.target.closest('[data-remove-account]')?.dataset.removeAccount;
      if (dropAccount) { this._removeAccount(dropAccount); return; }
      if (act === 'new-backtest') { this.openModal('backtest'); return; }
      if (act === 'new-prop') { this.openModal('prop'); return; }
      if (act === 'theme') { document.getElementById('theme-btn')?.click(); return; }
      if (act === 'fullscreen') { document.getElementById('fullscreen-btn')?.click(); return; }
      if (act === 'cal-prev') { this.calDate = new Date(this.calDate.getFullYear(), this.calDate.getMonth() - 1, 1); this.render(); return; }
      if (act === 'cal-next') { this.calDate = new Date(this.calDate.getFullYear(), this.calDate.getMonth() + 1, 1); this.render(); return; }

      const launch = e.target.closest('[data-launch]')?.dataset.launch;
      const step = e.target.closest('[data-session-step]');
      if (step) {
        const index = this.sessions.findIndex(s => s.id === this.activeSessionId);
        this.activeSessionId = this.sessions[(index + Number(step.dataset.sessionStep) + this.sessions.length) % this.sessions.length].id;
        this.render();
        el.querySelector(`[data-session-step="${step.dataset.sessionStep}"]`)?.focus();
        return;
      }
      if (launch) {
        const s = this.sessions.find((x) => x.id === launch);
        if (s) { this.activeSessionId = s.id; this.hide(); this._animateChartReturn(); this.onLaunchSession?.(s); this.running = s; this.checkpoint(); }
        return;
      }
      const delSess = e.target.closest('[data-del-session]')?.dataset.delSession;
      if (delSess) {
        this.sessions = this.sessions.filter((x) => x.id !== delSess);
        saveList(SESSIONS_KEY, this.sessions);
        if (this.activeSessionId === delSess) this.activeSessionId = this.sessions[0]?.id || null;
        this.render();
        return;
      }
      const delStrat = e.target.closest('[data-del-strat]')?.dataset.delStrat;
      if (delStrat) { this.strategies = this.strategies.filter((x) => x.id !== delStrat); saveList(STRATEGIES_KEY, this.strategies); this.render(); return; }
      const delNote = e.target.closest('[data-del-note]')?.dataset.delNote;
      if (delNote) { this.journal = this.journal.filter((x) => x.id !== delNote); saveList(JOURNAL_KEY, this.journal); this.render(); }
    });

    el.addEventListener('change', (e) => {
      if (e.target.id === 'fxr-session-select') {
        this.activeSessionId = e.target.value;
        this.render();
      }
    });

    return el;
  }

  _buildModal() {
    const m = document.createElement('div');
    m.className = 'dash-modal-backdrop';
    m.hidden = true;
    m.innerHTML = `
      <form class="dash-modal session-modal" id="fxr-session-form" novalidate>
        <h2 id="fxr-modal-title">Create Backtesting Session</h2>
        <input type="hidden" name="mode" value="backtest">
        <label class="dash-field">Session name
          <input name="name" required maxlength="80" placeholder="Name your session" autocomplete="off">
          <small class="dash-field-hint" data-hint="name" hidden>This field is required.</small>
        </label>

        <div class="dash-field">
          <span>Account balance</span>
          <div class="fxr-balance-presets" role="group" aria-label="Account balance">
            <button type="button" data-balance="10000">$10K</button>
            <button type="button" data-balance="50000">$50K</button>
            <button type="button" data-balance="100000">$100K</button>
            <button type="button" data-balance="250000">$250K</button>
            <button type="button" data-balance="custom">Custom</button>
          </div>
          <input name="balance" type="number" min="100" step="100" value="50000" required aria-label="Account balance">
        </div>

        <div class="dash-field-row">
          <label class="dash-field">Strategy
            <select name="strategy" required></select>
          </label>
          <label class="dash-field">New strategy (optional)
            <input name="strategyNew" maxlength="60" placeholder="Or type a new one" autocomplete="off">
          </label>
        </div>

        <div class="dash-field">
          <span>Asset / Pair</span>
          <button type="button" class="fxr-asset-pick" id="fxr-asset-pick">
            <span class="fxr-asset-name" id="fxr-asset-name">Gold (GC=F)</span>
            <span class="fxr-asset-change">Search</span>
          </button>
          <input name="symbol" type="hidden" value="YAHOO:GC=F">
        </div>
        <input name="tf" type="hidden" value="15m">

        <fieldset class="fxr-session-period">
          <legend>Session period</legend>
          <div class="fxr-period-mode" role="radiogroup" aria-label="Session end">
            <label><input type="radio" name="endMode" value="automatic" checked> Automatic</label>
            <label><input type="radio" name="endMode" value="custom"> Custom</label>
          </div>
          <div class="dash-field-row">
            <label class="dash-field">Initial date<input name="startDate" type="datetime-local" required autocomplete="off"></label>
            <label class="dash-field">End date<input name="endDate" type="datetime-local" autocomplete="off"></label>
          </div>
          <p class="fxr-period-note"></p>
        </fieldset>

        <label class="dash-field">Description
          <input name="description" maxlength="200" placeholder="Optional session rules or notes" autocomplete="off">
        </label>

        <p class="fxr-form-error" role="alert" hidden></p>
        <div class="fxr-form-actions">
          <button type="button" class="fxr-pill-dark" id="fxr-modal-cancel">Cancel</button>
          <button type="submit" class="fxr-pill-blue" id="fxr-session-create" hidden disabled>Create session</button>
        </div>
      </form>
    `;
    const form = m.querySelector('#fxr-session-form');
    m.addEventListener('click', (e) => { if (e.target === m) m.hidden = true; });
    m.querySelector('#fxr-modal-cancel').addEventListener('click', () => { m.hidden = true; });
    form.querySelector('#fxr-asset-pick').addEventListener('click', () => this.onPickSymbol?.());
    form.addEventListener('input', () => this.updateSessionForm());
    form.addEventListener('change', () => this.updateSessionForm());
    form.querySelectorAll('[data-balance]').forEach((b) => b.addEventListener('click', () => {
      const value = b.dataset.balance;
      const input = form.elements.balance;
      if (value === 'custom') { input.focus(); input.select(); }
      else { input.value = value; }
      this.updateSessionForm();
    }));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!this.updateSessionForm()) return;
      const fd = new FormData(form);
      const strategy = String(fd.get('strategyNew') || '').trim() || String(fd.get('strategy') || '').trim();
      const endMode = String(fd.get('endMode') || 'automatic');
      const s = {
        id: `sess-${Date.now()}`,
        name: String(fd.get('name')).trim(),
        symbol: String(fd.get('symbol')).trim().toUpperCase(),
        tf: String(fd.get('tf') || ''),
        balance: Math.max(100, Number(fd.get('balance')) || 50000),
        mode: String(fd.get('mode') || 'backtest'),
        strategy,
        description: String(fd.get('description')).trim(),
        startDate: String(fd.get('startDate') || ''),
        endDate: endMode === 'custom' ? String(fd.get('endDate') || '') : '',
        endMode,
        createdAt: Date.now(),
      };
      this.sessions.unshift(s);
      this.activeSessionId = s.id;
      saveList(SESSIONS_KEY, this.sessions);
      m.hidden = true;
      // Create and start in one step: the replay opens at the initial date the user chose.
      this.running = s;
      this.hide();
      this.onLaunchSession?.(s);
      this.checkpoint();
    });
    return m;
  }

  /** The Create session button only appears when every required field is valid. */
  updateSessionForm() {
    const form = this.modal.querySelector('#fxr-session-form');
    if (!form) return false;
    const start = form.elements.startDate;
    const end = form.elements.endDate;
    const custom = form.elements.endMode.value === 'custom';
    end.disabled = !custom;
    end.required = custom;
    if (custom) {
      end.min = start.value || end.min;
      if (start.value && end.value && end.value < start.value) end.setCustomValidity('The end date must be on or after the initial date.');
      else end.setCustomValidity('');
    } else {
      end.setCustomValidity('');
    }
    form.elements.name.setCustomValidity(form.elements.name.value.trim() ? '' : 'This field is required.');
    form.elements.symbol.setCustomValidity(form.elements.symbol.value.trim() ? '' : 'Choose an asset or pair.');
    const hasStrategy = !!(form.elements.strategy.value || form.elements.strategyNew.value.trim());
    form.elements.strategy.setCustomValidity(hasStrategy ? '' : 'Select or create a strategy.');
    // The dates are read-only text fields (js/picker.js), so their required state is
    // checked here: a read-only control is skipped by the browser's own validation.
    const datesOk = !!start.value && (!custom || (!!end.value && end.value >= start.value));
    const valid = form.checkValidity() && datesOk;
    const create = form.querySelector('#fxr-session-create');
    create.hidden = !valid;
    create.disabled = !valid;
    form.querySelector('[data-hint="name"]').hidden = !!form.elements.name.value.trim();
    form.querySelector('.fxr-form-error').hidden = valid;
    if (!valid) form.querySelector('.fxr-form-error').textContent = 'Fill in every field to create the session.';
    form.querySelector('.fxr-period-note').textContent = custom
      ? 'The replay starts at the initial date and stops at the end date you choose.'
      : `Automatic: the session keeps extending as you replay. Earliest ${form.elements.startDate.min.slice(0, 10)}, latest ${form.elements.startDate.max.slice(0, 10)}.`;
    // Highlight the preset that matches the amount.
    const value = Number(form.elements.balance.value);
    for (const b of form.querySelectorAll('[data-balance]')) {
      const v = b.dataset.balance;
      b.classList.toggle('on', v === 'custom' ? !['10000', '50000', '100000', '250000'].includes(String(value)) : Number(v) === value);
    }
    return valid;
  }

  /** The asset picked in the global symbol search lands in the session form. */
  setSessionSymbol(full) {
    const f = this.modal.querySelector('#fxr-session-form');
    if (!f || !full) return;
    f.elements.symbol.value = full;
    f.querySelector('#fxr-asset-name').textContent = displayTicker(full);
    this.updateSessionForm();
  }

  _buildAccountModal() {
    const m = document.createElement('div');
    m.className = 'dash-modal-backdrop';
    m.hidden = true;
    m.innerHTML = `
      <form class="dash-modal" id="fxr-account-form">
        <h2>Add account</h2>
        <p class="fxr-form-note">Read-only analysis. The investor password is used once to log in, then deleted from this computer; only the account stays registered.</p>
        <label class="dash-field">Platform
          <select name="platform" required>
            <option value="">Select a Platform</option>
            <option value="MT5">MetaTrader 5</option>
            <option value="MT4">MetaTrader 4</option>
          </select>
        </label>
        <div class="dash-field-row">
          <label class="dash-field">Server<input name="server" required maxlength="128" placeholder="ICMarkets-Live" autocomplete="off"></label>
          <label class="dash-field">Login<input name="login" required maxlength="40" inputmode="numeric" pattern="[0-9]{1,40}" placeholder="12345678" autocomplete="off"></label>
        </div>
        <div class="dash-field-row">
          <label class="dash-field">Investor Password<input name="password" type="password" required maxlength="128" autocomplete="off"></label>
          <label class="dash-field">Start date<input name="startDate" type="date"></label>
        </div>
        <p class="fxr-form-error" role="alert" hidden></p>
        <p class="fxr-form-status" aria-live="polite" hidden></p>
        <div class="fxr-form-actions">
          <button type="button" class="fxr-pill-dark" data-acct-cancel>Cancel</button>
          <button type="submit" class="fxr-pill-blue">Sync broker</button>
        </div>
      </form>
    `;
    m.addEventListener('click', (e) => { if (e.target === m) m.hidden = true; });
    m.querySelector('[data-acct-cancel]').addEventListener('click', () => { clearTimeout(this._syncPoll); m.hidden = true; });
    m.querySelector('#fxr-account-form').addEventListener('submit', (e) => this._saveAccount(e));
    return m;
  }

  openAccountModal(account = null) {
    const form = this.accountModal.querySelector('#fxr-account-form');
    clearTimeout(this._syncPoll);
    form.reset();
    form.querySelector('.fxr-form-error').hidden = true;
    form.querySelector('.fxr-form-status').hidden = true;
    const submit = form.querySelector('[type="submit"]');
    submit.disabled = false;
    submit.textContent = 'Sync broker';
    if (account) {
      form.elements.platform.value = account.platform || 'MT5';
      form.elements.server.value = account.server || '';
      form.elements.login.value = account.login || '';
      form.elements.startDate.value = account.startDate || '';
    }
    this.accountModal.hidden = false;
    form.elements[account ? 'password' : 'platform'].focus();
  }

  async _saveAccount(e) {
    e.preventDefault();
    const form = e.target;
    const fd = new FormData(form);
    const err = form.querySelector('.fxr-form-error');
    const status = form.querySelector('.fxr-form-status');
    const submit = form.querySelector('[type="submit"]');
    const rec = {
      id: `acct-${Date.now()}`,
      platform: String(fd.get('platform')),
      server: String(fd.get('server')).trim(),
      login: String(fd.get('login')).trim(),
      startDate: String(fd.get('startDate') || ''),
      addedAt: Date.now(),
    };
    this.accounts.unshift(rec);
    this.activeAccountId = rec.id;
    localStorage.setItem('tradereplay.mt5Active', rec.id);
    notifySync('tradereplay.mt5Active', rec.id);
    saveList(ACCOUNTS_KEY, this.accounts);
    submit.disabled = true;
    err.hidden = true;
    try {
      const r = await fetch(this.apiUrl('api/mt5/account'), {
        method: 'POST',
        headers: { 'X-TradeReplay': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...rec, password: String(fd.get('password')) }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || `HTTP ${r.status}`);
    } catch (e2) {
      // Static page: keep the details here, but the connector needs the local server.
      err.hidden = false;
      err.textContent = `Account saved on this device, but live sync needs TradeReplay Pro's local server and a connector: ${e2.message}`;
      submit.disabled = false;
      this.render();
      return;
    }
    this._waitForSync(form, rec, status, err, submit);
  }

  // The dialog stays open and reports the real outcome, so a failed
  // broker login is visible instead of looking like a successful sync.
  _waitForSync(form, rec, status, err, submit) {
    clearTimeout(this._syncPoll);
    const started = Date.now();
    submit.textContent = 'Syncing…';
    status.hidden = false;
    status.textContent = 'Waiting for the read-only connector on this computer…';
    const tick = async () => {
      if (this.accountModal.hidden) { submit.disabled = false; submit.textContent = 'Sync broker'; return; }
      let st = null;
      try {
        const r = await fetch(this.apiUrl('api/mt5/status'), { headers: { 'X-TradeReplay': '1' }, cache: 'no-store' });
        if (r.ok) { st = await r.json(); this.mt5 = st; }
      } catch { /* server restarting */ }
      if (st?.connected && String(st.account?.login || '') === rec.login) {
        this.accountModal.hidden = true;
        submit.disabled = false;
        submit.textContent = 'Sync broker';
        status.hidden = true;
        this.render();
        this.startMt5Poll();
        return;
      }
      if (st?.lastError && Date.now() - (st.connectorAt || 0) < 12000) {
        err.hidden = false;
        err.textContent = st.lastError;
        status.hidden = true;
        submit.disabled = false;
        submit.textContent = 'Sync broker';
        this.render();
        return;
      }
      const secs = Math.round((Date.now() - started) / 1000);
      if (secs >= 100) {
        status.textContent = 'No connector reached TradeReplay Pro yet. It must run on this PC: Python 3 is needed once (python.org/downloads), then press Sync broker again.';
        submit.disabled = false;
        submit.textContent = 'Sync broker';
        return;
      }
      status.textContent = st?.notice || `Waiting for the read-only connector… ${secs}s`;
      this._syncPoll = setTimeout(tick, 1500);
    };
    tick();
  }

  async _removeAccount(id) {
    this.accounts = this.accounts.filter((a) => a.id !== id);
    saveList(ACCOUNTS_KEY, this.accounts);
    if (id === this.activeAccountId) {
      this.activeAccountId = this.accounts[0]?.id || null;
      if (this.activeAccountId) {
        localStorage.setItem('tradereplay.mt5Active', this.activeAccountId);
        notifySync('tradereplay.mt5Active', this.activeAccountId);
      } else {
        localStorage.removeItem('tradereplay.mt5Active');
        notifySync('tradereplay.mt5Active', null);
      }
      try { await fetch(this.apiUrl('api/mt5/account'), { method: 'DELETE', headers: { 'X-TradeReplay': '1' } }); } catch { /* static page */ }
    }
    this.render();
  }

  openModal(mode = 'backtest') {
    const f = this.modal.querySelector('#fxr-session-form');
    f.reset();
    f.elements.mode.value = mode;
    f.elements.balance.value = mode === 'prop' ? '100000' : '50000';
    f.elements.symbol.value = 'YAHOO:GC=F';
    f.querySelector('#fxr-asset-name').textContent = displayTicker('YAHOO:GC=F');
    // The session keeps the chart's timeframe; there is no timeframe field to fill in.
    f.elements.tf.value = this.getTf?.() || '15m';
    // Strategies: the built-ins plus anything the user created.
    const sel = f.elements.strategy;
    sel.replaceChildren(new Option('Select a strategy or create a new one', ''));
    for (const s of this.strategies) sel.append(new Option(s.name, s.name));
    // A sensible period: the last year up to today. Both ends stay editable.
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const from = new Date(now);
    from.setFullYear(from.getFullYear() - 1);
    f.elements.startDate.min = '2006-03-21T00:00';
    f.elements.startDate.max = `${ymd(now)}T23:59`;
    f.elements.endDate.max = f.elements.startDate.max;
    f.elements.startDate.value = `${ymd(from)}T00:00`;
    f.elements.endDate.value = `${ymd(now)}T23:59`;
    this.modal.querySelector('#fxr-modal-title').textContent = mode === 'prop' ? 'New Prop Firm Challenge Session' : 'New Backtesting Session';
    this.updateSessionForm();
    this.modal.hidden = false;
    requestAnimationFrame(() => f.elements.name.focus());
  }

  /** A closed trade from the chart/replay account joins the session it was opened from. */
  recordTrade(trade) {
    if (this.mode !== 'backtest') return;
    const s = this.running;
    const pnl = Number(trade?.pnl);
    if (!s || !Number.isFinite(pnl)) return;
    (s.trades ??= []).push({
      id: trade.id ?? `t${Date.now()}`,
      symbol: trade.symbol,
      side: trade.side,
      qty: trade.qty,
      entry: trade.entry,
      exit: trade.exit,
      pnl,
      entryTime: trade.entryTime,
      exitTime: trade.exitTime,
      risk: trade.risk ?? null,
      maeR: trade.maeR ?? null,
      mfeR: trade.mfeR ?? null,
      reason: trade.reason,
    });
    s.updatedAt = Date.now();
    saveList(SESSIONS_KEY, this.sessions);
  }

  checkpoint() {
    if (globalThis.__trLoggingOut) return;
    const s = this.running;
    if (!s) return;
    const now = performance.now();
    if (this.since != null) {
      const ms = Math.round(now - this.since);
      s.chartMs = (s.chartMs || 0) + ms;
      const month = new Date().toISOString().slice(0,7);
      (s.months ??= {})[month] = (s.months[month] || 0) + ms;
    }
    this.since = document.hidden ? null : now;
    // Where the replay stopped (candle, clock, price) and its step, so opening the
    // session again continues from the very same second.
    const view = this.getView?.();
    if (view?.replay && view.session?.id === s.id) {
      s.cursor = view.replayCursor();
      s.replayStep = view.replay?.step || s.replayStep;
      s.updatedAt = Date.now();
    }
    saveList(SESSIONS_KEY, this.sessions);
  }

  show() {
    this.checkpoint(); this.running = null; this.since = null;
    this.mode = chartModeNow(); // the chart's switch may have changed it while this was hidden
    this.render(); this.el.hidden = false;
    if (this.mode === 'live') this.startMt5Poll();
  }
  hide() { this.el.hidden = true; if (this.mode !== 'live') this.stopMt5Poll(); }

  startMt5Poll() {
    this.stopMt5Poll();
    if (!this.apiUrl || this.mode !== 'live') return;
    const poll = async () => {
      if (this.mode !== 'live') return;
      const before = this._mt5Key();
      try {
        const r = await fetch(this.apiUrl('api/mt5/status'), { headers:{ 'X-TradeReplay':'1' }, cache:'no-store' });
        if (r.ok) this.mt5 = await r.json();
      } catch { this.mt5 = null; }
      // The chart may be the only thing on screen (the dashboard is hidden): keep it fed either way.
      document.dispatchEvent(new CustomEvent('tradereplay:mt5', { detail: this.mt5 }));
      if (!this.el.hidden && this.mode === 'live') {
        // Only a structural change re-renders; tick noise would replace the DOM (and clicks) every 3s.
        if (before !== this._mt5Key()) {
          const scrollTop = this.el.querySelector('#fxr-main')?.scrollTop || 0;
          this.render();
          this.el.querySelector('#fxr-main').scrollTop = scrollTop;
        } else {
          this._patchLive();
        }
      }
      if (this.mode === 'live') this.mt5Poll = setTimeout(poll, 3000);
    };
    poll();
  }

  // Snapshot parts that need a new render. Floating prices/profit are excluded (see _patchLive).
  _mt5Key() {
    const s = this.mt5;
    if (!s) return 'none';
    const a = s.account || {};
    return JSON.stringify([s.connected, s.lastError || '', a.login, a.server, a.currency, a.balance,
      (s.positions || []).map((p) => [p.symbol, p.side, p.volume]),
      (s.deals || []).map((d) => [d.ticket, d.pnl, d.exitTime])]);
  }

  // A reported failure stops being shown once the connector goes quiet (it exited, or MT5 was closed).
  _mt5Error() {
    const e = this.mt5?.lastError;
    return e && Date.now() - (this.mt5.connectorAt || 0) < 30000 ? e : '';
  }

  _mtMoney(value) {
    const code = this.mt5?.account?.currency || '';
    try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: code || 'USD' }).format(Number(value) || 0); }
    catch { return `${money(value)} ${esc(code)}`.trim(); }
  }

  // Live numbers that move with every tick, updated in place instead of replacing the view.
  _patchLive() {
    const root = this.el.querySelector('#fxr-main');
    if (!root) return;
    const live = this.mt5?.connected;
    const acct = this.mt5?.account || {};
    const positions = this.mt5?.positions || [];
    const openPnl = positions.reduce((n, p) => n + (Number(p.profit) || 0), 0);
    const set = (name, text, color) => {
      const node = root.querySelector(`[data-live="${name}"]`);
      if (!node) return;
      node.textContent = text;
      if (color) node.style.color = color;
    };
    set('updated', live ? `Account ${acct.login} · ${acct.server} · Updated ${new Date(this.mt5.updatedAt).toLocaleTimeString()}` : 'Press + Add account and Sync broker: the read-only connector starts on this computer and sends the account here.');
    if (!live) return;
    set('balance', this._mtMoney(acct.balance));
    set('equity', this._mtMoney(acct.equity));
    set('openpnl', this._mtMoney(openPnl), openPnl >= 0 ? 'var(--up)' : 'var(--down)');
    set('positions', String(positions.length));
    set('margin', this._mtMoney(acct.margin));
    set('freemargin', this._mtMoney(acct.freeMargin));
    for (const cell of root.querySelectorAll('[data-live-pos]')) {
      const [symbol, side] = cell.dataset.livePos.split('|');
      const p = positions.find((x) => x.symbol === symbol && x.side === side);
      if (!p) continue;
      cell.textContent = this._mtMoney(p.profit);
      cell.style.color = p.profit >= 0 ? 'var(--up)' : 'var(--down)';
      const price = root.querySelector(`[data-live-price="${CSS.escape(cell.dataset.livePos)}"]`);
      if (price) price.textContent = String(p.price ?? '—');
    }
  }

  stopMt5Poll() { clearTimeout(this.mt5Poll); this.mt5Poll = null; }

  _animateChartReturn() {
    const charts = document.querySelector('#charts');
    if (!charts || !matchMedia('(prefers-reduced-motion: no-preference)').matches) return;
    charts.classList.remove('tr-view-enter');
    void charts.offsetWidth;
    charts.classList.add('tr-view-enter');
    charts.addEventListener('animationend', (event) => {
      if (event.target === charts && event.animationName === 'tr-workspace-enter') charts.classList.remove('tr-view-enter');
    }, { once:true });
  }

  // Replay the existing page-enter treatment for every dashboard view, not only tab clicks.
  animatePage() {
    const main = this.el.querySelector('#fxr-main');
    if (!main || !matchMedia('(prefers-reduced-motion: no-preference)').matches) return;
    main.classList.remove('fxr-page-enter');
    void main.offsetWidth;
    main.classList.add('fxr-page-enter');
    main.addEventListener('animationend', (event) => {
      if (event.target === main && event.animationName === 'fxr-page-enter') main.classList.remove('fxr-page-enter');
    }, { once:true });
  }

  _sessionOverview() {
    const s = this.sessions.find(x => x.id === this.activeSessionId) || this.sessions[0];
    const duration = seconds => {
      const n = Math.floor(seconds);
      if (n < 60) return `${n}s`;
      if (n < 3600) return `${Math.floor(n / 60)}m`;
      return `${Math.floor(n / 3600)}h ${Math.floor(n % 3600 / 60)}m`;
    };
    const sm = this._computeMetrics(s);
    const days = Object.keys(s.days || {}).length;
    const stat = (label, value, note, tone = '') => `<section class="fxr-card fxr-stat ${tone}"><h3 class="fxr-stat-lbl">${label}</h3><strong>${value}</strong><small class="fxr-muted">${note}</small></section>`;
    const plot = (title, data, format, color, max = Math.max(1,...data.map(([,v]) => v))) => `<section class="fxr-card fxr-plot"><div class="fxr-card-head"><h3 class="fxr-card-title">${title}</h3><span class="fxr-muted">${data.length ? `${data.length} buckets` : 'Waiting for data'}</span></div>${data.length ? `<div class="${title === 'Trades by symbol' ? '' : 'fxr-columns'}">${data.map(([label,v]) => `<div class="fxr-plot-row" style="--fill:${100*v/max}%;--ink:${color}"><span>${esc(label)}</span><i></i><b>${format(v)}</b></div>`).join('')}</div>` : `<div class="fxr-empty-plot">${svgIcon('analytics', 18)}<span>${title === 'Time invested' ? 'Open the chart to start tracking time.' : 'Close a trade to see results here.'}</span></div>`}</section>`;
    const arrow = (n, label) => `<button class="fxr-pill-dark fxr-session-arrow" data-session-step="${n}" aria-label="${label} session" ${this.sessions.length < 2 ? 'disabled' : ''}>${svgIcon(n < 0 ? 'chevLeft' : 'chevRight', 16)}</button>`;
    const pnlTone = sm.pnl > 0 ? 'is-up' : sm.pnl < 0 ? 'is-down' : '';
    return `${this._subnavHtml()}
      <div class="fxr-session-heading"><h2>Recent sessions</h2><div class="fxr-btn-row"><button class="fxr-pill-dark" data-fxr-act="new-prop">${svgIcon('trophy', 14)}<span>New prop session</span></button><button class="fxr-pill-blue" data-fxr-act="new-backtest">${svgIcon('plus', 14)}<span>New session</span></button></div></div>
      <section class="fxr-card fxr-session-card">
        <div class="fxr-session-card-top">
          <div class="fxr-session-badges">
            <span class="fxr-mode-pill ${s.mode === 'prop' ? 'prop' : ''}">${s.mode === 'prop' ? 'Prop firm' : 'Backtesting'}</span>
            <span class="fxr-session-count">${this.sessions.indexOf(s) + 1} / ${this.sessions.length}</span>
          </div>
          <div class="fxr-session-nav">${arrow(-1, 'Previous')}${arrow(1, 'Next')}</div>
        </div>
        <div class="fxr-session-body" aria-live="polite">
          <div>
            <h2>${esc(s.name)}</h2>
            <div class="fxr-session-meta">
              <span class="fxr-meta-chip mono">${esc(displayTicker(s.symbol))}</span>
              <span class="fxr-meta-chip mono">${esc(s.tf)}</span>
              <span class="fxr-meta-chip mono">${money(s.balance)}</span>
              ${s.strategy ? `<span class="fxr-meta-chip">${esc(s.strategy)}</span>` : ''}
            </div>
            ${s.description ? `<p class="fxr-session-desc">${esc(s.description)}</p>` : ''}
            <p class="fxr-muted fxr-session-date">Created ${new Date(s.createdAt).toLocaleDateString()}</p>
          </div>
          <button class="fxr-pill-blue fxr-launch-btn" data-launch="${esc(s.id)}"><span>Open chart</span>${svgIcon('arrowRight', 15)}</button>
        </div>
      </section>
      <div class="fxr-session-heading"><h2>Performance</h2><small class="fxr-muted">Selected session · Lifetime · Net ${money(sm.pnl)}</small></div>
      <div class="fxr-session-stats">${stat('Time invested',duration((s.chartMs || 0)/1000),'Time on chart')}${stat('Historical time replayed',duration(s.replaySeconds || 0),`${days} distinct UTC ${days === 1 ? 'day' : 'days'} backtested`)}${stat('Trades taken',sm.trades.length,'Closed trades')}${stat('Overall win rate',sm.winRate == null ? '—' : `${sm.winRate.toFixed(1)}%`,`${sm.winCount} winning · ${sm.lossCount} losing · ${sm.beCount} breakeven`)}${stat('Net P&L',money(sm.pnl),`${sm.pct >= 0 ? '+' : ''}${sm.pct.toFixed(2)}% of starting balance`, `fxr-stat-featured ${pnlTone}`)}</div>
      ${plot('Time invested',Object.entries(s.months || {}).sort(),v => duration(v/1000),'var(--accent)')}
      ${sm.byMonth.length ? plot('Win rate',sm.byMonth.map((r) => [r.label, r.pct ?? 0]),v => `${Math.round(v)}%`,'var(--up)',100) : ''}
      ${plot('Trades by symbol',sm.bySymbol.map((r) => [r.label, r.total]),String,'var(--accent)')}`;
  }

  _sessionPerformance(s, m) {
    const sm = m || this._computeMetrics(s);
    return {
      dayRows: sm.byWeekday,
      dateRows: sm.byDate,
      monthRows: sm.byMonth,
      best: sm.bestDay,
      worst: sm.worstDay,
      bestWeekday: sm.bestWeekday,
      worstWeekday: sm.worstWeekday,
    };
  }

  /** The active session's closed trades, or the live MT5 deals, run through metrics.js. */
  _computeMetrics(session = null) {
    const s = session || this.sessions.find((x) => x.id === this.activeSessionId) || this.sessions[0] || null;
    const mt5Live = this.mode === 'live' && this.mt5?.connected && Date.now() - this.mt5.updatedAt < 15000;
    const raw = mt5Live ? (this.mt5?.deals || []) : (s?.trades || []);
    const closedPnl = raw.reduce((sum, trade) => sum + (Number(trade.pnl) || 0), 0);
    const accountBalance = Number(this.mt5?.account?.balance) || 0;
    // Live: balance before the imported closed deals. Backtest: the session's starting balance.
    const startBal = mt5Live
      ? Math.max(0, accountBalance - closedPnl)
      : this.mode === 'live' ? 0 : Number(s?.balance) || 0;
    const m = computeMetrics(raw, { startBalance: startBal });
    m.session = s;
    m.mt5Live = mt5Live;
    if (mt5Live) m.balance = accountBalance; // settled account balance, not start + closed P&L
    return m;
  }

  _subnavHtml() {
    const live = this.mode === 'live';
    const items = [
      ['dashboard', live ? 'live' : 'dashboard', live ? 'Overview' : 'Dashboard'],
      ['sessions', 'sessions', 'Sessions'],
      ['trades', 'trades', 'Trades'],
      ['analytics', 'analytics', 'Analytics'],
    ];
    return `
      <div class="fxr-page-head">
        <h1 class="fxr-page-title">${live ? 'Live Trade' : 'Testing'}</h1>
        ${live ? '<span class="fxr-mode-pill">Read-only analysis</span>' : ''}
      </div>
      <nav class="fxr-subnav">
        ${items.map(([id, ico, lbl]) => `<button class="fxr-subnav-btn ${this.subtab === id ? 'on' : ''}" data-subtab="${id}">${svgIcon(ico, 14)}<span>${lbl}</span></button>`).join('')}
      </nav>
    `;
  }

  render() {
    const main = this.el.querySelector('#fxr-main');
    const m = this._computeMetrics();
    // The chart's Backtest | Live switch can move this dashboard, so keep its profile menu in step.
    for (const b of this.el.querySelectorAll('[data-acct-mode]')) {
      if (b.dataset.acctMode === this.mode) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    }

    if (this.mode === 'live' && this.rail === 'testing' && this.subtab === 'dashboard') {
      const liveFresh = this.mt5?.connected && Date.now() - this.mt5.updatedAt < 15000;
      const acct = this.mt5?.account;
      const apiReady = !!this.mt5?.token && !!this.mt5?.pushUrl;
      const livePerf = this._sessionPerformance(null, m);
      const liveDays = livePerf.dateRows.slice(-14);
      const liveBest = livePerf.best ? `${livePerf.best.label} ${this._mtMoney(livePerf.best.pnl)}` : '—';
      const liveWorst = livePerf.worst ? `${livePerf.worst.label} ${this._mtMoney(livePerf.worst.pnl)}` : '—';
      const mtMoney = (value) => this._mtMoney(value);
      main.innerHTML = `
        ${this._subnavHtml()}
        <div class="fxr-live-connection ${liveFresh ? 'connected' : ''}">
          <span class="fxr-live-dot" aria-hidden="true"></span>
          <div><strong>${liveFresh ? 'MT5 Connected · Read-only' : 'MT5 Not Connected'}</strong><p data-live="updated">${liveFresh ? `Account ${esc(acct?.login)} · ${esc(acct?.server)} · Updated ${new Date(this.mt5.updatedAt).toLocaleTimeString()}` : this._mt5Error() ? esc(this._mt5Error()) : 'Press + Add account and Sync broker: the read-only connector starts on this computer and sends the account here.'}</p></div>
          ${liveFresh ? '<button class="fxr-pill-dark" data-fxr-act="add-account">Switch account</button>' : ''}
          <button class="fxr-pill-dark" data-fxr-act="chart"><span>Open live chart</span>${svgIcon('arrowRight', 14)}</button>
        </div>
        ${liveFresh ? `
          <div class="fxr-kpi-strip fxr-live-kpis">
            <div class="fxr-kpi-item"><div class="lbl">Balance · ${esc(acct.currency)}</div><div class="val" data-live="balance">${mtMoney(acct.balance)}</div></div>
            <div class="fxr-kpi-item"><div class="lbl">Equity</div><div class="val" data-live="equity">${mtMoney(acct.equity)}</div></div>
            <div class="fxr-kpi-item"><div class="lbl">Open P&amp;L</div><div class="val" data-live="openpnl" style="color:${(this.mt5.positions.reduce((sum,p)=>sum+p.profit,0)) >= 0 ? 'var(--up)' : 'var(--down)'}">${mtMoney(this.mt5.positions.reduce((sum,p)=>sum+p.profit,0))}</div></div>
            <div class="fxr-kpi-item"><div class="lbl">Open positions</div><div class="val" data-live="positions">${this.mt5.positions.length}</div></div>
          </div>
          <div class="fxr-card"><div class="fxr-card-head"><h2 class="fxr-card-title">Account performance</h2><span class="fxr-muted">Based on MT5 closed deals · read-only</span></div>
            <div class="fxr-kpi-strip"><div class="fxr-kpi-item"><div class="lbl">Closed P&amp;L</div><div class="val">${mtMoney(m.pnl)}</div></div><div class="fxr-kpi-item"><div class="lbl">Win Rate</div><div class="val">${m.winRate == null ? '—' : `${m.winRate.toFixed(1)}%`}</div></div><div class="fxr-kpi-item"><div class="lbl">Profit Factor</div><div class="val">${m.profitFactorLabel}</div></div><div class="fxr-kpi-item"><div class="lbl">Max Drawdown</div><div class="val" style="color:var(--down)">-${m.maxDdPct.toFixed(2)}%</div></div></div>
            ${equityAreaSvg(m.equityPts, 200)}
          </div>
          <div class="fxr-grid-3 fxr-performance-highlights">
            <div class="fxr-card fxr-performance-card"><div class="fxr-card-head"><span class="fxr-card-title">Win amounts</span><span class="fxr-muted">Avg vs best</span></div><div class="fxr-amount-compare"><div><span>Average win</span><i><b style="width:${m.bestTrade > 0 ? Math.max(0, Math.min(100, (m.avgWin / m.bestTrade) * 100)) : 0}%;"></b></i><strong>${mtMoney(m.avgWin)}</strong></div><div><span>Best win</span><i><b style="width:100%;"></b></i><strong>${mtMoney(m.bestTrade)}</strong></div></div></div>
            <div class="fxr-card fxr-performance-card"><div class="fxr-card-head"><div><div class="fxr-card-title">Expectancy</div><div class="fxr-muted">Net P&amp;L ÷ all closed trades</div></div><strong class="fxr-performance-value">${mtMoney(m.expectancy)}</strong></div><div class="fxr-expectancy-bar"><span style="flex:${Math.max(.01,m.avgWin)} 1 0;background:var(--up)"></span><span style="flex:${Math.max(.01,m.avgLoss)} 1 0;background:var(--down)"></span></div><div class="fxr-performance-legend"><span><i class="win"></i>Avg win <b>${mtMoney(m.avgWin)}</b></span><span><i class="loss"></i>Avg loss <b>-${mtMoney(m.avgLoss)}</b></span></div></div>
            <div class="fxr-card fxr-performance-card"><div class="fxr-card-head"><div><div class="fxr-card-title">Profit Factor</div><div class="fxr-muted">Gross profit ÷ gross loss</div></div>${profitFactorRingSvg(m.profitFactor, m.profitFactorLabel)}</div><div class="fxr-drawdown-metric"><span>Max Drawdown</span><strong>-${m.maxDdPct.toFixed(2)}% · ${mtMoney(m.maxDdMoney)}</strong></div></div>
          </div>
          <h3 class="fxr-card-title">Winners and Losers</h3>
          <div class="fxr-grid-2"><div class="fxr-card fxr-card-win"><h4 style="margin:0 0 10px;color:var(--up);font-size:13.5px">Winners</h4><div class="fxr-kv-row"><span>Total winners</span><strong>${m.wins.length}</strong></div><div class="fxr-kv-row"><span>Best win</span><strong>${mtMoney(m.bestTrade)}</strong></div><div class="fxr-kv-row"><span>Average win</span><strong>${mtMoney(m.avgWin)}</strong></div></div><div class="fxr-card fxr-card-loss"><h4 style="margin:0 0 10px;color:var(--down);font-size:13.5px">Losers</h4><div class="fxr-kv-row"><span>Total losers</span><strong>${m.losses.length}</strong></div><div class="fxr-kv-row"><span>Worst loss</span><strong>${mtMoney(m.worstTrade)}</strong></div><div class="fxr-kv-row"><span>Average loss</span><strong>-${mtMoney(m.avgLoss)}</strong></div></div></div>
          <div class="fxr-grid-2"><div class="fxr-card"><div class="fxr-card-head"><h3 class="fxr-card-title">Monthly Performance</h3></div>${livePerf.monthRows.length ? divergingRowsSvg(livePerf.monthRows,150) : '<p class="fxr-muted">No closed trades in this period.</p>'}</div><div class="fxr-card"><div class="fxr-card-head"><h3 class="fxr-card-title">Daily Performance</h3><span class="fxr-muted">Best: ${liveBest} · Worst: ${liveWorst}</span></div>${liveDays.length ? divergingRowsSvg(liveDays,200,true) : '<p class="fxr-muted">No closed trades in this period.</p>'}</div></div>
          <h3 class="fxr-card-title">Performance by side &amp; session</h3>
          <div class="fxr-grid-2"><div class="fxr-card" style="display:flex;align-items:center;justify-content:space-around"><div><div class="fxr-card-title">Total Trades</div><div class="fxr-trade-legend" style="margin-top:8px"><span><i class="buy" aria-hidden="true"></i>Buy <b>${m.sideStats.buy.total} · ${m.sideStats.buy.pct == null ? '—' : `${m.sideStats.buy.pct.toFixed(0)}%`}</b></span><span><i class="sell" aria-hidden="true"></i>Sell <b>${m.sideStats.sell.total} · ${m.sideStats.sell.pct == null ? '—' : `${m.sideStats.sell.pct.toFixed(0)}%`}</b></span></div></div>${donutSvg(m.buyPct,m.sellPct,`${m.trades.length} T`)}</div><div class="fxr-card"><div class="fxr-card-title" style="margin-bottom:4px">Session Radar</div><small class="fxr-muted">Win rate · UTC open time</small>${radarSvg(m.bySession.map((b) => (b.pct == null ? 0 : b.pct / 100)), m.bySession.map((b) => b.label))}</div></div>
          <div class="fxr-card"><div class="fxr-card-head"><h3 class="fxr-card-title">Performance by time</h3><span class="fxr-muted">Total Profit/Loss</span></div>${bilateralBarSvg(m.byHour)}</div>
          <div class="fxr-card"><div class="fxr-card-head"><h3 class="fxr-card-title">Performance by day</h3><span class="fxr-muted">Net P&amp;L and win rate</span></div>${divergingRowsSvg(m.byWeekday,220,true)}</div>
          <div class="fxr-grid-2">
            <div class="fxr-card"><div class="fxr-card-head"><h3 class="fxr-card-title">Open Positions</h3><span class="fxr-muted">${this.mt5.positions.length}</span></div><div class="fxr-table-wrap"><table class="fxr-table"><thead><tr><th>Symbol</th><th>Side</th><th>Volume</th><th>Open</th><th>Current</th><th>Floating P&amp;L</th></tr></thead><tbody>${this.mt5.positions.length ? this.mt5.positions.map(p=>`<tr><td>${esc(p.symbol)}</td><td>${esc(p.side.toUpperCase())}</td><td>${esc(p.volume)}</td><td>${esc(p.openPrice)}</td><td data-live-price="${esc(p.symbol)}|${esc(p.side)}">${esc(p.price)}</td><td data-live-pos="${esc(p.symbol)}|${esc(p.side)}" style="color:${p.profit >= 0 ? 'var(--up)' : 'var(--down)'}">${mtMoney(p.profit)}</td></tr>`).join('') : '<tr><td colspan="6">No open positions</td></tr>'}</tbody></table></div></div>
            <div class="fxr-card"><div class="fxr-card-head"><h3 class="fxr-card-title">Live account insights</h3></div><div class="fxr-kv-row"><span>Closed trades imported</span><strong>${m.trades.length}</strong></div><div class="fxr-kv-row"><span>Average win</span><strong>${mtMoney(m.avgWin)}</strong></div><div class="fxr-kv-row"><span>Average loss</span><strong>-${mtMoney(m.avgLoss)}</strong></div><div class="fxr-kv-row"><span>Margin used</span><strong data-live="margin">${mtMoney(acct.margin)}</strong></div><div class="fxr-kv-row"><span>Free margin</span><strong data-live="freemargin">${mtMoney(acct.freeMargin)}</strong></div></div>
          </div>
          <div class="fxr-card"><div class="fxr-card-head"><h3 class="fxr-card-title">Live trade history</h3><span class="fxr-muted">MT5 · ${m.trades.length} closed</span></div><div class="fxr-table-wrap"><table class="fxr-table"><thead><tr><th>Symbol</th><th>Side</th><th>Volume</th><th>Entry</th><th>Exit</th><th>Net P&amp;L</th></tr></thead><tbody>${m.trades.length ? m.trades.slice().reverse().map(t=>`<tr><td>${esc(t.symbol)}</td><td>${esc(t.side.toUpperCase())}</td><td>${esc(t.qty)}</td><td>${esc(t.entry)}</td><td>${esc(t.exit)}</td><td style="color:${t.pnl >= 0 ? 'var(--up)' : 'var(--down)'}">${mtMoney(t.pnl)}</td></tr>`).join('') : '<tr><td colspan="6">No closed deals reported yet.</td></tr>'}</tbody></table></div></div>
        ` : `<div class="fxr-card fxr-accounts-card">
          <div class="fxr-card-head"><h2 class="fxr-card-title">MetaTrader accounts</h2><span class="fxr-muted">Read-only sync</span></div>
          ${this.accounts.length ? `<div class="fxr-account-list">${this.accounts.map((a) => {
            const synced = this.mt5?.connected && Date.now() - (this.mt5.updatedAt || 0) < 15000 && this.mt5.account?.login === a.login;
            const failed = !synced && a.id === this.activeAccountId && !!this._mt5Error();
            return `<div class="fxr-account-row">
              <span class="fxr-account-badge">${esc(a.platform)}</span>
              <div class="fxr-account-main"><strong>${esc(a.server)}</strong><span>Login ${esc(a.login)}${a.startDate ? ` · from ${esc(a.startDate)}` : ''}</span></div>
              <span class="fxr-account-state ${synced ? 'on' : failed ? 'err' : ''}">${synced ? 'Synced' : failed ? 'Sync failed' : a.id === this.activeAccountId ? 'Waiting for sync' : 'Saved'}</span>
              <button class="fxr-icon-btn" data-account-sync="${esc(a.id)}" title="Sync this account" aria-label="Sync ${esc(a.server)}">${svgIcon('refresh', 15)}</button>
              <button class="fxr-icon-btn" data-remove-account="${esc(a.id)}" title="Remove account" aria-label="Remove ${esc(a.server)}">${svgIcon('close', 15)}</button>
            </div>`;
          }).join('')}</div>` : '<p class="fxr-muted" style="margin:0;">No account yet. Add one with its investor password and press Sync broker.</p>'}
          ${this._mt5Error() ? `<p class="fxr-account-error">${esc(this._mt5Error())}</p>` : ''}
          <div class="fxr-account-actions">
            <button class="fxr-pill-blue" data-fxr-act="add-account">+ Add account</button>
          </div>
          <p class="fxr-muted" style="margin:0;">Same computer only · read-only · TradeReplay Pro starts the connector itself when you press Sync broker, and deletes the investor password as soon as it logs in.</p>
          ${apiReady ? '' : '<p class="fxr-account-error">Live sync needs TradeReplay Pro\'s local server: a hosted or static page cannot receive MT5 data.</p>'}
          <p class="fxr-muted" style="margin:0;">Same computer only · read-only: this connector cannot place, change, or close orders.</p>
        </div>`}
      `;
      this._bindChartInteractivity(main);
      return;
    }

    if (this.rail === 'strategies') {
      main.innerHTML = `
        <h1 class="fxr-page-title">Strategies</h1>
        <form id="fxr-strat-form" class="fxr-card" style="max-width:680px;">
          <div class="dash-field-row">
            <label class="dash-field">Strategy Name<input name="name" required placeholder="e.g. Asian Sweep + FVG"></label>
            <label class="dash-field">Execution Rules<input name="rules" required placeholder="Entry trigger, SL & TP criteria"></label>
          </div>
          <div style="margin-top:10px;"><button type="submit" class="fxr-pill-blue">+ Save Strategy</button></div>
        </form>
        <div class="fxr-grid-3">
          ${this.strategies.map((s) => `
            <div class="fxr-card">
              <div class="fxr-card-head"><h3 class="fxr-card-title">${esc(s.name)}</h3><button class="fxr-icon-btn" data-del-strat="${esc(s.id)}" aria-label="Delete strategy">${svgIcon('close', 14)}</button></div>
              <p class="fxr-muted" style="margin:0;line-height:1.5">${esc(s.rules)}</p>
            </div>
          `).join('')}
        </div>
      `;
      main.querySelector('#fxr-strat-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        this.strategies.unshift({ id: `s-${Date.now()}`, name: String(fd.get('name')).trim(), rules: String(fd.get('rules')).trim() });
        saveList(STRATEGIES_KEY, this.strategies);
        this.render();
      });
      return;
    }

    if (this.rail === 'journal') {
      main.innerHTML = `
        <h1 class="fxr-page-title">Trade Journal</h1>
        <form id="fxr-j-form" class="fxr-card" style="max-width:680px;">
          <label class="dash-field">Pair / Session<input name="pair" placeholder="e.g. XAUUSD London"></label>
          <label class="dash-field" style="margin-top:8px;">Observation / Lesson<textarea name="note" rows="3" required placeholder="Document trade execution, emotions, and mistakes..."></textarea></label>
          <div style="margin-top:10px;"><button type="submit" class="fxr-pill-blue">Save Entry</button></div>
        </form>
        <div class="fxr-grid-3">
          ${this.journal.length ? this.journal.map((n) => `
            <div class="fxr-card">
              <div class="fxr-card-head"><h3 class="fxr-card-title">${esc(n.pair || 'Session Note')}</h3><button class="fxr-icon-btn" data-del-note="${esc(n.id)}" aria-label="Delete note">${svgIcon('close', 14)}</button></div>
              <p style="margin:0 0 8px;font-size:13px;white-space:pre-wrap">${esc(n.note)}</p>
              <div class="fxr-muted">${new Date(n.at).toLocaleString()}</div>
            </div>
          `).join('') : '<p class="fxr-muted">No journal entries yet.</p>'}
        </div>
      `;
      main.querySelector('#fxr-j-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        this.journal.unshift({ id: `j-${Date.now()}`, pair: String(fd.get('pair')).trim(), note: String(fd.get('note')).trim(), at: Date.now() });
        saveList(JOURNAL_KEY, this.journal);
        this.render();
      });
      return;
    }

    if (this.rail === 'settings') {
      const activeSession = this.sessions.find((x) => x.id === this.activeSessionId) || this.sessions[0];
      const user = getCurrentUser();
      main.innerHTML = `
        <h1 class="fxr-page-title">Settings</h1>
        <div class="fxr-card" style="max-width:560px;">
          <h3 class="fxr-card-title" style="margin-bottom:10px;">Account & Preferences</h3>
          ${user ? `<p class="fxr-muted" style="margin:0 0 12px;">Signed in as <b>${esc(user.displayName || user.username)}</b> (@${esc(user.username)})</p>` : ''}
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            <button class="fxr-pill-dark" data-fxr-act="theme">Toggle Light / Dark Mode</button>
            <button class="fxr-pill-red" id="fxr-reset-paper">Reset paper account</button>
            ${user ? `<button class="fxr-pill-dark fxr-logout-btn" data-fxr-act="logout">Log out</button>` : ''}
          </div>
        </div>
      `;
      main.querySelector('#fxr-reset-paper')?.addEventListener('click', () => {
        this.paper?.reset({ balance: Number(activeSession?.balance) || 50000 });
        this.render();
      });
      return;
    }

    // Testing Workspace
    if (this.subtab === 'dashboard') {
      if (this.sessions.length) { main.innerHTML = this._sessionOverview(); return; }
      main.innerHTML = `
        ${this._subnavHtml()}
        <div class="fxr-hero">
          <h2>Welcome to Testing</h2>
          <p>Choose how you want to test your strategy — by building data, or testing under prop firm rules</p>
          <div class="fxr-hero-cards">
            <button class="fxr-hero-opt" data-fxr-act="new-backtest">
              <div class="fxr-hero-ico">${svgIcon('plus', 17)}</div>
              <div>
                <strong>Backtesting session</strong>
                <span>Build data to refine your strategy</span>
              </div>
            </button>
            <button class="fxr-hero-opt" data-fxr-act="new-prop">
              <div class="fxr-hero-ico">${svgIcon('trophy', 17)}</div>
              <div>
                <strong>Prop firm session</strong>
                <span>Test your strategy against prop firm rules</span>
              </div>
            </button>
          </div>
        </div>

      `;
      this._bindChartInteractivity(main);
      return;
    }

    if (this.mode === 'live' && this.subtab === 'sessions') {
      const connected = this.mt5?.connected && Date.now() - this.mt5.updatedAt < 15000;
      main.innerHTML = `${this._subnavHtml()}<div class="fxr-card"><div class="fxr-card-head"><h2 class="fxr-card-title">MT5 account session</h2><span class="fxr-muted">Read-only</span></div><div class="fxr-kv-row"><span>Connection</span><strong style="color:${connected ? 'var(--up)' : 'var(--down)'}">${connected ? 'Connected' : 'Waiting for MT5'}</strong></div><div class="fxr-kv-row"><span>Account</span><strong>${connected ? `${esc(this.mt5.account.login)} · ${esc(this.mt5.account.server)}` : '—'}</strong></div><div class="fxr-kv-row"><span>Open positions</span><strong>${connected ? this.mt5.positions.length : '—'}</strong></div><div class="fxr-kv-row"><span>Closed deals received</span><strong>${connected ? this.mt5.deals.length : '—'}</strong></div><button class="fxr-pill-blue" data-fxr-act="chart">Open chart →</button></div>`;
      return;
    }

    if (this.subtab === 'sessions') {
      const s = this.sessions.find((x) => x.id === this.activeSessionId) || this.sessions[0];
      const perf = this._sessionPerformance(s, m);
      const recentDays = perf.dateRows.slice(-14);
      const bestTxt = perf.best ? `${perf.best.label} ${money(perf.best.pnl)}` : '—';
      const worstTxt = perf.worst ? `${perf.worst.label} ${money(perf.worst.pnl)}` : '—';
      main.innerHTML = `
        ${this._subnavHtml()}
        <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;">
          <select id="fxr-session-select" class="fxr-pill-dark" style="min-width:260px;padding:10px 14px;font-weight:600;">
            ${this.sessions.map((x) => `<option value="${esc(x.id)}" ${x.id === s?.id ? 'selected' : ''}>${esc(x.name)} · ${esc(x.symbol.split(':').pop())} (${money(x.balance)} start)</option>`).join('')}
          </select>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="fxr-pill-blue" data-fxr-act="new-backtest">+ New session</button>
            <button class="fxr-pill-dark" data-subtab="analytics">Analytics</button>
            ${s ? `<button class="fxr-pill-red" data-del-session="${esc(s.id)}">Delete session</button>` : ''}
          </div>
        </div>

        ${s ? `
          <div class="fxr-grid-2">
            <div class="fxr-card" style="display:flex;justify-content:space-between;align-items:center;gap:12px;">
              <div>
                <h2 style="margin:0 0 4px;font-size:20px;color:var(--text-strong);">${esc(s.name)}</h2>
                <div class="fxr-muted" style="margin-bottom:12px;">${esc(s.strategy || 'Strategy')} · ${esc(s.symbol)} · ${esc(s.tf)}</div>
                <button class="fxr-pill-blue" data-launch="${esc(s.id)}"><span>Go to chart</span>${svgIcon('play', 12)}</button>
              </div>
              <div style="text-align:right;">
                <div class="fxr-muted">Account balance</div>
                <div style="font-size:28px;font-weight:700;color:var(--text-strong);">${money(m.balance)}</div>
              </div>
            </div>
            <div class="fxr-card">
              <div class="fxr-card-head"><h3 class="fxr-card-title">Description</h3></div>
              <p class="fxr-muted" style="margin:0;font-size:13px;line-height:1.5;">${esc(s.description || 'No description added for this backtesting session.')}</p>
            </div>
          </div>
        ` : '<div class="fxr-card">No sessions yet. Click + New session above.</div>'}

        <div class="fxr-grid-2">
          <div class="fxr-card">
            <div class="fxr-card-head"><h3 class="fxr-card-title">Equity</h3></div>
            ${equityAreaSvg(m.equityPts, 150)}
          </div>
          <div class="fxr-card">
            <div class="fxr-card-head"><h3 class="fxr-card-title">Monthly Performance</h3><span class="fxr-muted">Net P&amp;L · closed trades</span></div>
            ${perf.monthRows.length ? divergingRowsSvg(perf.monthRows, 150) : '<p class="fxr-muted">No closed trades in this session yet.</p>'}
          </div>
        </div>
        <div class="fxr-card">
          <div class="fxr-card-head"><h3 class="fxr-card-title">Daily Performance</h3><span class="fxr-muted">Best: ${bestTxt} · Worst: ${worstTxt}${perf.dateRows.length > 14 ? ' · last 14 sessions' : ''}</span></div>
          ${recentDays.length ? divergingRowsSvg(recentDays, Math.max(170, recentDays.length * 26 + 50), true) : '<p class="fxr-muted">No closed trades in this session yet.</p>'}
        </div>
      `;
      this._bindChartInteractivity(main);
      return;
    }

    if (this.subtab === 'trades') {
      main.innerHTML = `
        ${this._subnavHtml()}
        <div class="fxr-card">
          <div class="fxr-card-head">
            <h3 class="fxr-card-title">Executed Trades (${m.trades.length})</h3>
            <button class="fxr-pill-blue" data-fxr-act="chart"><span>Go to chart</span>${svgIcon('play', 12)}</button>
          </div>
          <div class="fxr-table-wrap">
            <table class="fxr-table">
              <thead><tr><th>Closed</th><th>Symbol</th><th>Side</th><th>Qty</th><th>Entry</th><th>Exit</th><th>P&amp;L</th></tr></thead>
              <tbody>
                ${m.trades.length ? m.trades.slice().reverse().map((t) => `
                  <tr>
                    <td>${t.closeTime ? new Date(t.closeTime).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'}</td>
                    <td>${esc(t.symbol)}</td>
                    <td><span class="fxr-side-pill ${String(t.side).toLowerCase() === 'buy' || String(t.side).toLowerCase() === 'long' ? 'up' : 'down'}">${esc(t.side.toUpperCase())}</span></td>
                    <td>${esc(t.qty)}</td>
                    <td>${t.entry == null ? '—' : esc(t.entry)}</td>
                    <td>${t.exit == null ? '—' : esc(t.exit)}</td>
                    <td style="color:${(t.pnl || 0) >= 0 ? 'var(--up)' : 'var(--down)'};font-weight:700">${money(t.pnl)}</td>
                  </tr>
                `).join('') : '<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:24px;">No closed trades yet. Open a chart and trade in Replay mode!</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      `;
      this._bindChartInteractivity(main);
      return;
    }

    // ANALYTICS TAB
    const calY = this.calDate.getFullYear(), calM = this.calDate.getMonth();
    const monthName = this.calDate.toLocaleString('en-US', { month: 'long' });
    const firstDow = (new Date(calY, calM, 1).getDay() + 6) % 7;
    const daysInMonth = new Date(calY, calM + 1, 0).getDate();

    let analyticsBody = '';
    if (this.analyticsTab === 'performance') {
      const bestWin = m.bestTrade;
      analyticsBody = `
        <div class="fxr-card">
          <div class="fxr-card-head">
            <div>
              <h3 class="fxr-card-title">Profit and loss</h3>
              <div class="fxr-muted">Closed trades only · net of commission &amp; swap</div>
            </div>
          </div>
          <div class="fxr-kpi-strip">
            <div class="fxr-kpi-item">
              <div class="lbl">Total Pnl</div>
              <div class="val">${money(m.pnl)}<span class="${m.pct >= 0 ? 'fxr-badge-up' : 'fxr-badge-dn'}">${m.pct >= 0 ? '+' : ''}${m.pct.toFixed(2)}%</span></div>
            </div>
            <div class="fxr-kpi-item">
              <div class="lbl">Account Balance</div>
              <div class="val">${money(m.balance)}</div>
            </div>
            <div class="fxr-kpi-item">
              <div class="lbl">Win Rate</div>
              <div class="val">${m.winRate == null ? '—' : `${m.winRate.toFixed(2)}%`}</div>
            </div>
            <div class="fxr-kpi-item">
              <div class="lbl">Total Trades</div>
              <div class="val">${m.trades.length} <span class="fxr-muted">${m.wins.length}W / ${m.losses.length}L${m.breakeven.length ? ` / ${m.breakeven.length}BE` : ''}</span></div>
            </div>
          </div>
          ${m.trades.length ? '' : '<p class="fxr-muted" style="margin:0 0 8px;">No closed trades yet — every figure below is zero until a trade closes.</p>'}
          ${equityAreaSvg(m.equityPts, 210)}
        </div>

        <div class="fxr-grid-3 fxr-performance-highlights">
          <div class="fxr-card fxr-performance-card">
            <div class="fxr-card-head"><span class="fxr-card-title">Win amounts</span><span class="fxr-muted">Avg vs best</span></div>
            <div class="fxr-amount-compare" role="img" aria-label="Average win ${money(m.avgWin)}, best win ${money(bestWin)}">
              <div><span>Average win</span><i><b style="width:${bestWin ? Math.max(0, Math.min(100, (m.avgWin / bestWin) * 100)) : 0}%;"></b></i><strong>${money(m.avgWin)}</strong></div>
              <div><span>Best win</span><i><b style="width:100%;"></b></i><strong>${money(bestWin)}</strong></div>
            </div>
          </div>
          <div class="fxr-card fxr-performance-card">
            <div class="fxr-card-head"><div><div class="fxr-card-title">Expectancy</div><div class="fxr-muted">Net P&amp;L ÷ all closed trades${m.avgR != null ? ` · ${m.avgR.toFixed(2)}R avg` : ''}</div></div><strong class="fxr-performance-value">${money(m.expectancy)}</strong></div>
            <div class="fxr-expectancy-bar" role="img" aria-label="Average win ${money(m.avgWin)} compared with average loss ${money(m.avgLoss)}">
              <span style="flex:${Math.max(0.01, m.avgWin)} 1 0;background:var(--up);"></span>
              <span style="flex:${Math.max(0.01, m.avgLoss)} 1 0;background:var(--down);"></span>
            </div>
            <div class="fxr-performance-legend"><span><i class="win"></i>Avg win <b>${money(m.avgWin)}</b></span><span><i class="loss"></i>Avg loss <b>-${money(m.avgLoss)}</b></span></div>
          </div>
          <div class="fxr-card fxr-performance-card">
            <div class="fxr-card-head"><div><div class="fxr-card-title">Profit Factor</div><div class="fxr-muted">Gross profit ÷ gross loss</div></div>${profitFactorRingSvg(m.profitFactor, m.profitFactorLabel)}</div>
            <div class="fxr-drawdown-metric"><span>Max Drawdown</span><strong>-${m.maxDdPct.toFixed(2)}% · ${money(m.maxDdMoney)}</strong></div>
          </div>
        </div>

        <h3 class="fxr-card-title" style="margin-top:4px;">Winners and Losers</h3>
        <div class="fxr-grid-2">
          <div class="fxr-card fxr-card-win">
            <h4 style="margin:0 0 10px;color:var(--up);font-size:13.5px;">Winners</h4>
            <div class="fxr-kv-row"><span>Total winners</span><strong>${m.wins.length}</strong></div>
            <div class="fxr-kv-row"><span>Best win</span><strong>${money(m.bestTrade)}</strong></div>
            <div class="fxr-kv-row"><span>Average win</span><strong>${money(m.avgWin)}</strong></div>
            <div class="fxr-kv-row"><span>Breakeven trades</span><strong>${m.beCount}</strong></div>
          </div>
          <div class="fxr-card fxr-card-loss">
            <h4 style="margin:0 0 10px;color:var(--down);font-size:13.5px;">Losers</h4>
            <div class="fxr-kv-row"><span>Total losers</span><strong>${m.losses.length}</strong></div>
            <div class="fxr-kv-row"><span>Worst loss</span><strong>${money(m.worstTrade)}</strong></div>
            <div class="fxr-kv-row"><span>Average loss</span><strong>${money(-m.avgLoss)}</strong></div>
            <div class="fxr-kv-row"><span>Max consecutive</span><strong>${m.maxLossStreak}</strong></div>
          </div>
        </div>

        <h3 class="fxr-card-title" style="margin-top:4px;">Performance by side &amp; session</h3>
        <div class="fxr-grid-2">
          <div class="fxr-card" style="display:flex;align-items:center;justify-content:space-around;">
            <div>
              <div class="fxr-card-title">Total Trades</div>
              <div class="fxr-trade-legend" style="margin-top:8px;"><span><i class="buy" aria-hidden="true"></i>Buy <b>${m.sideStats.buy.total} · ${m.sideStats.buy.pct == null ? '—' : `${m.sideStats.buy.pct.toFixed(0)}%`}</b></span><span><i class="sell" aria-hidden="true"></i>Sell <b>${m.sideStats.sell.total} · ${m.sideStats.sell.pct == null ? '—' : `${m.sideStats.sell.pct.toFixed(0)}%`}</b></span></div>
            </div>
            ${donutSvg(m.buyPct, m.sellPct, `${m.trades.length} T`)}
          </div>
          <div class="fxr-card">
            <div class="fxr-card-title" style="margin-bottom:4px;">Session Radar</div>
            <small class="fxr-muted">Win rate · UTC open time</small>
            ${radarSvg(m.bySession.map((b) => (b.pct == null ? 0 : b.pct / 100)), m.bySession.map((b) => b.label))}
          </div>
        </div>

        <h3 class="fxr-card-title" style="margin-top:4px;">Performance by time</h3>
        <div class="fxr-card">
          <div class="fxr-card-head"><span class="fxr-muted">Total Profit/Loss · UTC open hour</span></div>
          ${m.byHour.length ? bilateralBarSvg(m.byHour) : '<p class="fxr-muted">No closed trades yet.</p>'}
        </div>

        <h3 class="fxr-card-title" style="margin-top:4px;">Performance by day</h3>
        <div class="fxr-card">
          <div class="fxr-card-head"><span class="fxr-muted">Net P&amp;L and win rate · UTC open day</span></div>
          ${divergingRowsSvg(m.byWeekday, 220, true)}
        </div>

        <div class="fxr-card">
          <div class="fxr-card-head">
            <h3 class="fxr-card-title">Performance calendar — ${monthName} ${calY}</h3>
            <div class="fxr-muted">${(() => {
              const rows = Object.entries(m.calendar).filter(([key]) => key.startsWith(`${calY}-${String(calM + 1).padStart(2, '0')}`));
              const pnl = rows.reduce((sum, [, b]) => sum + b.pnl, 0);
              const n = rows.reduce((sum, [, b]) => sum + b.total, 0);
              return n ? `Net ${money(pnl)} · ${n} closed ${n === 1 ? 'trade' : 'trades'}` : 'No closed trades this month';
            })()}</div>
            <div style="display:flex;gap:6px;">
              <button class="fxr-pill-dark fxr-cal-nav" data-fxr-act="cal-prev" aria-label="Previous month">${svgIcon('chevLeft', 15)}</button>
              <button class="fxr-pill-dark fxr-cal-nav" data-fxr-act="cal-next" aria-label="Next month">${svgIcon('chevRight', 15)}</button>
            </div>
          </div>
          <div class="fxr-cal-grid">
            ${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<div class="fxr-cal-head">${d}</div>`).join('')}
            ${Array.from({ length: firstDow }, () => `<div class="fxr-cal-day" style="opacity:0.25;"></div>`).join('')}
            ${Array.from({ length: daysInMonth }, (_, i) => {
              const day = i + 1;
              const key = `${calY}-${String(calM + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
              const b = m.calendar[key];
              const tone = b ? (b.pnl > 0 ? ' pos' : b.pnl < 0 ? ' neg' : '') : '';
              const title = b ? `${b.total} trades · ${b.wins}W/${b.losses}L${b.be ? `/${b.be}BE` : ''} · win rate ${b.pct == null ? '—' : `${b.pct.toFixed(0)}%`} · P&L ${money(b.pnl)}` : 'No closed trades';
              return `<div class="fxr-cal-day${tone}" title="${esc(title)}"><div class="top"><span>${b ? `${b.total}T` : ''}</span><span>${day}</span></div><div class="pnl" style="color:${b ? (b.pnl > 0 ? 'var(--up)' : b.pnl < 0 ? 'var(--down)' : 'var(--muted)') : 'var(--muted)'}">${b ? money(b.pnl) : ''}</div>${b ? `<div class="fxr-muted" style="font-size:10px;">${b.pct == null ? '' : `${b.pct.toFixed(0)}% win`}</div>` : ''}</div>`;
            }).join('')}
          </div>
        </div>
      `;
    } else if (this.analyticsTab === 'drawdown') {
      const recovery = m.avgRecoveryDays == null ? '—' : `${m.avgRecoveryDays.toFixed(1)}d`;
      analyticsBody = `
        <div class="fxr-card">
          <div class="fxr-card-head"><h3 class="fxr-card-title">Drawdown on Equity</h3><span class="fxr-muted">% from running peak · closed trades</span></div>
          ${m.trades.length ? drawdownBarSvg(m.ddSeries, 180) : '<p class="fxr-muted">No closed trades yet — the drawdown curve starts at your first close.</p>'}
        </div>
        <div class="fxr-grid-3">
          <div class="fxr-card"><div class="fxr-muted">Max Drawdown</div><div style="font-size:20px;font-weight:700;margin-top:6px;">-${m.maxDdPct.toFixed(2)}% · ${money(m.maxDdMoney)}</div></div>
          <div class="fxr-card"><div class="fxr-muted">Avg Drawdown per Episode</div><div style="font-size:20px;font-weight:700;margin-top:6px;">-${m.avgDdPct.toFixed(2)}% · ${money(m.avgDdMoney)}</div></div>
          <div class="fxr-card"><div class="fxr-muted">Drawdown Frequency</div><div style="font-size:20px;font-weight:700;margin-top:6px;">${m.ddFrequency}</div></div>
          <div class="fxr-card"><div class="fxr-muted">Current Drawdown</div><div style="font-size:20px;font-weight:700;margin-top:6px;">-${Math.abs(m.currentDdPct).toFixed(2)}%</div></div>
          <div class="fxr-card"><div class="fxr-muted">Avg Time to Recover</div><div style="font-size:20px;font-weight:700;margin-top:6px;">${recovery}</div></div>
          <div class="fxr-card"><div class="fxr-muted">Win Rate</div><div style="font-size:20px;font-weight:700;margin-top:6px;">${m.winRate == null ? '—' : `${m.winRate.toFixed(1)}%`}</div></div>
        </div>
      `;
    } else {
      analyticsBody = this._renderSimulationTab(m);
    }

    main.innerHTML = `
      ${this._subnavHtml()}
      <div class="fxr-seg">
        <button class="fxr-seg-btn ${this.analyticsTab === 'performance' ? 'on' : ''}" data-seg="performance">${svgIcon('performance', 14)}<span>Performance</span></button>
        <button class="fxr-seg-btn ${this.analyticsTab === 'drawdown' ? 'on' : ''}" data-seg="drawdown">${svgIcon('drawdown', 14)}<span>Drawdown</span></button>
        ${this.mode === 'backtest' ? `<button class="fxr-seg-btn ${this.analyticsTab === 'simulation' ? 'on' : ''}" data-seg="simulation">${svgIcon('simulation', 14)}<span>Simulation</span></button>` : ''}
      </div>
      ${this.mode === 'live' ? `<div class="fxr-live-analysis-note">MT5 account analysis · Read-only · Closed trades ${m.trades.length} · Open positions ${this.mt5?.positions?.length || 0} <button class="fxr-pill-dark" data-fxr-act="chart"><span>Open live chart</span>${svgIcon('arrowRight', 14)}</button></div>` : ''}
      ${analyticsBody}
    `;

    this._bindSimulationEvents(main, m);
    this._bindChartInteractivity(main);
  }

  // Only real excursion data can drive these simulators. Never invent MAE/MFE.
  _tradeRiskProfile(m) {
    return m.trades.map((t, idx) => {
      const risk = t.risk;
      const rReal = risk ? t.pnl / risk : null;
      const simulatable = !!(risk && t.maeR != null && t.mfeR != null);
      return {
        pnl: t.pnl, risk, rReal, maeR: t.maeR, mfeR: t.mfeR, simulatable,
        label: `${t.symbol || 'Trade'} #${idx + 1}`,
      };
    });
  }

  _evalCurveStats(rList, dollarList) {
    let cumR = 0, peakR = 0, wins = 0, losses = 0, grossWin = 0, grossLoss = 0;
    const curve = [0];
    const episodes = [];
    let open = null;
    for (let i = 0; i < rList.length; i++) {
      const r = rList[i], d = dollarList[i];
      cumR += r;
      curve.push(cumR);
      if (cumR > peakR) peakR = cumR;
      const dd = cumR - peakR;
      if (dd < 0) {
        if (!open) open = { trough: dd };
        else if (dd < open.trough) open.trough = dd;
      } else if (open) { episodes.push(open); open = null; }
      if (d > 0) { wins++; grossWin += d; } else if (d < 0) { losses++; grossLoss += Math.abs(d); }
    }
    if (open) episodes.push(open);
    const decided = wins + losses;
    const profit = dollarList.reduce((a, b) => a + b, 0);
    const pf = grossLoss > 0 ? grossWin / grossLoss : null;
    const avgDdR = episodes.length
      ? episodes.reduce((a, e) => a + Math.abs(e.trough), 0) / episodes.length : 0;
    return {
      winRate: decided ? (wins / decided) * 100 : null,
      totalR: cumR,
      profit,
      profitFactor: pf,
      profitFactorLabel: pf == null ? '—' : pf.toFixed(2),
      avgDdR,
      curve,
    };
  }

  _computeSlSimulation(m) {
    const profile = this._tradeRiskProfile(m);
    const usable = profile.filter((p) => p.simulatable);
    if (!usable.length) return { rows: [], bestOverall: null, count: 0, total: profile.length, xLabels: [], empty: true };
    const rows = this.slScenarios.map((pct, idx) => {
      const scale = Math.max(0.1, 1 - pct / 100);
      const rList = [];
      const dList = [];
      for (const tr of usable) {
        if (pct === 0) {
          rList.push(tr.rReal);
          dList.push(tr.pnl);
        } else if (tr.maeR <= scale) {
          // The tighter stop was never touched, so the trade keeps its result at the smaller risk.
          rList.push(tr.rReal / scale);
          dList.push(tr.pnl / scale);
        } else {
          rList.push(-1);
          dList.push(-tr.risk);
        }
      }
      const stats = this._evalCurveStats(rList, dList);
      return {
        idx, pct,
        label: pct === 0 ? '0% (Current SL)' : `${pct}%`,
        shortLabel: `${pct}%`,
        color: SIM_PALETTE[idx % SIM_PALETTE.length],
        ...stats,
      };
    });
    const bestOverall = rows.slice().sort((a, b) => b.profit - a.profit)[0] || null;
    return { rows, bestOverall, count: usable.length, total: profile.length, xLabels: ['Start', ...usable.map((p) => p.label)], empty: false };
  }

  _computeRrSimulation(m) {
    const profile = this._tradeRiskProfile(m);
    const usable = profile.filter((p) => p.simulatable);
    if (!usable.length) return { rows: [], bestOverall: null, count: 0, total: profile.length, xLabels: [], empty: true };
    const curRr = m.avgLoss > 0 ? Number((m.avgWin / m.avgLoss).toFixed(2)) : 1;
    const targets = [{ rr: curRr, isCurrent: true }, ...this.rrScenarios.map((rr) => ({ rr, isCurrent: false }))];

    const rows = targets.map((t, idx) => {
      const rList = [];
      const dList = [];
      for (const tr of usable) {
        if (t.isCurrent) {
          rList.push(tr.rReal);
          dList.push(tr.pnl);
        } else if (tr.mfeR >= t.rr && tr.maeR < 1) {
          rList.push(t.rr);
          dList.push(t.rr * tr.risk);
        } else {
          rList.push(-1);
          dList.push(-tr.risk);
        }
      }
      const stats = this._evalCurveStats(rList, dList);
      return {
        idx, rr: t.rr, isCurrent: t.isCurrent,
        label: t.isCurrent ? `${curRr} (Current RR)` : String(t.rr),
        shortLabel: String(t.rr),
        color: SIM_PALETTE[idx % SIM_PALETTE.length],
        ...stats,
      };
    });
    const bestOverall = rows.slice().sort((a, b) => (b.profitFactor ?? Infinity) - (a.profitFactor ?? Infinity))[0] || null;
    return { rows, bestOverall, count: usable.length, total: profile.length, xLabels: ['Start', ...usable.map((p) => p.label)], empty: false };
  }

  _renderSimTable(rows, col1Label, bests, focusIdx, kind) {
    return `
      <div class="fxr-table-wrap">
        <table class="fxr-sim-table">
          <thead>
            <tr>
              <th style="width:28px;"></th>
              <th>${col1Label}</th>
              <th>Win rate</th>
              <th>Total R</th>
              <th>Profit</th>
              <th>Profit factor</th>
              <th>Avg drawdown</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map((r) => `
              <tr class="fxr-sim-row ${focusIdx === r.idx ? 'focused' : ''}" data-sim-row="${kind}:${r.idx}">
                <td><span class="fxr-sim-dot" style="background:${r.color};"></span></td>
                <td style="font-weight:600;color:var(--text-strong);">${esc(r.label)}</td>
                <td class="${r.winRate === bests.wr ? 'best' : ''}">${r.winRate == null ? '—' : `${r.winRate.toFixed(2)}%`}</td>
                <td class="${r.totalR === bests.tr ? 'best' : ''}">${r.totalR.toFixed(2)}R</td>
                <td class="${r.profit === bests.pr ? 'best' : ''}">${money(r.profit)}</td>
                <td class="${r.profitFactor != null && r.profitFactor === bests.pf ? 'best' : ''}">${r.profitFactorLabel}</td>
                <td class="${r.avgDdR === bests.dd ? 'best' : ''}">${r.avgDdR.toFixed(2)}R</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  _renderSimulationTab(m) {
    const sl = this._computeSlSimulation(m);
    const rr = this._computeRrSimulation(m);
    const bests = (rows) => ({
      wr: Math.max(...rows.map((r) => (r.winRate == null ? -Infinity : r.winRate))),
      tr: Math.max(...rows.map((r) => r.totalR)),
      pr: Math.max(...rows.map((r) => r.profit)),
      pf: Math.max(...rows.map((r) => (r.profitFactor == null ? -Infinity : r.profitFactor))),
      dd: Math.max(...rows.map((r) => r.avgDdR)),
    });
    const slBests = bests(sl.rows);
    const rrBests = bests(rr.rows);

    const sid = m.session?.id || (m.mt5Live ? 'live' : 'none');
    if (this._mcSessionId !== sid) { this._mcSessionId = sid; this.mcParams = null; this.mcPaths = null; }
    const mc = this.mcParams || {
      n: 15,
      t: 30,
      startBal: Math.round(m.balance || m.startBalance || 0),
      avgGain: Number((m.avgWin || 0).toFixed(2)),
      avgLoss: Number((m.avgLoss || 0).toFixed(2)),
      winRate: Number((m.winRate ?? 0).toFixed(2)),
      gainStdDev: m.winStdDev || 0,
      lossStdDev: m.lossStdDev || 0,
    };
    const mcFinals = (this.mcPaths || []).map((p) => p[p.length - 1]);
    const mcBest = mcFinals.length ? Math.max(...mcFinals) : null;
    const mcWorst = mcFinals.length ? Math.min(...mcFinals) : null;
    const mcSorted = mcFinals.slice().sort((a, b) => a - b);
    const mcMed = mcSorted.length ? mcSorted[Math.floor(mcSorted.length / 2)] : null;
    const emptySim = (what) => `<div class="fxr-muted" style="padding:18px;text-align:center;border:1px dashed var(--border);border-radius:10px;">No trade in this session has both an initial stop loss and recorded MAE/MFE excursion data, so ${what} cannot be simulated. Nothing is shown instead of inventing excursion values.</div>`;

    return `
      <div style="text-align:center;font-size:12px;color:var(--muted);margin-bottom:2px;">
        Simulations use real closed trades. More trades give more reliable results; missing data is never replaced with an estimate.
      </div>

      <!-- 1. STOP LOSS SIMULATOR -->
      <div class="fxr-card">
        <div class="fxr-card-head">
          <h3 class="fxr-card-title" style="font-size:17px;">Stop Loss Simulator</h3>
          ${sl.empty ? '' : '<button class="fxr-pill-blue" id="fxr-add-sl">+ Add scenario</button>'}
        </div>
        ${sl.empty ? emptySim('tighter-stop scenarios') : `
          <div class="fxr-sim-pills">
            ${sl.rows.map((r) => `
              <button class="fxr-sim-pill ${this.slHidden.has(r.idx) ? 'off' : ''} ${this.slFocus === r.idx ? 'focused' : ''}"
                style="border-color:${r.color};" data-sl-pill="${r.idx}">${esc(r.label)}</button>
            `).join('')}
          </div>
          ${multiLineSimSvg(sl.rows.map((r) => r.curve), {
            height: 250,
            yLabel: 'Cumulative R',
            xLabels: sl.xLabels,
            highlightIdx: this.slFocus ?? -1,
            meta: sl.rows.map((r) => ({ label: r.shortLabel, color: r.color, hidden: this.slHidden.has(r.idx) })),
            unit: 'R',
          })}
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-top:14px;">
            <h3 class="fxr-card-title" style="font-size:16px;">Results</h3>
            <div class="fxr-muted" style="font-size:12.5px;">
              Based on ${sl.count} of ${sl.total} trades with real excursion data, reducing your stop loss by <strong style="color:var(--accent);">${sl.bestOverall ? `${sl.bestOverall.pct}%` : '—'}</strong> gave the best result overall
            </div>
          </div>
          <div class="fxr-sim-banner">
            ${svgIcon('info', 15)}
            <span>Each scenario keeps the same risk per trade: if price stayed inside the tighter stop the result is scaled to the new risk, otherwise the trade loses 1R at the initial stop size.</span>
          </div>
          ${this._renderSimTable(sl.rows, 'SL Reduction', slBests, this.slFocus, 'sl')}
        `}
      </div>

      <!-- 2. RR SIMULATOR -->
      <div class="fxr-card">
        <div class="fxr-card-head">
          <h3 class="fxr-card-title" style="font-size:17px;">RR Simulator</h3>
          ${rr.empty ? '' : '<button class="fxr-pill-blue" id="fxr-add-rr">+ Add New</button>'}
        </div>
        ${rr.empty ? emptySim('risk-reward targets') : `
          <div class="fxr-sim-pills">
            ${rr.rows.map((r) => `
              <button class="fxr-sim-pill ${this.rrHidden.has(r.idx) ? 'off' : ''} ${this.rrFocus === r.idx ? 'focused' : ''}"
                style="border-color:${r.color};" data-rr-pill="${r.idx}">${esc(r.label)}</button>
            `).join('')}
          </div>
          ${multiLineSimSvg(rr.rows.map((r) => r.curve), {
            height: 240,
            yLabel: 'Cumulative R',
            xLabels: rr.xLabels,
            highlightIdx: this.rrFocus ?? -1,
            meta: rr.rows.map((r) => ({ label: `RR ${r.shortLabel}`, color: r.color, hidden: this.rrHidden.has(r.idx) })),
            unit: 'R',
          })}
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-top:14px;">
            <h3 class="fxr-card-title" style="font-size:16px;">Results</h3>
            <div class="fxr-muted" style="font-size:12.5px;">
              Based on ${rr.count} of ${rr.total} trades with real excursion data, an RR of <strong style="color:var(--accent);">${rr.bestOverall ? esc(rr.bestOverall.shortLabel) : '—'}</strong> gives the best result overall
            </div>
          </div>
          <div class="fxr-sim-banner">
            ${svgIcon('info', 15)}
            <span>A target counts only when the trade reached that multiple before touching its initial stop.</span>
          </div>
          ${this._renderSimTable(rr.rows, 'Avg R', rrBests, this.rrFocus, 'rr')}
        `}
      </div>

      <!-- 3. MONTECARLO SIMULATION -->
      <div class="fxr-card">
        <div class="fxr-card-head">
          <h3 class="fxr-card-title" style="font-size:17px;">Montecarlo Simulation</h3>
        </div>
        ${!m.trades.length ? '<p class="fxr-muted">Close at least one trade to seed the simulation with your real win rate, average win and average loss.</p>' : `
          <p class="fxr-muted" style="margin:0 0 10px;font-size:12.5px;">Seeded with your real win rate (${m.winRate == null ? '—' : `${m.winRate.toFixed(2)}%`}), average win and average loss. Each draw uses the win/loss size spread.</p>
          <div class="fxr-mc-grid">
            <label class="dash-field">N. Simulations<input id="mc-n" type="number" value="${mc.n}" min="1" max="100"></label>
            <label class="dash-field">Trades per sim<input id="mc-t" type="number" value="${mc.t}" min="5" max="3000"></label>
            <label class="dash-field">Start balance $<input id="mc-bal" type="number" value="${mc.startBal}" min="0"></label>
            <label class="dash-field">Avg Gain<input id="mc-gain" type="number" step="0.01" value="${mc.avgGain}" min="0.01"></label>
            <label class="dash-field">Avg Loss<input id="mc-loss" type="number" step="0.01" value="${mc.avgLoss}" min="0.01"></label>
            <label class="dash-field">Win rate %<input id="mc-wr" type="number" step="0.01" value="${mc.winRate}" min="0" max="100"></label>
          </div>
          <div style="display:flex;gap:10px;margin-bottom:14px;flex-wrap:wrap;">
            <button class="fxr-pill-dark" id="fxr-reset-mc">Reset values</button>
            <button class="fxr-pill-blue" id="fxr-run-mc">Start simulation</button>
          </div>
          ${this.mcPaths ? `
            <div class="fxr-grid-3" style="margin-bottom:12px;">
              <div class="fxr-card" style="background:var(--bg);padding:10px 14px;"><div class="fxr-muted">Best Final Equity</div><div style="font-size:16px;font-weight:700;color:var(--up);">${money(mcBest)}</div></div>
              <div class="fxr-card" style="background:var(--bg);padding:10px 14px;"><div class="fxr-muted">Median Final Equity</div><div style="font-size:16px;font-weight:700;color:var(--accent-text);">${money(mcMed)}</div></div>
              <div class="fxr-card" style="background:var(--bg);padding:10px 14px;"><div class="fxr-muted">Worst Final Equity</div><div style="font-size:16px;font-weight:700;color:var(--down);">${money(mcWorst)}</div></div>
            </div>
            ${multiLineSimSvg(this.mcPaths, { height: 220, yLabel: 'Equity $', unit: '$', smooth: true })}
          ` : '<div class="fxr-muted" style="padding:18px;text-align:center;border:1px dashed var(--border);border-radius:10px;">Configure parameters above and click <strong>Start simulation</strong> to project equity paths.</div>'}
        `}
      </div>
    `;
  }

  _bindSimulationEvents(main, m) {
    if (this.analyticsTab !== 'simulation') return;

    main.querySelectorAll('[data-sl-pill]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.slPill);
        if (this.slHidden.has(idx)) this.slHidden.delete(idx); else this.slHidden.add(idx);
        this.render();
      });
    });

    main.querySelectorAll('[data-rr-pill]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.rrPill);
        if (this.rrHidden.has(idx)) this.rrHidden.delete(idx); else this.rrHidden.add(idx);
        this.render();
      });
    });

    main.querySelectorAll('[data-sim-row]').forEach((row) => {
      row.addEventListener('click', () => {
        const [kind, rawIdx] = row.dataset.simRow.split(':');
        const idx = Number(rawIdx);
        if (kind === 'sl') {
          this.slHidden.delete(idx);
          this.slFocus = this.slFocus === idx ? null : idx;
        } else {
          this.rrHidden.delete(idx);
          this.rrFocus = this.rrFocus === idx ? null : idx;
        }
        this.render();
      });
    });

    main.querySelector('#fxr-add-sl')?.addEventListener('click', () => {
      const val = Number(window.prompt('Enter Stop Loss reduction % (1–90):', '65'));
      if (val >= 1 && val <= 90 && !this.slScenarios.includes(val)) {
        this.slScenarios = [...this.slScenarios, val].sort((a, b) => a - b);
        this.render();
      }
    });

    main.querySelector('#fxr-add-rr')?.addEventListener('click', () => {
      const val = Number(window.prompt('Enter Target Risk-Reward multiple (e.g. 6.0):', '6.0'));
      if (val >= 0.5 && val <= 20 && !this.rrScenarios.includes(val)) {
        this.rrScenarios = [...this.rrScenarios, val].sort((a, b) => a - b);
        this.render();
      }
    });

    main.querySelector('#fxr-reset-mc')?.addEventListener('click', () => {
      this.mcParams = null;
      this.mcPaths = null;
      this.render();
    });

    main.querySelector('#fxr-run-mc')?.addEventListener('click', () => {
      // FX Replay limits: at most 100 simulations of at most 3000 trades each.
      const n = Math.min(100, Math.max(1, Math.round(Number(main.querySelector('#mc-n')?.value) || 15)));
      const t = Math.min(3000, Math.max(5, Math.round(Number(main.querySelector('#mc-t')?.value) || 30)));
      const startBal = Math.max(0, Number(main.querySelector('#mc-bal')?.value) || m.balance || 0);
      const avgGain = Math.max(0, Number(main.querySelector('#mc-gain')?.value) || m.avgWin || 0);
      const avgLoss = Math.max(0, Number(main.querySelector('#mc-loss')?.value) || m.avgLoss || 0);
      const winRate = Math.min(100, Math.max(0, Number(main.querySelector('#mc-wr')?.value) || m.winRate || 0));
      const gainStdDev = Math.max(0, Number(main.querySelector('#mc-gain-sd')?.value) || m.winStdDev || 0);
      const lossStdDev = Math.max(0, Number(main.querySelector('#mc-loss-sd')?.value) || m.lossStdDev || 0);
      this.mcParams = { n, t, startBal, avgGain, avgLoss, winRate, gainStdDev, lossStdDev };

      // Normal variates (Box–Muller) so a win is not always exactly the average win.
      const normal = () => {
        let u = 0, v = 0;
        while (!u) u = Math.random();
        while (!v) v = Math.random();
        return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
      };
      const wr = winRate / 100;
      const paths = [];
      for (let i = 0; i < n; i++) {
        let eq = startBal;
        const arr = [eq];
        for (let j = 0; j < t; j++) {
          const win = Math.random() < wr;
          // Wins stay positive and losses stay negative, as in FX Replay's additive model.
          eq += win
            ? Math.max(0, avgGain + normal() * gainStdDev)
            : -Math.max(0, avgLoss + normal() * lossStdDev);
          arr.push(eq);
        }
        paths.push(arr);
      }
      this.mcPaths = paths;
      this.render();
    });
  }

  _buildTooltip() {
    const tip = document.createElement('div');
    tip.id = 'fxr-tooltip';
    tip.className = 'fxr-chart-tip';
    tip.style.display = 'none';
    return tip;
  }

  _showTip(e, label, val) {
    if (!this._tooltip) return;
    const color = String(val).trim().startsWith('-') ? 'var(--down)' : 'var(--up)';
    this._tooltip.innerHTML = `<div style="color:var(--muted);font-size:10.5px;margin-bottom:2px;">${esc(label)}</div><div style="font-weight:700;color:${color};">${esc(val)}</div>`;
    this._tooltip.style.display = 'block';
    const x = Math.min(window.innerWidth - 220, e.clientX + 12);
    const y = Math.max(8, e.clientY - 48);
    this._tooltip.style.left = `${x}px`;
    this._tooltip.style.top = `${y}px`;
  }

  _hideTip() {
    if (this._tooltip) this._tooltip.style.display = 'none';
  }

  _bindChartInteractivity(main) {
    // 1. Equity area crosshair + tooltip
    main.querySelectorAll('.fxr-equity-svg').forEach((svg) => {
      const line = svg.querySelector('.fxr-crosshair');
      const dot = svg.querySelector('.fxr-crosshair-dot');
      svg.querySelectorAll('.fxr-eq-hit').forEach((hit) => {
        const show = (e) => {
          const cx = hit.dataset.cx;
          const cy = hit.dataset.cy;
          if (line) { line.setAttribute('x1', cx); line.setAttribute('x2', cx); line.setAttribute('opacity', '0.85'); }
          if (dot) { dot.setAttribute('cx', cx); dot.setAttribute('cy', cy); dot.setAttribute('opacity', '1'); }
          this._showTip(e, `Trade #${hit.dataset.idx}`, `$${hit.dataset.val}`);
        };
        hit.addEventListener('pointerenter', show);
        hit.addEventListener('pointermove', show);
        hit.addEventListener('click', show);
      });
      svg.addEventListener('pointerleave', () => {
        if (line) line.setAttribute('opacity', '0');
        if (dot) dot.setAttribute('opacity', '0');
        this._hideTip();
      });
    });

    // 2. Multi-line simulator crosshair + tooltip
    main.querySelectorAll('.fxr-sim-svg').forEach((svg) => {
      const line = svg.querySelector('.fxr-sim-crosshair');
      svg.querySelectorAll('.fxr-sim-hit').forEach((hit) => {
        const show = (e) => {
          const cx = hit.dataset.cx;
          if (line) { line.setAttribute('x1', cx); line.setAttribute('x2', cx); line.setAttribute('opacity', '0.85'); }
          this._showTip(e, hit.dataset.xlabel, hit.dataset.summary);
        };
        hit.addEventListener('pointerenter', show);
        hit.addEventListener('pointermove', show);
        hit.addEventListener('click', show);
      });
      svg.addEventListener('pointerleave', () => {
        if (line) line.setAttribute('opacity', '0');
        this._hideTip();
      });
    });

    // 3. Generic bar / radar / donut hit targets
    const bindTip = (selector, getLabel, getVal) => {
      main.querySelectorAll(selector).forEach((el) => {
        const show = (e) => this._showTip(e, getLabel(el), getVal(el));
        el.setAttribute('tabindex', '0');
        el.setAttribute('role', 'img');
        el.setAttribute('aria-label', `${getLabel(el)}: ${getVal(el)}`);
        const at = () => { const r = el.getBoundingClientRect(); return { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }; };
        el.addEventListener('pointerenter', (e) => { el.classList.add('is-active'); show(e); });
        el.addEventListener('pointermove', show);
        el.addEventListener('click', show);
        el.addEventListener('pointerleave', () => { el.classList.remove('is-active'); this._hideTip(); });
        el.addEventListener('focus', () => { el.classList.add('is-active'); show(at()); });
        el.addEventListener('blur', () => { el.classList.remove('is-active'); this._hideTip(); });
        el.addEventListener('keydown', (e) => { if (e.key === 'Escape') this._hideTip(); });
      });
    };

    bindTip('.fxr-bar-hit', (el) => el.dataset.label, (el) => el.dataset.val);
    bindTip('.fxr-donut-seg', (el) => `${el.dataset.label} Side`, (el) => el.dataset.pct);
    bindTip('.fxr-radar-pt', (el) => `${el.dataset.label} Session`, (el) => el.dataset.val);
  }
}
