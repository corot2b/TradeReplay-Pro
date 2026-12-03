// Movable replay controls that sit on the backtest chart (not the live chart, unless
// CHART_FEATURES.replayDock is switched on for both). Position is saved per chart workspace,
// the same way the favourite drawing tools bar remembers where it was left.

import { clampPosition, cleanPosition } from './favorite-tools.js';
import { store } from './util.js';
import { t } from './i18n.js';
import { REPLAY_STEPS } from './chart-view.js';

const POSITION_KEY = 'replayDockPosition';
export const DEFAULT_REPLAY_DOCK = { x: 16, y: 112 };

const GRIP = '<svg viewBox="0 0 12 24" width="14" height="24" aria-hidden="true" fill="currentColor">'
  + [7, 12, 17].map((y) => `<circle cx="4" cy="${y}" r="1.2"/><circle cx="8" cy="${y}" r="1.2"/>`).join('')
  + '</svg>';
const ICON_PLAY = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6.5 5h4v14h-4zM13.5 5h4v14h-4z" fill="currentColor"/></svg>';
const ICON_STEP = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M5.5 5v14l9.5-7z" fill="currentColor"/><path d="M16.5 5h2.7v14h-2.7z" fill="currentColor"/></svg>';
const ICON_EXIT = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';

const positions = () => (store.get(POSITION_KEY, null) || {});
const readPosition = (mode) => cleanPosition(positions()[mode] || DEFAULT_REPLAY_DOCK);
const savePosition = (mode, position) => store.set(POSITION_KEY, { ...positions(), [mode]: cleanPosition(position) });

const utcStamp = (seconds, daily, withSeconds = false) => {
  if (seconds == null) return '';
  const d = new Date(seconds * 1000);
  const p = (x) => String(x).padStart(2, '0');
  if (daily) return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
  const hm = `${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
  return withSeconds ? `${hm}:${p(d.getUTCSeconds())}` : hm;
};

const dockClockText = (view) => {
  const r = view?.replay;
  const active = Boolean(r && !view.replayPick && r.clock != null);
  const sec = active ? r.clock + (view.meta?.tzOffset || 0) : view?.lastBar?.time;
  const daily = Boolean(view?.tf?.daily && (!active || r.step >= 86400));
  return utcStamp(sec, daily, active && r.step < 60);
};

export class ReplayDock {
  constructor(host, { getView, mode = 'backtest', isEnabled }) {
    this.host = host;
    this.getView = getView;
    this.isEnabled = isEnabled || (() => true);
    this.mode = mode;
    this.position = readPosition(mode);
    this.drag = null;
    this.key = '';
    this.hasStarted = false;
    this.replayRef = null;
    this.el = document.createElement('div');
    this.el.id = 'replay-dock';
    this.el.className = 'replay-dock';
    this.el.setAttribute('role', 'toolbar');
    this.el.setAttribute('aria-label', t('chart.dock.title'));
    this.el.innerHTML = `<button type="button" class="dock-grip" title="${t('draw.favorites.move')}" aria-label="${t('draw.favorites.move')}">${GRIP}</button>
      <div class="dock-body"></div>`;
    host.append(this.el);
    this.body = this.el.querySelector('.dock-body');
    this.grip = this.el.querySelector('.dock-grip');

    // Clicks and drags on the dock never reach the chart underneath it.
    for (const type of ['pointerdown', 'mousedown', 'click', 'dblclick', 'touchstart', 'wheel']) {
      this.el.addEventListener(type, (e) => e.stopPropagation());
    }
    // Button activation and arrow navigation stay local; other shortcuts still work.
    this.el.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter' || (!e.altKey && !e.ctrlKey && !e.metaKey && ['ArrowLeft', 'ArrowRight'].includes(e.key))) e.stopPropagation();
    });
    this.body.addEventListener('click', (e) => {
      const act = e.target.closest('[data-dp]')?.dataset.dp;
      const view = this.getView();
      if (!act || !view) return;
      if (act === 'start') view.startReplayPick();
      else if (act === 'step') { this.hasStarted = true; view.pauseReplay(); view.replayStep(); }
      else if (act === 'play') { this.hasStarted = true; view.toggleReplayPlay(); }
      else if (act === 'exit') view.stopReplay();
      this.sync();
    });
    this.body.addEventListener('change', (e) => {
      const sel = e.target.closest('[data-dp-step]');
      const view = this.getView();
      if (!sel || !view) return;
      view.setReplayStep(Number(sel.value));
      this.sync();
    });

    this.grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || this.drag) return;
      e.preventDefault();
      this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, start: { ...this.shownPosition }, position: { ...this.shownPosition } };
      this.grip.setPointerCapture(e.pointerId);
      this.el.classList.add('dragging');
    });
    this.grip.addEventListener('pointermove', (e) => {
      if (!this.drag || this.drag.id !== e.pointerId) return;
      e.preventDefault();
      this.drag.position = { x: this.drag.start.x + e.clientX - this.drag.x, y: this.drag.start.y + e.clientY - this.drag.y };
      this.place();
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      this.grip.addEventListener(type, (e) => { if (this.drag?.id === e.pointerId) this.endDrag(); });
    }
    this.onBlur = () => this.endDrag();
    window.addEventListener('blur', this.onBlur);
    this.onScroll = () => this.place();
    this.host.addEventListener('scroll', this.onScroll, { passive: true });
    this.observer = new ResizeObserver(() => this.place());
    this.observer.observe(this.host);
    this.observer.observe(this.el);
    this.sync();
  }

  setMode(mode) {
    this.mode = mode;
    this.position = readPosition(mode);
    this.key = '';
    this.sync();
  }

  /** Called when the active chart or its replay changes; redraws only when something changed. */
  sync() {
    const view = this.getView();
    const enabled = this.isEnabled(this.mode) && !!view;
    this.el.hidden = !enabled;
    if (!enabled) { this.endDrag(); return; }
    const r = view.replay;
    const active = !!r;
    if (!active) this.hasStarted = false;
    else if (r !== this.replayRef) { this.hasStarted = !!r.playing; }
    else if (r.playing) this.hasStarted = true;
    this.replayRef = r || null;
    const key = `${view.state.symbol}|${active ? `on|${r.step}` : 'idle'}`;
    if (key !== this.key) {
      this.key = key;
      this.body.innerHTML = active
        ? `<button type="button" class="dp-play-btn" data-dp="play" title="${t('chart.replay.playTitle')}" aria-label="${t('chart.replay.playAria')}" aria-pressed="false">
             <span class="dp-ico">${ICON_PLAY}</span><span class="dp-lbl">${t('chart.replay.playBtn')}</span>
           </button>
           <button type="button" class="dp-step-btn" data-dp="step" title="${t('chart.replay.stepTitle')}" aria-label="${t('chart.replay.stepAria')}">
             ${ICON_STEP}<span class="dp-step-lbl">${t('chart.replay.stepBtn')}</span>
           </button>
           <select data-dp-step data-pk-search="off" title="${t('chart.replay.stepSizeTitle')}" aria-label="${t('chart.replay.stepSizeAria')}">
             ${REPLAY_STEPS.map(([v, l]) => `<option value="${v}"${v === r.step ? ' selected' : ''}>${l}</option>`).join('')}
           </select>
           <span class="dock-sep" aria-hidden="true"></span>
           <span class="dock-time">${dockClockText(view)}</span>
           <button type="button" class="dp-exit-btn" data-dp="exit" title="${t('chart.replay.exitTitle')}" aria-label="${t('chart.replay.exit')}">${ICON_EXIT}</button>`
        : `<button type="button" class="dock-start" data-dp="start" title="${t('chart.replay.startTitle')}">${ICON_PLAY}<span>${t('chart.replay.dockStart')}</span></button>`;
      this.place();
    }
    if (!active) return;
    const play = this.body.querySelector('[data-dp="play"]');
    if (play) {
      const ico = play.querySelector('.dp-ico');
      const lbl = play.querySelector('.dp-lbl');
      if (ico) ico.innerHTML = r.playing ? ICON_PAUSE : ICON_PLAY;
      if (lbl) lbl.textContent = r.playing ? t('chart.replay.pauseBtn') : (this.hasStarted ? t('chart.replay.resumeBtn') : t('chart.replay.playBtn'));
      play.classList.toggle('on', r.playing);
      play.setAttribute('aria-pressed', r.playing ? 'true' : 'false');
    }
    const sel = this.body.querySelector('[data-dp-step]');
    if (sel && sel.value !== String(r.step)) sel.value = String(r.step);
    const stamp = this.body.querySelector('.dock-time');
    if (stamp) stamp.textContent = dockClockText(view);
  }

  place() {
    if (this.el.hidden) return;
    const area = { width: this.host.clientWidth, height: this.host.clientHeight };
    const bar = this.el.getBoundingClientRect();
    this.shownPosition = clampPosition(this.drag?.position || this.position, area, bar);
    this.el.style.left = `${this.shownPosition.x + this.host.scrollLeft}px`;
    this.el.style.top = `${this.shownPosition.y + this.host.scrollTop}px`;
  }

  endDrag() {
    if (!this.drag) return;
    const id = this.drag.id;
    this.drag = null;
    this.el.classList.remove('dragging');
    if (this.grip.hasPointerCapture(id)) this.grip.releasePointerCapture(id);
    savePosition(this.mode, this.shownPosition);
    this.position = { ...this.shownPosition };
  }

  destroy() {
    this.endDrag();
    this.observer.disconnect();
    window.removeEventListener('blur', this.onBlur);
    this.host.removeEventListener('scroll', this.onScroll);
    this.el.remove();
  }
}
