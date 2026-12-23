import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LOCAL_AI_VAULT_KEY,
  aiVaultFetch,
  createLocalAiVaultController,
} from '../public/js/ai-vault-client.js';
import {
  DEFAULT_OPENCODE_API_MODEL,
  OPENCODE_CONSOLE_MODELS,
  OPENCODE_GO_MODELS,
  normalizeOpenCodeApiModel,
  normalizeOpenCodeEndpoint,
  normalizeProvider,
  providerModels,
  providerRequiresKey,
} from '../public/js/ai-models.js';
import { createAIVault } from '../lib/ai-vault.mjs';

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

test('ai-models catalog handles opencode-api providers, endpoints, and unprefixed models', () => {
  assert.equal(normalizeProvider('opencode'), 'opencode');
  assert.equal(normalizeProvider('opencode-api'), 'opencode-api');
  assert.equal(normalizeProvider('anything-else'), 'openrouter');
  assert.equal(normalizeOpenCodeEndpoint('go'), 'go');
  assert.equal(normalizeOpenCodeEndpoint('GO'), 'go');
  assert.equal(normalizeOpenCodeEndpoint('other'), 'console');
  assert.equal(providerRequiresKey('opencode'), false);
  assert.equal(providerRequiresKey('opencode-api'), true);
  assert.equal(providerRequiresKey('openrouter'), true);
  assert.equal(normalizeOpenCodeApiModel('opencode/glm-5.3'), 'glm-5.3');
  assert.equal(normalizeOpenCodeApiModel('openrouter/free'), DEFAULT_OPENCODE_API_MODEL);
  assert.equal(normalizeOpenCodeApiModel('../secret'), DEFAULT_OPENCODE_API_MODEL);
  assert.equal(providerModels('opencode-api', 'console'), OPENCODE_CONSOLE_MODELS);
  assert.equal(providerModels('opencode-api', 'go'), OPENCODE_GO_MODELS);
});

test('browser vault supports opencode-api with separate keys, masking, proxy calls, and clear 404 error', async () => {
  const prevFetch = globalThis.fetch;
  const storage = makeMemoryStorage();
  const vault = createLocalAiVaultController({ storage });
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({
      text: 'Bias bullish above 2650.',
      model: 'deepseek-v4.1-flash',
      provider: 'opencode-api',
      endpoint: 'go',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    const setup = await vault.request('vault/setup', {
      method: 'POST',
      body: {
        passcode: 'secret123',
        provider: 'opencode-api',
        opencodeEndpoint: 'go',
        apiKey: 'oc_sk_testvalue1234',
        model: 'opencode/deepseek-v4.1-flash',
        traderName: 'Alex',
      },
    });
    assert.equal(setup.status.provider, 'opencode-api');
    assert.equal(setup.status.keyless, false);
    assert.equal(setup.status.hasKey, true);
    assert.equal(setup.status.keyMask, 'oc_sk_••••1234');
    assert.equal(setup.status.opencodeEndpoint, 'go');
    assert.equal(setup.status.model, 'deepseek-v4.1-flash');

    const rawStored = storage.getItem(LOCAL_AI_VAULT_KEY);
    assert.ok(rawStored && !rawStored.includes('testvalue1234'));

    const st = await vault.request('status');
    assert.equal(st.ok, true);
    assert.equal(st.provider, 'opencode-api');
    assert.equal(st.opencodeEndpoint, 'go');

    const reply = await vault.request('companion/chat', {
      method: 'POST',
      body: { message: 'Check XAUUSD setup' },
    });
    assert.equal(reply.text, 'Bias bullish above 2650.');
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith('api/ai/opencode/chat'));
    assert.equal(calls[0].body.endpoint, 'go');
    assert.equal(calls[0].body.model, 'deepseek-v4.1-flash');
    assert.equal(calls[0].body.apiKey, 'oc_sk_testvalue1234');
    assert.match(calls[0].body.sessionId, /^oc_/);
    const firstSessionId = calls[0].body.sessionId;

    const coachReply = await vault.request('chat', {
      method: 'POST',
      body: { messages: [{ role: 'user', content: 'Review my stats' }] },
    });
    assert.equal(coachReply.text, 'Bias bullish above 2650.');
    assert.equal(calls[1].body.sessionId, firstSessionId);

    // Switching to OpenRouter and saving a separate key must preserve the OpenCode key.
    const toOr = await vault.request('vault/update', {
      method: 'POST',
      body: { provider: 'openrouter', apiKey: 'sk-or-v1-orsecret9999', model: 'openrouter/free' },
    });
    assert.equal(toOr.status.provider, 'openrouter');
    assert.equal(toOr.status.keyMask, 'sk-or-••••9999');
    assert.equal(toOr.status.hasOpenCodeKey, true);
    assert.equal(toOr.status.hasOpenRouterKey, true);

    const backOc = await vault.request('vault/update', {
      method: 'POST',
      body: { provider: 'opencode-api', opencodeEndpoint: 'console' },
    });
    assert.equal(backOc.status.provider, 'opencode-api');
    assert.equal(backOc.status.opencodeEndpoint, 'console');
    assert.equal(backOc.status.keyMask, 'oc_sk_••••1234');

    // Static host returning 404 from /api/ai/opencode/chat surfaces a clear proxy error.
    globalThis.fetch = async () => new Response('Not Found', { status: 404 });
    await assert.rejects(
      () => vault.request('companion/chat', { method: 'POST', body: { message: 'hello' } }),
      (err) => err?.status === 503 && err?.code === 'opencode_api_requires_proxy',
    );
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('Node AI vault keeps opencode-api and openrouter keys separate and masks oc_sk_ keys', () => {
  const vault = createAIVault();
  const setup = vault.setup({
    passcode: 'serverpass123',
    provider: 'opencode-api',
    opencodeEndpoint: 'go',
    apiKey: 'oc_sk_nodekey5678',
    model: 'opencode/glm-5.4',
  });
  assert.equal(setup.provider, 'opencode-api');
  assert.equal(setup.keyMask, 'oc_sk_••••5678');
  assert.equal(setup.opencodeEndpoint, 'go');
  assert.equal(setup.model, 'glm-5.4');
  assert.match(vault.getEffectiveCredentials().opencodeSessionId, /^oc_/);

  const updOr = vault.update({ provider: 'openrouter', apiKey: 'sk-or-v1-nodeor4321', model: 'openrouter/free' });
  assert.equal(updOr.keyMask, 'sk-or-••••4321');
  assert.equal(updOr.hasOpenCodeKey, true);
  assert.equal(updOr.hasOpenRouterKey, true);

  const backOc = vault.update({ provider: 'opencode-api' });
  assert.equal(backOc.keyMask, 'oc_sk_••••5678');
  assert.equal(backOc.opencodeEndpoint, 'go');
});
