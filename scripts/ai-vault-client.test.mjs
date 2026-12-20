import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LOCAL_AI_VAULT_KEY,
  aiVaultFetch,
  createLocalAiVaultController,
} from '../public/js/ai-vault-client.js';

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    _raw: map,
  };
}

test('browser AI vault controller sets up, locks, rejects wrong passcode, unlocks, updates, notes, exports, and resets', async () => {
  const storage = makeMemoryStorage();
  const vault = createLocalAiVaultController({ storage });

  let st = await vault.request('vault/status');
  assert.equal(st.exists, false);
  assert.equal(st.unlocked, false);
  assert.equal(st.storageMode, 'browser');

  // Setup
  const setupRes = await vault.request('vault/setup', {
    method: 'POST',
    body: {
      passcode: 'secret123',
      apiKey: 'sk-or-v1-testkey998877',
      model: 'google/gemini-2.5-flash',
      traderName: 'Alex',
    },
  });
  assert.equal(setupRes.status.exists, true);
  assert.equal(setupRes.status.unlocked, true);
  assert.equal(setupRes.status.hasKey, true);
  assert.equal(setupRes.status.keyMask, 'sk-or-••••8877');

  // Plaintext API key must never appear in stored ciphertext
  const rawStored = storage.getItem(LOCAL_AI_VAULT_KEY);
  assert.ok(rawStored);
  assert.ok(!rawStored.includes('testkey998877'));

  // Add and delete encrypted note
  const noteRes = await vault.request('vault/note', { method: 'POST', body: { text: 'Wait for candle close' } });
  assert.equal(noteRes.notes.length, 1);
  const delRes = await vault.request('vault/note/delete', { method: 'POST', body: { id: noteRes.note.id } });
  assert.equal(delRes.notes.length, 0);

  // Update model & clear key
  const updRes = await vault.request('vault/update', {
    method: 'POST',
    body: { model: 'openai/gpt-4o-mini', apiKey: '__CLEAR__' },
  });
  assert.equal(updRes.status.model, 'openai/gpt-4o-mini');
  assert.equal(updRes.status.hasKey, false);

  // Export envelope
  const exported = await vault.request('vault/export');
  assert.equal(exported.alg, 'AES-256-GCM');

  // Lock & wrong passcode rejection
  const lockRes = await vault.request('vault/lock', { method: 'POST' });
  assert.equal(lockRes.status.unlocked, false);

  await assert.rejects(
    () => vault.request('vault/unlock', { method: 'POST', body: { passcode: 'wrongpw' } }),
    (err) => err?.status === 401,
  );

  // Correct unlock
  const unlockRes = await vault.request('vault/unlock', { method: 'POST', body: { passcode: 'secret123' } });
  assert.equal(unlockRes.status.unlocked, true);
  assert.equal(unlockRes.status.traderName, 'Alex');

  // Reset
  const resetRes = await vault.request('vault/reset', { method: 'POST', body: { confirm: true } });
  assert.equal(resetRes.status.exists, false);
  assert.equal(storage.getItem(LOCAL_AI_VAULT_KEY), null);
});

test('browser vault stores OpenCode as keyless but requires the local server to chat', async () => {
  const storage = makeMemoryStorage();
  const vault = createLocalAiVaultController({ storage });

  const setup = await vault.request('vault/setup', {
    method: 'POST',
    body: {
      passcode: 'secret123',
      provider: 'opencode',
      model: 'opencode/deepseek-v4.1-flash-free',
      traderName: 'Alex',
    },
  });
  assert.equal(setup.status.provider, 'opencode');
  assert.equal(setup.status.keyless, true);
  assert.equal(setup.status.hasKey, false);
  assert.equal(setup.status.model, 'opencode/deepseek-v4.1-flash-free');

  const st = await vault.request('status');
  assert.equal(st.ok, false);
  assert.equal(st.provider, 'opencode');
  assert.equal(st.code, 'opencode_requires_server');

  const greet = await vault.request('companion/greet', {
    method: 'POST',
    body: { language: 'en' },
  });
  assert.equal(greet.provider, 'opencode');
  assert.match(greet.text, /Alex/);

  await assert.rejects(
    () => vault.request('companion/chat', { method: 'POST', body: { message: 'hi' } }),
    (err) => err?.status === 503 && err?.code === 'opencode_requires_server',
  );
  await assert.rejects(
    () => vault.request('chat', { method: 'POST', body: { messages: [{ role: 'user', content: 'hi' }] } }),
    (err) => err?.status === 503 && err?.code === 'opencode_requires_server',
  );
});

test('aiVaultFetch transparently falls back to encrypted browser vault when server returns 405', async () => {
  const prevStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  const storage = makeMemoryStorage();
  globalThis.localStorage = storage;
  globalThis.fetch = async () => new Response('Method Not Allowed', { status: 405 });
  try {
    const res = await aiVaultFetch('vault/setup', {
      method: 'POST',
      body: { passcode: 'vaultpass99', apiKey: 'sk-or-v1-abc123def456', model: 'openrouter/free' },
    });
    assert.equal(res.status.exists, true);
    assert.equal(res.status.unlocked, true);
    assert.equal(res.status.hasKey, true);
    assert.equal(res.status.storageMode, 'browser');
  } finally {
    globalThis.localStorage = prevStorage;
    globalThis.fetch = prevFetch;
  }
});
