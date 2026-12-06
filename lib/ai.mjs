// Server-side AI service for TradeReplay Pro Analytics Improvement Coach.
// Reads coaching instructions from AGENT.md in the repository root and talks to
// local Ollama (default: gemma3:270m) or any OpenAI-compatible runtime.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AGENT_MD_PATH = path.join(ROOT, 'AGENT.md');

const DEFAULTS = {
  baseUrl: 'http://127.0.0.1:11434',
  provider: 'auto',
  model: 'gemma3:270m',
  timeoutMs: 120000,
  maxContextChars: 120000,
  maxMessages: 30,
  maxMessageChars: 8000,
};

const TEXT_ROLES = new Set(['user', 'assistant']);

const FALLBACK_PROMPT = `You are the Trading Performance & Improvement Coach inside TradeReplay Pro.
Use ONLY numbers present in the supplied ANALYTICS CONTEXT JSON. Never invent trades or stats.
Explain clearly: (1) what the trader is doing well, (2) what went wrong, and (3) concrete steps to fix it.`;

function loadAgentPrompt() {
  try {
    const md = readFileSync(AGENT_MD_PATH, 'utf8').trim();
    if (md) return md;
  } catch { /* fallback */ }
  return FALLBACK_PROMPT;
}

export class AIError extends Error {
  constructor(status, code, message, detail = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

const hostOf = (url) => {
  try { return new URL(url).host; } catch { return 'invalid'; }
};

const cleanText = (s, max) => String(s ?? '').slice(0, max);

function contextBlock(context, maxChars) {
  if (context == null) return '';
  let json;
  try { json = JSON.stringify(context); } catch { json = '{}'; }
  if (json.length > maxChars) throw new AIError(413, 'context_too_large', 'Analytics context is too large.');
  return `\n\nANALYTICS CONTEXT (JSON data):\n${json}`;
}

export class AIService {
  constructor(env = process.env) {
    const baseUrl = cleanText(env.TRADEREPLAY_AI_URL ?? DEFAULTS.baseUrl, 500).replace(/\/+$/, '');
    this.baseUrl = baseUrl;
    this.providerPref = ['auto', 'ollama', 'openai'].includes(env.TRADEREPLAY_AI_PROVIDER)
      ? env.TRADEREPLAY_AI_PROVIDER : DEFAULTS.provider;
    this.model = cleanText(env.TRADEREPLAY_AI_MODEL || DEFAULTS.model, 200);
    this.apiKey = cleanText(env.TRADEREPLAY_AI_KEY || '', 400);
    this.timeoutMs = Math.max(1000, Math.min(600000, Number(env.TRADEREPLAY_AI_TIMEOUT_MS) || DEFAULTS.timeoutMs));
    this._status = null;
    this._statusAt = 0;
    this._statusPromise = null;
    this._busy = new Set();
  }

  async _fetch(reqPath, { method = 'GET', body, timeout = 4000 } = {}) {
    if (!this.baseUrl) throw new AIError(503, 'ai_disabled', 'AI URL is disabled.');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(`${this.baseUrl}${reqPath}`, {
        method,
        headers: {
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* ignore */ }
      return { res, text, json };
    } finally {
      clearTimeout(timer);
    }
  }

  async _discover() {
    if (!this.baseUrl) {
      return { ok: false, provider: null, host: 'disabled', model: this.model, models: [], modelPresent: false, error: 'TRADEREPLAY_AI_URL is empty.' };
    }
    const failures = [];
    const tryOllama = async () => {
      const { res, json } = await this._fetch('/api/tags', { timeout: 3000 });
      if (!res.ok || !json) throw new Error(`Ollama returned ${res.status}`);
      return { provider: 'ollama', models: (json.models || []).map((m) => String(m.name || m.model || '')).filter(Boolean) };
    };
    const tryOpenAI = async () => {
      const { res, json } = await this._fetch('/v1/models', { timeout: 3000 });
      if (!res.ok || !json) throw new Error(`/v1/models returned ${res.status}`);
      return { provider: 'openai', models: (json.data || []).map((m) => String(m.id || '')).filter(Boolean) };
    };

    let found = null;
    if (this.providerPref === 'ollama') found = await tryOllama().catch((e) => { failures.push(e.message); return null; });
    else if (this.providerPref === 'openai') found = await tryOpenAI().catch((e) => { failures.push(e.message); return null; });
    else {
      found = await tryOllama().catch((e) => { failures.push(e.message); return null; });
      if (!found) found = await tryOpenAI().catch((e) => { failures.push(e.message); return null; });
    }

    if (!found) {
      return {
        ok: false, provider: null, host: hostOf(this.baseUrl), model: this.model,
        models: [], modelPresent: false,
        error: 'Local AI server is offline. Run `ollama serve`.', detail: failures[0] || null,
      };
    }

    let model = this.model;
    const present = (id) => found.models.some((m) => m === id || m.startsWith(`${id}:`));
    if (!present(model) && found.models.length) {
      model = found.models.find((m) => /gemma/i.test(m)) || found.models[0];
    }
    const modelPresent = present(model);
    return {
      ok: modelPresent,
      provider: found.provider,
      host: hostOf(this.baseUrl),
      model,
      models: found.models.slice(0, 30),
      modelPresent,
      error: modelPresent ? null : `Model "${model}" is not pulled. Run: ollama pull ${model}`,
    };
  }

  async status({ force = false } = {}) {
    if (!force && this._status && Date.now() - this._statusAt < 8000) return this._status;
    if (this._statusPromise) return this._statusPromise;
    this._statusPromise = this._discover()
      .then((s) => { this._status = s; this._statusAt = Date.now(); return s; })
      .catch((e) => {
        const s = { ok: false, provider: null, host: hostOf(this.baseUrl), model: this.model, models: [], modelPresent: false, error: e.message };
        this._status = s; this._statusAt = Date.now(); return s;
      })
      .finally(() => { this._statusPromise = null; });
    return this._statusPromise;
  }

  async chat(userKey, body = {}) {
    const key = String(userKey || 'local');
    if (this._busy.has(key)) throw new AIError(429, 'busy', 'The previous AI request is still running.');
    this._busy.add(key);
    try {
      const st = await this.status();
      if (!st.ok) throw new AIError(503, 'model_offline', st.error || 'The AI model is offline.');
      if (!Array.isArray(body.messages) || !body.messages.length) {
        throw new AIError(400, 'bad_messages', 'A message is required.');
      }
      const messages = body.messages
        .slice(-DEFAULTS.maxMessages)
        .filter((m) => m && TEXT_ROLES.has(m.role) && typeof m.content === 'string' && m.content.trim())
        .map((m) => ({ role: m.role, content: cleanText(m.content, DEFAULTS.maxMessageChars) }));
      if (!messages.length) throw new AIError(400, 'bad_messages', 'A message is required.');

      const system = loadAgentPrompt() + contextBlock(body.context ?? null, DEFAULTS.maxContextChars);
      const payloadMessages = [{ role: 'system', content: system }, ...messages];
      const temperature = Math.max(0, Math.min(1.0, Number(body.temperature) || 0.25));
      const started = Date.now();

      if (st.provider === 'ollama') {
        const { res, json, text } = await this._fetch('/api/chat', {
          method: 'POST',
          body: { model: st.model, messages: payloadMessages, stream: false, options: { temperature, num_ctx: 3072 } },
          timeout: this.timeoutMs,
        });
        if (!res.ok) throw new AIError(502, 'model_error', `Model error (${res.status})`, cleanText(json?.error || text, 500));
        const reply = json?.message?.content;
        if (!reply?.trim()) throw new AIError(502, 'empty_reply', 'Model returned an empty reply.');
        return { text: reply, model: st.model, provider: st.provider, latencyMs: Date.now() - started };
      }

      const { res, json, text } = await this._fetch('/v1/chat/completions', {
        method: 'POST',
        body: { model: st.model, messages: payloadMessages, temperature, stream: false },
        timeout: this.timeoutMs,
      });
      if (!res.ok) throw new AIError(502, 'model_error', `Model error (${res.status})`, cleanText(json?.error?.message || text, 500));
      const reply = json?.choices?.[0]?.message?.content;
      if (!reply?.trim()) throw new AIError(502, 'empty_reply', 'Model returned an empty reply.');
      return { text: reply, model: st.model, provider: st.provider, latencyMs: Date.now() - started };
    } finally {
      this._busy.delete(key);
    }
  }
}

export function createAIService(env = process.env) {
  return new AIService(env);
}
