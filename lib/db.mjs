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
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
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
      CREATE INDEX IF NOT EXISTS idx_sessions_user_updated ON backtest_sessions(user_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_journal_user_time ON journal_entries(user_id, created_at DESC);
    `);
    const cols = new Set(this.db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
    if (!cols.has('avatar_url')) this.db.exec('ALTER TABLE users ADD COLUMN avatar_url TEXT');
    if (!cols.has('timezone')) this.db.exec("ALTER TABLE users ADD COLUMN timezone TEXT DEFAULT 'UTC'");
    if (!cols.has('delete_scheduled_at')) this.db.exec('ALTER TABLE users ADD COLUMN delete_scheduled_at INTEGER');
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

  purgeExpiredDeletions(now = Date.now()) {
    this.db.prepare('DELETE FROM users WHERE delete_scheduled_at IS NOT NULL AND delete_scheduled_at <= ?').run(now);
  }

  findUserByLogin(login) {
    this.purgeExpiredDeletions();
    const clean = String(login || '').trim();
    if (!clean) return null;
    return this.db.prepare(
      'SELECT * FROM users WHERE username = ? OR (email IS NOT NULL AND email = ?)'
    ).get(clean, clean) || null;
  }

  findUserById(id) {
    this.purgeExpiredDeletions();
    return this.db.prepare(
      'SELECT id, username, email, display_name, avatar_url, timezone, delete_scheduled_at, created_at, updated_at FROM users WHERE id = ?'
    ).get(id) || null;
  }

  findUserAuthById(id) {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
  }

  createUser({ id, username, email, displayName, passwordHash }) {
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO users (id, username, email, display_name, password_hash, timezone, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'UTC', ?, ?)
    `).run(id, username, email || null, displayName || username, passwordHash, now, now);
    return this.findUserById(id);
  }

  updateUserProfile(userId, { displayName, avatarUrl, timezone } = {}) {
    const cur = this.findUserById(userId);
    if (!cur) return null;
    const nextName = displayName !== undefined ? String(displayName).trim().slice(0, 48) || cur.username : cur.display_name;
    const nextAvatar = avatarUrl === null ? null : (avatarUrl !== undefined ? String(avatarUrl) : cur.avatar_url || null);
    const nextTz = timezone !== undefined ? String(timezone).trim().slice(0, 64) || 'UTC' : (cur.timezone || 'UTC');
    this.db.prepare(
      'UPDATE users SET display_name = ?, avatar_url = ?, timezone = ?, updated_at = ? WHERE id = ?'
    ).run(nextName, nextAvatar, nextTz, Date.now(), userId);
    return this.findUserById(userId);
  }

  updateUserPassword(userId, passwordHash) {
    this.db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(passwordHash, Date.now(), userId);
  }

  scheduleUserDeletion(userId, scheduledAt) {
    this.db.prepare('UPDATE users SET delete_scheduled_at = ?, updated_at = ? WHERE id = ?').run(scheduledAt, Date.now(), userId);
    return this.findUserById(userId);
  }

  cancelUserDeletion(userId) {
    this.db.prepare('UPDATE users SET delete_scheduled_at = NULL, updated_at = ? WHERE id = ?').run(Date.now(), userId);
    return this.findUserById(userId);
  }

  resetUserAccountData(userId, { keepIndicators = false } = {}) {
    this.withTx(() => {
      this.db.prepare('DELETE FROM backtest_sessions WHERE user_id = ?').run(userId);
      this.db.prepare('DELETE FROM strategies WHERE user_id = ?').run(userId);
      this.db.prepare('DELETE FROM journal_entries WHERE user_id = ?').run(userId);
      this.db.prepare('DELETE FROM paper_accounts WHERE user_id = ?').run(userId);
      this.db.prepare('DELETE FROM trade_executions WHERE user_id = ?').run(userId);
      if (keepIndicators) {
        this.db.prepare("DELETE FROM user_kv WHERE user_id = ? AND key NOT IN ('scripts', 'indicators', 'theme')").run(userId);
      } else {
        this.db.prepare("DELETE FROM user_kv WHERE user_id = ? AND key != 'theme'").run(userId);
      }
    });
  }

  createAuthSession({ tokenHash, userId, ttlMs }) {
    const now = Date.now();
    this.purgeExpiredDeletions(now);
    this.db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(now);
    this.db.prepare(`
      INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at, last_seen_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(tokenHash, userId, now, now + ttlMs, now);
  }

  getAuthSession(tokenHash) {
    const now = Date.now();
    this.purgeExpiredDeletions(now);
    const row = this.db.prepare(`
      SELECT s.token_hash, s.user_id, s.expires_at,
             u.id, u.username, u.email, u.display_name, u.avatar_url, u.timezone, u.delete_scheduled_at, u.created_at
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

  deleteOtherAuthSessions(userId, keepTokenHash = null) {
    if (keepTokenHash) {
      this.db.prepare('DELETE FROM auth_sessions WHERE user_id = ? AND token_hash != ?').run(userId, keepTokenHash);
    } else {
      this.db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(userId);
    }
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
    return this.withTx(() => {
      const info = this.db.prepare('DELETE FROM backtest_sessions WHERE user_id = ? AND id = ?').run(userId, id);
      this.db.prepare('DELETE FROM paper_accounts WHERE user_id = ? AND scope = ?').run(userId, `replay:${id}`);
      return info.changes > 0;
    });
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
        `${userId}:${x.id}`,
        userId,
        String(scope || 'live'),
        x.orderId ?? null,
        String(x.symbol),
        String(x.side),
        String(x.type || 'fill'),
        Number(x.qty) || 0,
        x.price != null && Number.isFinite(Number(x.price)) ? Number(x.price) : null,
        x.sl != null && Number.isFinite(Number(x.sl)) ? Number(x.sl) : null,
        x.tp != null && Number.isFinite(Number(x.tp)) ? Number(x.tp) : null,
        x.beR != null && Number.isFinite(Number(x.beR)) ? Number(x.beR) : null,
        x.reason ? String(x.reason) : null,
        x.pnl != null && Number.isFinite(Number(x.pnl)) ? Number(x.pnl) : null,
        Number(x.createdAt) || now,
      );
    }
  }

  listExecutions(userId, limit = 200, scope = null) {
    const safeLimit = Math.max(1, Math.min(1000, Number(limit) || 200));
    if (scope && typeof scope === 'string') {
      return this.db.prepare(
        'SELECT * FROM trade_executions WHERE user_id = ? AND scope = ? ORDER BY created_at DESC LIMIT ?'
      ).all(userId, scope.slice(0, 128), safeLimit);
    }
    return this.db.prepare(
      'SELECT * FROM trade_executions WHERE user_id = ? ORDER BY created_at DESC LIMIT ?'
    ).all(userId, safeLimit);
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
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
    const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
    const isSafeKey = (k) => typeof k === 'string' && k.length > 0 && k.length <= 200 && !UNSAFE_KEYS.has(k);
    const staleScopes = new Set();
    const tradeKey = (t) => String(t?.rawId ?? t?.id ?? `${t?.symbol}|${t?.side}|${t?.qty}|${t?.entry}|${t?.exit}|${t?.exitTime}|${t?.pnl}`);
    const mergeTrades = (existingTrades, incomingTrades) => {
      const a = Array.isArray(existingTrades) ? existingTrades : [];
      const b = Array.isArray(incomingTrades) ? incomingTrades : [];
      const out = [];
      const seen = new Set();
      for (const tr of [...b, ...a]) {
        if (!tr || typeof tr !== 'object' || tr.pnl == null || !Number.isFinite(Number(tr.pnl))) continue;
        const k = tradeKey(tr);
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(tr);
      }
      return out.sort((x, y) => (Number(x.exitTime) || 0) - (Number(y.exitTime) || 0));
    };
    const now = Date.now();
    this.withTx(() => {
      if (payload.kv && typeof payload.kv === 'object' && !Array.isArray(payload.kv)) {
        const upKv = this.db.prepare(`
          INSERT INTO user_kv (user_id, key, value_json, updated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(user_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
        `);
        for (const [k, v] of Object.entries(payload.kv)) {
          if (!isSafeKey(k)) continue;
          upKv.run(userId, k, JSON.stringify(v), now);
        }
      }
      if (Array.isArray(payload.deletedKeys) && payload.deletedKeys.length) {
        const delKv = this.db.prepare('DELETE FROM user_kv WHERE user_id = ? AND key = ?');
        for (const k of payload.deletedKeys) {
          if (isSafeKey(k)) delKv.run(userId, k);
        }
      }
      if (Array.isArray(payload.sessions)) {
        const existingMap = new Map(this.listSessions(userId).map((s) => [String(s.id), s]));
        const incoming = new Set(payload.sessions.map(s => String(s?.id)));
        for (const id of existingMap.keys()) {
          if (incoming.has(id)) continue;
          this.db.prepare('DELETE FROM backtest_sessions WHERE user_id = ? AND id = ?').run(userId, id);
          this.db.prepare('DELETE FROM paper_accounts WHERE user_id = ? AND scope = ?').run(userId, `replay:${id}`);
        }
        for (const s of payload.sessions) {
          if (!s || typeof s !== 'object' || !s.id) throw new Error('Invalid session in snapshot');
          const prev = existingMap.get(String(s.id));
          const stale = prev && (Number(s.updatedAt) || 0) < (Number(prev.updatedAt) || 0);
          if (stale) staleScopes.add(`replay:${s.id}`);
          const latest = stale ? prev : s;
          const older = stale ? s : prev;
          this.upsertSession(userId, older ? { ...latest, trades: mergeTrades(older.trades, latest.trades) } : latest);
        }
      }
      if (Array.isArray(payload.strategies)) {
        this.db.prepare('DELETE FROM strategies WHERE user_id = ?').run(userId);
        for (const st of payload.strategies) {
          if (st && typeof st === 'object' && st.id) this.upsertStrategy(userId, st);
        }
      }
      if (Array.isArray(payload.journal)) {
        this.db.prepare('DELETE FROM journal_entries WHERE user_id = ?').run(userId);
        for (const j of payload.journal) {
          if (j && typeof j === 'object' && j.id) this.upsertJournal(userId, j);
        }
      }
      if (payload.paper && typeof payload.paper === 'object' && !Array.isArray(payload.paper)) {
        for (const [scope, st] of Object.entries(payload.paper)) {
          if (staleScopes.has(scope)) continue;
          if (scope.startsWith('replay:') && !this.getSession(userId, scope.slice(7))) continue;
          if (isSafeKey(scope) && st && typeof st === 'object' && !Array.isArray(st)) {
            this.savePaperAccount(userId, scope, st);
          }
        }
      }
    });
  }
}
