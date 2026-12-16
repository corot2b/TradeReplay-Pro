use crate::types::{gunzip_bytes, gzip_bytes, now_ms, Bar, DAY_SEC};
use chrono::{Datelike, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use tokio::sync::Mutex;

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct SeriesKey {
    pub provider: String,
    pub symbol: String,
    pub interval: String,
}

impl SeriesKey {
    pub fn id(&self) -> String {
        format!("{}|{}|{}", self.provider, self.symbol, self.interval)
    }

    pub fn label(&self) -> String {
        format!("{} {}", self.symbol, self.interval.replace("+ext", ""))
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct MonthMeta {
    pub n: usize,
    pub first: Option<i64>,
    pub last: Option<i64>,
    pub complete: bool,
    pub bytes: usize,
    #[serde(default, rename = "completeDays")]
    pub complete_days: Vec<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesIndex {
    pub months: BTreeMap<String, MonthMeta>,
    #[serde(default)]
    pub used: i64,
    #[serde(default)]
    pub first: Option<i64>,
    #[serde(default)]
    pub first_asked: Option<i64>,
}

pub fn month_of(t: i64) -> String {
    let dt = Utc
        .timestamp_opt(t, 0)
        .single()
        .unwrap_or_else(|| Utc.timestamp_opt(0, 0).unwrap());
    format!("{:04}-{:02}", dt.year(), dt.month())
}

pub fn month_bounds(ym: &str) -> (i64, i64) {
    let mut parts = ym.split('-');
    let y: i32 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(1970);
    let m: u32 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(1).clamp(1, 12);
    let start = Utc.with_ymd_and_hms(y, m, 1, 0, 0, 0).single().unwrap().timestamp();
    let (ny, nm) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
    let end = Utc.with_ymd_and_hms(ny, nm, 1, 0, 0, 0).single().unwrap().timestamp();
    (start, end)
}

pub fn months_between(a: &str, b: &str) -> Vec<String> {
    let mut out = Vec::new();
    let parse_ym = |s: &str| -> (i32, u32) {
        let mut p = s.split('-');
        (
            p.next().and_then(|x| x.parse().ok()).unwrap_or(1970),
            p.next().and_then(|x| x.parse().ok()).unwrap_or(1).clamp(1, 12),
        )
    };
    let (mut y, mut m) = parse_ym(a);
    let (y2, m2) = parse_ym(b);
    while y < y2 || (y == y2 && m <= m2) {
        out.push(format!("{y:04}-{m:02}"));
        m += 1;
        if m > 12 {
            m = 1;
            y += 1;
        }
        if out.len() > 2000 {
            break;
        }
    }
    out
}

pub fn safe_name(s: &str) -> Result<String, String> {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
            out.push(ch);
        } else {
            out.push_str(&format!("~{:02x}", ch as u32));
        }
    }
    if out.is_empty() || out.len() > 120 {
        return Err(format!("Bad name: {s}"));
    }
    Ok(out)
}

pub struct HistoryStore {
    pub dir: PathBuf,
    pub cap_bytes: std::sync::atomic::AtomicU64,
    indexes: Mutex<HashMap<String, SeriesIndex>>,
    write_lock: Mutex<()>,
}

impl HistoryStore {
    pub fn new(dir: PathBuf, cap_bytes: u64) -> Self {
        Self {
            dir,
            cap_bytes: std::sync::atomic::AtomicU64::new(cap_bytes),
            indexes: Mutex::new(HashMap::new()),
            write_lock: Mutex::new(()),
        }
    }

    pub fn series_dir(&self, key: &SeriesKey) -> Option<PathBuf> {
        let p = safe_name(&key.provider).ok()?;
        let s = safe_name(&key.symbol).ok()?;
        let i = safe_name(&key.interval).ok()?;
        Some(self.dir.join(p).join(s).join(i))
    }

    pub async fn index(&self, key: &SeriesKey) -> SeriesIndex {
        let id = key.id();
        {
            let map = self.indexes.lock().await;
            if let Some(idx) = map.get(&id) {
                return idx.clone();
            }
        }
        let mut idx = SeriesIndex::default();
        if let Some(dir) = self.series_dir(key) {
            if let Ok(bytes) = tokio::fs::read(dir.join("index.json")).await {
                if let Ok(parsed) = serde_json::from_slice::<SeriesIndex>(&bytes) {
                    idx = parsed;
                }
            }
        }
        self.indexes.lock().await.insert(id, idx.clone());
        idx
    }

    pub async fn save_index(&self, key: &SeriesKey, idx: &SeriesIndex) {
        let Some(dir) = self.series_dir(key) else { return; };
        if tokio::fs::create_dir_all(&dir).await.is_err() {
            return;
        }
        let tmp = dir.join(format!("index.json.{}.tmp", std::process::id()));
        if let Ok(data) = serde_json::to_vec(idx) {
            if tokio::fs::write(&tmp, data).await.is_ok() {
                let _ = tokio::fs::rename(&tmp, dir.join("index.json")).await;
            }
        }
        self.indexes.lock().await.insert(key.id(), idx.clone());
    }

    pub async fn read_month(&self, key: &SeriesKey, ym: &str) -> Vec<Bar> {
        let Some(dir) = self.series_dir(key) else { return Vec::new(); };
        let Ok(gz) = tokio::fs::read(dir.join(format!("{ym}.json.gz"))).await else {
            return Vec::new();
        };
        let Ok(raw) = gunzip_bytes(&gz) else { return Vec::new(); };
        let Ok(rows) = serde_json::from_slice::<Vec<Vec<Value>>>(&raw) else {
            return Vec::new();
        };
        rows.into_iter()
            .filter_map(|r| {
                if r.len() < 5 {
                    return None;
                }
                // Older caches wrote every field as f64, including the Unix timestamp.
                let time = r[0].as_i64().or_else(|| r[0].as_f64()
                    .filter(|t| t.is_finite() && t.fract() == 0.0)
                    .map(|t| t as i64))?;
                let open = r[1].as_f64()?;
                let high = r[2].as_f64()?;
                let low = r[3].as_f64()?;
                let close = r[4].as_f64()?;
                let volume = r.get(5).and_then(|v| v.as_f64()).unwrap_or(0.0);
                Some(Bar { time, utc_time: None, open, high, low, close, volume })
            })
            .collect()
    }

    pub async fn write_month(&self, key: &SeriesKey, ym: &str, bars: &[Bar], complete: bool) {
        let _guard = self.write_lock.lock().await;
        let Some(dir) = self.series_dir(key) else { return; };
        if tokio::fs::create_dir_all(&dir).await.is_err() {
            return;
        }
        let existing = self.read_month(key, ym).await;
        let mut by_time: BTreeMap<i64, Bar> = BTreeMap::new();
        for b in existing {
            by_time.insert(b.time, b);
        }
        let (start, end) = month_bounds(ym);
        for b in bars {
            if b.time >= start && b.time < end {
                by_time.insert(b.time, b.clone());
            }
        }
        let merged: Vec<Bar> = by_time.into_values().collect();
        let arrays: Vec<Value> = merged
            .iter()
            .map(|b| serde_json::json!([b.time, b.open, b.high, b.low, b.close, b.volume]))
            .collect();
        let Ok(json_bytes) = serde_json::to_vec(&arrays) else { return; };
        let Ok(gz) = gzip_bytes(&json_bytes) else { return; };
        let file = dir.join(format!("{ym}.json.gz"));
        let tmp = dir.join(format!("{ym}.{}.tmp", std::process::id()));
        if tokio::fs::write(&tmp, &gz).await.is_ok() {
            let _ = tokio::fs::rename(&tmp, &file).await;
        }
        let mut idx = self.index(key).await;
        let old = idx.months.get(ym).cloned().unwrap_or_default();
        let meta = MonthMeta {
            n: merged.len(),
            first: merged.first().map(|b| b.time),
            last: merged.last().map(|b| b.time),
            complete: complete || old.complete,
            bytes: gz.len(),
            complete_days: old.complete_days,
        };
        idx.months.insert(ym.to_string(), meta);
        idx.used = now_ms();
        self.save_index(key, &idx).await;
    }

    pub async fn mark_day_complete(&self, key: &SeriesKey, ym: &str, day: i64) {
        let _guard = self.write_lock.lock().await;
        let mut idx = self.index(key).await;
        let Some(meta) = idx.months.get_mut(ym) else { return; };
        if !meta.complete_days.contains(&day) {
            meta.complete_days.push(day);
            meta.complete_days.sort_unstable();
            self.save_index(key, &idx).await;
        }
    }

    pub async fn range(&self, key: &SeriesKey, from: i64, to: i64) -> Vec<Bar> {
        let idx = self.index(key).await;
        let mut out = Vec::new();
        if to <= from {
            return out;
        }
        let first_m = month_of(from);
        let last_m = month_of((to - 1).max(from));
        for ym in months_between(&first_m, &last_m) {
            if idx.months.get(&ym).is_none_or(|m| m.n == 0) {
                continue;
            }
            for b in self.read_month(key, &ym).await {
                if b.time >= from && b.time < to {
                    out.push(b);
                }
            }
        }
        out.sort_by_key(|b| b.time);
        out
    }

    pub async fn total_bytes(&self) -> u64 {
        let dir = self.dir.clone();
        tokio::task::spawn_blocking(move || sum_dir_bytes(&dir))
            .await
            .unwrap_or(0)
    }

    pub async fn enforce_cap(&self, keep: &[SeriesKey]) {
        let cap = self.cap_bytes.load(std::sync::atomic::Ordering::Relaxed);
        if cap == 0 {
            return;
        }
        let mut total = self.total_bytes().await;
        if total <= cap {
            return;
        }
        let keep_dirs: Vec<PathBuf> = keep.iter().filter_map(|k| self.series_dir(k)).collect();
        let root = self.dir.clone();
        let removed_any = tokio::task::spawn_blocking(move || {
            let mut series = collect_series(&root);
            series.sort_by_key(|s| s.2);
            let mut changed = false;
            for (dir, bytes, _) in series {
                if total <= cap {
                    break;
                }
                if keep_dirs.iter().any(|k| k == &dir) {
                    continue;
                }
                if std::fs::remove_dir_all(&dir).is_ok() {
                    total = total.saturating_sub(bytes);
                    changed = true;
                }
            }
            changed
        })
        .await
        .unwrap_or(false);
        if removed_any {
            self.indexes.lock().await.clear();
        }
    }

    pub async fn remove_symbol(&self, symbol: Option<&str>) {
        let _guard = self.write_lock.lock().await;
        match symbol {
            None => {
                let _ = tokio::fs::remove_dir_all(&self.dir).await;
            }
            Some(sym) => {
                if let Ok(target) = safe_name(sym) {
                    if let Ok(mut provs) = tokio::fs::read_dir(&self.dir).await {
                        while let Ok(Some(pe)) = provs.next_entry().await {
                            let sym_dir = pe.path().join(&target);
                            let _ = tokio::fs::remove_dir_all(&sym_dir).await;
                        }
                    }
                }
            }
        }
        self.indexes.lock().await.clear();
    }
}

fn sum_dir_bytes(path: &Path) -> u64 {
    let Ok(rd) = std::fs::read_dir(path) else { return 0; };
    let mut sum = 0u64;
    for entry in rd.flatten() {
        let p = entry.path();
        if p.is_dir() {
            sum += sum_dir_bytes(&p);
        } else if let Ok(md) = entry.metadata() {
            sum += md.len();
        }
    }
    sum
}

fn collect_series(root: &Path) -> Vec<(PathBuf, u64, i64)> {
    let mut out = Vec::new();
    let Ok(provs) = std::fs::read_dir(root) else { return out; };
    for pe in provs.flatten() {
        let Ok(syms) = std::fs::read_dir(pe.path()) else { continue; };
        for se in syms.flatten() {
            let Ok(ivs) = std::fs::read_dir(se.path()) else { continue; };
            for ie in ivs.flatten() {
                let dir = ie.path();
                if !dir.is_dir() {
                    continue;
                }
                let bytes = sum_dir_bytes(&dir);
                let used = std::fs::read(dir.join("index.json"))
                    .ok()
                    .and_then(|b| serde_json::from_slice::<SeriesIndex>(&b).ok())
                    .map(|idx| idx.used)
                    .unwrap_or(0);
                out.push((dir, bytes, used));
            }
        }
    }
    out
}

pub fn prev_month(ym: &str) -> String {
    let mut parts = ym.split('-');
    let y: i32 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(1970);
    let m: u32 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(1);
    if m <= 1 {
        format!("{:04}-12", y - 1)
    } else {
        format!("{y:04}-{:02}", m - 1)
    }
}

pub fn next_month(ym: &str) -> String {
    let mut parts = ym.split('-');
    let y: i32 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(1970);
    let m: u32 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(1);
    if m >= 12 {
        format!("{:04}-01", y + 1)
    } else {
        format!("{y:04}-{:02}", m + 1)
    }
}

pub fn day_sec() -> i64 {
    DAY_SEC
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cache_roundtrip_merges_bars_and_reads_legacy_decimal_timestamps() {
        let dir = std::env::temp_dir().join(format!("tradereplay-history-{}", rand::random::<u64>()));
        let store = HistoryStore::new(dir.clone(), 0);
        let key = SeriesKey { provider: "exness".into(), symbol: "XAUUSD".into(), interval: "1m".into() };
        let start = month_bounds("2024-01").0;
        let bar = Bar { time: start, utc_time: None, open: 2000.0, high: 2002.0, low: 1999.0, close: 2001.0, volume: 12.0 };
        store.write_month(&key, "2024-01", &[bar.clone()], false).await;
        let mut next = bar.clone();
        next.time += 60;
        store.write_month(&key, "2024-01", &[next], true).await;
        store.mark_day_complete(&key, "2024-01", start).await;
        let reopened = HistoryStore::new(dir.clone(), 0);
        let bars = reopened.range(&key, start, start + 120).await;
        assert_eq!(bars.len(), 2, "cached candles must survive merging and reopening");
        assert_eq!(bars[0].time, start);
        assert_eq!(bars[0].close, bar.close);
        assert_eq!(bars[1].time, start + 60);
        assert_eq!(
            reopened.index(&key).await.months["2024-01"].complete_days,
            vec![start]
        );

        let legacy = serde_json::to_vec(&vec![[start as f64, 2000.0, 2002.0, 1999.0, 2001.0, 12.0]]).unwrap();
        tokio::fs::write(store.series_dir(&key).unwrap().join("2024-01.json.gz"), gzip_bytes(&legacy).unwrap()).await.unwrap();
        let bars = reopened.read_month(&key, "2024-01").await;
        assert_eq!(bars.len(), 1, "existing app caches must remain readable");
        assert_eq!(bars[0].time, start);
        tokio::fs::remove_dir_all(dir).await.unwrap();
    }
}
