// Pure-black Fixed Range Volume Profile settings modal matching the uploaded video:
// Tabs: Inputs | Style | Coordinates | Visibility
// Footer: Template ▾ | Cancel | Ok

import { VP_DEFAULTS, vpOf } from './volume-profile.js';

const panel = { el: null, id: null, drawing: null, cfg: null, origCfg: null, tab: 'style', onChange: null, onReset: null, onCoordChange: null };

const checkRow = (key, label, on, colorKey = null, colorVal = null) => `
  <div class="ds-row">
    <label class="ds-row-left">
      <input type="checkbox" class="ds-check" data-vp="${key}"${on ? ' checked' : ''}>
      <span>${label}</span>
    </label>
    ${colorKey ? `<input type="color" class="ds-swatch" data-vp="${colorKey}" value="${colorVal}" aria-label="${label} color">` : ''}
  </div>`;

const colorRow = (colorKey, label, colorVal) => `
  <div class="ds-row">
    <span>${label}</span>
    <input type="color" class="ds-swatch" data-vp="${colorKey}" value="${colorVal}" aria-label="${label} color">
  </div>`;

function renderInputs(c) {
  return `
    <div class="ds-row">
      <span>Rows Layout</span>
      <select class="ds-select" data-vp="rowMode" aria-label="Rows Layout">
        <option value="rows"${c.rowMode === 'rows' ? ' selected' : ''}>Number of Rows</option>
        <option value="ticks"${c.rowMode === 'ticks' ? ' selected' : ''}>Ticks per Row</option>
      </select>
    </div>
    <div class="ds-row">
      <span>Row Size</span>
      ${c.rowMode === 'rows'
        ? `<input type="number" class="ds-input" data-vp="rows" min="1" max="500" step="1" value="${c.rows}" aria-label="Row Size">`
        : `<input type="number" class="ds-input" data-vp="ticks" min="1" max="500" step="1" value="${c.ticks}" aria-label="Ticks per Row">`}
    </div>
    <div class="ds-row">
      <span>Volume</span>
      <select class="ds-select" data-vp="volume" aria-label="Volume">
        <option value="updown"${c.volume === 'updown' ? ' selected' : ''}>Up/Down</option>
        <option value="total"${c.volume === 'total' ? ' selected' : ''}>Total</option>
      </select>
    </div>
    <div class="ds-row">
      <span>Value Area Volume</span>
      <input type="number" class="ds-input" data-vp="vaPercent" min="1" max="100" step="1" value="${c.vaPercent}" aria-label="Value Area Volume">
    </div>
    <div class="ds-row">
      <span>Session</span>
      <select class="ds-select" data-vp="session" aria-label="Session">
        <option value="all"${c.session === 'all' ? ' selected' : ''}>All / Custom Range</option>
        <option value="asia"${c.session === 'asia' ? ' selected' : ''}>Asia (00–08 UTC)</option>
        <option value="london"${c.session === 'london' ? ' selected' : ''}>London (07–16 UTC)</option>
        <option value="ny"${c.session === 'ny' ? ' selected' : ''}>New York (13–21 UTC)</option>
      </select>
    </div>
    <div class="ds-row">
      <span>Max Candles (0 = all)</span>
      <input type="number" class="ds-input" data-vp="maxCandles" min="0" max="10000" step="10" value="${c.maxCandles || 0}" aria-label="Max Candles">
    </div>
  `;
}

function renderStyle(c) {
  return `
    ${checkRow('showProfile', 'Volume profile', c.showProfile)}
    ${checkRow('showValues', 'Values', c.showValues, 'valuesColor', c.valuesColor)}
    <div class="ds-row">
      <span>Width (% of the box)</span>
      <input type="number" class="ds-input" data-vp="width" min="1" max="2000" step="10" value="${c.width}" aria-label="Width percent">
    </div>
    <div class="ds-row">
      <span>Placement</span>
      <select class="ds-select" data-vp="placement" aria-label="Placement">
        <option value="left"${c.placement === 'left' ? ' selected' : ''}>Left</option>
        <option value="right"${c.placement === 'right' ? ' selected' : ''}>Right</option>
      </select>
    </div>
    ${colorRow('up', 'Up Volume', c.up)}
    ${colorRow('down', 'Down Volume', c.down)}
    ${colorRow('vaUp', 'Value Area Up', c.vaUp)}
    ${colorRow('vaDown', 'Value Area Down', c.vaDown)}
    ${checkRow('vah', 'VAH', c.vah, 'vahColor', c.vahColor)}
    ${checkRow('val', 'VAL', c.val, 'valColor', c.valColor)}
    ${checkRow('poc', 'POC', c.poc, 'pocColor', c.pocColor)}
    ${checkRow('hvn', 'HVN (High Volume Node)', c.hvn, 'hvnColor', c.hvnColor)}
    ${checkRow('lvn', 'LVN (Low Volume Node)', c.lvn, 'lvnColor', c.lvnColor)}
    ${checkRow('devPoc', 'Developing Poc', c.devPoc, 'devPocColor', c.devPocColor)}
    ${checkRow('devVa', 'Developing VA', c.devVa, 'devVaColor', c.devVaColor)}
    ${checkRow('histBox', 'Histogram Box / Border', c.histBox, 'histBoxColor', c.histBoxColor)}
    ${checkRow('showBg', 'Background', c.showBg, 'bgColor', c.bgColor)}
    ${checkRow('priceLabels', 'Labels on price scale', c.priceLabels)}
  `;
}

function renderCoords(d) {
  const p1 = d?.p1 || { price: 0, time: 0 };
  const p2 = d?.p2 || { price: 0, time: 0 };
  return `
    <div class="ds-row"><span>Point 1 Price</span><input class="ds-input" data-vp-coord="p1.price" type="number" step="any" value="${p1.price}"></div>
    <div class="ds-row"><span>Point 2 Price</span><input class="ds-input" data-vp-coord="p2.price" type="number" step="any" value="${p2.price}"></div>
  `;
}

function renderVisibility() {
  return ['Seconds', 'Minutes', 'Hours', 'Days', 'Weeks', 'Months']
    .map((tf) => `<label class="ds-row"><span class="ds-row-left"><input type="checkbox" class="ds-check" checked><span>${tf}</span></span></label>`)
    .join('');
}

function render() {
  const card = panel.el.querySelector('.ds-modal-card');
  const { cfg, tab, drawing } = panel;
  card.innerHTML = `
    <div class="ds-modal-head">
      <h3>Fixed Range Volume Profile</h3>
      <button type="button" class="ds-modal-close" data-vp-act="cancel" aria-label="Close">×</button>
    </div>
    <div class="ds-tabs" role="tablist">
      <button type="button" class="ds-tab${tab === 'inputs' ? ' on' : ''}" data-vp-tab="inputs">Inputs</button>
      <button type="button" class="ds-tab${tab === 'style' ? ' on' : ''}" data-vp-tab="style">Style</button>
      <button type="button" class="ds-tab${tab === 'coords' ? ' on' : ''}" data-vp-tab="coords">Coordinates</button>
      <button type="button" class="ds-tab${tab === 'vis' ? ' on' : ''}" data-vp-tab="vis">Visibility</button>
    </div>
    <div class="ds-body">
      ${tab === 'inputs' ? renderInputs(cfg) : tab === 'style' ? renderStyle(cfg) : tab === 'coords' ? renderCoords(drawing) : renderVisibility()}
    </div>
    <div class="ds-footer">
      <button type="button" class="ds-btn-ghost" data-vp-act="reset">Template ▾</button>
      <div class="ds-footer-right">
        <button type="button" class="ds-btn-cancel" data-vp-act="cancel">Cancel</button>
        <button type="button" class="ds-btn-ok" data-vp-act="ok">Ok</button>
      </div>
    </div>
  `;
}

function commit(patch) {
  panel.cfg = vpOf({ vp: { ...panel.cfg, ...patch } });
  panel.onChange?.({ ...panel.cfg });
}

function ensurePanel() {
  if (panel.el) return;
  const el = document.createElement('div');
  el.className = 'ds-modal vp-modal';
  el.hidden = true;
  el.innerHTML = '<div class="ds-modal-card" role="dialog" aria-label="Fixed Range Volume Profile settings"></div>';
  document.body.append(el);
  panel.el = el;

  el.addEventListener('mousedown', (e) => { if (e.target === el) closeVpPanel(); });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeVpPanel();
    e.stopPropagation();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !el.hidden) { closeVpPanel(); e.stopPropagation(); }
  });

  el.addEventListener('input', (e) => {
    const key = e.target.dataset.vp;
    if (!key) return;
    if (e.target.type === 'color') commit({ [key]: e.target.value });
  });

  el.addEventListener('change', (e) => {
    const key = e.target.dataset.vp;
    if (e.target.dataset.vpCoord && panel.drawing) {
      const [pt, f] = e.target.dataset.vpCoord.split('.');
      const num = Number(e.target.value);
      if (Number.isFinite(num) && panel.drawing[pt]) {
        panel.drawing[pt][f] = num;
        panel.onCoordChange?.(panel.drawing);
      }
      return;
    }
    if (!key) return;
    if (e.target.type === 'color') {
      commit({ [key]: e.target.value });
      return;
    }
    if (key === 'width' || key === 'rows' || key === 'ticks' || key === 'vaPercent' || key === 'maxCandles') {
      const input = e.target;
      const num = Number(input.value);
      if (input.value !== '' && Number.isFinite(num)) commit({ [key]: num });
      input.value = String(panel.cfg[key]);
    } else if (key === 'rowMode') {
      commit({ rowMode: e.target.value });
      render();
    } else if (key === 'placement' || key === 'volume' || key === 'distribution' || key === 'session') {
      commit({ [key]: e.target.value });
    } else {
      commit({ [key]: e.target.checked });
    }
  });

  el.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-vp-tab]');
    if (tab) { panel.tab = tab.dataset.vpTab; render(); return; }
    const act = e.target.closest('[data-vp-act]')?.dataset.vpAct;
    if (act === 'ok') closeVpPanel();
    else if (act === 'cancel') {
      if (panel.origCfg) panel.onChange?.(panel.origCfg);
      closeVpPanel();
    } else if (act === 'reset') {
      panel.cfg = { ...VP_DEFAULTS };
      panel.onReset?.();
      render();
    }
  });
}

export function openVpPanel(_anchor, drawing, { onChange, onReset, onCoordChange } = {}) {
  ensurePanel();
  panel.id = drawing.id;
  panel.drawing = drawing;
  panel.cfg = vpOf(drawing);
  panel.origCfg = structuredClone(panel.cfg);
  panel.tab = 'style';
  panel.onChange = onChange;
  panel.onReset = onReset;
  panel.onCoordChange = onCoordChange;
  render();
  panel.el.hidden = false;
}

export function closeVpPanel() {
  if (panel.el) panel.el.hidden = true;
  panel.id = null;
  panel.onChange = null;
  panel.onReset = null;
  panel.onCoordChange = null;
}

export const vpPanelId = () => (panel.el && !panel.el.hidden ? panel.id : null);
