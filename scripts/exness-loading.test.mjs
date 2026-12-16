import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { basePlan, tfById } from '../public/js/timeframes.js';
import { toExnessSymbol, exnessSymbolMeta } from '../public/js/exness-instruments.js';

const source = readFileSync(new URL('../public/js/datafeed.js', import.meta.url), 'utf8');
const feedSource = source.slice(source.indexOf('class ExnessFeed {'), source.indexOf('\n/**', source.indexOf('class ExnessFeed {')));

function setup(mode = 'server', response = null) {
  const calls = [];
  const bars = [{ time: 1704067200, open: 2000, high: 2002, low: 1999, close: 2001, volume: 12 }];
  const ExnessFeed = runInNewContext(`${feedSource}\nExnessFeed;`, {
    basePlan, toExnessSymbol, exnessSymbolMeta, AbortController, URLSearchParams, setTimeout, clearTimeout,
    localOffset: () => 19800,
    dataMode: async () => mode,
    historyReady: async () => true,
    apiUrl: (path) => `http://localhost/${path}`,
    getJson: async (url) => { calls.push(url); return response?.(url) ?? { bars, more: true }; },
    prefetchHistory: () => assert.fail('Exness startup must not download three months in the background'),
    exnessStaticInitial: async () => { calls.push('static-initial'); return bars; },
    exnessStaticWindow: async (...args) => { calls.push(args); return { bars, more: true }; },
  });
  return { feed: new ExnessFeed('XAUUSD', tfById('15m')), calls, bars };
}

test('fresh dated Exness session loads its UTC window directly and reuses it for replay setup', async () => {
  const { feed, calls, bars } = setup();
  const from = 1704067200;
  const initial = await feed.loadInitial({ from });
  assert.equal(calls.length, 2, 'short mocked pages are followed until the requested page is full or exhausted');
  const url = new URL(calls[0]);
  assert.equal(url.pathname, '/api/exness/older');
  assert.equal(url.searchParams.get('from'), String(from));
  assert.equal(url.searchParams.get('forward'), '1');
  assert.equal(url.searchParams.get('count'), '64', 'dated sessions should request a bounded candle page');
  assert.equal(initial.bars[0].time, bars[0].time + 19800);
  assert.equal(initial.meta.tzOffset, 19800);
  assert.equal(initial.windowMore, true);
  assert.equal(feed.initialContext, 0, 'Exness should show the requested date without first fetching 500 context candles');
  await feed.loadWindow(from + 19800);
  assert.equal(calls.length, 2, 'replay initialization should reuse the same window');
  await feed.loadWindow(from + 19800 + 60);
  assert.equal(calls.length, 4, 'advancing replay must load a new window');
  assert.equal(new URL(calls[2]).searchParams.get('count'), '64');
});

test('older Exness requests use a bounded page size', async () => {
  const { feed, calls } = setup();
  await feed.loadOlder(1704067200 + 19800);
  const request = new URL(calls[0]);
  assert.equal(request.pathname, '/api/exness/older');
  assert.equal(request.searchParams.get('count'), '64');
});

test('large Exness replay windows page through server limits and combine in time order', async () => {
  const requests = [];
  const { feed } = setup('server', (url) => {
    const q = new URL(url).searchParams;
    const from = Number(q.get('from'));
    const count = Number(q.get('count'));
    requests.push({ from, count });
    const bars = Array.from({ length: count }, (_, i) => ({ time: from + i * 900, open: 1, high: 2, low: 0, close: 1, volume: 1 }));
    return { bars, more: true };
  });
  const result = await feed.loadWindow(1704067200 + 19800, 1000);
  assert.equal(result.bars.length, 1000);
  assert.deepEqual(requests.map((r) => r.count), [512, 488]);
  assert.equal(requests[0].from, 1704067200);
  assert.equal(requests[1].from, 1704067200 + 512 * 900);
  assert.ok(result.bars.every((bar, i, bars) => i === 0 || bar.time > bars[i - 1].time));
});

test('live Exness chart uses chart endpoint without automatic monthly prefetch', async () => {
  const { feed, calls } = setup();
  await feed.loadInitial();
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0]).pathname, '/api/exness/chart');
});

test('static dated sessions also skip current data and preserve UTC and pagination', async () => {
  const { feed, calls } = setup('static');
  const from = 1704067200;
  const initial = await feed.loadInitial({ from });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][2], from);
  assert.equal(initial.windowMore, true);
  await feed.loadWindow(from + 19800);
  assert.equal(calls.length, 1);
});

test('manual download approval and empty weekend windows fall back to chart data', async () => {
  const { feed, calls } = setup('server', (url) => new URL(url).pathname.endsWith('/older')
    ? { bars: [], more: true, ask: { bytes: 80e6 } } : null);
  const initial = await feed.loadInitial({ from: 1704067200 });
  assert.equal(initial.bars.length, 1, 'keep a chart available while the session asks to download history');
  assert.equal(feed.pendingAsk.bytes, 80e6);
  assert.equal(calls.length, 2);

  const weekend = setup('server', (url) => new URL(url).pathname.endsWith('/older')
    ? { bars: [], more: false, done: true } : null);
  const fallback = await weekend.feed.loadInitial({ from: 1704067200 });
  assert.equal(fallback.bars.length, 1, 'empty weekend dated window must fall back instead of showing No data');
  assert.equal(weekend.calls.length, 2);
});

const chartSource = readFileSync(new URL('../public/js/chart-view.js', import.meta.url), 'utf8');
const loadStart = chartSource.indexOf('  async load() {');
const loadMethod = chartSource.slice(loadStart, chartSource.indexOf('\n  /**', loadStart));
const utcStart = chartSource.indexOf('export function utcSeconds(');
const utcFunction = chartSource.slice(utcStart, chartSource.indexOf('\n}', utcStart) + 2).replace('export ', '');

async function initialRequest(session, replay = null, initialContext = 500) {
  let view, options;
  const feed = {
    initialContext,
    close() {},
    async loadInitial(opts) {
      options = opts;
      view.loadGen++; // Stop after observing the request, before rendering the chart.
      throw new Error('request captured');
    },
  };
  const Harness = runInNewContext(`${utcFunction}\nclass Harness { ${loadMethod} }\nHarness;`, {
    createFeed: () => feed,
    settings: { view: null },
  });
  const noop = () => {};
  view = Object.assign(new Harness(), {
    loadGen: 0, tf: tfById('15m'), state: { symbol: 'EXNESS:XAUUSD' }, hooks: {}, replay,
    _cacheReplayData: noop, pauseReplay: noop, closeReplayMicro: noop, q: () => ({}),
    showError: noop, setStatus: noop, updateTitle: noop, _replayCacheKey: noop, _cachedReplayData: noop,
  });
  const loading = view.load();
  view.session = session; // Dashboard binds the session after changing the symbol/timeframe.
  await loading;
  return options;
}

test('chart startup sees a session bound in the same turn and skips the latest-data detour', async () => {
  const options = await initialRequest({ startDate: '2024-01-02' });
  assert.equal(options.from, Date.parse('2024-01-02T00:00:00Z') / 1000 - 500 * 900);
});

test('resuming a long session requests context at its cursor rather than its original start', async () => {
  const clock = Date.parse('2024-06-05T12:00:00Z') / 1000;
  const session = { startDate: '2024-01-02', endDate: '2024-12-31', cursor: { clock } };
  assert.equal((await initialRequest(session)).from, clock - 500 * 900);
  assert.equal((await initialRequest(session, { clock: clock + 3600 })).from, clock + 3600 - 500 * 900);
});

test('Exness replay first page skips the default 500-candle context detour', async () => {
  const start = Date.parse('2024-01-02T00:00:00Z') / 1000;
  assert.equal((await initialRequest({ startDate: '2024-01-02' }, null, 0)).from, start);
});

const microStart = chartSource.indexOf('  async loadReplayMicro(r, from) {');
const microMethod = chartSource.slice(microStart, chartSource.indexOf('\n  topUpReplayMicro(', microStart));

test('loadReplayMicro requests enough sub-bars for higher timeframes and avoids un-dated loadInitial', async () => {
  const calls = [];
  const microFeed = {
    async loadWindow(from, count) {
      calls.push({ kind: 'window', from, count });
      return { bars: [], more: false };
    },
    async loadInitial() {
      assert.fail('must not call loadInitial when loadWindow is available');
    },
    close() {},
  };
  const MicroHarness = runInNewContext(`class MicroHarness { ${microMethod} }\nMicroHarness;`, {
    createFeed: () => microFeed,
    historyReady: async () => true,
    mergeReplayBars: (a, b) => a.concat(b),
  });
  const view = Object.assign(new MicroHarness(), {
    tf: tfById('4h'), state: { symbol: 'EXNESS:XAUUSD' }, meta: { tzOffset: 0 },
    feed: {}, replay: null,
    microTimeframe: () => tfById('1m'),
    updateReplayMicro() {},
  });
  view.replay = { step: 60, clock: 1704081600 };
  await view.loadReplayMicro(view.replay, 1704067200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].count, 242, '4h replay with 1m micro needs at least 240+ sub-bars');
});

import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { History } from '../lib/history.mjs';
import { handleExness } from '../lib/exness.mjs';

test('Node Exness server loads past-month pages without waiting for full archive and survives weekends', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tr-exness-node-'));
  const history = new History({ dir, now: () => Date.UTC(2026, 11, 13, 12, 0, 0) / 1000 });
  await history.ready;

  // Test handleExness routing with mocked Exness archive via global fetch override.
  const csv = [
    '"Exness","Symbol","Timestamp","Bid","Ask"',
    '"exness","XAUUSD","2026-12-11 21:58:00.000Z",2650.0,2650.4',
    '"exness","XAUUSD","2026-12-11 21:59:00.000Z",2650.5,2650.9',
  ].join('\n') + '\n';
  const payload = deflateRawSync(Buffer.from(csv));
  const zip = Buffer.concat([Buffer.alloc(30), payload]);
  zip.writeUInt32LE(0x04034b50, 0);
  zip.writeUInt16LE(8, 8);
  let archiveFetches = 0;

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.endsWith('/XAUUSD/2026/12/')) {
      return new Response(JSON.stringify([{ name: '11', type: 'directory' }]), { status: 200 });
    }
    if (s.endsWith('/XAUUSD/2026/12/11/Exness_XAUUSD_2026_12_11.zip')) {
      archiveFetches++;
      return new Response(zip, { status: 200 });
    }
    return new Response('[]', { status: 404 });
  };

  try {
    let status = 0, body = null;
    const sendJson = (_res, st, data) => { status = st; body = data; };
    // Sunday Dec 13 chart load must fall back to Friday Dec 11 instead of returning empty bars.
    await handleExness(new URL('http://localhost/api/exness/chart?symbol=EXNESS:XAUUSD&tf=1m'), {}, {}, { history, sendJson });
    assert.equal(status, 200);
    assert.equal(body.bars.length, 2);
    assert.equal(body.bars[0].close, 2650.2);

    // Older across weekend gap (Monday Dec 14 before -> Friday Dec 11) must find Friday bars.
    await handleExness(new URL(`http://localhost/api/exness/older?symbol=EXNESS:XAUUSD&tf=1m&before=${Date.UTC(2026, 11, 14, 0, 0, 0) / 1000}`), {}, {}, { history, sendJson });
    assert.equal(status, 200);
    assert.equal(body.bars.length, 2);

    // Completed daily archives in the ongoing month survive a process restart too.
    const restarted = new History({ dir, now: () => Date.UTC(2026, 11, 13, 12, 0, 0) / 1000 });
    await restarted.ready;
    await handleExness(new URL(`http://localhost/api/exness/older?symbol=EXNESS:XAUUSD&tf=1m&before=${Date.UTC(2026, 11, 14, 0, 0, 0) / 1000}`), {}, {}, { history: restarted, sendJson });
    assert.equal(status, 200);
    assert.equal(body.bars.length, 2);
    assert.equal(archiveFetches, 1, 'the completed old day should be served from persistent history');
  } finally {
    globalThis.fetch = origFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});
