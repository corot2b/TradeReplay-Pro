use crate::types::{now_ms, ApiError};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserRecord {
    pub id: String,
    pub username: String,
    pub email: Option<String>,
    pub display_name: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone)]
pub struct FullUserRow {
    pub id: String,
    pub username: String,
    pub email: Option<String>,
    pub display_name: String,
    pub password_hash: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone)]
pub struct AuthSessionRow {
    pub token_hash: String,
    pub user_id: String,
    pub expires_at: i64,
    pub username: String,
    pub email: Option<String>,
    pub display_name: String,
    pub created_at: i64,
}

pub struct TradeReplayDb {
    pub db_path: PathBuf,
    conn: Mutex<Connection>,
}

fn safe_json(val: &str, fallback: Value) -> Value {
    serde_json::from_str(val).unwrap_or(fallback)
}

impl TradeReplayDb {
    pub fn open(data_dir: Option<&Path>) -> Result<Self, ApiError> {
        let (conn, db_path) = if let Some(dir) = data_dir {
            std::fs::create_dir_all(dir)
                .map_err(|e| ApiError::bad_gateway(format!("Create dataDir failed: {e}")))?;
            let path = dir.join("tradereplay.db");
            let c = Connection::open(&path)
                .map_err(|e| ApiError::bad_gateway(format!("SQLite open failed: {e}")))?;
            (c, path)
        } else {
            let c = Connection::open_in_memory()
                .map_err(|e| ApiError::bad_gateway(format!("SQLite in-memory failed: {e}")))?;
            (c, PathBuf::from(":memory:"))
        };

        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;",
        )
        .map_err(|e| ApiError::bad_gateway(format!("SQLite pragma failed: {e}")))?;

        let db = Self {
            db_path,
            conn: Mutex::new(conn),
        };
        db.migrate()?;
        Ok(db)
    }

    fn migrate(&self) -> Result<(), ApiError> {
        let conn = self.conn.lock().unwrap();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS users (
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
            CREATE INDEX IF NOT EXISTS idx_exec_user_time ON trade_executions(user_id, created_at DESC);",
        )
        .map_err(|e| ApiError::bad_gateway(format!("SQLite migrate failed: {e}")))?;
        Ok(())
    }

    pub fn find_user_by_login(&self, login: &str) -> Option<FullUserRow> {
        let clean = login.trim();
        if clean.is_empty() {
            return None;
        }
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT id, username, email, display_name, password_hash, created_at, updated_at
             FROM users WHERE username = ?1 OR (email IS NOT NULL AND email = ?1)",
            params![clean],
            |r| {
                Ok(FullUserRow {
                    id: r.get(0)?,
                    username: r.get(1)?,
                    email: r.get(2)?,
                    display_name: r.get(3)?,
                    password_hash: r.get(4)?,
                    created_at: r.get(5)?,
                    updated_at: r.get(6)?,
                })
            },
        )
        .optional()
        .ok()
        .flatten()
    }

    pub fn find_user_by_id(&self, id: &str) -> Option<UserRecord> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT id, username, email, display_name, created_at, updated_at FROM users WHERE id = ?1",
            params![id],
            |r| {
                Ok(UserRecord {
                    id: r.get(0)?,
                    username: r.get(1)?,
                    email: r.get(2)?,
                    display_name: r.get(3)?,
                    created_at: r.get(4)?,
                    updated_at: r.get(5)?,
                })
            },
        )
        .optional()
        .ok()
        .flatten()
    }

    pub fn create_user_with_seed(
        &self,
        id: &str,
        username: &str,
        email: Option<&str>,
        display_name: &str,
        password_hash: &str,
        seed: Option<&Value>,
    ) -> Result<UserRecord, ApiError> {
        let now = now_ms();
        {
            let mut conn = self.conn.lock().unwrap();
            let tx = conn
                .transaction()
                .map_err(|e| ApiError::bad_gateway(format!("TX begin failed: {e}")))?;
            tx.execute(
                "INSERT INTO users (id, username, email, display_name, password_hash, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![id, username, email, display_name, password_hash, now, now],
            )
            .map_err(|e| ApiError::bad_gateway(format!("Insert user failed: {e}")))?;
            if let Some(s) = seed.filter(|v| v.is_object()) {
                Self::sync_snapshot_tx(&tx, id, s)?;
            }
            tx.commit()
                .map_err(|e| ApiError::bad_gateway(format!("TX commit failed: {e}")))?;
        }
        self.find_user_by_id(id)
            .ok_or_else(|| ApiError::bad_gateway("Created user missing"))
    }

    pub fn create_auth_session(&self, token_hash: &str, user_id: &str, ttl_ms: i64) -> Result<(), ApiError> {
        let now = now_ms();
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM auth_sessions WHERE expires_at <= ?1", params![now])
            .ok();
        conn.execute(
            "INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at, last_seen_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![token_hash, user_id, now, now + ttl_ms, now],
        )
        .map_err(|e| ApiError::bad_gateway(format!("Create auth session failed: {e}")))?;
        Ok(())
    }

    pub fn get_auth_session(&self, token_hash: &str) -> Option<AuthSessionRow> {
        let now = now_ms();
        let conn = self.conn.lock().unwrap();
        let row = conn
            .query_row(
                "SELECT s.token_hash, s.user_id, s.expires_at,
                        u.username, u.email, u.display_name, u.created_at
                 FROM auth_sessions s
                 JOIN users u ON u.id = s.user_id
                 WHERE s.token_hash = ?1 AND s.expires_at > ?2",
                params![token_hash, now],
                |r| {
                    Ok(AuthSessionRow {
                        token_hash: r.get(0)?,
                        user_id: r.get(1)?,
                        expires_at: r.get(2)?,
                        username: r.get(3)?,
                        email: r.get(4)?,
                        display_name: r.get(5)?,
                        created_at: r.get(6)?,
                    })
                },
            )
            .optional()
            .ok()
            .flatten()?;
        conn.execute(
            "UPDATE auth_sessions SET last_seen_at = ?1 WHERE token_hash = ?2",
            params![now, token_hash],
        )
        .ok();
        Some(row)
    }

    pub fn delete_auth_session(&self, token_hash: &str) {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM auth_sessions WHERE token_hash = ?1", params![token_hash])
            .ok();
    }

    pub fn get_kv_all(&self, user_id: &str) -> Map<String, Value> {
        let conn = self.conn.lock().unwrap();
        Self::get_kv_all_conn(&conn, user_id)
    }

    fn get_kv_all_conn(conn: &Connection, user_id: &str) -> Map<String, Value> {
        let mut out = Map::new();
        let Ok(mut stmt) = conn.prepare("SELECT key, value_json FROM user_kv WHERE user_id = ?1") else {
            return out;
        };
        let Ok(rows) = stmt.query_map(params![user_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        }) else {
            return out;
        };
        for row in rows.flatten() {
            let v = safe_json(&row.1, Value::String(row.1.clone()));
            out.insert(row.0, v);
        }
        out
    }

    pub fn list_sessions(&self, user_id: &str) -> Vec<Value> {
        let conn = self.conn.lock().unwrap();
        Self::list_sessions_conn(&conn, user_id)
    }

    fn list_sessions_conn(conn: &Connection, user_id: &str) -> Vec<Value> {
        let Ok(mut stmt) = conn.prepare(
            "SELECT data_json FROM backtest_sessions WHERE user_id = ?1 ORDER BY created_at DESC",
        ) else {
            return Vec::new();
        };
        let Ok(rows) = stmt.query_map(params![user_id], |r| r.get::<_, String>(0)) else {
            return Vec::new();
        };
        rows.flatten()
            .filter_map(|s| serde_json::from_str::<Value>(&s).ok())
            .collect()
    }

    pub fn get_session(&self, user_id: &str, id: &str) -> Option<Value> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT data_json FROM backtest_sessions WHERE user_id = ?1 AND id = ?2",
            params![user_id, id],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
    }

    pub fn upsert_session(&self, user_id: &str, s: &Value) -> Result<Option<Value>, ApiError> {
        let conn = self.conn.lock().unwrap();
        Self::upsert_session_conn(&conn, user_id, s)
    }

    fn upsert_session_conn(conn: &Connection, user_id: &str, s: &Value) -> Result<Option<Value>, ApiError> {
        let Some(obj) = s.as_object() else { return Ok(None); };
        let Some(id_val) = obj.get("id").and_then(|v| v.as_str()).filter(|x| !x.is_empty()) else {
            return Ok(None);
        };
        let now = now_ms();
        let created_at = obj.get("createdAt").and_then(|v| v.as_i64()).unwrap_or(now);
        let updated_at = obj.get("updatedAt").and_then(|v| v.as_i64()).unwrap_or(now);
        let mut clean = obj.clone();
        clean.insert("createdAt".into(), json!(created_at));
        clean.insert("updatedAt".into(), json!(updated_at));
        let clean_val = Value::Object(clean.clone());

        let name: String = clean
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("Untitled session")
            .chars()
            .take(120)
            .collect();
        let mode = if clean.get("mode").and_then(|v| v.as_str()) == Some("prop") {
            "prop"
        } else {
            "backtest"
        };
        let symbol: String = clean
            .get("symbol")
            .and_then(|v| v.as_str())
            .unwrap_or("YAHOO:GC=F")
            .chars()
            .take(64)
            .collect();
        let tf: String = clean
            .get("tf")
            .and_then(|v| v.as_str())
            .unwrap_or("15m")
            .chars()
            .take(16)
            .collect();
        let balance = clean
            .get("balance")
            .and_then(|v| v.as_f64())
            .filter(|v| v.is_finite() && *v != 0.0)
            .unwrap_or(50_000.0);
        let strategy: String = clean
            .get("strategy")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .chars()
            .take(200)
            .collect();
        let description: String = clean
            .get("description")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .chars()
            .take(500)
            .collect();
        let data_json = serde_json::to_string(&clean_val).unwrap_or_else(|_| "{}".to_string());

        conn.execute(
            "INSERT INTO backtest_sessions (id, user_id, name, mode, symbol, tf, balance, strategy, description, data_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT(user_id, id) DO UPDATE SET
               name = excluded.name,
               mode = excluded.mode,
               symbol = excluded.symbol,
               tf = excluded.tf,
               balance = excluded.balance,
               strategy = excluded.strategy,
               description = excluded.description,
               data_json = excluded.data_json,
               updated_at = excluded.updated_at",
            params![id_val, user_id, name, mode, symbol, tf, balance, strategy, description, data_json, created_at, updated_at],
        )
        .map_err(|e| ApiError::bad_gateway(format!("Upsert session failed: {e}")))?;
        Ok(Some(clean_val))
    }

    pub fn delete_session(&self, user_id: &str, id: &str) -> bool {
        let mut conn = self.conn.lock().unwrap();
        let Ok(tx) = conn.transaction() else { return false; };
        let Ok(n) = tx.execute("DELETE FROM backtest_sessions WHERE user_id = ?1 AND id = ?2", params![user_id, id]) else { return false; };
        if tx.execute("DELETE FROM paper_accounts WHERE user_id = ?1 AND scope = ?2", params![user_id, format!("replay:{id}")]).is_err() { return false; }
        tx.commit().is_ok() && n > 0
    }

    pub fn list_strategies(&self, user_id: &str) -> Vec<Value> {
        let conn = self.conn.lock().unwrap();
        Self::list_strategies_conn(&conn, user_id)
    }

    fn list_strategies_conn(conn: &Connection, user_id: &str) -> Vec<Value> {
        let Ok(mut stmt) = conn.prepare(
            "SELECT id, name, rules, updated_at FROM strategies WHERE user_id = ?1 ORDER BY updated_at DESC",
        ) else {
            return Vec::new();
        };
        let Ok(rows) = stmt.query_map(params![user_id], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "name": r.get::<_, String>(1)?,
                "rules": r.get::<_, String>(2)?,
                "updatedAt": r.get::<_, i64>(3)?,
            }))
        }) else {
            return Vec::new();
        };
        rows.flatten().collect()
    }

    pub fn upsert_strategy(&self, user_id: &str, st: &Value) -> Result<Option<Value>, ApiError> {
        let conn = self.conn.lock().unwrap();
        Self::upsert_strategy_conn(&conn, user_id, st)
    }

    fn upsert_strategy_conn(conn: &Connection, user_id: &str, st: &Value) -> Result<Option<Value>, ApiError> {
        let Some(obj) = st.as_object() else { return Ok(None); };
        let Some(id) = obj.get("id").and_then(|v| v.as_str()).filter(|x| !x.is_empty()) else {
            return Ok(None);
        };
        let now = now_ms();
        let name_full = obj.get("name").and_then(|v| v.as_str()).unwrap_or("Strategy");
        let rules_full = obj.get("rules").and_then(|v| v.as_str()).unwrap_or("");
        let name: String = name_full.chars().take(120).collect();
        let rules: String = rules_full.chars().take(2000).collect();
        conn.execute(
            "INSERT INTO strategies (id, user_id, name, rules, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(user_id, id) DO UPDATE SET name = excluded.name, rules = excluded.rules, updated_at = excluded.updated_at",
            params![id, user_id, name, rules, now],
        )
        .map_err(|e| ApiError::bad_gateway(format!("Upsert strategy failed: {e}")))?;
        Ok(Some(json!({ "id": id, "name": name_full, "rules": rules_full, "updatedAt": now })))
    }

    pub fn delete_strategy(&self, user_id: &str, id: &str) -> bool {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM strategies WHERE user_id = ?1 AND id = ?2", params![user_id, id])
            .map(|n| n > 0)
            .unwrap_or(false)
    }

    pub fn list_journal(&self, user_id: &str) -> Vec<Value> {
        let conn = self.conn.lock().unwrap();
        Self::list_journal_conn(&conn, user_id)
    }

    fn list_journal_conn(conn: &Connection, user_id: &str) -> Vec<Value> {
        let Ok(mut stmt) = conn.prepare(
            "SELECT data_json FROM journal_entries WHERE user_id = ?1 ORDER BY created_at DESC",
        ) else {
            return Vec::new();
        };
        let Ok(rows) = stmt.query_map(params![user_id], |r| r.get::<_, String>(0)) else {
            return Vec::new();
        };
        rows.flatten()
            .filter_map(|s| serde_json::from_str::<Value>(&s).ok())
            .collect()
    }

    pub fn upsert_journal(&self, user_id: &str, entry: &Value) -> Result<Option<Value>, ApiError> {
        let conn = self.conn.lock().unwrap();
        Self::upsert_journal_conn(&conn, user_id, entry)
    }

    fn upsert_journal_conn(conn: &Connection, user_id: &str, entry: &Value) -> Result<Option<Value>, ApiError> {
        let Some(obj) = entry.as_object() else { return Ok(None); };
        let id = match obj.get("id") {
            Some(Value::String(s)) if !s.is_empty() => s.clone(),
            Some(Value::Number(n)) => n.to_string(),
            _ => return Ok(None),
        };
        let now = now_ms();
        let created_at = obj
            .get("at")
            .or_else(|| obj.get("createdAt"))
            .and_then(|v| v.as_i64())
            .unwrap_or(now);
        let tags: Vec<String> = obj
            .get("tags")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(|s| s.trim().to_string()))
                    .filter(|s| !s.is_empty())
                    .take(12)
                    .collect()
            })
            .unwrap_or_default();

        let mut clean = obj.clone();
        clean.insert("id".into(), Value::String(id.clone()));
        clean.insert("at".into(), json!(created_at));
        clean.insert("tags".into(), json!(tags));
        let clean_val = Value::Object(clean.clone());

        let pair: String = clean
            .get("pair")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .chars()
            .take(64)
            .collect();
        let note: String = clean
            .get("note")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .chars()
            .take(4000)
            .collect();
        let tags_json = serde_json::to_string(&tags).unwrap_or_else(|_| "[]".into());
        let data_json = serde_json::to_string(&clean_val).unwrap_or_else(|_| "{}".into());

        conn.execute(
            "INSERT INTO journal_entries (id, user_id, pair, note, tags_json, data_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(user_id, id) DO UPDATE SET
               pair = excluded.pair,
               note = excluded.note,
               tags_json = excluded.tags_json,
               data_json = excluded.data_json,
               updated_at = excluded.updated_at",
            params![id, user_id, pair, note, tags_json, data_json, created_at, now],
        )
        .map_err(|e| ApiError::bad_gateway(format!("Upsert journal failed: {e}")))?;
        Ok(Some(clean_val))
    }

    pub fn delete_journal(&self, user_id: &str, id: &str) -> bool {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM journal_entries WHERE user_id = ?1 AND id = ?2", params![user_id, id])
            .map(|n| n > 0)
            .unwrap_or(false)
    }

    pub fn get_paper_account(&self, user_id: &str, scope: &str) -> Option<Value> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT state_json FROM paper_accounts WHERE user_id = ?1 AND scope = ?2",
            params![user_id, scope],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
    }

    pub fn save_paper_account(&self, user_id: &str, scope: &str, state: &Value) -> Result<(), ApiError> {
        let conn = self.conn.lock().unwrap();
        Self::save_paper_account_conn(&conn, user_id, scope, state)
    }

    fn save_paper_account_conn(conn: &Connection, user_id: &str, scope: &str, state: &Value) -> Result<(), ApiError> {
        let now = now_ms();
        let sc = if scope.is_empty() { "live" } else { scope };
        let state_json = serde_json::to_string(state).unwrap_or_else(|_| "{}".into());
        conn.execute(
            "INSERT INTO paper_accounts (user_id, scope, state_json, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(user_id, scope) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at",
            params![user_id, sc, state_json, now],
        )
        .map_err(|e| ApiError::bad_gateway(format!("Save paper account failed: {e}")))?;
        Ok(())
    }

    pub fn list_paper_accounts(&self, user_id: &str) -> Map<String, Value> {
        let conn = self.conn.lock().unwrap();
        Self::list_paper_accounts_conn(&conn, user_id)
    }

    fn list_paper_accounts_conn(conn: &Connection, user_id: &str) -> Map<String, Value> {
        let mut out = Map::new();
        let Ok(mut stmt) = conn.prepare("SELECT scope, state_json FROM paper_accounts WHERE user_id = ?1") else {
            return out;
        };
        let Ok(rows) = stmt.query_map(params![user_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        }) else {
            return out;
        };
        for row in rows.flatten() {
            if let Ok(v) = serde_json::from_str::<Value>(&row.1) {
                out.insert(row.0, v);
            }
        }
        out
    }

    pub fn record_executions(&self, user_id: &str, scope: &str, rows: &[Value]) -> Result<(), ApiError> {
        if rows.is_empty() {
            return Ok(());
        }
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "INSERT OR IGNORE INTO trade_executions (id, user_id, scope, order_id, symbol, side, type, qty, price, sl, tp, be_r, reason, pnl, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
            )
            .map_err(|e| ApiError::bad_gateway(format!("Prepare execution failed: {e}")))?;
        let now = now_ms();
        let sc = if scope.is_empty() { "live" } else { scope };
        for x in rows {
            let Some(obj) = x.as_object() else { continue; };
            let id = obj.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let symbol = obj.get("symbol").and_then(|v| v.as_str()).unwrap_or("");
            let side = obj.get("side").and_then(|v| v.as_str()).unwrap_or("");
            if id.is_empty() || symbol.is_empty() || side.is_empty() {
                continue;
            }
            let order_id = obj.get("orderId").and_then(|v| v.as_str());
            let kind = obj.get("type").and_then(|v| v.as_str()).unwrap_or("fill");
            let qty = obj.get("qty").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let price = obj.get("price").and_then(|v| v.as_f64()).filter(|v| v.is_finite());
            let sl = obj.get("sl").and_then(|v| v.as_f64()).filter(|v| v.is_finite());
            let tp = obj.get("tp").and_then(|v| v.as_f64()).filter(|v| v.is_finite());
            let be_r = obj.get("beR").and_then(|v| v.as_f64()).filter(|v| v.is_finite());
            let reason = obj.get("reason").and_then(|v| v.as_str());
            let pnl = obj.get("pnl").and_then(|v| v.as_f64()).filter(|v| v.is_finite());
            let created_at = obj.get("createdAt").and_then(|v| v.as_i64()).unwrap_or(now);
            let execution_id = format!("{user_id}:{id}");
            stmt.execute(params![execution_id, user_id, sc, order_id, symbol, side, kind, qty, price, sl, tp, be_r, reason, pnl, created_at])
                .map_err(|e| ApiError::bad_gateway(format!("Insert execution failed: {e}")))?;
        }
        Ok(())
    }

    pub fn list_executions(&self, user_id: &str, limit: usize) -> Vec<Value> {
        let clamped = limit.clamp(1, 1000) as i64;
        let conn = self.conn.lock().unwrap();
        let Ok(mut stmt) = conn.prepare(
            "SELECT id, user_id, scope, order_id, symbol, side, type, qty, price, sl, tp, be_r, reason, pnl, created_at
             FROM trade_executions WHERE user_id = ?1 ORDER BY created_at DESC LIMIT ?2",
        ) else {
            return Vec::new();
        };
        let Ok(rows) = stmt.query_map(params![user_id, clamped], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "user_id": r.get::<_, String>(1)?,
                "scope": r.get::<_, String>(2)?,
                "order_id": r.get::<_, Option<String>>(3)?,
                "symbol": r.get::<_, String>(4)?,
                "side": r.get::<_, String>(5)?,
                "type": r.get::<_, String>(6)?,
                "qty": r.get::<_, f64>(7)?,
                "price": r.get::<_, Option<f64>>(8)?,
                "sl": r.get::<_, Option<f64>>(9)?,
                "tp": r.get::<_, Option<f64>>(10)?,
                "be_r": r.get::<_, Option<f64>>(11)?,
                "reason": r.get::<_, Option<String>>(12)?,
                "pnl": r.get::<_, Option<f64>>(13)?,
                "created_at": r.get::<_, i64>(14)?,
            }))
        }) else {
            return Vec::new();
        };
        rows.flatten().collect()
    }

    pub fn get_bootstrap(&self, user_id: &str) -> Value {
        json!({
            "user": self.find_user_by_id(user_id).map(|u| json!({
                "id": u.id,
                "username": u.username,
                "email": u.email,
                "display_name": u.display_name,
                "created_at": u.created_at,
                "updated_at": u.updated_at,
            })),
            "kv": Value::Object(self.get_kv_all(user_id)),
            "sessions": self.list_sessions(user_id),
            "strategies": self.list_strategies(user_id),
            "journal": self.list_journal(user_id),
            "paper": Value::Object(self.list_paper_accounts(user_id)),
            "executions": self.list_executions(user_id, 100),
        })
    }

    pub fn sync_snapshot(&self, user_id: &str, payload: &Value) -> Result<(), ApiError> {
        if !payload.is_object() {
            return Ok(());
        }
        let mut conn = self.conn.lock().unwrap();
        let tx = conn
            .transaction()
            .map_err(|e| ApiError::bad_gateway(format!("TX begin failed: {e}")))?;
        Self::sync_snapshot_tx(&tx, user_id, payload)?;
        tx.commit()
            .map_err(|e| ApiError::bad_gateway(format!("TX commit failed: {e}")))?;
        Ok(())
    }

    fn sync_snapshot_tx(conn: &Connection, user_id: &str, payload: &Value) -> Result<(), ApiError> {
        let Some(obj) = payload.as_object() else {
            return Ok(());
        };
        let now = now_ms();
        if let Some(kv) = obj.get("kv").and_then(|v| v.as_object()) {
            let mut stmt = conn
                .prepare(
                    "INSERT INTO user_kv (user_id, key, value_json, updated_at)
                     VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(user_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
                )
                .map_err(|e| ApiError::bad_gateway(format!("Prepare kv failed: {e}")))?;
            for (k, v) in kv {
                if k.is_empty() || k.len() > 200 {
                    continue;
                }
                let val_json = serde_json::to_string(v).unwrap_or_else(|_| "null".into());
                stmt.execute(params![user_id, k, val_json, now])
                    .map_err(|e| ApiError::bad_gateway(format!("Insert kv failed: {e}")))?;
            }
        }
        if let Some(del_keys) = obj.get("deletedKeys").and_then(|v| v.as_array()) {
            let mut stmt = conn
                .prepare("DELETE FROM user_kv WHERE user_id = ?1 AND key = ?2")
                .map_err(|e| ApiError::bad_gateway(format!("Prepare del kv failed: {e}")))?;
            for k in del_keys {
                if let Some(s) = k.as_str().filter(|s| !s.is_empty()) {
                    stmt.execute(params![user_id, s]).ok();
                }
            }
        }
        let mut stale = HashSet::new();
        if let Some(sessions) = obj.get("sessions").and_then(Value::as_array) {
            let existing: std::collections::HashMap<String, Value> = Self::list_sessions_conn(conn, user_id)
                .into_iter().filter_map(|s| Some((s["id"].as_str()?.to_owned(), s))).collect();
            conn.execute("DELETE FROM backtest_sessions WHERE user_id = ?1", params![user_id])
                .map_err(|e| ApiError::bad_gateway(e.to_string()))?;
            for s in sessions {
                let id = s["id"].as_str().filter(|s| !s.is_empty()).ok_or_else(|| ApiError::bad_request("Invalid session"))?;
                let mut merged = s.clone();
                if let Some(prev) = existing.get(id) {
                    let older = if s["updatedAt"].as_i64().unwrap_or(0) < prev["updatedAt"].as_i64().unwrap_or(0) {
                        merged = prev.clone();
                        stale.insert(format!("replay:{id}"));
                        s
                    } else { prev };
                    let mut seen = HashSet::new();
                    let mut trades: Vec<_> = [ &merged, older ].into_iter()
                        .flat_map(|v| v["trades"].as_array().into_iter().flatten())
                        .filter(|tr| seen.insert(crate::trading::raw_trade_id(tr, id).unwrap_or_else(|| tr.to_string())))
                        .cloned().collect();
                    trades.sort_by_key(|tr| tr["exitTime"].as_i64().unwrap_or(0));
                    merged["trades"] = Value::Array(trades);
                }
                Self::upsert_session_conn(conn, user_id, &merged)?;
            }
            conn.execute("DELETE FROM paper_accounts WHERE user_id = ?1 AND scope LIKE 'replay:%'
                          AND substr(scope, 8) NOT IN (SELECT id FROM backtest_sessions WHERE user_id = ?1)", params![user_id])
                .map_err(|e| ApiError::bad_gateway(e.to_string()))?;
        }
        if let Some(strategies) = obj.get("strategies").and_then(|v| v.as_array()) {
            conn.execute("DELETE FROM strategies WHERE user_id = ?1", params![user_id])
                .ok();
            for st in strategies {
                Self::upsert_strategy_conn(conn, user_id, st)?;
            }
        }
        if let Some(journal) = obj.get("journal").and_then(|v| v.as_array()) {
            conn.execute("DELETE FROM journal_entries WHERE user_id = ?1", params![user_id])
                .ok();
            for j in journal {
                Self::upsert_journal_conn(conn, user_id, j)?;
            }
        }
        if let Some(paper) = obj.get("paper").and_then(|v| v.as_object()) {
            for (scope, st) in paper {
                if stale.contains(scope) { continue; }
                if let Some(id) = scope.strip_prefix("replay:") {
                    let present: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM backtest_sessions WHERE user_id=?1 AND id=?2)",
                        params![user_id, id], |r| r.get(0)).map_err(|e| ApiError::bad_gateway(e.to_string()))?;
                    if !present { continue; }
                }
                if st.is_object() {
                    Self::save_paper_account_conn(conn, user_id, scope, st)?;
                }
            }
        }
        Ok(())
    }

    pub fn merge_guest_seed(&self, user_id: &str, seed: &Value) -> Result<(), ApiError> {
        let Some(obj) = seed.as_object() else { return Ok(()); };
        let mut conn = self.conn.lock().unwrap();
        let tx = conn
            .transaction()
            .map_err(|e| ApiError::bad_gateway(format!("TX begin failed: {e}")))?;

        if let Some(kv) = obj.get("kv").and_then(|v| v.as_object()) {
            let cur_kv = Self::get_kv_all_conn(&tx, user_id);
            let mut missing = Map::new();
            for (k, v) in kv {
                if !cur_kv.contains_key(k) {
                    missing.insert(k.clone(), v.clone());
                }
            }
            if !missing.is_empty() {
                Self::sync_snapshot_tx(&tx, user_id, &json!({ "kv": Value::Object(missing) }))?;
            }
        }
        if let Some(sessions) = obj.get("sessions").and_then(|v| v.as_array()) {
            let existing: HashSet<String> = Self::list_sessions_conn(&tx, user_id)
                .into_iter()
                .filter_map(|v| v.get("id").and_then(|x| x.as_str()).map(|s| s.to_string()))
                .collect();
            for s in sessions {
                if let Some(id) = s.get("id").and_then(|x| x.as_str()) {
                    if !existing.contains(id) {
                        Self::upsert_session_conn(&tx, user_id, s)?;
                    }
                }
            }
        }
        if let Some(strategies) = obj.get("strategies").and_then(|v| v.as_array()) {
            let existing: HashSet<String> = Self::list_strategies_conn(&tx, user_id)
                .into_iter()
                .filter_map(|v| v.get("id").and_then(|x| x.as_str()).map(|s| s.to_string()))
                .collect();
            for st in strategies {
                if let Some(id) = st.get("id").and_then(|x| x.as_str()) {
                    if !existing.contains(id) {
                        Self::upsert_strategy_conn(&tx, user_id, st)?;
                    }
                }
            }
        }
        if let Some(journal) = obj.get("journal").and_then(|v| v.as_array()) {
            let existing: HashSet<String> = Self::list_journal_conn(&tx, user_id)
                .into_iter()
                .filter_map(|v| v.get("id").and_then(|x| x.as_str()).map(|s| s.to_string()))
                .collect();
            for j in journal {
                if let Some(id) = j.get("id").and_then(|x| x.as_str()) {
                    if !existing.contains(id) {
                        Self::upsert_journal_conn(&tx, user_id, j)?;
                    }
                }
            }
        }
        if let Some(paper) = obj.get("paper").and_then(|v| v.as_object()) {
            let existing = Self::list_paper_accounts_conn(&tx, user_id);
            for (scope, st) in paper {
                if st.is_object() && !existing.contains_key(scope) {
                    Self::save_paper_account_conn(&tx, user_id, scope, st)?;
                }
            }
        }
        tx.commit()
            .map_err(|e| ApiError::bad_gateway(format!("TX commit failed: {e}")))?;
        Ok(())
    }
}
