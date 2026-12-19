// Looping animated cinema scenes for the Login and Sign Up pages.
// Uses pure HTML5 Canvas so it runs silky-smooth at 60fps offline, adapts to
// mobile/desktop, respects prefers-reduced-motion, and cleans up on unmount.

function rand(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

export function mountAuthVideo(canvas, mode = 'login') {
  if (!canvas) return { setMode() {}, togglePlay() { return false; }, destroy() {} };
  const ctx = canvas.getContext('2d');
  if (!ctx) return { setMode() {}, togglePlay() { return false; }, destroy() {} };

  let currentMode = mode === 'signup' ? 'signup' : 'login';
  const prefersReduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  let playing = !prefersReduced;
  let rafId = null;
  let width = 1;
  let height = 1;
  let t = 0;
  let lastTs = 0;
  let destroyed = false;

  // Deterministic candlestick series for Login scene
  const rngLogin = rand(133742);
  const candles = [];
  let px = 100;
  for (let i = 0; i < 64; i++) {
    const drift = Math.sin(i * 0.24) * 1.6 + (rngLogin() - 0.46) * 4.4;
    const open = px;
    const close = open + drift;
    const high = Math.max(open, close) + rngLogin() * 2.2 + 0.4;
    const low = Math.min(open, close) - rngLogin() * 2.2 - 0.4;
    candles.push({ open, close, high, low, vol: 0.25 + rngLogin() * 0.75 });
    px = close;
  }

  // Deterministic particles for both scenes
  const rngP = rand(990077);
  const particles = Array.from({ length: 34 }, () => ({
    x: rngP(),
    y: rngP(),
    r: 1 + rngP() * 2.2,
    vy: 0.015 + rngP() * 0.035,
    vx: (rngP() - 0.5) * 0.01,
    alpha: 0.2 + rngP() * 0.55,
    hue: rngP() > 0.45 ? 'blue' : 'emerald',
  }));

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = Math.max(1, Math.round(rect.width));
    height = Math.max(1, Math.round(rect.height));
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function drawGrid(accentColor, alpha = 0.06) {
    const step = 42;
    ctx.save();
    ctx.strokeStyle = `rgba(255,255,255,${alpha})`;
    ctx.lineWidth = 1;
    const offset = (t * 14) % step;
    for (let x = -offset; x < width + step; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let y = step; y < height; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    // Subtle scanning beam
    const beamX = ((t * 90) % (width + 260)) - 130;
    const beam = ctx.createLinearGradient(beamX - 110, 0, beamX + 110, 0);
    beam.addColorStop(0, 'rgba(37,99,235,0)');
    beam.addColorStop(0.5, accentColor);
    beam.addColorStop(1, 'rgba(37,99,235,0)');
    ctx.fillStyle = beam;
    ctx.fillRect(beamX - 110, 0, 220, height);
    ctx.restore();
  }

  function drawLoginScene() {
    // Deep OLED obsidian backdrop with electric blue & emerald aurora
    const bg = ctx.createLinearGradient(0, 0, width, height);
    bg.addColorStop(0, '#04060B');
    bg.addColorStop(0.5, '#070B14');
    bg.addColorStop(1, '#020305');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const orb1 = ctx.createRadialGradient(
      width * (0.28 + Math.sin(t * 0.45) * 0.08),
      height * (0.28 + Math.cos(t * 0.38) * 0.07),
      10,
      width * 0.3,
      height * 0.3,
      Math.max(width, height) * 0.62,
    );
    orb1.addColorStop(0, 'rgba(37, 99, 235, 0.34)');
    orb1.addColorStop(1, 'rgba(37, 99, 235, 0)');
    ctx.fillStyle = orb1;
    ctx.fillRect(0, 0, width, height);

    const orb2 = ctx.createRadialGradient(
      width * (0.78 + Math.cos(t * 0.5) * 0.07),
      height * (0.72 + Math.sin(t * 0.4) * 0.06),
      10,
      width * 0.78,
      height * 0.72,
      Math.max(width, height) * 0.52,
    );
    orb2.addColorStop(0, 'rgba(16, 185, 129, 0.2)');
    orb2.addColorStop(1, 'rgba(16, 185, 129, 0)');
    ctx.fillStyle = orb2;
    ctx.fillRect(0, 0, width, height);

    drawGrid('rgba(59, 130, 246, 0.08)', 0.045);

    // Animated gliding candlesticks
    const padX = 24;
    const chartTop = height * 0.24;
    const chartBot = height * 0.78;
    const chartH = chartBot - chartTop;
    const slotW = Math.max(11, Math.min(20, (width - padX * 2) / 26));
    const visible = Math.floor((width - padX * 2) / slotW) + 2;
    const scroll = t * 1.45;
    const baseIdx = Math.floor(scroll);
    const frac = scroll - baseIdx;

    let minP = Infinity;
    let maxP = -Infinity;
    for (let i = 0; i < visible; i++) {
      const c = candles[(baseIdx + i) % candles.length];
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
    }
    const span = Math.max(1, maxP - minP);
    const toY = (v) => chartBot - ((v - minP) / span) * chartH;

    // Moving average ribbon
    ctx.save();
    ctx.beginPath();
    let maSum = 0;
    const maPts = [];
    for (let i = 0; i < visible; i++) {
      const c = candles[(baseIdx + i) % candles.length];
      maSum = i === 0 ? c.close : maSum * 0.74 + c.close * 0.26;
      const x = padX + (i - frac) * slotW + slotW * 0.5;
      maPts.push([x, toY(maSum)]);
      if (i === 0) ctx.moveTo(x, toY(maSum));
      else ctx.lineTo(x, toY(maSum));
    }
    ctx.strokeStyle = 'rgba(96, 165, 250, 0.85)';
    ctx.lineWidth = 2;
    ctx.shadowColor = 'rgba(37, 99, 235, 0.65)';
    ctx.shadowBlur = 12;
    ctx.stroke();
    ctx.restore();

    // Volume bars + Candlesticks
    for (let i = 0; i < visible; i++) {
      const c = candles[(baseIdx + i) % candles.length];
      const x = padX + (i - frac) * slotW + slotW * 0.5;
      const bull = c.close >= c.open;
      const edgeFade = Math.min(1, Math.min(x / 60, (width - x) / 60));
      if (edgeFade <= 0.02) continue;

      const color = bull ? `rgba(16, 185, 129, ${0.88 * edgeFade})` : `rgba(239, 68, 68, ${0.82 * edgeFade})`;
      const volH = c.vol * (height * 0.1);
      ctx.fillStyle = bull ? `rgba(16, 185, 129, ${0.14 * edgeFade})` : `rgba(239, 68, 68, ${0.13 * edgeFade})`;
      ctx.fillRect(x - slotW * 0.3, height - volH - 12, slotW * 0.6, volH);

      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x, toY(c.high));
      ctx.lineTo(x, toY(c.low));
      ctx.stroke();

      const y1 = toY(Math.max(c.open, c.close));
      const y2 = toY(Math.min(c.open, c.close));
      ctx.fillStyle = color;
      drawRoundedRect(ctx, x - slotW * 0.28, y1, slotW * 0.56, Math.max(2.5, y2 - y1), 2);
      ctx.fill();
    }

    // Floating holographic vault ring in center-top
    const cx = width * 0.5;
    const cy = height * 0.44;
    const r = Math.min(width, height) * 0.2;
    ctx.save();
    ctx.translate(cx, cy);

    // Outer dashed rotating ring
    ctx.save();
    ctx.rotate(t * 0.42);
    ctx.strokeStyle = 'rgba(96, 165, 250, 0.45)';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([8, 10]);
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.18, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Inner counter-rotating ring
    ctx.save();
    ctx.rotate(-t * 0.68);
    ctx.strokeStyle = 'rgba(16, 185, 129, 0.5)';
    ctx.lineWidth = 2;
    ctx.setLineDash([28, 14, 6, 14]);
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.9, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Soft glass disc behind lock emblem
    const disc = ctx.createRadialGradient(0, 0, 2, 0, 0, r * 0.72);
    disc.addColorStop(0, 'rgba(15, 17, 21, 0.92)');
    disc.addColorStop(1, 'rgba(15, 17, 21, 0.52)');
    ctx.fillStyle = disc;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.72, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Pulsing lock icon
    const s = Math.max(0.7, r / 68);
    ctx.scale(s, s);
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(0, -8, 11, Math.PI, 0, false);
    ctx.stroke();
    ctx.fillStyle = 'rgba(37, 99, 235, 0.92)';
    drawRoundedRect(ctx, -16, -6, 32, 24, 6);
    ctx.fill();
    ctx.strokeStyle = 'rgba(191, 219, 254, 0.95)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(0, 4, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(-1.4, 6, 2.8, 6);
    ctx.restore();

    // Pulse dot on moving average tip
    const lastPt = maPts[Math.max(0, maPts.length - 4)];
    if (lastPt) {
      const pulse = 5 + Math.sin(t * 5) * 3;
      ctx.fillStyle = 'rgba(59, 130, 246, 0.35)';
      ctx.beginPath();
      ctx.arc(lastPt[0], lastPt[1], pulse + 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#60A5FA';
      ctx.beginPath();
      ctx.arc(lastPt[0], lastPt[1], 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawSignupScene() {
    // Crisp emerald-cyan aurora ascending equity backdrop for account creation
    const bg = ctx.createLinearGradient(0, height, width, 0);
    bg.addColorStop(0, '#020406');
    bg.addColorStop(0.55, '#07111A');
    bg.addColorStop(1, '#050C14');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const glow1 = ctx.createRadialGradient(
      width * (0.72 + Math.sin(t * 0.42) * 0.08),
      height * (0.28 + Math.cos(t * 0.36) * 0.07),
      10,
      width * 0.72,
      height * 0.28,
      Math.max(width, height) * 0.65,
    );
    glow1.addColorStop(0, 'rgba(16, 185, 129, 0.32)');
    glow1.addColorStop(1, 'rgba(16, 185, 129, 0)');
    ctx.fillStyle = glow1;
    ctx.fillRect(0, 0, width, height);

    const glow2 = ctx.createRadialGradient(
      width * (0.22 + Math.cos(t * 0.4) * 0.06),
      height * (0.72 + Math.sin(t * 0.5) * 0.05),
      10,
      width * 0.22,
      height * 0.72,
      Math.max(width, height) * 0.55,
    );
    glow2.addColorStop(0, 'rgba(37, 99, 235, 0.34)');
    glow2.addColorStop(1, 'rgba(37, 99, 235, 0)');
    ctx.fillStyle = glow2;
    ctx.fillRect(0, 0, width, height);

    drawGrid('rgba(16, 185, 129, 0.09)', 0.045);

    // Rising constellation particles
    for (const p of particles) {
      const py = ((p.y - t * p.vy) % 1 + 1) % 1;
      const pxPos = (p.x + Math.sin(t * 0.6 + p.y * 12) * 0.025 + 1) % 1;
      ctx.fillStyle = p.hue === 'emerald'
        ? `rgba(52, 211, 153, ${p.alpha})`
        : `rgba(96, 165, 250, ${p.alpha})`;
      ctx.beginPath();
      ctx.arc(pxPos * width, py * height, p.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Animated self-drawing multi-layer ascending equity curves
    const curves = [
      { stroke: 'rgba(37, 99, 235, 0.55)', fillTop: 'rgba(37, 99, 235, 0.16)', amp: 0.06, phase: 0.4, speed: 0.7, lift: 0.18 },
      { stroke: 'rgba(16, 185, 129, 0.95)', fillTop: 'rgba(16, 185, 129, 0.24)', amp: 0.055, phase: 0, speed: 0.95, lift: 0.06 },
    ];
    const progress = 0.5 + 0.5 * Math.sin(t * 0.55 - 0.8);
    const drawFrac = 0.55 + progress * 0.45;
    const steps = 48;

    for (const c of curves) {
      const pts = [];
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        if (u > drawFrac) break;
        const x = width * (0.04 + u * 0.92);
        const trend = height * (0.78 + c.lift * 0.35 - u * 0.48);
        const wave = Math.sin(u * 9 + t * c.speed + c.phase) * (height * c.amp) * (0.5 + u * 0.5);
        const micro = Math.cos(u * 18 - t * 1.4) * (height * 0.015);
        pts.push([x, trend + wave + micro]);
      }
      if (pts.length < 2) continue;

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      const fillGrad = ctx.createLinearGradient(0, height * 0.22, 0, height * 0.9);
      fillGrad.addColorStop(0, c.fillTop);
      fillGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.lineTo(pts[pts.length - 1][0], height);
      ctx.lineTo(pts[0][0], height);
      ctx.closePath();
      ctx.fillStyle = fillGrad;
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.strokeStyle = c.stroke;
      ctx.lineWidth = c.lift < 0.1 ? 2.6 : 1.8;
      ctx.shadowColor = c.stroke;
      ctx.shadowBlur = 14;
      ctx.stroke();

      const tip = pts[pts.length - 1];
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(tip[0], tip[1], 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Floating sleek feature milestone pills inside the video canvas
    const chips = [
      { label: '+12.4% Equity', rx: 0.14, ry: 0.30, phase: 0.0, dot: '#10B981' },
      { label: 'Sessions Synced', rx: 0.56, ry: 0.22, phase: 1.8, dot: '#3B82F6' },
      { label: 'Trade Journal', rx: 0.62, ry: 0.62, phase: 3.1, dot: '#10B981' },
    ];
    if (height >= 150) {
      ctx.save();
      ctx.font = '600 11px system-ui, -apple-system, sans-serif';
      for (const ch of chips) {
        const cx = width * ch.rx;
        const cy = height * ch.ry + Math.sin(t * 1.15 + ch.phase) * 7;
        const tw = ctx.measureText(ch.label).width;
        const pw = tw + 30;
        const ph = 26;
        const safeX = Math.max(12, Math.min(width - pw - 12, cx));
        ctx.fillStyle = 'rgba(15, 17, 21, 0.84)';
        drawRoundedRect(ctx, safeX, cy, pw, ph, 13);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = ch.dot;
        ctx.beginPath();
        ctx.arc(safeX + 12, cy + ph / 2, 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#F3F4F6';
        ctx.fillText(ch.label, safeX + 21, cy + 17);
      }
      ctx.restore();
    }
  }

  function renderFrame() {
    if (destroyed) return;
    if (currentMode === 'signup') drawSignupScene();
    else drawLoginScene();
  }

  function loop(ts) {
    if (destroyed) return;
    if (!lastTs) lastTs = ts;
    const dt = Math.min(0.05, Math.max(0, (ts - lastTs) / 1000));
    lastTs = ts;
    if (playing) t += dt;
    renderFrame();
    if (playing) rafId = requestAnimationFrame(loop);
  }

  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    resize();
    renderFrame();
  }) : null;
  if (ro) ro.observe(canvas);
  resize();
  renderFrame();
  if (playing) rafId = requestAnimationFrame(loop);

  return {
    setMode(nextMode) {
      currentMode = nextMode === 'signup' ? 'signup' : 'login';
      renderFrame();
    },
    togglePlay() {
      playing = !playing;
      if (playing) {
        lastTs = 0;
        rafId = requestAnimationFrame(loop);
      } else if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      return playing;
    },
    destroy() {
      destroyed = true;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = null;
      if (ro) ro.disconnect();
    },
  };
}
