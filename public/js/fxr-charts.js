// TradeReplay Pro — Interactive SVG chart engine.
// All charts embed data attributes on hit targets; interactivity wired in dashboard.js.

function smoothSpline(xy) {
  if (xy.length < 2) return '';
  if (xy.length === 2) return `M${xy[0][0].toFixed(1)},${xy[0][1].toFixed(1)} L${xy[1][0].toFixed(1)},${xy[1][1].toFixed(1)}`;
  let d = `M${xy[0][0].toFixed(1)},${xy[0][1].toFixed(1)}`;
  for (let i = 0; i < xy.length - 1; i++) {
    const p0 = xy[Math.max(0, i - 1)];
    const p1 = xy[i];
    const p2 = xy[i + 1];
    const p3 = xy[Math.min(xy.length - 1, i + 2)];
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}

export function equityAreaSvg(points, height = 220) {
  const w = 720;
  const h = height;
  const pad = { t: 18, r: 16, b: 32, l: 54 };
  const pw = w - pad.l - pad.r;
  const ph = h - pad.t - pad.b;

  const single = points.length < 2;
  const vals = single
    ? [Number(points[0]) || 0, Number(points[0]) || 0]
    : points.map(Number).filter(Number.isFinite);
  let min = Math.min(...vals);
  let max = Math.max(...vals);
  const breathing = Math.max(1, Math.abs(max - min) * 0.12, Math.abs(max) * 0.004);
  if (max - min < breathing * 2) { max += breathing; min -= breathing; }
  const span = max - min || 1;

  const xy = vals.map((v, i) => [
    pad.l + (i / Math.max(1, vals.length - 1)) * pw,
    pad.t + ((max - v) / span) * ph,
  ]);

  const linePath = smoothSpline(xy);
  const yZero = Math.min(h - pad.b, Math.max(pad.t, pad.t + ((max - 0) / span) * ph));
  const areaPath = `${linePath} L${xy[xy.length - 1][0].toFixed(1)},${yZero.toFixed(1)} L${xy[0][0].toFixed(1)},${yZero.toFixed(1)} Z`;

  const nTicks = 5;
  const ticks = Array.from({ length: nTicks }, (_, i) => {
    const v = max - (i / (nTicks - 1)) * span;
    return {
      v: Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}`,
      y: pad.t + ((max - v) / span) * ph,
    };
  });

  // Build hit-target rectangles (invisible vertical slabs) for crosshair
  const hitW = pw / Math.max(1, vals.length - 1);
  const hitTargets = single ? '' : vals.map((v, i) => {
    const cx = xy[i][0];
    const cy = xy[i][1];
    const label = Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(2)}k` : v.toFixed(2);
    return `<rect class="fxr-eq-hit" x="${(cx - hitW / 2).toFixed(1)}" y="${pad.t}" width="${hitW.toFixed(1)}" height="${ph}" fill="transparent" data-idx="${i}" data-val="${label}" data-cx="${cx.toFixed(1)}" data-cy="${cy.toFixed(1)}" style="cursor:crosshair"/>`;
  }).join('');

  const uid = `eqg${Math.random().toString(36).slice(2, 7)}`;

  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" class="fxr-svg fxr-equity-svg" style="display:block;overflow:visible">
    <defs>
      <linearGradient id="${uid}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.38"/>
        <stop offset="75%" stop-color="var(--accent)" stop-opacity="0.07"/>
        <stop offset="100%" stop-color="var(--accent)" stop-opacity="0"/>
      </linearGradient>
    </defs>
    ${ticks.map((t) => `
      <line x1="${pad.l}" y1="${t.y.toFixed(1)}" x2="${w - pad.r}" y2="${t.y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 5"/>
      <text x="${pad.l - 8}" y="${(t.y + 3.5).toFixed(1)}" fill="var(--muted)" font-size="10" text-anchor="end" font-family="var(--font)">${t.v}</text>
    `).join('')}
    <line x1="${pad.l}" y1="${yZero.toFixed(1)}" x2="${w - pad.r}" y2="${yZero.toFixed(1)}" stroke="var(--border)" stroke-dasharray="4 4"/>
    <path class="fxr-equity-area" d="${areaPath}" fill="url(#${uid})"/>
    <path class="fxr-equity-line" pathLength="1" d="${linePath}" fill="none" stroke="var(--accent)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="filter:drop-shadow(0 2px 8px color-mix(in srgb, var(--accent) 50%, transparent))"/>
    ${hitTargets}
    <!-- crosshair line, hidden by default, moved by JS -->
    <line class="fxr-crosshair" x1="0" y1="${pad.t}" x2="0" y2="${h - pad.b}" stroke="var(--accent-text)" stroke-width="1" stroke-dasharray="3 3" opacity="0" pointer-events="none"/>
    <circle class="fxr-crosshair-dot" cx="0" cy="0" r="4.5" fill="var(--panel)" stroke="var(--accent-text)" stroke-width="2" opacity="0" pointer-events="none"/>
  </svg>`;
}

export function sparklineSvg(vals) {
  const w = 240, h = 44;
  const list = vals.length >= 2 ? vals : [0, 0];
  const min = Math.min(...list), max = Math.max(...list);
  const span = max - min || 1;
  const xy = list.map((v, i) => [
    4 + (i / (list.length - 1)) * (w - 8),
    6 + ((max - v) / span) * (h - 12),
  ]);
  const d = smoothSpline(xy);
  const isPos = list[list.length - 1] >= list[0];
  const color = isPos ? 'var(--up)' : 'var(--down)';
  const areaPath = `${d} L${xy[xy.length-1][0].toFixed(1)},${h} L${xy[0][0].toFixed(1)},${h} Z`;
  const uid = `spk${Math.random().toString(36).slice(2, 7)}`;
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" class="fxr-svg">
    <defs>
      <linearGradient id="${uid}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${color}" stop-opacity="0.3"/>
        <stop offset="100%" stop-color="${color}" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <path class="fxr-equity-area" d="${areaPath}" fill="url(#${uid})"/>
    <path class="fxr-equity-line" pathLength="1" d="${d}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round"/>
  </svg>`;
}

export function profitFactorRingSvg(pf, label = null) {
  const r = 22, cx = 29, cy = 29, sw = 6;
  const c = 2 * Math.PI * r;
  const value = Number.isFinite(Number(pf)) ? Number(pf) : null;
  const pct = value == null ? 0.04 : Math.min(1, Math.max(0.04, value / 3));
  const color = value == null ? 'var(--muted)' : value >= 1.5 ? 'var(--up)' : value >= 1 ? 'var(--accent-text)' : 'var(--down)';
  const fill = label ?? (value == null ? '—' : value.toFixed(2));
  return `<svg viewBox="0 0 58 58" width="56" height="56" class="fxr-svg" role="img" aria-label="Profit factor ${fill}">
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--border)" stroke-width="${sw}"/>
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round"
      stroke-dasharray="${(pct * c).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 ${cx} ${cy})" style="filter:drop-shadow(0 0 4px ${color}88)"/>
    <text x="${cx}" y="${cy + 4}" fill="${color}" font-size="10.5" font-weight="700" text-anchor="middle" font-family="var(--font)">${fill}</text>
  </svg>`;
}

export function donutSvg(aPct, bPct, centerText = '') {
  const r = 44, cx = 60, cy = 60, sw = 14;
  const c = 2 * Math.PI * r;
  const aLen = (Math.max(0, Math.min(100, aPct)) / 100) * c;
  const bLen = c - aLen;
  // Two distinct arcs with separate hit areas
  return `<svg viewBox="0 0 120 120" width="130" height="130" class="fxr-svg fxr-donut-svg">
    <circle cx="${cx}" cy="${cy}" r="44.5" fill="none" stroke="var(--border)" stroke-width="13"/>
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--accent)" stroke-width="${sw}" stroke-dasharray="${bLen.toFixed(1)} ${c.toFixed(1)}" stroke-dashoffset="${(-aLen).toFixed(1)}" transform="rotate(-90 ${cx} ${cy})" class="fxr-donut-seg" data-label="Sell" data-pct="${bPct.toFixed(1)}%"/>
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--up)" stroke-width="${sw}" stroke-dasharray="${aLen.toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 ${cx} ${cy})" class="fxr-donut-seg" data-label="Buy" data-pct="${aPct.toFixed(1)}%"/>
    <text x="${cx}" y="${cy - 4}" fill="var(--text-strong)" font-size="13" font-weight="700" text-anchor="middle" font-family="var(--font)">${centerText}</text>
    <text x="${cx}" y="${cy + 11}" fill="var(--muted)" font-size="8.5" text-anchor="middle" font-family="var(--font)">trades</text>
  </svg>`;
}

export function radarSvg(scores = [0, 0, 0, 0], labels = ['Out of session', 'Asia', 'London', 'New York']) {
  const cx = 82, cy = 76, R = 46;
  const rings = [0.25, 0.5, 0.75, 1];
  const clamp = (v) => Math.max(0, Math.min(1, Number(v) || 0));
  const [n, e, s, w] = scores.map(clamp);
  const pts = [
    [cx, cy - R * n],
    [cx + R * e, cy],
    [cx, cy + R * s],
    [cx - R * w, cy],
  ];
  const poly = pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');

  return `<svg viewBox="0 0 164 152" width="100%" height="148" class="fxr-svg fxr-radar-svg">
    ${rings.map((k) => `<polygon points="${cx},${cy - R * k} ${cx + R * k},${cy} ${cx},${cy + R * k} ${cx - R * k},${cy}" fill="none" stroke="var(--border)" stroke-width="1"/>`).join('')}
    <line x1="${cx}" y1="${cy - R}" x2="${cx}" y2="${cy + R}" stroke="var(--border)" stroke-width="1"/>
    <line x1="${cx - R}" y1="${cy}" x2="${cx + R}" y2="${cy}" stroke="var(--border)" stroke-width="1"/>
    <polygon points="${poly}" fill="color-mix(in srgb, var(--accent) 22%, transparent)" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round"/>
    ${pts.map((p, i) => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="4" fill="var(--panel-2)" stroke="var(--accent-text)" stroke-width="1.8" class="fxr-radar-pt" data-label="${labels[i]}" data-val="${(scores[i] * 100).toFixed(0)}%" style="cursor:pointer"/>`).join('')}
    <text x="${cx}" y="17" fill="var(--muted)" font-size="8.5" text-anchor="middle" font-family="var(--font)">${labels[0]}</text>
    <text x="${cx + R + 8}" y="${cy + 3}" fill="var(--muted)" font-size="8.5" font-family="var(--font)">${labels[1]}</text>
    <text x="${cx}" y="${cy + R + 16}" fill="var(--muted)" font-size="8.5" text-anchor="middle" font-family="var(--font)">${labels[2]}</text>
    <text x="${cx - R - 8}" y="${cy + 3}" fill="var(--muted)" font-size="8.5" text-anchor="end" font-family="var(--font)">${labels[3]}</text>
  </svg>`;
}

export function bilateralBarSvg(rows, height = 180) {
  const w = 680, h = height, mid = h / 2;
  const peak = Math.max(1, ...rows.flatMap((r) => [Math.abs(r.pos || 0), Math.abs(r.neg || 0)]));
  const maxV = Math.max(100, Math.ceil(peak / 250) * 250);
  const slot = (w - 82) / Math.max(1, rows.length);
  const bw = Math.min(36, slot * 0.52);
  const fmt = (v) => Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(Math.round(v));
  const usd = (v) => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
  const uid = `bb${Math.random().toString(36).slice(2, 7)}`;

  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" class="fxr-svg fxr-bilateral-svg">
    <defs>
      <linearGradient id="${uid}P" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--up)" stop-opacity="0.9"/><stop offset="100%" stop-color="var(--up)" stop-opacity="0.18"/>
      </linearGradient>
      <linearGradient id="${uid}N" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--down)" stop-opacity="0.18"/><stop offset="100%" stop-color="var(--down)" stop-opacity="0.9"/>
      </linearGradient>
    </defs>
    ${[-1, -0.5, 0, 0.5, 1].map((k) => {
      const y = mid - k * (mid - 24);
      return `<line x1="56" y1="${y.toFixed(1)}" x2="${w - 10}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 5"/>
        <text x="50" y="${(y + 3.5).toFixed(1)}" fill="var(--muted)" font-size="9" text-anchor="end" font-family="var(--num, var(--font))">${k > 0 ? '+' : ''}${fmt(k * maxV)}</text>`;
    }).join('')}
    ${rows.map((r, i) => {
      const cx = 62 + i * slot + slot / 2;
      const x = cx - bw / 2;
      const ph = (Math.abs(r.pos || 0) / maxV) * (mid - 24);
      const nh = (Math.abs(r.neg || 0) / maxV) * (mid - 28);
      const posVal = usd(r.pos || 0);
      const negVal = usd(-Math.abs(r.neg || 0));
      return `
        ${ph > 1 ? `<rect class="fxr-bar-hit" x="${x.toFixed(1)}" y="${(mid - ph).toFixed(1)}" width="${bw.toFixed(1)}" height="${ph.toFixed(1)}" rx="3.5" fill="url(#${uid}P)" data-label="${r.label}" data-val="${posVal}" style="cursor:pointer;--i:${i}"/>` : ''}
        ${nh > 1 ? `<rect class="fxr-bar-hit" x="${x.toFixed(1)}" y="${mid.toFixed(1)}" width="${bw.toFixed(1)}" height="${nh.toFixed(1)}" rx="3.5" fill="url(#${uid}N)" data-label="${r.label}" data-val="${negVal}" style="cursor:pointer;--i:${i}"/>` : ''}
        <text x="${cx.toFixed(1)}" y="${h - 6}" fill="var(--muted)" font-size="9" text-anchor="middle" font-family="var(--font)">${r.label}</text>
      `;
    }).join('')}
  </svg>`;
}

// Horizontal diverging bars: losses left of zero, gains right, with an optional win-rate badge.
// shortcut: a fixed 5-line grid and 7-row layout; upgrade with wrapping for 20+ rows.
export function divergingRowsSvg(rows, height = 180, showRate = false) {
  const w = 680, h = height;
  const pad = { l: 56, r: showRate ? 74 : 20, t: 20, b: 30 };
  const cx = pad.l + (w - pad.l - pad.r) / 2;
  const half = (w - pad.l - pad.r) / 2;
  const peak = Math.max(1, ...rows.flatMap((r) => [Math.abs(r.pos || 0), Math.abs(r.neg || 0)]));
  const step = 10 ** Math.floor(Math.log10(peak)) / 2;
  const maxV = Math.max(step, Math.ceil(peak / step) * step);
  const rowH = (h - pad.t - pad.b) / Math.max(1, rows.length);
  const fmt = (v) => Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(Math.round(v));
  const usd = (v) => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;

  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" class="fxr-svg fxr-diverging-svg">
    ${[-1, -0.5, 0, 0.5, 1].map((k) => {
      const x = cx + k * half;
      return `<line x1="${x.toFixed(1)}" y1="${pad.t - 6}" x2="${x.toFixed(1)}" y2="${h - pad.b}" stroke="var(--border)" stroke-dasharray="3 5"/>
        <text x="${x.toFixed(1)}" y="${h - 8}" fill="var(--muted)" font-size="9" text-anchor="middle" font-family="var(--num, var(--font))">${k > 0 ? '+' : ''}${fmt(k * maxV)}</text>`;
    }).join('')}
    ${rows.map((r, i) => {
      const y = pad.t + i * rowH + rowH / 2;
      const barH = Math.min(16, rowH * 0.5);
      const pos = (Math.abs(r.pos || 0) / maxV) * half;
      const neg = (Math.abs(r.neg || 0) / maxV) * half;
      const rate = r.pct == null ? null : Number(r.pct);
      return `<text x="${pad.l - 8}" y="${(y + 3.5).toFixed(1)}" fill="var(--muted)" font-size="10" text-anchor="end" font-family="var(--font)">${r.label}</text>
        ${neg > 0.5 ? `<rect class="fxr-bar-hit" x="${(cx - neg).toFixed(1)}" y="${(y - barH / 2).toFixed(1)}" width="${neg.toFixed(1)}" height="${barH}" rx="3" fill="var(--down)" opacity="0.8" data-label="${r.label}" data-val="${usd(-Math.abs(r.neg || 0))}" style="--i:${i}"/>` : ''}
        ${pos > 0.5 ? `<rect class="fxr-bar-hit" x="${cx.toFixed(1)}" y="${(y - barH / 2).toFixed(1)}" width="${pos.toFixed(1)}" height="${barH}" rx="3" fill="var(--up)" opacity="0.8" data-label="${r.label}" data-val="${usd(r.pos || 0)}" style="--i:${i}"/>` : ''}
        ${showRate && Number.isFinite(rate) ? `<g><rect x="${w - pad.r + 4}" y="${(y - 9).toFixed(1)}" width="56" height="18" rx="5" fill="color-mix(in srgb, ${rate >= 50 ? 'var(--up)' : 'var(--down)'} 20%, transparent)"/>
          <text x="${w - pad.r + 32}" y="${(y + 4).toFixed(1)}" fill="${rate >= 50 ? 'var(--up)' : 'var(--down)'}" font-size="10" font-weight="700" text-anchor="middle" font-family="var(--num, var(--font))">${rate.toFixed(0)}%</text></g>` : ''}`;
    }).join('')}
  </svg>`;
}

export function drawdownBarSvg(vals, height = 170) {
  const w = 680, h = height, top = 18, bottom = h - 26;
  const list = vals.length ? vals : [0];
  const maxDd = Math.max(0.1, Math.ceil(Math.max(...list.map((v) => Math.abs(v))) * 10) / 10);
  const slot = (w - 72) / list.length;
  const bw = Math.min(28, slot * 0.6);
  const uid = `dd${Math.random().toString(36).slice(2, 7)}`;

  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" class="fxr-svg fxr-drawdown-svg">
    <defs>
      <linearGradient id="${uid}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--down)" stop-opacity="0.55"/>
        <stop offset="100%" stop-color="var(--down)" stop-opacity="1"/>
      </linearGradient>
    </defs>
    ${[0, 0.5, 1].map((k) => {
      const y = top + k * (bottom - top);
      return `<line x1="50" y1="${y.toFixed(1)}" x2="${w - 10}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 5"/>
        <text x="44" y="${(y + 3.5).toFixed(1)}" fill="var(--muted)" font-size="9" text-anchor="end" font-family="var(--num, var(--font))">${k ? `-${(k * maxDd).toFixed(1)}%` : '0%'}</text>`;
    }).join('')}
    ${list.map((v, i) => {
      const cx = 56 + i * slot + slot / 2;
      const x = cx - bw / 2;
      const bh = (Math.abs(v) / maxDd) * (bottom - top);
      const pct = `${v.toFixed(2)}%`;
      const name = i === 0 ? 'Start' : `Trade #${i}`;
      return `<rect class="fxr-bar-hit" x="${x.toFixed(1)}" y="${top}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="3.5" fill="url(#${uid})" data-label="${name} drawdown" data-val="${pct}" style="cursor:pointer;--i:${i}"/>
        <text x="${cx.toFixed(1)}" y="${(top + bh + 11).toFixed(1)}" fill="var(--down)" font-size="9" text-anchor="middle" font-family="var(--num, var(--font))">${pct}</text>
        <text x="${cx.toFixed(1)}" y="${h - 6}" fill="var(--muted)" font-size="9" text-anchor="middle" font-family="var(--font)">${i === 0 ? '0' : `#${i}`}</text>`;
    }).join('')}
  </svg>`;
}

// shortcut: fixed hues, not the theme; a theme-derived series palette would need a colour-mix per series. Upgrade if series must follow the theme.
export const SIM_PALETTE = [
  '#3b82f6', '#8b5cf6', '#f59e0b', '#ef4444', '#10b981',
  '#38bdf8', '#f97316', '#7c3aed', '#84cc16', '#d97706',
  '#0284c7', '#22c55e', '#14b8a6',
];

export function multiLineSimSvg(seriesList, opts = 210) {
  const o = typeof opts === 'number' ? { height: opts } : (opts || {});
  const h = o.height || 240;
  const w = 720;
  const pad = { t: 16, r: 16, b: 28, l: o.yLabel ? 58 : 44 };
  const pw = w - pad.l - pad.r;
  const ph = h - pad.t - pad.b;
  const colors = o.colors || SIM_PALETTE;
  const meta = o.meta || []; // [{ label, color, hidden }]
  const highlightIdx = Number.isInteger(o.highlightIdx) ? o.highlightIdx : -1;
  const unit = o.unit ?? 'R';

  const visibleSeries = seriesList
    .map((arr, idx) => ({ arr, idx, m: meta[idx] || {} }))
    .filter((s) => !s.m.hidden && s.arr && s.arr.length >= 2);

  const all = visibleSeries.flatMap((s) => s.arr);
  let min = all.length ? Math.min(0, ...all) : -5;
  let max = all.length ? Math.max(5, ...all) : 10;
  if (max === min) { max += 5; min -= 5; }
  const span = max - min || 1;
  const maxLen = Math.max(2, ...visibleSeries.map((s) => s.arr.length));

  const xAt = (i, len) => pad.l + (i / Math.max(1, len - 1)) * pw;
  const yAt = (v) => pad.t + ((max - v) / span) * ph;

  const paths = visibleSeries.map(({ arr, idx, m }) => {
    const xy = arr.map((v, i) => [xAt(i, arr.length), yAt(v)]);
    const color = m.color || colors[idx % colors.length];
    const isFocused = highlightIdx === idx;
    const dimmed = highlightIdx >= 0 && !isFocused;
    const sw = isFocused ? '2.6' : (highlightIdx < 0 && idx === 0 ? '2.1' : '1.5');
    const op = dimmed ? '0.25' : '0.95';
    const pts = xy.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
    return o.smooth
      ? `<path d="${smoothSpline(xy)}" fill="none" stroke="${color}" stroke-width="${sw}" opacity="${op}" stroke-linecap="round"/>`
      : `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="${sw}" opacity="${op}" stroke-linejoin="round" stroke-linecap="round"/>`;
  }).join('');

  const nTicks = 6;
  const yTicks = Array.from({ length: nTicks }, (_, i) => {
    const v = max - (i / (nTicks - 1)) * span;
    const lbl = unit === '$'
      ? (Math.abs(v) >= 1000 ? `$${(v / 1000).toFixed(1)}k` : `$${Math.round(v)}`)
      : v.toFixed(1);
    return { v: lbl, y: yAt(v) };
  });

  const xLabels = o.xLabels || [];
  const xTickStep = Math.max(1, Math.floor((maxLen - 1) / 6));
  const xTickHtml = Array.from({ length: maxLen }, (_, i) => i)
    .filter((i) => i === 0 || i === maxLen - 1 || i % xTickStep === 0)
    .slice(0, 7)
    .map((i) => {
      const x = xAt(i, maxLen);
      const txt = xLabels[i] || `T${i}`;
      return `<text x="${x.toFixed(1)}" y="${h - 7}" fill="var(--muted)" font-size="9.5" text-anchor="middle" font-family="var(--font)">${txt}</text>`;
    }).join('');

  const slabW = pw / Math.max(1, maxLen - 1);
  const hitSlabs = Array.from({ length: maxLen }, (_, i) => {
    const cx = xAt(i, maxLen);
    const ordered = highlightIdx >= 0
      ? visibleSeries.slice().sort((a, b) => (a.idx === highlightIdx ? -1 : b.idx === highlightIdx ? 1 : 0))
      : visibleSeries;
    const items = ordered.slice(0, 5).map(({ arr, idx, m }) => {
      const v = arr[Math.min(i, arr.length - 1)] ?? 0;
      const lbl = m.label || `Sim #${idx + 1}`;
      const fval = unit === '$' ? `$${v.toFixed(0)}` : `${v >= 0 ? '+' : ''}${v.toFixed(2)}R`;
      return `${lbl}: ${fval}`;
    }).join(' | ');
    const xLbl = xLabels[i] || `Trade #${i}`;
    return `<rect class="fxr-sim-hit" x="${(cx - slabW / 2).toFixed(1)}" y="${pad.t}" width="${slabW.toFixed(1)}" height="${ph}" fill="transparent" data-cx="${cx.toFixed(1)}" data-xlabel="${xLbl}" data-summary="${items}" style="cursor:crosshair"/>`;
  }).join('');

  const zeroY = yAt(0);
  const showZero = zeroY >= pad.t && zeroY <= pad.t + ph;

  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" class="fxr-svg fxr-sim-svg">
    ${o.yLabel ? `<text x="13" y="${pad.t + ph / 2}" fill="var(--muted)" font-size="9.5" text-anchor="middle" transform="rotate(-90 13 ${pad.t + ph / 2})" font-family="var(--font)">${o.yLabel}</text>` : ''}
    ${yTicks.map((t) => `
      <line x1="${pad.l}" y1="${t.y.toFixed(1)}" x2="${w - pad.r}" y2="${t.y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="4 4"/>
      <text x="${pad.l - 7}" y="${(t.y + 3.5).toFixed(1)}" fill="var(--muted)" font-size="9.5" text-anchor="end" font-family="var(--font)">${t.v}</text>
    `).join('')}
    ${showZero ? `<line x1="${pad.l}" y1="${zeroY.toFixed(1)}" x2="${w - pad.r}" y2="${zeroY.toFixed(1)}" stroke="var(--hairline-strong)" stroke-width="1"/>` : ''}
    ${paths}
    ${xTickHtml}
    ${hitSlabs}
    <line class="fxr-sim-crosshair" x1="0" y1="${pad.t}" x2="0" y2="${pad.t + ph}" stroke="var(--accent-text)" stroke-width="1" stroke-dasharray="3 3" opacity="0" pointer-events="none"/>
  </svg>`;
}
