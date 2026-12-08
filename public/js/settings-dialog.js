// Unified TradingView-style Settings dialog:
// Tabs: Symbol, Status line, Scales and lines, Canvas, Trading, Alerts, Events, plus Data sources.

import { esc } from './util.js';
import { askConfirm } from './confirm-dialog.js';
import {
  DEFAULT_CHART_SETTINGS, TIMEZONES, cloneSettings,
  getChartSettings, setChartSettings, resolvedSettingColors,
  loadSettingTemplates, saveSettingTemplate, deleteSettingTemplate,
} from './chart-settings.js';

const ICONS = {
  symbol: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M8 4v3m0 8v5M6 7h4v8H6zM16 3v4m0 6v8M14 7h4v6h-4z"/></svg>',
  statusLine: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 6h16M4 10h10M4 14h14M4 18h8"/></svg>',
  scalesAndLines: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M6 4v14h14M6 7h2M6 11h3M6 15h2M11 18v-2M16 18v-2"/></svg>',
  canvas: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 20h4l10.5-10.5-4-4L4 16v4zM13.5 6.5l4 4"/></svg>',
  trading: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 16l5-5 4 4 7-7M16 8h4v4"/></svg>',
  alerts: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="13" r="7"/><path d="M12 10v3l2 1.5M5 4L3 6M19 4l2 2"/></svg>',
  events: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3v4M16 3v4M4 10h16"/></svg>',
  data: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/></svg>',
};

const TABS = [
  ['symbol', 'Symbol'],
  ['statusLine', 'Status line'],
  ['scalesAndLines', 'Scales and lines'],
  ['canvas', 'Canvas'],
  ['trading', 'Trading'],
  ['alerts', 'Alerts'],
  ['events', 'Events'],
  ['data', 'Data sources'],
];

const chk = (path, label, val, { indent = false, note = '' } = {}) => `
  <label class="cs-check-wrap${indent ? ' is-indent' : ''}">
    <span class="cs-check-row">
      <input type="checkbox" class="cs-chk" data-path="${path}"${val ? ' checked' : ''}>
      <span class="cs-label">${esc(label)}</span>
    </span>
    ${note ? `<small class="cs-note">${esc(note)}</small>` : ''}
  </label>`;

const sel = (path, opts, val, disabled = false) => `
  <select class="field cs-sel" data-path="${path}"${disabled ? ' disabled' : ''}>
    ${opts.map(([v, l]) => `<option value="${esc(v)}"${String(val) === String(v) ? ' selected' : ''}>${esc(l)}</option>`).join('')}
  </select>`;

const col = (path, val, disabled = false) =>
  `<input type="color" class="cs-color" data-path="${path}" value="${esc(val)}"${disabled ? ' disabled' : ''}>`;

const sec = (title, body) => `<div class="cs-sec">${esc(title)}</div><div class="cs-rows">${body}</div>`;

function row(left, right = '', cls = '') {
  return `<div class="cs-row ${cls}"><div class="cs-left">${left}</div>${right ? `<div class="cs-right">${right}</div>` : ''}</div>`;
}

export class SettingsDialog {
  constructor(modal, { onOpenDataSources, onCommit } = {}) {
    this.modal = modal;
    this.onOpenDataSources = onOpenDataSources;
    this.onCommit = onCommit;
    this.nav = modal.querySelector('#cs-nav');
    this.pane = modal.querySelector('#cs-pane');
    this.form = modal.querySelector('#settings-form');
    this.footer = modal.querySelector('#cs-footer');
    this.tplBtn = modal.querySelector('#cs-tpl-btn');
    this.tplMenu = modal.querySelector('#cs-tpl-menu');
    this.tab = 'symbol';
    this.lastChartTab = 'symbol';
    this.snapshot = null;
    this.draft = null;
    this.activeView = null;

    this.renderNav();

    this.nav.addEventListener('click', (e) => {
      const b = e.target.closest('[data-cs-tab]');
      if (b) this.switchTab(b.dataset.csTab);
    });

    const onEdit = (e) => this.handleFieldChange(e.target);
    this.pane.addEventListener('input', onEdit);
    this.pane.addEventListener('change', onEdit);

    this.pane.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cs-act]');
      if (!btn) return;
      if (btn.dataset.csAct === 'notify-perm') this.requestNotifyPermission();
    });

    modal.querySelector('#cs-ok').addEventListener('click', () => this.commit());
    modal.querySelector('#cs-cancel').addEventListener('click', () => this.cancel());
    modal.querySelector('.close').addEventListener('click', () => this.cancel());
    modal.addEventListener('mousedown', (e) => {
      if (e.target === modal) {
        if (this.tab === 'data') modal.hidden = true;
        else this.cancel();
      }
      if (!this.tplMenu.hidden && !e.target.closest('#cs-tpl-menu, #cs-tpl-btn')) this.tplMenu.hidden = true;
    });
    modal.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!this.tplMenu.hidden) { e.stopPropagation(); this.tplMenu.hidden = true; return; }
        this.cancel();
        return;
      }
      if (e.key !== 'Escape') e.stopPropagation();
    });

    this.tplBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.tplMenu.hidden = !this.tplMenu.hidden;
      if (!this.tplMenu.hidden) this.renderTplMenu();
    });
    this.tplMenu.addEventListener('click', (e) => this.onTplClick(e));
    this.tplMenu.addEventListener('submit', (e) => this.onTplSubmit(e));
  }

  get isOpen() { return !this.modal.hidden; }

  open(tab = this.lastChartTab || 'symbol', view = null) {
    this.activeView = view;
    this.snapshot = cloneSettings(getChartSettings());
    this.draft = cloneSettings(this.snapshot);
    this.tplMenu.hidden = true;
    this.modal.hidden = false;
    this.switchTab(tab);
  }

  cancel() {
    this.tplMenu.hidden = true;
    if (this.tab !== 'data' && this.snapshot) {
      setChartSettings(this.snapshot, { persist: true });
    }
    this.snapshot = null;
    this.draft = null;
    this.modal.hidden = true;
  }

  commit() {
    this.tplMenu.hidden = true;
    if (this.draft) {
      setChartSettings(this.draft, { persist: true });
      this.onCommit?.(this.draft);
    }
    this.snapshot = null;
    this.draft = null;
    this.modal.hidden = true;
  }

  switchTab(tab) {
    this.tab = tab;
    if (tab !== 'data') this.lastChartTab = tab;
    this.tplMenu.hidden = true;
    for (const b of this.nav.querySelectorAll('[data-cs-tab]')) {
      const on = b.dataset.csTab === tab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    }
    const isData = tab === 'data';
    this.pane.hidden = isData;
    this.form.hidden = !isData;
    this.footer.hidden = isData;
    if (isData) {
      this.onOpenDataSources?.();
    } else {
      this.renderTab();
    }
  }

  renderNav() {
    this.nav.innerHTML = TABS.map(([id, label]) => `
      ${id === 'data' ? '<div class="cs-nav-sep"></div>' : ''}
      <button type="button" class="cs-nav-btn" role="tab" data-cs-tab="${id}" aria-selected="false">
        ${ICONS[id] || ''}<span>${esc(label)}</span>
      </button>`).join('');
  }

  handleFieldChange(target) {
    const path = target?.dataset?.path;
    if (!path || !this.draft) return;
    const [group, key] = path.split('.');
    if (!this.draft[group]) return;
    let val;
    if (target.type === 'checkbox') val = target.checked;
    else if (target.type === 'number' || target.type === 'range') val = target.value === '' ? '' : Number(target.value);
    else val = target.value;
    this.draft[group][key] = val;

    // Mirror Buy/sell quick-buttons toggle across Status line & Trading tabs.
    if (path === 'statusLine.buySellButtons') this.draft.trading.buySellButtons = !!val;
    if (path === 'trading.buySellButtons') this.draft.statusLine.buySellButtons = !!val;
    if (path === 'scalesAndLines.lockRatio' && val && !this.draft.scalesAndLines.priceToBarRatio) {
      this.draft.scalesAndLines.priceToBarRatio = this.currentRatioString();
    }

    setChartSettings(this.draft, { persist: false });

    // Re-render tab when a toggle or mode select enables/disables sibling controls.
    if (target.type === 'checkbox' || path === 'canvas.bgType' || path === 'canvas.watermark'
      || path === 'scalesAndLines.symbolLabel' || path === 'scalesAndLines.prevDayClose'
      || path === 'scalesAndLines.highLow' || path === 'scalesAndLines.bidAsk') {
      const y = this.pane.scrollTop;
      this.renderTab();
      this.pane.scrollTop = y;
    }
    if (path === 'statusLine.indBackgroundOpacity') {
      const out = this.pane.querySelector('#cs-bg-op-val');
      if (out) out.textContent = `${val}%`;
    }
  }

  currentRatioString() {
    const v = this.activeView;
    const last = v?.lastBar?.close;
    const spacing = v?.chart?.timeScale?.()?.options?.()?.barSpacing || 8;
    if (Number.isFinite(last) && spacing > 0) return (last / (spacing * 100)).toFixed(6);
    return '1.000000';
  }

  renderTab() {
    const d = this.draft || getChartSettings();
    const c = resolvedSettingColors(d);
    if (this.tab === 'symbol') this.pane.innerHTML = this.renderSymbol(d.symbol, c);
    else if (this.tab === 'statusLine') this.pane.innerHTML = this.renderStatusLine(d.statusLine);
    else if (this.tab === 'scalesAndLines') this.pane.innerHTML = this.renderScalesAndLines(d.scalesAndLines, c);
    else if (this.tab === 'canvas') this.pane.innerHTML = this.renderCanvas(d.canvas, c);
    else if (this.tab === 'trading') this.pane.innerHTML = this.renderTrading(d.trading);
    else if (this.tab === 'alerts') this.pane.innerHTML = this.renderAlerts(d.alerts);
    else if (this.tab === 'events') this.pane.innerHTML = this.renderEvents(d.events, c);
  }

  renderSymbol(s, c) {
    return sec('CANDLES', [
      row(chk('symbol.colorBasedOnPrevClose', 'Color bars based on previous close', s.colorBasedOnPrevClose)),
      row(chk('symbol.bodyVisible', 'Body', s.bodyVisible), `${col('symbol.upColor', c.upColor, !s.bodyVisible)}${col('symbol.downColor', c.downColor, !s.bodyVisible)}`),
      row(chk('symbol.borderVisible', 'Borders', s.borderVisible), `${col('symbol.borderUpColor', c.borderUpColor, !s.borderVisible)}${col('symbol.borderDownColor', c.borderDownColor, !s.borderVisible)}`),
      row(chk('symbol.wickVisible', 'Wick', s.wickVisible), `${col('symbol.wickUpColor', c.wickUpColor, !s.wickVisible)}${col('symbol.wickDownColor', c.wickDownColor, !s.wickVisible)}`),
    ].join('')) + sec('DATA MODIFICATION', [
      row('<span class="cs-label">Precision</span>', sel('symbol.precision', [
        ['default', 'Default'], ['0', '1'], ['1', '1/10'], ['2', '1/100'], ['3', '1/1000'],
        ['4', '1/10000'], ['5', '1/100000'], ['6', '1/1000000'], ['8', '1/100000000'],
      ], s.precision)),
      row('<span class="cs-label">Timezone</span>', sel('symbol.timezone', TIMEZONES.map((z) => [z.id, z.label]), s.timezone)),
    ].join(''));
  }

  renderStatusLine(st) {
    return sec('INSTRUMENT', [
      row(chk('statusLine.logo', 'Logo', st.logo)),
      row(chk('statusLine.title', 'Title', st.title), sel('statusLine.titleMode', [
        ['both', 'Name'], ['ticker', 'Ticker'], ['description', 'Description'],
      ], st.titleMode, !st.title)),
      row(chk('statusLine.openMarketStatus', 'Open market status', st.openMarketStatus)),
      row(chk('statusLine.ohlc', 'Chart values', st.ohlc)),
      row(chk('statusLine.barChange', 'Bar change values', st.barChange)),
      row(chk('statusLine.volume', 'Volume', st.volume)),
      row(chk('statusLine.lastDayChange', 'Last day change values', st.lastDayChange)),
      row(chk('statusLine.buySellButtons', 'Buy/sell buttons', st.buySellButtons, {
        note: 'Displays buy and sell buttons directly on the chart',
      })),
    ].join('')) + sec('INDICATORS', [
      row(chk('statusLine.indTitles', 'Titles', st.indTitles)),
      row(chk('statusLine.indInputs', 'Inputs', st.indInputs, { indent: true })),
      row(chk('statusLine.indValues', 'Values', st.indValues)),
      row(chk('statusLine.indBackground', 'Background', st.indBackground),
        `<div class="cs-slider-wrap">
          <input type="range" class="cs-slider" min="0" max="100" step="5" data-path="statusLine.indBackgroundOpacity" value="${st.indBackgroundOpacity}"${st.indBackground ? '' : ' disabled'}>
          <span id="cs-bg-op-val" class="cs-slider-val">${st.indBackgroundOpacity}%</span>
        </div>`),
    ].join(''));
  }

  renderScalesAndLines(sl, c) {
    const ratioVal = sl.priceToBarRatio || this.currentRatioString();
    return sec('PRICE SCALE', [
      row('<span class="cs-label">Currency and Unit</span>', sel('scalesAndLines.currencyUnit', [
        ['always', 'Always visible'], ['hover', 'Visible on hover'], ['hidden', 'Always invisible'],
      ], sl.currencyUnit)),
      row('<span class="cs-label">Scale modes (A and L)</span>', sel('scalesAndLines.scaleModes', [
        ['tap', 'Visible on tap'], ['always', 'Always visible'], ['hidden', 'Always invisible'],
      ], sl.scaleModes)),
      row(chk('scalesAndLines.lockRatio', 'Lock price to bar ratio', sl.lockRatio),
        `<input type="number" step="any" class="field cs-num-wide" data-path="scalesAndLines.priceToBarRatio" value="${esc(ratioVal)}"${sl.lockRatio ? '' : ' disabled'}>`),
      row('<span class="cs-label">Scales placement</span>', sel('scalesAndLines.scalesPlacement', [
        ['auto', 'Auto'], ['right', 'Right'], ['left', 'Left'],
      ], sl.scalesPlacement)),
    ].join('')) + sec('PRICE LABELS & LINES', [
      row(chk('scalesAndLines.noOverlappingLabels', 'No overlapping labels', sl.noOverlappingLabels)),
      row(chk('scalesAndLines.plusButton', 'Plus button', sl.plusButton)),
      row(chk('scalesAndLines.countdown', 'Countdown to bar close', sl.countdown)),
      row('<span class="cs-label">Symbol</span>', `<div class="cs-stack">
        <div class="cs-pair">${sel('scalesAndLines.symbolLabel', [
          ['valueLine', 'Value, line'], ['value', 'Value'], ['hidden', 'Hidden'],
        ], sl.symbolLabel)}${col('scalesAndLines.symbolColor', c.symbolColor, sl.symbolLabel === 'hidden')}</div>
        ${sel('scalesAndLines.symbolSubMode', [['scale', 'Value according to scale'], ['last', 'Last price']], sl.symbolSubMode, sl.symbolLabel === 'hidden')}
      </div>`, 'is-top'),
      row('<span class="cs-label">Previous day close</span>', `${sel('scalesAndLines.prevDayClose', [
        ['hidden', 'Hidden'], ['valueLine', 'Value, line'], ['line', 'Line'],
      ], sl.prevDayClose)}${col('scalesAndLines.prevDayCloseColor', c.prevDayCloseColor, sl.prevDayClose === 'hidden')}`),
      row('<span class="cs-label">Indicators and financials</span>', sel('scalesAndLines.indLabels', [
        ['value', 'Value'], ['nameValue', 'Name, value'], ['hidden', 'Hidden'],
      ], sl.indLabels)),
      row('<span class="cs-label">High and low</span>', `${sel('scalesAndLines.highLow', [
        ['hidden', 'Hidden'], ['valueLine', 'Value, line'], ['line', 'Line'],
      ], sl.highLow)}${col('scalesAndLines.highLowColor', c.highLowColor, sl.highLow === 'hidden')}`),
      row('<span class="cs-label">Bid and ask</span>', `${sel('scalesAndLines.bidAsk', [
        ['hidden', 'Hidden'], ['visible', 'Visible'],
      ], sl.bidAsk)}${col('scalesAndLines.bidColor', c.bidColor, sl.bidAsk === 'hidden')}${col('scalesAndLines.askColor', c.askColor, sl.bidAsk === 'hidden')}`),
    ].join('')) + sec('TIME SCALE', [
      row(chk('scalesAndLines.dayOfWeek', 'Day of week on labels', sl.dayOfWeek)),
      row('<span class="cs-label">Date format</span>', sel('scalesAndLines.dateFormat', [
        ["dd MMM 'yy", "Mon 29 Sep '97"], ['yyyy-MM-dd', '1997-09-29'], ['dd/MM/yyyy', '29/09/1997'], ['MM/dd/yyyy', '09/29/1997'],
      ], sl.dateFormat)),
      row('<span class="cs-label">Time hours format</span>', sel('scalesAndLines.timeFormat', [
        ['12h', '12-hours'], ['24h', '24-hours'],
      ], sl.timeFormat)),
      row(chk('scalesAndLines.saveLeftEdge', 'Save chart left edge position when changing interval', sl.saveLeftEdge)),
      row(chk('scalesAndLines.allowExtendedZoomOut', 'Allow extended zoom out', sl.allowExtendedZoomOut)),
    ].join(''));
  }

  renderCanvas(cv, c) {
    return sec('CHART BASIC STYLES', [
      row('<span class="cs-label">Background</span>', `${sel('canvas.bgType', [
        ['solid', 'Solid'], ['gradient', 'Gradient'],
      ], cv.bgType)}${col('canvas.bgColor', c.bgColor)}${cv.bgType === 'gradient' ? col('canvas.bgColor2', c.bgColor2) : ''}`),
      row(chk('canvas.vertGrid', 'Vertical grid lines', cv.vertGrid), col('canvas.vertGridColor', c.vertGridColor, !cv.vertGrid)),
      row(chk('canvas.horzGrid', 'Horizontal grid lines', cv.horzGrid), col('canvas.horzGridColor', c.horzGridColor, !cv.horzGrid)),
      row('<span class="cs-label">Crosshair</span>', `${col('canvas.crosshairColor', c.crosshairColor)}${sel('canvas.crosshairStyle', [
        ['dashed', 'Dashed'], ['solid', 'Solid'], ['dotted', 'Dotted'],
      ], cv.crosshairStyle)}`),
      row('<span class="cs-label">Watermark</span>', `${sel('canvas.watermark', [
        ['replay', 'Replay mode'], ['symbol', 'Symbol'], ['off', 'Off'],
      ], cv.watermark)}${col('canvas.watermarkColor', c.watermarkColor, cv.watermark === 'off')}`),
    ].join('')) + sec('SCALES', [
      row('<span class="cs-label">Text</span>', `${col('canvas.scaleTextColor', c.scaleTextColor)}${sel('canvas.scaleFontSize', [
        ['10', '10'], ['11', '11'], ['12', '12'], ['13', '13'], ['14', '14'], ['16', '16'],
      ], cv.scaleFontSize)}`),
      row('<span class="cs-label">Lines</span>', col('canvas.scaleLineColor', c.scaleLineColor)),
    ].join('')) + sec('BUTTONS', [
      row('<span class="cs-label">Navigation</span>', sel('canvas.navButtons', [
        ['tap', 'Visible on tap'], ['always', 'Always visible'], ['hidden', 'Always invisible'],
      ], cv.navButtons)),
      row('<span class="cs-label">Pane</span>', sel('canvas.paneButtons', [
        ['tap', 'Visible on tap'], ['always', 'Always visible'], ['hidden', 'Always invisible'],
      ], cv.paneButtons)),
    ].join('')) + sec('MARGINS', [
      row('<span class="cs-label">Top</span>', `<div class="cs-unit"><input type="number" min="0" max="45" step="1" class="field cs-num" data-path="canvas.marginTop" value="${cv.marginTop}"><span>%</span></div>`),
      row('<span class="cs-label">Bottom</span>', `<div class="cs-unit"><input type="number" min="0" max="45" step="1" class="field cs-num" data-path="canvas.marginBottom" value="${cv.marginBottom}"><span>%</span></div>`),
      row('<span class="cs-label">Right</span>', `<div class="cs-unit"><input type="number" min="0" max="100" step="1" class="field cs-num" data-path="canvas.marginRight" value="${cv.marginRight}"><span>bars</span></div>`),
    ].join(''));
  }

  renderTrading(tr) {
    return sec('CHART TRADING DISPLAY', [
      row(chk('trading.buySellButtons', 'Buy/sell buttons', tr.buySellButtons, {
        note: 'Quick Sell / Buy order buttons anchored on the chart',
      })),
      row(chk('trading.showPositions', 'Show active position line & P&L pill', tr.showPositions)),
      row(chk('trading.showOrders', 'Show working limit / stop orders', tr.showOrders)),
      row(chk('trading.showBrackets', 'Show SL & TP bracket lines and drag pills', tr.showBrackets)),
      row(chk('trading.showLiveHud', 'Show bottom trade P&L bar on chart', tr.showLiveHud)),
      row(chk('trading.showExecutions', 'Show historical fill arrows on candles', tr.showExecutions)),
      row(chk('trading.showMt5Lines', 'Show synced MT5 positions in Live chart mode', tr.showMt5Lines)),
    ].join('')) + sec('EXECUTION', [
      row(chk('trading.confirmClose', 'Ask confirmation before closing position from chart HUD', tr.confirmClose)),
    ].join(''));
  }

  renderAlerts(al) {
    const perm = 'Notification' in window ? Notification.permission : 'unsupported';
    return sec('CHART & NOTIFICATIONS', [
      row(chk('alerts.showLines', 'Show alert price lines on chart', al.showLines)),
      row(chk('alerts.sound', 'Play alert sound when triggered', al.sound)),
      row(chk('alerts.toast', 'Show on-screen alert card', al.toast)),
      row(chk('alerts.desktop', 'Send browser desktop notification', al.desktop),
        perm === 'default' ? '<button type="button" class="btn-ghost" data-cs-act="notify-perm">Enable</button>'
          : `<span class="cs-muted">${perm === 'granted' ? 'Allowed' : perm === 'denied' ? 'Blocked' : 'N/A'}</span>`),
    ].join('')) + sec('DEFAULT ALERT LINE', [
      row('<span class="cs-label">Line color</span>', col('alerts.defaultColor', al.defaultColor)),
      row('<span class="cs-label">Line style</span>', sel('alerts.defaultStyle', [
        ['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted'],
      ], al.defaultStyle)),
    ].join(''));
  }

  renderEvents(ev, c) {
    return sec('SESSION BREAKS', [
      row(chk('events.sessionBreaks', 'Session breaks', ev.sessionBreaks, {
        note: 'Vertical line wherever the trading day changes',
      }), `${col('events.sessionBreaksColor', c.sessionBreaksColor, !ev.sessionBreaks)}${sel('events.sessionBreaksStyle', [
        ['dotted', 'Dotted'], ['dashed', 'Dashed'], ['solid', 'Solid'],
      ], ev.sessionBreaksStyle || 'dotted', !ev.sessionBreaks)}`),
    ].join('')) + sec('ECONOMIC CALENDAR & NEWS', [
      row(chk('events.highImpactOnly', 'High-impact economic events only', ev.highImpactOnly)),
      row(chk('events.nextCountdown', 'Show countdown to next economic release in News', ev.nextCountdown)),
      row(chk('events.breakingBadges', 'Highlight breaking market headlines', ev.breakingBadges)),
    ].join('')) + sec('REPLAY EVENTS', [
      row(chk('events.replayWatermark', 'Show Replay Mode watermark while replaying', ev.replayWatermark)),
    ].join(''));
  }

  async requestNotifyPermission() {
    if (!('Notification' in window)) return;
    try { await Notification.requestPermission(); } catch {}
    this.renderTab();
  }

  renderTplMenu() {
    const list = loadSettingTemplates();
    this.tplMenu.innerHTML = `
      <form class="cs-tpl-save">
        <input class="field" name="name" placeholder="Save template as…" maxlength="48" autocomplete="off">
        <button type="submit" class="btn-ghost">Save</button>
      </form>
      <div class="menu-sep"></div>
      <button type="button" class="cs-tpl-item" data-tpl-act="defaults">Apply defaults</button>
      ${list.length ? `<div class="menu-sep"></div>${list.map((t) => `
        <div class="cs-tpl-row">
          <button type="button" class="cs-tpl-item" data-tpl-name="${esc(t.name)}">${esc(t.name)}</button>
          <button type="button" class="cs-tpl-del" data-tpl-del="${esc(t.name)}" title="Delete" aria-label="Delete">×</button>
        </div>`).join('')}` : ''}`;
  }

  async onTplClick(e) {
    const act = e.target.closest('[data-tpl-act]')?.dataset.tplAct;
    if (act === 'defaults') {
      const ok = await askConfirm({ title: 'Settings', message: 'Reset all chart settings to defaults?', confirmText: 'Reset', tone: 'danger' });
      if (!ok) return;
      this.draft = cloneSettings(DEFAULT_CHART_SETTINGS);
      setChartSettings(this.draft, { persist: false });
      this.tplMenu.hidden = true;
      this.renderTab();
      return;
    }
    const loadName = e.target.closest('[data-tpl-name]')?.dataset.tplName;
    if (loadName) {
      const item = loadSettingTemplates().find((x) => x.name === loadName);
      if (item) {
        this.draft = cloneSettings(item.settings);
        setChartSettings(this.draft, { persist: false });
        this.renderTab();
      }
      this.tplMenu.hidden = true;
      return;
    }
    const delName = e.target.closest('[data-tpl-del]')?.dataset.tplDel;
    if (delName) {
      deleteSettingTemplate(delName);
      this.renderTplMenu();
    }
  }

  onTplSubmit(e) {
    e.preventDefault();
    const input = e.target.elements.name;
    const name = input.value.trim();
    if (!name) return;
    saveSettingTemplate(name, this.draft || getChartSettings());
    input.value = '';
    this.renderTplMenu();
  }
}
