import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AIService } from '../lib/ai.mjs';

test('OpenRouter default is key-configured and never probes a local model or substitutes the free router', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, options });
    return new Response(JSON.stringify({ choices: [{ message: { content: 'Keep tracking your risk and reviewing entries.' } }] }), { status: 200 });
  });
  const service = new AIService({ OPENROUTER_API_KEY: 'test-only-key', TRADEREPLAY_AI_PROVIDER: 'ollama', TRADEREPLAY_AI_MODEL: 'gemma3:270m', TRADEREPLAY_AI_URL: 'http://127.0.0.1:11434' });
  assert.equal((await service.status()).provider, 'openrouter');
  assert.equal(requests.length, 0, 'router aliases do not require model discovery');
  const reply = await service.chat('tester', { messages: [{ role: 'user', content: 'What should I track?' }] });
  assert.equal(reply.model, 'openrouter/free');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(requests[0].options.headers.Authorization, 'Bearer test-only-key');
  assert.equal(JSON.parse(requests[0].options.body).model, 'openrouter/free');
  assert.ok(!JSON.stringify(await service.status()).includes('test-only-key'));
});

test('missing OpenRouter key fails locally with setup instructions and no Ollama fallback', async (t) => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('no key: no network request'));
  const service = new AIService({});
  const status = await service.status();
  assert.equal(status.ok, false);
  assert.match(status.error, /OPENROUTER_API_KEY/);
  await assert.rejects(service.chat('tester', { messages: [{ role: 'user', content: 'Review' }] }), /OPENROUTER_API_KEY/);
});

test('OpenRouter errors release the busy flag so the next request can succeed', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => ++calls === 1
    ? new Response(JSON.stringify({ error: { message: 'Rate limit exceeded' } }), { status: 429 })
    : new Response(JSON.stringify({ choices: [{ message: { content: 'Review the risk of your entries.' } }] })));
  const service = new AIService({ OPENROUTER_API_KEY: 'test-only-key' });
  const body = { messages: [{ role: 'user', content: 'Review' }] };
  await assert.rejects(service.chat('tester', body), (e) => e.code === 'model_error' && e.detail === 'Rate limit exceeded');
  assert.equal((await service.chat('tester', body)).provider, 'openrouter');
});
