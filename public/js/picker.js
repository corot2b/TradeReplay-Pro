// Custom in-app pickers. The browser's own date, time, colour and select popups are
// replaced with one small glass panel so every change looks and behaves the same,
// on the dashboard, the chart, the editors and the settings pages.
//
// Date and colour inputs become read-only text fields: their value format stays
// exactly what the rest of the app already reads (YYYY-MM-DD, YYYY-MM-DDTHH:mm,
// HH:mm, #RRGGBB), only the popup is ours. Selects keep their native element (so
// forms, labels and existing change handlers keep working) and only the opening
// gesture is intercepted.

import { esc, store } from './util.js';

const WEEK = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const GRAY_PALETTE = [
  '#FFFFFF', '#F0F0F0', '#D9D9D9', '#BDBDBD', '#A1A1A1',
  '#858585', '#696969', '#4D4D4D', '#2E2E2E', '#000000',
];
const HUE_PALETTE = [
  '#F23645', '#FF9800', '#FFEB3B', '#4CAF50', '#009688',
  '#00BCD4', '#2962FF', '#3F51B5', '#9C27B0', '#E91E63',
];
const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const mixHex = (a, b, t) => {
  const pa = rgbOf(a);
  const pb = rgbOf(b);
  return `#${pa.map((v, i) => Math.round(v + (pb[i] - v) * t).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
};
// Ten columns: greys, vivid hues, four tints, then two shades — the familiar
// charting-platform colour sheet, generated so every hue keeps the same ramp.
const PALETTE = [
  ...GRAY_PALETTE,
  ...HUE_PALETTE,
  ...[0.82, 0.64, 0.42, 0.2].flatMap((t) => HUE_PALETTE.map((c) => mixHex(c, '#FFFFFF', t))),
  ...[0.24, 0.44].flatMap((t) => HUE_PALETTE.map((c) => mixHex(c, '#000000', t))),
];
const RECENT_KEY = 'recentColors';
const MAX_RECENT = 20;
const recentColors = () => {
  const saved = store.get(RECENT_KEY, []);
  if (!Array.isArray(saved)) return [];
  return [...new Set(saved.map(normalizeHex).filter(Boolean))].slice(0, MAX_RECENT);
};
const rememberColor = (hex) => {
  store.set(RECENT_KEY, [hex, ...recentColors().filter((c) => c !== hex)].slice(0, MAX_RECENT));
};

const pad = (n) => String(n).padStart(2, '0');
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const isoDate = (d) => `${d.y}-${pad(d.m + 1)}-${pad(d.d)}`;
const normalizeHex = (value) => {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(value || '').trim());
  if (!m) return null;
  const hex = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  return `#${hex.toUpperCase()}`;
};
const hexToHsv = (hex) => {
  const [r, g, b] = rgbOf(normalizeHex(hex) || '#4FA3F7').map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
};
const hsvToHex = (h, s, v) => {
  const hh = ((h % 360) + 360) % 360;
  const c = v * s;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = v - c;
  let r = 0; let g = 0; let b = 0;
  if (hh < 60) { r = c; g = x; }
  else if (hh < 120) { r = x; g = c; }
  else if (hh < 180) { g = c; b = x; }
  else if (hh < 240) { g = x; b = c; }
  else if (hh < 300) { r = x; b = c; }
  else { r = c; b = x; }
  const to = (n) => Math.round((n + m) * 255).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`.toUpperCase();
};
const parseParts = (value) => {
  if (!value) return null;
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(value);
  if (m) return { y: +m[1], m: +m[2] - 1, d: +m[3], h: m[4] ? +m[4] : 0, min: m[5] ? +m[5] : 0 };
  m = /^(\d{1,2}):(\d{2})/.exec(value);
  if (m) return { y: 0, m: 0, d: 0, h: +m[1], min: +m[2] };
  return null;
};
const parseBound = (value, isMax) => {
  const p = parseParts(value);
  if (!p) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    p.h = isMax ? 23 : 0;
    p.min = isMax ? 59 : 0;
  }
  return p;
};

let pop = null;
let current = null;
let frame = 0;
let lastPointerTouch = false;

function viewportBox() {
  const vv = window.visualViewport;
  if (!vv) return { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  return {
    left: vv.offsetLeft,
    top: vv.offsetTop,
    right: Math.min(innerWidth, vv.offsetLeft + vv.width),
    bottom: Math.min(innerHeight, vv.offsetTop + vv.height),
  };
}

function ensurePop() {
  if (pop) return pop;
  pop = document.createElement('div');
  pop.className = 'pk-pop';
  pop.hidden = true;
  pop.setAttribute('role', 'dialog');
  pop.addEventListener('pointerdown', (e) => e.stopPropagation());
  pop.addEventListener('click', onPopClick);
  pop.addEventListener('keydown', onPopKeydown);
  document.body.append(pop);
  return pop;
}

function place() {
  const anchor = current?.anchor;
  if (!anchor || !anchor.isConnected || !anchor.getClientRects().length) { closePicker(false); return; }
  const edge = 8;
  const gap = 6;
  const vp = viewportBox();
  pop.style.maxHeight = `${Math.max(120, Math.min(440, vp.bottom - vp.top - edge * 2))}px`;
  const r = anchor.getBoundingClientRect();
  const p = pop.getBoundingClientRect();
  let top = r.bottom + gap;
  if (top + p.height > vp.bottom - edge) {
    const above = r.top - p.height - gap;
    top = above >= vp.top + edge ? above : Math.max(vp.top + edge, vp.bottom - p.height - edge);
  }
  let left = r.left;
  if (left + p.width > vp.right - edge) left = vp.right - p.width - edge;
  pop.style.left = `${Math.round(Math.max(vp.left + edge, left))}px`;
  pop.style.top = `${Math.round(top)}px`;
}

function schedulePlace() {
  if (!pop || pop.hidden || frame) return;
  frame = requestAnimationFrame(() => { frame = 0; if (pop && !pop.hidden) place(); });
}

export function closePicker(focus = true) {
  if (!pop || pop.hidden) { current = null; return; }
  const anchor = current?.anchor;
  const wasTouch = !!current?.touch;
  pop.hidden = true;
  pop.innerHTML = '';
  pop.style.maxHeight = '';
  pop.style.zIndex = '';
  if (anchor) {
    anchor.setAttribute('aria-expanded', 'false');
    if (anchor.dataset?.pkKind === 'color') {
      const committed = normalizeHex(anchor.value) || '#4FA3F7';
      anchor.style.setProperty('--pk-swatch', committed);
    }
  }
  current = null;
  if (focus && !wasTouch && anchor?.isConnected) {
    try { anchor.focus({ preventScroll: true }); } catch { anchor.focus(); }
  }
}

export const pickerOpen = () => !!(pop && !pop.hidden);

function present(anchor, html, className, focusSelector, state) {
  ensurePop();
  closePicker(false);
  current = { anchor, ...state };
  pop.className = `pk-pop ${className}`;
  pop.innerHTML = html;
  // The floating Atlas panel stacks above the default picker layer; lift pickers
  // opened inside it so model/style/style selects never render underneath.
  pop.style.zIndex = anchor?.closest?.('.bf-ai-root') ? '600' : '';
  pop.hidden = false;
  pop.tabIndex = -1;
  if (state.label) pop.setAttribute('aria-label', state.label);
  else pop.removeAttribute('aria-label');
  pop.style.visibility = 'hidden';
  anchor.setAttribute('aria-expanded', 'true');
  place();
  pop.style.visibility = '';
  requestAnimationFrame(() => {
    if (!pop || pop.hidden) return;
    let target = focusSelector && pop.querySelector(focusSelector);
    // Avoid auto-focusing text fields on touch so the mobile keyboard stays closed until tapped.
    if (state.touch && target?.matches?.('input, textarea')) target = null;
    if (!target) target = pop.querySelector(state.touch ? 'button:not(.pk-x)' : 'input, button:not(.pk-x)');
    (target || (state.touch ? pop : null))?.focus({ preventScroll: true });
  });
}

// ---------------------------------------------------------------------------
// Selects
// ---------------------------------------------------------------------------

function optionsHtml(select, query = '') {
  const q = query.trim().toLowerCase();
  const rows = [];
  for (let i = 0; i < select.options.length; i++) {
    const o = select.options[i];
    if (o.hidden) continue;
    const label = (o.text || o.value || '—').trim();
    if (q && !`${label} ${o.value}`.toLowerCase().includes(q)) continue;
    const selected = o.selected;
    rows.push(`<button type="button" class="pk-opt${selected ? ' active' : ''}" role="option"
      aria-selected="${selected}" data-i="${i}" tabindex="-1"${o.disabled ? ' disabled' : ''}>
      <span class="pk-opt-label">${esc(label)}</span><span class="pk-check" aria-hidden="true">✓</span>
    </button>`);
  }
  return rows.join('') || '<div class="pk-empty">No matches</div>';
}

function markActive(index) {
  const items = [...pop.querySelectorAll('.pk-opt:not(:disabled)')];
  if (!items.length) return;
  const i = clamp(index, 0, items.length - 1);
  items.forEach((b, n) => b.classList.toggle('active', n === i));
  items[i].scrollIntoView({ block: 'nearest' });
}

function labelFor(select) {
  const direct = select.getAttribute('aria-label') || select.title;
  if (direct) return direct;
  const label = select.closest('label');
  if (label) {
    const text = [...label.childNodes]
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.textContent.trim())
      .filter(Boolean)
      .join(' ');
    if (text) return text;
    const span = label.querySelector('span');
    if (span?.textContent.trim()) return span.textContent.trim();
  }
  return 'Choose an option';
}

function openSelect(select, touch = false) {
  if (!select || select.disabled) return;
  if (pop && !pop.hidden && current?.anchor === select) { closePicker(); return; }
  const label = labelFor(select);
  const searchable = select.dataset.pkSearch !== 'off' && select.options.length > 14;
  const html = `
    <div class="pk-menu-head"><span>${esc(label)}</span>
      <button type="button" class="pk-x" data-pk-close aria-label="Close">×</button></div>
    ${searchable ? `<label class="pk-search">
      <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16 16l4.5 4.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
      <input type="text" placeholder="Search…" autocomplete="off" spellcheck="false" aria-label="Search options">
    </label>` : ''}
    <div class="pk-opts" role="listbox" aria-label="${esc(label)}">${optionsHtml(select)}</div>`;
  const focus = searchable && !touch ? '.pk-search input' : '.pk-opt[aria-selected="true"]';
  present(select, html, 'pk-menu', focus, { kind: 'select', select, touch });
  const selected = pop.querySelector('.pk-opt[aria-selected="true"]');
  if (selected) {
    selected.scrollIntoView({ block: 'nearest' });
  } else if (!searchable || touch) {
    const first = pop.querySelector('.pk-opt:not(:disabled)');
    first?.setAttribute('tabindex', '0');
    first?.focus({ preventScroll: true });
  }
  pop.querySelector('.pk-search input')?.addEventListener('input', (e) => {
    const list = pop.querySelector('.pk-opts');
    list.innerHTML = optionsHtml(select, e.target.value);
    markActive(0);
  });
}

function chooseOption(button) {
  const select = current?.select;
  if (!select || button.disabled) return;
  const option = select.options[Number(button.dataset.i)];
  if (!option || option.disabled) return;
  if (select.multiple) {
    option.selected = !option.selected;
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }
  select.value = option.value;
  select.dispatchEvent(new Event('input', { bubbles: true }));
  select.dispatchEvent(new Event('change', { bubbles: true }));
  closePicker();
}

function onMenuKey(e) {
  const items = [...pop.querySelectorAll('.pk-opt:not(:disabled)')];
  if (!items.length) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const dir = e.key === 'ArrowDown' ? 1 : -1;
    const at = items.findIndex((b) => b.classList.contains('active'));
    const next = at < 0 ? (dir === 1 ? 0 : items.length - 1) : (at + dir + items.length) % items.length;
    markActive(next);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    (items.find((b) => b.classList.contains('active')) || items[0]).click();
  } else if (e.key === 'Tab') {
    e.preventDefault();
    closePicker();
  }
}

// ---------------------------------------------------------------------------
// Dates and times
// ---------------------------------------------------------------------------

function daysMarkup(cal) {
  const { y, m } = cal.view;
  const first = new Date(y, m, 1);
  const start = new Date(y, m, 1 - ((first.getDay() + 6) % 7));
  const now = new Date();
  const todayKey = isoDate({ y: now.getFullYear(), m: now.getMonth(), d: now.getDate() });
  const selKey = isoDate(cal.date);
  const minKey = cal.min ? isoDate(cal.min) : null;
  const maxKey = cal.max ? isoDate(cal.max) : null;
  let html = '';
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const key = isoDate({ y: d.getFullYear(), m: d.getMonth(), d: d.getDate() });
    const disabled = (minKey && key < minKey) || (maxKey && key > maxKey);
    html += `<button type="button" class="pk-day${d.getMonth() !== m ? ' out' : ''}${key === todayKey ? ' today' : ''}${key === selKey ? ' sel' : ''}"
      data-day="${key}" role="gridcell" aria-selected="${key === selKey}" tabindex="${key === selKey ? 0 : -1}"
      ${disabled ? 'disabled' : ''} aria-label="${d.toDateString()}">${d.getDate()}</button>`;
  }
  return html;
}

function monthTitle(cal) {
  return new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(new Date(cal.view.y, cal.view.m, 1));
}

function timeRow(cal) {
  const hidden = cal.kind === 'date' ? ' hidden' : '';
  return `<div class="pk-time-row"${hidden}>
    <span class="pk-time-label">Time</span>
    <input class="pk-time-box pk-hour" inputmode="numeric" maxlength="2" value="${pad(cal.time.h)}" aria-label="Hour">
    <span class="pk-colon">:</span>
    <input class="pk-time-box pk-minute" inputmode="numeric" maxlength="2" value="${pad(cal.time.min)}" aria-label="Minute">
    <span class="pk-utc">UTC</span>
  </div>`;
}

function calendarHtml(cal) {
  const timeOnly = cal.kind === 'time';
  return `${timeOnly ? '<div class="pk-menu-head"><span>Choose time</span><button type="button" class="pk-x" data-pk-close aria-label="Close">×</button></div>' : `
    <div class="pk-cal-head">
      <button type="button" class="pk-nav" data-pk-nav="-1" aria-label="Previous month">‹</button>
      <span class="pk-cal-title">${monthTitle(cal)}</span>
      <button type="button" class="pk-nav" data-pk-nav="1" aria-label="Next month">›</button>
    </div>
    <div class="pk-week" aria-hidden="true">${WEEK.map((d) => `<span>${d}</span>`).join('')}</div>
    <div class="pk-days" role="grid">${daysMarkup(cal)}</div>`}
    ${timeRow(cal)}
    <div class="pk-foot">
      ${timeOnly ? '<button type="button" class="pk-btn ghost" data-pk-act="now">Now</button>'
        : '<button type="button" class="pk-btn ghost" data-pk-act="today">Today</button>'}
      <span class="pk-spacer"></span>
      <button type="button" class="pk-btn" data-pk-act="cancel">Cancel</button>
      <button type="button" class="pk-btn primary" data-pk-act="apply">Apply</button>
    </div>`;
}

function paintDays() {
  const cal = current?.cal;
  if (!cal) return;
  const days = pop.querySelector('.pk-days');
  const title = pop.querySelector('.pk-cal-title');
  if (days) days.innerHTML = daysMarkup(cal);
  if (title) title.textContent = monthTitle(cal);
}

function focusDay(key) {
  const button = pop.querySelector(`.pk-day[data-day="${key}"]`);
  if (button) button.focus({ preventScroll: true });
}

function readTime() {
  const h = clamp(Number(pop.querySelector('.pk-hour')?.value) || 0, 0, 23);
  const m = clamp(Number(pop.querySelector('.pk-minute')?.value) || 0, 0, 59);
  return { h, m };
}

function commitDate() {
  const cal = current?.cal;
  if (!cal) return;
  const input = current.anchor;
  const time = readTime();
  let value;
  if (cal.kind === 'time') {
    value = `${pad(time.h)}:${pad(time.m)}`;
  } else {
    let key = isoDate(cal.date);
    if (cal.min && key < isoDate(cal.min)) key = isoDate(cal.min);
    if (cal.max && key > isoDate(cal.max)) key = isoDate(cal.max);
    if (cal.kind === 'date') {
      value = key;
    } else {
      value = `${key}T${pad(time.h)}:${pad(time.m)}`;
      const min = cal.min ? `${isoDate(cal.min)}T${pad(cal.min.h)}:${pad(cal.min.min)}` : null;
      const max = cal.max ? `${isoDate(cal.max)}T${pad(cal.max.h)}:${pad(cal.max.min)}` : null;
      if (min && value < min) value = min;
      if (max && value > max) value = max;
    }
  }
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  closePicker();
}

function openDate(input, touch = false) {
  if (!input || input.disabled) return;
  const kind = input.dataset.pkKind || 'date';
  const min = parseBound(input.getAttribute('min'), false);
  const max = parseBound(input.getAttribute('max'), true);
  const parsed = parseParts(input.value);
  const now = new Date();
  let date = parsed && parsed.y
    ? { y: parsed.y, m: parsed.m, d: parsed.d }
    : { y: now.getFullYear(), m: now.getMonth(), d: now.getDate() };
  if (min && isoDate(date) < isoDate(min)) date = { y: min.y, m: min.m, d: min.d };
  if (max && isoDate(date) > isoDate(max)) date = { y: max.y, m: max.m, d: max.d };
  const cal = {
    kind, date, min, max,
    view: { y: date.y, m: date.m },
    time: { h: parsed?.h ?? 0, min: parsed?.min ?? 0 },
  };
  const focus = kind === 'time' ? (touch ? '.pk-btn.primary' : '.pk-hour') : '.pk-day.sel';
  present(input, calendarHtml(cal), kind === 'time' ? 'pk-time-card' : 'pk-cal', focus, { kind: 'date', cal, touch });
  for (const box of pop.querySelectorAll('.pk-time-box')) {
    const isHour = box.classList.contains('pk-hour');
    box.addEventListener('input', () => { box.value = box.value.replace(/\D/g, '').slice(0, 2); });
    box.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const limit = isHour ? 23 : 59;
        box.value = pad(clamp((Number(box.value) || 0) + (e.key === 'ArrowUp' ? 1 : -1), 0, limit));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        commitDate();
      }
    });
    box.addEventListener('blur', () => {
      box.value = pad(clamp(Number(box.value) || 0, 0, isHour ? 23 : 59));
    });
  }
  pop.querySelector('.pk-days')?.addEventListener('keydown', (e) => {
    const day = e.target.closest('.pk-day');
    if (!day) return;
    const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (delta) {
      e.preventDefault();
      const d = new Date(`${day.dataset.day}T00:00:00`);
      d.setDate(d.getDate() + delta);
      const next = { y: d.getFullYear(), m: d.getMonth(), d: d.getDate() };
      const key = isoDate(next);
      if ((cal.min && key < isoDate(cal.min)) || (cal.max && key > isoDate(cal.max))) return;
      cal.date = next;
      cal.view = { y: next.y, m: next.m };
      paintDays();
      focusDay(key);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      day.click();
    }
  });
}

// ---------------------------------------------------------------------------
// Colours
// ---------------------------------------------------------------------------

function swatchHtml(color, selected, tabindex) {
  return `<button type="button" class="pk-swatch${selected ? ' on' : ''}" data-color="${color}"
    style="--c:${color}" tabindex="${tabindex}" role="option" aria-selected="${selected}" aria-label="${color}"></button>`;
}

function colorHtml(value) {
  const hex = normalizeHex(value) || '#4FA3F7';
  const hsv = hexToHsv(hex);
  const storedRecent = recentColors();
  const inPalette = PALETTE.includes(hex);
  const recent = !inPalette && !storedRecent.includes(hex) ? [hex, ...storedRecent].slice(0, MAX_RECENT) : storedRecent;
  const swatches = PALETTE.map((c, i) => swatchHtml(c, c === hex, c === hex || (!inPalette && i === 0) ? 0 : -1)).join('');
  const recentHtml = recent.length ? `
    <div class="pk-recent">
      <div class="pk-section-label">Recent</div>
      <div class="pk-colors" role="listbox" aria-label="Recent colours">
        ${recent.map((c) => swatchHtml(c, c === hex, c === hex && !inPalette ? 0 : -1)).join('')}
      </div>
    </div>` : '';
  return `
    <div class="pk-studio">
      <div class="pk-sv" role="slider" tabindex="0" aria-label="Color saturation and brightness" style="--pk-hue:${hsv.h.toFixed(1)}">
        <span class="pk-sv-thumb" style="left:${(hsv.s * 100).toFixed(2)}%;top:${((1 - hsv.v) * 100).toFixed(2)}%"></span>
      </div>
      <div class="pk-hue" role="slider" tabindex="0" aria-label="Color hue" aria-valuemin="0" aria-valuemax="360" aria-valuenow="${Math.round(hsv.h)}">
        <span class="pk-hue-thumb" style="left:${((hsv.h / 360) * 100).toFixed(2)}%"></span>
      </div>
      <div class="pk-hex-row">
        <span class="pk-preview" style="--c:${hex}" aria-hidden="true"></span>
        <input class="pk-hex" value="${hex}" maxlength="7" spellcheck="false" autocomplete="off" aria-label="Hex colour">
        <button type="button" class="pk-btn primary" data-pk-act="apply">Apply</button>
      </div>
      <p class="pk-error" role="alert" hidden>Use a hex colour like #4FA3F7.</p>
    </div>
    <div class="pk-palette-wrap">
      <div class="pk-section-label">Swatches</div>
      <div class="pk-colors" role="listbox" aria-label="Colour palette">${swatches}</div>
      ${recentHtml}
    </div>`;
}

function syncStudio(hsv, updateField = true) {
  if (!pop || !current) return;
  current.hsv = hsv;
  const hex = hsvToHex(hsv.h, hsv.s, hsv.v);
  const sv = pop.querySelector('.pk-sv');
  const svThumb = pop.querySelector('.pk-sv-thumb');
  const hue = pop.querySelector('.pk-hue');
  const hueThumb = pop.querySelector('.pk-hue-thumb');
  if (sv) sv.style.setProperty('--pk-hue', hsv.h.toFixed(1));
  if (svThumb) {
    svThumb.style.left = `${(hsv.s * 100).toFixed(2)}%`;
    svThumb.style.top = `${((1 - hsv.v) * 100).toFixed(2)}%`;
  }
  if (hue) hue.setAttribute('aria-valuenow', String(Math.round(hsv.h)));
  if (hueThumb) hueThumb.style.left = `${((hsv.h / 360) * 100).toFixed(2)}%`;
  if (updateField) {
    const field = pop.querySelector('.pk-hex');
    if (field) field.value = hex;
  }
  pop.querySelector('.pk-preview')?.style.setProperty('--c', hex);
  pop.querySelectorAll('.pk-swatch').forEach((b) => {
    const on = b.dataset.color.toUpperCase() === hex;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  });
  const error = pop.querySelector('.pk-error');
  if (error) error.hidden = true;
  pop.querySelector('.pk-hex')?.removeAttribute('aria-invalid');
  // Live-preview swatch inside anchor while dragging.
  current.anchor?.style.setProperty('--pk-swatch', hex);
}

function previewColor(value) {
  const hex = normalizeHex(value);
  if (hex) {
    syncStudio(hexToHsv(hex), false);
    return;
  }
  pop.querySelector('.pk-preview')?.style.setProperty('--c', 'transparent');
  pop.querySelectorAll('.pk-swatch').forEach((b) => {
    b.classList.remove('on');
    b.setAttribute('aria-selected', 'false');
  });
  const error = pop.querySelector('.pk-error');
  if (error) error.hidden = true;
  pop.querySelector('.pk-hex')?.removeAttribute('aria-invalid');
}

function applyColor(value) {
  const hex = normalizeHex(value);
  const input = current?.anchor;
  if (!hex || !input) return;
  input.value = hex;
  input.style.setProperty('--pk-swatch', hex);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  rememberColor(hex);
  closePicker();
}

function commitColor() {
  const field = pop.querySelector('.pk-hex');
  const hex = normalizeHex(field?.value);
  if (!hex) {
    const error = pop.querySelector('.pk-error');
    if (error) error.hidden = false;
    field?.setAttribute('aria-invalid', 'true');
    field?.focus();
    return;
  }
  applyColor(hex);
}

function openColor(input, touch = false) {
  if (!input || input.disabled) return;
  if (pop && !pop.hidden && current?.anchor === input) { closePicker(); return; }
  const hex = normalizeHex(input.value) || '#4FA3F7';
  const hsv = hexToHsv(hex);
  present(input, colorHtml(hex), 'pk-color-card', '.pk-hex', { kind: 'color', color: hex, hsv, touch, label: 'Colour' });

  const sv = pop.querySelector('.pk-sv');
  const hue = pop.querySelector('.pk-hue');
  const updateSv = (e) => {
    const r = sv.getBoundingClientRect();
    const s = clamp((e.clientX - r.left) / Math.max(1, r.width), 0, 1);
    const v = 1 - clamp((e.clientY - r.top) / Math.max(1, r.height), 0, 1);
    syncStudio({ h: current.hsv.h, s, v });
  };
  const updateHue = (e) => {
    const r = hue.getBoundingClientRect();
    const h = clamp((e.clientX - r.left) / Math.max(1, r.width), 0, 1) * 359.9;
    syncStudio({ h, s: current.hsv.s, v: current.hsv.v });
  };
  const bindDrag = (el, fn) => {
    if (!el) return;
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      e.preventDefault();
      e.stopPropagation();
      el.setPointerCapture?.(e.pointerId);
      fn(e);
      const move = (ev) => fn(ev);
      const up = () => {
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', up);
        el.removeEventListener('pointercancel', up);
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
    });
  };
  bindDrag(sv, updateSv);
  bindDrag(hue, updateHue);

  sv?.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 0.1 : 0.03;
    let { h, s, v } = current.hsv;
    if (e.key === 'ArrowLeft') s = clamp(s - step, 0, 1);
    else if (e.key === 'ArrowRight') s = clamp(s + step, 0, 1);
    else if (e.key === 'ArrowUp') v = clamp(v + step, 0, 1);
    else if (e.key === 'ArrowDown') v = clamp(v - step, 0, 1);
    else if (e.key === 'Enter') { e.preventDefault(); commitColor(); return; }
    else return;
    e.preventDefault();
    syncStudio({ h, s, v });
  });
  hue?.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 18 : 4;
    let { h, s, v } = current.hsv;
    if (e.key === 'ArrowLeft') h = clamp(h - step, 0, 359.9);
    else if (e.key === 'ArrowRight') h = clamp(h + step, 0, 359.9);
    else if (e.key === 'Enter') { e.preventDefault(); commitColor(); return; }
    else return;
    e.preventDefault();
    syncStudio({ h, s, v });
  });

  for (const grid of pop.querySelectorAll('.pk-colors')) {
    grid.addEventListener('keydown', (e) => {
      const swatch = e.target.closest('.pk-swatch');
      if (!swatch) return;
      const all = [...grid.querySelectorAll('.pk-swatch')];
      const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -10, ArrowDown: 10 }[e.key];
      if (delta) {
        e.preventDefault();
        const next = all[clamp(all.indexOf(swatch) + delta, 0, all.length - 1)];
        if (!next) return;
        for (const b of all) b.tabIndex = -1;
        next.tabIndex = 0;
        next.focus();
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        applyColor(swatch.dataset.color);
      }
    });
  }
  const field = pop.querySelector('.pk-hex');
  field.addEventListener('input', () => previewColor(field.value));
  field.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commitColor(); }
  });
}

// ---------------------------------------------------------------------------
// Shared popup events
// ---------------------------------------------------------------------------

function onPopClick(e) {
  if (!current) return;
  if (e.target.closest('[data-pk-close]')) { closePicker(); return; }
  if (current.kind === 'select') {
    const option = e.target.closest('.pk-opt');
    if (option) chooseOption(option);
    return;
  }
  if (current.kind === 'date') {
    const cal = current.cal;
    const day = e.target.closest('.pk-day');
    if (day && !day.disabled) {
      const [y, m, d] = day.dataset.day.split('-').map(Number);
      cal.date = { y, m: m - 1, d };
      cal.view = { y, m: m - 1 };
      paintDays();
      focusDay(day.dataset.day);
      return;
    }
    const nav = e.target.closest('[data-pk-nav]');
    if (nav) {
      const d = new Date(cal.view.y, cal.view.m + Number(nav.dataset.pkNav), 1);
      cal.view = { y: d.getFullYear(), m: d.getMonth() };
      paintDays();
      return;
    }
    const act = e.target.closest('[data-pk-act]')?.dataset.pkAct;
    if (act === 'today') {
      const now = new Date();
      let date = { y: now.getFullYear(), m: now.getMonth(), d: now.getDate() };
      if (cal.min && isoDate(date) < isoDate(cal.min)) date = { y: cal.min.y, m: cal.min.m, d: cal.min.d };
      if (cal.max && isoDate(date) > isoDate(cal.max)) date = { y: cal.max.y, m: cal.max.m, d: cal.max.d };
      cal.date = date;
      cal.view = { y: date.y, m: date.m };
      paintDays();
      focusDay(isoDate(date));
      return;
    }
    if (act === 'now') {
      const now = new Date();
      pop.querySelector('.pk-hour').value = pad(now.getHours());
      pop.querySelector('.pk-minute').value = pad(now.getMinutes());
      return;
    }
    if (act === 'cancel') { closePicker(); return; }
    if (act === 'apply') { commitDate(); return; }
    return;
  }
  if (current.kind === 'color') {
    const swatch = e.target.closest('.pk-swatch');
    if (swatch) { applyColor(swatch.dataset.color); return; }
    const act = e.target.closest('[data-pk-act]')?.dataset.pkAct;
    if (act === 'apply') commitColor();
  }
}

function onPopKeydown(e) {
  if (!current) return;
  if (current.kind === 'select') onMenuKey(e);
}

// ---------------------------------------------------------------------------
// Enhancement
// ---------------------------------------------------------------------------

function bindOpener(el, onOpen, { keys, preventTouchStart = false }) {
  const open = (touch) => {
    el._pkOpenedAt = performance.now();
    onOpen(touch);
  };
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || (preventTouchStart && e.pointerType === 'touch')) return;
    e.preventDefault();
    e.stopPropagation();
    open(e.pointerType === 'touch' || e.pointerType === 'pen');
  });
  if (preventTouchStart) {
    el.addEventListener('touchstart', (e) => {
      e.preventDefault();
      e.stopPropagation();
      open(true);
    }, { passive: false });
  }
  el.addEventListener('click', (e) => {
    e.preventDefault();
    if (performance.now() - (el._pkOpenedAt || 0) < 500) return;
    open(lastPointerTouch);
  });
  el.addEventListener('keydown', (e) => {
    if (keys.includes(e.key)) {
      e.preventDefault();
      open(false);
    }
  });
}

function enhanceSelect(select) {
  if (select.dataset.pkSelect || select.closest('.pk-pop')) return;
  select.dataset.pkSelect = '1';
  select.setAttribute('aria-haspopup', 'listbox');
  select.setAttribute('aria-expanded', 'false');
  bindOpener(select, (touch) => openSelect(select, touch), {
    keys: ['Enter', ' ', 'ArrowDown', 'ArrowUp'],
    preventTouchStart: true,
  });
}

function enhanceDate(input) {
  if (input.dataset.pkDate) return;
  const kind = input.type;
  if (!['date', 'datetime-local', 'time'].includes(kind)) return;
  input.dataset.pkDate = '1';
  input.dataset.pkKind = kind;
  input.type = 'text';
  input.readOnly = true;
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.classList.add('pk-date');
  input.setAttribute('aria-haspopup', 'dialog');
  input.setAttribute('aria-expanded', 'false');
  bindOpener(input, (touch) => openDate(input, touch), { keys: ['Enter', ' ', 'ArrowDown'] });
}

function enhanceColor(input) {
  if (input.dataset.pkColor) return;
  const value = normalizeHex(input.value) || '#4FA3F7';
  input.dataset.pkColor = '1';
  input.dataset.pkKind = 'color';
  input.type = 'text';
  input.readOnly = true;
  input.autocomplete = 'off';
  input.classList.add('pk-color');
  input.setAttribute('aria-haspopup', 'dialog');
  input.setAttribute('aria-expanded', 'false');
  input.style.setProperty('--pk-swatch', value);
  bindOpener(input, (touch) => openColor(input, touch), { keys: ['Enter', ' ', 'ArrowDown'] });
}

function enhanceAll(root) {
  if (!root || root.nodeType !== 1 || root.closest?.('.pk-pop')) return;
  const nodes = [];
  if (root.matches('select, input')) nodes.push(root);
  if (root.querySelectorAll) nodes.push(...root.querySelectorAll('select, input[type="date"], input[type="datetime-local"], input[type="time"], input[type="color"]'));
  for (const el of nodes) {
    if (el.tagName === 'SELECT') enhanceSelect(el);
    else if (el.matches('input[type="date"], input[type="datetime-local"], input[type="time"]')) enhanceDate(el);
    else if (el.matches('input[type="color"]')) enhanceColor(el);
  }
}

/** Call once after the first render: enhances what is there and everything added later. */
export function initPickers(root = document) {
  enhanceAll(root.body || root);
  if (root.__pkObserver) return;
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) if (node.nodeType === 1) enhanceAll(node);
    }
  });
  observer.observe(root.body || root, { childList: true, subtree: true });
  root.__pkObserver = observer;
}

// Keep the panel glued to its field while the page scrolls or the soft keyboard resizes the viewport.
document.addEventListener('scroll', schedulePlace, true);
window.addEventListener('resize', schedulePlace);
window.visualViewport?.addEventListener('resize', schedulePlace);
window.visualViewport?.addEventListener('scroll', schedulePlace);
document.addEventListener('pointerdown', (e) => {
  lastPointerTouch = e.pointerType === 'touch' || e.pointerType === 'pen';
  if (!pop || pop.hidden || pop.contains(e.target) || current?.anchor === e.target) return;
  closePicker(false);
}, true);
document.addEventListener('keydown', (e) => {
  lastPointerTouch = false;
  if (!pop || pop.hidden || e.key !== 'Escape') return;
  e.preventDefault();
  e.stopPropagation();
  closePicker();
}, true);
