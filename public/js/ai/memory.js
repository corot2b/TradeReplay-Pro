// Long-term memory, as the panel sees it.
//
// The server is the store; this module caches it, ranks what is relevant to the current
// question, and formats it for the model. Rules remember which strategy they belong to, so a
// rule written for one strategy is marked stale (not silently applied) after the trader switches.

import * as api from './client.js';

const KIND_ORDER = { profile: 0, rule: 1, behaviour: 2, correction: 3, outcome: 4, note: 5 };

export class AIMemory {
  constructor() {
    this.items = [];
    this.loaded = false;
    this.loading = null;
    this.error = null;
  }

  async load({ force = false } = {}) {
    if (this.loading) return this.loading;
    if (this.loaded && !force) return this.items;
    this.loading = api.listMemory()
      .then((items) => { this.items = items; this.loaded = true; this.error = null; return items; })
      .catch((e) => { this.error = e.message; this.items = []; return this.items; })
      .finally(() => { this.loading = null; });
    return this.loading;
  }

  get(key) { return this.items.find((m) => m.key === key) || null; }

  byKind(kind) { return this.items.filter((m) => m.kind === kind); }

  async upsert(memory) {
    const saved = await api.saveMemory(memory);
    const i = this.items.findIndex((m) => m.key === saved.key);
    if (i >= 0) this.items[i] = saved; else this.items.push(saved);
    this.items.sort((a, b) => (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) || b.importance - a.importance);
    return saved;
  }

  async remove(key) {
    await api.deleteMemory(key);
    this.items = this.items.filter((m) => m.key !== key);
  }

  async clear() {
    await api.clearMemory();
    this.items = [];
  }

  /** Ranked memories for a question: keyword overlap + kind weight + recency. */
  relevant(text, limit = 8) {
    const words = String(text || '').toLowerCase().match(/[a-z0-9]{3,}/g) || [];
    const now = Date.now();
    const scored = this.items.map((m) => {
      const hay = `${m.key} ${m.kind} ${JSON.stringify(m.value ?? '')}`.toLowerCase();
      let score = (m.importance ?? 0.5) * 2;
      for (const w of words) if (hay.includes(w)) score += 1.5;
      const ageDays = Math.max(0, now - (m.updatedAt || now)) / 86400000;
      score += Math.max(0, 1 - ageDays / 90);
      if (m.kind === 'profile' || m.kind === 'correction') score += 0.5;
      return { m, score };
    });
    return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((x) => x.m);
  }

  /** Memories to send with one request, already labelled for staleness. */
  promptItems({ strategy = null, query = '', limit = 10 } = {}) {
    const picked = query ? this.relevant(query, limit) : [...this.items]
      .sort((a, b) => (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) || b.importance - a.importance)
      .slice(0, limit);
    const strategyKey = strategy?.id || strategy?.name || null;
    return picked.map((m) => {
      const ruleStrategy = m.kind === 'rule' ? (m.value?.strategyId || m.value?.strategyName || null) : null;
      return {
        key: m.key,
        kind: m.kind,
        value: m.value,
        importance: m.importance,
        updatedAt: m.updatedAt ? new Date(m.updatedAt).toISOString().slice(0, 10) : null,
        stale: !!(ruleStrategy && strategyKey && ruleStrategy !== strategyKey),
      };
    });
  }
}

export const memory = new AIMemory();
