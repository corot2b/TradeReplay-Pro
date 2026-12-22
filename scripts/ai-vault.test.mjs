import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAIVault, isValidVaultEnvelope, maskApiKey } from '../lib/ai-vault.mjs';
import { createRateLimiter } from '../lib/auth.mjs';
import { buildLocalCheckIn, buildLocalGreeting, createAIService, extractWakeWordCommand, formatAppContext, parseCompanionActions } from '../lib/ai.mjs';

test('AIVault encrypts API key, chat history, and notes on disk with no plaintext leakage', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bf-aivault-'));
  try {
    const vault = createAIVault({ dataDir: dir });
    assert.equal(vault.exists(), false);
    const st = vault.setup({
      passcode: 'super-secret-99',
      apiKey: 'sk-or-v1-testsecret9876543210',
      model: 'openrouter/free',
      traderName: 'Sabir',
    });
    assert.equal(st.unlocked, true);
    assert.equal(st.hasKey, true);
    assert.equal(st.keyMask, 'sk-or-••••3210');
    assert.equal('apiKey' in st, false);

    vault.appendMessages([
      { role: 'user', content: 'Mera BTC support sahi hai kya?' },
      { role: 'assistant', content: 'Haan bhai, 46200 par 3 wick touches hain!' },
    ]);
    vault.addNote('Always wait for candle close at H4 support');

    // Read raw file directly from disk and verify nothing sensitive is readable.
    const raw = readFileSync(path.join(dir, 'ai-vault.enc'), 'utf8');
    assert.equal(raw.includes('testsecret9876543210'), false);
    assert.equal(raw.includes('Mera BTC support'), false);
    assert.equal(raw.includes('46200 par 3 wick'), false);
    assert.equal(raw.includes('candle close at H4'), false);
    const parsed = JSON.parse(raw);
    assert.equal(isValidVaultEnvelope(parsed), true);

    // Lock clears decrypted state immediately.
    const locked = vault.lock();
    assert.equal(locked.unlocked, false);
    assert.equal(locked.messageCount, 0);

    // Fresh instance: wrong passcode fails, right passcode restores everything.
    const v2 = createAIVault({ dataDir: dir });
    assert.throws(() => v2.unlock('wrong-pass'), /Incorrect vault passcode/);
    const unlocked = v2.unlock('super-secret-99');
    assert.equal(unlocked.status.traderName, 'Sabir');
    assert.equal(unlocked.status.language, 'en');
    assert.equal(unlocked.messages.length, 2);
    assert.equal(unlocked.notes.length, 1);
    assert.equal(unlocked.notes[0].text, 'Always wait for candle close at H4 support');

    // Export and import into another isolated directory.
    const exported = v2.exportEnvelope();
    const dir2 = mkdtempSync(path.join(os.tmpdir(), 'bf-aivault-imp-'));
    try {
      const v3 = createAIVault({ dataDir: dir2 });
      const imp = v3.importEnvelope(exported, 'super-secret-99');
      assert.equal(imp.messages.length, 2);
      assert.equal(imp.status.keyMask, maskApiKey('sk-or-v1-testsecret9876543210'));
    } finally {
      rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AIVault rejects tampered ciphertext', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bf-aivault-tamper-'));
  try {
    const vault = createAIVault({ dataDir: dir });
    vault.setup({ passcode: 'valid-passcode', apiKey: 'sk-or-v1-abcdef123456' });
    const env = vault.exportEnvelope();
    const ctBuf = Buffer.from(env.ct, 'base64');
    ctBuf[0] ^= 0xff;
    const tampered = { ...env, ct: ctBuf.toString('base64') };
    const v2 = createAIVault();
    assert.throws(() => v2.importEnvelope(tampered, 'valid-passcode'), /Incorrect passcode/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseCompanionActions extracts valid interactive directives and drops unsafe/invalid ones', () => {
  const raw = [
    'Support 46200 par strong lag raha hai.',
    '[[ACTION:{"type":"draw_hline","price":46200,"color":"#10B981","label":"Key Support"}]]',
    '[[ACTION:{"type":"set_timeframe","tf":"15m"}]]',
    '[[ACTION:{"type":"evil_exec","cmd":"rm -rf /"}]]',
    '[[ACTION:{"type":"draw_hline","price":-100}]]',
    '[[ACTION:{"type":"remember_note","note":"Respect H1 structure"}]]',
  ].join('\n');
  const out = parseCompanionActions(raw);
  assert.equal(out.text, 'Support 46200 par strong lag raha hai.');
  assert.equal(out.actions.length, 3);
  assert.equal(out.actions[0].type, 'draw_hline');
  assert.equal(out.actions[0].price, 46200);
  assert.equal(out.actions[1].type, 'set_timeframe');
  assert.equal(out.actions[1].tf, '15m');
  assert.equal(out.actions[2].type, 'remember_note');
});

test('formatAppContext and buildLocalGreeting summarize live chart state cleanly', () => {
  const ctx = {
    view: 'chart',
    chart: {
      symbol: 'BINANCE:BTCUSDT',
      tf: '1h',
      barCount: 80,
      lastBar: { open: 46300, high: 46600, low: 46180, close: 46520 },
      swingLows: [{ price: 46150, touches: 3 }],
      drawings: [{ type: 'hline', label: 'Support', price: 46200, wickTouches: 3, bodyBreaks: 0 }],
    },
  };
  const formatted = formatAppContext(ctx);
  assert.match(formatted, /BINANCE:BTCUSDT/);
  assert.match(formatted, /46200/);
  assert.match(formatted, /nearby wick touches: 3/);
  const greet = buildLocalGreeting({ traderName: 'Sabir', appContext: ctx });
  assert.match(greet, /Sabir/);
  assert.match(greet, /BTCUSDT/);
  assert.match(greet, /I'm Atlas/);
  const hiGreet = buildLocalGreeting({ traderName: 'Sabir', language: 'hinglish', appContext: ctx });
  assert.match(hiGreet, /Main Atlas hoon/);
});

test('parseCompanionActions supports full-app session, replay, trading, strategy, and journal actions', () => {
  const raw = [
    'Creating your $10,000 BTC replay session now.',
    '[[ACTION:{"type":"create_session","name":"BTC Oct Replay","symbol":"BINANCE:BTCUSDT","tf":"1h","balance":10000,"startDate":"2025-10-01","endDate":"today","launch":true}]]',
    '[[ACTION:{"type":"replay_control","command":"play","speed":3600}]]',
    '[[ACTION:{"type":"place_order","side":"sell","orderType":"market","qty":0.1,"sl":46650,"tp":45100}]]',
    '[[ACTION:{"type":"add_strategy","name":"Break & Retest","rules":"H1 structure shift"}]]',
    '[[ACTION:{"type":"add_journal_note","pair":"BTCUSDT","note":"Waited for rejection wick"}]]',
    '[[ACTION:{"type":"place_order","side":"sell","orderType":"limit","qty":0.1}]]',
    '[[ACTION:{"type":"draw_trendline","p1Price":45100,"p2Price":46500,"barsBack1":25,"barsBack2":1}]]',
    '[[ACTION:{"type":"remove_indicator","indicator":"rsi"}]]',
    '[[ACTION:{"type":"set_chart_mode","mode":"backtest"}]]',
  ].join('\n');
  const out = parseCompanionActions(raw);
  assert.equal(out.text, 'Creating your $10,000 BTC replay session now.');
  assert.equal(out.actions.length, 8);
  assert.equal(out.actions[0].type, 'create_session');
  assert.equal(out.actions[0].balance, 10000);
  assert.equal(out.actions[0].endDate, '');
  assert.equal(out.actions[0].endMode, 'automatic');
  assert.equal(out.actions[1].type, 'replay_control');
  assert.equal(out.actions[2].type, 'place_order');
  assert.equal(out.actions[2].sl, 46650);
  assert.equal(out.actions[3].type, 'add_strategy');
  assert.equal(out.actions[4].type, 'add_journal_note');
  // Limit order missing price is rejected, so draw_trendline slides in right after journal note.
  assert.equal(out.actions[5].type, 'draw_trendline');
  assert.equal(out.actions[6].type, 'remove_indicator');
  assert.equal(out.actions[7].type, 'set_chart_mode');
});

test('formatAppContext includes sessions, strategies, journal notes, and replay status', () => {
  const formatted = formatAppContext({
    view: 'chart',
    mode: 'backtest',
    chart: { symbol: 'BINANCE:BTCUSDT', tf: '1h', replayActive: true, replayPlaying: true, replayStep: 3600, indicators: ['EMA', 'RSI'] },
    sessions: [{ id: 'sess-1', name: 'Oct BTC', symbol: 'BINANCE:BTCUSDT', tf: '1h', mode: 'backtest', balance: 10000, netPnl: 250, tradesCount: 2, startDate: '2025-10-01', active: true }],
    strategies: [{ id: 's-1', name: 'BOS', rules: 'Break of structure + retest' }],
    journal: [{ id: 'j-1', pair: 'BTCUSDT', note: 'Keep stops above 46598' }],
  });
  assert.match(formatted, /REPLAY ON \(PLAYING, step 3600s\)/);
  assert.match(formatted, /All Sessions \(1\)/);
  assert.match(formatted, /Oct BTC/);
  assert.match(formatted, /Saved Strategies \(1\)/);
  assert.match(formatted, /Recent Journal Notes \(1\)/);
});

test('AIVault removes API key cleanly with __CLEAR__ while preserving encrypted chats and notes', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bf-aivault-rm-'));
  try {
    const vault = createAIVault({ dataDir: dir });
    vault.setup({ passcode: 'keep-notes-123', apiKey: 'sk-or-v1-removablekey9999', model: 'google/gemini-2.5-flash' });
    vault.appendMessages([{ role: 'user', content: 'Keep this chat safe' }]);
    vault.addNote('Never move SL wider');
    assert.equal(vault.getStatus().hasKey, true);

    const updated = vault.update({ apiKey: '__CLEAR__' });
    assert.equal(updated.hasKey, false);
    assert.equal(updated.keyMask, null);
    assert.equal(vault.getMessages().length, 1);
    assert.equal(vault.getNotes().length, 1);

    // Destroy wipes file cleanly on reset.
    vault.destroy();
    assert.equal(vault.exists(), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AIService.status accepts unlocked vault key override for Analytics Ask AI', async () => {
  const ai = createAIService({});
  const withoutKey = await ai.status({ force: true });
  assert.equal(withoutKey.ok, false);
  const withVaultKey = await ai.status({ apiKey: 'sk-or-v1-vaultoverride1234', model: 'google/gemini-2.5-flash' });
  assert.equal(withVaultKey.ok, true);
  assert.equal(withVaultKey.provider, 'openrouter');
  assert.equal(withVaultKey.model, 'google/gemini-2.5-flash');
});

test('buildLocalCheckIn defaults to English and supports Hinglish and all activity events', async () => {
  const ctx = { view: 'chart', chart: { symbol: 'BINANCE:BTCUSDT', tf: '1h', lastBar: { close: 92450 } } };
  assert.match(buildLocalCheckIn({ eventType: 'open_no_sl', appContext: ctx }), /no Stop Loss/i);
  assert.match(buildLocalCheckIn({ eventType: 'open_no_sl', language: 'hinglish', appContext: ctx }), /bina Stop Loss/i);
  assert.match(buildLocalCheckIn({ eventType: 'open_no_sl', language: 'auto', appContext: ctx }), /no Stop Loss/i);
  assert.match(buildLocalCheckIn({ eventType: 'draw_added', eventDetail: 'hline @ 91800', language: 'hinglish', appContext: ctx }), /wick touches/i);
  assert.match(buildLocalCheckIn({ eventType: 'chart_changed', appContext: ctx }), /92450/);
  assert.match(buildLocalCheckIn({ eventType: 'position_opened', eventDetail: 'long BTCUSDT', appContext: ctx }), /Trade entered/i);
  assert.match(buildLocalCheckIn({ eventType: 'replay_toggled', eventDetail: 'play', appContext: ctx }), /Replay running/i);
  assert.match(buildLocalCheckIn({ eventType: 'idle', traderName: 'Alex', appContext: ctx }), /Hey Atlas/);

  const shared = await import('../public/js/ai-companion-shared.js');
  assert.equal(shared.DEFAULT_AI_LANGUAGE, 'en');
  assert.match(shared.buildLocalGreeting({ appContext: ctx }), /I'm Atlas/);
  assert.match(shared.buildLocalGreeting({ language: 'auto', appContext: ctx }), /I'm Atlas/);
  assert.match(shared.buildLocalGreeting({ language: 'hinglish', appContext: ctx }), /Main Atlas hoon/);
  const parsed = shared.parseCompanionActions('Marked support.\n[[ACTION:{"type":"draw_hline","price":91800,"label":"Support"}]]');
  assert.equal(parsed.text, 'Marked support.');
  assert.equal(parsed.actions.length, 1);
  assert.equal(parsed.actions[0].type, 'draw_hline');
  assert.equal(parsed.actions[0].price, 91800);
  const ctxText = shared.formatAppContext({ view: 'chart', chart: { symbol: 'BINANCE:BTCUSDT', tf: '1h', lastBar: { open: 92000, high: 92600, low: 91900, close: 92450 } } });
  assert.match(ctxText, /92450/);
  const prompt = shared.buildClientCompanionPrompt({ ctxText });
  assert.match(prompt, /crisp, (?:concise|punchy) English/i);
  assert.match(prompt, /draw_circle/);
  assert.match(prompt, /92450/);
  const hiPrompt = shared.buildClientCompanionPrompt({ language: 'hinglish', ctxText });
  assert.match(hiPrompt, /Hinglish/i);
});

test('extractWakeWordCommand matches Atlas wake phrases and separates command cleanly', () => {
  assert.deepEqual(extractWakeWordCommand('Hey Atlas mark my support levels'), { matched: true, command: 'mark my support levels' });
  assert.deepEqual(extractWakeWordCommand('hy atlas, check my stop loss'), { matched: true, command: 'check my stop loss' });
  assert.deepEqual(extractWakeWordCommand('Atlas'), { matched: true, command: '' });
  assert.deepEqual(extractWakeWordCommand('Look at this green candle'), { matched: false, command: '' });
});

test('createRateLimiter.clear resets failed attempt counter so valid unlock is never stuck', () => {
  const limiter = createRateLimiter({ windowMs: 60000, max: 2 });
  limiter.hit('user-a');
  limiter.hit('user-a');
  assert.equal(limiter.check('user-a'), false);
  limiter.clear('user-a');
  assert.equal(limiter.check('user-a'), true);
});

test('AIVault stays unlocked across restarts for the same IP and requires unlock when IP changes', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bf-aivault-ip-'));
  try {
    const v1 = createAIVault({ dataDir: dir });
    v1.setup({ passcode: 'ip-secret-123', apiKey: 'sk-or-v1-iptestkey1234', ip: '203.0.113.10' });
    assert.equal(v1.getStatus({ ip: '203.0.113.10' }).unlocked, true);

    // Simulate full server restart (new instance reading from disk).
    const v2 = createAIVault({ dataDir: dir });
    const sameIp = v2.getStatus({ ip: '::ffff:203.0.113.10' });
    assert.equal(sameIp.unlocked, true);
    assert.equal(sameIp.ipChanged, false);
    assert.equal(sameIp.hasKey, true);

    // Different IP must be locked and notified ipChanged: true without exposing key metadata.
    const diffIp = v2.getStatus({ ip: '198.51.100.77' });
    assert.equal(diffIp.unlocked, false);
    assert.equal(diffIp.ipChanged, true);
    assert.equal(diffIp.keyMask, null);

    // Explicit lock clears the persistent grant even for the original IP.
    v2.lock();
    const afterLock = createAIVault({ dataDir: dir }).getStatus({ ip: '203.0.113.10' });
    assert.equal(afterLock.unlocked, false);
    assert.equal(afterLock.ipChanged, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


