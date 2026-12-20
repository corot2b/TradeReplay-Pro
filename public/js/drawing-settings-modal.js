// Pure-black Drawing Style Modal (Rectangle & general drawings) matching Image 4:
// Tabs: Style | Text | Coordinates | Visibility
// Footer: Template ▾ | Cancel | Ok

let modal = null;
let state = { drawing: null, orig: null, tab: 'style', onChange: null, title: 'Drawing' };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function renderBody() {
  const { drawing: d, tab } = state;
  if (tab === 'style') {
    const ext = d.extendLeft && d.extendRight ? 'both' : d.extendLeft ? 'left' : d.extendRight ? 'right' : 'none';
    const color = d.color || '#3B82F6';
    const midColor = d.midColor || color;
    const bgColor = d.fillColor || '#0D1B3E';
    return `
      <div class="ds-row">
        <span>Line</span>
        <div class="ds-row-right">
          <input type="color" class="ds-swatch" data-ds="color" value="${esc(color)}" aria-label="Line color">
          <input type="range" min="1" max="6" value="${d.lineWidth || d.width || 2}" data-ds="lineWidth" style="width:90px;accent-color:#2563EB;">
        </div>
      </div>
      <div class="ds-row">
        <span>Extend</span>
        <select class="ds-select" data-ds="extend" aria-label="Extend">
          <option value="none"${ext === 'none' ? ' selected' : ''}>Don't extend</option>
          <option value="left"${ext === 'left' ? ' selected' : ''}>Extend left</option>
          <option value="right"${ext === 'right' ? ' selected' : ''}>Extend right</option>
          <option value="both"${ext === 'both' ? ' selected' : ''}>Extend both</option>
        </select>
      </div>
      <div class="ds-row">
        <label class="ds-row-left">
          <input type="checkbox" class="ds-check" data-ds="midline"${d.midline ? ' checked' : ''}>
          <span>Middle line</span>
        </label>
        <div class="ds-row-right">
          <input type="color" class="ds-swatch" data-ds="midColor" value="${esc(midColor)}" aria-label="Middle line color">
        </div>
      </div>
      <div class="ds-row">
        <span>Background</span>
        <input type="color" class="ds-swatch" data-ds="fillColor" value="${esc(bgColor)}" aria-label="Background color">
      </div>
      <div class="ds-row">
        <label class="ds-row-left">
          <input type="checkbox" class="ds-check" data-ds="showBorder"${d.showBorder !== false ? ' checked' : ''}>
          <span>Border / Boundary</span>
        </label>
      </div>
      <div class="ds-row">
        <label class="ds-row-left">
          <input type="checkbox" class="ds-check" data-ds="priceLabels"${d.priceLabels ? ' checked' : ''}>
          <span>Price labels</span>
        </label>
      </div>
      <div class="ds-row">
        <label class="ds-row-left">
          <input type="checkbox" class="ds-check" data-ds="timeLabels"${d.timeLabels ? ' checked' : ''}>
          <span>Time labels</span>
        </label>
      </div>
    `;
  }
  if (tab === 'text') {
    return `
      <label style="display:flex;flex-direction:column;gap:6px;font-size:13px;color:#A1A1AA;">
        Label text
        <textarea class="ds-input" rows="3" style="height:auto;padding:8px;" data-ds="label" placeholder="Optional note displayed on shape">${esc(d.label || '')}</textarea>
      </label>
      <div class="ds-row">
        <span>Text color</span>
        <input type="color" class="ds-swatch" data-ds="textColor" value="${esc(d.textColor || '#FFFFFF')}">
      </div>
      <div class="ds-row">
        <span>Font size</span>
        <input type="number" class="ds-input" style="width:74px;" min="10" max="36" value="${d.size || 13}" data-ds="size">
      </div>
    `;
  }
  if (tab === 'coords') {
    return `
      <div class="ds-row"><span>Point 1 Price</span><input class="ds-input" data-ds-coord="p1.price" type="number" step="any" value="${d.p1?.price ?? 0}"></div>
      <div class="ds-row"><span>Point 2 Price</span><input class="ds-input" data-ds-coord="p2.price" type="number" step="any" value="${d.p2?.price ?? 0}"></div>
    `;
  }
  return ['Seconds', 'Minutes', 'Hours', 'Days', 'Weeks', 'Months']
    .map((tf) => `<label class="ds-row"><span class="ds-row-left"><input type="checkbox" class="ds-check" checked><span>${tf}</span></span></label>`)
    .join('');
}

function render() {
  const card = modal.querySelector('.ds-modal-card');
  card.innerHTML = `
    <div class="ds-modal-head">
      <h3>${esc(state.title)}</h3>
      <button type="button" class="ds-modal-close" data-ds-act="cancel" aria-label="Close">×</button>
    </div>
    <div class="ds-tabs" role="tablist">
      <button type="button" class="ds-tab${state.tab === 'style' ? ' on' : ''}" data-ds-tab="style">Style</button>
      <button type="button" class="ds-tab${state.tab === 'text' ? ' on' : ''}" data-ds-tab="text">Text</button>
      <button type="button" class="ds-tab${state.tab === 'coords' ? ' on' : ''}" data-ds-tab="coords">Coordinates</button>
      <button type="button" class="ds-tab${state.tab === 'vis' ? ' on' : ''}" data-ds-tab="vis">Visibility</button>
    </div>
    <div class="ds-body">${renderBody()}</div>
    <div class="ds-footer">
      <button type="button" class="ds-btn-ghost" data-ds-act="reset">Template ▾</button>
      <div class="ds-footer-right">
        <button type="button" class="ds-btn-cancel" data-ds-act="cancel">Cancel</button>
        <button type="button" class="ds-btn-ok" data-ds-act="ok">Ok</button>
      </div>
    </div>
  `;
}

function ensure() {
  if (modal) return modal;
  modal = document.createElement('div');
  modal.className = 'ds-modal';
  modal.hidden = true;
  modal.innerHTML = '<div class="ds-modal-card" role="dialog" aria-label="Drawing settings"></div>';
  document.body.append(modal);

  modal.addEventListener('mousedown', (e) => { if (e.target === modal) closeDrawingSettingsModal(); });
  modal.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeDrawingSettingsModal();
    e.stopPropagation();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.hidden) { closeDrawingSettingsModal(); e.stopPropagation(); }
  });

  modal.addEventListener('input', (e) => {
    const k = e.target.dataset.ds;
    if (!k || !state.drawing) return;
    if (e.target.type === 'checkbox') state.drawing[k] = e.target.checked;
    else if (k === 'lineWidth' || k === 'size') state.drawing[k] = Number(e.target.value);
    else state.drawing[k] = e.target.value;
    state.onChange?.(state.drawing);
  });

  modal.addEventListener('change', (e) => {
    const k = e.target.dataset.ds;
    if (k === 'extend' && state.drawing) {
      const v = e.target.value;
      state.drawing.extendLeft = v === 'left' || v === 'both';
      state.drawing.extendRight = v === 'right' || v === 'both';
      state.onChange?.(state.drawing);
    } else if (k && state.drawing) {
      if (e.target.type === 'checkbox') state.drawing[k] = e.target.checked;
      else if (k === 'lineWidth' || k === 'size') state.drawing[k] = Number(e.target.value);
      else state.drawing[k] = e.target.value;
      state.onChange?.(state.drawing);
    } else if (e.target.dataset.dsCoord && state.drawing) {
      const [pt, f] = e.target.dataset.dsCoord.split('.');
      const num = Number(e.target.value);
      if (Number.isFinite(num) && state.drawing[pt]) {
        state.drawing[pt][f] = num;
        state.onChange?.(state.drawing);
      }
    }
  });

  modal.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-ds-tab]');
    if (tab) { state.tab = tab.dataset.dsTab; render(); return; }
    const act = e.target.closest('[data-ds-act]')?.dataset.dsAct;
    if (act === 'ok') closeDrawingSettingsModal();
    else if (act === 'cancel') {
      if (state.drawing && state.orig) Object.assign(state.drawing, state.orig);
      state.onChange?.(state.drawing);
      closeDrawingSettingsModal();
    } else if (act === 'reset' && state.drawing) {
      state.drawing.showBorder = true;
      state.drawing.extendLeft = false;
      state.drawing.extendRight = false;
      state.drawing.midline = false;
      state.drawing.priceLabels = false;
      state.drawing.timeLabels = false;
      state.onChange?.(state.drawing);
      render();
    }
  });
  return modal;
}

export function openDrawingSettingsModal(drawing, { title = 'Drawing', onChange } = {}) {
  if (!drawing) return;
  ensure();
  state = { drawing, orig: structuredClone(drawing), tab: 'style', onChange, title };
  render();
  modal.hidden = false;
}

export function closeDrawingSettingsModal() {
  if (modal) modal.hidden = true;
}
