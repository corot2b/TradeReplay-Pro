import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAIMemory, redactSecrets } from '../lib/ai-memory.mjs';
import { ALLOWED_COMPANION_ACTIONS, parseCompanionActions } from '../lib/ai.mjs';

test('redactSecrets masks OpenRouter, OpenAI, Google API keys and Bearer tokens', () => {
  const sample = 'key sk-or-v1-abc1234567890 other sk-12345678901234567890 g AIzaSyD1234567890123456789012 Bearer eyJhbGciOiJIUzI1NiJ9.foo.bar';
  const out = redactSecrets(sample);
  assert.ok(!out.includes('sk-or-v1-'));
  assert.ok(!out.includes('sk-123456'));
  assert.ok(!out.includes('AIzaSyD'));
  assert.ok(!out.includes('eyJhbGci'));
  assert.ok(out.includes('[REDACTED]'));
});

test('AIMemoryStore initializes memory files and persists rules, levels, and conversations', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bf-mem-'));
  try {
    const store = createAIMemory({ memoryDir: dir });
    for (const file of ['INDEX.md', 'profile.md', 'rules.md', 'levels.json', 'conversations.md']) {
      assert.ok(existsSync(path.join(dir, file)), `missing ${file}`);
    }
    const emptyReload = createAIMemory({ memoryDir: dir });
    assert.equal(emptyReload.getSnapshot().profile.traderName, '');
    assert.equal(emptyReload.getSnapshot().profile.style, '');

    store.updateProfile({ traderName: 'Alex', language: 'en', style: 'Swing' });
    store.addRule('Never move stop loss wider after entry');
    store.addRule('Never move stop loss wider after entry'); // dedupe
    store.addRule('Bad key sk-or-v1-secretkey9999999 must stay masked');
    assert.equal(store.getSnapshot().counts.rules, 2);
    assert.ok(!readFileSync(path.join(dir, 'rules.md'), 'utf8').includes('secretkey9999999'));

    store.recordLevel({ symbol: 'BINANCE:BTCUSDT', tf: '1h', kind: 'circle', price: 46520, label: 'Liquidity Sweep' });
    store.recordLevel({ symbol: 'BINANCE:BTCUSDT', tf: '1h', kind: 'circle', price: 46521, label: 'Liquidity Sweep 2' }); // dedupe near identical
    store.recordLevel({ symbol: 'BINANCE:BTCUSDT', tf: '1h', kind: 'cross', price: 47380, label: 'Invalidation' });
    store.recordLevel({ symbol: 'BINANCE:BTCUSDT', tf: '1h', kind: 'arrow', price: 45100, label: 'Target' });
    assert.equal(store.getSnapshot().levels['BINANCE:BTCUSDT'].length, 3);

    store.recordExchange({
      userText: 'Where should price go next?',
      assistantText: 'Watch 46520 sweep then target 45100.',
      symbol: 'BINANCE:BTCUSDT',
      tf: '1h',
    });

    // Reload from disk in a fresh instance
    const reloaded = createAIMemory({ memoryDir: dir });
    const snap = reloaded.getSnapshot();
    assert.equal(snap.profile.traderName, 'Alex');
    assert.equal(snap.counts.rules, 2);
    assert.equal(snap.levels['BINANCE:BTCUSDT'].length, 3);
    assert.equal(snap.recentConversations.length, 1);

    // Compact prompt block stays bounded
    const block = reloaded.getCompactPromptBlock({ symbol: 'BINANCE:BTCUSDT' });
    assert.ok(block.includes('Saved Memory Rules'));
    assert.ok(block.includes('Liquidity Sweep'));
    assert.ok(block.length <= 1000);

    // Remove by index and clear levels scope
    assert.equal(reloaded.removeRule(0), true);
    assert.equal(reloaded.getSnapshot().counts.rules, 1);
    reloaded.clear('levels');
    assert.equal(Object.keys(reloaded.getSnapshot().levels).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Companion actions allow and parse draw_circle, draw_cross, and draw_arrow', () => {
  assert.ok(ALLOWED_COMPANION_ACTIONS.has('draw_circle'));
  assert.ok(ALLOWED_COMPANION_ACTIONS.has('draw_cross'));
  assert.ok(ALLOWED_COMPANION_ACTIONS.has('draw_arrow'));

  const raw = [
    'Look at these key spots.',
    '[[ACTION:{"type":"draw_circle","price":46520,"label":"Sweep Watch"}]]',
    '[[ACTION:{"type":"draw_cross","price":47380,"label":"Invalidation X"}]]',
    '[[ACTION:{"type":"draw_arrow","price":45100,"direction":"down","label":"Target"}]]',
  ].join('\n');
  const parsed = parseCompanionActions(raw);
  assert.equal(parsed.actions.length, 3);
  assert.equal(parsed.actions[0].type, 'draw_circle');
  assert.equal(parsed.actions[0].price, 46520);
  assert.equal(parsed.actions[1].type, 'draw_cross');
  assert.equal(parsed.actions[2].type, 'draw_arrow');
  assert.equal(parsed.actions[2].direction, 'down');
  assert.ok(!parsed.text.includes('[[ACTION:'));
});
