// Backframe — Interactive SVG chart engine.
// All charts embed data attributes on hit targets; interactivity wired in dashboard.js.

const escAttr = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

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

export function equityAreaSvg(points, optsOrHeight = 220) {
  const o = typeof optsOrHeight === 'number' ? { height: optsOrHeight } : (optsOrHeight || {});
  const w = o.width || 720;
  const h = o.height || 220;
  const fs = o.fontSize || (w <= 540 ? 12.5 : 12);
  const pad = { t: 22, r: 24, b: o.showXAxis ? (fs >= 12.5 ? 40 : 36) : 26, l: o.padLeft || (fs >= 12.5 ? 72 : 62) };
  const pw = w - pad.l - pad.r;
  const ph = h - pad.t - pad.b;

  const rawList = Array.isArray(points) ? points : [];
  const extracted = rawList.map((p, idx) => (typeof p === 'object' && p !== null
    ? { v: Number(p[o.field || 'v'] ?? p.pnl ?? p.equity ?? 0), label: p.label || `Trade #${idx}` }
    : { v: Number(p) || 0, label: o.xLabels?.[idx] || (idx === 0 ? 'Start' : `Trade #${idx}`) }));

  const single = extracted.length < 2;
  const items = single
    ? [extracted[0] || { v: 0, label: 'Start' }, extracted[0] || { v: 0, label: 'Now' }]
    : extracted.filter((x) => Number.isFinite(x.v));

  let min = Math.min(...items.map((x) => x.v));
  let max = Math.max(...items.map((x) => x.v));
  if (o.includeZero && min > 0) min = 0;
  if (o.includeZero && max < 0) max = 0;
  const breathing = Math.max(1, Math.abs(max - min) * 0.12, Math.abs(max) * 0.004);
  if (max - min < breathing * 2) { max += breathing; min -= breathing; }
  const span = max - min || 1;

  const xy = items.map((x, i) => [
    pad.l + (i / Math.max(1, items.length - 1)) * pw,
    pad.t + ((max - x.v) / span) * ph,
  ]);

  const linePath = smoothSpline(xy);
  const yZero = Math.min(h - pad.b, Math.max(pad.t, pad.t + ((max - 0) / span) * ph));
  const areaPath = `${linePath} L${xy[xy.length - 1][0].toFixed(1)},${yZero.toFixed(1)} L${xy[0][0].toFixed(1)},${yZero.toFixed(1)} Z`;

  const fmtTick = (v, dec = 0, exact = false) => {
    const n = Math.abs(v) < 1e-9 ? 0 : v;
    if (!exact && Math.abs(n) >= 1000) return `${n < 0 ? '-' : ''}$${(Math.abs(n) / 1000).toFixed(1)}k`;
    return `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })}`;
  };
  const nTicks = 5;
  const rawVals = Array.from({ length: nTicks }, (_, i) => max - (i / (nTicks - 1)) * span);
  let dec = span < 4 ? 2 : 0;
  let exact = false;
  let labels = rawVals.map((v) => fmtTick(v, dec, exact));
  if (new Set(labels).size < labels.length) {
    exact = true;
    labels = rawVals.map((v) => fmtTick(v, dec, exact));
  }
  if (new Set(labels).size < labels.length) {
    dec = span < 2 ? 2 : 1;
    labels = rawVals.map((v) => fmtTick(v, dec, true));
  }
  const seenEq = new Set();
  const ticks = rawVals.map((v, i) => ({ v: labels[i], y: pad.t + ((max - v) / span) * ph }))
    .filter((t) => (seenEq.has(t.v) ? false : (seenEq.add(t.v), true)));

  const xTickStep = Math.max(1, Math.floor((items.length - 1) / 5));
  const xTicks = o.showXAxis && !single
    ? items
      .map((x, i) => ({ x, i }))
      .filter(({ i }) => i === 0 || i === items.length - 1 || i % xTickStep === 0)
      .slice(0, 6)
      .map(({ x, i }) => `<text x="${xy[i][0].toFixed(1)}" y="${h - 9}" fill="var(--muted)" font-size="${fs}" text-anchor="middle" font-family="var(--font-sans)">${escAttr(String(x.label).split(' · ')[0])}</text>`)
      .join('')
    : '';

  const hitW = pw / Math.max(1, items.length - 1);
  const hitTargets = single ? '' : items.map((x, i) => {
    const cx = xy[i][0];
    const cy = xy[i][1];
    const sign = x.v < 0 ? '-' : '';
    const label = `${sign}$${Math.abs(x.v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    return `<rect class="fxr-eq-hit" x="${(cx - hitW / 2).toFixed(1)}" y="${pad.t}" width="${hitW.toFixed(1)}" height="${ph}" fill="transparent" data-idx="${i}" data-xlabel="${escAttr(x.label)}" data-val="${escAttr(label)}" data-cx="${cx.toFixed(1)}" data-cy="${cy.toFixed(1)}" style="cursor:crosshair"/>`;
  }).join('');

  const dots = !single && o.showDots !== false && items.length <= 70
    ? xy.map((p) => `<circle class="fxr-eq-dot" cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="3.2" fill="var(--panel)" stroke="var(--accent)" stroke-width="1.8" pointer-events="none"/>`).join('')
    : '';

  const uid = `eqg${Math.random().toString(36).slice(2, 7)}`;

  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" class="fxr-svg fxr-equity-svg" style="display:block">
    <defs>
      <linearGradient id="${uid}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--chart-accent, var(--accent))" stop-opacity="${single ? '0' : '0.16'}"/>
        <stop offset="80%" stop-color="var(--chart-accent, var(--accent))" stop-opacity="0.02"/>
        <stop offset="100%" stop-color="var(--chart-accent, var(--accent))" stop-opacity="0"/>
      </linearGradient>
    </defs>
    ${ticks.map((t) => `
      <line x1="${pad.l}" y1="${t.y.toFixed(1)}" x2="${w - pad.r}" y2="${t.y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="2 5" stroke-opacity="0.8"/>
      <text x="${pad.l - 10}" y="${(t.y + 4).toFixed(1)}" fill="var(--muted)" font-size="${fs}" text-anchor="end" font-family="var(--font-sans)" style="font-variant-numeric:tabular-nums">${t.v}</text>
    `).join('')}
    <line x1="${pad.l}" y1="${yZero.toFixed(1)}" x2="${w - pad.r}" y2="${yZero.toFixed(1)}" stroke="var(--hairline-strong)" stroke-dasharray="3 4"/>
    ${single ? '' : `<path class="fxr-equity-area" d="${areaPath}" fill="url(#${uid})"/>`}
    <path class="fxr-equity-line" pathLength="1" d="${linePath}" fill="none" stroke="${single ? 'var(--muted)' : 'var(--chart-accent, var(--accent))'}" stroke-width="${single ? '1.3' : '1.9'}" stroke-dasharray="${single ? '4 5' : 'none'}" stroke-opacity="${single ? '0.55' : '1'}" stroke-linecap="round" stroke-linejoin="round"/>
    ${dots}
    ${xTicks}
    ${hitTargets}
    <line class="fxr-crosshair" x1="0" y1="${pad.t}" x2="0" y2="${h - pad.b}" stroke="var(--accent-text)" stroke-width="1" stroke-dasharray="3 3" opacity="0" pointer-events="none"/>
    <circle class="fxr-crosshair-dot" cx="0" cy="0" r="4.5" fill="var(--panel)" stroke="var(--accent-text)" stroke-width="2" opacity="0" pointer-events="none"/>
  </svg>`;
}

export function sparklineSvg(vals, opts = {}) {
  const w = 240, h = 40;
  const list = vals.length >= 2 ? vals : vals.length === 1 ? [vals[0], vals[0]] : [0, 0];
  const min = Math.min(...list), max = Math.max(...list);
  const isFlat = vals.length < 2 || (max - min === 0 && max === 0);
  if (isFlat) {
    return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" class="fxr-svg fxr-spark-empty">
      <line x1="2" y1="${h / 2}" x2="${w - 2}" y2="${h / 2}" stroke="var(--border)" stroke-width="1.2" stroke-dasharray="3 4"/>
      <circle cx="4" cy="${h / 2}" r="2" fill="var(--muted)" opacity="0.45"/>
      <circle cx="${w - 4}" cy="${h / 2}" r="2" fill="var(--muted)" opacity="0.45"/>
    </svg>`;
  }
  const span = max - min || 1;
  const xy = list.map((v, i) => [
    4 + (i / (list.length - 1)) * (w - 8),
    6 + ((max - v) / span) * (h - 12),
  ]);
  const d = smoothSpline(xy);
  const color = opts.color || (list[list.length - 1] >= list[0] ? 'var(--chart-accent, var(--accent))' : 'var(--down)');
  const areaPath = `${d} L${xy[xy.length - 1][0].toFixed(1)},${h} L${xy[0][0].toFixed(1)},${h} Z`;
  const uid = `spk${Math.random().toString(36).slice(2, 7)}`;
  const dots = xy.length <= 24
    ? xy.map((p) => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="1.8" fill="var(--panel)" stroke="${color}" stroke-width="1.2"/>`).join('')
    : '';
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" class="fxr-svg">
    <defs>
      <linearGradient id="${uid}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${color}" stop-opacity="0.14"/>
        <stop offset="100%" stop-color="${color}" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <path class="fxr-equity-area" d="${areaPath}" fill="url(#${uid})"/>
    <path class="fxr-equity-line" pathLength="1" d="${d}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linecap="round"/>
    ${dots}
  </svg>`;
}

export function profitFactorRingSvg(pf, label = null) {
  const r = 22, cx = 29, cy = 29, sw = 6;
  const c = 2 * Math.PI * r;
  const value = Number.isFinite(Number(pf)) ? Number(pf) : null;
  const pct = value == null ? 0.04 : Math.min(1, Math.max(0.04, value / 3));
  const color = value == null ? 'var(--muted)' : value >= 1.5 ? 'var(--up)' : value >= 1 ? 'var(--tone-prop, var(--accent-text))' : 'var(--down)';
  const fill = label ?? (value == null ? '—' : value.toFixed(2));
  return `<svg viewBox="0 0 58 58" width="56" height="56" class="fxr-svg fxr-donut-wrap" role="img" aria-label="Profit factor ${escAttr(fill)}">
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--border)" stroke-width="${sw}"/>
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" pathLength="100"
      stroke-dasharray="${(pct * 100).toFixed(1)} 100" class="fxr-ring-sweep" transform="rotate(-90 ${cx} ${cy})"/>
    <text x="${cx}" y="${cy + 4}" fill="${color}" font-size="10.5" font-weight="700" text-anchor="middle" font-family="var(--font)">${escAttr(fill)}</text>
  </svg>`;
}

export function donutSvg(aPct, bPct, centerText = '') {
  const r = 44, cx = 60, cy = 60, sw = 14;
  const c = 2 * Math.PI * r;
  const a = Math.max(0, Math.min(100, Number(aPct) || 0));
  const b = Math.max(0, Math.min(100, Number(bPct) || 0));
  const aLen = (a / 100) * c;
  const bLen = (b / 100) * c;
  return `<svg viewBox="0 0 120 120" width="130" height="130" class="fxr-svg fxr-donut-svg">
    <g class="fxr-donut-bloom">
      <circle cx="${cx}" cy="${cy}" r="44.5" fill="none" stroke="var(--border)" stroke-width="13"/>
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--accent)" stroke-width="${sw}" stroke-dasharray="${bLen.toFixed(1)} ${c.toFixed(1)}" stroke-dashoffset="${(-aLen).toFixed(1)}" transform="rotate(-90 ${cx} ${cy})" class="fxr-donut-seg" data-label="Sell" data-val="${b.toFixed(1)}%"/>
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--up)" stroke-width="${sw}" stroke-dasharray="${aLen.toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 ${cx} ${cy})" class="fxr-donut-seg" data-label="Buy" data-val="${a.toFixed(1)}%"/>
    </g>
    <text x="${cx}" y="${cy - 4}" fill="var(--text-strong)" font-size="13" font-weight="700" text-anchor="middle" font-family="var(--font)">${escAttr(centerText)}</text>
    <text x="${cx}" y="${cy + 11}" fill="var(--muted)" font-size="8.5" text-anchor="middle" font-family="var(--font)">trades</text>
  </svg>`;
}

/** Concentric dual-ring donut for Side Win Rate (Outer = Buy, Inner = Sell). */
export function dualRingDonutSvg(buyRate, sellRate) {
  const cx = 60, cy = 60, rOut = 46, rIn = 34, sw = 9;
  const cOut = 2 * Math.PI * rOut;
  const cIn = 2 * Math.PI * rIn;
  const bVal = buyRate == null ? 0 : Math.max(0, Math.min(100, buyRate));
  const sVal = sellRate == null ? 0 : Math.max(0, Math.min(100, sellRate));
  const bLen = (bVal / 100) * cOut;
  const sLen = (sVal / 100) * cIn;
  const bTxt = buyRate == null ? '—' : `${bVal.toFixed(1)}% win rate`;
  const sTxt = sellRate == null ? '—' : `${sVal.toFixed(1)}% win rate`;
  return `<svg viewBox="0 0 120 120" width="130" height="130" class="fxr-svg fxr-donut-svg">
    <g class="fxr-donut-bloom">
      <circle cx="${cx}" cy="${cy}" r="${rOut}" fill="none" stroke="var(--border)" stroke-width="${sw}"/>
      <circle cx="${cx}" cy="${cy}" r="${rOut}" fill="none" stroke="var(--up)" stroke-width="${sw}" stroke-linecap="round" pathLength="100"
        stroke-dasharray="${bVal.toFixed(1)} 100" transform="rotate(-90 ${cx} ${cy})"
        class="fxr-donut-seg fxr-ring-sweep" data-label="Buy Win Rate" data-val="${escAttr(bTxt)}"/>
      <circle cx="${cx}" cy="${cy}" r="${rIn}" fill="none" stroke="var(--border)" stroke-width="${sw}"/>
      <circle cx="${cx}" cy="${cy}" r="${rIn}" fill="none" stroke="var(--accent)" stroke-width="${sw}" stroke-linecap="round" pathLength="100"
        stroke-dasharray="${sVal.toFixed(1)} 100" transform="rotate(-90 ${cx} ${cy})"
        class="fxr-donut-seg fxr-ring-sweep" data-label="Sell Win Rate" data-val="${escAttr(sTxt)}"/>
    </g>
    <text x="${cx}" y="${cy + 3}" fill="var(--text-strong)" font-size="10" font-weight="700" text-anchor="middle" font-family="var(--font)">Win %</text>
  </svg>`;
}

export function radarSvg(scoresOrItems = [0, 0, 0, 0], labels = ['Out Of Session', 'Asia', 'New York', 'London'], tone = 'var(--accent)') {
  const cx = 90, cy = 78, R = 44;
  const rings = [0.25, 0.5, 0.75, 1];
  const clamp = (v) => Math.max(0, Math.min(1, Number(v) || 0));
  const items = scoresOrItems.map((entry, idx) => (typeof entry === 'object' && entry !== null
    ? { score: clamp(entry.score), label: entry.label || labels[idx], display: entry.display ?? `${(clamp(entry.score) * 100).toFixed(0)}%` }
    : { score: clamp(entry), label: labels[idx] || `Axis ${idx + 1}`, display: `${(clamp(entry) * 100).toFixed(0)}%` }));

  const pts = [
    [cx, cy - R * (items[0]?.score || 0)],
    [cx + R * (items[1]?.score || 0), cy],
    [cx, cy + R * (items[2]?.score || 0)],
    [cx - R * (items[3]?.score || 0), cy],
  ];
  const poly = pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');

  return `<svg viewBox="0 0 210 172" width="100%" height="164" class="fxr-svg fxr-radar-svg">
    ${rings.map((k) => `<polygon points="${cx + 15},${cy + 8 - R * k} ${cx + 15 + R * k},${cy + 8} ${cx + 15},${cy + 8 + R * k} ${cx + 15 - R * k},${cy + 8}" fill="none" stroke="var(--border)" stroke-width="1"/>`).join('')}
    <line x1="${cx + 15}" y1="${cy + 8 - R}" x2="${cx + 15}" y2="${cy + 8 + R}" stroke="var(--border)" stroke-width="1"/>
    <line x1="${cx + 15 - R}" y1="${cy + 8}" x2="${cx + 15 + R}" y2="${cy + 8}" stroke="var(--border)" stroke-width="1"/>
    <polygon class="fxr-radar-poly" points="${pts.map((p) => `${(p[0] + 15).toFixed(1)},${(p[1] + 8).toFixed(1)}`).join(' ')}" fill="color-mix(in srgb, ${tone} 24%, transparent)" stroke="${tone}" stroke-width="2.2" stroke-linejoin="round"/>
    ${pts.map((p, i) => `<circle cx="${(p[0] + 15).toFixed(1)}" cy="${(p[1] + 8).toFixed(1)}" r="4.6" fill="var(--panel-2)" stroke="${tone}" stroke-width="2" class="fxr-radar-pt fxr-pt-pop" data-label="${escAttr(items[i]?.label)}" data-val="${escAttr(items[i]?.display)}" style="cursor:pointer;--i:${i}"/>`).join('')}
    <text x="${cx + 15}" y="20" fill="var(--text-2, var(--muted))" font-size="11.5" font-weight="600" text-anchor="middle" font-family="var(--font-sans)">${escAttr(items[0]?.label)}</text>
    <text x="${cx + 15 + R + 9}" y="${cy + 12}" fill="var(--text-2, var(--muted))" font-size="11.5" font-weight="600" font-family="var(--font-sans)">${escAttr(items[1]?.label)}</text>
    <text x="${cx + 15}" y="${cy + 8 + R + 19}" fill="var(--text-2, var(--muted))" font-size="11.5" font-weight="600" text-anchor="middle" font-family="var(--font-sans)">${escAttr(items[2]?.label)}</text>
    <text x="${cx + 15 - R - 9}" y="${cy + 12}" fill="var(--text-2, var(--muted))" font-size="11.5" font-weight="600" text-anchor="end" font-family="var(--font-sans)">${escAttr(items[3]?.label)}</text>
  </svg>`;
}

export function bilateralBarSvg(rows, optsOrHeight = 180) {
  const o = typeof optsOrHeight === 'number' ? { height: optsOrHeight } : (optsOrHeight || {});
  const w = 680, h = o.height || 180;
  const mode = o.mode || 'pnl'; // 'pnl' | 'winRate' | 'trades' | 'avgRR'

  if (mode !== 'pnl') {
    const mapped = rows.map((r) => {
      let val = 0, display = '0';
      if (mode === 'winRate') {
        val = r.pct ?? 0;
        display = r.pct == null ? '—' : `${r.pct.toFixed(1)}% win rate`;
      } else if (mode === 'trades') {
        val = r.total || 0;
        display = `${val} trade${val === 1 ? '' : 's'}`;
      } else if (mode === 'avgRR') {
        val = r.avgRR ?? 0;
        display = r.avgRR == null ? '—' : `${r.avgRR >= 0 ? '+' : ''}${r.avgRR.toFixed(2)}R avg`;
      }
      return { label: r.label, val, display };
    });
    return verticalColumnSvg(mapped, { height: h, zeroLine: mode === 'avgRR', suffix: mode === 'winRate' ? '%' : mode === 'avgRR' ? 'R' : '' });
  }

  const mid = h / 2;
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
      const y = mid - k * (mid - 26);
      return `<line x1="60" y1="${y.toFixed(1)}" x2="${w - 10}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 5"/>
        <text x="53" y="${(y + 4).toFixed(1)}" fill="var(--muted)" font-size="11.5" text-anchor="end" font-family="var(--mono)">${k > 0 ? '+' : ''}${fmt(k * maxV)}</text>`;
    }).join('')}
    ${rows.map((r, i) => {
      const cx = 64 + i * slot + slot / 2;
      const x = cx - bw / 2;
      const ph = (Math.abs(r.pos || 0) / maxV) * (mid - 26);
      const nh = (Math.abs(r.neg || 0) / maxV) * (mid - 30);
      const posVal = usd(r.pos || 0);
      const negVal = usd(-Math.abs(r.neg || 0));
      return `
        ${ph > 1 ? `<rect class="fxr-bar-hit" x="${x.toFixed(1)}" y="${(mid - ph).toFixed(1)}" width="${bw.toFixed(1)}" height="${ph.toFixed(1)}" rx="4" fill="url(#${uid}P)" data-label="${escAttr(r.label)} (Profit)" data-val="${posVal}" style="cursor:pointer;--i:${i}"/>` : ''}
        ${nh > 1 ? `<rect class="fxr-bar-hit fxr-bar-neg" x="${x.toFixed(1)}" y="${mid.toFixed(1)}" width="${bw.toFixed(1)}" height="${nh.toFixed(1)}" rx="4" fill="url(#${uid}N)" data-label="${escAttr(r.label)} (Loss)" data-val="${negVal}" style="cursor:pointer;--i:${i}"/>` : ''}
        <text x="${cx.toFixed(1)}" y="${h - 7}" fill="var(--muted)" font-size="11.5" text-anchor="middle" font-family="var(--font-sans)">${escAttr(r.label)}</text>
      `;
    }).join('')}
  </svg>`;
}

/** Vertical single/bipolar column bar chart (used for Time Invested, Win Rate, MAE Histogram, Weekday). */
export function verticalColumnSvg(rows, opts = {}) {
  const w = opts.width || 620, h = opts.height || 200;
  const fs = opts.fontSize || (w <= 640 ? 12.5 : 11.5);
  const pad = { t: 20, r: 18, b: fs >= 12.5 ? 40 : 36, l: opts.currency ? 66 : 58 };
  const pw = w - pad.l - pad.r;
  const ph = h - pad.t - pad.b;
  const list = rows.length ? rows : [{ label: '—', val: 0 }];
  const allZero = list.every((r) => Math.abs(Number(r.val) || 0) < 1e-9);
  const hasNeg = list.some((r) => (Number(r.val) || 0) < 0);
  const floorMax = opts.minMax ?? 1;
  let rawMax = Math.max(floorMax, ...list.map((r) => Number(r.val) || 0));
  let rawMin = hasNeg ? Math.min(0, ...list.map((r) => Number(r.val) || 0)) : 0;
  if (opts.currency && allZero && opts.minMax == null) {
    rawMax = 1;
    rawMin = -1;
  }
  const showZeroLine = hasNeg || (rawMin < 0 && rawMax > 0);
  const span = rawMax - rawMin || 1;
  const zeroY = pad.t + ((rawMax - 0) / span) * ph;
  const slot = pw / list.length;
  const bw = Math.min(opts.maxBarW || 44, slot * 0.56);
  const uid = `vc${Math.random().toString(36).slice(2, 7)}`;

  const cleanNum = (v) => (Math.abs(v) < 1e-9 ? 0 : v);
  const fmtCurrency = (v, dec) => {
    const n = cleanNum(v);
    const abs = Math.abs(n);
    if (abs >= 1000) return `${n < 0 ? '-' : ''}$${(abs / 1000).toFixed(1)}k`;
    return `${n < 0 ? '-' : ''}$${abs.toFixed(dec)}`;
  };
  const tickCount = opts.tickCount || 3;
  const rawTicks = Array.from({ length: tickCount }, (_, idx) => {
    const ratio = idx / (tickCount - 1 || 1);
    return cleanNum(rawMax - span * ratio);
  });
  const formatRaw = (v) => {
    const n = cleanNum(v);
    if (opts.formatTick) return opts.formatTick(n);
    if (opts.currency) return fmtCurrency(n, Number.isInteger(n) ? 0 : 2);
    return `${Math.round(n)}${opts.suffix || ''}`;
  };
  let formatted = rawTicks.map(formatRaw);
  if (new Set(formatted).size < formatted.length) {
    const dec = span < 10 ? 2 : 1;
    formatted = rawTicks.map((v) => (opts.currency ? fmtCurrency(v, dec) : `${cleanNum(v).toFixed(dec)}${opts.suffix || ''}`));
  }
  const seenTicks = new Set();
  const yTicks = rawTicks.map((v, idx) => ({
    y: pad.t + ((rawMax - v) / span) * ph,
    txt: formatted[idx],
  })).filter((t) => (seenTicks.has(t.txt) ? false : (seenTicks.add(t.txt), true)));

  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" class="fxr-svg fxr-vcol-svg">
    <defs>
      <linearGradient id="${uid}U" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${opts.color || 'var(--accent)'}" stop-opacity="0.96"/>
        <stop offset="100%" stop-color="${opts.color || 'var(--accent)'}" stop-opacity="0.18"/>
      </linearGradient>
      <linearGradient id="${uid}D" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--down)" stop-opacity="0.18"/>
        <stop offset="100%" stop-color="var(--down)" stop-opacity="0.94"/>
      </linearGradient>
    </defs>
    ${yTicks.map((t) => `
      <line x1="${pad.l}" y1="${t.y.toFixed(1)}" x2="${w - pad.r}" y2="${t.y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="4 5"/>
      <text x="${pad.l - 10}" y="${(t.y + 4).toFixed(1)}" fill="var(--muted)" font-size="${fs}" text-anchor="end" font-family="var(--mono)">${escAttr(t.txt)}</text>
    `).join('')}
    ${showZeroLine ? `<line x1="${pad.l}" y1="${zeroY.toFixed(1)}" x2="${w - pad.r}" y2="${zeroY.toFixed(1)}" stroke="var(--hairline-strong)"/>` : ''}
    ${list.map((r, i) => {
      const v = Number(r.val) || 0;
      const cx = pad.l + i * slot + slot / 2;
      const x = cx - bw / 2;
      const vy = pad.t + ((rawMax - v) / span) * ph;
      const bh = Math.max(v === 0 ? 2 : 5, Math.abs(zeroY - vy));
      const y = v >= 0 ? zeroY - bh : zeroY;
      const fill = v < 0 ? `url(#${uid}D)` : `url(#${uid}U)`;
      const dval = r.display ?? `${v >= 0 && hasNeg ? '+' : ''}${Number.isInteger(v) ? v : v.toFixed(1)}${opts.suffix || ''}`;
      return `<rect class="fxr-bar-hit${v < 0 ? ' fxr-bar-neg' : ''}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="5.5" fill="${fill}" data-label="${escAttr(r.label)}" data-val="${escAttr(dval)}" style="cursor:pointer;--i:${i}"/>
        <text x="${cx.toFixed(1)}" y="${h - 10}" fill="var(--text-2, var(--muted))" font-size="${fs}" font-weight="500" text-anchor="middle" font-family="var(--font-sans)">${escAttr(r.shortLabel || r.label)}</text>`;
    }).join('')}
  </svg>`;
}

/** Refined gradient column chart for the Backframe Desk bento cards (Time Invested & Win Rate). */
export function deskColumnChartSvg(rows, opts = {}) {
  const w = opts.width || 560;
  const h = opts.height || 210;
  const fs = opts.fontSize || 11.5;
  const pad = { t: 18, r: 16, b: 36, l: 58 };
  const pw = w - pad.l - pad.r;
  const ph = h - pad.t - pad.b;
  const list = rows.length ? rows : [{ label: '—', shortLabel: '—', val: 0, display: '0' }];
  const floorMax = opts.minMax ?? 1;
  const rawMax = Math.max(floorMax, ...list.map((r) => Number(r.val) || 0));
  const span = rawMax || 1;
  const slot = pw / Math.max(1, list.length);
  const bw = Math.min(opts.maxBarW || 72, Math.max(22, slot * 0.56));
  const uid = `dk${Math.random().toString(36).slice(2, 7)}`;
  const topColor = opts.colorTop || '#3B82F6';
  const botColor = opts.colorBottom || '#1D4ED8';
  const tickCount = opts.tickCount || 5;
  const rawTicks = Array.from({ length: tickCount }, (_, i) => rawMax - (i / (tickCount - 1)) * span);
  const fmtTick = opts.formatTick || ((v) => `${Math.round(v)}${opts.suffix || ''}`);

  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" class="fxr-svg bdesk-col-svg">
    <defs>
      <linearGradient id="${uid}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${topColor}" stop-opacity="0.96"/>
        <stop offset="68%" stop-color="${botColor}" stop-opacity="0.58"/>
        <stop offset="100%" stop-color="${botColor}" stop-opacity="0.16"/>
      </linearGradient>
    </defs>
    ${rawTicks.map((v) => {
      const y = pad.t + ((rawMax - v) / span) * ph;
      return `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${w - pad.r}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="4 5" stroke-opacity="0.85"/>
        <text x="${pad.l - 10}" y="${(y + 4).toFixed(1)}" fill="var(--muted)" font-size="${fs}" text-anchor="end" font-family="var(--num)" style="font-variant-numeric:tabular-nums">${escAttr(fmtTick(v))}</text>`;
    }).join('')}
    ${list.map((r, i) => {
      const v = Math.max(0, Number(r.val) || 0);
      const cx = pad.l + i * slot + slot / 2;
      const x = cx - bw / 2;
      const bh = v <= 0 ? 3 : Math.max(6, (v / span) * ph);
      const y = pad.t + ph - bh;
      const disp = r.display ?? `${v}${opts.suffix || ''}`;
      const capColor = v <= 0 ? 'var(--border)' : topColor;
      return `<rect class="fxr-bar-hit" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="6" fill="url(#${uid})" data-label="${escAttr(r.label)}" data-val="${escAttr(disp)}" style="cursor:pointer;--i:${i}"/>
        ${v > 0 ? `<line x1="${(x + 4).toFixed(1)}" y1="${(y + 1).toFixed(1)}" x2="${(x + bw - 4).toFixed(1)}" y2="${(y + 1).toFixed(1)}" stroke="${capColor}" stroke-width="2" stroke-linecap="round" opacity="0.95" pointer-events="none"/>` : ''}
        <text x="${cx.toFixed(1)}" y="${h - 10}" fill="var(--text-2, var(--muted))" font-size="${fs}" text-anchor="middle" font-family="var(--font-sans)">${escAttr(r.shortLabel || r.label)}</text>`;
    }).join('')}
  </svg>`;
}

// Horizontal diverging bars: losses left of zero, gains right, with an optional win-rate badge.
export function divergingRowsSvg(rows, height = 200, showRate = false, opts = {}) {
  const w = opts.width || 620, h = height;
  const fs = opts.fontSize || (w <= 640 ? 12.5 : 11.5);
  const pad = { l: fs >= 12.5 ? 70 : 64, r: showRate ? 76 : 24, t: 22, b: fs >= 12.5 ? 36 : 32 };
  const cx = pad.l + (w - pad.l - pad.r) / 2;
  const half = (w - pad.l - pad.r) / 2;
  const peak = Math.max(1, ...rows.flatMap((r) => [Math.abs(r.pos || 0), Math.abs(r.neg || 0)]));
  const step = 10 ** Math.floor(Math.log10(peak)) / 2;
  const maxV = Math.max(step, Math.ceil(peak / step) * step);
  const rowH = (h - pad.t - pad.b) / Math.max(1, rows.length);
  const fmt = (v) => {
    const n = Math.abs(v) < 1e-9 ? 0 : v;
    if (Math.abs(n) >= 1000) return `${n > 0 ? '+' : ''}${(n / 1000).toFixed(1)}k`;
    if (Number.isInteger(n)) return `${n > 0 ? '+' : ''}${n}`;
    return `${n > 0 ? '+' : ''}${n.toFixed(Math.abs(n) < 1 ? 2 : 1)}`;
  };
  const usd = (v) => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" class="fxr-svg fxr-diverging-svg">
    ${[-1, -0.5, 0, 0.5, 1].map((k) => {
      const x = cx + k * half;
      return `<line x1="${x.toFixed(1)}" y1="${pad.t - 6}" x2="${x.toFixed(1)}" y2="${h - pad.b}" stroke="${k === 0 ? 'var(--hairline-strong)' : 'var(--border)'}" ${k === 0 ? '' : 'stroke-dasharray="3 5"'}/>
        <text x="${x.toFixed(1)}" y="${h - 10}" fill="var(--muted)" font-size="${fs - 0.5}" text-anchor="middle" font-family="var(--mono)">${fmt(k * maxV)}</text>`;
    }).join('')}
    ${rows.map((r, i) => {
      const y = pad.t + i * rowH + rowH / 2;
      const barH = Math.min(24, rowH * 0.54);
      const pos = (Math.abs(r.pos || 0) / maxV) * half;
      const neg = (Math.abs(r.neg || 0) / maxV) * half;
      const rate = r.pct == null ? null : Number(r.pct);
      return `<text x="${pad.l - 10}" y="${(y + 4).toFixed(1)}" fill="var(--text-2, var(--muted))" font-size="${fs}" font-weight="500" text-anchor="end" font-family="var(--font-sans)">${escAttr(r.label)}</text>
        ${neg > 0.5 ? `<rect class="fxr-bar-h fxr-bar-neg fxr-bar-hit" x="${(cx - neg).toFixed(1)}" y="${(y - barH / 2).toFixed(1)}" width="${neg.toFixed(1)}" height="${barH}" rx="4" fill="var(--down)" opacity="0.86" data-label="${escAttr(r.label)} Losses" data-val="${usd(-Math.abs(r.neg || 0))}" style="--i:${i}"/>` : ''}
        ${pos > 0.5 ? `<rect class="fxr-bar-h fxr-bar-hit" x="${cx.toFixed(1)}" y="${(y - barH / 2).toFixed(1)}" width="${pos.toFixed(1)}" height="${barH}" rx="4" fill="var(--up)" opacity="0.86" data-label="${escAttr(r.label)} Wins" data-val="${usd(r.pos || 0)}" style="--i:${i}"/>` : ''}
        ${showRate && Number.isFinite(rate) ? `<text x="${w - 8}" y="${(y + 4).toFixed(1)}" fill="${rate >= 50 ? 'var(--up)' : 'var(--down)'}" font-size="${fs}" font-weight="700" text-anchor="end" font-family="var(--mono)">${rate.toFixed(rate % 1 === 0 ? 0 : 1)}%</text>` : ''}`;
    }).join('')}
  </svg>`;
}

export function drawdownBarSvg(vals, optsOrHeight = 170) {
  const o = typeof optsOrHeight === 'number' ? { height: optsOrHeight } : (optsOrHeight || {});
  const w = 680, h = o.height || 180, top = 18, bottom = h - 30;
  const unit = o.unit || '%'; // '%' | '$'
  const list = vals.length ? vals : [0];
  const labels = o.labels || [];
  const rawMax = Math.max(unit === '$' ? 10 : 0.1, ...list.map((v) => Math.abs(v)));
  const maxDd = unit === '%' ? Math.ceil(rawMax * 10) / 10 : Math.ceil(rawMax / 50) * 50 || 100;
  const slot = (w - 72) / list.length;
  const bw = Math.min(26, slot * 0.62);
  const uid = `dd${Math.random().toString(36).slice(2, 7)}`;

  const tickLbl = (v) => unit === '$'
    ? `-$${Math.abs(v) >= 1000 ? `${(Math.abs(v) / 1000).toFixed(1)}k` : Math.round(Math.abs(v))}`
    : `-${v.toFixed(1)}%`;

  const xStep = Math.max(1, Math.floor(list.length / 7));

  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" class="fxr-svg fxr-drawdown-svg">
    <defs>
      <linearGradient id="${uid}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--down)" stop-opacity="0.5"/>
        <stop offset="100%" stop-color="var(--down)" stop-opacity="1"/>
      </linearGradient>
    </defs>
    ${[0, 0.25, 0.5, 0.75, 1].map((k) => {
      const y = top + k * (bottom - top);
      return `<line x1="60" y1="${y.toFixed(1)}" x2="${w - 10}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 5"/>
        <text x="53" y="${(y + 4).toFixed(1)}" fill="var(--muted)" font-size="11" text-anchor="end" font-family="var(--mono)">${k === 0 ? (unit === '$' ? '$0' : '0%') : tickLbl(k * maxDd)}</text>`;
    }).join('')}
    ${list.map((v, i) => {
      const cx = 66 + i * slot + slot / 2;
      const x = cx - bw / 2;
      const bh = (Math.abs(v) / maxDd) * (bottom - top);
      const disp = unit === '$'
        ? `-$${Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: 2 })}`
        : `${v.toFixed(2)}%`;
      const name = labels[i] || (i === 0 ? 'Start' : `Trade #${i}`);
      const showX = i === 0 || i === list.length - 1 || i % xStep === 0;
      const shortX = labels[i] ? String(labels[i]).split(' · ')[0] : (i === 0 ? '0' : `#${i}`);
      return `<rect class="fxr-bar-hit fxr-bar-neg" x="${x.toFixed(1)}" y="${top}" width="${bw.toFixed(1)}" height="${Math.max(1.5, bh).toFixed(1)}" rx="3.5" fill="url(#${uid})" data-label="${escAttr(name)}" data-val="${escAttr(disp)}" style="cursor:pointer;--i:${i}"/>
        ${list.length <= 16 && Math.abs(v) > 0 ? `<text x="${cx.toFixed(1)}" y="${(top + bh + 13).toFixed(1)}" fill="var(--down)" font-size="10.5" font-weight="600" text-anchor="middle" font-family="var(--mono)">${escAttr(disp)}</text>` : ''}
        ${showX ? `<text x="${cx.toFixed(1)}" y="${h - 6}" fill="var(--muted)" font-size="11" text-anchor="middle" font-family="var(--font-sans)">${escAttr(shortX)}</text>` : ''}`;
    }).join('')}
  </svg>`;
}

export const SIM_PALETTE = [
  '#f59e0b', '#10b981', '#3b82f6', '#ef4444', '#8b5cf6',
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
  const meta = o.meta || [];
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
      ? `<path class="fxr-sim-line" pathLength="1" d="${smoothSpline(xy)}" fill="none" stroke="${color}" stroke-width="${sw}" opacity="${op}" stroke-linecap="round" style="--i:${idx}"/>`
      : `<polyline class="fxr-sim-line" pathLength="1" points="${pts}" fill="none" stroke="${color}" stroke-width="${sw}" opacity="${op}" stroke-linejoin="round" stroke-linecap="round" style="--i:${idx}"/>`;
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
      return `<text x="${x.toFixed(1)}" y="${h - 6}" fill="var(--muted)" font-size="11.5" text-anchor="middle" font-family="var(--font-sans)">${escAttr(txt)}</text>`;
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
    return `<rect class="fxr-sim-hit" x="${(cx - slabW / 2).toFixed(1)}" y="${pad.t}" width="${slabW.toFixed(1)}" height="${ph}" fill="transparent" data-cx="${cx.toFixed(1)}" data-xlabel="${escAttr(xLbl)}" data-summary="${escAttr(items)}" style="cursor:crosshair"/>`;
  }).join('');

  const zeroY = yAt(0);
  const showZero = zeroY >= pad.t && zeroY <= pad.t + ph;

  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" class="fxr-svg fxr-sim-svg">
    ${o.yLabel ? `<text x="13" y="${pad.t + ph / 2}" fill="var(--muted)" font-size="11" text-anchor="middle" transform="rotate(-90 13 ${pad.t + ph / 2})" font-family="var(--font-sans)">${escAttr(o.yLabel)}</text>` : ''}
    ${yTicks.map((t) => `
      <line x1="${pad.l}" y1="${t.y.toFixed(1)}" x2="${w - pad.r}" y2="${t.y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="4 4"/>
      <text x="${pad.l - 8}" y="${(t.y + 4).toFixed(1)}" fill="var(--muted)" font-size="11.5" text-anchor="end" font-family="var(--mono)">${t.v}</text>
    `).join('')}
    ${showZero ? `<line x1="${pad.l}" y1="${zeroY.toFixed(1)}" x2="${w - pad.r}" y2="${zeroY.toFixed(1)}" stroke="var(--hairline-strong)" stroke-width="1"/>` : ''}
    ${paths}
    ${xTickHtml}
    ${hitSlabs}
    <line class="fxr-sim-crosshair" x1="0" y1="${pad.t}" x2="0" y2="${pad.t + ph}" stroke="var(--accent-text)" stroke-width="1" stroke-dasharray="3 3" opacity="0" pointer-events="none"/>
  </svg>`;
}
