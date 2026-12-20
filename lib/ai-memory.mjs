// Persistent human-readable AI Memory Folder (<memoryDir>/).
// Stores Atlas's coaching profile, learned trading rules, key chart levels/markers,
// and a rolling Q&A digest across sessions. NEVER stores API keys or passcodes.

import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const MAX_RULES = 50;
const MAX_LEVELS_PER_SYMBOL = 10;
const MAX_SYMBOLS = 20;
const MAX_CONVERSATIONS = 40;

const SECRET_PATTERNS = [
  /sk-or-v1-[A-Za-z0-9_-]{8,}/g,
  /sk-[A-Za-z0-9_-]{16,}/g,
  /AIza[0-9A-Za-z_-]{20,}/g,
  /Bearer\s+[A-Za-z0-9._-]{16,}/gi,
];

export function redactSecrets(input = '') {
  let s = String(input ?? '');
  for (const re of SECRET_PATTERNS) s = s.replace(re, '[REDACTED]');
  return s;
}

const cleanOneLine = (val, max = 260) =>
  redactSecrets(val).replace(/\s+/g, ' ').trim().slice(0, max);

const isoDate = (ts = Date.now()) => {
  try { return new Date(ts).toISOString().slice(0, 10); } catch { return ''; }
};

const isoStamp = (ts = Date.now()) => {
  try { return new Date(ts).toISOString().slice(0, 16).replace('T', ' '); } catch { return ''; }
};

function safeRead(file, fallback = '') {
  try { return existsSync(file) ? readFileSync(file, 'utf8') : fallback; } catch { return fallback; }
}

function safeJson(file, fallback) {
  try {
    if (!existsSync(file)) return fallback;
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export class AIMemoryStore {
  constructor({ memoryDir = null } = {}) {
    this.memoryDir = memoryDir ? path.resolve(memoryDir) : null;
    this.files = this.memoryDir ? {
      index: path.join(this.memoryDir, 'INDEX.md'),
      profile: path.join(this.memoryDir, 'profile.md'),
      rules: path.join(this.memoryDir, 'rules.md'),
      levels: path.join(this.memoryDir, 'levels.json'),
      conversations: path.join(this.memoryDir, 'conversations.md'),
    } : null;

    // Fast in-memory cache so chat prompts never stall on repeated disk parsing.
    this._state = {
      profile: { traderName: '', language: 'auto', style: '', updatedAt: null },
      rules: [],
      levels: {},
      conversations: [],
    };
    if (this.memoryDir) {
      this._ensureDir();
      this._loadFromDisk();
      this._writeIndex();
    }
  }

  _ensureDir() {
    if (!this.memoryDir) return;
    mkdirSync(this.memoryDir, { recursive: true });
    if (!existsSync(this.files.profile)) {
      this._writeProfile();
    }
    if (!existsSync(this.files.rules)) {
      writeFileSync(this.files.rules, '# Atlas Trading Rules & Lessons\n\n_Rules learned from coaching conversations appear here._\n', 'utf8');
    }
    if (!existsSync(this.files.levels)) {
      writeFileSync(this.files.levels, '{}\n', 'utf8');
    }
    if (!existsSync(this.files.conversations)) {
      writeFileSync(this.files.conversations, '# Atlas Conversation Digest\n\n_Compact summaries of recent Q&A exchanges (no secrets stored)._\n', 'utf8');
    }
  }

  _loadFromDisk() {
    if (!this.memoryDir) return;
    // profile.md
    const profText = safeRead(this.files.profile);
    const nameM = profText.match(/^- Trader Name:[ \t]*(.*)$/m);
    const langM = profText.match(/^- Language:[ \t]*(.*)$/m);
    const styleM = profText.match(/^- Style:[ \t]*(.*)$/m);
    this._state.profile = {
      traderName: cleanOneLine(nameM?.[1] || '', 48),
      language: ['auto', 'hinglish', 'en'].includes((langM?.[1] || '').trim()) ? (langM[1] || '').trim() : 'auto',
      style: cleanOneLine(styleM?.[1] || '', 120),
      updatedAt: null,
    };

    // rules.md
    const rulesText = safeRead(this.files.rules);
    const parsedRules = [];
    for (const line of rulesText.split('\n')) {
      const m = line.match(/^-\s+(?:\[(\d{4}-\d{2}-\d{2})\]\s+)?(.+)$/);
      if (!m) continue;
      const text = cleanOneLine(m[2], 320);
      if (text) parsedRules.push({ date: m[1] || isoDate(), text });
    }
    this._state.rules = parsedRules.slice(-MAX_RULES);

    // levels.json
    const lvls = safeJson(this.files.levels, {});
    const cleanLvls = {};
    for (const [sym, arr] of Object.entries(lvls).slice(0, MAX_SYMBOLS)) {
      if (!Array.isArray(arr)) continue;
      cleanLvls[String(sym).toUpperCase().slice(0, 32)] = arr
        .filter((x) => x && Number.isFinite(Number(x.price)))
        .slice(-MAX_LEVELS_PER_SYMBOL);
    }
    this._state.levels = cleanLvls;

    // conversations.md
    const convText = safeRead(this.files.conversations);
    const entries = [];
    const blocks = convText.split(/\n###\s+/).slice(1);
    for (const b of blocks) {
      const lines = b.trim().split('\n');
      const head = lines[0] || '';
      const qLine = lines.find((l) => l.startsWith('- Q:')) || '';
      const aLine = lines.find((l) => l.startsWith('- A:')) || '';
      if (qLine || aLine) {
        entries.push({
          stamp: head.trim(),
          q: cleanOneLine(qLine.replace(/^- Q:\s*/, ''), 180),
          a: cleanOneLine(aLine.replace(/^- A:\s*/, ''), 240),
        });
      }
    }
    this._state.conversations = entries.slice(-MAX_CONVERSATIONS);
  }

  _writeProfile() {
    if (!this.memoryDir) return;
    const p = this._state.profile;
    const md = [
      '# Trader Profile',
      '',
      `- Trader Name: ${p.traderName || ''}`,
      `- Language: ${p.language || 'auto'}`,
      `- Style: ${p.style || ''}`,
      `- Updated: ${isoStamp()}`,
      '',
    ].join('\n');
    writeFileSync(this.files.profile, md, 'utf8');
  }

  _writeRules() {
    if (!this.memoryDir) return;
    const lines = [
      '# Atlas Trading Rules & Lessons',
      '',
      ...this._state.rules.map((r) => `- [${r.date || isoDate()}] ${r.text}`),
      '',
    ];
    writeFileSync(this.files.rules, lines.join('\n'), 'utf8');
  }

  _writeLevels() {
    if (!this.memoryDir) return;
    writeFileSync(this.files.levels, `${JSON.stringify(this._state.levels, null, 2)}\n`, 'utf8');
  }

  _writeConversations() {
    if (!this.memoryDir) return;
    const lines = ['# Atlas Conversation Digest', ''];
    for (const e of this._state.conversations) {
      lines.push(`### ${e.stamp}`);
      if (e.q) lines.push(`- Q: ${e.q}`);
      if (e.a) lines.push(`- A: ${e.a}`);
      lines.push('');
    }
    writeFileSync(this.files.conversations, lines.join('\n'), 'utf8');
  }

  _writeIndex() {
    if (!this.memoryDir) return;
    const symKeys = Object.keys(this._state.levels);
    const md = [
      '# Atlas Memory Index',
      '',
      `- Folder: \`memory/\``,
      `- Rules saved: ${this._state.rules.length}`,
      `- Symbols tracked: ${symKeys.length}${symKeys.length ? ` (${symKeys.join(', ')})` : ''}`,
      `- Recent Q&A summaries: ${this._state.conversations.length}`,
      `- Last updated: ${isoStamp()}`,
      '',
      'Files: `profile.md`, `rules.md`, `levels.json`, `conversations.md`.',
      '_API keys and vault passcodes are never stored in this folder._',
      '',
    ].join('\n');
    writeFileSync(this.files.index, md, 'utf8');
  }

  updateProfile({ traderName, language, style } = {}) {
    let changed = false;
    if (typeof traderName === 'string' && cleanOneLine(traderName, 48) !== this._state.profile.traderName) {
      this._state.profile.traderName = cleanOneLine(traderName, 48);
      changed = true;
    }
    if (['auto', 'hinglish', 'en'].includes(language) && language !== this._state.profile.language) {
      this._state.profile.language = language;
      changed = true;
    }
    if (typeof style === 'string' && cleanOneLine(style, 120) !== this._state.profile.style) {
      this._state.profile.style = cleanOneLine(style, 120);
      changed = true;
    }
    if (changed) {
      this._state.profile.updatedAt = Date.now();
      this._writeProfile();
      this._writeIndex();
    }
    return this._state.profile;
  }

  addRule(text) {
    const clean = cleanOneLine(text, 320);
    if (!clean) return null;
    if (this._state.rules.some((r) => r.text.toLowerCase() === clean.toLowerCase())) {
      return this._state.rules.find((r) => r.text.toLowerCase() === clean.toLowerCase());
    }
    const item = { date: isoDate(), text: clean };
    this._state.rules = [...this._state.rules, item].slice(-MAX_RULES);
    this._writeRules();
    this._writeIndex();
    return item;
  }

  removeRule(textOrIndex) {
    if (typeof textOrIndex === 'number' && Number.isInteger(textOrIndex)) {
      if (textOrIndex < 0 || textOrIndex >= this._state.rules.length) return false;
      this._state.rules.splice(textOrIndex, 1);
    } else {
      const needle = cleanOneLine(textOrIndex, 320).toLowerCase();
      const before = this._state.rules.length;
      this._state.rules = this._state.rules.filter((r) => r.text.toLowerCase() !== needle);
      if (this._state.rules.length === before) return false;
    }
    this._writeRules();
    this._writeIndex();
    return true;
  }

  recordLevel({ symbol, tf = '', kind = 'level', price, label = '' } = {}) {
    const sym = String(symbol || '').trim().toUpperCase().slice(0, 32);
    const px = Number(price);
    if (!sym || !Number.isFinite(px) || px <= 0) return null;
    const list = this._state.levels[sym] || [];
    const entry = {
      kind: cleanOneLine(kind, 20),
      tf: cleanOneLine(tf, 10),
      price: Number(px.toPrecision(8)),
      label: cleanOneLine(label, 50),
      date: isoDate(),
    };
    const next = [...list.filter((x) => !(x.kind === entry.kind && Math.abs(x.price - entry.price) / entry.price < 0.0005)), entry]
      .slice(-MAX_LEVELS_PER_SYMBOL);
    this._state.levels[sym] = next;
    const keys = Object.keys(this._state.levels);
    if (keys.length > MAX_SYMBOLS) delete this._state.levels[keys[0]];
    this._writeLevels();
    this._writeIndex();
    return entry;
  }

  recordExchange({ userText = '', assistantText = '', symbol = '', tf = '' } = {}) {
    const q = cleanOneLine(userText, 180);
    const a = cleanOneLine(assistantText, 240);
    if (!q && !a) return null;
    const ctxTag = symbol ? ` (${String(symbol).split(':').pop()}${tf ? ` ${tf}` : ''})` : '';
    const entry = { stamp: `${isoStamp()}${ctxTag}`, q, a };
    this._state.conversations = [...this._state.conversations, entry].slice(-MAX_CONVERSATIONS);
    this._writeConversations();
    this._writeIndex();
    return entry;
  }

  clear(scope = 'all') {
    if (scope === 'rules' || scope === 'all') {
      this._state.rules = [];
      this._writeRules();
    }
    if (scope === 'levels' || scope === 'all') {
      this._state.levels = {};
      this._writeLevels();
    }
    if (scope === 'conversations' || scope === 'all') {
      this._state.conversations = [];
      this._writeConversations();
    }
    this._writeIndex();
    return this.getSnapshot();
  }

  /** Fast, bounded memory summary injected into Atlas system prompt (~<900 chars). */
  getCompactPromptBlock({ symbol = '' } = {}) {
    const parts = [];
    const rules = this._state.rules.slice(-8);
    if (rules.length) {
      parts.push(`Saved Memory Rules:\n${rules.map((r) => `- ${r.text}`).join('\n')}`);
    }
    const symKey = String(symbol || '').trim().toUpperCase();
    const symShort = symKey.split(':').pop();
    const levelList = this._state.levels[symKey] || (symShort ? Object.entries(this._state.levels).find(([k]) => k.endsWith(symShort))?.[1] : null);
    if (Array.isArray(levelList) && levelList.length) {
      parts.push(`Remembered Levels (${symShort || symKey}): ${levelList.slice(-5).map((l) => `${l.kind}:${l.price}${l.label ? `(${l.label})` : ''}`).join(', ')}`);
    }
    const conv = this._state.conversations.slice(-2);
    if (conv.length) {
      parts.push(`Recent Memory:\n${conv.map((c) => `- Q: ${c.q.slice(0, 80)} -> ${c.a.slice(0, 100)}`).join('\n')}`);
    }
    return parts.join('\n').slice(0, 1000);
  }

  getSnapshot() {
    let files = [];
    if (this.memoryDir && existsSync(this.memoryDir)) {
      try {
        files = readdirSync(this.memoryDir).sort().map((name) => {
          const st = statSync(path.join(this.memoryDir, name));
          return { name, bytes: st.size };
        });
      } catch { /* ignore */ }
    }
    return {
      dirName: 'memory/',
      persistent: Boolean(this.memoryDir),
      files,
      profile: this._state.profile,
      rules: this._state.rules,
      levels: this._state.levels,
      recentConversations: this._state.conversations.slice(-12),
      counts: {
        rules: this._state.rules.length,
        symbols: Object.keys(this._state.levels).length,
        conversations: this._state.conversations.length,
      },
    };
  }
}

export function createAIMemory(opts = {}) {
  return new AIMemoryStore(opts);
}
