// Shared AI Vault & OpenRouter API client.
// Uses the Backframe server (/api/ai/*) when available, and automatically falls back
// to a real AES-256-GCM encrypted browser-side vault (Web Crypto API) when the backend
// returns 404/405/501 or is unreachable (for example on static hosts like GitHub Pages).

import { apiUrl, isRemoteServer } from './env.js';
import { getAuthHeaders } from './backend-sync.js';
import {
  VAULT_ITERATIONS,
  createKeyCheck,
  createSalt,
  decryptPayload,
  deriveVaultKey,
  encryptPayload,
  verifyKeyCheck,
} from './vault-crypto.js';

import {
  CASUAL_CHAT_RE,
  DEFAULT_AI_LANGUAGE,
  ALLOWED_AI_LANGUAGES,
  buildClientCompanionPrompt,
  buildLocalAnalystReply,
  buildLocalCheckIn,
  buildLocalGreeting,
  formatAppContext,
  parseCompanionActions,
} from './ai-companion-shared.js';
import {
  DEFAULT_OPENCODE_API_ENDPOINT,
  DEFAULT_OPENROUTER_MODEL,
  DIRECT_CHAT_URLS,
  defaultModelFor,
  normalizeModelForProvider,
  normalizeOpenCodeApiModel,
  normalizeOpenCodeEndpoint,
  normalizeProvider,
  providerKeyFieldName,
  providerLabel,
  providerSupportsDirectStream,
} from './ai-models.js';

export const LOCAL_AI_VAULT_KEY = 'backframe.aiVault.v1';
export const LOCAL_AI_VAULT_FORMAT = 'backframe-ai-vault-browser';
const LOCAL_AI_VAULT_SESSION_KEY = 'backframe.aiVaultSession.v1';
const LOCAL_AI_MEMORY_KEY = 'backframe.aiMemory.v1';
const DEFAULT_MODEL = DEFAULT_OPENROUTER_MODEL;
const DEFAULT_PROVIDER = 'openrouter';
const DEFAULT_LANGUAGE = DEFAULT_AI_LANGUAGE;
const MIN_PASSCODE_LEN = 6;
const MAX_MESSAGES = 120;
const MAX_NOTES = 60;
const ALLOWED_LANGUAGES = ALLOWED_AI_LANGUAGES;
const FALLBACK_HTTP_STATUSES = new Set([404, 405, 501]);
const DEEP_QUERY_RE = /\b(deep|full|audit|detail(?:ed)?|review|smc|comprehensive|breakdown|journal\s+audit|everything)\b/i;

function maskApiKey(key) {
  const s = String(key || '').trim();
  if (!s) return null;
  if (s.length <= 10) return '••••' + s.slice(-2);
  const prefix = s.startsWith('sk-or-')
    ? 'sk-or-'
    : s.startsWith('oc_sk_')
      ? 'oc_sk_'
      : s.startsWith('csk-')
        ? 'csk-'
        : s.startsWith('gsk_')
          ? 'gsk_'
          : s.slice(0, 4);
  return `${prefix}••••${s.slice(-4)}`;
}

/** Cleans partial streamed text so <think> blocks and incomplete [[ACTION:...]] tags never flash on screen. */
export function stripStreamingDisplayText(raw) {
  let s = String(raw || '');
  s = s.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const openThink = s.toLowerCase().indexOf('<think>');
  if (openThink !== -1) s = s.slice(0, openThink);
  s = s.replace(/\[\[ACTION:[\s\S]*?\]\]/g, '');
  s = s.replace(/(?:^|\n|\s)ACTION:\{[^\n]*\}/g, '');
  s = s.replace(/(?:\[\[)?ACTION:\s*\{[\s\S]*$/g, '');
  const trailingBracket = s.lastIndexOf('[[');
  if (trailingBracket !== -1 && s.indexOf(']]', trailingBracket) === -1) {
    s = s.slice(0, trailingBracket);
  }
  return s.trim();
}

function makeOpenCodeSessionId() {
  return `oc_${makeId('oc')}${makeId('s')}`;
}

function sanitizeOpenCodeSessionId(raw) {
  const cleaned = String(raw || '').trim().replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 96);
  return cleaned || makeOpenCodeSessionId();
}

function makeId(prefix = 'id') {
  try {
    const bytes = new Uint8Array(6);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }
}

function getDefaultStorage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function readEnvelope(storage = getDefaultStorage()) {
  if (!storage) return null;
  try {
    const raw = storage.getItem(LOCAL_AI_VAULT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.salt !== 'string' || !parsed.check || !parsed.data) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeEnvelope(env, storage = getDefaultStorage()) {
  if (!storage) throw new Error('Browser storage is unavailable.');
  storage.setItem(LOCAL_AI_VAULT_KEY, JSON.stringify(env));
}

function removeEnvelope(storage = getDefaultStorage()) {
  if (!storage) return;
  storage.removeItem(LOCAL_AI_VAULT_KEY);
}

function readLocalMemory(storage = getDefaultStorage()) {
  const empty = { rules: [], levels: {}, recentConversations: [], counts: { rules: 0, levels: 0, conversations: 0 } };
  if (!storage) return empty;
  try {
    const raw = storage.getItem(LOCAL_AI_MEMORY_KEY);
    if (!raw) return empty;
    const p = JSON.parse(raw);
    const rules = Array.isArray(p?.rules) ? p.rules.map((x) => String(x || '').trim()).filter(Boolean) : [];
    const levels = p?.levels && typeof p.levels === 'object' ? p.levels : {};
    const recentConversations = Array.isArray(p?.recentConversations) ? p.recentConversations.slice(-20) : [];
    return {
      rules,
      levels,
      recentConversations,
      counts: {
        rules: rules.length,
        levels: Object.values(levels).reduce((n, l) => n + (Array.isArray(l) ? l.length : 0), 0),
        conversations: recentConversations.length,
      },
    };
  } catch {
    return empty;
  }
}

function writeLocalMemory(mem, storage = getDefaultStorage()) {
  if (!storage) return;
  storage.setItem(LOCAL_AI_MEMORY_KEY, JSON.stringify(mem));
}

function normalizePayload(raw = {}) {
  const lang = ALLOWED_LANGUAGES.has(raw.language) ? raw.language : DEFAULT_LANGUAGE;
  const provider = normalizeProvider(raw.provider || DEFAULT_PROVIDER);
  const messages = Array.isArray(raw.messages)
    ? raw.messages
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && String(m.content || '').trim())
      .map((m) => ({
        id: typeof m.id === 'string' && m.id.length <= 64 ? m.id : makeId('m'),
        role: m.role,
        content: String(m.content).trim().slice(0, 8000),
        ts: Number.isFinite(Number(m.ts)) ? Number(m.ts) : Date.now(),
        ...(typeof m.model === 'string' && m.model.trim() ? { model: m.model.trim().slice(0, 100) } : {}),
        ...(Array.isArray(m.actions) && m.actions.length ? { actions: m.actions.slice(0, 8) } : {}),
      }))
      .slice(-MAX_MESSAGES)
    : [];
  const notes = Array.isArray(raw.notes)
    ? raw.notes
      .map((n) => (typeof n === 'string' ? { text: n } : n))
      .filter((n) => n && String(n.text || '').trim())
      .map((n) => ({
        id: typeof n.id === 'string' && n.id.length <= 64 ? n.id : makeId('n'),
        text: String(n.text).trim().slice(0, 400),
        ts: Number.isFinite(Number(n.ts)) ? Number(n.ts) : Date.now(),
      }))
      .slice(-MAX_NOTES)
    : [];
  return {
    provider,
    openrouterApiKey: String(raw.openrouterApiKey || '').trim().slice(0, 400),
    opencodeApiKey: String(raw.opencodeApiKey || '').trim().slice(0, 400),
    cerebrasApiKey: String(raw.cerebrasApiKey || '').trim().slice(0, 400),
    groqApiKey: String(raw.groqApiKey || '').trim().slice(0, 400),
    opencodeEndpoint: normalizeOpenCodeEndpoint(raw.opencodeEndpoint),
    opencodeSessionId: raw.opencodeSessionId ? sanitizeOpenCodeSessionId(raw.opencodeSessionId) : makeOpenCodeSessionId(),
    model: normalizeModelForProvider(provider, raw.model || ''),
    traderName: String(raw.traderName || '').trim().slice(0, 48),
    language: lang,
    messages,
    notes,
    createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now(),
    updatedAt: Date.now(),
  };
}

function makeError(message, status = 400, code) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

export function createLocalAiVaultController({ storage } = {}) {
  const getStore = () => storage || getDefaultStorage();
  let key = null;
  let salt = null;
  let check = null;
  let data = null;

  const isUnlocked = () => Boolean(key && data);

  async function saveSession() {
    const store = getStore();
    if (!store || !key || !salt || !check) return;
    try {
      const jwk = await globalThis.crypto.subtle.exportKey('jwk', key);
      store.setItem(LOCAL_AI_VAULT_SESSION_KEY, JSON.stringify({ jwk, salt, check, ts: Date.now() }));
    } catch { /* non-extractable or restricted storage */ }
  }

  function clearSession() {
    const store = getStore();
    if (!store) return;
    try { store.removeItem(LOCAL_AI_VAULT_SESSION_KEY); } catch { /* ignore */ }
  }

  async function restoreSessionIfNeeded() {
    if (isUnlocked()) return true;
    const store = getStore();
    if (!store) return false;
    try {
      const env = readEnvelope(store);
      const rawSess = store.getItem(LOCAL_AI_VAULT_SESSION_KEY);
      if (!env || !rawSess) return false;
      const sess = JSON.parse(rawSess);
      if (!sess?.jwk || sess.salt !== env.salt) { clearSession(); return false; }
      const restoredKey = await globalThis.crypto.subtle.importKey(
        'jwk', sess.jwk, { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'],
      );
      const ok = await verifyKeyCheck(restoredKey, env.check);
      if (!ok) { clearSession(); return false; }
      const decrypted = await decryptPayload(restoredKey, env.data);
      key = restoredKey;
      salt = env.salt;
      check = env.check;
      data = normalizePayload(decrypted);
      return true;
    } catch {
      clearSession();
      return false;
    }
  }

  const activeKeyOf = (prov) => {
    if (!isUnlocked() || prov === 'opencode') return '';
    return String(data?.[providerKeyFieldName(prov)] || '');
  };

  const getStatus = () => {
    const exists = Boolean(readEnvelope(getStore()));
    const unlocked = isUnlocked();
    const provider = unlocked ? normalizeProvider(data?.provider || 'openrouter') : 'openrouter';
    const keyless = unlocked && provider === 'opencode';
    const activeKey = unlocked ? activeKeyOf(provider) : '';
    const hasKey = Boolean(unlocked && activeKey);
    return {
      exists,
      unlocked,
      provider,
      keyless,
      hasKey,
      hasOpenRouterKey: Boolean(unlocked && data?.openrouterApiKey),
      hasOpenCodeKey: Boolean(unlocked && data?.opencodeApiKey),
      hasCerebrasKey: Boolean(unlocked && data?.cerebrasApiKey),
      hasGroqKey: Boolean(unlocked && data?.groqApiKey),
      opencodeEndpoint: unlocked ? normalizeOpenCodeEndpoint(data?.opencodeEndpoint) : DEFAULT_OPENCODE_API_ENDPOINT,
      keySource: keyless ? 'opencode' : (hasKey ? 'vault' : 'none'),
      keyMask: hasKey ? maskApiKey(activeKey) : null,
      model: unlocked ? normalizeModelForProvider(provider, data?.model || '') : DEFAULT_MODEL,
      traderName: data?.traderName || '',
      language: data?.language || DEFAULT_LANGUAGE,
      messageCount: data?.messages?.length || 0,
      notesCount: data?.notes?.length || 0,
      updatedAt: data?.updatedAt || null,
      fileName: 'Browser encrypted vault',
      storageMode: 'browser',
      persistent: Boolean(getStore()),
    };
  };

  async function persist() {
    if (!key || !salt || !check || !data) throw makeError('Unlock the encrypted AI vault first.', 423);
    data.updatedAt = Date.now();
    const encrypted = await encryptPayload(key, data);
    const env = {
      format: LOCAL_AI_VAULT_FORMAT,
      v: 1,
      alg: 'AES-256-GCM',
      kdf: 'PBKDF2-SHA256',
      salt,
      check,
      data: encrypted,
      updatedAt: new Date(data.updatedAt).toISOString(),
    };
    writeEnvelope(env, getStore());
    return env;
  }

  async function callOpenCodeApi({ messages, systemPrompt, preserveActions = false }) {
    if (!isUnlocked() || !data.opencodeApiKey) {
      throw makeError('Unlock your encrypted vault and add your OpenCode Console or Go API key (oc_sk_...) first.', 400, 'missing_api_key');
    }
    const model = normalizeOpenCodeApiModel(data.model || '');
    const endpoint = normalizeOpenCodeEndpoint(data.opencodeEndpoint);
    if (!data.opencodeSessionId) data.opencodeSessionId = makeOpenCodeSessionId();
    const payload = {
      apiKey: data.opencodeApiKey,
      endpoint,
      model,
      sessionId: data.opencodeSessionId,
      messages: [
        ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
        ...messages.slice(-14).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') })),
      ],
      temperature: 0.4,
      max_tokens: preserveActions ? 900 : 1400,
    };
    let r;
    try {
      // Call fetch directly (not aiVaultFetch) to avoid recursive fallback on 404.
      r = await fetch(apiUrl('api/ai/opencode/chat'), {
        method: 'POST',
        credentials: isRemoteServer() ? 'omit' : 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders(),
        },
        body: JSON.stringify(payload),
      });
    } catch {
      throw makeError(
        'OpenCode API requires the Backframe APK or local server proxy because opencode.ai blocks browser CORS. Open the Backframe app / Node server, or switch to OpenRouter.',
        503,
        'opencode_api_requires_proxy',
      );
    }
    if (FALLBACK_HTTP_STATUSES.has(r.status)) {
      throw makeError(
        'OpenCode API requires the Backframe APK or local server proxy because opencode.ai blocks browser CORS. Open the Backframe app / Node server, or switch to OpenRouter.',
        503,
        'opencode_api_requires_proxy',
      );
    }
    const out = await r.json().catch(() => ({}));
    if (!r.ok) {
      throw makeError(
        out?.error || `OpenCode API request failed (${r.status}).`,
        r.status,
        out?.code,
      );
    }
    const rawText = typeof out?.text === 'string' ? out.text : '';
    if (preserveActions) {
      const cleanedRaw = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
      if (!cleanedRaw) throw makeError('OpenCode API returned an empty response. Try switching to another model.', 502);
      return { text: cleanedRaw, model: out?.model || model };
    }
    const text = parseCompanionActions(rawText).text;
    if (!text) throw makeError('OpenCode API returned an empty response. Try switching to another model.', 502);
    return { text, model: out?.model || model };
  }

  async function callDirectStreamingProvider({ provider, messages, systemPrompt, preserveActions = false, onToken = null, compact = true }) {
    const apiKey = activeKeyOf(provider);
    if (!isUnlocked() || !apiKey) {
      throw makeError(`Unlock your encrypted vault and add your ${providerLabel(provider)} API key first.`, 400, 'missing_api_key');
    }
    const url = DIRECT_CHAT_URLS[provider];
    const model = normalizeModelForProvider(provider, data.model || defaultModelFor(provider));
    const maxHistory = compact ? 6 : 12;
    const maxTokens = preserveActions ? (compact ? 650 : 950) : (compact ? 700 : 1200);
    const payload = {
      model,
      messages: [
        ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
        ...messages.slice(-maxHistory).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') })),
      ],
      temperature: 0.35,
      max_tokens: maxTokens,
      stream: typeof onToken === 'function',
      ...(provider === 'openrouter' ? { provider: { sort: 'latency' } } : {}),
    };
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      ...(provider === 'openrouter' ? {
        'HTTP-Referer': typeof location !== 'undefined' ? location.origin : 'https://backframe.local',
        'X-Title': 'Backframe',
      } : {}),
    };
    const r = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    if (!r.ok) {
      const out = await r.json().catch(() => ({}));
      throw makeError(
        out?.error?.message || out?.error || `${providerLabel(provider)} request failed (${r.status}).`,
        r.status,
      );
    }

    let rawText = '';
    let outModel = model;
    const ct = String(r.headers.get('content-type') || '').toLowerCase();
    if (typeof onToken === 'function' && ct.includes('text/event-stream') && r.body?.getReader) {
      const reader = r.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let lastPush = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const dataStr = line.slice(5).trim();
          if (!dataStr || dataStr === '[DONE]') continue;
          let chunk;
          try { chunk = JSON.parse(dataStr); } catch { continue; }
          if (chunk?.model) outModel = chunk.model;
          const delta = chunk?.choices?.[0]?.delta?.content;
          if (typeof delta === 'string' && delta) {
            rawText += delta;
            const visible = stripStreamingDisplayText(rawText);
            if (visible !== lastPush) {
              lastPush = visible;
              onToken(visible);
            }
          }
        }
      }
    } else {
      const out = await r.json().catch(() => ({}));
      outModel = out?.model || model;
      const rawContent = out?.choices?.[0]?.message?.content;
      rawText = typeof rawContent === 'string'
        ? rawContent
        : Array.isArray(rawContent)
          ? rawContent.map((p) => (typeof p === 'string' ? p : String(p?.text || ''))).join('')
          : '';
    }

    if (preserveActions) {
      const cleanedRaw = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
      if (!cleanedRaw) throw makeError(`${providerLabel(provider)} returned an empty response. Try switching models.`, 502);
      return { text: cleanedRaw, model: outModel };
    }
    const text = parseCompanionActions(rawText).text;
    if (!text) throw makeError(`${providerLabel(provider)} returned an empty response. Try switching models.`, 502);
    return { text, model: outModel };
  }

  async function callOpenRouter({ messages, systemPrompt, preserveActions = false, onToken = null, compact = true }) {
    const provider = isUnlocked() ? normalizeProvider(data.provider || DEFAULT_PROVIDER) : DEFAULT_PROVIDER;
    if (provider === 'opencode') {
      throw makeError(
        'OpenCode CLI free models run through the local Backframe Node server (npm start). Switch to Cerebras / Groq (free tiers) or OpenCode API (oc_sk_...) on phone.',
        503,
        'opencode_requires_server',
      );
    }
    if (provider === 'opencode-api') {
      return callOpenCodeApi({ messages, systemPrompt, preserveActions });
    }
    if (providerSupportsDirectStream(provider)) {
      return callDirectStreamingProvider({ provider, messages, systemPrompt, preserveActions, onToken, compact });
    }
    throw makeError('Unsupported AI provider.', 400);
  }

  async function request(sub, { method = 'GET', body, onToken = null } = {}) {
    const cleanSub = String(sub || '').replace(/^\/+|\/+$/g, '');

    if (cleanSub === 'vault/status' && method === 'GET') {
      await restoreSessionIfNeeded();
      return getStatus();
    }

    if (cleanSub === 'vault/messages' && method === 'GET') {
      await restoreSessionIfNeeded();
      if (!isUnlocked()) throw makeError('Unlock the encrypted AI vault first.', 423);
      return { status: getStatus(), messages: [...data.messages], notes: [...data.notes] };
    }

    if (cleanSub === 'vault/setup' && method === 'POST') {
      const store = getStore();
      if (readEnvelope(store) && body?.overwrite !== true && !isUnlocked()) {
        throw makeError('An encrypted AI vault already exists. Unlock it with your passcode first.', 409);
      }
      const passcode = String(body?.passcode || '');
      if (passcode.length < MIN_PASSCODE_LEN) {
        throw makeError(`Passcode must be at least ${MIN_PASSCODE_LEN} characters.`, 400);
      }
      salt = createSalt();
      key = await deriveVaultKey(passcode, salt, VAULT_ITERATIONS, true);
      check = await createKeyCheck(key);
      const setupProvider = normalizeProvider(body?.provider || 'openrouter');
      const keySlot = providerKeyFieldName(setupProvider);
      data = normalizePayload({
        provider: setupProvider,
        openrouterApiKey: '',
        opencodeApiKey: '',
        cerebrasApiKey: '',
        groqApiKey: '',
        ...(setupProvider !== 'opencode' ? { [keySlot]: body?.apiKey || '' } : {}),
        opencodeEndpoint: body?.opencodeEndpoint,
        model: body?.model || '',
        traderName: body?.traderName || '',
        language: body?.language || DEFAULT_LANGUAGE,
        messages: [],
        notes: [],
      });
      await persist();
      await saveSession();
      return { status: getStatus(), messages: [], notes: [] };
    }

    if (cleanSub === 'vault/unlock' && method === 'POST') {
      const env = readEnvelope(getStore());
      if (!env) throw makeError('No encrypted AI vault exists yet.', 404);
      const passcode = String(body?.passcode || '');
      if (!passcode || passcode.length < MIN_PASSCODE_LEN) {
        throw makeError('Wrong passcode or vault cannot be unlocked.', 401);
      }
      const candidateKey = await deriveVaultKey(passcode, env.salt, VAULT_ITERATIONS, true);
      const ok = await verifyKeyCheck(candidateKey, env.check);
      if (!ok) throw makeError('Wrong passcode. Please try again.', 401);
      const decrypted = await decryptPayload(candidateKey, env.data);
      key = candidateKey;
      salt = env.salt;
      check = env.check;
      data = normalizePayload(decrypted);
      await saveSession();
      return { status: getStatus(), messages: [...data.messages], notes: [...data.notes] };
    }

    if (cleanSub === 'vault/update' && method === 'POST') {
      if (!isUnlocked()) throw makeError('Unlock the encrypted AI vault first.', 423);
      if (typeof body?.provider === 'string' && ['opencode', 'opencode-api', 'cerebras', 'groq', 'openrouter'].includes(body.provider)) {
        data.provider = body.provider;
      }
      const provider = normalizeProvider(data.provider || 'openrouter');
      if (provider !== 'opencode') {
        const slot = providerKeyFieldName(provider);
        if (body?.apiKey === '__CLEAR__') {
          data[slot] = '';
        } else if (typeof body?.apiKey === 'string' && body.apiKey.trim()) {
          data[slot] = body.apiKey.trim().slice(0, 400);
        }
      }
      if (typeof body?.opencodeEndpoint === 'string') {
        data.opencodeEndpoint = normalizeOpenCodeEndpoint(body.opencodeEndpoint);
      }
      if (typeof body?.model === 'string' && body.model.trim()) {
        data.model = normalizeModelForProvider(provider, body.model);
      } else {
        data.model = normalizeModelForProvider(provider, data.model);
      }
      if (typeof body?.traderName === 'string') {
        data.traderName = body.traderName.trim().slice(0, 48);
      }
      if (typeof body?.language === 'string' && ALLOWED_LANGUAGES.has(body.language)) {
        data.language = body.language;
      }
      await persist();
      return { status: getStatus(), notes: [...data.notes] };
    }

    if (cleanSub === 'vault/note' && method === 'POST') {
      if (!isUnlocked()) throw makeError('Unlock the encrypted AI vault first.', 423);
      const text = String(body?.text || '').trim().slice(0, 400);
      if (!text) throw makeError('Note text is required.', 400);
      const note = { id: makeId('n'), text, ts: Date.now() };
      data.notes = [...data.notes, note].slice(-MAX_NOTES);
      await persist();
      return { note, notes: [...data.notes] };
    }

    if (cleanSub === 'vault/note/delete' && method === 'POST') {
      if (!isUnlocked()) throw makeError('Unlock the encrypted AI vault first.', 423);
      const id = String(body?.id || '');
      data.notes = data.notes.filter((n) => n.id !== id);
      await persist();
      return { notes: [...data.notes] };
    }

    if (cleanSub === 'vault/clear-chat' && method === 'POST') {
      if (!isUnlocked()) throw makeError('Unlock the encrypted AI vault first.', 423);
      data.messages = [];
      await persist();
      return { status: getStatus() };
    }

    if (cleanSub === 'vault/lock' && method === 'POST') {
      key = null;
      salt = null;
      check = null;
      data = null;
      clearSession();
      return { status: getStatus() };
    }

    if (cleanSub === 'vault/reset' && method === 'POST') {
      if (body?.confirm !== true) throw makeError('Explicit reset confirmation required.', 400);
      removeEnvelope(getStore());
      clearSession();
      key = null;
      salt = null;
      check = null;
      data = null;
      return { status: getStatus() };
    }

    if (cleanSub === 'vault/export' && method === 'GET') {
      const env = readEnvelope(getStore());
      if (!env) throw makeError('No vault file to export.', 404);
      return env;
    }

    if (cleanSub === 'vault/import' && method === 'POST') {
      const env = body?.envelope;
      const passcode = String(body?.passcode || '');
      if (!env || typeof env !== 'object' || typeof env.salt !== 'string' || !env.data) {
        throw makeError('Selected file is not a valid encrypted vault JSON.', 400);
      }
      if (env.format === 'backframe-ai-vault' && env.kdf === 'scrypt') {
        throw makeError('This server-encrypted ai-vault.enc file requires the Backframe Node server to decrypt.', 400);
      }
      if (passcode.length < MIN_PASSCODE_LEN) {
        throw makeError(`Passcode must be at least ${MIN_PASSCODE_LEN} characters.`, 400);
      }
      const candidateKey = await deriveVaultKey(passcode, env.salt, VAULT_ITERATIONS, true);
      const ok = env.check ? await verifyKeyCheck(candidateKey, env.check) : false;
      if (!ok) throw makeError('Wrong passcode for this vault backup.', 401);
      const decrypted = await decryptPayload(candidateKey, env.data);
      key = candidateKey;
      salt = env.salt;
      check = env.check;
      data = normalizePayload(decrypted);
      await persist();
      await saveSession();
      return { status: getStatus(), messages: [...data.messages], notes: [...data.notes] };
    }

    if (cleanSub === 'memory' && method === 'GET') {
      return { memory: readLocalMemory(getStore()) };
    }

    if (cleanSub === 'memory/rule' && method === 'POST') {
      const text = String(body?.text || '').trim().slice(0, 240);
      if (!text) throw makeError('Rule text is required.', 400);
      const mem = readLocalMemory(getStore());
      mem.rules = [...mem.rules, text].slice(-40);
      mem.counts.rules = mem.rules.length;
      writeLocalMemory(mem, getStore());
      return { memory: mem };
    }

    if (cleanSub === 'memory/rule/delete' && method === 'POST') {
      const idx = Number(body?.index);
      const mem = readLocalMemory(getStore());
      if (Number.isInteger(idx) && idx >= 0 && idx < mem.rules.length) {
        mem.rules.splice(idx, 1);
        mem.counts.rules = mem.rules.length;
        writeLocalMemory(mem, getStore());
      }
      return { memory: mem };
    }

    if (cleanSub === 'memory/clear' && method === 'POST') {
      const mem = readLocalMemory(getStore());
      if (body?.scope === 'levels') mem.levels = {};
      else {
        mem.rules = [];
        mem.levels = {};
        mem.recentConversations = [];
      }
      mem.counts = {
        rules: mem.rules.length,
        levels: Object.values(mem.levels).reduce((n, l) => n + (Array.isArray(l) ? l.length : 0), 0),
        conversations: mem.recentConversations.length,
      };
      writeLocalMemory(mem, getStore());
      return { memory: mem };
    }

    if (cleanSub === 'status' && method === 'GET') {
      const st = getStatus();
      if (st.unlocked && st.provider === 'opencode') {
        return {
          ok: false,
          provider: 'opencode',
          model: st.model,
          keyless: true,
          storageMode: 'browser',
          code: 'opencode_requires_server',
          error: 'OpenCode CLI free models run through the local Node server (npm start). Switch to OpenCode API (oc_sk_... key) or OpenRouter on phone.',
        };
      }
      if (st.unlocked && st.provider === 'opencode-api') {
        return st.hasKey
          ? { ok: true, provider: 'opencode-api', opencodeEndpoint: st.opencodeEndpoint, model: st.model, keySource: 'vault', storageMode: 'browser' }
          : { ok: false, provider: 'opencode-api', error: 'Add your OpenCode Console or Go API key (oc_sk_...) in Settings or the Atlas Vault tab.' };
      }
      if (st.unlocked && (st.provider === 'cerebras' || st.provider === 'groq')) {
        return st.hasKey
          ? { ok: true, provider: st.provider, model: st.model, keySource: 'vault', storageMode: 'browser', streaming: true }
          : { ok: false, provider: st.provider, error: `Add your ${providerLabel(st.provider)} free-tier API key in Settings or the Atlas Vault tab.` };
      }
      return st.hasKey
        ? { ok: true, provider: 'openrouter', model: st.model, keySource: 'vault', storageMode: 'browser', streaming: true }
        : { ok: false, provider: 'openrouter', error: st.exists && !st.unlocked ? 'Unlock your browser AI vault to use Ask AI.' : 'Add your API key (Cerebras/Groq free tier or OpenRouter) in Settings or the Atlas Vault tab.' };
    }

    if (cleanSub === 'companion/greet' && method === 'POST') {
      const lang = body?.language || data?.language || DEFAULT_LANGUAGE;
      const curProvider = isUnlocked() ? normalizeProvider(data?.provider) : 'openrouter';
      if (curProvider === 'opencode') {
        return {
          text: buildLocalGreeting({ traderName: data?.traderName || '', language: lang, appContext: body?.appContext || null }),
          provider: 'opencode',
          vaultStatus: getStatus(),
        };
      }
      const hasCurKey = Boolean(isUnlocked() && activeKeyOf(curProvider));
      return {
        text: hasCurKey
          ? buildLocalGreeting({ traderName: data?.traderName || '', language: lang, appContext: body?.appContext || null })
          : (lang === 'hinglish'
            ? `Atlas khol ke Vault mein apni ${providerLabel(curProvider)} API key add karo — ya seedha "15m", "play", "open analytics" bolo (0ms local)!`
            : `Open Atlas Vault to add your ${providerLabel(curProvider)} key — or type instant commands like "15m", "play", "open analytics".`),
        provider: curProvider,
        vaultStatus: getStatus(),
      };
    }

    if (cleanSub === 'companion/checkin' && method === 'POST') {
      const lang = body?.language || data?.language || DEFAULT_LANGUAGE;
      const text = buildLocalCheckIn({
        eventType: body?.eventType || 'idle',
        eventDetail: body?.eventDetail || '',
        traderName: data?.traderName || '',
        language: lang,
        appContext: body?.appContext || null,
      });
      return { text, vaultStatus: getStatus() };
    }

    if (cleanSub === 'companion/chat' && method === 'POST') {
      if (isUnlocked() && normalizeProvider(data?.provider) === 'opencode') {
        throw makeError(
          'OpenCode CLI free models run through the local Backframe Node server (npm start), not the browser-only vault. Switch this vault to OpenCode API (oc_sk_... key) or OpenRouter.',
          503,
          'opencode_requires_server',
        );
      }
      const userText = String(body?.message || '').trim();
      const mem = readLocalMemory(getStore());
      const ctx = body?.appContext || null;
      const lang = body?.language || data?.language || DEFAULT_LANGUAGE;
      const isCasual = CASUAL_CHAT_RE.test(userText);
      const compact = !DEEP_QUERY_RE.test(userText);
      const ctxText = isCasual ? '' : formatAppContext(ctx, { compact });
      const systemPrompt = buildClientCompanionPrompt({
        traderName: data?.traderName || '',
        language: lang,
        notes: isUnlocked() ? data.notes : [],
        rules: mem.rules,
        includeActions: !isCasual,
        ctxText,
        compact,
      });

      const out = await callOpenRouter({
        messages: Array.isArray(body?.messages) ? body.messages : [{ role: 'user', content: userText }],
        systemPrompt,
        preserveActions: !isCasual,
        onToken,
        compact,
      });
      const parsed = parseCompanionActions(out.text);
      const finalActions = parsed.actions || [];
      let finalText = parsed.text;
      if (!finalText) {
        finalText = finalActions.length
          ? (lang === 'en' ? 'Done — updated on your chart.' : 'Ho gaya bhai — chart par update kar diya!')
          : buildLocalGreeting({ traderName: data?.traderName || '', language: lang, appContext: ctx });
      }

      // Persist remember_note rules & AI chart markers into local memory for phone app continuity.
      let memDirty = false;
      const sym = ctx?.chart?.symbol ? String(ctx.chart.symbol).slice(0, 32) : '';
      for (const act of finalActions) {
        if (act.type === 'remember_note' && act.note) {
          mem.rules = [...mem.rules, act.note.slice(0, 240)].slice(-40);
          memDirty = true;
        }
        if (sym && (act.type === 'draw_hline' || act.type === 'draw_circle' || act.type === 'draw_cross' || act.type === 'draw_arrow' || act.type === 'draw_zone')) {
          const list = Array.isArray(mem.levels[sym]) ? mem.levels[sym] : [];
          list.push({
            kind: act.type,
            price: act.price ?? act.top ?? null,
            label: act.label || '',
            ts: Date.now(),
          });
          mem.levels[sym] = list.slice(-24);
          memDirty = true;
        }
      }

      if (isUnlocked()) {
        data.messages = [
          ...data.messages,
          { id: makeId('m'), role: 'user', content: userText, ts: Date.now() },
          { id: makeId('m'), role: 'assistant', content: finalText, model: out.model, actions: finalActions, ts: Date.now() },
        ].slice(-MAX_MESSAGES);
        await persist();
      }
      mem.recentConversations = [...mem.recentConversations, { q: userText.slice(0, 140), a: finalText.slice(0, 220), ts: Date.now() }].slice(-20);
      mem.counts = {
        rules: mem.rules.length,
        levels: Object.values(mem.levels).reduce((n, l) => n + (Array.isArray(l) ? l.length : 0), 0),
        conversations: mem.recentConversations.length,
      };
      if (memDirty || mem.recentConversations.length) writeLocalMemory(mem, getStore());
      return {
        text: finalText,
        model: out.model,
        actions: finalActions,
        vaultStatus: getStatus(),
        notes: isUnlocked() ? [...data.notes] : [],
        memory: mem,
      };
    }

    if (cleanSub === 'chat' && method === 'POST') {
      if (isUnlocked() && normalizeProvider(data?.provider) === 'opencode') {
        throw makeError(
          'OpenCode CLI free models run through the local Backframe Node server (npm start), not the browser-only vault. Switch this vault to OpenCode API (oc_sk_... key) or OpenRouter.',
          503,
          'opencode_requires_server',
        );
      }
      const ctx = body?.context ? `\n\nAnalytics context JSON:\n${JSON.stringify(body.context).slice(0, 8000)}` : '';
      const out = await callOpenRouter({
        messages: Array.isArray(body?.messages) ? body.messages : [],
        systemPrompt: `You are a trading performance analyst inside Backframe. Give direct, evidence-backed feedback using only the provided metrics.${ctx}`,
      });
      return { text: out.text, model: out.model };
    }

    throw makeError('This AI action is not available on static hosting.', 404);
  }

  return { request, getStatus, isUnlocked };
}

const defaultLocalVault = createLocalAiVaultController();
let preferLocalFallback = false;

export function isLocalAiVaultFallbackActive() {
  return preferLocalFallback;
}

const RETRY_SERVER_SUBS = new Set(['vault/status', 'status', 'companion/chat', 'companion/greet']);
export async function aiVaultFetch(sub, { method = 'GET', body, onToken = null } = {}) {
  const cleanSub = String(sub || '').replace(/^\/+|\/+$/g, '');
  const canTryServer = !preferLocalFallback || RETRY_SERVER_SUBS.has(cleanSub);

  if (canTryServer) {
    try {
      const r = await fetch(apiUrl(`api/ai/${cleanSub}`), {
        method,
        credentials: isRemoteServer() ? 'omit' : 'same-origin',
        headers: {
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...getAuthHeaders(),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (FALLBACK_HTTP_STATUSES.has(r.status)) {
        preferLocalFallback = true;
        return await defaultLocalVault.request(cleanSub, { method, body, onToken });
      }
      const data = await r.json().catch(() => null);
      if (!r.ok) {
        const err = new Error(data?.error || `Request failed (${r.status})`);
        err.status = r.status;
        err.code = data?.code;
        throw err;
      }
      preferLocalFallback = false;
      return data ?? {};
    } catch (err) {
      if (err && typeof err.status === 'number') throw err;
      preferLocalFallback = true;
      return await defaultLocalVault.request(cleanSub, { method, body, onToken });
    }
  }

  return await defaultLocalVault.request(cleanSub, { method, body, onToken });
}
