// Shared AI provider + model catalog for the browser UI and Node vault.
// - `opencode` runs locally through the `opencode` CLI on the Node server (free models, no key).
// - `opencode-api` uses the user's OpenCode Console or Go API key (oc_sk_...) through the
//   local Rust Engine / Node proxy (opencode.ai chat completions do not send browser CORS headers).
// - `openrouter` talks to OpenRouter using the user's API key.

export const DEFAULT_AI_PROVIDER = 'opencode';
export const DEFAULT_OPENROUTER_MODEL = 'openrouter/free';
export const DEFAULT_OPENCODE_MODEL = 'opencode/deepseek-v4.1-flash-free';
export const DEFAULT_OPENCODE_API_MODEL = 'deepseek-v4.1-flash';
export const DEFAULT_OPENCODE_API_ENDPOINT = 'console';

export const AI_PROVIDERS = [
  ['opencode', 'OpenCode — Free models (local Node server)'],
  ['opencode-api', 'OpenCode API — Console / Go key (phone & desktop)'],
  ['openrouter', 'OpenRouter — Requires API key'],
];

export const OPENCODE_API_ENDPOINTS = [
  ['console', 'Console (Pay-as-you-go)'],
  ['go', 'Go Subscription'],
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

// Verified chat-completions models from https://opencode.ai/inference/v1/models (unprefixed IDs).
// Free-tier CLI models are omitted because the HTTP API restricts them to the official CLI.
export const OPENCODE_CONSOLE_MODELS = [
  ['deepseek-v4.1-flash', 'DeepSeek V4.1 Flash'],
  ['deepseek-v4.1-flash-fast', 'DeepSeek V4.1 Flash Fast'],
  ['deepseek-v4.1-flash-ultra-fast', 'DeepSeek V4.1 Flash Ultra Fast'],
  ['deepseek-v4-pro', 'DeepSeek V4 Pro'],
  ['glm-5.3', 'GLM-5.3'],
  ['glm-5.3-fast', 'GLM-5.3 Fast'],
  ['glm-5.3-flash', 'GLM-5.3 Flash'],
  ['kimi-k3', 'Kimi K3'],
  ['kimi-k3.1-pro', 'Kimi K3.1 Pro'],
  ['kimi-k3.1-pro-fast', 'Kimi K3.1 Pro Fast'],
  ['minimax-m3.1-flash', 'MiniMax M3.1 Flash'],
  ['minimax-m3', 'MiniMax M3'],
  ['minimax-m2.7', 'MiniMax M2.7'],
  ['minimax-m2.5', 'MiniMax M2.5'],
  ['qwen3.8-max', 'Qwen3.8 Max'],
  ['qwen3.8-omni-flash', 'Qwen3.8 Omni Flash'],
  ['mistral-large-4', 'Mistral Large 4'],
  ['hy4', 'Hy4'],
  ['nemotron-3.5-super-vl', 'Nemotron 3.5 Super VL'],
  ['amazon-ergo-1.0', 'Amazon Ergo 1.0'],
];

// Verified chat-completions models from https://opencode.ai/inference/go/v1/models.
export const OPENCODE_GO_MODELS = [
  ['deepseek-v4.1-flash', 'DeepSeek V4.1 Flash'],
  ['deepseek-v4.1-flash-fast', 'DeepSeek V4.1 Flash Fast'],
  ['deepseek-v4-pro', 'DeepSeek V4 Pro'],
  ['glm-5.4', 'GLM-5.4'],
  ['glm-5.3', 'GLM-5.3'],
  ['glm-5.3-fast', 'GLM-5.3 Fast'],
  ['glm-5.3-flash', 'GLM-5.3 Flash'],
  ['kimi-k3.2-flash', 'Kimi K3.2 Flash'],
  ['kimi-k3.1-pro', 'Kimi K3.1 Pro'],
  ['kimi-k3.1-pro-fast', 'Kimi K3.1 Pro Fast'],
  ['kimi-k3', 'Kimi K3'],
  ['mimo-v2.6-flash', 'MiMo V2.6 Flash'],
  ['mimo-v2.6-pro', 'MiMo V2.6 Pro'],
  ['minimax-m4', 'MiniMax M4'],
  ['minimax-m3.1-flash', 'MiniMax M3.1 Flash'],
  ['hy4', 'Hy4'],
  ['hy4-flash', 'Hy4 Flash'],
  ['longcat-2.5', 'LongCat 2.5'],
  ['step-5', 'Step 5'],
  ['beam-contributor', 'Beam Contributor'],
  ['iceman-contributor-free', 'Iceman Contributor Free'],
];

export function normalizeProvider(provider) {
  if (provider === 'opencode') return 'opencode';
  if (provider === 'opencode-api') return 'opencode-api';
  return 'openrouter';
}

export function normalizeOpenCodeEndpoint(endpoint) {
  return String(endpoint || '').trim().toLowerCase() === 'go' ? 'go' : 'console';
}

export function providerRequiresKey(provider) {
  return normalizeProvider(provider) !== 'opencode';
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

export function normalizeOpenCodeApiModel(id) {
  let s = String(id || '').trim();
  if (s.startsWith('opencode/')) s = s.slice('opencode/'.length).trim();
  if (!s || s.startsWith('openrouter/') || s.startsWith('/') || s.includes('..')) {
    return DEFAULT_OPENCODE_API_MODEL;
  }
  if (!/^[A-Za-z0-9._:/-]+$/.test(s)) return DEFAULT_OPENCODE_API_MODEL;
  return s.slice(0, 120);
}

export function providerModels(provider, endpoint = DEFAULT_OPENCODE_API_ENDPOINT) {
  const p = normalizeProvider(provider);
  if (p === 'opencode') return FREE_OPENCODE_MODELS;
  if (p === 'opencode-api') {
    return normalizeOpenCodeEndpoint(endpoint) === 'go' ? OPENCODE_GO_MODELS : OPENCODE_CONSOLE_MODELS;
  }
  return OPENROUTER_MODELS;
}

export function defaultModelFor(provider) {
  const p = normalizeProvider(provider);
  if (p === 'opencode') return DEFAULT_OPENCODE_MODEL;
  if (p === 'opencode-api') return DEFAULT_OPENCODE_API_MODEL;
  return DEFAULT_OPENROUTER_MODEL;
}

export function normalizeModelForProvider(provider, model) {
  const p = normalizeProvider(provider);
  if (p === 'opencode') return normalizeOpenCodeModel(model);
  if (p === 'opencode-api') return normalizeOpenCodeApiModel(model);
  const s = String(model || '').trim();
  if (!s || s.startsWith('opencode/')) return DEFAULT_OPENROUTER_MODEL;
  return s.slice(0, 120);
}

export function providerLabel(provider) {
  const p = normalizeProvider(provider);
  if (p === 'opencode') return 'OpenCode Free';
  if (p === 'opencode-api') return 'OpenCode API';
  return 'OpenRouter';
}

export function providerHint(provider) {
  const p = normalizeProvider(provider);
  if (p === 'opencode') {
    return 'OpenCode CLI runs locally through the Node server (npm start) with free models only — no API key needed.';
  }
  if (p === 'opencode-api') {
    return 'Use your OpenCode Console or Go API key (oc_sk_...). Works on phone APK, desktop & Node server via the local proxy.';
  }
  return 'OpenRouter needs an API key. Free routing still has provider daily limits.';
}
