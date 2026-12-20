// Shared AI provider + model catalog for the browser UI.
// OpenCode runs locally through the `opencode` CLI on the Backframe server, needs
// no API key, and only free models are ever offered or accepted.

export const DEFAULT_AI_PROVIDER = 'opencode';
export const DEFAULT_OPENROUTER_MODEL = 'openrouter/free';
export const DEFAULT_OPENCODE_MODEL = 'opencode/deepseek-v4.1-flash-free';

export const AI_PROVIDERS = [
  ['opencode', 'OpenCode — Free models (no API key)'],
  ['openrouter', 'OpenRouter — Requires API key'],
];

export const OPENROUTER_MODELS = [
  ['openrouter/free', 'OpenRouter Free (auto)'],
  ['google/gemini-2.5-flash', 'Gemini 2.5 Flash (OpenRouter)'],
  ['google/gemini-2.5-pro', 'Gemini 2.5 Pro (OpenRouter)'],
  ['openai/gpt-4o-mini', 'GPT-4o mini'],
  ['anthropic/claude-3.5-haiku', 'Claude 3.5 Haiku'],
  ['meta-llama/llama-3.3-70b-instruct:free', 'Llama 3.3 70B (free)'],
];

// Keep in sync with FREE_OPENCODE_MODELS in lib/opencode.mjs. The server filters
// the live `opencode models` output again, so paid models can never be used.
export const FREE_OPENCODE_MODELS = [
  ['opencode/deepseek-v4.1-flash-free', 'DeepSeek V4.1 Flash (Free)'],
  ['opencode/big-pickle', 'Big Pickle (Free)'],
  ['opencode/flint-v1.1-free', 'Flint V1.1 (Free)'],
  ['opencode/hy4-flash-free', 'HY4 Flash (Free)'],
  ['opencode/iceman-free', 'Iceman (Free)'],
  ['opencode/mimo-v2.6-flash-free', 'MiMo V2.6 Flash (Free)'],
  ['opencode/muse-ember-1.1-free', 'Muse Ember 1.1 (Free)'],
  ['opencode/nemotron-3.5-lightning-free', 'Nemotron 3.5 Lightning (Free)'],
  ['opencode/nemotron-3.5-super-vl-free', 'Nemotron 3.5 Super VL (Free)'],
  ['opencode/subq-savant-1.4-free', 'SubQ Savant 1.4 (Free)'],
];

export function normalizeProvider(provider) {
  return provider === 'opencode' ? 'opencode' : 'openrouter';
}

export function isFreeOpenCodeModel(id) {
  const s = String(id || '').trim();
  if (!s.startsWith('opencode/')) return false;
  const name = s.slice('opencode/'.length).toLowerCase();
  if (!name || name.includes(':')) return false;
  return /(?:^|[-_.])free(?:$|[-_.])/.test(name) || name === 'big-pickle';
}

export function normalizeOpenCodeModel(id) {
  const s = String(id || '').trim();
  return isFreeOpenCodeModel(s) ? s : DEFAULT_OPENCODE_MODEL;
}

export function providerModels(provider) {
  return normalizeProvider(provider) === 'opencode' ? FREE_OPENCODE_MODELS : OPENROUTER_MODELS;
}

export function defaultModelFor(provider) {
  return normalizeProvider(provider) === 'opencode' ? DEFAULT_OPENCODE_MODEL : DEFAULT_OPENROUTER_MODEL;
}

export function normalizeModelForProvider(provider, model) {
  if (normalizeProvider(provider) === 'opencode') return normalizeOpenCodeModel(model);
  const s = String(model || '').trim();
  if (!s || s.startsWith('opencode/')) return DEFAULT_OPENROUTER_MODEL;
  return s.slice(0, 120);
}

export function providerLabel(provider) {
  return normalizeProvider(provider) === 'opencode' ? 'OpenCode Free' : 'OpenRouter';
}

export function providerHint(provider) {
  return normalizeProvider(provider) === 'opencode'
    ? 'OpenCode runs locally with free models only — no API key and no daily limit.'
    : 'OpenRouter needs an API key. Free routing still has provider daily limits.';
}
