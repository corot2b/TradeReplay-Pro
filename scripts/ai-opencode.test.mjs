import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_OPENCODE_MODEL,
  isFreeOpenCodeModel,
  normalizeOpenCodeModel,
  runOpenCode,
} from '../lib/opencode.mjs';

test('OpenCode free-model helpers only accept free OpenCode Zen ids', () => {
  assert.equal(isFreeOpenCodeModel('opencode/big-pickle'), true);
  assert.equal(isFreeOpenCodeModel('opencode/deepseek-v4.1-flash-free'), true);
  assert.equal(isFreeOpenCodeModel('opencode/claude-sonnet-4'), false);
  assert.equal(isFreeOpenCodeModel('openrouter/free'), false);
  assert.equal(isFreeOpenCodeModel('opencode/gpt-5-free:latest'), false);
  assert.equal(normalizeOpenCodeModel('anthropic/claude-3.5-sonnet'), DEFAULT_OPENCODE_MODEL);
  assert.equal(normalizeOpenCodeModel('opencode/flint-v1.1-free'), 'opencode/flint-v1.1-free');
});

test('runOpenCode rejects paid or non-OpenCode models before starting any CLI process', async () => {
  for (const model of ['anthropic/claude-3.5-sonnet', 'openrouter/free']) {
    await assert.rejects(
      () => runOpenCode({ model, prompt: 'hello' }),
      (err) => err.status === 400 && err.code === 'model_not_free',
    );
  }
});
