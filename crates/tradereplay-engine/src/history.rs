use crate::exness::ExnessService;
use crate::history_sources::{
    alpaca_bars, binance_first_bar, binance_month, binance_rest, is_binance_provider, AlpacaKeys,
    OandaKeys, ALPACA_SINCE,
};
use crate::history_store::{
    month_bounds, month_of, months_between, next_month, prev_month, HistoryStore, SeriesKey,
};
use crate::oanda::fetch_oanda_candles;
use crate::timeframes::{aggregate_utc, interval_sec, native_map, parse_tf};
use crate::types::{now_ms, now_sec, ApiError, Bar, DAY_SEC};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use tokio::sync::{Mutex, RwLock};

pub const AUTO_BYTES: f64 = 50e6;
pub const PREFETCH_MONTHS: i64 = 3;
const GB: u64 = 1024 * 1024 * 1024;
const OANDA_EARLIEST_QUERY: i64 = 946_684_800; // 2000-01-01

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySettings {
    pub auto: bool,
    pub cap_gb: f64,
    pub alpaca: Option<AlpacaKeys>,
    pub oanda: Option<OandaKeys>,
}

impl Default for HistorySettings {
    fn default() -> Self {
        Self {
            auto: true,
            cap_gb: 2.0,
            alpaca: None,
            oanda: None,
        }
    }
}

pub fn month_bytes(key: &SeriesKey) -> f64 {
    if key.provider == "alpaca" {
        return 3e6;
    }
    let iv = interval_sec(&key.interval).max(1) as f64;
    (2.1e6 * 60.0 / iv).max(20e3)
}

#[derive(Debug, Clone)]
pub struct AskInfo {
    pub from: i64,
    pub to: i64,
    pub bytes: i64,
    pub months: usize,
}

impl AskInfo {
    pub fn to_json(&self) -> Value {
        json!({
            "from": self.from,
            "to": self.to,
            "bytes": self.bytes,
            "months": self.months,
        })
    }
}

pub struct OlderResult {
    pub bars: Vec<Bar>,
    pub done: bool,
    pub more: bool,
    pub ask: Option<Value>,
    pub error: Option<String>,
    pub error_code: Option<String>,
}

#[derive(Debug, Clone)]
pub struct DownloadJob {
    pub id: u64,
    pub key: SeriesKey,
    pub label: String,
    pub months: Vec<String>,
    pub total: usize,
    pub done: usize,
    pub taking: usize,
    pub bytes: usize,
    pub failed: usize,
    pub state: String,
    pub quiet: bool,
    pub top_up: bool,
    pub error: Option<String>,
    pub from: i64,
    pub to: i64,
    pub finished: Option<i64>,
    pub cancelled: Arc<AtomicBool>,
}

pub struct HistoryService {
    dir: std::path::PathBuf,
    pub store: Arc<HistoryStore>,
    pub exness: Arc<ExnessService>,
    http: reqwest::Client,
    settings: RwLock<HistorySettings>,
    jobs: Mutex<HashMap<u64, DownloadJob>>,
    next_id: AtomicU64,
    active: Mutex<usize>,
    inflight: Mutex<HashMap<String, Arc<tokio::sync::Notify>>>,
}

impl HistoryService {
    pub fn open(dir: &Path, http: reqwest::Client, exness: Arc<ExnessService>) -> Arc<Self> {
        let settings_path = dir.join("settings.json");
        let settings: HistorySettings = std::fs::read(&settings_path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let cap_bytes = (settings.cap_gb * GB as f64).round().max(0.0) as u64;
        let store = Arc::new(HistoryStore::new(dir.join("bars"), cap_bytes));
        Arc::new(Self {
            dir: dir.to_path_buf(),
            store,
            exness,
            http,
            settings: RwLock::new(settings),
            jobs: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            active: Mutex::new(0),
            inflight: Mutex::new(HashMap::new()),
        })
    }

    pub async fn get_settings(&self) -> HistorySettings {
        self.settings.read().await.clone()
    }

    pub async fn public_settings(&self) -> Value {
        let s = self.settings.read().await;
        let alpaca = s.alpaca.as_ref().map(|a| {
            let start: String = a.key_id.chars().take(4).collect();
            let end_skip = a.key_id.chars().count().saturating_sub(2);
            let end: String = a.key_id.chars().skip(end_skip).collect();
            json!({ "keyId": format!("{start}…{end}") })
        });
        let oanda = s.oanda.as_ref().map(|o| {
            let start: String = o.token.chars().take(4).collect();
            let end_skip = o.token.chars().count().saturating_sub(3);
            let end: String = o.token.chars().skip(end_skip).collect();
            json!({
                "env": o.env,
                "accountId": o.account_id,
                "token": format!("{start}…{end}"),
            })
        });
        json!({
            "auto": s.auto,
            "capGB": s.cap_gb,
            "alpaca": alpaca,
            "oanda": oanda,
        })
    }

    pub async fn update_settings(&self, patch: &Value) -> Result<Value, ApiError> {
        let mut next = self.settings.read().await.clone();
        if let Some(a) = patch.get("auto").and_then(|v| v.as_bool()) {
            next.auto = a;
        }
        if let Some(c) = patch.get("capGB").and_then(|v| v.as_f64()) {
            if c.is_finite() && (0.25..=200.0).contains(&c) {
                next.cap_gb = c;
            }
        }
        if let Some(alp) = patch.get("alpaca") {
            if alp.is_null() {
                next.alpaca = None;
            } else if let Some(obj) = alp.as_object() {
                let k = obj.get("keyId").and_then(|v| v.as_str()).unwrap_or("").trim();
                let sc = obj.get("secret").and_then(|v| v.as_str()).unwrap_or("").trim();
                next.alpaca = if !k.is_empty() && !sc.is_empty() {
                    Some(AlpacaKeys {
                        key_id: k.chars().take(100).collect(),
                        secret: sc.chars().take(200).collect(),
                    })
                } else {
                    None
                };
            }
        }
        if let Some(oa) = patch.get("oanda") {
            if oa.is_null() {
                next.oanda = None;
            } else if let Some(obj) = oa.as_object() {
                let tok = obj.get("token").and_then(|v| v.as_str()).unwrap_or("").trim();
                next.oanda = if !tok.is_empty() {
                    let env = if obj.get("env").and_then(|v| v.as_str()) == Some("live") {
                        "live".to_string()
                    } else {
                        "practice".to_string()
                    };
                    let acct = obj
                        .get("accountId")
                        .and_then(|v| v.as_str())
                        .map(|s| s.trim().chars().take(80).collect())
                        .filter(|s: &String| !s.is_empty());
                    Some(OandaKeys {
                        token: tok.chars().take(200).collect(),
                        env,
                        account_id: acct,
                    })
                } else {
                    None
                };
            }
        }
        self.store
            .cap_bytes
            .store((next.cap_gb * GB as f64).round().max(0.0) as u64, Ordering::Relaxed);
        tokio::fs::create_dir_all(&self.dir).await.ok();
        let file = self.dir.join("settings.json");
        let tmp = self.dir.join("settings.json.tmp");
        if let Ok(bytes) = serde_json::to_vec(&next) {
            if tokio::fs::write(&tmp, bytes).await.is_ok() {
                let _ = tokio::fs::rename(&tmp, &file).await;
            }
        }
        *self.settings.write().await = next;
        if patch.get("capGB").is_some() {
            let keep = self.busy_keys().await;
            self.store.enforce_cap(&keep).await;
        }
        Ok(self.status().await)
    }

    pub async fn first_bar(&self, key: &SeriesKey) -> Option<i64> {
        let mut idx = self.store.index(key).await;
        if idx.first.is_some()
            && (idx.first_asked.is_some_and(|a| now_sec() - a < DAY_SEC) || idx.first.is_some())
        {
            return idx.first;
        }
        let first = match key.provider.as_str() {
            p if is_binance_provider(p) => binance_first_bar(&self.http, p, &key.symbol, &key.interval)
                .await
                .ok()
                .flatten(),
            "alpaca" => Some(ALPACA_SINCE),
            "exness" => self.exness.first_bar(&key.symbol).await.ok().flatten(),
            "oanda" => {
                let o = self.settings.read().await.oanda.clone()?;
                fetch_oanda_candles(
                    &self.http,
                    &o,
                    &key.symbol,
                    "D",
                    "D",
                    Some(OANDA_EARLIEST_QUERY),
                    None,
                    1,
                    true,
                )
                .await
                .ok()
                .and_then(|bars| bars.first().map(|b| b.time).or(Some(1_104_537_600)))
            }
            _ => None,
        };
        if let Some(f) = first {
            idx.first = Some(f);
            idx.first_asked = Some(now_sec());
            self.store.save_index(key, &idx).await;
        }
        first
    }

    async fn fetch_source_month(
        &self,
        key: &SeriesKey,
        ym: &str,
        since: Option<i64>,
    ) -> Result<(Vec<Bar>, bool, usize), ApiError> {
        let now = now_sec();
        match key.provider.as_str() {
            p if is_binance_provider(p) => {
                let (_, end) = month_bounds(ym);
                if let Some(s) = since.filter(|_| end > now) {
                    let bars = binance_rest(&self.http, p, &key.symbol, &key.interval, s, now).await?;
                    let bytes = bars.len() * 60;
                    return Ok((bars, false, bytes));
                }
                binance_month(&self.http, p, &key.symbol, &key.interval, ym).await
            }
            "alpaca" => {
                let keys = self
                    .settings
                    .read()
                    .await
                    .alpaca
                    .clone()
                    .ok_or_else(|| ApiError::with_code(StatusCode::UNAUTHORIZED, "alpaca-auth", "No Alpaca key"))?;
                let (start, end) = month_bounds(ym);
                let bars = alpaca_bars(&self.http, &key.symbol, since.unwrap_or(start), end, &keys).await?;
                let bytes = bars.len() * 60;
                Ok((bars, end <= now - 16 * 60, bytes))
            }
            "oanda" => {
                let creds = self
                    .settings
                    .read()
                    .await
                    .oanda
                    .clone()
                    .ok_or_else(|| ApiError::with_code(StatusCode::UNAUTHORIZED, "oanda-auth", "No OANDA API token"))?;
                let (start, end) = month_bounds(ym);
                let tf = parse_tf(&key.interval);
                let gran = native_map("oanda")
                    .into_iter()
                    .find(|(id, _)| *id == key.interval)
                    .map(|(_, g)| g)
                    .unwrap_or("M1");
                let unit = tf.map(|t| t.unit.as_str()).unwrap_or("m");
                let bars = fetch_oanda_candles(
                    &self.http,
                    &creds,
                    &key.symbol,
                    gran,
                    unit,
                    Some(since.unwrap_or(start)),
                    Some(end.min(now)),
                    5000,
                    false,
                )
                .await?;
                let bytes = bars.len() * 60;
                Ok((bars, end <= now - interval_sec(&key.interval), bytes))
            }
            "exness" => {
                let h1_tf = parse_tf("1h").unwrap();
                let m1_key = SeriesKey {
                    provider: "exness".to_string(),
                    symbol: key.symbol.clone(),
                    interval: "1m".to_string(),
                };
                if key.interval == "1h" {
                    let idx1m = self.store.index(&m1_key).await;
                    if idx1m.months.get(ym).is_some_and(|m| m.complete) {
                        let m1_bars = self.store.read_month(&m1_key, ym).await;
                        let h1_bars = aggregate_utc(&m1_bars, &h1_tf);
                        let len = h1_bars.len();
                        return Ok((h1_bars, true, len * 60));
                    }
                    let (m1_bars, complete, bytes) = self.exness.fetch_month(&key.symbol, ym, since).await?;
                    self.store.write_month(&m1_key, ym, &m1_bars, complete).await;
                    let h1_bars = aggregate_utc(&m1_bars, &h1_tf);
                    return Ok((h1_bars, complete, bytes));
                }
                let (bars, complete, bytes) = self.exness.fetch_month(&key.symbol, ym, since).await?;
                let h1_bars = aggregate_utc(&bars, &h1_tf);
                if !h1_bars.is_empty() {
                    let h1_key = SeriesKey {
                        provider: "exness".to_string(),
                        symbol: key.symbol.clone(),
                        interval: "1h".to_string(),
                    };
                    self.store.write_month(&h1_key, ym, &h1_bars, complete).await;
                }
                Ok((bars, complete, bytes))
            }
            "yahoo" => Ok((Vec::new(), false, 0)),
            other => Err(ApiError::bad_request(format!("Unknown history source {other}"))),
        }
    }

    pub async fn ensure_month(&self, key: &SeriesKey, ym: &str) -> Result<usize, ApiError> {
        let lock_id = format!("{}|{}|{}|{ym}", key.provider, key.symbol, key.interval);
        loop {
            let existing = { self.inflight.lock().await.get(&lock_id).cloned() };
            if let Some(notify) = existing {
                notify.notified().await;
                let idx = self.store.index(key).await;
                if idx.months.get(ym).is_some_and(|m| m.complete) {
                    return Ok(0);
                }
            }
            let mut map = self.inflight.lock().await;
            if !map.contains_key(&lock_id) {
                let notify = Arc::new(tokio::sync::Notify::new());
                map.insert(lock_id.clone(), notify.clone());
                drop(map);
                let res = self.ensure_month_inner(key, ym).await;
                self.inflight.lock().await.remove(&lock_id);
                notify.notify_waiters();
                return res;
            }
        }
    }

    async fn ensure_month_inner(&self, key: &SeriesKey, ym: &str) -> Result<usize, ApiError> {
        let idx = self.store.index(key).await;
        if let Some(have) = idx.months.get(ym) {
            if have.complete {
                return Ok(0);
            }
        }
        if key.provider == "yahoo" {
            return Ok(0);
        }
        let since = idx
            .months
            .get(ym)
            .and_then(|h| h.last)
            .map(|l| l + interval_sec(&key.interval));
        let (bars, complete, bytes) = self.fetch_source_month(key, ym, since).await?;
        self.store.write_month(key, ym, &bars, complete).await;
        Ok(bytes)
    }

    fn has_month_fetcher(provider: &str) -> bool {
        provider != "yahoo"
    }

    pub async fn plan(&self, key: &SeriesKey, before: i64, count: usize, from: Option<i64>) -> (Vec<String>, Option<String>) {
        let first = self.first_bar(key).await;
        let idx = self.store.index(key).await;
        let last_month = month_of(before - 1);
        let floor = [first.map(month_of), from.map(month_of)]
            .into_iter()
            .flatten()
            .max();
        let step = interval_sec(&key.interval).max(1);
        let per_month = (30 * DAY_SEC / step).max(1) as usize;
        let mut months = Vec::new();
        let mut n = 0usize;

        if !Self::has_month_fetcher(&key.provider) {
            let mut stored: Vec<String> = idx
                .months
                .iter()
                .filter(|(m, meta)| m.as_str() <= last_month.as_str() && meta.n > 0 && floor.as_ref().is_none_or(|f| m.as_str() >= f.as_str()))
                .map(|(m, _)| m.clone())
                .collect();
            stored.sort();
            stored.reverse();
            for ym in stored {
                n += idx.months[&ym].n;
                months.push(ym);
                if from.is_none() && n >= count {
                    break;
                }
            }
            return (months, None);
        }

        let mut ym = last_month;
        for k in 0..600 {
            if let Some(ref fl) = floor {
                if ym.as_str() < fl.as_str() {
                    break;
                }
            }
            let full = idx
                .months
                .get(&ym)
                .filter(|m| m.complete)
                .map(|m| m.n)
                .unwrap_or(per_month);
            months.push(ym.clone());
            n += if k > 0 {
                full
            } else {
                let (st, _) = month_bounds(&ym);
                let up_to = ((before - st).max(0) / step + 1) as usize;
                full.min(up_to)
            };
            if from.is_none() && n >= count {
                break;
            }
            ym = prev_month(&ym);
        }
        (months, first.map(month_of))
    }

    pub async fn older(
        &self,
        key: &SeriesKey,
        before: i64,
        count: usize,
        from: Option<i64>,
        force: bool,
    ) -> OlderResult {
        let (months, first_month) = self.plan(key, before, count, from).await;
        let idx = self.store.index(key).await;
        let has_fetcher = Self::has_month_fetcher(&key.provider);
        let missing: Vec<String> = if has_fetcher {
            months
                .iter()
                .filter(|ym| !idx.months.get(*ym).is_some_and(|m| m.complete))
                .cloned()
                .collect()
        } else {
            Vec::new()
        };
        let bytes: f64 = missing
            .iter()
            .map(|ym| {
                let partial = idx.months.get(ym).is_some_and(|m| m.n > 0);
                if partial { month_bytes(key) / 2.0 } else { month_bytes(key) }
            })
            .sum();
        let auto = self.settings.read().await.auto;
        let mut ask = None;
        let mut err_msg = None;
        let mut err_code = None;
        if !missing.is_empty() && (force || (auto && bytes <= AUTO_BYTES)) {
            for ym in &missing {
                if let Err(e) = self.ensure_month(key, ym).await {
                    if err_msg.is_none() {
                        err_msg = Some(e.message);
                        err_code = e.code;
                    }
                }
            }
            let keep = [vec![key.clone()], self.busy_keys().await].concat();
            self.store.enforce_cap(&keep).await;
        } else if !missing.is_empty() {
            ask = Some(
                AskInfo {
                    from: month_bounds(missing.last().unwrap()).0,
                    to: month_bounds(missing.first().unwrap()).1,
                    bytes: bytes.round() as i64,
                    months: missing.len(),
                }
                .to_json(),
            );
        }
        let oldest = months.last().map(|ym| month_bounds(ym).0).unwrap_or(before);
        let start = from.map(|f| f.max(oldest)).unwrap_or(oldest);
        let mut bars = self.store.range(key, start, before).await;
        if from.is_none() && bars.len() > count {
            bars = bars[bars.len() - count..].to_vec();
        }
        let reached_start = first_month.is_some()
            && months.last() == first_month.as_ref()
            && ask.is_none()
            && err_msg.is_none();
        let ran_out = !has_fetcher && bars.is_empty();
        OlderResult {
            bars,
            done: reached_start || ran_out,
            more: false,
            ask,
            error: err_msg,
            error_code: err_code,
        }
    }

    pub async fn window(&self, key: &SeriesKey, from: i64, count: usize, force: bool) -> OlderResult {
        let first = if Self::has_month_fetcher(&key.provider) {
            self.first_bar(key).await
        } else {
            None
        };
        let start = first.map(|f| from.max(f)).unwrap_or(from);
        let idx = self.store.index(key).await;
        let step = interval_sec(&key.interval).max(1);
        let now_m = month_of(now_sec());
        let mut months = Vec::new();
        let mut n = 0usize;
        if !Self::has_month_fetcher(&key.provider) {
            let start_m = month_of(start);
            let mut stored: Vec<String> = idx
                .months
                .iter()
                .filter(|(m, meta)| m.as_str() >= start_m.as_str() && meta.n > 0)
                .map(|(m, _)| m.clone())
                .collect();
            stored.sort();
            for ym in stored {
                n += idx.months[&ym].n;
                months.push(ym);
                if n >= count {
                    break;
                }
            }
        } else {
            let mut ym = month_of(start);
            while ym.as_str() <= now_m.as_str() && months.len() < 600 {
                let (_, end) = month_bounds(&ym);
                let full = idx
                    .months
                    .get(&ym)
                    .filter(|m| m.complete)
                    .map(|m| m.n)
                    .unwrap_or((30 * DAY_SEC / step).max(1) as usize);
                months.push(ym.clone());
                n += if months.len() > 1 {
                    full
                } else {
                    full.min(((end - start).max(0) / step + 1) as usize)
                };
                if n >= count {
                    break;
                }
                ym = next_month(&ym);
            }
        }
        let has_fetcher = Self::has_month_fetcher(&key.provider);
        let missing: Vec<String> = if has_fetcher {
            months
                .iter()
                .filter(|ym| !idx.months.get(*ym).is_some_and(|m| m.complete))
                .cloned()
                .collect()
        } else {
            Vec::new()
        };
        let bytes: f64 = missing
            .iter()
            .map(|ym| if idx.months.get(ym).is_some_and(|m| m.n > 0) { month_bytes(key) / 2.0 } else { month_bytes(key) })
            .sum();
        let auto = self.settings.read().await.auto;
        if !missing.is_empty() && !(force || (auto && bytes <= AUTO_BYTES)) {
            return OlderResult {
                bars: Vec::new(),
                done: false,
                more: true,
                ask: Some(
                    AskInfo {
                        from: month_bounds(missing.first().unwrap()).0,
                        to: month_bounds(missing.last().unwrap()).1,
                        bytes: bytes.round() as i64,
                        months: missing.len(),
                    }
                    .to_json(),
                ),
                error: None,
                error_code: None,
            };
        }
        let mut err_msg = None;
        let mut err_code = None;
        if !missing.is_empty() {
            for ym in &missing {
                if let Err(e) = self.ensure_month(key, ym).await {
                    if err_msg.is_none() {
                        err_msg = Some(e.message);
                        err_code = e.code;
                    }
                }
            }
            let keep = [vec![key.clone()], self.busy_keys().await].concat();
            self.store.enforce_cap(&keep).await;
        }
        let bars = if let Some(last) = months.last() {
            let mut b = self.store.range(key, start, month_bounds(last).1).await;
            if b.len() > count {
                b.truncate(count);
            }
            b
        } else {
            Vec::new()
        };
        let more = bars.len() >= count
            || months.last().is_some_and(|last| {
                last.as_str() < now_m.as_str()
                    && (has_fetcher || idx.months.iter().any(|(m, meta)| m.as_str() > last.as_str() && meta.n > 0))
            });
        OlderResult {
            bars,
            done: false,
            more,
            ask: None,
            error: err_msg,
            error_code: err_code,
        }
    }

    pub async fn busy_keys(&self) -> Vec<SeriesKey> {
        self.jobs
            .lock()
            .await
            .values()
            .filter(|j| j.state == "queued" || j.state == "running")
            .map(|j| j.key.clone())
            .collect()
    }

    pub async fn download(
        self: &Arc<Self>,
        key: SeriesKey,
        from: Option<i64>,
        to: Option<i64>,
        quiet: bool,
    ) -> DownloadJob {
        let now = now_sec();
        let first = self.first_bar(&key).await;
        let start = from.unwrap_or(0).max(first.or(from).unwrap_or(0));
        let end = to.unwrap_or(now).min(now);
        let idx = self.store.index(&key).await;
        let mut months: Vec<String> = months_between(&month_of(start), &month_of((end - 1).max(start)))
            .into_iter()
            .filter(|ym| !idx.months.get(ym).is_some_and(|m| m.complete))
            .collect();
        months.reverse();

        let current = month_of(now);
        let top_up = months.len() == 1 && months[0] == current && idx.months.contains_key(&current);
        let final_quiet = if top_up { true } else { quiet };

        {
            let mut jobs = self.jobs.lock().await;
            if let Some(same) = jobs
                .values_mut()
                .find(|j| (j.state == "queued" || j.state == "running") && j.key.id() == key.id())
            {
                for ym in &months {
                    if !same.months.contains(ym) {
                        same.months.push(ym.clone());
                    }
                }
                same.total = same.months.len();
                same.from = same.from.min(start);
                same.to = same.to.max(end);
                if !top_up && same.months.iter().any(|ym| ym != &current) {
                    same.top_up = false;
                }
                if !final_quiet {
                    same.quiet = false;
                }
                return same.clone();
            }
            let id = self.next_id.fetch_add(1, Ordering::Relaxed);
            let job = DownloadJob {
                id,
                label: key.label(),
                key,
                total: months.len(),
                months,
                done: 0,
                taking: 0,
                bytes: 0,
                failed: 0,
                state: if end <= start { "done".into() } else { "queued".into() },
                quiet: final_quiet,
                top_up,
                error: None,
                from: start,
                to: end,
                finished: None,
                cancelled: Arc::new(AtomicBool::new(false)),
            };
            let ret = job.clone();
            jobs.insert(id, job);
            drop(jobs);
            self.pump();
            return ret;
        }
    }

    pub async fn prefetch(self: &Arc<Self>, key: SeriesKey) {
        if !self.settings.read().await.auto {
            return;
        }
        let now = now_sec();
        let ym = month_of(now - PREFETCH_MONTHS * 31 * DAY_SEC);
        let to = if is_binance_provider(&key.provider) {
            month_bounds(&month_of(now)).0
        } else {
            now
        };
        self.download(key, Some(month_bounds(&ym).0), Some(to), true).await;
    }

    pub async fn cancel(&self, id: u64) -> bool {
        let mut jobs = self.jobs.lock().await;
        let Some(job) = jobs.get_mut(&id) else { return false; };
        if job.state == "done" || job.state == "error" {
            return false;
        }
        job.state = "cancelled".to_string();
        job.cancelled.store(true, Ordering::Relaxed);
        true
    }

    fn pump(self: &Arc<Self>) {
        let me = self.clone();
        tokio::spawn(async move {
            loop {
                let task = {
                    let mut active = me.active.lock().await;
                    if *active >= 2 {
                        break;
                    }
                    let mut jobs = me.jobs.lock().await;
                    let picked = jobs.values_mut().find(|j| {
                        (j.state == "queued" || j.state == "running")
                            && j.done + j.taking < j.months.len()
                            && !j.cancelled.load(Ordering::Relaxed)
                    });
                    let Some(job) = picked else { break; };
                    let ym = job.months[job.done + job.taking].clone();
                    job.taking += 1;
                    job.state = "running".to_string();
                    *active += 1;
                    (job.id, job.key.clone(), ym, job.cancelled.clone())
                };

                let me2 = me.clone();
                tokio::spawn(async move {
                    let (job_id, key, ym, cancel_flag) = task;
                    let res = if cancel_flag.load(Ordering::Relaxed) {
                        Err(ApiError::bad_request("cancelled"))
                    } else {
                        me2.ensure_month(&key, &ym).await
                    };
                    let mut enforce = false;
                    {
                        let mut jobs = me2.jobs.lock().await;
                        if let Some(j) = jobs.get_mut(&job_id) {
                            j.taking = j.taking.saturating_sub(1);
                            match res {
                                Ok(bytes) => {
                                    j.bytes += bytes;
                                    j.done += 1;
                                }
                                Err(e) => {
                                    if j.state != "cancelled" {
                                        j.done += 1;
                                        if matches!(e.code.as_deref(), Some("alpaca-auth" | "oanda-auth")) || e.status == StatusCode::BAD_REQUEST {
                                            j.state = "error".to_string();
                                            j.error = e.code.or(Some(e.message));
                                        } else {
                                            j.failed += 1;
                                        }
                                    }
                                }
                            }
                            if j.state == "running" && j.done >= j.months.len() {
                                j.state = if j.failed > 0 && j.failed == j.total {
                                    "error".to_string()
                                } else {
                                    "done".to_string()
                                };
                                j.finished = Some(now_ms());
                                enforce = true;
                            }
                        }
                        let now = now_ms();
                        jobs.retain(|_, j| j.finished.is_none_or(|f| now - f <= 600_000));
                    }
                    {
                        let mut active = me2.active.lock().await;
                        *active = active.saturating_sub(1);
                    }
                    if enforce {
                        let keep = [vec![key], me2.busy_keys().await].concat();
                        me2.store.enforce_cap(&keep).await;
                    }
                    me2.pump();
                });
            }
        });
    }

    pub async fn status(&self) -> Value {
        let pub_settings = self.public_settings().await;
        let total_bytes = self.store.total_bytes().await;
        let jobs_json: Vec<Value> = self
            .jobs
            .lock()
            .await
            .values()
            .filter(|j| !(j.quiet && j.state == "done"))
            .map(|j| {
                json!({
                    "id": j.id,
                    "provider": j.key.provider,
                    "label": j.label,
                    "done": j.done,
                    "total": j.total,
                    "bytes": j.bytes,
                    "state": j.state,
                    "quiet": j.quiet,
                    "topUp": j.top_up,
                    "error": j.error,
                })
            })
            .collect();
        let mut obj = pub_settings.as_object().cloned().unwrap_or_default();
        obj.insert("totalBytes".into(), json!(total_bytes));
        obj.insert("jobs".into(), json!(jobs_json));
        Value::Object(obj)
    }

    pub async fn remove(&self, symbol: Option<&str>) -> Value {
        if symbol.is_none() {
            let ids: Vec<u64> = self.jobs.lock().await.keys().copied().collect();
            for id in ids {
                self.cancel(id).await;
            }
        }
        self.store.remove_symbol(symbol).await;
        self.status().await
    }
}
