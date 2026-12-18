// Plots circular economic calendar event flags along the bottom of the chart axis (Image 2).
// Groups events by day bar, shows impact-colored ring (red/orange/green) + numeric count bubble,
// and opens a pure-black popover listing the events when clicked.

import { apiUrl } from './env.js';

let cachedEvents = null;
let fetchPromise = null;
let popover = null;

const impactRank = (imp) => {
  const s = String(imp || '').toLowerCase();
  if (s === 'high' || s === '3') return 3;
  if (s === 'medium' || s === 'moderate' || s === '2') return 2;
  return 1;
};
const impactClass = (rank) => (rank >= 3 ? 'high' : rank === 2 ? 'medium' : 'low');

const flagFor = (country) => {
  const c = String(country || '').toUpperCase();
  if (c === 'EU' || c === 'EUR') return '🇪🇺';
  if (c === 'GB' || c === 'GBP' || c === 'UK') return '🇬🇧';
  if (c === 'JP' || c === 'JPY') return '🇯🇵';
  if (c === 'CN' || c === 'CNY') return '🇨🇳';
  if (c === 'AU' || c === 'AUD') return '🇦🇺';
  if (c === 'CA' || c === 'CAD') return '🇨🇦';
  if (c === 'CH' || c === 'CHF') return '🇨🇭';
  return '🇺🇸';
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function loadCalendarEvents() {
  if (cachedEvents) return cachedEvents;
  if (fetchPromise) return fetchPromise;
  fetchPromise = (async () => {
    try {
      const r = await fetch(apiUrl('api/calendar'), { cache: 'no-store' });
      if (!r.ok) return [];
      const data = await r.json();
      const raw = Array.isArray(data?.events) ? data.events : Array.isArray(data?.econ) ? data.econ : Array.isArray(data) ? data : [];
      cachedEvents = raw
        .map((ev) => {
          const ts = Number(ev.t ?? ev.time ?? ev.ts ?? (ev.date ? Date.parse(ev.date) / 1000 : NaN));
          if (!Number.isFinite(ts)) return null;
          return {
            ts: ts > 1e12 ? Math.floor(ts / 1000) : Math.floor(ts),
            title: ev.name || ev.title || ev.event || 'Economic Release',
            country: ev.c || ev.country || ev.currency || 'US',
            impact: ev.tier ?? ev.impact ?? ev.importance ?? 2,
            forecast: ev.forecast ?? '',
            previous: ev.prior ?? ev.previous ?? '',
            actual: ev.actual ?? '',
          };
        })
        .filter(Boolean);
      return cachedEvents;
    } catch {
      return [];
    } finally {
      fetchPromise = null;
    }
  })();
  return fetchPromise;
}

function ensurePopover() {
  if (popover) return popover;
  popover = document.createElement('div');
  popover.className = 'ev-popover';
  popover.hidden = true;
  document.body.append(popover);
  document.addEventListener('mousedown', (e) => {
    if (!popover.hidden && !popover.contains(e.target) && !e.target.closest('.ev-flag')) {
      popover.hidden = true;
    }
  });
  return popover;
}

function showPopover(btn, dayEvents) {
  const pop = ensurePopover();
  const dt = new Date(dayEvents[0].ts * 1000);
  const dateLabel = dt.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  pop.innerHTML = `
    <div class="ev-pop-head">
      <span>${esc(dateLabel)} · ${dayEvents.length} Event${dayEvents.length === 1 ? '' : 's'}</span>
      <button type="button" class="ds-modal-close" style="width:22px;height:22px;font-size:16px;" aria-label="Close">×</button>
    </div>
    ${dayEvents.map((ev) => {
      const cls = impactClass(impactRank(ev.impact));
      const tm = new Date(ev.ts * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
      return `
        <div class="ev-pop-item">
          <div class="ev-pop-title"><span class="ev-dot ${cls}"></span><span>${esc(flagFor(ev.country))} ${esc(ev.title)}</span></div>
          <div class="ev-pop-meta">
            <span>${esc(tm)}</span>
            ${ev.actual !== '' ? `<span>Act: <b>${esc(ev.actual)}</b></span>` : ''}
            ${ev.forecast !== '' ? `<span>Est: ${esc(ev.forecast)}</span>` : ''}
            ${ev.previous !== '' ? `<span>Prev: ${esc(ev.previous)}</span>` : ''}
          </div>
        </div>`;
    }).join('')}
  `;
  pop.querySelector('.ds-modal-close')?.addEventListener('click', () => { pop.hidden = true; });
  pop.hidden = false;
  const r = btn.getBoundingClientRect();
  pop.style.left = `${Math.max(8, Math.min(r.left - 120, window.innerWidth - 332))}px`;
  pop.style.top = `${Math.max(8, r.top - Math.min(280, pop.offsetHeight + 10))}px`;
}

export class ChartEventsOverlay {
  constructor(view) {
    this.view = view;
    this.layer = document.createElement('div');
    this.layer.className = 'chart-events-layer';
    view.chartEl.append(this.layer);
    this.events = [];
    this.raf = 0;
    loadCalendarEvents().then((list) => {
      this.events = list;
      this.schedule();
    });
  }

  schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.render();
    });
  }

  render() {
    const v = this.view;
    if (v.destroyed || !v.chart || !this.events.length || !v.bars?.length) {
      this.layer.innerHTML = '';
      return;
    }
    const ts = v.chart.timeScale();
    const width = this.layer.clientWidth || 0;
    if (width < 40) return;

    // Group events by UTC day so overlapping releases collapse into one badge with a count bubble
    const byDay = new Map();
    for (const ev of this.events) {
      const dayKey = Math.floor(ev.ts / 86400) * 86400;
      if (!byDay.has(dayKey)) byDay.set(dayKey, []);
      byDay.get(dayKey).push(ev);
    }

    const bars = v.bars;
    const findNearestBarTime = (targetTs) => {
      let lo = 0, hi = bars.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (bars[mid].time < targetTs) lo = mid + 1;
        else hi = mid;
      }
      if (lo > 0 && Math.abs(bars[lo - 1].time - targetTs) < Math.abs(bars[lo].time - targetTs)) lo -= 1;
      const bar = bars[lo];
      if (!bar) return null;
      // Only attach events within 3 days of the nearest bar so stale/future ranges don't bunch at the edge
      return Math.abs(bar.time - targetTs) <= 3 * 86400 ? bar.time : null;
    };

    const nodes = [];
    let lastX = -999;
    for (const [dayKey, list] of [...byDay.entries()].sort((a, b) => a[0] - b[0])) {
      let x = ts.timeToCoordinate(dayKey);
      if (x == null) {
        const snap = findNearestBarTime(dayKey);
        if (snap != null) x = ts.timeToCoordinate(snap);
      }
      if (x == null || x < 14 || x > width - 14) continue;
      if (x - lastX < 28) continue;
      lastX = x;
      const topRank = Math.max(...list.map((e) => impactRank(e.impact)));
      const cls = impactClass(topRank);
      const flag = flagFor(list[0].country);
      nodes.push({ x, list, cls, flag });
    }

    this.layer.innerHTML = '';
    for (const n of nodes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `ev-flag ${n.cls}`;
      btn.style.left = `${n.x}px`;
      btn.title = `${n.list.length} economic event${n.list.length === 1 ? '' : 's'} — click for details`;
      btn.textContent = n.flag;
      if (n.list.length > 1) {
        const badge = document.createElement('span');
        badge.className = 'ev-count';
        badge.textContent = String(n.list.length);
        btn.append(badge);
      }
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        showPopover(btn, n.list);
      });
      this.layer.append(btn);
    }
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.layer.remove();
  }
}
