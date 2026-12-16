// Integration check with the real chart DOM and Canvas2D. Requires Chromium on PATH.
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const root = new URL('../public/', import.meta.url);
const harness = `
import { ChartView } from '/js/chart-view.js';
import { TOOLS } from '/js/drawings.js';
import { captureVisibleUtcRange } from '/js/chart-time-range.js';
import { getChartSettings } from '/js/chart-settings.js';
try {
  const view = new ChartView(document.querySelector('#host'), { indicators: [], compares: [] });
  const bars = Array.from({ length: 200 }, (_, i) => ({ time: 1700000000 + i * 3600, open: 100 + Math.sin(i), high: 103, low: 97, close: 101, volume: 100 }));
  view.bars = bars;
  view.main.setData(bars);
  view.drawings.setContext('browser-gesture-check', 3600);
  view.drawings.setBars(bars);
  view.chart.timeScale().setVisibleLogicalRange({ from: 50, to: 150 });
  const frame = () => new Promise(requestAnimationFrame);
  await frame(); await frame();
  let id = 0;
  const results = [];
  const check = (value, message) => { if (!value) throw new Error(message); };
  const event = (type, pointerId, x, y, pointerType = 'touch') => {
    const r = view.chart.root.getBoundingClientRect();
    view.chart.panes()[0].getHTMLElement().dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId, pointerType, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: r.left + x, clientY: r.top + y }));
  };
  const tap = (x, y, pointerType = 'touch') => { id++; event('pointerdown', id, x, y, pointerType); event('pointerup', id, x, y, pointerType); };
  const moveCursor = (x, y) => {
    const start = { ...view.chart.crosshair.point };
    id++; event('pointerdown', id, 100, 200);
    event('pointermove', id, 100 + x - start.x, 200 + y - start.y);
    event('pointerup', id, 100 + x - start.x, 200 + y - start.y);
    check(Math.abs(view.chart.crosshair.point.x - x) < 1 && Math.abs(view.chart.crosshair.point.y - y) < 1, 'relative cursor jumped');
  };
  for (const pointerType of ['mouse', 'touch']) for (const [tool, spec] of Object.entries(TOOLS)) {
    if (!spec.points) continue;
    view.drawings.items = []; view.drawings.select(null);
    view.setTool(tool);
    check(view.chart.crosshairActive && view.chart.crosshair.point, tool + ': cursor missing on selection');
    for (let i = 0; i < spec.points; i++) {
      const x = 120 + 70 * i, y = 110 + 45 * i;
      if (pointerType === 'touch') moveCursor(x, y);
      tap(x, y, pointerType);
      if (i === 0 && spec.points > 1) check(!!view.drawings.pending, tool + ': first anchor missing');
    }
    check(view.drawings.items.length === 1 && view.drawings.tool === 'cursor', tool + ': placement failed');
    check(!view.chart.crosshairActive && view.chart.pointers.size === 0, tool + ': stale gesture after completion');
    view.drawings.items = []; view.drawings.select(null);
    const before = view.chart.timeScale().getVisibleLogicalRange();
    id++; event('pointerdown', id, 500, 300, pointerType); event('pointermove', id, 550, 300, pointerType); event('pointerup', id, 550, 300, pointerType);
    check(view.chart.timeScale().getVisibleLogicalRange().from < before.from, tool + ': pan stuck after drawing');
    results.push(pointerType + ':' + tool);
    view.chart.motion = null;
    view.chart.timeScale().setVisibleLogicalRange({ from: 50, to: 150 });
  }
  view.setTool('trend');
  moveCursor(220, 160); tap(600, 300);
  check(Math.abs(view.chart.timeScale().timeToCoordinate(view.drawings.pending.p1.time) - 220) < 5, 'first anchor followed finger instead of cursor');
  moveCursor(340, 200);
  const draws = [], ctx = new Proxy({}, { get: (_, prop) => (...args) => { draws.push([prop, ...args]); return prop === 'measureText' ? { width: 20 } : undefined; } });
  view.drawings._draw({ useMediaCoordinateSpace: (fn) => fn({ context: ctx, mediaSize: { width: 800, height: 420 } }) });
  check(draws.some((x) => x[0] === 'setLineDash' && String(x[1]) === '2,4') && draws.some((x) => x[0] === 'lineTo' && x[1] === 800), 'first anchor horizontal dotted guide missing');
  tap(600, 300);
  view.setPaperLines([{ id: 'sl', kind: 'sl', price: 99, color: '#EC5246', title: 'SL', style: 'solid' }, { id: 'tp', kind: 'tp', price: 103, color: '#34B886', title: 'TP' }]);
  check([...view.paperLines.values()].every((x) => x.line.options().lineStyle === 1 && x.line.options().lineWidth === 1 && x.line.options().title === ''), 'trade lines must be thin and dotted without duplicate captions');
  check(getChartSettings().scalesAndLines.keepTimeRange === true, 'timeframe window preservation must be on by default');

  // Switching 15m -> 1h keeps the same UTC window (and works across the exchange-time offset).
  const t0 = bars[0].time;
  const quarter = Array.from({ length: 900 }, (_, i) => ({ time: t0 + i * 900, open: 100, high: 101, low: 99, close: 100, volume: 1 }));
  view.bars = quarter; view.state.tf = '15m'; view.meta = { ...view.meta, tzOffset: 19800 };
  view.main.setData(quarter); view.drawings.setBars(quarter); view.drawings.setContext('browser-gesture-check', 900);
  view.chart.timeScale().setVisibleLogicalRange({ from: 700, to: 850 });
  const utc15 = captureVisibleUtcRange(view.chart.timeScale(), (t) => view.utcAt(t));
  view.bars = bars; view.state.tf = '1h'; view.meta = { ...view.meta, tzOffset: 0 };
  view.main.setData(bars); view.drawings.setBars(bars); view.drawings.setContext('browser-gesture-check', 3600);
  view._pendingVisibleUtc = utc15;
  check(view.restoreTimeframeRange(), 'timeframe window restore failed');
  const utc1h = captureVisibleUtcRange(view.chart.timeScale(), (t) => view.utcAt(t));
  check(Math.abs(utc1h.from - utc15.from) <= 1 && Math.abs(utc1h.to - utc15.to) <= 1, 'timeframe switch changed the visible UTC window');

  // A narrow window on a slow timeframe grows to at least 20 candles, keeping its right edge.
  const weekly = Array.from({ length: 60 }, (_, i) => ({ time: t0 + i * 604800, open: 100, high: 101, low: 99, close: 100, volume: 1 }));
  view.bars = weekly; view.state.tf = '1W'; view.meta = { ...view.meta, tzOffset: 0 };
  view.main.setData(weekly); view.drawings.setBars(weekly); view.drawings.setContext('browser-gesture-check', 604800);
  view._pendingVisibleUtc = { from: t0 + 630000, to: t0 + 765000 };
  check(view.restoreTimeframeRange(), 'narrow timeframe window restore failed');
  const weeklyRange = view.chart.timeScale().getVisibleLogicalRange();
  check(weeklyRange.to - weeklyRange.from >= 20 - 1e-6, 'narrow timeframe window must show at least 20 candles');
  check(Math.abs(weeklyRange.to - 765000 / 604800) < 1e-6, 'expanding a narrow window must keep its right edge');

  // A restored window that starts before the loaded bars asks for the missing older history after the load.
  view.bars = bars; view.state.tf = '1h'; view.meta = { ...view.meta, tzOffset: 0 };
  view.main.setData(bars); view.drawings.setBars(bars); view.drawings.setContext('browser-gesture-check', 3600);
  view._pendingVisibleUtc = { from: t0 - 3 * 3600, to: t0 + 30 * 3600 };
  check(view.restoreTimeframeRange(), 'window before loaded history restore failed');
  check(view._fillRestoredWindow === true, 'restored window without loaded history must request older candles');
  document.querySelector('#result').textContent = JSON.stringify({ passed: results.length, relativeDrawing: true, anchorGuide: true, tradeLines: true, timeRange: true, minBars: true, olderLoad: true });
  view.destroy();
} catch (error) { document.querySelector('#result').textContent = JSON.stringify({ error: error.stack }); }
`;

const server = http.createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname === '/check.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(harness); return; }
    if (pathname === '/') {
      res.setHeader('Content-Type', 'text/html');
      res.end('<!doctype html><link rel="stylesheet" href="/css/style.css"><style>#host,.cell{position:relative;width:900px;height:450px}</style><div id="ind-settings" hidden></div><div id="host"></div><pre id="result">pending</pre><script type="module" src="/check.js"></script>');
      return;
    }
    const url = new URL('.' + pathname, root);
    if (!url.href.startsWith(root.href)) { res.writeHead(403); res.end(); return; }
    const file = await readFile(url);
    res.setHeader('Content-Type', pathname.endsWith('.js') ? 'text/javascript' : pathname.endsWith('.css') ? 'text/css' : 'application/octet-stream');
    res.end(file);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const profile = await mkdtemp(path.join(tmpdir(), 'tradereplay-chart-check-'));
try {
  const child = spawn(process.env.CHROMIUM || 'chromium-browser', ['--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check', '--user-data-dir=' + profile, '--dump-dom', '--virtual-time-budget=15000', 'http://127.0.0.1:' + server.address().port]);
  let output = '', errors = '';
  child.stdout.on('data', (data) => output += data);
  child.stderr.on('data', (data) => errors += data);
  const timeout = setTimeout(() => child.kill(), 45000);
  let code;
  try { code = await new Promise((resolve, reject) => { child.on('exit', resolve); child.on('error', reject); }); }
  finally { clearTimeout(timeout); }
  assert.equal(code, 0, errors.slice(-3000));
  const match = output.match(/<pre id="result">([^<]+)<\/pre>/);
  assert.ok(match, output.slice(-3000));
  const result = JSON.parse(match[1].replaceAll('&quot;', '"').replaceAll('&gt;', '>').replaceAll('&lt;', '<').replaceAll('&amp;', '&'));
  console.log(JSON.stringify(result, null, 2));
  assert.ok(result.passed > 0 && !result.error, result.error || 'Browser check did not complete');
  console.log('VERDICT: PASS');
} finally { server.closeAllConnections(); server.close(); await rm(profile, { recursive: true, force: true }); }
