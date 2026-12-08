use crate::types::{now_ms, ApiError};
use regex::Regex;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::sync::RwLock;

const REMOTE_BASE: &str = "https://raw.githubusercontent.com/NXION-XD/TradeReplay-Pro/main/community/";

pub fn is_community_path(rel: &str) -> bool {
    static SCRIPT_RE: OnceLock<Regex> = OnceLock::new();
    rel == "index.json"
        || SCRIPT_RE
            .get_or_init(|| Regex::new(r"^scripts/[a-z0-9-]{1,80}\.js$").unwrap())
            .is_match(rel)
}

pub fn content_hash(text: &str) -> String {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut hasher = Sha256::new();
    hasher.update(normalized.as_bytes());
    hex::encode(hasher.finalize())
}

pub fn clean_index(raw: &Value) -> Value {
    static ID_RE: OnceLock<Regex> = OnceLock::new();
    static FILE_RE: OnceLock<Regex> = OnceLock::new();
    static LOGIN_RE: OnceLock<Regex> = OnceLock::new();
    static HASH_RE: OnceLock<Regex> = OnceLock::new();
    let id_re = ID_RE.get_or_init(|| Regex::new(r"^[a-z0-9-]{1,80}$").unwrap());
    let file_re = FILE_RE.get_or_init(|| Regex::new(r"^scripts/[a-z0-9-]{1,80}\.js$").unwrap());
    let login_re = LOGIN_RE.get_or_init(|| Regex::new(r"^[A-Za-z0-9-]{1,39}$").unwrap());
    let hash_re = HASH_RE.get_or_init(|| Regex::new(r"^[a-f0-9]{64}$").unwrap());

    let list = raw.get("scripts").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let scripts: Vec<Value> = list
        .into_iter()
        .filter(|s| {
            s.get("id").and_then(|v| v.as_str()).is_some_and(|x| id_re.is_match(x))
                && s.get("file").and_then(|v| v.as_str()).is_some_and(|x| file_re.is_match(x))
        })
        .take(5000)
        .map(|s| {
            let id = s["id"].as_str().unwrap();
            let file = s["file"].as_str().unwrap();
            let issue = s.get("issue").and_then(|v| v.as_i64()).filter(|&n| n > 0);
            let name: String = s.get("name").and_then(|v| v.as_str()).filter(|x| !x.is_empty()).unwrap_or(id).chars().take(60).collect();
            let desc: String = s.get("description").and_then(|v| v.as_str()).unwrap_or("").chars().take(400).collect();
            let kind = if s.get("kind").and_then(|v| v.as_str()) == Some("strategy") { "strategy" } else { "indicator" };
            let tags: Vec<String> = s
                .get("tags")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(|t| t.as_str()).take(5).map(|t| t.chars().take(24).collect()).collect())
                .unwrap_or_default();
            let author = s.get("author").and_then(|v| v.as_str()).filter(|a| login_re.is_match(a)).unwrap_or("unknown");
            let created: String = s.get("created").and_then(|v| v.as_str()).unwrap_or("").chars().take(30).collect();
            let updated: String = s.get("updated").and_then(|v| v.as_str()).unwrap_or("").chars().take(30).collect();
            let likes = s.get("likes").and_then(|v| v.as_f64()).map(|n| n.round().max(0.0) as i64).unwrap_or(0);
            let size = s.get("size").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let sha256 = s.get("sha256").and_then(|v| v.as_str()).filter(|h| hash_re.is_match(h)).unwrap_or("");
            json!({
                "id": id,
                "file": file,
                "issue": issue,
                "name": name,
                "description": desc,
                "kind": kind,
                "tags": tags,
                "author": author,
                "created": created,
                "updated": updated,
                "likes": likes,
                "size": size,
                "sha256": sha256,
            })
        })
        .collect();
    let updated = raw.get("updated").and_then(|v| v.as_str()).map(|s| s.chars().take(30).collect::<String>());
    json!({
        "version": 1,
        "updated": updated,
        "scripts": scripts,
    })
}

pub struct CommunityService {
    http: reqwest::Client,
    local_dir: Option<PathBuf>,
    cache: RwLock<HashMap<String, (i64, bool, String, String, HashMap<String, String>)>>,
}

impl CommunityService {
    pub fn new(local_dir: Option<&Path>, http: reqwest::Client) -> Arc<Self> {
        Arc::new(Self {
            http,
            local_dir: local_dir.map(|d| d.join("community")),
            cache: RwLock::new(HashMap::new()),
        })
    }

    pub async fn get_file(&self, rel: &str) -> Result<String, ApiError> {
        if !is_community_path(rel) {
            return Err(ApiError::not_found("Not found"));
        }
        let hash = if rel == "index.json" {
            String::new()
        } else {
            self.indexed_hash(rel).await
        };
        if let Some((at, missing, body, h, _)) = self.cache.read().await.get(rel).cloned() {
            let max_age = if missing { 60_000 } else { 5 * 60_000 };
            if now_ms() - at < max_age && (missing || h == hash) {
                if missing {
                    return Err(ApiError::not_found("Not found"));
                }
                return Ok(body);
            }
        }
        let (body, hashes) = self.load_file(rel, &hash).await?;
        let stale = !hash.is_empty() && content_hash(&body) != hash;
        if !stale {
            self.cache.write().await.insert(rel.to_string(), (now_ms(), false, body.clone(), hash, hashes));
        }
        Ok(body)
    }

    async fn indexed_hash(&self, rel: &str) -> String {
        if let Some((_, false, _, _, ref hashes)) = self.cache.read().await.get("index.json").cloned() {
            if let Some(h) = hashes.get(rel) {
                return h.clone();
            }
        }
        let _ = self.load_and_cache_index().await;
        self.cache
            .read()
            .await
            .get("index.json")
            .and_then(|(_, _, _, _, m)| m.get(rel).cloned())
            .unwrap_or_default()
    }

    async fn load_and_cache_index(&self) {
        if let Ok((body, hashes)) = self.load_file("index.json", "").await {
            self.cache.write().await.insert("index.json".to_string(), (now_ms(), false, body, String::new(), hashes));
        }
    }

    async fn load_file(&self, rel: &str, hash: &str) -> Result<(String, HashMap<String, String>), ApiError> {
        let prepare = |text: String, source: &str| -> (String, HashMap<String, String>) {
            if rel != "index.json" {
                return (text, HashMap::new());
            }
            let parsed: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({ "scripts": [] }));
            let idx = clean_index(&parsed);
            let mut hashes = HashMap::new();
            for s in idx["scripts"].as_array().into_iter().flatten() {
                if let (Some(f), Some(h)) = (s["file"].as_str(), s["sha256"].as_str()) {
                    if !h.is_empty() {
                        hashes.insert(f.to_string(), h.to_string());
                    }
                }
            }
            let mut obj = idx.as_object().cloned().unwrap_or_default();
            obj.insert("source".into(), Value::String(source.to_string()));
            (serde_json::to_string(&Value::Object(obj)).unwrap_or(text), hashes)
        };

        let is_local_only = std::env::var("TRADEREPLAY_COMMUNITY").ok().as_deref() == Some("local");
        let mut remote_val: Option<(String, HashMap<String, String>)> = None;
        if !is_local_only {
            let mut url = format!("{REMOTE_BASE}{rel}");
            if !hash.is_empty() {
                url.push_str(&format!("?v={hash}"));
            }
            if let Ok(r) = self.http.get(&url).header("User-Agent", "tradereplay").timeout(Duration::from_secs(6)).send().await {
                if r.status().is_success() {
                    if let Ok(txt) = r.text().await {
                        remote_val = Some(prepare(txt, "github"));
                    }
                }
            }
        }
        let stale = |val: &(String, HashMap<String, String>)| !hash.is_empty() && content_hash(&val.0) != hash;
        if let Some(ref rv) = remote_val {
            if !stale(rv) {
                return Ok(rv.clone());
            }
        }
        if let Some(ref dir) = self.local_dir {
            if let Ok(txt) = tokio::fs::read_to_string(dir.join(rel)).await {
                let loc = prepare(txt, "bundled");
                if remote_val.is_none() || !stale(&loc) {
                    return Ok(loc);
                }
            }
        }
        if let Some(rv) = remote_val {
            return Ok(rv);
        }
        self.cache.write().await.insert(rel.to_string(), (now_ms(), true, String::new(), hash.to_string(), HashMap::new()));
        Err(ApiError::not_found("Not found"))
    }
}
