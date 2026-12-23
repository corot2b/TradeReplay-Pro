// Extended drawing tools: Channels, Pitchforks, Fibonacci variants, Shapes,
// Text/Notes, Gann, Patterns, Elliott Wave, and Advanced Chart Annotations.
// All tools use real chart time/price coordinates via xOf/yOf.

import { strokeOf } from './stroke.js';

export function drawExtraTool(ctx, size, d, bars, xOf, yOf, rgba, theme, fixed) {
  const c = d.color || '#4FA3F7';
  const fillCol = d.fillColor || c;
  const showBorder = d.showBorder !== false;
  const stroke = strokeOf(d);
  const x1 = d.p1 ? xOf(d.p1.time) : null;
  const y1 = d.p1 ? yOf(d.p1.price) : null;
  const x2 = d.p2 ? xOf(d.p2.time) : null;
  const y2 = d.p2 ? yOf(d.p2.price) : null;
  const x3 = d.p3 ? xOf(d.p3.time) : null;
  const y3 = d.p3 ? yOf(d.p3.price) : null;

  const line = (ax, ay, bx, by) => {
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();
  };

  ctx.save();
  ctx.strokeStyle = c;
  ctx.fillStyle = c;
  ctx.lineWidth = stroke.width;
  ctx.setLineDash(stroke.dash);

  switch (d.type) {
    // --- Lines & Channels ---
    case 'trendAngle': {
      if (x1 == null || y1 == null || x2 == null || y2 == null) break;
      line(x1, y1, x2, y2);
      ctx.setLineDash([3, 3]);
      line(x1, y1, x2, y1);
      ctx.setLineDash(stroke.dash);
      const angle = (-Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI).toFixed(1);
      ctx.font = '11px system-ui, sans-serif';
      ctx.fillText(`${angle}°`, x1 + 8, y1 - 6);
      break;
    }
    case 'infoLine': {
      if (x1 == null || y1 == null || x2 == null || y2 == null) break;
      line(x1, y1, x2, y2);
      const dp = d.p2.price - d.p1.price;
      const pct = d.p1.price ? ((dp / d.p1.price) * 100).toFixed(2) : '0.00';
      const label = `${dp >= 0 ? '+' : ''}${fixed(dp)} (${pct}%)`;
      ctx.font = '11px system-ui, sans-serif';
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2 - 8;
      ctx.fillStyle = rgba(theme.bg || '#131722', 0.85);
      const w = ctx.measureText(label).width + 10;
      ctx.fillRect(mx - w / 2, my - 12, w, 16);
      ctx.fillStyle = c;
      ctx.fillText(label, mx - w / 2 + 5, my);
      break;
    }
    case 'regressionTrend': {
      if (x1 == null || x2 == null || !bars.length) break;
      const tMin = Math.min(d.p1.time, d.p2.time);
      const tMax = Math.max(d.p1.time, d.p2.time);
      const slice = bars.filter((b) => b.time >= tMin && b.time <= tMax);
      if (slice.length < 2) break;
      const n = slice.length;
      let sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (let i = 0; i < n; i++) {
        sx += i; sy += slice[i].close; sxx += i * i; sxy += i * slice[i].close;
      }
      const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx || 1);
      const intercept = (sy - slope * sx) / n;
      let ssRes = 0;
      for (let i = 0; i < n; i++) {
        const err = slice[i].close - (intercept + slope * i);
        ssRes += err * err;
      }
      const std = Math.sqrt(ssRes / n) * 2;
      const rx1 = xOf(slice[0].time);
      const rx2 = xOf(slice[n - 1].time);
      const ry1 = yOf(intercept);
      const ry2 = yOf(intercept + slope * (n - 1));
      const ry1u = yOf(intercept + std);
      const ry2u = yOf(intercept + slope * (n - 1) + std);
      const ry1d = yOf(intercept - std);
      const ry2d = yOf(intercept + slope * (n - 1) - std);
      if (rx1 == null || rx2 == null) break;
      ctx.fillStyle = rgba(fillCol, 0.1);
      ctx.beginPath();
      ctx.moveTo(rx1, ry1u); ctx.lineTo(rx2, ry2u);
      ctx.lineTo(rx2, ry2d); ctx.lineTo(rx1, ry1d);
      ctx.closePath(); ctx.fill();
      if (showBorder) {
        line(rx1, ry1u, rx2, ry2u);
        line(rx1, ry1d, rx2, ry2d);
      }
      ctx.setLineDash([4, 4]);
      line(rx1, ry1, rx2, ry2);
      ctx.setLineDash(stroke.dash);
      break;
    }
    case 'flatChannel': {
      if (x1 == null || y1 == null || x2 == null || y2 == null) break;
      const yFlat = y3 != null ? y3 : y1;
      ctx.fillStyle = rgba(fillCol, 0.12);
      ctx.beginPath();
      ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
      ctx.lineTo(x2, yFlat); ctx.lineTo(x1, yFlat);
      ctx.closePath(); ctx.fill();
      if (showBorder) {
        line(x1, y1, x2, y2);
        line(x1, yFlat, x2, yFlat);
      }
      if (d.midline) {
        ctx.save(); ctx.setLineDash([4, 4]); ctx.strokeStyle = d.midColor || c; ctx.lineWidth = 1;
        line(x1, (y1 + yFlat) / 2, x2, (y2 + yFlat) / 2); ctx.restore();
      }
      break;
    }
    case 'disjointChannel': {
      if (x1 == null || y1 == null || x2 == null || y2 == null) break;
      const dy = y3 != null ? y3 - y1 : 40;
      ctx.fillStyle = rgba(fillCol, 0.1);
      ctx.beginPath();
      ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
      ctx.lineTo(x2, y2 + dy); ctx.lineTo(x1, y1 + dy);
      ctx.closePath(); ctx.fill();
      if (showBorder) {
        line(x1, y1, x2, y2);
        line(x1, y1 + dy, x2, y2 + dy);
      }
      if (d.midline) {
        ctx.save(); ctx.setLineDash([4, 4]); ctx.strokeStyle = d.midColor || c; ctx.lineWidth = 1;
        line(x1, y1 + dy / 2, x2, y2 + dy / 2); ctx.restore();
      }
      break;
    }
    case 'pitchfork':
    case 'schiffPitchfork':
    case 'modSchiffPitchfork':
    case 'insidePitchfork': {
      if (x1 == null || y1 == null || x2 == null || y2 == null || x3 == null || y3 == null) break;
      let ax = x1, ay = y1;
      const mx = (x2 + x3) / 2, my = (y2 + y3) / 2;
      if (d.type === 'schiffPitchfork') { ay = (y1 + y2) / 2; }
      else if (d.type === 'modSchiffPitchfork') { ax = (x1 + x2) / 2; ay = (y1 + y2) / 2; }
      else if (d.type === 'insidePitchfork') { ax = (x1 + mx) / 2; ay = (y1 + my) / 2; }
      const dx = mx - ax, dy = my - ay;
      const scale = 3;
      line(ax, ay, ax + dx * scale, ay + dy * scale);
      line(x2, y2, x2 + dx * scale, y2 + dy * scale);
      line(x3, y3, x3 + dx * scale, y3 + dy * scale);
      ctx.setLineDash([3, 3]);
      line(x2, y2, x3, y3);
      ctx.setLineDash(stroke.dash);
      break;
    }

    // --- Fibonacci Variants ---
    case 'fibExtension':
    case 'fibTrendExt':
    case 'fibProjection':
    case 'fibExpansion': {
      if (x1 == null || y1 == null || x2 == null || y2 == null) break;
      const baseY = y3 != null ? y3 : y2;
      const span = y2 - y1;
      const left = Math.min(x1, x2, x3 ?? x2);
      const right = Math.max(x1, x2, x3 ?? x2, left + 120);
      for (const lvl of [0, 0.382, 0.5, 0.618, 1, 1.272, 1.618, 2.618]) {
        const ly = baseY + span * lvl;
        line(left, ly, right, ly);
        ctx.font = '10px system-ui, sans-serif';
        ctx.fillText(`${lvl}`, right + 4, ly + 3);
      }
      break;
    }
    case 'fibChannel': {
      if (x1 == null || y1 == null || x2 == null || y2 == null) break;
      const dy = y3 != null ? y3 - y1 : 50;
      for (const lvl of [0, 0.236, 0.382, 0.5, 0.618, 1, 1.618]) {
        line(x1, y1 + dy * lvl, x2, y2 + dy * lvl);
      }
      break;
    }
    case 'fibTimeZone': {
      if (x1 == null || x2 == null) break;
      const dx = Math.abs(x2 - x1) || 20;
      const dir = x2 >= x1 ? 1 : -1;
      for (const f of [0, 1, 2, 3, 5, 8, 13, 21, 34]) {
        const lx = x1 + dir * dx * f;
        if (lx < 0 || lx > size.width) continue;
        line(lx, 0, lx, size.height);
        ctx.font = '10px system-ui, sans-serif';
        ctx.fillText(`${f}`, lx + 3, 14);
      }
      break;
    }
    case 'fibFan': {
      if (x1 == null || y1 == null || x2 == null || y2 == null) break;
      for (const r of [0.236, 0.382, 0.5, 0.618, 0.786, 1]) {
        const ty = y1 + (y2 - y1) * r;
        const dx = (x2 - x1) * 2.5;
        const dy = (ty - y1) * 2.5;
        line(x1, y1, x1 + dx, y1 + dy);
      }
      break;
    }
    case 'fibArc':
    case 'fibCircle': {
      if (x1 == null || y1 == null || x2 == null || y2 == null) break;
      const r = Math.hypot(x2 - x1, y2 - y1);
      const startA = d.type === 'fibArc' ? Math.PI : 0;
      const endA = Math.PI * 2;
      for (const f of [0.236, 0.382, 0.5, 0.618, 0.786, 1]) {
        ctx.beginPath();
        ctx.arc(x1, y1, r * f, startA, endA);
        ctx.stroke();
      }
      break;
    }
    case 'fibSpiral':
    case 'fibWedge': {
      if (x1 == null || y1 == null || x2 == null || y2 == null) break;
      const r = Math.hypot(x2 - x1, y2 - y1);
      ctx.beginPath();
      for (let a = 0; a < Math.PI * 6; a += 0.15) {
        const rad = (r * a) / (Math.PI * 6);
        const px = x1 + Math.cos(a) * rad;
        const py = y1 + Math.sin(a) * rad;
        if (a === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.stroke();
      break;
    }

    // --- Shapes ---
    case 'rotatedRect': {
      if (x1 == null || y1 == null || x2 == null || y2 == null) break;
      const h = y3 != null ? y3 - y1 : 40;
      ctx.fillStyle = rgba(fillCol, 0.14);
      ctx.beginPath();
      ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
      ctx.lineTo(x2, y2 + h); ctx.lineTo(x1, y1 + h);
      ctx.closePath(); ctx.fill(); if (showBorder) ctx.stroke();
      break;
    }
    case 'circle': {
      if (x1 == null || y1 == null || x2 == null || y2 == null) break;
      const r = Math.max(12, Math.hypot(x2 - x1, y2 - y1));
      ctx.fillStyle = rgba(fillCol, d.aiAdded ? 0.06 : 0.14);
      ctx.lineWidth = d.aiAdded ? 1.5 : stroke.width;
      ctx.beginPath();
      ctx.arc(x1, y1, r, 0, Math.PI * 2);
      ctx.fill(); if (showBorder) ctx.stroke();
      if (showBorder && d.aiAdded) {
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = rgba(c, 0.38);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(x1, y1, r + 5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      if (d.text) {
        ctx.save();
        const tag = d.aiAdded ? `AI · ${String(d.text).toUpperCase()}` : d.text;
        ctx.font = d.aiAdded
          ? '600 9.5px "IBM Plex Mono", ui-monospace, monospace'
          : '600 11px "IBM Plex Sans", system-ui, sans-serif';
        const tw = ctx.measureText(tag).width;
        const padX = d.aiAdded ? 7 : 6;
        const bh = d.aiAdded ? 18 : 18;
        const lx = x1 - tw / 2 - padX;
        const ly = y1 - r - 24;
        ctx.fillStyle = d.aiAdded ? rgba('#0C0C0E', 0.92) : rgba('#0B0E15', 0.88);
        ctx.strokeStyle = d.aiAdded ? rgba('#FFFFFF', 0.20) : rgba(c, 0.8);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect ? ctx.roundRect(lx, ly, tw + padX * 2, bh, 4) : ctx.rect(lx, ly, tw + padX * 2, bh);
        ctx.fill(); if (showBorder) ctx.stroke();
        ctx.fillStyle = d.textColor || '#FAFAFA';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(tag, x1, ly + bh / 2 + 0.5);
        ctx.restore();
      }
      break;
    }
    case 'crossMark': {
      if (x1 == null || y1 == null) break;
      const s = Math.max(9, Math.min(18, Number(d.size) || 11));
      ctx.save();
      ctx.lineCap = 'round';
      // Backing circle for crisp contrast over candles
      ctx.fillStyle = d.aiAdded ? rgba('#0C0C0E', 0.92) : rgba('#0B0E15', 0.85);
      ctx.strokeStyle = d.aiAdded ? rgba(c, 0.72) : rgba(c, 0.9);
      ctx.lineWidth = d.aiAdded ? 1.25 : 1.5;
      ctx.beginPath();
      ctx.arc(x1, y1, s + 4, 0, Math.PI * 2);
      ctx.fill(); if (showBorder) ctx.stroke();
      // Crisp X mark
      ctx.strokeStyle = c;
      ctx.lineWidth = d.aiAdded ? 2.1 : 2.6;
      ctx.beginPath();
      ctx.moveTo(x1 - s * 0.52, y1 - s * 0.52);
      ctx.lineTo(x1 + s * 0.52, y1 + s * 0.52);
      ctx.moveTo(x1 + s * 0.52, y1 - s * 0.52);
      ctx.lineTo(x1 - s * 0.52, y1 + s * 0.52);
      ctx.stroke();
      if (d.text) {
        const tag = d.aiAdded ? `AI · ${String(d.text).toUpperCase()}` : d.text;
        ctx.font = d.aiAdded
          ? '600 9.5px "IBM Plex Mono", ui-monospace, monospace'
          : '600 11px "IBM Plex Sans", system-ui, sans-serif';
        const tw = ctx.measureText(tag).width;
        const padX = d.aiAdded ? 7 : 6;
        const lx = x1 - tw / 2 - padX;
        const ly = y1 + s + 9;
        ctx.fillStyle = d.aiAdded ? rgba('#0C0C0E', 0.92) : rgba('#0B0E15', 0.9);
        ctx.strokeStyle = d.aiAdded ? rgba('#FFFFFF', 0.20) : rgba(c, 0.78);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect ? ctx.roundRect(lx, ly, tw + padX * 2, 18, 4) : ctx.rect(lx, ly, tw + padX * 2, 18);
        ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#FAFAFA';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(tag, x1, ly + 9.5);
      }
      ctx.restore();
      break;
    }
    case 'ellipse': {
      if (x1 == null || y1 == null || x2 == null || y2 == null) break;
      const rx = Math.abs(x2 - x1) || 10;
      const ry = Math.abs(y2 - y1) || 10;
      ctx.fillStyle = rgba(fillCol, 0.14);
      ctx.beginPath();
      ctx.ellipse(x1, y1, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill(); if (showBorder) ctx.stroke();
      break;
    }
    case 'triangle': {
      if (x1 == null || y1 == null || x2 == null || y2 == null) break;
      const tx = x3 ?? (x1 + x2) / 2;
      const ty = y3 ?? Math.min(y1, y2) - 40;
      ctx.fillStyle = rgba(fillCol, 0.14);
      ctx.beginPath();
      ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.lineTo(tx, ty);
      ctx.closePath(); ctx.fill(); if (showBorder) ctx.stroke();
      break;
    }
    case 'polyline':
    case 'polygon':
    case 'path':
    case 'brush':
    case 'highlighter':
    case 'curve':
    case 'arc': {
      const pts = d.points || (d.p1 && d.p2 ? [d.p1, d.p2] : []);
      if (pts.length < 2) break;
      if (d.type === 'highlighter') {
        ctx.strokeStyle = rgba(c, 0.35);
        ctx.lineWidth = stroke.width * 5;
        ctx.lineCap = 'round';
      }
      ctx.beginPath();
      pts.forEach((p, idx) => {
        const px = xOf(p.time), py = yOf(p.price);
        if (px == null || py == null) return;
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      if (d.type === 'polygon') {
        ctx.closePath();
        ctx.fillStyle = rgba(fillCol, 0.14);
        ctx.fill();
        if (showBorder) ctx.stroke();
      } else {
        ctx.stroke();
      }
      break;
    }
    case 'arrowMarker': {
      if (x1 == null || y1 == null || x2 == null || y2 == null) break;
      line(x1, y1, x2, y2);
      const a = Math.atan2(y2 - y1, x2 - x1);
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - 12 * Math.cos(a - 0.45), y2 - 12 * Math.sin(a - 0.45));
      ctx.lineTo(x2 - 12 * Math.cos(a + 0.45), y2 - 12 * Math.sin(a + 0.45));
      ctx.closePath(); ctx.fill();
      break;
    }
    case 'priceRange': {
      if (x1 == null || y1 == null || x2 == null || y2 == null) break;
      const top = Math.min(y1, y2), bot = Math.max(y1, y2);
      const left = Math.min(x1, x2), w = Math.abs(x2 - x1) || 60;
      ctx.fillStyle = rgba(fillCol, 0.14);
      ctx.fillRect(left, top, w, bot - top);
      if (showBorder) ctx.strokeRect(left, top, w, bot - top);
      const dp = d.p2.price - d.p1.price;
      const pct = d.p1.price ? ((dp / d.p1.price) * 100).toFixed(2) : '0.00';
      ctx.fillStyle = d.textColor || c;
      ctx.font = '11px system-ui, sans-serif';
      ctx.fillText(`${dp >= 0 ? '+' : ''}${fixed(dp)} (${pct}%)`, left + 6, top + 16);
      break;
    }
    case 'dateRange': {
      if (x1 == null || x2 == null) break;
      const left = Math.min(x1, x2), w = Math.abs(x2 - x1) || 20;
      const top = Math.min(y1 ?? 40, y2 ?? 120), h = Math.max(40, Math.abs((y2 ?? 120) - (y1 ?? 40)));
      ctx.fillStyle = rgba(fillCol, 0.14);
      ctx.fillRect(left, top, w, h);
      if (showBorder) ctx.strokeRect(left, top, w, h);
      const dt = Math.round(Math.abs(d.p2.time - d.p1.time) / 3600);
      ctx.fillStyle = d.textColor || c;
      ctx.font = '11px system-ui, sans-serif';
      ctx.fillText(`${dt}h`, left + 6, top + 16);
      break;
    }
    case 'datePriceRange': {
      if (x1 == null || y1 == null || x2 == null || y2 == null) break;
      const left = Math.min(x1, x2), top = Math.min(y1, y2);
      const w = Math.abs(x2 - x1), h = Math.abs(y2 - y1);
      ctx.fillStyle = rgba(fillCol, 0.14);
      ctx.fillRect(left, top, w, h);
      if (showBorder) ctx.strokeRect(left, top, w, h);
      const dp = d.p2.price - d.p1.price;
      ctx.fillStyle = d.textColor || c;
      ctx.font = '11px system-ui, sans-serif';
      ctx.fillText(`${dp >= 0 ? '+' : ''}${fixed(dp)}`, left + 6, top + 16);
      break;
    }

    // --- Text & Notes ---
    case 'note':
    case 'anchoredNote':
    case 'stickyNote':
    case 'callout':
    case 'comment':
    case 'label':
    case 'priceLabel':
    case 'anchoredText':
    case 'emojiMarker': {
      if (x1 == null || y1 == null) break;
      const s = Math.max(8, Math.min(64, Math.round(Number(d.size) || 13)));
      const txt = d.text || (d.type === 'priceLabel' ? fixed(d.p1.price) : d.type === 'emojiMarker' ? '★' : d.type.toUpperCase());
      ctx.font = `${s}px system-ui, sans-serif`;
      const tw = ctx.measureText(txt).width + 14;
      const th = s + 10;
      d._w = tw;
      d._h = th;
      if (d.type !== 'anchoredText' && d.type !== 'emojiMarker') {
        ctx.setLineDash([]);
        ctx.lineWidth = 1;
        ctx.fillStyle = rgba(d.fillColor || (d.type === 'stickyNote' ? '#FFEB3B' : (theme.bg || '#1e222d')), 0.9);
        ctx.fillRect(x1, y1 - th, tw, th);
        if (showBorder) ctx.strokeRect(x1, y1 - th, tw, th);
      }
      ctx.fillStyle = d.textColor || (d.type === 'stickyNote' ? '#111' : c);
      ctx.fillText(txt, x1 + 7, y1 - 6);
      break;
    }

    // --- Gann & Patterns & Elliott ---
    case 'gannBox':
    case 'gannSquare':
    case 'gannSquareFixed':
    case 'gannSquare9':
    case 'gannWheel': {
      if (x1 == null || y1 == null || x2 == null || y2 == null) break;
      const left = Math.min(x1, x2), top = Math.min(y1, y2);
      const w = Math.abs(x2 - x1), h = Math.abs(y2 - y1);
      if (d.fillColor) { ctx.fillStyle = rgba(d.fillColor, 0.1); ctx.fillRect(left, top, w, h); }
      if (showBorder) ctx.strokeRect(left, top, w, h);
      for (const r of [0.25, 0.5, 0.75]) {
        line(left + w * r, top, left + w * r, top + h);
        line(left, top + h * r, left + w, top + h * r);
      }
      line(left, top, left + w, top + h);
      line(left, top + h, left + w, top);
      break;
    }
    case 'gannFan': {
      if (x1 == null || y1 == null || x2 == null || y2 == null) break;
      const dx = x2 - x1, dy = y2 - y1;
      for (const m of [0.125, 0.25, 0.5, 1, 2, 4, 8]) {
        line(x1, y1, x1 + dx * 2, y1 + dy * m * 2);
      }
      break;
    }
    case 'xabcd':
    case 'abcd':
    case 'headShoulders':
    case 'elliottImpulse':
    case 'elliottCorrection':
    case 'elliottTriangle':
    case 'elliottDouble':
    case 'elliottTriple': {
      const pts = d.points || (d.p1 && d.p2 ? [d.p1, d.p2] : []);
      if (pts.length < 2) break;
      const labels = d.type === 'xabcd' ? ['X', 'A', 'B', 'C', 'D']
        : d.type === 'abcd' ? ['A', 'B', 'C', 'D']
        : d.type === 'elliottImpulse' ? ['0', '1', '2', '3', '4', '5']
        : d.type === 'elliottCorrection' ? ['0', 'A', 'B', 'C']
        : ['0', '1', '2', '3', '4', '5'];
      ctx.beginPath();
      pts.forEach((p, idx) => {
        const px = xOf(p.time), py = yOf(p.price);
        if (px == null || py == null) return;
        if (idx === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        ctx.font = 'bold 11px system-ui, sans-serif';
        ctx.fillText(labels[idx] || String(idx), px + 4, py - 6);
      });
      ctx.stroke();
      break;
    }
    case 'cyclicLines':
    case 'timeCycles': {
      if (x1 == null || x2 == null) break;
      const step = Math.max(10, Math.abs(x2 - x1));
      for (let x = x1; x <= size.width; x += step) {
        if (d.type === 'cyclicLines') line(x, 0, x, size.height);
        else {
          ctx.beginPath();
          ctx.arc(x + step / 2, y1 ?? size.height / 2, step / 2, Math.PI, 0);
          ctx.stroke();
        }
      }
      break;
    }

    // --- Advanced Chart Annotations (real bar data) ---
    case 'vwap': {
      if (!bars.length) break;
      let pv = 0, v = 0;
      ctx.beginPath();
      let started = false;
      for (const b of bars) {
        const w = b.volume > 0 ? b.volume : 1;
        pv += ((b.high + b.low + b.close) / 3) * w;
        v += w;
        const bx = xOf(b.time), by = yOf(pv / v);
        if (bx == null || by == null) continue;
        if (!started) { ctx.moveTo(bx, by); started = true; } else ctx.lineTo(bx, by);
      }
      ctx.stroke();
      break;
    }
    case 'sessionHL':
    case 'prevDayHL':
    case 'prevWeekHL':
    case 'prevMonthHL':
    case 'ohlcLevels': {
      if (!bars.length) break;
      const lookback = d.type === 'prevMonthHL' ? 30 : d.type === 'prevWeekHL' ? 7 : 1;
      const slice = bars.slice(-Math.min(bars.length, lookback * 24));
      let hi = -Infinity, lo = Infinity;
      for (const b of slice) { if (b.high > hi) hi = b.high; if (b.low < lo) lo = b.low; }
      const yHi = yOf(hi), yLo = yOf(lo);
      if (yHi != null) { line(0, yHi, size.width, yHi); ctx.fillText(`H ${fixed(hi)}`, 8, yHi - 4); }
      if (yLo != null) { line(0, yLo, size.width, yLo); ctx.fillText(`L ${fixed(lo)}`, 8, yLo + 12); }
      break;
    }
    case 'srZone':
    case 'sdZone':
    case 'orderBlock':
    case 'fvgZone':
    case 'liquidityZone': {
      if (x1 == null || y1 == null || x2 == null || y2 == null) break;
      const top = Math.min(y1, y2), bot = Math.max(y1, y2);
      const left = d.extendLeft ? 0 : Math.min(x1, x2);
      const right = d.extendRight === false ? Math.max(x1, x2) : size.width;
      const w = Math.max(0, right - left);
      if (d.aiAdded) {
        ctx.save();
        ctx.fillStyle = rgba(fillCol, 0.08);
        ctx.fillRect(left, top, w, bot - top);
        if (showBorder) {
          ctx.strokeStyle = rgba(c, 0.45);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(left, top); ctx.lineTo(right, top);
          ctx.moveTo(left, bot); ctx.lineTo(right, bot);
          ctx.stroke();
        }
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = rgba(c, 0.25);
        ctx.lineWidth = 1;
        line(left, (top + bot) / 2, right, (top + bot) / 2);
        ctx.setLineDash([]);
        const tag = `AI · ${String(d.text || d.label || 'ZONE').toUpperCase()}`;
        ctx.font = '600 9.5px "IBM Plex Mono", ui-monospace, monospace';
        const tw = ctx.measureText(tag).width;
        const bx = left + 8;
        const by = top + 6;
        ctx.fillStyle = rgba('#0C0C0E', 0.90);
        ctx.strokeStyle = rgba('#FFFFFF', 0.16);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect ? ctx.roundRect(bx, by, tw + 12, 17, 4) : ctx.rect(bx, by, tw + 12, 17);
        ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#FAFAFA';
        ctx.textBaseline = 'middle';
        ctx.fillText(tag, bx + 6, by + 9);
        ctx.restore();
      } else {
        ctx.fillStyle = rgba(fillCol, 0.16);
        ctx.fillRect(left, top, w, bot - top);
        if (showBorder) ctx.strokeRect(left, top, w, bot - top);
        if (d.midline) {
          ctx.save(); ctx.setLineDash([4, 4]); ctx.strokeStyle = d.midColor || c; ctx.lineWidth = 1;
          line(left, (top + bot) / 2, right, (top + bot) / 2); ctx.restore();
        }
        ctx.fillStyle = d.textColor || c;
        ctx.font = '600 10.5px "IBM Plex Sans", system-ui, sans-serif';
        ctx.fillText(d.text || d.label || d.type.toUpperCase(), left + 7, top + 13);
      }
      break;
    }
    case 'forecast':
    case 'forecastRange':
    case 'barsPattern':
    case 'ghostFeed':
    case 'riskReward': {
      if (x1 == null || y1 == null || x2 == null || y2 == null) break;
      const left = Math.min(x1, x2), top = Math.min(y1, y2);
      const w = Math.abs(x2 - x1) || 60, h = Math.abs(y2 - y1) || 40;
      ctx.fillStyle = rgba(fillCol, 0.12);
      ctx.fillRect(left, top, w, h);
      if (showBorder) ctx.strokeRect(left, top, w, h);
      line(x1, y1, x2, y2);
      break;
    }
    case 'priceMeasure':
    case 'timeMeasure': {
      if (x1 == null || y1 == null || x2 == null || y2 == null) break;
      line(x1, y1, x2, y2);
      ctx.font = '11px system-ui, sans-serif';
      const txt = d.type === 'priceMeasure'
        ? `${fixed(d.p2.price - d.p1.price)}`
        : `${Math.round(Math.abs(d.p2.time - d.p1.time) / 3600)}h`;
      ctx.fillText(txt, (x1 + x2) / 2 + 4, (y1 + y2) / 2 - 4);
      break;
    }
  }
  ctx.restore();
}
