// Thin client for the server-side AI service (/api/ai/*).
//
// The model lives behind the TradeReplay server; the browser never sees its endpoint or key.
// Every call is same-origin and carries the app's X-TradeReplay header. When the server has no
// model connected it answers 503, and this client surfaces that state instead of inventing text.

import { apiUrl } from '../env.js';

export class AIRequestError extends Error {
  constructor(status, code, message, detail = null) {
    super(message);
    this.name = 'AIRequestError';
    this.status = status;
    this.code = code;
    this.detail = detail;
  }

  get offline() { return this.status === 503 || this.code === 'model_offline' || this.code === 'ai_disabled'; }
}

let statusCache = null;
let statusAt = 0;

async function request(path, { method = 'GET', body, signal, keepalive = false } = {}) {
  let res;
  try {
    res = await fetch(apiUrl(`api/ai/${path}`), {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      keepalive,
      signal,
      headers: {
        'X-TradeReplay': '1',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    throw new AIRequestError(0, 'network', 'The AI server could not be reached.', e?.message || null);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new AIRequestError(res.status, data.code || 'ai_error', data.error || `The AI request failed (${res.status}).`, data.detail ?? null);
  }
  return data;
}

/** True when this deployment even has the backend (a static site has no /api/ai). */
export async function isAssistantAvailable() {
  try {
    const st = await getStatus();
    return st && st.host !== undefined;
  } catch (e) {
    return !(e instanceof AIRequestError && (e.code === 'ai_disabled' || e.status === 404));
  }
}

export async function getStatus({ force = false } = {}) {
  if (!force && statusCache && Date.now() - statusAt < 10000) return statusCache;
  try {
    const st = await request('status');
    statusCache = st;
    statusAt = Date.now();
    return st;
  } catch (e) {
    statusCache = {
      ok: false,
      provider: null,
      model: null,
      modelPresent: false,
      capabilities: { text: false, image: false, audio: false },
      error: e.code === 'ai_disabled' ? 'The AI service is not configured on this server.' : (e.message || 'The AI model is offline.'),
      code: e.code || null,
    };
    statusAt = Date.now();
    return statusCache;
  }
}

export const clearStatusCache = () => { statusCache = null; statusAt = 0; };

/** Chat with optional chart context and a chart screenshot (data URL). */
export function chat({ messages, context = null, image = null, temperature = 0.35, systemExtra = null, signal } = {}) {
  return request('chat', {
    method: 'POST',
    body: { messages, context, image, temperature, systemExtra },
    signal,
  });
}

/** Structured chart analysis, validated server-side against the schema. */
export function analyze({ context, image = null, question = 'Analyse the current chart.', signal } = {}) {
  return request('analyze', { method: 'POST', body: { context, image, question }, signal });
}

// --- memory -----------------------------------------------------------------

export async function listMemory() {
  const out = await request('memory');
  return Array.isArray(out.memory) ? out.memory : [];
}

export async function saveMemory(memory) {
  const out = await request('memory', { method: 'POST', body: memory });
  return out.memory;
}

export async function deleteMemory(key) {
  return request(`memory/${encodeURIComponent(key)}`, { method: 'DELETE' });
}

export async function clearMemory() {
  return request('memory', { method: 'DELETE' });
}

// --- conversations -----------------------------------------------------------

export async function listConversations(limit = 40) {
  const out = await request(`conversations?limit=${encodeURIComponent(limit)}`);
  return Array.isArray(out.conversations) ? out.conversations : [];
}

export async function getConversation(id) {
  const out = await request(`conversations/${encodeURIComponent(id)}`);
  return out.conversation || null;
}

export async function saveConversation(conversation) {
  return request('conversations', { method: 'POST', body: conversation });
}

export async function deleteConversation(id) {
  return request(`conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// --- observations ------------------------------------------------------------

export async function listObservations({ limit = 50, dismissed = null } = {}) {
  const qs = new URLSearchParams({ limit: String(limit) });
  if (dismissed !== null) qs.set('dismissed', dismissed ? '1' : '0');
  const out = await request(`observations?${qs}`);
  return Array.isArray(out.observations) ? out.observations : [];
}

export async function addObservation(observation) {
  return request('observations', { method: 'POST', body: observation });
}

export async function dismissObservation(id) {
  return request(`observations/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function clearObservations() {
  return request('observations', { method: 'DELETE' });
}

// --- analyses ----------------------------------------------------------------

export async function listAnalyses(limit = 20) {
  const out = await request(`analyses?limit=${encodeURIComponent(limit)}`);
  return Array.isArray(out.analyses) ? out.analyses : [];
}

export async function saveAnalysis(analysis) {
  return request('analyses', { method: 'POST', body: analysis });
}
