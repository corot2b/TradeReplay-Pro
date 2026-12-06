// Built-in SQLite persistence for TradeReplay Pro user accounts, workspaces,
// drawings, backtest/prop sessions, paper accounts, strategies, journal and executions.

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const safeJson = (val, fallback = null) => {
  if (typeof val !== 'string') return fallback;
  try { return JSON.parse(val); } catch { return fallback; }
};

export class TradeReplayDB {
  constructor(dataDir = null) {
    if (dataDir) mkdirSync(dataDir, { recursive: true });
    this.dbPath = dataDir ? path.join(dataDir, 'tradereplay.db') : ':memory:';
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;');
    this._migrate();
  }

  _migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        email TEXT UNIQUE COLLATE NOCASE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS auth_sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);

      CREATE TABLE IF NOT EXISTS user_kv (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, key)
      );

      CREATE TABLE IF NOT EXISTS backtest_sessions (
        id TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        mode TEXT NOT NULL,
        symbol TEXT NOT NULL,
        tf TEXT NOT NULL,
        balance REAL NOT NULL,
        strategy TEXT,
        description TEXT,
        data_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      );

      CREATE TABLE IF NOT EXISTS strategies (
        id TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        rules TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      );

      CREATE TABLE IF NOT EXISTS journal_entries (
        id TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        pair TEXT,
        note TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        data_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      );

      CREATE TABLE IF NOT EXISTS paper_accounts (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        scope TEXT NOT NULL,
        state_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, scope)
      );

      CREATE TABLE IF NOT EXISTS trade_executions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        scope TEXT NOT NULL,
        order_id TEXT,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL,
        type TEXT NOT NULL,
        qty REAL NOT NULL,
        price REAL,
        sl REAL,
        tp REAL,
        be_r REAL,
        reason TEXT,
        pnl REAL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_exec_user_time ON trade_executions(user_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS ai_memory (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        kind TEXT NOT NULL,
        value_json TEXT NOT NULL,
        importance REAL NOT NULL DEFAULT 0.5,
        source TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, key)
      );

      CREATE TABLE IF NOT EXISTS ai_conversations (
        id TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT,
        messages_json TEXT NOT NULL,
        context_json TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      );
      CREATE INDEX IF NOT EXISTS idx_ai_conv_user_time ON ai_conversations(user_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS ai_observations (
        id TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        dedupe_key TEXT NOT NULL,
        severity TEXT NOT NULL,
        title TEXT NOT NULL,
        detail TEXT,
        evidence_json TEXT,
        created_at INTEGER NOT NULL,
        dismissed INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, id)
      );
      CREATE INDEX IF NOT EXISTS idx_ai_obs_user_time ON ai_observations(user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_ai_obs_dedupe ON ai_observations(user_id, dedupe_key, created_at DESC);

      CREATE TABLE IF NOT EXISTS ai_analyses (
        id TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        session_id TEXT,
        scope TEXT,
        analysis_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      );
      CREATE INDEX IF NOT EXISTS idx_ai_analysis_user_time ON ai_analyses(user_id, created_at DESC);
    `);
  }

  withTx(fn) {
    if (this._inTx) return fn();
    this._inTx = true;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw e;
    } finally {
      this._inTx = false;
    }
  }

  close() {
    try { if (this.db.isOpen) this.db.close(); } catch {}
  }

  // --- Users & Auth Sessions -------------------------------------------------

  findUserByLogin(login) {
    const clean = String(login || '').trim();
    if (!clean) return null;
    return this.db.prepare(
      'SELECT * FROM users WHERE username = ? OR (email IS NOT NULL AND email = ?)'
    ).get(clean, clean) || null;
  }

  findUserById(id) {
    return this.db.prepare('SELECT id, username, email, display_name, created_at, updated_at FROM users WHERE id = ?').get(id) || null;
  }

  createUser({ id, username, email, displayName, passwordHash }) {
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO users (id, username, email, display_name, password_hash, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, username, email || null, displayName || username, passwordHash, now, now);
    return this.findUserById(id);
  }

  createAuthSession({ tokenHash, userId, ttlMs }) {
    const now = Date.now();
    this.db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(now);
    this.db.prepare(`
      INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at, last_seen_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(tokenHash, userId, now, now + ttlMs, now);
  }

  getAuthSession(tokenHash) {
    const now = Date.now();
    const row = this.db.prepare(`
      SELECT s.token_hash, s.user_id, s.expires_at,
             u.id, u.username, u.email, u.display_name, u.created_at
      FROM auth_sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ?
    `).get(tokenHash, now);
    if (!row) return null;
    this.db.prepare('UPDATE auth_sessions SET last_seen_at = ? WHERE token_hash = ?').run(now, tokenHash);
    return row;
  }

  deleteAuthSession(tokenHash) {
    this.db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(tokenHash);
  }

  // --- Domain Data Reads -----------------------------------------------------

  getKvAll(userId) {
    const rows = this.db.prepare('SELECT key, value_json FROM user_kv WHERE user_id = ?').all(userId);
    const out = {};
    for (const r of rows) out[r.key] = safeJson(r.value_json, r.value_json);
    return out;
  }

  listSessions(userId) {
    const rows = this.db.prepare(
      'SELECT data_json FROM backtest_sessions WHERE user_id = ? ORDER BY created_at DESC'
    ).all(userId);
    return rows.map((r) => safeJson(r.data_json)).filter(Boolean);
  }

  getSession(userId, id) {
    const row = this.db.prepare('SELECT data_json FROM backtest_sessions WHERE user_id = ? AND id = ?').get(userId, id);
    return row ? safeJson(row.data_json) : null;
  }

  upsertSession(userId, s) {
    if (!s || !s.id) return null;
    const now = Date.now();
    const createdAt = Number(s.createdAt) || now;
    const updatedAt = Number(s.updatedAt) || now;
    const clean = { ...s, createdAt, updatedAt };
    this.db.prepare(`
      INSERT INTO backtest_sessions (id, user_id, name, mode, symbol, tf, balance, strategy, description, data_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, id) DO UPDATE SET
        name = excluded.name,
        mode = excluded.mode,
        symbol = excluded.symbol,
        tf = excluded.tf,
        balance = excluded.balance,
        strategy = excluded.strategy,
        description = excluded.description,
        data_json = excluded.data_json,
        updated_at = excluded.updated_at
    `).run(
      String(clean.id),
      userId,
      String(clean.name || 'Untitled session').slice(0, 120),
      clean.mode === 'prop' ? 'prop' : 'backtest',
      String(clean.symbol || 'YAHOO:GC=F').slice(0, 64),
      String(clean.tf || '15m').slice(0, 16),
      Number(clean.balance) || 50000,
      String(clean.strategy || '').slice(0, 200),
      String(clean.description || '').slice(0, 500),
      JSON.stringify(clean),
      createdAt,
      updatedAt,
    );
    return clean;
  }

  deleteSession(userId, id) {
    const info = this.db.prepare('DELETE FROM backtest_sessions WHERE user_id = ? AND id = ?').run(userId, id);
    return info.changes > 0;
  }

  listStrategies(userId) {
    return this.db.prepare(
      'SELECT id, name, rules, updated_at AS updatedAt FROM strategies WHERE user_id = ? ORDER BY updated_at DESC'
    ).all(userId).map((r) => ({ id: r.id, name: r.name, rules: r.rules, updatedAt: r.updatedAt }));
  }

  upsertStrategy(userId, st) {
    if (!st || !st.id) return null;
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO strategies (id, user_id, name, rules, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id, id) DO UPDATE SET name = excluded.name, rules = excluded.rules, updated_at = excluded.updated_at
    `).run(String(st.id), userId, String(st.name || 'Strategy').slice(0, 120), String(st.rules || '').slice(0, 2000), now);
    return { id: String(st.id), name: String(st.name || 'Strategy'), rules: String(st.rules || ''), updatedAt: now };
  }

  deleteStrategy(userId, id) {
    const info = this.db.prepare('DELETE FROM strategies WHERE user_id = ? AND id = ?').run(userId, id);
    return info.changes > 0;
  }

  listJournal(userId) {
    const rows = this.db.prepare(
      'SELECT data_json FROM journal_entries WHERE user_id = ? ORDER BY created_at DESC'
    ).all(userId);
    return rows.map((r) => safeJson(r.data_json)).filter(Boolean);
  }

  upsertJournal(userId, entry) {
    if (!entry || !entry.id) return null;
    const now = Date.now();
    const createdAt = Number(entry.at ?? entry.createdAt) || now;
    const tags = Array.isArray(entry.tags) ? entry.tags.map((x) => String(x).trim()).filter(Boolean).slice(0, 12) : [];
    const clean = { ...entry, id: String(entry.id), at: createdAt, tags };
    this.db.prepare(`
      INSERT INTO journal_entries (id, user_id, pair, note, tags_json, data_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, id) DO UPDATE SET
        pair = excluded.pair,
        note = excluded.note,
        tags_json = excluded.tags_json,
        data_json = excluded.data_json,
        updated_at = excluded.updated_at
    `).run(
      clean.id,
      userId,
      String(clean.pair || '').slice(0, 64),
      String(clean.note || '').slice(0, 4000),
      JSON.stringify(tags),
      JSON.stringify(clean),
      createdAt,
      now,
    );
    return clean;
  }

  deleteJournal(userId, id) {
    const info = this.db.prepare('DELETE FROM journal_entries WHERE user_id = ? AND id = ?').run(userId, id);
    return info.changes > 0;
  }

  getPaperAccount(userId, scope = 'live') {
    const row = this.db.prepare('SELECT state_json FROM paper_accounts WHERE user_id = ? AND scope = ?').get(userId, scope);
    return row ? safeJson(row.state_json) : null;
  }

  savePaperAccount(userId, scope, state) {
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO paper_accounts (user_id, scope, state_json, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id, scope) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at
    `).run(userId, String(scope || 'live'), JSON.stringify(state), now);
  }

  listPaperAccounts(userId) {
    const rows = this.db.prepare('SELECT scope, state_json FROM paper_accounts WHERE user_id = ?').all(userId);
    const out = {};
    for (const r of rows) out[r.scope] = safeJson(r.state_json);
    return out;
  }

  recordExecutions(userId, scope, rows = []) {
    if (!rows.length) return;
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO trade_executions (id, user_id, scope, order_id, symbol, side, type, qty, price, sl, tp, be_r, reason, pnl, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const now = Date.now();
    for (const x of rows) {
      stmt.run(
        String(x.id),
        userId,
        String(scope || 'live'),
        x.orderId ?? null,
        String(x.symbol),
        String(x.side),
        String(x.type || 'fill'),
        Number(x.qty) || 0,
        Number.isFinite(Number(x.price)) ? Number(x.price) : null,
        Number.isFinite(Number(x.sl)) ? Number(x.sl) : null,
        Number.isFinite(Number(x.tp)) ? Number(x.tp) : null,
        Number.isFinite(Number(x.beR)) ? Number(x.beR) : null,
        x.reason ? String(x.reason) : null,
        Number.isFinite(Number(x.pnl)) ? Number(x.pnl) : null,
        Number(x.createdAt) || now,
      );
    }
  }

  listExecutions(userId, limit = 200) {
    return this.db.prepare(
      'SELECT * FROM trade_executions WHERE user_id = ? ORDER BY created_at DESC LIMIT ?'
    ).all(userId, Math.max(1, Math.min(1000, Number(limit) || 200)));
  }

  // --- AI Assistant: memory, conversations, observations, analyses -----------

  listAIMemory(userId) {
    return this.db.prepare(
      'SELECT key, kind, value_json, importance, source, created_at AS createdAt, updated_at AS updatedAt FROM ai_memory WHERE user_id = ? ORDER BY importance DESC, updated_at DESC'
    ).all(userId).map((r) => ({
      key: r.key,
      kind: r.kind,
      value: safeJson(r.value_json, null),
      importance: r.importance,
      source: r.source,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
  }

  getAIMemory(userId, key) {
    const r = this.db.prepare(
      'SELECT key, kind, value_json, importance, source, created_at AS createdAt, updated_at AS updatedAt FROM ai_memory WHERE user_id = ? AND key = ?'
    ).get(userId, String(key));
    if (!r) return null;
    return { key: r.key, kind: r.kind, value: safeJson(r.value_json, null), importance: r.importance, source: r.source, createdAt: r.createdAt, updatedAt: r.updatedAt };
  }

  upsertAIMemory(userId, mem = {}) {
    const key = String(mem.key || '').trim().slice(0, 120);
    if (!key) return null;
    const now = Date.now();
    const kind = ['profile', 'rule', 'behaviour', 'correction', 'outcome', 'note'].includes(mem.kind) ? mem.kind : 'note';
    const importance = Math.max(0, Math.min(1, Number(mem.importance) || 0.5));
    const value = mem.value === undefined ? null : mem.value;
    this.db.prepare(`
      INSERT INTO ai_memory (user_id, key, kind, value_json, importance, source, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, key) DO UPDATE SET
        kind = excluded.kind,
        value_json = excluded.value_json,
        importance = excluded.importance,
        source = excluded.source,
        updated_at = excluded.updated_at
    `).run(userId, key, kind, JSON.stringify(value), importance, mem.source ? String(mem.source).slice(0, 200) : null, now, now);
    return this.getAIMemory(userId, key);
  }

  deleteAIMemory(userId, key) {
    const info = this.db.prepare('DELETE FROM ai_memory WHERE user_id = ? AND key = ?').run(userId, String(key));
    return info.changes > 0;
  }

  clearAIMemory(userId) {
    const info = this.db.prepare('DELETE FROM ai_memory WHERE user_id = ?').run(userId);
    return info.changes;
  }

  listAIConversations(userId, limit = 40) {
    return this.db.prepare(
      'SELECT id, title, created_at AS createdAt, updated_at AS updatedAt FROM ai_conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?'
    ).all(userId, Math.max(1, Math.min(200, Number(limit) || 40)));
  }

  getAIConversation(userId, id) {
    const r = this.db.prepare(
      'SELECT id, title, messages_json, context_json, created_at AS createdAt, updated_at AS updatedAt FROM ai_conversations WHERE user_id = ? AND id = ?'
    ).get(userId, String(id));
    if (!r) return null;
    return {
      id: r.id,
      title: r.title,
      messages: safeJson(r.messages_json, []),
      context: safeJson(r.context_json, null),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }

  upsertAIConversation(userId, conv = {}) {
    const id = String(conv.id || '').slice(0, 80);
    if (!id) return null;
    const now = Date.now();
    const messages = Array.isArray(conv.messages) ? conv.messages.slice(-120) : [];
    this.db.prepare(`
      INSERT INTO ai_conversations (id, user_id, title, messages_json, context_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, id) DO UPDATE SET
        title = excluded.title,
        messages_json = excluded.messages_json,
        context_json = excluded.context_json,
        updated_at = excluded.updated_at
    `).run(
      id, userId,
      String(conv.title || 'Conversation').slice(0, 160),
      JSON.stringify(messages),
      JSON.stringify(conv.context ?? null),
      Number(conv.createdAt) || now,
      now,
    );
    return { id };
  }

  deleteAIConversation(userId, id) {
    const info = this.db.prepare('DELETE FROM ai_conversations WHERE user_id = ? AND id = ?').run(userId, String(id));
    return info.changes > 0;
  }

  listAIObservations(userId, limit = 50, { dismissed = null } = {}) {
    const cap = Math.max(1, Math.min(500, Number(limit) || 50));
    const rows = dismissed === null
      ? this.db.prepare(
        'SELECT id, kind, dedupe_key AS dedupeKey, severity, title, detail, evidence_json, created_at AS createdAt, dismissed FROM ai_observations WHERE user_id = ? ORDER BY created_at DESC LIMIT ?'
      ).all(userId, cap)
      : this.db.prepare(
        'SELECT id, kind, dedupe_key AS dedupeKey, severity, title, detail, evidence_json, created_at AS createdAt, dismissed FROM ai_observations WHERE user_id = ? AND dismissed = ? ORDER BY created_at DESC LIMIT ?'
      ).all(userId, dismissed ? 1 : 0, cap);
    return rows.map((r) => ({
      id: r.id, kind: r.kind, dedupeKey: r.dedupeKey, severity: r.severity,
      title: r.title, detail: r.detail, evidence: safeJson(r.evidence_json, null),
      createdAt: r.createdAt, dismissed: !!r.dismissed,
    }));
  }

  addAIObservation(userId, obs = {}) {
    const id = String(obs.id || `obs_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`);
    const kind = String(obs.kind || 'note').slice(0, 60);
    const dedupeKey = String(obs.dedupeKey || kind).slice(0, 200);
    const now = Date.now();
    const cooldown = Math.max(0, Number(obs.cooldownMs) || 0);
    if (cooldown > 0) {
      const last = this.db.prepare(
        'SELECT created_at FROM ai_observations WHERE user_id = ? AND dedupe_key = ? ORDER BY created_at DESC LIMIT 1'
      ).get(userId, dedupeKey);
      if (last && now - last.created_at < cooldown) return { deduped: true, id: null };
    }
    this.db.prepare(`
      INSERT INTO ai_observations (id, user_id, kind, dedupe_key, severity, title, detail, evidence_json, created_at, dismissed)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
    `).run(
      id, userId, kind, dedupeKey,
      ['info', 'notice', 'warning', 'critical'].includes(obs.severity) ? obs.severity : 'info',
      String(obs.title || '').slice(0, 200),
      obs.detail ? String(obs.detail).slice(0, 2000) : null,
      JSON.stringify(obs.evidence ?? null),
      now,
    );
    return { deduped: false, id };
  }

  dismissAIObservation(userId, id) {
    const info = this.db.prepare('UPDATE ai_observations SET dismissed = 1 WHERE user_id = ? AND id = ?').run(userId, String(id));
    return info.changes > 0;
  }

  clearAIObservations(userId) {
    const info = this.db.prepare('DELETE FROM ai_observations WHERE user_id = ?').run(userId);
    return info.changes;
  }

  listAIAnalyses(userId, limit = 20) {
    return this.db.prepare(
      'SELECT id, session_id AS sessionId, scope, analysis_json, created_at AS createdAt FROM ai_analyses WHERE user_id = ? ORDER BY created_at DESC LIMIT ?'
    ).all(userId, Math.max(1, Math.min(100, Number(limit) || 20))).map((r) => ({
      id: r.id, sessionId: r.sessionId, scope: r.scope, analysis: safeJson(r.analysis_json, null), createdAt: r.createdAt,
    }));
  }

  addAIAnalysis(userId, entry = {}) {
    const id = String(entry.id || `ana_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`);
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO ai_analyses (id, user_id, session_id, scope, analysis_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      id, userId,
      entry.sessionId ? String(entry.sessionId).slice(0, 80) : null,
      entry.scope ? String(entry.scope).slice(0, 60) : null,
      JSON.stringify(entry.analysis ?? null),
      now,
    );
    return { id, createdAt: now };
  }

  deleteAIAnalysis(userId, id) {
    const info = this.db.prepare('DELETE FROM ai_analyses WHERE user_id = ? AND id = ?').run(userId, String(id));
    return info.changes > 0;
  }

  // --- Atomic Bootstrap & Full Sync ------------------------------------------

  getBootstrap(userId) {
    return {
      user: this.findUserById(userId),
      kv: this.getKvAll(userId),
      sessions: this.listSessions(userId),
      strategies: this.listStrategies(userId),
      journal: this.listJournal(userId),
      paper: this.listPaperAccounts(userId),
      executions: this.listExecutions(userId, 100),
    };
  }

  syncSnapshot(userId, payload) {
    if (!payload || typeof payload !== 'object') return;
    const now = Date.now();
    this.withTx(() => {
      if (payload.kv && typeof payload.kv === 'object') {
        const upKv = this.db.prepare(`
          INSERT INTO user_kv (user_id, key, value_json, updated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(user_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
        `);
        for (const [k, v] of Object.entries(payload.kv)) {
          if (!k || k.length > 200) continue;
          upKv.run(userId, k, JSON.stringify(v), now);
        }
      }
      if (Array.isArray(payload.deletedKeys) && payload.deletedKeys.length) {
        const delKv = this.db.prepare('DELETE FROM user_kv WHERE user_id = ? AND key = ?');
        for (const k of payload.deletedKeys) {
          if (typeof k === 'string' && k) delKv.run(userId, k);
        }
      }
      if (Array.isArray(payload.sessions)) {
        this.db.prepare('DELETE FROM backtest_sessions WHERE user_id = ?').run(userId);
        for (const s of payload.sessions) this.upsertSession(userId, s);
      }
      if (Array.isArray(payload.strategies)) {
        this.db.prepare('DELETE FROM strategies WHERE user_id = ?').run(userId);
        for (const st of payload.strategies) this.upsertStrategy(userId, st);
      }
      if (Array.isArray(payload.journal)) {
        this.db.prepare('DELETE FROM journal_entries WHERE user_id = ?').run(userId);
        for (const j of payload.journal) this.upsertJournal(userId, j);
      }
      if (payload.paper && typeof payload.paper === 'object') {
        for (const [scope, st] of Object.entries(payload.paper)) {
          if (st && typeof st === 'object') this.savePaperAccount(userId, scope, st);
        }
      }
    });
  }
}
