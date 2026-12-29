// Offline functional audit. Run as a separate process: node docs/audit/checks.mjs [checkout]
// Uses synthetic test fixtures, in-memory storage, and mocked market feeds. No app server required.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const root = resolve(process.argv[2] || fileURLToPath(new URL('../../', import.meta.url)));
const load = (name) => import(pathToFileURL(resolve(root, name)).href);
const js = (name) => load(`public/js/${name}.js`);
const text = (name) => readFileSync(resolve(root, name), 'utf8');
const results = [];
const check = (id, description, expected, actual) => {
  const passed = isDeepStrictEqual(expected, actual);
  results.push({ id, description, passed, expected, actual });
};
const caught = (fn) => {
  try { fn(); return null; } catch (e) { return `${e.name}: ${e.message}`; }
};
const noop = () => {};
const tick = () => new Promise((resolve) => setImmediate(resolve));
const storage = new Map();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k), key: (i) => [...storage.keys()][i] ?? null,
  get length() { return storage.size; },
} });
globalThis.window = new EventTarget();
globalThis.fetch = async () => { throw new Error('Network disabled in audit'); };
globalThis.WebSocket = class { close() {} };
const { ChartView } = await js('chart-view');
const { TradingPanel } = await js('trading');
const { BacktestDashboard } = await js('dashboard');
const { PaperAccount } = await js('paper');
const { runBacktest } = await js('backtest');
const { computeMetrics } = await js('metrics');
const { filterAnalyticsTrades } = await js('dash-filters');
const { buildPortfolioAnalytics, evaluatePropChallenge } = await load('lib/trading-engine.mjs');
const { OrderFlowController } = await js('orderflow-ui');
const { OrderFlowFeed } = await js('orderflow-feed');
const { buildCausalReplayState, fetchCausalBinanceHistory } = await js('orderflow-replay');
const { createFeed, tfById } = await js('datafeed');
const { setLang } = await js('i18n');
const { restoreWorkspace } = await js('workspace-snapshot');
const { dataMode } = await js('env');
const { TradeReplayDB } = await load('lib/db.mjs');
const { AlertManager } = await js('alerts');
const { NewsPanel } = await js('news');
const { Screener } = await js('screener');
const { OptionsPanel } = await js('options');
const { importWorkspaceSnapshot } = await js('backend-sync');
const { OrderFlowLayer } = await js('orderflow-layer');
const start = Date.UTC(2024, 0, 1) / 1000;
const symbol = 'BINANCE:BTCUSDT'; // Resolver key only. All values below are fabricated test inputs.
const bars = Array.from({ length: 40 }, (_, i) => ({
  time: start + i * 60, open: 100, high: 103, low: 98, close: 101, volume: 1000,
}));
function chart(n, config = { liquidity: true }, sym = symbol) {
  const view = Object.assign(Object.create(ChartView.prototype), {
    state: { symbol: sym, tf: '1m', orderflow: config }, meta: { tzOffset: 0 }, feed: {},
    bars: bars.slice(0, n), replay: { idx: n - 1, all: bars, clock: start + n * 60, step: 60 },
    hooks: {}, markDirty: noop, pauseReplay: noop, setStatus: noop, _scrollReplayIntoView: noop,
    // Canvas layout is covered separately by the real browser harness.
    renderAll: noop,
  });
  view.orderflow = new OrderFlowController(view);
  view.orderflow.syncContext();
  return view;
}

// Test that a prefix stays unchanged after advancing, and independently test the fixed cutoff.
const shock = { ...bars[20], high: 130, close: 125, volume: 50000 };
const early = buildCausalReplayState(bars.slice(0, 20));
const later = buildCausalReplayState([...bars.slice(0, 20), shock]);
const fixed = buildCausalReplayState([...bars.slice(0, 20), shock], { cutoffUtcSec: bars[19].time });
check('C01', 'Same cutoff blocks a later shock', true, isDeepStrictEqual(early.columns, fixed.columns));
check('H01', 'Earlier depth columns unchanged after new bar (count changed)', 0,
  early.columns.filter((col, i) => !isDeepStrictEqual(col, later.columns[i])).length);
const v = chart(10);
v.replayBack();
check('H02', 'Step back: last heatmap index equals last closed candle index', v.replay.idx,
  v.orderflow.replayState?.columns.at(-1)?.barIdx);
const toggled = chart(10);
toggled.orderflow.toggleQuick();
toggled.orderflow.toggleQuick();
check('H03', 'Quick off/on at same replay clock restores depth', true, !!toggled.orderflow.replayState?.latestBook);
const advance = chart(10);
advance.replayAdvance(3 * 60);
advance.orderflow.onReplayStep(); // same callback as the subsequent animation-frame flush
check('H04', 'Three-bar step: heatmap catches up to candle index', advance.replay.idx,
  advance.orderflow.replayState?.columns.at(-1)?.barIdx);
const sameClose = chart(10);
const oldDelta = sameClose.orderflow.replayState.barDelta.get(bars[9].time).delta;
sameClose.bars[9] = { ...bars[9], volume: 5000, high: 110 };
sameClose.orderflow.onReplayStep();
check('H05', 'Volume and high change at flat close: delta recomputed', true,
  oldDelta !== sameClose.orderflow.replayState.barDelta.get(bars[9].time).delta);

// Emulate the exchange returning one closed minute at each time and OI as of the requested cutoff.
const json = (value) => ({ ok: true, json: async () => value });
const klines = bars.map((bar) => [bar.time * 1000, 100, 103, 98, 101, 10, bar.time * 1000 + 59999, 0, 0, 9]);
let historyRequests = 0;
globalThis.fetch = async (url) => {
  const u = new URL(url);
  const end = Number(u.searchParams.get('endTime'));
  if (u.pathname.endsWith('/klines')) { historyRequests++; return json(klines); }
  if (u.pathname.endsWith('/openInterestHist')) return json([{ timestamp: end, sumOpenInterestValue: 777777 }]);
  throw new Error('Unmodelled market request');
};
const fresh = await fetchCausalBinanceHistory('BTCUSDT', 60, (start + 365) * 1000);
check('C02', 'Fresh exchange response excludes an incomplete minute', false, fresh.barDelta.has(start + 360));
const twoMin = await fetchCausalBinanceHistory('BTCUSDT', 120, (start + 600) * 1000);
check('H06', 'Two-minute candle sums the two one-minute deltas', 16, twoMin.barDelta.get(start)?.delta);
const history = chart(10, { delta: true, liquidation: true });
await tick();
const ctrl = history.orderflow;
check('C03', 'The fixture delivered exchange data to the controller', true, ctrl.replayState.usesRealOi);
check('H07', 'Last fully closed minute receives historical delta', true,
  ctrl.replayState.barDelta.get(bars[9].time)?.isReal);
check('H17', 'All displayed deltas are real when the entire strip is marked real', false,
  ctrl.replayState.usesRealDelta && [...ctrl.replayState.barDelta.values()].some((d) => !d.isReal));
const reqBefore = historyRequests;
history.bars = bars.slice(0, 7);
history.bars[6] = { ...bars[6], close: 100, volume: 20, high: 100, low: 99 };
history.replay.idx = 5;
history.replay.clock = start + 365;
ctrl.onReplayStep();
await tick();
check('H08', 'Rewind: incomplete minute must not use full delta fetched later', false,
  ctrl.replayState.barDelta.get(start + 360)?.isReal);
check('H09', 'Rewind: newer open interest cannot be reused without a new request', false,
  ctrl.replayState.usesRealOi && ctrl.replayState.oiUsd === 777777 && historyRequests === reqBefore);
history.state.symbol = 'FORMULA:AAA/BBB';
ctrl.onReplayStep();
await tick();
check('H10', 'Structural-only symbol clears old instrument exchange flags', [false, false],
  [ctrl.replayState.usesRealDelta, ctrl.replayState.usesRealOi]);
const shifted = chart(12);
shifted.meta.tzOffset = 19800;
shifted.bars = shifted.bars.map((b) => ({ ...b, time: b.time + 19800 }));
shifted.orderflow.onReplayStep();
check('H11', 'Shifted chart lacking utcTime keeps all 12 completed candles', 12, shifted.orderflow.replayState.audit.bars.length);

// Venue integration with a deterministic REST snapshot and socket messages, without network traffic.
const feed = new OrderFlowFeed(noop);
feed.active = true;
feed.tfSec = 60;
globalThis.fetch = async () => json({ bids: [['99', '1']], asks: [['101', '1']], lastUpdateId: 10 });
try {
  await feed.startBinance(feed.gen, 'BTCUSDT', true);
  const socket = feed.wsList[0];
  const message = (stream, data) => socket.onmessage({ data: JSON.stringify({ stream, data }) });
  message('btcusdt@depth', { U: 50, u: 51, pu: 49, b: [['98', '12']], a: [] });
  check('H12', 'Disconnected depth sequence should not be silently accepted as current', false,
    feed.books.binance.bids.has(98) && feed.books.binance.lastUpdateId === 51 && feed.books.binance.ok);
  check('H13', 'Binance close schedules recovery without throwing', null, caught(() => socket.onclose()));
  feed.setVenueEnabled('binance', false);
  message('btcusdt@aggTrade', { p: '100', q: '10', m: false, T: start * 1000 });
  check('H14', 'Excluded venue makes no new contribution to CVD', 0, feed.sessionCvd);
  feed.setVenueEnabled('binance', true);
  feed.recordTrade(start * 1000, 100, 15, true, 'BN');
  feed.clearHistory();
  check('H15', 'Reset buffer clears candle delta alongside CVD and prints', 0, feed.barDelta.size);
} finally { feed.stop(); }
let booksCalls = 0;
globalThis.fetch = async (url) => {
  if (String(url).includes('api/health')) return json({ app: 'tradereplay', features: [] });
  if (String(url).includes('oanda/books')) booksCalls++;
  return json({});
};
check('C04', 'The mocked environment is in server mode', 'server', await dataMode());
const fx = new OrderFlowFeed(noop);
fx.target.oandaInst = 'GBP_JPY';
await fx.pollOandaBook(fx.gen);
check('H16', 'OANDA book fetch issued in server mode', 1, booksCalls);
globalThis.fetch = async () => { throw new Error('Network disabled in audit'); };
const layer = new OrderFlowLayer({ main: { coordinateToPrice: () => 99 }, meta: {} }, {}, () => ({}));
const latest = { bids: [{ p: 99, usd: 1111 }], asks: [], step: 1 };
const columns = [{ barIdx: 20, bids: new Map([[99, 2000]]), asks: new Map() }];
function tooltipAt(logical) {
  const labels = [];
  layer.chart = { crosshair: { point: { x: 30, y: 40 }, paneIndex: 0, logical } };
  const ctx = new Proxy({ fillText: label => labels.push(label) }, { get: (o, k) => o[k] ?? noop });
  layer._drawCrosshairTooltip(ctx, { height: 300 }, 400, columns, latest, true);
  return labels.find((s) => s.startsWith('Vol:')) ?? '';
}
check('C11', 'Replay tooltip resolves an available historical column', true, tooltipAt(20).includes('BID'));
check('H18', 'Hover before the first retained column shows no later bid', false, tooltipAt(0).includes('BID'));

// Account, session and analytics contracts. Only local in-memory objects are involved.
const acct = new PaperAccount({ balance: 1000, commission: 1 });
const snap = acct.toJSON();
acct.placeOrder({ symbol, side: 'buy', qty: 1 }, { price: 100, time: start });
const restored = new PaperAccount(snap.settings, snap);
check('T01', 'Rejection rollback restores a flat account', 0, Object.keys(restored.positions).length);
acct.closePosition(symbol, { price: 100, time: start + 10 });
check('C05', 'Both commissions are included in closed cash P&L', -2, acct.trades[0].pnl);
check('T02', 'Net P&L percent agrees with net cash over entry value', -2, acct.trades[0].pnlPct);
const slipped = new PaperAccount({ slippage: 1 });
const accepted = slipped.placeOrder({ symbol, side: 'buy', qty: 1, tp: 100.5 }, { price: 100, time: start });
check('T03', 'A new long cannot silently open above its own target', false,
  accepted.ok && slipped.positions[symbol]?.avg > slipped.positions[symbol]?.tp);
const panel = Object.create(TradingPanel.prototype);
check('T04', 'Unattached replay has a different sync scope from live paper', false,
  panel.scopeFor({ replay: {}, session: null }) === panel.scopeFor({ replay: null }));
const closed = { symbol, side: 'long', qty: 1, entry: 100, exit: 105, entryTime: start, exitTime: start + 60, pnl: 5 };
const dash = Object.create(BacktestDashboard.prototype);
const session = { id: 's1', balance: 1000, trades: [] };
for (const id of ['t1', 't2', 't1']) dash._mergeTradeIntoSession(session, { ...closed, id });
check('T05', 'Two distinct same-price partial closes plus one retransmit count as two', 2, session.trades.length);
const db = {
  listSessions: () => [{ id: 's1', balance: 1000, trades: [{ ...closed, id: 't1' }, { ...closed, id: 't2' }] }],
  listPaperAccounts: () => ({}), listJournal: () => [], listExecutions: () => [],
};
check('T06', 'Server analytics preserves both distinct partial closes', 10, buildPortfolioAnalytics(db, 'fixture').metrics.netPnl);
Object.assign(dash, { sessions: [session], activeSessionId: session.id, el: { hidden: true } });
const count = session.trades.length;
dash.recordTrade({ ...closed, id: 'unscoped', exitTime: start + 120 }, { sessionId: null });
check('T07', 'Unscoped close leaves an idle historical session unchanged', count, session.trades.length);
const many = new PaperAccount({ balance: 1000 });
for (let i = 0; i < 501; i++) {
  many.placeOrder({ symbol, side: 'buy', qty: 1 }, { price: 100, time: start + 2 * i });
  many.closePosition(symbol, { price: 101, time: start + 2 * i + 1 });
}
const reloaded = new PaperAccount({}, many.toJSON());
check('T08', 'Reloaded paper stats reconcile to cash after 501 wins', reloaded.realized, reloaded.stats().net);
const challenge = { mode: 'prop', balance: 1000, targetPct: 20, maxDrawdownPct: 10 };
const curve = computeMetrics([{ pnl: 100 }, { pnl: -120 }], { startBalance: 1000 });
const badge = curve.maxDdPct >= challenge.maxDrawdownPct ? 'breached' : 'active';
check('T09', 'Prop server agrees with dashboard after 1000 → 1100 → 980', badge,
  evaluatePropChallenge({ equity: curve.balance, trades: [{ pnl: 100 }, { pnl: -120 }] }, challenge).status);
const report = runBacktest([bars[0], { ...bars[1], low: 90 }], {
  entries: [{ id: 'a', dir: 'long', qty: 1, when: [true, false] }], closes: [], exits: [{ stopPrice: 95 }],
});
check('C06', 'A 100 entry stopping out at 95 loses five units', -5, report.trades[0]?.pnl);
check('T10', 'Stop fill itself contributes to the trade adverse excursion', 5, report.trades[0]?.drawdown);
const costs = runBacktest([bars[0]], {
  entries: [{ id: 'a', dir: 'long', qty: 1, when: true }], closes: [], exits: [],
}, { fillOn: 'close', commission: 1, initialCapital: 1000 });
check('T11', 'First-bar entry commission counts toward max drawdown', 1.01, Number(costs.summary.maxDrawdown.toFixed(2)));
const m = computeMetrics(acct.trades, { startBalance: 1000 });
check('A01', 'No initial stop: MAE sample count and mean ideal R remain unknown', [0, null], [m.maeCount, m.idealAvgRR]);
check('A02', 'A one-loss history has a current losing run', { type: 'loss', length: 1 }, m.currentStreak);
check('A03', 'Unknown P&L is not a closed breakeven trade', 0, computeMetrics([{ pnl: null }]).trades.length);
const sameIds = computeMetrics([{ ...closed, sessionId: 's1', id: 't2', pnl: 100 },
  { ...closed, sessionId: 's2', id: 't2', pnl: -50, exitTime: start + 120 }], { startBalance: 1000 });
check('A04', 'Session-local IDs do not overwrite unrelated win percentages', 10, sameIds.bestWinPct);
const midnight = { ...closed, entryTime: start + 3600, exitTime: start + 3700 };
const sessions = [{ id: 's', trades: [midnight], balance: 1000 }];
const match = (filters) => filterAnalyticsTrades(sessions, 's', filters).trades.length;
check('C07', 'The New York calendar puts this close on Dec 31', ['2023-12-31'],
  Object.keys(computeMetrics([midnight], { timezone: 'America/New_York' }).calendar));
check('A05', 'New York date filter matches the calendar day', 1,
  match({ timezone: 'America/New_York', dateFrom: '2023-12-31', dateTo: '2023-12-31' }));
check('A06', 'An overnight 22:00–02:00 window includes 01:00 UTC', 1, match({ timeFrom: '22:00', timeTo: '02:00' }));
check('A07', 'Thresholded symbol and overall profit factors agree for one symbol', true, (() => {
  const r = computeMetrics([{ ...closed, pnl: 5 }, { ...closed, pnl: -1 }], { breakevenThreshold: 2 });
  return r.profitFactor === r.bySymbol[0].profitFactor;
})());
dash.slScenarios = [50];
const stopMove = computeMetrics([{ ...closed, risk: 10, maeR: 0.5, mfeR: 1 }]);
check('A08', 'A tighter stop touched exactly at 0.5R closes the simulated trade', -10,
  dash._computeSlSimulation(stopMove).rows[0].profit);
const missing = computeMetrics([{ ...closed, risk: 10, maeR: null, mfeR: null }]);
check('A09', 'Simulation excludes a trade with no recorded excursion', 0,
  dash._computeSlSimulation(missing).count);
check('U01', 'Changing language does not throw', null, caught(() => setLang('en')));
const yahoo = createFeed('YAHOO:TEST', tfById('1h'));
yahoo.night = true;
yahoo.sessionOpen = 9.5 * 3600;
check('U02', 'Overnight stock price bucketing does not throw', null, caught(() => yahoo.bucketOf(start, start - 3600)));
const kv = new Map([['tradereplay.a', 'old'], ['tradereplay.b', 'old']]);
const failing = { get length() { return kv.size; }, key: (i) => [...kv.keys()][i], getItem: (k) => kv.get(k),
  setItem(k, value) { if (k.endsWith('.b')) throw new Error('Quota exceeded'); kv.set(k, value); }, removeItem: (k) => kv.delete(k) };
caught(() => restoreWorkspace(failing, { version: 1, updatedAt: 10, entries: { 'tradereplay.a': 'new', 'tradereplay.b': 'new' } }));
check('S01', 'Failed workspace restore leaves both old values intact', ['old', 'old'], [...kv.values()]);

// Real SQLite in RAM. No files, existing users or sign-in flows are involved.
const sqlite = new TradeReplayDB();
try {
  const uid = 'offline-audit';
  sqlite.createUser({ id: uid, username: uid, displayName: 'Fixture', passwordHash: 'unused' });
  const current = { id: 's', name: 'current', updatedAt: 20, balance: 1000, cursor: { clock: 300 }, trades: [closed] };
  const stale = { ...current, updatedAt: 10, name: 'stale', cursor: { clock: 120 }, trades: [] };
  sqlite.syncSnapshot(uid, { sessions: [current], paper: { 'replay:s': { trades: [closed] } } });
  sqlite.syncSnapshot(uid, { sessions: [stale] });
  const merged = sqlite.getSession(uid, 's');
  check('C08', 'Existing trade survives an outdated snapshot of the same session', 1, merged.trades.length);
  check('S02', 'Older session sync preserves the newer cursor and metadata', ['current', 300, 20],
    [merged.name, merged.cursor.clock, merged.updatedAt]);
  sqlite.syncSnapshot(uid, { sessions: [] });
  check('S03', 'Deleting the session removes its replay P&L from aggregate analytics', 0,
    buildPortfolioAnalytics(sqlite, uid).metrics.netPnl);
  const records = (n) => Array.from({ length: n }, (_, i) => ({ id: `x${i}`, name: `item ${i}` }));
  sqlite.syncSnapshot(uid, { sessions: records(501), strategies: records(501), journal: records(2001) });
  const boot = sqlite.getBootstrap(uid);
  check('S04', 'Accepted bulk sync round-trips every row or must reject the write', [501, 501, 2001],
    [boot.sessions.length, boot.strategies.length, boot.journal.length]);
} finally { sqlite.close(); }
localStorage.setItem('tradereplay.sessions', JSON.stringify([{ id: 's', name: 'recent', updatedAt: 20 }]));
const counts = await importWorkspaceSnapshot({ sessions: [{ id: 's', name: 'earlier', updatedAt: 10 }] });
check('C09', 'Older imported session does not overwrite the new session name', 'recent',
  JSON.parse(localStorage.getItem('tradereplay.sessions'))[0].name);
check('S05', 'Skipped stale import reports zero changes', 0, counts.sessions);

// Replay delayed responses in reverse order. The controls use identical symbols and fresh requests.
const deferred = [];
globalThis.fetch = () => new Promise((done) => deferred.push(done));
const screen = Object.assign(Object.create(Screener.prototype), {
  state: { market: 'us' }, el: { hidden: true }, render: noop,
});
const first = screen.load();
screen.state.market = 'GB';
const middle = screen.load();
screen.state.market = 'us';
const last = screen.load();
for (const i of [2, 1, 0]) { deferred[i](json({ updated: i, rows: [] })); await [first, middle, last][i]; }
check('U03', 'Screener US → GB → US keeps newest response', 2, screen.data?.updated);
const news = Object.assign(Object.create(NewsPanel.prototype), {
  state: {}, el: { hidden: false }, body: { querySelector: () => ({}) }, render: noop, renderCalendar: noop,
});
check('U04', 'Open News panel can apply event preferences', null, caught(() => news.applyEventPrefs()));
const alerts = Object.assign(Object.create(AlertManager.prototype), {
  items: [{ id: 'a', symbol, price: 90, condition: 'up', active: false },
    { id: 'b', symbol, price: 101, condition: 'up', active: true }], last: new Map(), save: noop,
});
alerts.check(symbol, 100);
alerts.rearm('a');
alerts.check(symbol, 102);
check('U05', 'Rearming one alert preserves another alert’s crossing', false, alerts.items[1].active);
globalThis.document = { hidden: false };
const opts = Object.assign(Object.create(OptionsPanel.prototype), {
  el: { hidden: true }, gen: 0, symbol: 'YAHOO:TEST', render: noop, showError: noop,
});
const previous = opts.load();
const newest = opts.load();
deferred[4](json({ updated: 2, rows: [] })); await newest;
deferred[3](json({ updated: 1, rows: [] })); await previous;
check('C10', 'Options ignores an older response arriving last', 2, opts.data?.updated);
delete globalThis.document;
globalThis.fetch = async () => { throw new Error('Network disabled in audit'); };

if (existsSync(resolve(root, 'public/js/ai-observer.js'))) {
  const { AtlasObserver } = await js('ai-observer');
  const ctx = { view: 'dashboard', mode: 'backtest', recentTrades: [], openPositions: [{ symbol, side: 'long', entry: 100, sl: null }] };
  const observer = new AtlasObserver({ getContext: () => ctx });
  observer.checkAlerts = noop;
  observer.sample();
  check('L01', 'First sample of a restored position is a baseline, not a new entry', 0, observer.stats.noSlEntries);
  for (let i = 1; i <= 9; i++) {
    ctx.recentTrades = [...ctx.recentTrades, { ...closed, id: `t${i}`, pnl: i }].slice(-8);
    observer.sample();
  }
  check('L02', 'Observer tracks nine individual closes in an eight-row rolling context', 9,
    observer.events.filter((e) => e.type === 'trade_closed').length);
  const { AiCoachView } = await js('ai-coach-view');
  const coach = new AiCoachView({ dashboard: { sessions: [{ id: 'replay1', trades: [
    { ...closed, id: 'replay1:t1', rawId: 't1' },
  ] }] } });
  localStorage.setItem('tradereplay.replayPaper_replay1', JSON.stringify({ trades: [{ ...closed, id: 't1' }] }));
  check('L03', 'AI Coach counts the same saved replay close only once', 1, coach._collectTrades().length);
  coach.dashboard = { mt5: { deals: [{ ...closed, ticket: '100' }] } };
  check('L04', 'AI Coach includes a normalized MT5 deal with pnl and exitTime', 1, coach._collectTrades().length);
  // Keep this independent of T03: invalid slipped orders should not create positions.
  const openAccount = new PaperAccount();
  openAccount.placeOrder({ symbol, side: 'buy', qty: 1 }, { price: 100, time: start });
  coach.dashboard = { paper: openAccount };
  check('L05', 'AI Coach keeps the symbol when enumerating positions keyed by instrument', [symbol],
    coach._collectOpenPositions({}).map((p) => p.symbol));
}
const failed = results.filter((row) => !row.passed).length;
console.log(JSON.stringify({ version: JSON.parse(text('package.json')).version, node: process.version,
  total: results.length, passed: results.length - failed, failed, results }, null, 2));
if (failed) process.exitCode = 1;
