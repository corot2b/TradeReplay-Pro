// Movable replay controls that sit on the backtest chart (not the live chart, unless
// CHART_FEATURES.replayDock is switched on for both). Position is saved per chart workspace,
// the same way the favourite drawing tools bar remembers where it was left.

import { clampPosition, cleanPosition } from './favorite-tools.js';
import { esc, store } from './util.js';
import { t } from './i18n.js';
import { REPLAY_STEPS, REPLAY_SPEEDS } from './chart-view.js';

const POSITION_KEY = 'replayDockPosition';
const CUSTOM_JUMP_KEY = 'replayCustomJump';
export const DEFAULT_REPLAY_DOCK = { x: 16, y: 112 };
const DEFAULT_CUSTOM_JUMP = { name: 'Custom', hour12: 9, minute: 30, ampm: 'AM' };

const GRIP = '<svg viewBox="0 0 12 24" width="14" height="24" aria-hidden="true" fill="currentColor">'
  + [7, 12, 17].map((y) => `<circle cx="4" cy="${y}" r="1.2"/><circle cx="8" cy="${y}" r="1.2"/>`).join('')
  + '</svg>';
const ICON_PLAY = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M8 5v14l11-7z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6.5 5h4v14h-4zM13.5 5h4v14h-4z" fill="currentColor"/></svg>';
const ICON_STEP = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M5.5 5v14l9.5-7z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M18 5v14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const ICON_REWIND = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 5v14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M18.5 5l-9 7 9 7z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
const ICON_PREV = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M14.5 6l-6 6 6 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_EXIT = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';
const ICON_JUMP = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M5 18v-4a6 6 0 0 1 6-6h7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M14 4l5 4-5 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_GEAR = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M19.4 13a7.5 7.5 0 0 0 0-2l2.1-1.6-2-3.5-2.5 1a7.4 7.4 0 0 0-1.7-1L15 3h-4l-.3 2.9a7.4 7.4 0 0 0-1.7 1l-2.5-1-2 3.5L6.6 11a7.5 7.5 0 0 0 0 2l-2.1 1.6 2 3.5 2.5-1a7.4 7.4 0 0 0 1.7 1L11 21h4l.3-2.9a7.4 7.4 0 0 0 1.7-1l2.5 1 2-3.5zM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z" transform="translate(-1 0)"/></svg>';
const ICON_BACK = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M15 6l-6 6 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const positions = () => (store.get(POSITION_KEY, null) || {});
const readPosition = (mode) => cleanPosition(positions()[mode] || DEFAULT_REPLAY_DOCK);
const savePosition = (mode, position) => store.set(POSITION_KEY, { ...positions(), [mode]: cleanPosition(position) });

const normalizeCustomJump = (raw) => {
  const name = String(raw?.name || '').trim().slice(0, 28) || DEFAULT_CUSTOM_JUMP.name;
  const h = Number(raw?.hour12);
  const hour12 = Number.isFinite(h) ? Math.max(1, Math.min(12, Math.round(h))) : DEFAULT_CUSTOM_JUMP.hour12;
  const m = Number(raw?.minute);
  const minute = Number.isFinite(m) ? Math.max(0, Math.min(59, Math.round(m))) : DEFAULT_CUSTOM_JUMP.minute;
  const ampm = raw?.ampm === 'PM' ? 'PM' : 'AM';
  return { name, hour12, minute, ampm };
};
const readCustomJump = () => normalizeCustomJump(store.get(CUSTOM_JUMP_KEY, DEFAULT_CUSTOM_JUMP));
const saveCustomJump = (c) => {
  const clean = normalizeCustomJump(c);
  store.set(CUSTOM_JUMP_KEY, clean);
  return clean;
};
const to24Hour = (c) => {
  const h = c.hour12 % 12;
  return { hour24: c.ampm === 'PM' ? h + 12 : h, minute: c.minute };
};
const formatCustomTime = (c) => `${c.hour12}:${String(c.minute).padStart(2, '0')} ${c.ampm}`;
const rateIndex = (rate) => {
  const exact = REPLAY_SPEEDS.findIndex((v) => v === Number(rate));
  if (exact >= 0) return exact;
  let index = 0;
  for (let i = 0; i < REPLAY_SPEEDS.length; i++) if (REPLAY_SPEEDS[i] <= rate) index = i;
  return index;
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
    this.jumpOpen = false;
    this.editingCustom = false;
    this.custom = readCustomJump();
    this.draft = { ...this.custom };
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
    // Button activation and arrow navigation stay local; typing in inputs never triggers chart hotkeys.
    this.el.addEventListener('keydown', (e) => {
      if (e.target.closest('input, textarea')) {
        e.stopPropagation();
        if (e.key === 'Enter' && this.editingCustom) {
          e.preventDefault();
          this.saveCustomFromDom();
        } else if (e.key === 'Escape') {
          this.closeJump();
        }
        return;
      }
      if (e.key === 'Escape' && this.jumpOpen) { this.closeJump(); return; }
      if (e.key === ' ' || e.key === 'Enter' || (!e.altKey && !e.ctrlKey && !e.metaKey && ['ArrowLeft', 'ArrowRight'].includes(e.key))) e.stopPropagation();
    });
    this.body.addEventListener('click', (e) => {
      const ampmBtn = e.target.closest('[data-ampm]');
      if (ampmBtn) {
        this.draft.ampm = ampmBtn.dataset.ampm === 'PM' ? 'PM' : 'AM';
        this.body.querySelectorAll('[data-ampm]').forEach((b) => b.classList.toggle('on', b.dataset.ampm === this.draft.ampm));
        return;
      }
      const jumpAct = e.target.closest('[data-jump]')?.dataset.jump;
      const view = this.getView();
      if (jumpAct) {
        if (jumpAct === 'custom-settings') {
          this.draft = { ...this.custom };
          this.editingCustom = true;
          this.renderJumpPop();
          this.body.querySelector('[data-jump-name]')?.focus();
        } else if (jumpAct === 'back') {
          this.editingCustom = false;
          this.renderJumpPop();
        } else if (jumpAct === 'save') {
          this.saveCustomFromDom();
        } else if (view && (jumpAct === 'next-day' || jumpAct === 'next-session' || jumpAct === 'custom')) {
          this.hasStarted = true;
          this.closeJump();
          const opts = jumpAct === 'custom' ? to24Hour(this.custom) : {};
          view.replayJump(jumpAct, opts).then(() => this.sync());
        }
        return;
      }
      const act = e.target.closest('[data-dp]')?.dataset.dp;
      if (!act || !view) return;
      if (act === 'start') view.startReplayPick();
      else if (act === 'rewind') { this.hasStarted = true; view.replayRewind(); }
      else if (act === 'back') { this.hasStarted = true; view.replayBack(); }
      else if (act === 'step') { this.hasStarted = true; view.pauseReplay(); view.replayStep(); }
      else if (act === 'play') { this.hasStarted = true; view.toggleReplayPlay(); }
      else if (act === 'jump') {
        this.jumpOpen = !this.jumpOpen;
        this.editingCustom = false;
        this.renderJumpPop();
        return;
      } else if (act === 'exit') {
        this.closeJump();
        view.stopReplay();
      }
      this.sync();
    });
    this.onDocPointerDown = (e) => {
      if (this.jumpOpen && !this.el.contains(e.target)) this.closeJump();
    };
    document.addEventListener('pointerdown', this.onDocPointerDown);
    this.body.addEventListener('change', (e) => {
      const sel = e.target.closest('[data-dp-step]');
      const view = this.getView();
      if (!sel || !view) return;
      view.setReplayStep(Number(sel.value));
      this.sync();
    });
    this.body.addEventListener('input', (e) => {
      const slider = e.target.closest('[data-dp-speed]');
      const view = this.getView();
      if (!slider || !view?.replay) return;
      const rate = REPLAY_SPEEDS[Number(slider.value)];
      if (!rate) return;
      view.setReplayRate(rate);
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
    if (!enabled) { this.closeJump(); this.endDrag(); return; }
    const r = view.replay;
    const active = !!r;
    if (!active) { this.hasStarted = false; this.closeJump(); }
    else if (r !== this.replayRef) { this.hasStarted = !!r.playing; }
    else if (r.playing) this.hasStarted = true;
    this.replayRef = r || null;
    const key = `${view.state.symbol}|${active ? 'on' : 'idle'}`;
    if (key !== this.key) {
      this.key = key;
      this.body.innerHTML = active
        ? `<button type="button" class="dp-rewind-btn" data-dp="rewind" title="Restart replay" aria-label="Restart replay">${ICON_REWIND}</button>
           <input type="range" class="dp-speed" data-dp-speed min="0" max="${REPLAY_SPEEDS.length - 1}" step="1" value="${rateIndex(r.rate)}" style="--dp-fill:${(rateIndex(r.rate) / (REPLAY_SPEEDS.length - 1)) * 100}%" aria-label="Replay speed">
           <button type="button" class="dp-back-btn" data-dp="back" title="Previous candle" aria-label="Previous candle">${ICON_PREV}</button>
           <button type="button" class="dp-play-btn" data-dp="play" title="${t('chart.replay.playTitle')}" aria-label="${t('chart.replay.playAria')}" aria-pressed="false">
             <span class="dp-ico">${ICON_PLAY}</span>
           </button>
           <select data-dp-step data-pk-search="off" title="${t('chart.replay.stepSizeTitle')}" aria-label="${t('chart.replay.stepSizeAria')}">
             ${REPLAY_STEPS.map(([v, l]) => `<option value="${v}"${v === r.step ? ' selected' : ''}>${l}</option>`).join('')}
           </select>
           <button type="button" class="dp-step-btn" data-dp="step" title="${t('chart.replay.stepTitle')}" aria-label="${t('chart.replay.stepAria')}">
             ${ICON_STEP}
           </button>
           <div class="dock-jump-wrap">
             <button type="button" class="dp-jump-btn" data-dp="jump" aria-haspopup="true" aria-expanded="false" title="Jump replay forward" aria-label="Jump replay forward">${ICON_JUMP}</button>
             <div class="dock-jump-pop" hidden></div>
           </div>
           <button type="button" class="dp-exit-btn" data-dp="exit" title="${t('chart.replay.exitTitle')}" aria-label="${t('chart.replay.exit')}">${ICON_EXIT}</button>`
        : `<button type="button" class="dock-start" data-dp="start" title="${t('chart.replay.startTitle')}">${ICON_PLAY}<span>${t('chart.replay.dockStart')}</span></button>`;
      this.renderJumpPop();
      this.place();
    }
    if (!active) return;
    const speedIdx = rateIndex(r.rate);
    const rate = REPLAY_SPEEDS[speedIdx];
    const play = this.body.querySelector('[data-dp="play"]');
    if (play) {
      const ico = play.querySelector('.dp-ico');
      if (ico) ico.innerHTML = r.playing ? ICON_PAUSE : ICON_PLAY;
      const title = r.playing ? t('chart.replay.pauseBtn') : (this.hasStarted ? t('chart.replay.resumeBtn') : t('chart.replay.playBtn'));
      play.title = title;
      play.setAttribute('aria-label', title);
      play.classList.toggle('on', r.playing);
      play.setAttribute('aria-pressed', r.playing ? 'true' : 'false');
    }
    const sel = this.body.querySelector('[data-dp-step]');
    if (sel && sel.value !== String(r.step)) sel.value = String(r.step);
    const slider = this.body.querySelector('[data-dp-speed]');
    if (slider) {
      if (slider.value !== String(speedIdx)) slider.value = String(speedIdx);
      slider.style.setProperty('--dp-fill', `${(speedIdx / (REPLAY_SPEEDS.length - 1)) * 100}%`);
      slider.title = `Replay speed: ${rate}×`;
      slider.setAttribute('aria-valuetext', `${rate}×`);
    }
  }

  closeJump() {
    if (!this.jumpOpen && !this.editingCustom) return;
    this.jumpOpen = false;
    this.editingCustom = false;
    this.renderJumpPop();
  }

  saveCustomFromDom() {
    const name = this.body.querySelector('[data-jump-name]')?.value;
    const hour12 = this.body.querySelector('[data-jump-hour]')?.value;
    const minute = this.body.querySelector('[data-jump-min]')?.value;
    this.custom = saveCustomJump({ name, hour12, minute, ampm: this.draft.ampm });
    this.draft = { ...this.custom };
    this.editingCustom = false;
    this.renderJumpPop();
  }

  renderJumpPop() {
    const pop = this.body.querySelector('.dock-jump-pop');
    const btn = this.body.querySelector('[data-dp="jump"]');
    if (!pop || !btn) return;
    btn.classList.toggle('on', this.jumpOpen);
    btn.setAttribute('aria-expanded', this.jumpOpen ? 'true' : 'false');
    pop.hidden = !this.jumpOpen;
    if (!this.jumpOpen) return;

    if (this.editingCustom) {
      pop.innerHTML = `
        <div class="dj-head">
          <button type="button" class="dj-back" data-jump="back" aria-label="Back">${ICON_BACK}</button>
          <span>Custom target</span>
        </div>
        <label class="dj-field">
          <span>Button name</span>
          <input type="text" data-jump-name maxlength="28" value="${esc(this.draft.name)}" placeholder="e.g. NY Open">
        </label>
        <div class="dj-field">
          <span>Time (AM / PM)</span>
          <div class="dj-time-row">
            <input type="number" data-jump-hour min="1" max="12" inputmode="numeric" value="${this.draft.hour12}" aria-label="Hour">
            <span class="dj-colon">:</span>
            <input type="number" data-jump-min min="0" max="59" inputmode="numeric" value="${String(this.draft.minute).padStart(2, '0')}" aria-label="Minute">
            <div class="dj-ampm" role="group" aria-label="AM or PM">
              <button type="button" data-ampm="AM" class="${this.draft.ampm === 'AM' ? 'on' : ''}">AM</button>
              <button type="button" data-ampm="PM" class="${this.draft.ampm === 'PM' ? 'on' : ''}">PM</button>
            </div>
          </div>
        </div>
        <button type="button" class="dj-save" data-jump="save">Save</button>`;
    } else {
      const c = this.custom;
      pop.innerHTML = `
        <button type="button" class="dock-jump-item" data-jump="next-day">
          <span class="dj-name">Next day</span>
          <span class="dj-hint">00:00</span>
        </button>
        <button type="button" class="dock-jump-item" data-jump="next-session">
          <span class="dj-name">Next session</span>
          <span class="dj-hint">Open</span>
        </button>
        <div class="dj-custom-row">
          <button type="button" class="dock-jump-item dj-custom-btn" data-jump="custom">
            <span class="dj-name">${esc(c.name)}</span>
            <span class="dj-time">${formatCustomTime(c)}</span>
          </button>
          <button type="button" class="dj-gear" data-jump="custom-settings" title="Edit custom time & name" aria-label="Edit custom time and name">${ICON_GEAR}</button>
        </div>`;
    }
    this.placeJumpPop();
  }

  placeJumpPop() {
    const pop = this.body.querySelector('.dock-jump-pop');
    if (!pop || pop.hidden) return;
    pop.style.transform = '';
    const dockRect = this.el.getBoundingClientRect();
    const hostRect = this.host.getBoundingClientRect();
    const openBelow = dockRect.top - hostRect.top < pop.offsetHeight + 16;
    pop.classList.toggle('below', openBelow);
    const popRect = pop.getBoundingClientRect();
    let dx = 0;
    if (popRect.left < hostRect.left + 8) dx = hostRect.left + 8 - popRect.left;
    else if (popRect.right > hostRect.right - 8) dx = hostRect.right - 8 - popRect.right;
    if (dx) pop.style.transform = `translateX(${Math.round(dx)}px)`;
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
    document.removeEventListener('pointerdown', this.onDocPointerDown);
    this.host.removeEventListener('scroll', this.onScroll);
    this.el.remove();
  }
}
