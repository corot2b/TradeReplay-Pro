// Pure-black Fib Retracement settings modal matching the reference video (Video 1):
// Tabs: Style | Coordinates | Visibility
// Style: Trend line + color, Levels line width/style, Extend dropdown, 2-column level grid,
//        Use one color, Background opacity slider, Template ▾, Cancel, Ok.

import { fibOf, formatLevel, parseLevel, setLevel, setOption } from './fib.js';

const panel = { el: null, id: null, drawing: null, cfg: null, origCfg: null, tab: 'style', onChange: null, onReset: null };

const extendVal = (cfg) => (cfg.extendLeft && cfg.extendRight ? 'both' : cfg.extendLeft ? 'left' : cfg.extendRight ? 'right' : 'none');

function renderStyle(cfg) {
  const ext = extendVal(cfg);
  return `
    <div class="ds-row">
      <label class="ds-row-left">
        <input type="checkbox" class="ds-check" data-fib="opt" data-key="trend"${cfg.trend ? ' checked' : ''}>
        <span>Trend line</span>
      </label>
      <input type="color" class="ds-swatch" data-fib="field" data-key="trendColor" value="${cfg.trendColor}" aria-label="Trend line color">
    </div>
    <div class="ds-row">
      <span>Levels line</span>
      <div class="ds-row-right">
        <select class="ds-select" data-fib="field" data-key="lineWidth" aria-label="Levels line width">
          ${[1, 2, 3, 4].map((w) => `<option value="${w}"${cfg.lineWidth === w ? ' selected' : ''}>${w}px</option>`).join('')}
        </select>
        <select class="ds-select" data-fib="field" data-key="lineStyle" aria-label="Levels line style">
          <option value="solid"${cfg.lineStyle === 'solid' ? ' selected' : ''}>Solid</option>
          <option value="dashed"${cfg.lineStyle === 'dashed' ? ' selected' : ''}>Dashed</option>
          <option value="dotted"${cfg.lineStyle === 'dotted' ? ' selected' : ''}>Dotted</option>
        </select>
      </div>
    </div>
    <div class="ds-row">
      <span>Extend</span>
      <select class="ds-select" data-fib="extend" aria-label="Extend lines">
        <option value="none"${ext === 'none' ? ' selected' : ''}>Don't extend</option>
        <option value="left"${ext === 'left' ? ' selected' : ''}>Extend left</option>
        <option value="right"${ext === 'right' ? ' selected' : ''}>Extend right</option>
        <option value="both"${ext === 'both' ? ' selected' : ''}>Extend both</option>
      </select>
    </div>
    <div class="fib-grid">
      ${cfg.levels.map((l, i) => `
        <div class="fib-grid-row" data-i="${i}">
          <input type="checkbox" class="ds-check" data-fib="on"${l.on ? ' checked' : ''} aria-label="Toggle level ${formatLevel(l.value)}">
          <input type="text" inputmode="decimal" class="ds-input" data-fib="value" value="${formatLevel(l.value)}" aria-label="Level value">
          <input type="color" class="ds-swatch" data-fib="color" value="${cfg.useOneColor ? cfg.oneColor : l.color}" aria-label="Level color">
        </div>`).join('')}
    </div>
    <div class="ds-row">
      <label class="ds-row-left">
        <input type="checkbox" class="ds-check" data-fib="opt" data-key="useOneColor"${cfg.useOneColor ? ' checked' : ''}>
        <span>Use one color</span>
      </label>
      <input type="color" class="ds-swatch" data-fib="field" data-key="oneColor" value="${cfg.oneColor}" aria-label="Single level color">
    </div>
    <div class="fib-opacity-row">
      <label class="ds-row-left">
        <input type="checkbox" class="ds-check" data-fib="opt" data-key="fill"${cfg.fill ? ' checked' : ''}>
        <span>Background</span>
      </label>
      <input type="range" min="0" max="60" value="${cfg.bgOpacity}" data-fib="field" data-key="bgOpacity" aria-label="Background opacity">
    </div>
    <div class="ds-row">
      <label class="ds-row-left">
        <input type="checkbox" class="ds-check" data-fib="opt" data-key="showLevel"${cfg.showLevel ? ' checked' : ''}>
        <span>Levels</span>
      </label>
      <label class="ds-row-left">
        <input type="checkbox" class="ds-check" data-fib="opt" data-key="showPrice"${cfg.showPrice ? ' checked' : ''}>
        <span>Prices</span>
      </label>
      <label class="ds-row-left">
        <input type="checkbox" class="ds-check" data-fib="opt" data-key="log"${cfg.log ? ' checked' : ''}>
        <span>Log</span>
      </label>
    </div>
  `;
}

function renderCoords(d) {
  const p1 = d?.p1 || { price: 0, time: 0 };
  const p2 = d?.p2 || { price: 0, time: 0 };
  return `
    <div class="ds-row"><span>Point 1 Price</span><input class="ds-input" data-coord="p1.price" type="number" step="any" value="${p1.price}"></div>
    <div class="ds-row"><span>Point 2 Price</span><input class="ds-input" data-coord="p2.price" type="number" step="any" value="${p2.price}"></div>
  `;
}

function renderVisibility() {
  return ['Seconds', 'Minutes', 'Hours', 'Days', 'Weeks', 'Months']
    .map((tf) => `<label class="ds-row"><span class="ds-row-left"><input type="checkbox" class="ds-check" checked><span>${tf}</span></span></label>`)
    .join('');
}

function render() {
  const card = panel.el.querySelector('.fib-modal-card');
  const { cfg, tab, drawing } = panel;
  card.innerHTML = `
    <div class="ds-modal-head">
      <h3>Fib Retracement</h3>
      <button type="button" class="ds-modal-close" data-fib="cancel" aria-label="Close">×</button>
    </div>
    <div class="ds-tabs" role="tablist">
      <button type="button" class="ds-tab${tab === 'style' ? ' on' : ''}" data-fib-tab="style">Style</button>
      <button type="button" class="ds-tab${tab === 'coords' ? ' on' : ''}" data-fib-tab="coords">Coordinates</button>
      <button type="button" class="ds-tab${tab === 'vis' ? ' on' : ''}" data-fib-tab="vis">Visibility</button>
    </div>
    <div class="ds-body">
      ${tab === 'style' ? renderStyle(cfg) : tab === 'coords' ? renderCoords(drawing) : renderVisibility()}
    </div>
    <div class="ds-footer">
      <button type="button" class="ds-btn-ghost" data-fib="reset">Template ▾</button>
      <div class="ds-footer-right">
        <button type="button" class="ds-btn-cancel" data-fib="cancel">Cancel</button>
        <button type="button" class="ds-btn-ok" data-fib="ok">Ok</button>
      </div>
    </div>
  `;
}

function commit(cfg) {
  panel.cfg = cfg;
  panel.onChange?.(cfg);
}

function ensurePanel() {
  if (panel.el) return;
  const el = document.createElement('div');
  el.className = 'fib-modal';
  el.hidden = true;
  el.innerHTML = '<div class="fib-modal-card" role="dialog" aria-label="Fib Retracement settings"></div>';
  document.body.append(el);
  panel.el = el;

  el.addEventListener('mousedown', (e) => { if (e.target === el) closeFibPanel(); });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeFibPanel();
    e.stopPropagation();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !el.hidden) { closeFibPanel(); e.stopPropagation(); }
  });

  el.addEventListener('input', (e) => {
    const row = e.target.closest('.fib-grid-row');
    if (e.target.dataset.fib === 'color' && row) {
      commit(setLevel(panel.cfg, Number(row.dataset.i), { color: e.target.value }));
    } else if (e.target.dataset.fib === 'field') {
      const k = e.target.dataset.key;
      const v = k === 'bgOpacity' || k === 'lineWidth' ? Number(e.target.value) : e.target.value;
      commit({ ...panel.cfg, [k]: v });
    }
  });

  el.addEventListener('change', (e) => {
    const input = e.target;
    const row = input.closest('.fib-grid-row');
    const i = row ? Number(row.dataset.i) : -1;
    if (input.dataset.fib === 'on' && row) commit(setLevel(panel.cfg, i, { on: input.checked }));
    else if (input.dataset.fib === 'opt') {
      commit(setOption(panel.cfg, input.dataset.key, input.checked));
      if (input.dataset.key === 'useOneColor') render();
    } else if (input.dataset.fib === 'extend') {
      const v = input.value;
      commit({ ...panel.cfg, extendLeft: v === 'left' || v === 'both', extendRight: v === 'right' || v === 'both' });
    } else if (input.dataset.fib === 'field') {
      const k = input.dataset.key;
      const v = k === 'bgOpacity' || k === 'lineWidth' ? Number(input.value) : input.value;
      commit({ ...panel.cfg, [k]: v });
    } else if (input.dataset.fib === 'value' && row) {
      const val = parseLevel(input.value);
      if (val == null) input.value = formatLevel(panel.cfg.levels[i].value);
      else { commit(setLevel(panel.cfg, i, { value: val })); input.value = formatLevel(val); }
    } else if (input.dataset.coord && panel.drawing) {
      const [pt, field] = input.dataset.coord.split('.');
      const num = Number(input.value);
      if (Number.isFinite(num) && panel.drawing[pt]) {
        panel.drawing[pt][field] = num;
        panel.onCoordChange?.(panel.drawing);
      }
    }
  });

  el.addEventListener('click', (e) => {
    const tBtn = e.target.closest('[data-fib-tab]');
    if (tBtn) { panel.tab = tBtn.dataset.fibTab; render(); return; }
    const btn = e.target.closest('button[data-fib]');
    if (!btn) return;
    const what = btn.dataset.fib;
    if (what === 'ok') closeFibPanel();
    else if (what === 'cancel') {
      if (panel.origCfg) panel.onChange?.(panel.origCfg);
      closeFibPanel();
    } else if (what === 'reset') {
      panel.cfg = fibOf({});
      panel.onReset?.();
      render();
    }
  });
}

export function openFibPanel(_anchor, drawing, { onChange, onReset, onCoordChange }) {
  ensurePanel();
  panel.id = drawing.id;
  panel.drawing = drawing;
  panel.cfg = fibOf(drawing);
  panel.origCfg = structuredClone(panel.cfg);
  panel.tab = 'style';
  panel.onChange = onChange;
  panel.onReset = onReset;
  panel.onCoordChange = onCoordChange;
  render();
  panel.el.hidden = false;
}

export function closeFibPanel() {
  if (panel.el) panel.el.hidden = true;
  panel.id = null;
  panel.onChange = null;
  panel.onReset = null;
  panel.onCoordChange = null;
}

export const fibPanelId = () => (panel.el && !panel.el.hidden ? panel.id : null);
