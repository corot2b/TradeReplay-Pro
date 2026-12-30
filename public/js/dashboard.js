// Backframe — Backtesting Dashboard & Analytics Suite
import {
  equityAreaSvg, profitFactorRingSvg, donutSvg, radarSvg,
  bilateralBarSvg, divergingRowsSvg, multiLineSimSvg, SIM_PALETTE,
} from './fxr-charts.js';
import { computeMetrics } from './metrics.js';
import { PaperAccount } from './paper.js';
import { evaluatePropChallenge } from './prop-challenge.js';
import { chartModeNow, setChartMode } from './chart-mode.js';
import { displayTicker } from './datafeed.js';
import { notifySync, registerFlushHook } from './util.js';
import { getCurrentUser, logoutAccount, openLoginModal, exportWorkspaceSnapshot, importWorkspaceSnapshot, isBackendActive } from './backend-sync.js';
import { effectiveApiBase } from './env.js';
import { workspaceStorageStatus } from './workspace-storage.js';
import { askConfirm } from './confirm-dialog.js';
import {
  defaultFilters, formatHoldDuration, computeActivityStreak,
  collectOverviewData, filterAnalyticsTrades, buildTradesCsv, buildSummaryShareText,
} from './dash-filters.js';
import {
  renderOverviewHtml, renderSessionDetailHtml, renderAnalyticsFilterBarHtml,
  renderPerformanceTabHtml, renderDrawdownTabHtml, renderEducationHtml,
} from './dash-views.js';
import { computeReadinessReport, defaultReadinessRules, normalizeReadinessRules } from './readiness.js';
import { renderReadinessTabHtml } from './readiness-view.js';
import { getAiStatus, sendAiImproveChat, buildAnalyticsAiContext, renderAnalyticsAiHtml } from './ai-improve.js';
import { bindAccountSettingsEvents, getActiveProfileDisplay, renderAccountSettingsHtml } from './account-settings.js';
import { JournalController } from './journal-view.js';
import { normalizeEntry as normalizeJournalEntry } from './journal-core.js';

const SESSIONS_KEY = 'tradereplay.sessions';
const STRATEGIES_KEY = 'tradereplay.strategies';
const JOURNAL_KEY = 'tradereplay.journal';
const ACCOUNTS_KEY = 'tradereplay.mt5Accounts';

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
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.66 0-1.25.4-1.51 1z"/>',
  theme: '<circle cx="12" cy="12" r="9"/><path d="M12 3v18a9 9 0 0 0 0-18z" fill="currentColor" stroke="none"/>',
  fullscreen: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none"/>',
  arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  chevLeft: '<path d="M15 6l-6 6 6 6"/>',
  chevRight: '<path d="M9 6l6 6-6 6"/>',
  chevDown: '<path d="M6 9l6 6 6-6"/>',
  chevUp: '<path d="M6 15l6-6 6 6"/>',
  dashboard: '<rect x="3" y="3" width="8" height="8" rx="1.8"/><rect x="13" y="3" width="8" height="8" rx="1.8"/><rect x="3" y="13" width="8" height="8" rx="1.8"/><rect x="13" y="13" width="8" height="8" rx="1.8"/>',
  live: '<circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/><path d="M16.24 7.76a6 6 0 0 1 0 8.48M7.76 16.24a6 6 0 0 1 0-8.48M19.07 4.93a10 10 0 0 1 0 14.14M4.93 19.07a10 10 0 0 1 0-14.14"/>',
  sessions: '<path d="M12 3L3 8l9 5 9-5-9-5z"/><path d="M3 13l9 5 9-5"/><path d="M3 18l9 5 9-5"/>',
  trades: '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>',
  analytics: '<path d="M4 19V5M4 19h16M8 15l4-5 3 3 5-6"/>',
  strategies: '<circle cx="12" cy="12" r="9"/><polygon points="10 14 14 10 16 16 10 14" fill="currentColor" stroke="none"/>',
  journal: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
  book: '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
  performance: '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
  drawdown: '<path d="M3 7l6 6 4-4 8 8"/><path d="M15 17h6v-6"/>',
  simulation: '<path d="M2 12h4l2.5-6 5 12 2.5-6H22"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trophy: '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6M18 9h1.5a2.5 2.5 0 0 0 0-5H18M4 22h16M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20 7 22M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20 17 22M18 2H6v7a6 6 0 0 0 12 0V2z"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
  flame: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4h6v2"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/>',
  home: '<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  bars: '<path d="M5 20v-5M10 20V5M15 20v-9M20 20v-4"/>',
  clock: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2"/><path d="M9 2h6"/>',
  award: '<circle cx="12" cy="8" r="5.5"/><path d="M15.4 12.6 16.5 21l-4.5-2.5L7.5 21l1.1-8.4"/>',
  calendar: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 9h18"/>',
  wallet: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M16 12h4"/>',
  filter: '<polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>',
  dollar: '<line x1="12" y1="2" x2="12" y2="22"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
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
    this.analyticsTab = 'performance'; // performance | drawdown | simulation | ai
    this.aiStatus = null;
    this.aiMessages = [];
    this.aiBusy = false;
    this.sessions = loadList(SESSIONS_KEY, []);
    this.sessions.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    this.reconcileAllSessions();
    this._onCheckpoint = () => this.checkpoint();
    document.addEventListener('visibilitychange', this._onCheckpoint);
    window.addEventListener('pagehide', this._onCheckpoint);
    window.addEventListener('beforeunload', this._onCheckpoint);
    registerFlushHook(this._onCheckpoint);
    this._checkpointTimer = setInterval(this._onCheckpoint, 15000);
    this.activeSessionId = this.sessions[0]?.id || null;
    this.strategies = loadList(STRATEGIES_KEY, DEFAULT_STRATEGIES);
    this.journal = loadList(JOURNAL_KEY, []);
    this.journalCtrl = new JournalController({
      getEntries: () => this.journal,
      saveEntries: (next) => {
        this.journal = Array.isArray(next) ? next : [];
        saveList(JOURNAL_KEY, this.journal);
      },
      getStrategies: () => this.strategies,
      askConfirmFn: (opts) => askConfirm(opts),
    });
    this.calDate = new Date();
    this.mcPaths = null;
    this.mcParams = null;
    this.slScenarios = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60];
    this.slHidden = new Set();
    this.slFocus = null;
    this.rrScenarios = [1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0];
    this.rrHidden = new Set();
    this.rrFocus = null;

    // Dashboard overview, session, filter & chart view states
    this.overviewScope = 'selected';
    this.overviewRange = 'lifetime';
    this.sessionSearch = '';
    this.sessionFilterType = 'all';
    this.sessionSort = 'newest';
    this.expandedSessions = new Set();
    this.sessionPage = 1;
    this.sessionRowsPerPage = 5;
    this.editingDesc = false;
    this.tradesSearch = '';
    this.tradesSide = 'all';
    this.tradesOutcome = 'all';
    this.filtersOpen = false;
    this.filters = defaultFilters();
    this.draftFilters = defaultFilters();
    this.beThreshold = 0;
    this.pnlGranularity = 'all';
    this.pnlZoom = 0;
    this.timeMetric = 'pnl';
    this.monthMetric = 'accum';
    this.monthBase = 'initial';
    this.monthYear = new Date().getFullYear();
    this.ddUnit = '%';
    this.ddHelpOpen = false;
    this.railCollapsed = false;
    this.mobileRailOpen = false;
    this.readinessUi = { rulesOpen: false, expandedBucket: null };
    try {
      const savedRules = JSON.parse(localStorage.getItem('tradereplay.readinessRules') || 'null');
      this.readinessRules = savedRules ? normalizeReadinessRules(savedRules) : defaultReadinessRules();
    } catch {
      this.readinessRules = defaultReadinessRules();
    }

    this.el = this._buildRoot();
    document.body.appendChild(this.el);
    this.modal = this._buildModal();
    document.body.appendChild(this.modal);
    this.editModal = this._buildEditModal();
    document.body.appendChild(this.editModal);
    this.accountModal = this._buildAccountModal();
    document.body.appendChild(this.accountModal);
    this.promptModal = this._buildPromptModal();
    document.body.appendChild(this.promptModal);
    this._tooltip = this._buildTooltip();
    document.body.appendChild(this._tooltip);
    this.render();
    if (this.mode === 'live') this.startMt5Poll();

    this.onChartMode = (e) => {
      const mode = e.detail?.mode;
      if (mode === this.mode || (mode !== 'live' && mode !== 'backtest')) return;
      this.mode = mode;
      this.rail = mode === 'live' ? 'live' : 'testing';
      this.subtab = 'dashboard';
      this.analyticsTab = 'performance';
      this.render();
      if (mode === 'live') this.startMt5Poll(); else this.stopMt5Poll();
    };
    document.addEventListener('tradereplay:chartmode', this.onChartMode);
    this._onImgError = (e) => {
      if (e.target && e.target.tagName === 'IMG') e.target.hidden = true;
    };
    this.el.addEventListener('error', this._onImgError, true);
  }

  _buildRoot() {
    const el = document.createElement('section');
    el.id = 'dashboard-overlay';
    el.className = 'dash-overlay';
    el.setAttribute('aria-label', 'Backframe Backtesting Platform');
    const prof = getActiveProfileDisplay();
    const user = prof.user;
    const avatarInner = prof.avatarUrl
      ? `<img class="fxr-avatar-img" src="${esc(prof.avatarUrl)}" alt="${esc(prof.displayName)}">`
      : esc(prof.initial);
    const userHead = user
      ? `<div class="fxr-profile-user"><b>${esc(prof.displayName)}</b><small>@${esc(user.username)}</small></div>`
      : `<div class="fxr-profile-user"><b>${esc(prof.displayName)}</b><small>Not signed in</small></div>`;
    const authBtn = user
      ? `<button type="button" data-rail="settings">Account settings</button>
         <button type="button" data-fxr-act="logout" class="fxr-logout-btn">Log out</button>`
      : `<button type="button" data-fxr-act="login">Log in</button>
         <button type="button" data-fxr-act="signup">Create account</button>`;

    const navLink = (rail, label, subtab = '') => {
      const subAttr = subtab ? `data-subtab="${subtab}"` : '';
      return `<button type="button" class="bf-topnav-link" data-rail="${rail}" ${subAttr}>${label}</button>`;
    };
    const drawerBtn = (id, ico, label, subtab = '') => {
      const subAttr = subtab ? `data-subtab="${subtab}"` : '';
      return `<button type="button" class="fxr-rail-btn" data-rail="${id}" ${subAttr} title="${label}">${svgIcon(ico, 16)}<span>${label}</span></button>`;
    };

    el.innerHTML = `
      <header class="bf-topbar">
        <div class="bf-topbar-left">
          <button type="button" class="fxr-icon-btn bf-mobile-menu-btn" id="fxr-rail-toggle" aria-label="Open navigation menu" title="Menu">${svgIcon('menu', 18)}</button>
          <button type="button" class="bf-brand-btn" data-rail="testing" data-subtab="dashboard" aria-label="Backframe Home">
            <img src="logo-mark.svg" alt="Backframe" class="brand-logo" width="24" height="24">
            <span>Backframe</span>
          </button>
        </div>
        <nav class="bf-topnav" aria-label="Primary navigation">
          ${navLink('testing', 'Desk', 'dashboard')}
          ${navLink('testing', 'Sessions', 'sessions')}
          ${navLink('testing', 'Trades', 'trades')}
          ${navLink('testing', 'Analytics', 'analytics')}
          ${navLink('strategies', 'Strategies')}
          ${navLink('journal', 'Journal')}
          ${navLink('prop', 'Prop Firm')}
        </nav>
        <div class="bf-topbar-right">
          ${user ? '' : `<button type="button" class="bf-auth-link" data-fxr-act="login">Log in</button>`}
          <button type="button" class="fxr-icon-btn bf-top-ico" data-rail="education" aria-label="Guides" title="Guides">${svgIcon('book', 15)}</button>
          <button type="button" class="fxr-icon-btn bf-top-ico" data-rail="settings" aria-label="Settings" title="Settings">${svgIcon('settings', 15)}</button>
          <button type="button" class="fxr-icon-btn bf-top-ico" data-fxr-act="theme" aria-label="Toggle theme" title="Toggle Theme">${svgIcon('theme', 15)}</button>
          <details class="fxr-profile">
            <summary class="fxr-avatar" aria-label="Account and workspace mode" title="Account & mode">${avatarInner}</summary>
            <nav aria-label="Account mode">
              ${userHead}
              <button type="button" data-acct-mode="backtest" aria-label="Backtesting mode" ${this.mode === 'backtest' ? 'aria-current="true"' : ''}>Backtesting</button>
              <button type="button" data-acct-mode="live" aria-label="Live Trade mode" ${this.mode === 'live' ? 'aria-current="true"' : ''}>Live Trade</button>
              <button type="button" data-rail="education">Guides</button>
              ${authBtn}
            </nav>
          </details>
          <button type="button" class="bf-chart-cta" data-fxr-act="chart"><span>Open Chart</span>${svgIcon('arrowRight', 13)}</button>
        </div>
      </header>
      <aside class="fxr-rail bf-drawer" aria-label="Mobile navigation">
        <div class="fxr-rail-group">
          <div class="bf-rail-section">Workspace</div>
          ${drawerBtn('testing', 'dashboard', 'Desk', 'dashboard')}
          ${drawerBtn('testing', 'sessions', 'Sessions', 'sessions')}
          ${drawerBtn('testing', 'trades', 'Trades', 'trades')}
          ${drawerBtn('testing', 'analytics', 'Analytics', 'analytics')}
          ${drawerBtn('live', 'live', 'Live Trade', 'dashboard')}
          ${drawerBtn('strategies', 'strategies', 'Strategies')}
          ${drawerBtn('journal', 'journal', 'Journal')}
          ${drawerBtn('prop', 'trophy', 'Prop Firm')}
        </div>
        <div class="fxr-rail-group fxr-rail-bottom">
          <div class="bf-rail-section">System</div>
          ${drawerBtn('education', 'book', 'Guides')}
          ${drawerBtn('settings', 'settings', 'Settings')}
        </div>
      </aside>
      <div class="fxr-rail-backdrop" id="fxr-rail-backdrop"></div>
      <main class="fxr-main" id="fxr-main"></main>
    `;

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

      if (e.target.closest('#fxr-rail-toggle')) {
        this.mobileRailOpen = !this.mobileRailOpen;
        el.classList.toggle('mobile-rail-open', this.mobileRailOpen);
        return;
      }
      if (e.target.id === 'fxr-rail-backdrop') {
        this.mobileRailOpen = false;
        el.classList.remove('mobile-rail-open');
        return;
      }

      const modePick = e.target.closest('[data-acct-mode]');
      if (modePick && profile.contains(modePick)) {
        this.mode = modePick.dataset.acctMode;
        this.rail = this.mode === 'live' ? 'live' : 'testing';
        this.subtab = 'dashboard';
        this.analyticsTab = 'performance';
        setChartMode(this.mode);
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
        if (r === 'live' && this.mode !== 'live') {
          this.mode = 'live';
          setChartMode('live');
          this.startMt5Poll();
        } else if (r === 'testing' && this.mode !== 'backtest') {
          this.mode = 'backtest';
          setChartMode('backtest');
          this.stopMt5Poll();
        }
        if (railBtn.dataset.subtab) this.subtab = railBtn.dataset.subtab;
        this.mobileRailOpen = false;
        el.classList.remove('mobile-rail-open');
        this._syncRailAria();
        this.render();
        this.animatePage();
        return;
      }

      const tab = e.target.closest('[data-subtab], [data-seg]');
      if (tab) {
        if (tab.classList.contains('on')) return;
        const group = tab.parentElement;
        const from = group.querySelector('.on')?.getBoundingClientRect();
        const scroll = group.scrollLeft;
        const attr = tab.hasAttribute('data-seg') ? 'data-seg' : 'data-subtab';
        this[attr === 'data-seg' ? 'analyticsTab' : 'subtab'] = tab.getAttribute(attr);
        this.render();
        const selected = el.querySelector(`[${attr}].on`);
        if (selected) {
          selected.parentElement.scrollLeft = scroll;
          selected.focus({ preventScroll: true });
          const main = el.querySelector('#fxr-main');
          main.scrollTop = 0;
          if (from && matchMedia('(prefers-reduced-motion: no-preference)').matches) {
            const to = selected.getBoundingClientRect();
            selected.style.setProperty('--glass-x', `${from.left - to.left}px`);
            selected.style.setProperty('--glass-scale', from.width / Math.max(1, to.width));
            selected.classList.add('fxr-glide');
            this.animatePage();
            selected.addEventListener('animationend', () => selected.classList.remove('fxr-glide'), { once: true });
          }
        }
        return;
      }

      const act = e.target.closest('[data-fxr-act]')?.dataset.fxrAct;
      if (act === 'logout') { logoutAccount(); return; }
      if (act === 'login') { openLoginModal('login'); return; }
      if (act === 'signup') { openLoginModal('signup'); return; }
      if (act === 'chart') {
        if (this.mode === 'backtest' && !this.running) {
          this.running = this.sessions.find((x) => x.id === this.activeSessionId) || this.sessions[0] || null;
          if (this.running) this.checkpoint();
        }
        this.hide(); this._animateChartReturn(); this.onOpenChart?.(); return;
      }
      if (act === 'add-account') { this.openAccountModal(); return; }
      const syncAccount = e.target.closest('[data-account-sync]')?.dataset.accountSync;
      if (syncAccount) { this.openAccountModal(this.accounts.find((a) => a.id === syncAccount) || null); return; }
      const dropAccount = e.target.closest('[data-remove-account]')?.dataset.removeAccount;
      if (dropAccount) { this._removeAccount(dropAccount); return; }
      if (act === 'new-backtest') { this.openModal('backtest'); return; }
      if (act === 'new-prop') { this.openModal('prop'); return; }
      if (act === 'theme') { document.getElementById('theme-btn')?.click(); return; }
      if (act === 'fullscreen') { document.getElementById('fullscreen-btn')?.click(); return; }
      if (act === 'cal-prev') { this.calDate = new Date(this.calDate.getFullYear(), this.calDate.getMonth() - 1, 1); this.render(); return; }
      if (act === 'cal-next') { this.calDate = new Date(this.calDate.getFullYear(), this.calDate.getMonth() + 1, 1); this.render(); return; }

      const launch = e.target.closest('[data-launch]')?.dataset.launch;
      if (launch) {
        const s = this.sessions.find((x) => x.id === launch);
        if (s) {
          this.activeSessionId = s.id;
          this.running = s;
          this.hide();
          this._animateChartReturn();
          this.onLaunchSession?.(s);
          this.checkpoint();
        }
        return;
      }

      const sessToggle = e.target.closest('[data-sess-toggle]')?.dataset.sessToggle;
      if (sessToggle) {
        if (this.expandedSessions.has(sessToggle)) this.expandedSessions.delete(sessToggle);
        else this.expandedSessions.add(sessToggle);
        this.render();
        return;
      }

      const sessAna = e.target.closest('[data-sess-analytics]')?.dataset.sessAnalytics;
      if (sessAna) {
        this.activeSessionId = sessAna;
        this.subtab = 'analytics';
        this.filters = { ...defaultFilters(), scopeMode: 'custom', sessionIds: [sessAna] };
        this.draftFilters = { ...this.filters };
        this.render();
        return;
      }

      const sessEdit = e.target.closest('[data-sess-edit]')?.dataset.sessEdit;
      if (sessEdit) { this.openEditModal(sessEdit); return; }

      const sessDup = e.target.closest('[data-sess-dup]')?.dataset.sessDup;
      if (sessDup) { this._duplicateSession(sessDup); return; }

      const delSess = e.target.closest('[data-del-session]')?.dataset.delSession;
      if (delSess) {
        this.sessions = this.sessions.filter((x) => x.id !== delSess);
        saveList(SESSIONS_KEY, this.sessions);
        try {
          localStorage.removeItem(`tradereplay.replayPaper_${delSess}`);
          notifySync(`replayPaper_${delSess}`, null);
        } catch {}
        if (this.running?.id === delSess) this.running = null;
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
        this.sessionPage = 1;
        this.editingDesc = false;
        this.render();
      }
    });

    return el;
  }

  _syncRailAria() {
    this.el.querySelectorAll('.bf-topnav [data-rail], .fxr-rail [data-rail], .bf-topbar-right [data-rail]').forEach((b) => {
      const matchRail = b.dataset.rail === this.rail;
      const matchSub = !b.dataset.subtab || b.dataset.subtab === this.subtab;
      if (matchRail && matchSub) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
  }

  _syncHeaderAvatar() {
    const prof = getActiveProfileDisplay();
    const sum = this.el.querySelector('.fxr-avatar');
    if (sum) {
      sum.innerHTML = prof.avatarUrl
        ? `<img class="fxr-avatar-img" src="${esc(prof.avatarUrl)}" alt="${esc(prof.displayName)}">`
        : esc(prof.initial);
    }
    const nameEl = this.el.querySelector('.fxr-profile-user b');
    if (nameEl) nameEl.textContent = prof.displayName;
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
        <div class="dash-field-row" id="fxr-prop-fields" hidden>
          <label class="dash-field">Profit target (%)<input name="targetPct" type="number" min="1" max="100" step="0.5" value="8"></label>
          <label class="dash-field">Max drawdown (%)<input name="maxDrawdownPct" type="number" min="1" max="100" step="0.5" value="10"></label>
        </div>
        <div class="dash-field-row">
          <label class="dash-field">Strategy<select name="strategy" required></select></label>
          <label class="dash-field">New strategy (optional)<input name="strategyNew" maxlength="60" placeholder="Or type a new one" autocomplete="off"></label>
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
        <label class="dash-field">Description<input name="description" maxlength="200" placeholder="Optional session rules or notes" autocomplete="off"></label>
        <details class="fxr-more-opts">
          <summary>More options (Leverage &amp; Margin)</summary>
          <div class="fxr-more-body">
            <label class="fxr-chk-row"><input type="checkbox" name="enforceMargin"><span>Enforce leverage &amp; margin limit</span></label>
            <label class="dash-field">Leverage (1:x)<input name="leverage" type="number" min="1" max="500" step="1" value="100"></label>
          </div>
        </details>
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
      const mode = String(fd.get('mode') || 'backtest');
      const s = {
        id: `sess-${Date.now()}`,
        name: String(fd.get('name')).trim(),
        symbol: String(fd.get('symbol')).trim().toUpperCase(),
        tf: String(fd.get('tf') || ''),
        balance: Math.max(100, Number(fd.get('balance')) || 50000),
        mode,
        targetPct: mode === 'prop' ? Math.max(1, Number(fd.get('targetPct')) || 8) : undefined,
        maxDrawdownPct: mode === 'prop' ? Math.max(1, Number(fd.get('maxDrawdownPct')) || 10) : undefined,
        strategy,
        description: String(fd.get('description')).trim(),
        startDate: String(fd.get('startDate') || ''),
        endDate: endMode === 'custom' ? String(fd.get('endDate') || '') : '',
        endMode,
        enforceMargin: Boolean(form.elements.enforceMargin?.checked),
        leverage: Math.min(500, Math.max(1, Number(fd.get('leverage')) || 100)),
        createdAt: Date.now(),
      };
      this.sessions.unshift(s);
      this.activeSessionId = s.id;
      saveList(SESSIONS_KEY, this.sessions);
      m.hidden = true;
      this.running = s;
      this.hide();
      this.onLaunchSession?.(s);
      this.checkpoint();
    });
    return m;
  }

  _buildEditModal() {
    const m = document.createElement('div');
    m.className = 'dash-modal-backdrop';
    m.hidden = true;
    m.innerHTML = `
      <form class="dash-modal session-modal" id="fxr-edit-form">
        <h2>Session Settings</h2>
        <input type="hidden" name="id">
        <label class="dash-field">Session name<input name="name" required maxlength="80"></label>
        <div class="dash-field-row">
          <label class="dash-field">Starting balance ($)<input name="balance" type="number" min="100" step="100" required></label>
          <label class="dash-field">Strategy<input name="strategy" maxlength="60"></label>
        </div>
        <div class="dash-field-row">
          <label class="dash-field">Mode
            <select name="mode">
              <option value="backtest">Backtesting</option>
              <option value="prop">Prop Firm Challenge</option>
            </select>
          </label>
          <label class="dash-field">End Mode
            <select name="endMode">
              <option value="automatic">Automatic</option>
              <option value="custom">Custom</option>
            </select>
          </label>
        </div>
        <div class="dash-field-row" id="fxr-edit-prop-row">
          <label class="dash-field">Prop Profit Target (%)<input name="targetPct" type="number" min="1" max="100" step="0.5"></label>
          <label class="dash-field">Prop Max Drawdown (%)<input name="maxDrawdownPct" type="number" min="1" max="100" step="0.5"></label>
        </div>
        <div class="dash-field-row">
          <label class="dash-field">Start date<input name="startDate" type="datetime-local"></label>
          <label class="dash-field">End date<input name="endDate" type="datetime-local"></label>
        </div>
        <label class="dash-field">Description<textarea name="description" rows="3" maxlength="300"></textarea></label>
        <div class="dash-field-row">
          <label class="fxr-chk-row"><input type="checkbox" name="enforceMargin"><span>Enforce leverage &amp; margin</span></label>
          <label class="dash-field">Leverage (1:x)<input name="leverage" type="number" min="1" max="500" step="1" value="100"></label>
        </div>
        <div class="fxr-form-actions">
          <button type="button" class="fxr-pill-dark" data-edit-cancel>Cancel</button>
          <button type="submit" class="fxr-pill-blue">Save settings</button>
        </div>
      </form>
    `;
    const form = m.querySelector('#fxr-edit-form');
    m.addEventListener('click', (e) => { if (e.target === m) m.hidden = true; });
    m.querySelector('[data-edit-cancel]').addEventListener('click', () => { m.hidden = true; });
    form.elements.mode.addEventListener('change', () => {
      m.querySelector('#fxr-edit-prop-row').hidden = form.elements.mode.value !== 'prop';
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      const id = String(fd.get('id'));
      const s = this.sessions.find((x) => x.id === id);
      if (!s) { m.hidden = true; return; }
      s.name = String(fd.get('name')).trim() || s.name;
      s.balance = Math.max(100, Number(fd.get('balance')) || s.balance);
      s.strategy = String(fd.get('strategy')).trim();
      s.mode = String(fd.get('mode') || 'backtest');
      s.endMode = String(fd.get('endMode') || 'automatic');
      if (s.mode === 'prop') {
        s.targetPct = Math.max(1, Number(fd.get('targetPct')) || 8);
        s.maxDrawdownPct = Math.max(1, Number(fd.get('maxDrawdownPct')) || 10);
      }
      s.startDate = String(fd.get('startDate') || s.startDate || '');
      s.endDate = s.endMode === 'custom' ? String(fd.get('endDate') || s.endDate || '') : '';
      s.description = String(fd.get('description')).trim();
      s.enforceMargin = Boolean(form.elements.enforceMargin?.checked);
      s.leverage = Math.min(500, Math.max(1, Number(fd.get('leverage')) || 100));
      try {
        const rk = `tradereplay.replayPaper_${s.id}`;
        const raw = localStorage.getItem(rk);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            parsed.settings = { ...(parsed.settings || {}), enforceMargin: s.enforceMargin, leverage: s.leverage };
            localStorage.setItem(rk, JSON.stringify(parsed));
            notifySync(`replayPaper_${s.id}`, parsed);
          }
        }
      } catch { /* ignore invalid saved replay cache */ }
      s.updatedAt = Date.now();
      saveList(SESSIONS_KEY, this.sessions);
      m.hidden = true;
      this.render();
    });
    return m;
  }

  openEditModal(id) {
    const s = this.sessions.find((x) => x.id === id);
    if (!s) return;
    const f = this.editModal.querySelector('#fxr-edit-form');
    f.elements.id.value = s.id;
    f.elements.name.value = s.name || '';
    f.elements.balance.value = s.balance || 50000;
    f.elements.strategy.value = s.strategy || '';
    f.elements.mode.value = s.mode || 'backtest';
    f.elements.endMode.value = s.endMode || 'automatic';
    f.elements.targetPct.value = s.targetPct || 8;
    f.elements.maxDrawdownPct.value = s.maxDrawdownPct || 10;
    f.elements.startDate.value = s.startDate ? String(s.startDate).slice(0, 16) : '';
    f.elements.endDate.value = s.endDate ? String(s.endDate).slice(0, 16) : '';
    f.elements.description.value = s.description || '';
    if (f.elements.enforceMargin) f.elements.enforceMargin.checked = Boolean(s.enforceMargin);
    if (f.elements.leverage) f.elements.leverage.value = s.leverage || 100;
    this.editModal.querySelector('#fxr-edit-prop-row').hidden = (s.mode || 'backtest') !== 'prop';
    this.editModal.hidden = false;
  }

  _duplicateSession(id) {
    const orig = this.sessions.find((x) => x.id === id);
    if (!orig) return;
    const copy = {
      ...orig,
      id: `sess-${Date.now()}`,
      name: `${orig.name} (Copy)`,
      trades: [],
      days: {},
      months: {},
      chartMs: 0,
      replaySeconds: 0,
      cursor: undefined,
      replayStep: undefined,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.sessions.unshift(copy);
    this.activeSessionId = copy.id;
    saveList(SESSIONS_KEY, this.sessions);
    this.render();
  }

  _buildPromptModal() {
    const m = document.createElement('div');
    m.className = 'dash-modal-backdrop';
    m.hidden = true;
    m.innerHTML = `
      <form class="dash-modal" id="fxr-prompt-form">
        <h2 id="fxr-prompt-title">Input</h2>
        <p class="fxr-muted" id="fxr-prompt-desc" style="margin:0;"></p>
        <input id="fxr-prompt-input" autocomplete="off" style="background:var(--bg);border:1px solid var(--border);color:var(--text-strong);border-radius:8px;padding:9px 11px;font-size:13px;">
        <textarea id="fxr-prompt-area" rows="6" readonly hidden style="background:var(--bg);border:1px solid var(--border);color:var(--text-strong);border-radius:8px;padding:9px 11px;font-size:12px;font-family:var(--num,monospace);"></textarea>
        <div class="fxr-form-actions">
          <button type="button" class="fxr-pill-dark" data-prompt-cancel>Close</button>
          <button type="submit" class="fxr-pill-blue" id="fxr-prompt-ok">Save</button>
        </div>
      </form>
    `;
    m.addEventListener('click', (e) => { if (e.target === m) m.hidden = true; });
    m.querySelector('[data-prompt-cancel]').addEventListener('click', () => { m.hidden = true; });
    m.querySelector('#fxr-prompt-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const cb = this._promptOnSubmit;
      const val = m.querySelector('#fxr-prompt-input').value;
      m.hidden = true;
      this._promptOnSubmit = null;
      if (cb) cb(val);
    });
    return m;
  }

  _openPrompt({ title, desc = '', defaultValue = '', readOnlyText = null, okText = 'Confirm', onConfirm }) {
    const m = this.promptModal;
    m.querySelector('#fxr-prompt-title').textContent = title;
    m.querySelector('#fxr-prompt-desc').textContent = desc;
    const inp = m.querySelector('#fxr-prompt-input');
    const area = m.querySelector('#fxr-prompt-area');
    const okBtn = m.querySelector('#fxr-prompt-ok');
    if (readOnlyText != null) {
      inp.hidden = true;
      area.hidden = false;
      area.value = readOnlyText;
      okBtn.textContent = okText;
    } else {
      inp.hidden = false;
      area.hidden = true;
      inp.value = defaultValue;
      okBtn.textContent = okText;
    }
    this._promptOnSubmit = onConfirm || null;
    m.hidden = false;
    requestAnimationFrame(() => (readOnlyText != null ? area : inp).focus());
  }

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
    const value = Number(form.elements.balance.value);
    for (const b of form.querySelectorAll('[data-balance]')) {
      const v = b.dataset.balance;
      b.classList.toggle('on', v === 'custom' ? !['10000', '50000', '100000', '250000'].includes(String(value)) : Number(v) === value);
    }
    return valid;
  }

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
      err.hidden = false;
      err.textContent = `Account saved on this device, but live sync needs Backframe's local server and a connector: ${e2.message}`;
      submit.disabled = false;
      this.render();
      return;
    }
    this._waitForSync(form, rec, status, err, submit);
  }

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
      } catch {}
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
        status.textContent = 'No connector reached Backframe yet. It must run on this PC: Python 3 is needed once (python.org/downloads), then press Sync broker again.';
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
      try { await fetch(this.apiUrl('api/mt5/account'), { method: 'DELETE', headers: { 'X-TradeReplay': '1' } }); } catch {}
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
    f.elements.tf.value = this.getTf?.() || '15m';
    this.modal.querySelector('#fxr-prop-fields').hidden = mode !== 'prop';
    const sel = f.elements.strategy;
    sel.replaceChildren(new Option('Select a strategy or create a new one', ''));
    for (const s of this.strategies) sel.append(new Option(s.name, s.name));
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

  _rawTradeId(trade, sessionId = null) {
    if (trade?.rawId !== undefined && trade?.rawId !== null && String(trade.rawId) !== '') {
      return String(trade.rawId);
    }
    const id = String(trade?.id ?? '');
    if (sessionId && id.startsWith(`${sessionId}:`)) return id.slice(sessionId.length + 1);
    return id;
  }

  _tradeFingerprint(t) {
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

  _mergeTradeIntoSession(s, trade) {
    const pnl = Number(trade?.pnl);
    if (!s || trade?.pnl == null || String(trade.pnl).trim() === '' || !Number.isFinite(pnl)) return false;
    const sourceId = this._rawTradeId(trade, s.id);
    const rawId = sourceId || `t${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const fp = this._tradeFingerprint({ ...trade, pnl });
    const list = (s.trades ??= []);
    const dup = list.some((x) => {
      const xRaw = this._rawTradeId(x, s.id);
      return sourceId && xRaw ? xRaw === sourceId : this._tradeFingerprint(x) === fp;
    });
    if (dup) return false;
    list.push({
      id: `${s.id}:${rawId}`,
      rawId,
      sessionId: s.id,
      symbol: trade.symbol,
      side: trade.side,
      qty: trade.qty,
      entry: trade.entry,
      exit: trade.exit,
      pnl,
      pnlPct: trade.pnlPct ?? null,
      entryTime: trade.entryTime,
      exitTime: trade.exitTime,
      risk: trade.risk ?? null,
      maeR: trade.maeR ?? null,
      mfeR: trade.mfeR ?? null,
      tags: Array.isArray(trade.tags) ? [...trade.tags] : [],
      strategy: trade.strategy || s.strategy || '',
      reason: trade.reason,
    });
    return true;
  }

  reconcileSessionTrades(s) {
    if (!s?.id) return false;
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem(`tradereplay.replayPaper_${s.id}`) || 'null'); } catch { raw = null; }
    const savedTrades = Array.isArray(raw?.trades) ? raw.trades : [];
    if (!savedTrades.length) return false;
    let added = false;
    for (const tr of savedTrades) {
      if (this._mergeTradeIntoSession(s, tr)) added = true;
    }
    if (added) {
      s.trades.sort((a, b) => (Number(a.exitTime) || 0) - (Number(b.exitTime) || 0));
      s.updatedAt = Math.max(Number(s.updatedAt) || 0, Date.now());
    }
    return added;
  }

  reconcileAllSessions() {
    let changed = false;
    for (const s of this.sessions) {
      if (this.reconcileSessionTrades(s)) changed = true;
    }
    if (changed) saveList(SESSIONS_KEY, this.sessions);
    return changed;
  }

  recordTrade(trade, opts = {}) {
    // Selection only controls the report. Only the account owning the fill
    // may append to a saved session, even while the dashboard is hidden.
    const targetId = opts.sessionId ?? trade?.sessionId;
    const s = targetId ? this.sessions.find((x) => String(x.id) === String(targetId)) : null;
    if (!s) return;
    const added = this._mergeTradeIntoSession(s, trade);
    if (!added) return;
    s.updatedAt = Date.now();
    saveList(SESSIONS_KEY, this.sessions);
    if (!this.el.hidden) this.render();
  }

  checkpoint() {
    if (globalThis.__trLoggingOut) return;
    const s = this.running;
    if (!s) return;
    const liveRef = this.sessions.find((x) => String(x.id) === String(s.id)) || s;
    const now = performance.now();
    if (this.since != null) {
      const ms = Math.round(now - this.since);
      liveRef.chartMs = (liveRef.chartMs || 0) + ms;
      const month = new Date().toISOString().slice(0, 7);
      (liveRef.months ??= {})[month] = (liveRef.months[month] || 0) + ms;
    }
    this.since = document.hidden ? null : now;
    const view = this.getView?.();
    if (view?.replay && view.session?.id === liveRef.id) {
      liveRef.cursor = view.replayCursor();
      liveRef.replayStep = view.replay?.step || liveRef.replayStep;
      liveRef.updatedAt = Date.now();
    }
    saveList(SESSIONS_KEY, this.sessions);
  }

  show(opts = null) {
    this.checkpoint();
    this.reconcileAllSessions();
    this.running = null;
    this.since = null;
    this.mode = chartModeNow();
    if (this.mode === 'live' && this.rail === 'testing') this.rail = 'live';
    else if (this.mode === 'backtest' && this.rail === 'live') this.rail = 'testing';
    if (opts?.rail) this.rail = opts.rail;
    if (opts?.subtab) this.subtab = opts.subtab;
    if (opts?.analyticsTab) this.analyticsTab = opts.analyticsTab;
    this._syncRailAria();
    this.render();
    this.el.hidden = false;
    if (this.mode === 'live') this.startMt5Poll();
  }

  openAnalytics() {
    const rail = this.mode === 'live' ? 'live' : 'testing';
    this.show({ rail, subtab: 'analytics', analyticsTab: 'performance' });
  }

  hide() { this.el.hidden = true; if (this.mode !== 'live') this.stopMt5Poll(); }

  activeSession() {
    if (this.running) {
      return this.sessions.find((x) => String(x.id) === String(this.running.id)) || this.running;
    }
    return this.sessions.find((x) => String(x.id) === String(this.activeSessionId)) || this.sessions[0] || null;
  }

  _findSession(idOrName) {
    if (!idOrName) return null;
    const raw = String(idOrName).trim();
    const byId = this.sessions.find((x) => String(x.id) === raw);
    if (byId) return byId;
    const low = raw.toLowerCase();
    return this.sessions.find((x) => String(x.name || '').toLowerCase() === low)
      || this.sessions.find((x) => String(x.name || '').toLowerCase().includes(low))
      || null;
  }

  createSession(input = {}, { launch = true } = {}) {
    const mode = input.mode === 'prop' ? 'prop' : 'backtest';
    const pad = (n) => String(n).padStart(2, '0');
    const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const now = new Date();
    const defFrom = new Date(now);
    defFrom.setFullYear(defFrom.getFullYear() - 1);
    const normDate = (val, fallback) => {
      if (!val) return fallback;
      const s = String(val).trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s}T00:00`;
      if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return s.slice(0, 16);
      const parsed = new Date(s);
      return Number.isNaN(parsed.getTime()) ? fallback : `${ymd(parsed)}T00:00`;
    };
    const endMode = input.endMode === 'custom' || (input.endDate && String(input.endDate).trim() && String(input.endDate).toLowerCase() !== 'today' && String(input.endDate).toLowerCase() !== 'live')
      ? 'custom'
      : 'automatic';
    const symbol = String(input.symbol || this.getView?.()?.state?.symbol || 'BINANCE:BTCUSDT').trim().toUpperCase();
    const tf = String(input.tf || this.getTf?.() || '1h').trim();
    const balance = Math.max(100, Number(input.balance) || (mode === 'prop' ? 100000 : 10000));
    const s = {
      id: `sess-${Date.now()}`,
      name: String(input.name || `${displayTicker(symbol)} ${mode === 'prop' ? 'Prop' : 'Replay'}`).trim().slice(0, 80),
      symbol,
      tf,
      balance,
      mode,
      targetPct: mode === 'prop' ? Math.max(1, Math.min(100, Number(input.targetPct) || 8)) : undefined,
      maxDrawdownPct: mode === 'prop' ? Math.max(1, Math.min(100, Number(input.maxDrawdownPct) || 10)) : undefined,
      strategy: String(input.strategy || '').trim().slice(0, 60),
      description: String(input.description || '').trim().slice(0, 400),
      startDate: normDate(input.startDate, `${ymd(defFrom)}T00:00`),
      endDate: endMode === 'custom' ? normDate(input.endDate, `${ymd(now)}T23:59`) : '',
      endMode,
      enforceMargin: Boolean(input.enforceMargin),
      leverage: Math.min(500, Math.max(1, Number(input.leverage) || 100)),
      trades: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.sessions.unshift(s);
    this.activeSessionId = s.id;
    saveList(SESSIONS_KEY, this.sessions);
    if (launch) {
      this.running = s;
      this.hide();
      this.onLaunchSession?.(s);
      this.checkpoint();
    } else if (!this.el.hidden) {
      this.render();
    }
    return s;
  }

  launchSessionById(idOrName) {
    const s = this._findSession(idOrName);
    if (!s) return null;
    this.activeSessionId = s.id;
    this.running = s;
    this.hide();
    this._animateChartReturn();
    this.onLaunchSession?.(s);
    this.checkpoint();
    return s;
  }

  updateSessionById(idOrName, patch = {}) {
    const s = idOrName ? this._findSession(idOrName) : this.activeSession();
    if (!s) return null;
    if (patch.newName) s.name = String(patch.newName).trim().slice(0, 80);
    if (Number.isFinite(Number(patch.balance)) && Number(patch.balance) >= 100) s.balance = Number(patch.balance);
    if (patch.strategy !== undefined) s.strategy = String(patch.strategy).trim().slice(0, 60);
    if (patch.description !== undefined) s.description = String(patch.description).trim().slice(0, 400);
    s.updatedAt = Date.now();
    saveList(SESSIONS_KEY, this.sessions);
    if (!this.el.hidden) this.render();
    return s;
  }

  deleteSessionById(idOrName) {
    const s = this._findSession(idOrName);
    if (!s) return null;
    this.sessions = this.sessions.filter((x) => x.id !== s.id);
    saveList(SESSIONS_KEY, this.sessions);
    try {
      localStorage.removeItem(`tradereplay.replayPaper_${s.id}`);
      notifySync(`replayPaper_${s.id}`, null);
    } catch {}
    if (this.running?.id === s.id) this.running = null;
    if (this.activeSessionId === s.id) this.activeSessionId = this.sessions[0]?.id || null;
    if (!this.el.hidden) this.render();
    return s;
  }

  addStrategy(name, rules = '') {
    const cleanName = String(name || '').trim().slice(0, 80);
    if (!cleanName) return null;
    const item = { id: `s-${Date.now()}`, name: cleanName, rules: String(rules || '').trim().slice(0, 500) };
    this.strategies.unshift(item);
    saveList(STRATEGIES_KEY, this.strategies);
    if (!this.el.hidden) this.render();
    return item;
  }

  deleteStrategyById(idOrName) {
    if (!idOrName) return null;
    const raw = String(idOrName).trim();
    const low = raw.toLowerCase();
    const item = this.strategies.find((x) => String(x.id) === raw)
      || this.strategies.find((x) => String(x.name || '').toLowerCase() === low)
      || this.strategies.find((x) => String(x.name || '').toLowerCase().includes(low));
    if (!item) return null;
    this.strategies = this.strategies.filter((x) => x.id !== item.id);
    saveList(STRATEGIES_KEY, this.strategies);
    if (!this.el.hidden) this.render();
    return item;
  }

  addJournalEntry(pair, note) {
    const cleanNote = String(note || '').trim().slice(0, 1200);
    if (!cleanNote) return null;
    const item = normalizeJournalEntry({
      id: `j-${Date.now()}`,
      pair: String(pair || 'Session Note').trim().slice(0, 80),
      note: cleanNote,
      at: Date.now(),
    });
    this.journal.unshift(item);
    saveList(JOURNAL_KEY, this.journal);
    if (!this.el.hidden) this.render();
    return item;
  }

  deleteJournalEntryById(id) {
    if (!id) return null;
    const item = this.journal.find((x) => String(x.id) === String(id));
    if (!item) return null;
    this.journal = this.journal.filter((x) => x.id !== item.id);
    saveList(JOURNAL_KEY, this.journal);
    if (!this.el.hidden) this.render();
    return item;
  }

  destroy() {
    this.journalCtrl?.destroy();
    clearInterval(this._checkpointTimer);
    this._checkpointTimer = null;
    this.stopMt5Poll();
    if (this._onCheckpoint) {
      document.removeEventListener('visibilitychange', this._onCheckpoint);
      window.removeEventListener('pagehide', this._onCheckpoint);
      window.removeEventListener('beforeunload', this._onCheckpoint);
    }
    if (this.onChartMode) {
      document.removeEventListener('tradereplay:chartmode', this.onChartMode);
    }
    if (this._onImgError) {
      this.el?.removeEventListener('error', this._onImgError, true);
    }
    this.el?.remove();
    this.modal?.remove();
    this.editModal?.remove();
    this.accountModal?.remove();
    this.promptModal?.remove();
    this._tooltip?.remove();
  }

  startMt5Poll() {
    this.stopMt5Poll();
    if (!this.apiUrl || this.mode !== 'live') return;
    const poll = async () => {
      if (this.mode !== 'live') return;
      const before = this._mt5Key();
      try {
        const r = await fetch(this.apiUrl('api/mt5/status'), { headers: { 'X-TradeReplay': '1' }, cache: 'no-store' });
        if (r.ok) this.mt5 = await r.json();
      } catch { this.mt5 = null; }
      document.dispatchEvent(new CustomEvent('tradereplay:mt5', { detail: this.mt5 }));
      if (!this.el.hidden && this.mode === 'live') {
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

  _mt5Key() {
    const s = this.mt5;
    if (!s) return 'none';
    const a = s.account || {};
    return JSON.stringify([s.connected, s.lastError || '', a.login, a.server, a.currency, a.balance,
      (s.positions || []).map((p) => [p.symbol, p.side, p.volume]),
      (s.deals || []).map((d) => [d.ticket, d.pnl, d.exitTime])]);
  }

  _mt5Error() {
    const e = this.mt5?.lastError;
    return e && Date.now() - (this.mt5.connectorAt || 0) < 30000 ? e : '';
  }

  _mtMoney(value) {
    const code = this.mt5?.account?.currency || '';
    try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: code || 'USD' }).format(Number(value) || 0); }
    catch { return `${money(value)} ${esc(code)}`.trim(); }
  }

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
    }, { once: true });
  }

  animatePage() {
    const main = this.el.querySelector('#fxr-main');
    if (!main || !matchMedia('(prefers-reduced-motion: no-preference)').matches) return;
    main.classList.remove('fxr-page-enter');
    void main.offsetWidth;
    main.classList.add('fxr-page-enter');
    main.addEventListener('animationend', (event) => {
      if (event.target === main && event.animationName === 'fxr-page-enter') main.classList.remove('fxr-page-enter');
    }, { once: true });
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

  _computeMetrics(session = null) {
    const s = session || this.sessions.find((x) => x.id === this.activeSessionId) || this.sessions[0] || null;
    const mt5Live = this.mode === 'live' && this.mt5?.connected && Date.now() - this.mt5.updatedAt < 15000;
    const raw = mt5Live
      ? (this.mt5?.deals || [])
      : this.mode === 'live'
        ? (Array.isArray(this.paper?.trades) ? this.paper.trades : [])
        : (s?.trades || []);
    const closedPnl = raw.reduce((sum, trade) => sum + (Number(trade.pnl) || 0), 0);
    const accountBalance = Number(this.mt5?.account?.balance) || 0;
    const startBal = mt5Live
      ? Math.max(0, accountBalance - closedPnl)
      : this.mode === 'live'
        ? (Number(this.paper?.settings?.balance) || 0)
        : (Number(s?.balance) || 0);
    const m = computeMetrics(raw, {
      startBalance: startBal,
      breakevenThreshold: this.beThreshold,
      timezone: this.filters.timezone || 'UTC',
    });
    m.session = s;
    m.mt5Live = mt5Live;
    if (mt5Live) m.balance = accountBalance;
    return m;
  }

  _subnavHtml(headerRight = '', actionsRight = '') {
    const live = this.mode === 'live';
    const items = [
      ['dashboard', live ? 'live' : 'dashboard', 'Overview'],
      ['sessions', 'sessions', 'Sessions'],
      ['trades', 'trades', 'Trades'],
      ['analytics', 'analytics', 'Analytics'],
    ];
    const titles = { dashboard: 'Command Desk', sessions: 'Sessions', trades: 'Trade Log', analytics: 'Analytics' };
    const sectionTitle = live ? 'Live Trade Desk' : (titles[this.subtab] || 'Command Desk');
    // For Backtest Desk overview, the open-canvas hero replaces the redundant page header/subnav
    if (!live && this.subtab === 'dashboard') {
      return '';
    }
    return `
      <header class="bf-section-head">
        <div class="bf-section-head-left">
          <div class="bf-desk-title-row">
            <h1 class="fxr-page-title">${sectionTitle}</h1>
            ${live ? '<span class="bf-meta-inline">Read-only MT5</span>' : headerRight}
          </div>
          ${live ? `
            <nav class="fxr-subnav bf-desk-tabs" role="tablist" aria-label="Live trade sections">
              ${items.map(([id, ico, lbl]) => `<button type="button" role="tab" aria-selected="${this.subtab === id}" class="fxr-subnav-btn ${this.subtab === id ? 'on' : ''}" data-subtab="${id}">${svgIcon(ico, 14)}<span>${lbl}</span></button>`).join('')}
            </nav>
          ` : ''}
        </div>
        ${actionsRight ? `<div class="bf-desk-head-actions">${actionsRight}</div>` : ''}
      </header>
    `;
  }

  render() {
    const main = this.el.querySelector('#fxr-main');
    const m = this._computeMetrics();
    this._syncRailAria();

    for (const b of this.el.querySelectorAll('[data-acct-mode]')) {
      if (b.dataset.acctMode === this.mode) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    }

    if (this.rail === 'education') {
      main.innerHTML = renderEducationHtml({ svgIcon });
      return;
    }

    if (this.rail === 'prop') {
      const propSessions = this.sessions.filter((x) => x.mode === 'prop');
      main.innerHTML = `
        <div class="fxr-page-head">
          <h1 class="fxr-page-title">Prop Firm Challenges</h1>
          <button class="fxr-pill-blue" data-fxr-act="new-prop">${svgIcon('trophy', 14)}<span>+ Start Challenge</span></button>
        </div>
        ${propSessions.length ? `<div class="fxr-grid-2">${propSessions.map((ps) => {
          const view = this.getView?.();
          let acct = view?.session?.id === ps.id ? view.replayAccount : null;
          if (!acct) {
            try {
              const saved = JSON.parse(localStorage.getItem(`tradereplay.replayPaper_${ps.id}`));
              if (Number.isFinite(saved?.cash)) acct = new PaperAccount({}, saved);
            } catch { /* Report from closed session trades if storage is unavailable. */ }
          }
          const pm = evaluatePropChallenge(acct, ps);
          const { targetPct: tgt, maxDrawdownPct: maxDd } = pm;
          const status = pm.status.toUpperCase();
          const color = status === 'PASSED' ? 'var(--up)' : status === 'BREACHED' ? 'var(--down)' : 'var(--accent-text)';
          const progPct = Math.max(0, Math.min(100, (pm.profitPct / tgt) * 100));
          return `
            <div class="fxr-card">
              <div class="fxr-card-head">
                <div><h3 class="fxr-card-title">${esc(ps.name)}</h3><div class="fxr-muted">${esc(displayTicker(ps.symbol))} · ${esc(ps.strategy || 'Challenge')}</div></div>
                <span class="fxr-mode-pill" style="color:${color};border-color:${color};">${status}</span>
              </div>
              <div class="fxr-kv-row"><span>Equity</span><strong>${money(pm.equity)} (${pm.profitPct >= 0 ? '+' : ''}${pm.profitPct.toFixed(2)}%)</strong></div>
              <div class="fxr-kv-row"><span>Profit Target (+${tgt}%)</span><strong>${progPct.toFixed(0)}% reached</strong></div>
              <div class="fxr-split-bar" style="margin:6px 0 10px;"><span class="buy" style="width:${progPct.toFixed(1)}%"></span></div>
              <div class="fxr-kv-row"><span>Max Drawdown (-${maxDd}%)</span><strong style="color:var(--down);">-${pm.drawdownPct.toFixed(2)}%</strong></div>
              <div class="fxr-btn-row" style="margin-top:12px;">
                <button class="fxr-pill-blue" data-launch="${esc(ps.id)}">${svgIcon('play', 12)}<span>Trade Challenge</span></button>
                <button class="fxr-pill-dark" data-sess-analytics="${esc(ps.id)}">Analytics</button>
                <button class="fxr-pill-dark" data-sess-edit="${esc(ps.id)}">Rules</button>
              </div>
            </div>
          `;
        }).join('')}</div>` : `<div class="fxr-card"><p class="fxr-muted" style="margin:0 0 12px;">No Prop Firm challenges yet. Test your strategy against realistic evaluation targets and drawdown limits.</p><button class="fxr-pill-blue" data-fxr-act="new-prop">+ Create Prop Challenge</button></div>`}
      `;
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
      const prefill = this._journalPrefill || '';
      this._journalPrefill = '';
      this.journalCtrl.mount(main, { prefillPair: prefill });
      return;
    }
    this.journalCtrl?.stopAudio();
    this.journalCtrl?._stopRecorderSilent();

    if (this.rail === 'settings') {
      const activeSession = this.sessions.find((x) => x.id === this.activeSessionId) || this.sessions[0];
      const synced = isBackendActive();
      const storage = workspaceStorageStatus();
      main.innerHTML = renderAccountSettingsHtml({ storage, synced, svgIcon });
      bindAccountSettingsEvents(main, {
        dashboard: this,
        onProfileUpdated: () => this._syncHeaderAvatar(),
      });
      main.querySelector('#fxr-reset-paper')?.addEventListener('click', () => {
        this.paper?.reset({ balance: Number(activeSession?.balance) || 50000 });
        this.render();
      });
      main.querySelector('#fxr-export-all')?.addEventListener('click', () => {
        this._downloadFile(
          `tradereplay-backup-${new Date().toISOString().slice(0, 10)}.json`,
          JSON.stringify(exportWorkspaceSnapshot(), null, 2),
          'application/json',
        );
      });
      const fileInp = main.querySelector('#fxr-import-file');
      const importStatus = main.querySelector('#fxr-import-status');
      main.querySelector('#fxr-import-all')?.addEventListener('click', () => fileInp?.click());
      fileInp?.addEventListener('change', async () => {
        const f = fileInp.files?.[0];
        fileInp.value = '';
        if (!f) return;
        try {
          const parsed = JSON.parse(await f.text());
          const ok = await askConfirm({
            title: 'Import & Merge Workspace',
            message: `Merge backup "${f.name}" into your current workspace${synced ? ' and sync to SQLite' : ''}? Existing sessions/drawings are kept unless the backup has newer updates.`,
            confirmText: 'Import & Merge',
          });
          if (!ok) return;
          const counts = await importWorkspaceSnapshot(parsed);
          if (importStatus) {
            importStatus.hidden = false;
            importStatus.textContent = `Imported ${counts.sessions} sessions, ${counts.strategies} strategies, ${counts.journal} journal entries. Reloading…`;
          }
          setTimeout(() => location.reload(), 450);
        } catch (err) {
          if (importStatus) {
            importStatus.hidden = false;
            importStatus.textContent = `Import failed: ${err?.message || 'Invalid JSON file.'}`;
          }
        }
      });
      return;
    }

    // LIVE TRADE OVERVIEW
    if (this.mode === 'live' && this.subtab === 'dashboard') {
      this._renderLiveOverview(main, m);
      this._bindChartInteractivity(main);
      return;
    }

    if (this.mode === 'live' && this.subtab === 'sessions') {
      const connected = this.mt5?.connected && Date.now() - this.mt5.updatedAt < 15000;
      main.innerHTML = `${this._subnavHtml()}<div class="fxr-card"><div class="fxr-card-head"><h2 class="fxr-card-title">MT5 account session</h2><span class="fxr-muted">Read-only</span></div><div class="fxr-kv-row"><span>Connection</span><strong style="color:${connected ? 'var(--up)' : 'var(--down)'}">${connected ? 'Connected' : 'Waiting for MT5'}</strong></div><div class="fxr-kv-row"><span>Account</span><strong>${connected ? `${esc(this.mt5.account.login)} · ${esc(this.mt5.account.server)}` : '—'}</strong></div><div class="fxr-kv-row"><span>Open positions</span><strong>${connected ? this.mt5.positions.length : '—'}</strong></div><div class="fxr-kv-row"><span>Closed deals received</span><strong>${connected ? this.mt5.deals.length : '—'}</strong></div><button class="fxr-pill-blue" data-fxr-act="chart">Open chart →</button></div>`;
      return;
    }

    // TESTING -> DASHBOARD OVERVIEW
    if (this.subtab === 'dashboard') {
      if (this.sessions.length) {
        const s = this.sessions.find((x) => x.id === this.activeSessionId) || this.sessions[0];
        const ovData = collectOverviewData(this.sessions, this.overviewScope, this.overviewRange, s?.id);
        const ovMetrics = computeMetrics(ovData.trades, {
          startBalance: ovData.startBalance,
          breakevenThreshold: this.beThreshold,
          timezone: this.filters.timezone || 'UTC',
        });
        const streak = computeActivityStreak(this.sessions, this.journal);
        const streakHtml = `<span class="bf-streak-inline" title="Consecutive days with backtesting or journal activity">${svgIcon('flame', 13)}<b>${streak}</b><span>day streak</span></span>`;
        const deskActions = `
          <button type="button" class="fxr-pill-dark bf-desk-action" data-fxr-act="new-prop">${svgIcon('trophy', 13)}<span>Prop Challenge</span></button>
          <button type="button" class="fxr-pill-blue bf-desk-action" data-fxr-act="new-backtest">${svgIcon('plus', 14)}<span>New Backtest</span></button>
        `;
        main.innerHTML = renderOverviewHtml({
          d: ovData,
          m: ovMetrics,
          s,
          sessions: this.sessions,
          journal: this.journal,
          overviewScope: this.overviewScope,
          overviewRange: this.overviewRange,
          sessionSearch: this.sessionSearch,
          sessionFilterType: this.sessionFilterType,
          sessionSort: this.sessionSort,
          expandedSessions: this.expandedSessions,
          streak,
          subnavHtml: this._subnavHtml(streakHtml, deskActions),
          svgIcon,
          esc,
          money,
          displayTicker,
        });
        this._bindOverviewEvents(main);
        this._bindChartInteractivity(main);
        return;
      }
      main.innerHTML = `
        ${this._subnavHtml('', `<button type="button" class="fxr-pill-blue bf-desk-action" data-fxr-act="new-backtest">${svgIcon('plus', 14)}<span>New Backtest</span></button>`)}
        <section class="bf-empty-desk" aria-label="Create your first Backframe session">
          <div class="bf-empty-desk-copy">
            <span class="bf-eyebrow">GETTING STARTED</span>
            <h2>Start your first replay ledger</h2>
            <p>Track discretionary execution candle by candle or benchmark rules against strict prop firm drawdown limits.</p>
          </div>
          <div class="bf-empty-desk-grid">
            <button type="button" class="bf-empty-option" data-fxr-act="new-backtest">
              <div class="bf-empty-ico">${svgIcon('plus', 17)}</div>
              <div class="bf-empty-text">
                <strong>Backtesting Session</strong>
                <span>Replay historical price action with full order execution and analytics.</span>
              </div>
              <span class="bf-empty-arrow" aria-hidden="true">→</span>
            </button>
            <button type="button" class="bf-empty-option" data-fxr-act="new-prop">
              <div class="bf-empty-ico">${svgIcon('trophy', 17)}</div>
              <div class="bf-empty-text">
                <strong>Prop Firm Challenge</strong>
                <span>Enforce profit targets and maximum trailing or static drawdown rules.</span>
              </div>
              <span class="bf-empty-arrow" aria-hidden="true">→</span>
            </button>
          </div>
        </section>
      `;
      return;
    }

    // TESTING -> SESSIONS DETAIL
    if (this.subtab === 'sessions') {
      const s = this.sessions.find((x) => x.id === this.activeSessionId) || this.sessions[0];
      const perf = this._sessionPerformance(s, m);
      main.innerHTML = renderSessionDetailHtml({
        s, m, perf,
        sessions: this.sessions,
        subnavHtml: this._subnavHtml(),
        sessionPage: this.sessionPage,
        sessionRowsPerPage: this.sessionRowsPerPage,
        editingDesc: this.editingDesc,
        svgIcon, esc, money,
      });
      this._bindSessionDetailEvents(main, s);
      this._bindChartInteractivity(main);
      return;
    }

    // TESTING -> TRADES LEDGER
    if (this.subtab === 'trades') {
      const s = this.sessions.find((x) => x.id === this.activeSessionId) || this.sessions[0];
      const q = this.tradesSearch.trim().toLowerCase();
      const rows = m.trades.filter((t) => {
        if (this.tradesSide !== 'all' && t.side !== this.tradesSide) return false;
        const isBe = this.beThreshold > 0 ? Math.abs(t.pnl) <= this.beThreshold : t.pnl === 0;
        if (this.tradesOutcome === 'win' && (isBe || t.pnl <= 0)) return false;
        if (this.tradesOutcome === 'loss' && (isBe || t.pnl >= 0)) return false;
        if (this.tradesOutcome === 'be' && !isBe) return false;
        if (!q) return true;
        return [t.symbol, t.side, ...(t.tags || [])].some((x) => String(x || '').toLowerCase().includes(q));
      }).slice().reverse();

      main.innerHTML = `
        ${this._subnavHtml()}
        <div class="fxr-session-toolbar">
          <div class="fxr-btn-row">
            <input type="search" class="fxr-search-input" id="fxr-tr-search" value="${esc(this.tradesSearch)}" placeholder="Filter symbol or #tag…">
            <select class="fxr-filter-select" id="fxr-tr-side">
              <option value="all" ${this.tradesSide === 'all' ? 'selected' : ''}>All Sides</option>
              <option value="buy" ${this.tradesSide === 'buy' ? 'selected' : ''}>Long / Buy</option>
              <option value="sell" ${this.tradesSide === 'sell' ? 'selected' : ''}>Short / Sell</option>
            </select>
            <select class="fxr-filter-select" id="fxr-tr-outcome">
              <option value="all" ${this.tradesOutcome === 'all' ? 'selected' : ''}>All Outcomes</option>
              <option value="win" ${this.tradesOutcome === 'win' ? 'selected' : ''}>Wins</option>
              <option value="loss" ${this.tradesOutcome === 'loss' ? 'selected' : ''}>Losses</option>
              <option value="be" ${this.tradesOutcome === 'be' ? 'selected' : ''}>Breakeven</option>
            </select>
          </div>
          <div class="fxr-btn-row">
            <button class="fxr-pill-dark" id="fxr-tr-csv">${svgIcon('download', 14)}<span>Export CSV</span></button>
            <button class="fxr-pill-blue" data-fxr-act="chart">${svgIcon('play', 12)}<span>Go to chart</span></button>
          </div>
        </div>
        <div class="fxr-card">
          <div class="fxr-card-head">
            <h3 class="fxr-card-title">Executed Trades (${rows.length})</h3>
            <span class="fxr-muted">${s && this.mode === 'backtest' ? esc(s.name) : 'Live Account'}</span>
          </div>
          <div class="fxr-table-wrap">
            <table class="fxr-table">
              <thead><tr><th>Closed</th><th>Symbol</th><th>Side</th><th>Qty</th><th>Entry</th><th>Exit</th><th>Duration</th><th>RR</th><th>Tags</th><th>P&amp;L</th><th></th></tr></thead>
              <tbody>
                ${rows.length ? rows.map((t) => {
                  const rMult = t.risk ? `${(t.pnl / t.risk) >= 0 ? '+' : ''}${(t.pnl / t.risk).toFixed(2)}R` : '—';
                  return `
                    <tr>
                      <td>${t.closeTime ? new Date(t.closeTime).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'}</td>
                      <td>${esc(t.symbol)}</td>
                      <td><span class="fxr-side-pill ${t.side === 'buy' ? 'up' : 'down'}">${esc(t.side.toUpperCase())}</span></td>
                      <td>${esc(t.qty)}</td>
                      <td>${t.entry == null ? '—' : esc(t.entry)}</td>
                      <td>${t.exit == null ? '—' : esc(t.exit)}</td>
                      <td>${formatHoldDuration(t.durationMs)}</td>
                      <td>${rMult}</td>
                      <td>${(t.tags || []).map((tg) => `<span class="fxr-tag-pill">#${esc(tg)}</span>`).join(' ')} ${this.mode === 'backtest' ? `<button class="fxr-icon-btn" data-add-tag="${esc(t.id)}" title="Add tag" aria-label="Tag trade">${svgIcon('plus', 12)}</button>` : ''}</td>
                      <td style="color:${t.pnl >= 0 ? 'var(--up)' : 'var(--down)'};font-weight:700">${money(t.pnl)}</td>
                      <td><button class="fxr-icon-btn" data-tr-journal="${esc(t.symbol)} ${new Date(t.closeTime || Date.now()).toLocaleDateString()}" title="Log in journal" aria-label="Journal">${svgIcon('book', 13)}</button></td>
                    </tr>
                  `;
                }).join('') : '<tr><td colspan="11" style="text-align:center;color:var(--muted);padding:24px;">No closed trades match filter. Open a chart and trade in Replay mode!</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      `;
      this._bindTradesEvents(main, rows, m.startBalance);
      return;
    }

    // ANALYTICS TAB
    const liveMode = this.mode === 'live';
    const filterData = liveMode
      ? { trades: m.trades, startBalance: m.startBalance, chips: [], filterCount: 0, options: { assets: [], tags: [], strategies: [] } }
      : filterAnalyticsTrades(this.sessions, this.activeSessionId, this.filters, this.beThreshold);

    const am = liveMode
      ? m
      : computeMetrics(filterData.trades, {
        startBalance: filterData.startBalance,
        breakevenThreshold: this.beThreshold,
        timezone: this.filters.timezone || 'UTC',
      });

    let analyticsBody = '';
    if (this.analyticsTab === 'performance') {
      analyticsBody = renderPerformanceTabHtml({
        m: am,
        beThreshold: this.beThreshold,
        pnlGranularity: this.pnlGranularity,
        pnlZoom: this.pnlZoom,
        timeMetric: this.timeMetric,
        monthMetric: this.monthMetric,
        monthBase: this.monthBase,
        monthYear: this.monthYear,
        calDate: this.calDate,
        esc, money, svgIcon,
      });
    } else if (this.analyticsTab === 'drawdown') {
      analyticsBody = renderDrawdownTabHtml({
        m: am,
        ddUnit: this.ddUnit,
        ddHelpOpen: this.ddHelpOpen,
        money, svgIcon,
      });
    } else if (this.analyticsTab === 'readiness') {
      const report = computeReadinessReport(liveMode ? m.trades : filterData.trades, {
        startBalance: am.startBalance,
        breakevenThreshold: this.beThreshold,
        timezone: this.filters.timezone || 'UTC',
        rules: this.readinessRules,
        modeBuckets: this._collectModeBuckets(),
      });
      analyticsBody = renderReadinessTabHtml({
        report,
        ui: this.readinessUi,
        esc, money, svgIcon,
      });
    } else if (this.analyticsTab === 'ai') {
      if (!this.aiStatus) getAiStatus().then((st) => { this.aiStatus = st; if (this.analyticsTab === 'ai') this.render(); });
      analyticsBody = renderAnalyticsAiHtml({ status: this.aiStatus, messages: this.aiMessages, busy: this.aiBusy, am });
    } else {
      am.session = this.sessions.find((x) => x.id === this.activeSessionId) || this.sessions[0] || null;
      analyticsBody = this._renderSimulationTab(am);
    }

    main.innerHTML = `
      ${this._subnavHtml()}
      ${liveMode ? `<div class="fxr-live-analysis-note">${am.mt5Live ? `MT5 account analysis · Read-only · Closed trades ${am.trades.length} · Open positions ${this.mt5?.positions?.length || 0}` : `Live paper account analysis · Closed trades ${am.trades.length}`} <button class="fxr-pill-dark" data-fxr-act="chart"><span>Open live chart</span>${svgIcon('arrowRight', 14)}</button></div>`
        : renderAnalyticsFilterBarHtml({
          filterData,
          draftFilters: this.draftFilters,
          filtersOpen: this.filtersOpen,
          sessions: this.sessions,
          esc, svgIcon,
        })}
      <div class="fxr-seg">
        <button class="fxr-seg-btn ${this.analyticsTab === 'performance' ? 'on' : ''}" data-seg="performance">${svgIcon('performance', 14)}<span>Performance</span></button>
        <button class="fxr-seg-btn ${this.analyticsTab === 'drawdown' ? 'on' : ''}" data-seg="drawdown">${svgIcon('drawdown', 14)}<span>Drawdown</span></button>
        <button class="fxr-seg-btn ${this.analyticsTab === 'readiness' ? 'on' : ''}" data-seg="readiness">${svgIcon('award', 14)}<span>Readiness</span></button>
        ${this.mode === 'backtest' ? `<button class="fxr-seg-btn ${this.analyticsTab === 'simulation' ? 'on' : ''}" data-seg="simulation">${svgIcon('simulation', 14)}<span>Simulation</span></button>` : ''}
        <button class="fxr-seg-btn ai-improve-btn ${this.analyticsTab === 'ai' ? 'on' : ''}" data-seg="ai"><span>Ask AI to Improve</span></button>
      </div>
      <div class="fxr-analytics-shell">${analyticsBody}</div>
    `;

    this._bindAnalyticsEvents(main, am, filterData);
    this._bindReadinessEvents(main);
    this._bindSimulationEvents(main, am);
    this._bindChartInteractivity(main);
    if (this.analyticsTab === 'ai') {
      this._bindAnalyticsAi(main, am);
    }
  }

  _collectModeBuckets() {
    const btTrades = [];
    const propTrades = [];
    let btBal = 0;
    let propBal = 0;
    for (const s of (Array.isArray(this.sessions) ? this.sessions : [])) {
      const bal = Number(s.balance) || 0;
      const list = (Array.isArray(s.trades) ? s.trades : []).map((t) => ({
        ...t,
        sessionId: s.id,
        sessionName: s.name,
        strategy: t.strategy || s.strategy || '',
      }));
      if (s.mode === 'prop') {
        propBal += bal;
        propTrades.push(...list);
      } else {
        btBal += bal;
        btTrades.push(...list);
      }
    }
    const paperTrades = Array.isArray(this.paper?.trades) ? this.paper.trades : [];
    const paperBal = Number(this.paper?.settings?.balance) || 0;
    const mt5Deals = Array.isArray(this.mt5?.deals)
      ? this.mt5.deals
        .filter((d) => d && (d.pnl ?? d.profit) != null)
        .map((d) => ({
          ...d,
          id: d.ticket ?? d.id,
          symbol: d.symbol,
          side: d.type ?? d.side ?? 'buy',
          pnl: d.pnl ?? d.profit,
          entryTime: d.entryTime ?? d.openTime ?? d.time,
          exitTime: d.exitTime ?? d.closeTime ?? d.time,
        }))
      : [];
    const mt5Bal = Number(this.mt5?.account?.balance) || 0;
    return {
      backtest: { trades: btTrades, startBalance: btBal },
      prop: { trades: propTrades, startBalance: propBal },
      paper: { trades: paperTrades, startBalance: paperBal },
      mt5: { trades: mt5Deals, startBalance: mt5Bal },
    };
  }

  _saveReadinessRules(next) {
    this.readinessRules = normalizeReadinessRules(next);
    try { localStorage.setItem('tradereplay.readinessRules', JSON.stringify(this.readinessRules)); } catch { /* ignore */ }
    this.render();
  }

  _bindReadinessEvents(main) {
    if (this.analyticsTab !== 'readiness') return;
    main.querySelector('#rd-toggle-rules')?.addEventListener('click', () => {
      this.readinessUi.rulesOpen = !this.readinessUi.rulesOpen;
      this.render();
    });
    main.querySelectorAll('[data-rd-window]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this._saveReadinessRules({ ...this.readinessRules, windowMin: Number(btn.dataset.rdWindow) });
      });
    });
    main.querySelectorAll('[data-rd-expand]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.rdExpand;
        this.readinessUi.expandedBucket = this.readinessUi.expandedBucket === id ? null : id;
        this.render();
      });
    });
    main.querySelectorAll('[data-rd-sess]').forEach((btn) => {
      btn.addEventListener('click', () => btn.classList.toggle('on'));
    });
    main.querySelector('#rd-save-rules')?.addEventListener('click', () => {
      const val = (id) => main.querySelector(id)?.value;
      const sessions = [...main.querySelectorAll('[data-rd-sess].on')].map((el) => el.dataset.rdSess);
      this._saveReadinessRules({
        ...this.readinessRules,
        windowMin: Number(val('#rd-opt-window')),
        sampleTarget: Number(val('#rd-opt-sample')),
        outlierCount: Number(val('#rd-opt-outlier')),
        maxTradesPerDay: Number(val('#rd-opt-maxday')),
        dailyLossPct: Number(val('#rd-opt-dailyloss')),
        tiltRiskMultiple: Number(val('#rd-opt-tilt')),
        minCompliancePct: Number(val('#rd-opt-compliance')),
        requireSl: Boolean(main.querySelector('#rd-opt-sl')?.checked),
        allowedSessions: sessions.length ? sessions : ['asia', 'london', 'newyork', 'out'],
      });
    });
  }

  _bindAnalyticsAi(main, am) {
    main.querySelector('[data-ai-clear]')?.addEventListener('click', () => {
      this.aiMessages = [];
      this.render();
    });
    main.querySelectorAll('[data-ai-q]').forEach((b) => b.addEventListener('click', () => {
      this._askAnalyticsAi(b.dataset.aiQ, am);
    }));
    main.querySelector('[data-ai-form]')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = main.querySelector('[data-ai-input]');
      const q = inp?.value?.trim();
      if (!q) return;
      inp.value = '';
      this._askAnalyticsAi(q, am);
    });
  }

  async _askAnalyticsAi(question, am) {
    if (!question || this.aiBusy) return;
    this.aiMessages.push({ role: 'user', content: question });
    this.aiBusy = true;
    this.render();
    const session = this.sessions.find((x) => x.id === this.activeSessionId) || this.sessions[0] || null;
    const strat = this.strategies.find((s) => s.name === session?.strategy) || null;
    const context = buildAnalyticsAiContext(am, session, strat);
    try {
      const out = await sendAiImproveChat({
        messages: this.aiMessages.slice(-16).map((m) => ({ role: m.role, content: m.content })),
        context,
      });
      this.aiMessages.push({ role: 'assistant', content: out.text, model: out.model, latencyMs: out.latencyMs });
    } catch (e) {
      this.aiMessages.push({ role: 'error', content: e.message || 'AI request failed.' });
    } finally {
      this.aiBusy = false;
      this.render();
    }
  }

  _renderLiveOverview(main, m) {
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
          <div class="fxr-kpi-item"><div class="lbl">Open P&amp;L</div><div class="val" data-live="openpnl" style="color:${(this.mt5.positions.reduce((sum, p) => sum + p.profit, 0)) >= 0 ? 'var(--up)' : 'var(--down)'}">${mtMoney(this.mt5.positions.reduce((sum, p) => sum + p.profit, 0))}</div></div>
          <div class="fxr-kpi-item"><div class="lbl">Open positions</div><div class="val" data-live="positions">${this.mt5.positions.length}</div></div>
        </div>
        <div class="fxr-card"><div class="fxr-card-head"><h2 class="fxr-card-title">Account performance</h2><span class="fxr-muted">Based on MT5 closed deals · read-only</span></div>
          <div class="fxr-kpi-strip"><div class="fxr-kpi-item"><div class="lbl">Closed P&amp;L</div><div class="val">${mtMoney(m.pnl)}</div></div><div class="fxr-kpi-item"><div class="lbl">Win Rate</div><div class="val">${m.winRate == null ? '—' : `${m.winRate.toFixed(1)}%`}</div></div><div class="fxr-kpi-item"><div class="lbl">Profit Factor</div><div class="val">${m.profitFactorLabel}</div></div><div class="fxr-kpi-item"><div class="lbl">Max Drawdown</div><div class="val" style="color:var(--down)">-${m.maxDdPct.toFixed(2)}%</div></div></div>
          ${equityAreaSvg(m.equityPts, 200)}
        </div>
        <div class="fxr-grid-2">
          <div class="fxr-card"><div class="fxr-card-head"><h3 class="fxr-card-title">Open Positions</h3><span class="fxr-muted">${this.mt5.positions.length}</span></div><div class="fxr-table-wrap"><table class="fxr-table"><thead><tr><th>Symbol</th><th>Side</th><th>Volume</th><th>Open</th><th>Current</th><th>Floating P&amp;L</th></tr></thead><tbody>${this.mt5.positions.length ? this.mt5.positions.map((p) => `<tr><td>${esc(p.symbol)}</td><td>${esc(p.side.toUpperCase())}</td><td>${esc(p.volume)}</td><td>${esc(p.openPrice)}</td><td data-live-price="${esc(p.symbol)}|${esc(p.side)}">${esc(p.price)}</td><td data-live-pos="${esc(p.symbol)}|${esc(p.side)}" style="color:${p.profit >= 0 ? 'var(--up)' : 'var(--down)'}">${mtMoney(p.profit)}</td></tr>`).join('') : '<tr><td colspan="6">No open positions</td></tr>'}</tbody></table></div></div>
          <div class="fxr-card"><div class="fxr-card-head"><h3 class="fxr-card-title">Live account insights</h3></div><div class="fxr-kv-row"><span>Closed trades imported</span><strong>${m.trades.length}</strong></div><div class="fxr-kv-row"><span>Average win</span><strong>${mtMoney(m.avgWin)}</strong></div><div class="fxr-kv-row"><span>Average loss</span><strong>-${mtMoney(m.avgLoss)}</strong></div><div class="fxr-kv-row"><span>Best Day / Worst Day</span><strong>${liveBest} / ${liveWorst}</strong></div><div class="fxr-kv-row"><span>Free margin</span><strong data-live="freemargin">${mtMoney(acct.freeMargin)}</strong></div></div>
        </div>
        <div class="fxr-card"><div class="fxr-card-head"><h3 class="fxr-card-title">Live trade history</h3><span class="fxr-muted">MT5 · ${m.trades.length} closed</span></div><div class="fxr-table-wrap"><table class="fxr-table"><thead><tr><th>Symbol</th><th>Side</th><th>Volume</th><th>Entry</th><th>Exit</th><th>Net P&amp;L</th></tr></thead><tbody>${m.trades.length ? m.trades.slice().reverse().map((t) => `<tr><td>${esc(t.symbol)}</td><td>${esc(t.side.toUpperCase())}</td><td>${esc(t.qty)}</td><td>${esc(t.entry)}</td><td>${esc(t.exit)}</td><td style="color:${t.pnl >= 0 ? 'var(--up)' : 'var(--down)'}">${mtMoney(t.pnl)}</td></tr>`).join('') : '<tr><td colspan="6">No closed deals reported yet.</td></tr>'}</tbody></table></div></div>
      ` : `<div class="fxr-card fxr-accounts-card">
        <div class="fxr-card-head"><h2 class="fxr-card-title">MetaTrader accounts</h2><span class="fxr-muted">Read-only sync</span></div>
        ${this.accounts.length ? `<div class="fxr-account-list">${this.accounts.map((a) => {
          const synced = this.mt5?.connected && Date.now() - (this.mt5.updatedAt || 0) < 15000 && this.mt5.account?.login === a.login;
          const failed = !synced && a.id === this.activeAccountId && !!this._mt5Error();
          return `<div class="fxr-account-row">
            <span class="fxr-account-badge">${esc(a.platform)}</span>
            <div class="fxr-account-main"><strong>${esc(a.server)}</strong><span>Login ${esc(a.login)}${a.startDate ? ` · from ${esc(a.startDate)}` : ''}</span></div>
            <span class="fxr-account-state ${synced ? 'on' : failed ? 'err' : ''}">${synced ? 'Synced' : failed ? 'Sync failed' : a.id === this.activeAccountId ? 'Waiting for sync' : 'Saved'}</span>
            <button class="fxr-icon-btn" data-account-sync="${esc(a.id)}" title="Sync this account">${svgIcon('refresh', 15)}</button>
            <button class="fxr-icon-btn" data-remove-account="${esc(a.id)}" title="Remove account">${svgIcon('close', 15)}</button>
          </div>`;
        }).join('')}</div>` : '<p class="fxr-muted" style="margin:0;">No account yet. Add one with its investor password and press Sync broker.</p>'}
        ${this._mt5Error() ? `<p class="fxr-account-error">${esc(this._mt5Error())}</p>` : ''}
        <div class="fxr-account-actions"><button class="fxr-pill-blue" data-fxr-act="add-account">+ Add account</button></div>
        <p class="fxr-muted" style="margin:0;">Same computer only · read-only · Backframe starts the connector when you press Sync broker and deletes the investor password as soon as it logs in.</p>
        ${apiReady ? '' : '<p class="fxr-account-error">Live sync needs Backframe\'s local server.</p>'}
      </div>`}
    `;
  }

  _bindOverviewEvents(main) {
    main.querySelector('#fxr-ov-scope')?.addEventListener('change', (e) => { this.overviewScope = e.target.value; this.render(); });
    main.querySelector('#fxr-ov-range')?.addEventListener('change', (e) => { this.overviewRange = e.target.value; this.render(); });
    main.querySelector('#fxr-sess-type')?.addEventListener('change', (e) => { this.sessionFilterType = e.target.value; this.render(); });
    main.querySelector('#fxr-sess-sort')?.addEventListener('change', (e) => { this.sessionSort = e.target.value; this.render(); });
    main.querySelector('#fxr-sess-search')?.addEventListener('input', (e) => {
      this.sessionSearch = e.target.value;
      const pos = e.target.selectionStart;
      this.render();
      const inp = this.el.querySelector('#fxr-sess-search');
      if (inp) { inp.focus(); inp.setSelectionRange(pos, pos); }
    });
    main.querySelector('[data-open-atlas]')?.addEventListener('click', () => window.__bfAiCompanion?.open?.());
    main.querySelector('[data-open-atlas-memory]')?.addEventListener('click', () => window.__bfAiCompanion?.openMemory?.());
    main.querySelector('[data-open-atlas-voice]')?.addEventListener('click', () => window.__bfAiCompanion?.openVoiceSettings?.());

    // Hydrate live Atlas memory & voice counts cleanly when the server responds.
    const rulesEl = main.querySelector('#bf-desk-mem-rules');
    const levelsEl = main.querySelector('#bf-desk-mem-levels');
    const digestEl = main.querySelector('#bf-desk-mem-digest');
    const voiceEl = main.querySelector('#bf-desk-voice-name');
    if (voiceEl && window.__bfAiCompanion?.getVoiceSettings) {
      const vs = window.__bfAiCompanion.getVoiceSettings();
      const hit = vs?.voices?.find((v) => v.id === vs.voice);
      voiceEl.textContent = vs.engine === 'local' ? `${hit?.name || vs.voice} · 24 kHz` : 'Browser Speech';
    }
    if (rulesEl || levelsEl || digestEl) {
      const base = effectiveApiBase() || '';
      const url = base ? `${base.replace(/\/$/, '')}/api/ai/memory` : '/api/ai/memory';
      fetch(url).then((r) => (r.ok ? r.json() : null)).then((data) => {
        const mem = data?.memory || data;
        if (!mem) return;
        const rCount = Array.isArray(mem.rules) ? mem.rules.length : 0;
        const lCount = mem.levels && typeof mem.levels === 'object'
          ? Object.values(mem.levels).reduce((n, l) => n + (Array.isArray(l) ? l.length : 0), 0) : 0;
        const dCount = mem.counts?.conversations ?? (Array.isArray(mem.recentConversations) ? mem.recentConversations.length : 0);
        if (rulesEl) rulesEl.textContent = String(rCount);
        if (levelsEl) levelsEl.textContent = String(lCount);
        if (digestEl) digestEl.textContent = String(dCount);
      }).catch(() => {});
    }
  }

  _bindSessionDetailEvents(main, s) {
    main.querySelector('#fxr-desc-edit-btn')?.addEventListener('click', () => { this.editingDesc = !this.editingDesc; this.render(); });
    main.querySelector('#fxr-desc-cancel')?.addEventListener('click', () => { this.editingDesc = false; this.render(); });
    main.querySelector('#fxr-desc-save')?.addEventListener('click', () => {
      if (s) {
        s.description = String(main.querySelector('#fxr-desc-input')?.value || '').trim();
        s.updatedAt = Date.now();
        saveList(SESSIONS_KEY, this.sessions);
      }
      this.editingDesc = false;
      this.render();
    });
    main.querySelector('#fxr-sess-rpp')?.addEventListener('change', (e) => {
      this.sessionRowsPerPage = Number(e.target.value) || 5;
      this.sessionPage = 1;
      this.render();
    });
    main.querySelector('#fxr-sess-prev')?.addEventListener('click', () => { this.sessionPage = Math.max(1, this.sessionPage - 1); this.render(); });
    main.querySelector('#fxr-sess-next')?.addEventListener('click', () => { this.sessionPage += 1; this.render(); });
  }

  _bindTradesEvents(main, rows, startBalance) {
    main.querySelector('#fxr-tr-side')?.addEventListener('change', (e) => { this.tradesSide = e.target.value; this.render(); });
    main.querySelector('#fxr-tr-outcome')?.addEventListener('change', (e) => { this.tradesOutcome = e.target.value; this.render(); });
    main.querySelector('#fxr-tr-search')?.addEventListener('input', (e) => {
      this.tradesSearch = e.target.value;
      const pos = e.target.selectionStart;
      this.render();
      const inp = this.el.querySelector('#fxr-tr-search');
      if (inp) { inp.focus(); inp.setSelectionRange(pos, pos); }
    });
    main.querySelector('#fxr-tr-csv')?.addEventListener('click', () => {
      this._downloadFile(`tradereplay-trades-${new Date().toISOString().slice(0, 10)}.csv`, buildTradesCsv(rows, startBalance), 'text/csv');
    });
    main.querySelectorAll('[data-add-tag]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tid = btn.dataset.addTag;
        const s = this.sessions.find((x) => x.id === this.activeSessionId) || this.sessions[0];
        const tr = s?.trades?.find((x) => String(x.id) === String(tid));
        if (!tr) return;
        this._openPrompt({
          title: 'Add Trade Tag',
          desc: `Enter tag(s) for ${tr.symbol} (comma-separated, e.g. A+ Setup, FVG, London):`,
          defaultValue: (tr.tags || []).join(', '),
          okText: 'Save Tags',
          onConfirm: (val) => {
            tr.tags = String(val || '').split(',').map((x) => x.trim()).filter(Boolean);
            s.updatedAt = Date.now();
            saveList(SESSIONS_KEY, this.sessions);
            this.render();
          },
        });
      });
    });
    main.querySelectorAll('[data-tr-journal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this._journalPrefill = btn.dataset.trJournal;
        this.rail = 'journal';
        this.render();
      });
    });
  }

  _bindAnalyticsEvents(main, am, filterData) {
    main.querySelector('#fxr-filter-toggle')?.addEventListener('click', () => { this.filtersOpen = !this.filtersOpen; this.render(); });
    main.querySelector('#fxr-fast-scope')?.addEventListener('change', (e) => {
      const v = e.target.value;
      if (v === 'all') { this.filters.scopeMode = 'all'; this.filters.sessionIds = []; }
      else if (v.startsWith('sess:')) { this.filters.scopeMode = 'custom'; this.filters.sessionIds = [v.slice(5)]; }
      else { this.filters.scopeMode = 'selected'; this.filters.sessionIds = []; }
      this.draftFilters = { ...this.filters };
      this.render();
    });

    main.querySelectorAll('[data-ff-day]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = Number(btn.dataset.ffDay);
        const days = new Set(this.draftFilters.days || []);
        if (days.has(d)) days.delete(d); else days.add(d);
        this.draftFilters.days = [...days].sort((a, b) => a - b);
        btn.classList.toggle('on', days.has(d));
      });
    });

    main.querySelector('#fxr-filter-apply')?.addEventListener('click', () => {
      const g = (id) => main.querySelector(id)?.value ?? '';
      this.draftFilters = {
        ...this.draftFilters,
        types: g('#ff-type') ? [g('#ff-type')] : [],
        assets: g('#ff-asset') ? [g('#ff-asset')] : [],
        side: g('#ff-side'),
        outcome: g('#ff-outcome'),
        tags: g('#ff-tag') ? [g('#ff-tag')] : [],
        sessionWindow: g('#ff-session'),
        strategies: g('#ff-strategy') ? [g('#ff-strategy')] : [],
        timezone: g('#ff-tz') || 'UTC',
        timeFrom: g('#ff-time-from') || '00:00',
        timeTo: g('#ff-time-to') || '23:59',
        dateFrom: g('#ff-date-from') || '',
        dateTo: g('#ff-date-to') || '',
      };
      this.filters = { ...this.draftFilters };
      this.filtersOpen = false;
      this.render();
    });

    main.querySelectorAll('[data-drop-chip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [key, val] = btn.dataset.dropChip.split(':');
        if (key === 'scopeMode') this.filters.scopeMode = 'selected';
        else if (['sessionIds', 'types', 'assets', 'tags', 'strategies'].includes(key)) {
          this.filters[key] = (this.filters[key] || []).filter((x) => x !== val);
          if (key === 'sessionIds' && !this.filters.sessionIds.length) this.filters.scopeMode = 'selected';
        } else if (key === 'days') this.filters.days = [];
        else if (key === 'time') { this.filters.timeFrom = '00:00'; this.filters.timeTo = '23:59'; }
        else if (key === 'date') { this.filters.dateFrom = ''; this.filters.dateTo = ''; }
        else if (key === 'timezone') this.filters.timezone = 'UTC';
        else this.filters[key] = '';
        this.draftFilters = { ...this.filters };
        this.render();
      });
    });

    main.querySelector('#fxr-clear-filters')?.addEventListener('click', () => {
      this.filters = defaultFilters();
      this.draftFilters = defaultFilters();
      this.render();
    });

    main.querySelector('#fxr-export-csv')?.addEventListener('click', () => {
      this._downloadFile(
        `tradereplay-analytics-${new Date().toISOString().slice(0, 10)}.csv`,
        buildTradesCsv(filterData.trades, filterData.startBalance),
        'text/csv',
      );
    });

    main.querySelector('#fxr-share-report')?.addEventListener('click', () => {
      const txt = buildSummaryShareText(am, 'Backframe · Analytics Snapshot');
      navigator.clipboard?.writeText(txt).catch(() => {});
      this._openPrompt({
        title: 'Share Performance Report',
        desc: 'Summary report (also copied to clipboard when supported):',
        readOnlyText: txt,
        okText: 'Copy & Close',
        onConfirm: () => { navigator.clipboard?.writeText(txt).catch(() => {}); },
      });
    });

    main.querySelectorAll('[data-pnl-gran]').forEach((btn) => {
      btn.addEventListener('click', () => { this.pnlGranularity = btn.dataset.pnlGran; this.pnlZoom = 0; this.render(); });
    });
    main.querySelector('#fxr-zoom-in')?.addEventListener('click', () => { this.pnlZoom = Math.min(75, this.pnlZoom + 25); this.render(); });
    main.querySelector('#fxr-zoom-out')?.addEventListener('click', () => { this.pnlZoom = Math.max(0, this.pnlZoom - 25); this.render(); });
    main.querySelector('#fxr-zoom-home')?.addEventListener('click', () => { this.pnlZoom = 0; this.render(); });
    main.querySelector('#fxr-be-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.beThreshold = Math.max(0, Number(main.querySelector('#fxr-be-input')?.value) || 0);
      this.render();
    });

    main.querySelector('#fxr-time-metric')?.addEventListener('change', (e) => { this.timeMetric = e.target.value; this.render(); });
    main.querySelector('#fxr-month-year')?.addEventListener('change', (e) => { this.monthYear = Number(e.target.value); this.render(); });
    main.querySelectorAll('[data-month-metric]').forEach((btn) => {
      btn.addEventListener('click', () => { this.monthMetric = btn.dataset.monthMetric; this.render(); });
    });
    main.querySelectorAll('[data-month-base]').forEach((btn) => {
      btn.addEventListener('click', () => { this.monthBase = btn.dataset.monthBase; this.render(); });
    });

    main.querySelectorAll('[data-dd-unit]').forEach((btn) => {
      btn.addEventListener('click', () => { this.ddUnit = btn.dataset.ddUnit; this.render(); });
    });
    main.querySelector('#fxr-dd-help')?.addEventListener('click', () => { this.ddHelpOpen = !this.ddHelpOpen; this.render(); });
  }

  _downloadFile(filename, content, mime) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([content], { type: mime }));
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 100);
  }

  // Only real excursion data can drive these simulators. Never invent MAE/MFE.
  _tradeRiskProfile(m) {
    return m.trades.map((t, idx) => {
      const risk = t.risk;
      const rReal = risk ? t.pnl / risk : null;
      const simulatable = !!(risk && t.maeR != null && t.mfeR != null);
      return { pnl: t.pnl, risk, rReal, maeR: t.maeR, mfeR: t.mfeR, simulatable, label: `${t.symbol || 'Trade'} #${idx + 1}` };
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
    const avgDdR = episodes.length ? episodes.reduce((a, e) => a + Math.abs(e.trough), 0) / episodes.length : 0;
    return {
      winRate: decided ? (wins / decided) * 100 : null,
      totalR: cumR, profit, profitFactor: pf,
      profitFactorLabel: pf == null ? '—' : pf.toFixed(2),
      avgDdR, curve,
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
        if (pct === 0) { rList.push(tr.rReal); dList.push(tr.pnl); }
        else if (tr.maeR < scale) { rList.push(tr.rReal / scale); dList.push(tr.pnl / scale); }
        else { rList.push(-1); dList.push(-tr.risk); }
      }
      return {
        idx, pct,
        label: pct === 0 ? '0% (Current SL)' : `${pct}%`,
        shortLabel: `${pct}%`,
        color: SIM_PALETTE[idx % SIM_PALETTE.length],
        ...this._evalCurveStats(rList, dList),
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
        if (t.isCurrent) { rList.push(tr.rReal); dList.push(tr.pnl); }
        else if (tr.mfeR >= t.rr && tr.maeR < 1) { rList.push(t.rr); dList.push(t.rr * tr.risk); }
        else { rList.push(-1); dList.push(-tr.risk); }
      }
      return {
        idx, rr: t.rr, isCurrent: t.isCurrent,
        label: t.isCurrent ? `${curRr} (Current RR)` : String(t.rr),
        shortLabel: String(t.rr),
        color: SIM_PALETTE[idx % SIM_PALETTE.length],
        ...this._evalCurveStats(rList, dList),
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
            <tr><th style="width:28px;"></th><th>${col1Label}</th><th>Win rate</th><th>Total R</th><th>Profit</th><th>Profit factor</th><th>Avg drawdown</th></tr>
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
      n: 15, t: 30,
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
    const emptySim = (what) => `<div class="fxr-muted" style="padding:18px;text-align:center;border:1px dashed var(--border);border-radius:10px;">No trade in this session has both an initial stop loss and recorded MAE/MFE excursion data, so ${what} cannot be simulated.</div>`;

    return `
      <div style="text-align:center;font-size:12px;color:var(--muted);margin-bottom:2px;">
        Simulations use real closed trades. More trades give more reliable results; missing data is never replaced with an estimate.
      </div>
      <div class="fxr-card">
        <div class="fxr-card-head"><h3 class="fxr-card-title" style="font-size:17px;">Stop Loss Simulator</h3>${sl.empty ? '' : '<button class="fxr-pill-blue" id="fxr-add-sl">+ Add scenario</button>'}</div>
        ${sl.empty ? emptySim('tighter-stop scenarios') : `
          <div class="fxr-sim-pills">${sl.rows.map((r) => `<button class="fxr-sim-pill ${this.slHidden.has(r.idx) ? 'off' : ''} ${this.slFocus === r.idx ? 'focused' : ''}" style="border-color:${r.color};" data-sl-pill="${r.idx}">${esc(r.label)}</button>`).join('')}</div>
          ${multiLineSimSvg(sl.rows.map((r) => r.curve), { height: 250, yLabel: 'Cumulative R', xLabels: sl.xLabels, highlightIdx: this.slFocus ?? -1, meta: sl.rows.map((r) => ({ label: r.shortLabel, color: r.color, hidden: this.slHidden.has(r.idx) })), unit: 'R' })}
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-top:14px;">
            <h3 class="fxr-card-title" style="font-size:16px;">Results</h3>
            <div class="fxr-muted" style="font-size:12.5px;">Based on ${sl.count} of ${sl.total} trades, reducing stop loss by <strong style="color:var(--accent);">${sl.bestOverall ? `${sl.bestOverall.pct}%` : '—'}</strong> gave the best result</div>
          </div>
          <div class="fxr-sim-banner">${svgIcon('info', 15)}<span>Each scenario keeps the same risk per trade: if price stayed inside the tighter stop the result is scaled to the new risk, otherwise the trade loses 1R.</span></div>
          ${this._renderSimTable(sl.rows, 'SL Reduction', slBests, this.slFocus, 'sl')}
        `}
      </div>
      <div class="fxr-card">
        <div class="fxr-card-head"><h3 class="fxr-card-title" style="font-size:17px;">RR Simulator</h3>${rr.empty ? '' : '<button class="fxr-pill-blue" id="fxr-add-rr">+ Add New</button>'}</div>
        ${rr.empty ? emptySim('risk-reward targets') : `
          <div class="fxr-sim-pills">${rr.rows.map((r) => `<button class="fxr-sim-pill ${this.rrHidden.has(r.idx) ? 'off' : ''} ${this.rrFocus === r.idx ? 'focused' : ''}" style="border-color:${r.color};" data-rr-pill="${r.idx}">${esc(r.label)}</button>`).join('')}</div>
          ${multiLineSimSvg(rr.rows.map((r) => r.curve), { height: 240, yLabel: 'Cumulative R', xLabels: rr.xLabels, highlightIdx: this.rrFocus ?? -1, meta: rr.rows.map((r) => ({ label: `RR ${r.shortLabel}`, color: r.color, hidden: this.rrHidden.has(r.idx) })), unit: 'R' })}
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-top:14px;">
            <h3 class="fxr-card-title" style="font-size:16px;">Results</h3>
            <div class="fxr-muted" style="font-size:12.5px;">Based on ${rr.count} of ${rr.total} trades, an RR of <strong style="color:var(--accent);">${rr.bestOverall ? esc(rr.bestOverall.shortLabel) : '—'}</strong> gives the best result</div>
          </div>
          <div class="fxr-sim-banner">${svgIcon('info', 15)}<span>A target counts only when price reached that multiple before touching the initial stop.</span></div>
          ${this._renderSimTable(rr.rows, 'Avg R', rrBests, this.rrFocus, 'rr')}
        `}
      </div>
      <div class="fxr-card">
        <div class="fxr-card-head"><h3 class="fxr-card-title" style="font-size:17px;">Montecarlo Simulation</h3></div>
        ${!m.trades.length ? '<p class="fxr-muted">Close at least one trade to seed the simulation.</p>' : `
          <p class="fxr-muted" style="margin:0 0 10px;font-size:12.5px;">Seeded with your real win rate (${m.winRate == null ? '—' : `${m.winRate.toFixed(2)}%`}), average win and average loss.</p>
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
    main.querySelectorAll('[data-sl-pill]').forEach((btn) => btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.slPill);
      if (this.slHidden.has(idx)) this.slHidden.delete(idx); else this.slHidden.add(idx);
      this.render();
    }));
    main.querySelectorAll('[data-rr-pill]').forEach((btn) => btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.rrPill);
      if (this.rrHidden.has(idx)) this.rrHidden.delete(idx); else this.rrHidden.add(idx);
      this.render();
    }));
    main.querySelectorAll('[data-sim-row]').forEach((row) => row.addEventListener('click', () => {
      const [kind, rawIdx] = row.dataset.simRow.split(':');
      const idx = Number(rawIdx);
      if (kind === 'sl') { this.slHidden.delete(idx); this.slFocus = this.slFocus === idx ? null : idx; }
      else { this.rrHidden.delete(idx); this.rrFocus = this.rrFocus === idx ? null : idx; }
      this.render();
    }));
    main.querySelector('#fxr-add-sl')?.addEventListener('click', () => {
      this._openPrompt({
        title: 'Add SL Reduction Scenario',
        desc: 'Enter Stop Loss reduction % (1–90):',
        defaultValue: '65',
        okText: 'Add',
        onConfirm: (raw) => {
          const val = Number(raw);
          if (val >= 1 && val <= 90 && !this.slScenarios.includes(val)) {
            this.slScenarios = [...this.slScenarios, val].sort((a, b) => a - b);
            this.render();
          }
        },
      });
    });
    main.querySelector('#fxr-add-rr')?.addEventListener('click', () => {
      this._openPrompt({
        title: 'Add Risk-Reward Target',
        desc: 'Enter Target Risk-Reward multiple (0.5–20):',
        defaultValue: '6.0',
        okText: 'Add',
        onConfirm: (raw) => {
          const val = Number(raw);
          if (val >= 0.5 && val <= 20 && !this.rrScenarios.includes(val)) {
            this.rrScenarios = [...this.rrScenarios, val].sort((a, b) => a - b);
            this.render();
          }
        },
      });
    });
    main.querySelector('#fxr-reset-mc')?.addEventListener('click', () => { this.mcParams = null; this.mcPaths = null; this.render(); });
    main.querySelector('#fxr-run-mc')?.addEventListener('click', () => {
      const n = Math.min(100, Math.max(1, Math.round(Number(main.querySelector('#mc-n')?.value) || 15)));
      const t = Math.min(3000, Math.max(5, Math.round(Number(main.querySelector('#mc-t')?.value) || 30)));
      const startBal = Math.max(0, Number(main.querySelector('#mc-bal')?.value) || m.balance || 0);
      const avgGain = Math.max(0, Number(main.querySelector('#mc-gain')?.value) || m.avgWin || 0);
      const avgLoss = Math.max(0, Number(main.querySelector('#mc-loss')?.value) || m.avgLoss || 0);
      const winRate = Math.min(100, Math.max(0, Number(main.querySelector('#mc-wr')?.value) || m.winRate || 0));
      const gainStdDev = m.winStdDev || 0;
      const lossStdDev = m.lossStdDev || 0;
      this.mcParams = { n, t, startBal, avgGain, avgLoss, winRate, gainStdDev, lossStdDev };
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
          eq += win ? Math.max(0, avgGain + normal() * gainStdDev) : -Math.max(0, avgLoss + normal() * lossStdDev);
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
    main.querySelectorAll('.fxr-equity-svg').forEach((svg) => {
      const line = svg.querySelector('.fxr-crosshair');
      const dot = svg.querySelector('.fxr-crosshair-dot');
      svg.querySelectorAll('.fxr-eq-hit').forEach((hit) => {
        const show = (e) => {
          const cx = hit.dataset.cx;
          const cy = hit.dataset.cy;
          if (line) { line.setAttribute('x1', cx); line.setAttribute('x2', cx); line.setAttribute('opacity', '0.85'); }
          if (dot) { dot.setAttribute('cx', cx); dot.setAttribute('cy', cy); dot.setAttribute('opacity', '1'); }
          this._showTip(e, hit.dataset.xlabel || `Trade #${hit.dataset.idx}`, hit.dataset.val);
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
    bindTip('.fxr-donut-seg', (el) => `${el.dataset.label}`, (el) => el.dataset.val);
    bindTip('.fxr-radar-pt', (el) => `${el.dataset.label} Session`, (el) => el.dataset.val);
  }
}
