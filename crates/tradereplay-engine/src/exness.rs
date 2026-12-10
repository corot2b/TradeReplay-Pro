use crate::history::HistoryService;
use crate::history_store::{month_bounds, month_of, months_between, prev_month, SeriesKey};
use crate::instruments::{all_exness_instruments, exness_symbol_meta, to_exness_symbol};
use crate::timeframes::{aggregate_utc, base_plan, parse_tf, make_tf, Timeframe, TfUnit};
use crate::types::{now_ms, now_sec, round_dec, ApiError, Bar, DAY_SEC};
use chrono::{Datelike, TimeZone, Utc};
use flate2::{Decompress, FlushDecompress, Status};
use futures_util::StreamExt;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::RwLock;

const EXNESS_BASE: &str = "https://ticks.ex2archive.com/ticks";
const EXNESS_UA: &str = "TradeReplayPro/0.1 (market history reader)";

pub fn exness_key(symbol: &str, tf_str: &str) -> Option<SeriesKey> {
    let (src, raw) = symbol.split_once(':')?;
    if src != "EXNESS" {
        return None;
    }
    let ticker = to_exness_symbol(raw);
    let tf = parse_tf(tf_str)?;
    let plan = base_plan(&tf, "exness")?;
    if ticker.is_empty() {
        return None;
    }
    Some(SeriesKey {
        provider: "exness".to_string(),
        symbol: ticker,
        interval: plan.base.id,
    })
}

#[derive(Default)]
struct TickBarBuilder {
    precision: i32,
    cur_min_key: String,
    cur_min: i64,
    has_cur: bool,
    o: f64,
    h: f64,
    l: f64,
    c: f64,
    v: f64,
    bars: Vec<Bar>,
    tail: String,
}

impl TickBarBuilder {
    fn new(precision: i32) -> Self {
        Self {
            precision: precision.clamp(2, 6),
            ..Default::default()
        }
    }

    fn consume_bytes(&mut self, bytes: &[u8]) {
        let s = String::from_utf8_lossy(bytes);
        let mut tail = std::mem::take(&mut self.tail);
        tail.push_str(&s);
        let mut start = 0usize;
        while let Some(rel_nl) = tail[start..].find('\n') {
            let nl = start + rel_nl;
            let end = if nl > start && tail.as_bytes()[nl - 1] == b'\r' {
                nl - 1
            } else {
                nl
            };
            self.process_line(&tail[start..end]);
            start = nl + 1;
        }
        if start > 0 {
            tail.drain(..start);
        }
        self.tail = tail;
    }

    fn process_line(&mut self, line: &str) {
        if line.is_empty() || line.as_bytes().get(1) == Some(&b'E') {
            return; // header "Exness","Symbol","Timestamp","Bid","Ask"
        }
        let Some(c1) = line.find(',') else { return; };
        let Some(c2) = line[c1 + 1..].find(',').map(|x| c1 + 1 + x) else { return; };
        let Some(ts_q) = line[c2 + 1..].find('"').map(|x| c2 + 1 + x) else { return; };
        let ts_start = ts_q + 1;
        let Some(ts_end) = line[ts_start..].find('"').map(|x| ts_start + x) else { return; };
        if ts_end < ts_start + 16 || ts_end + 2 > line.len() {
            return;
        }
        let rest = &line[ts_end + 2..];
        let Some(comma) = rest.find(',') else { return; };
        let Ok(bid) = rest[..comma].trim().parse::<f64>() else { return; };
        if !(bid >= 0.0) {
            return;
        }
        let ask_slice = rest[comma + 1..].trim();
        let mid_raw = if let Some(ask) = ask_slice.parse::<f64>().ok().filter(|a| *a >= 0.0) {
            (bid + ask) * 0.5
        } else {
            bid
        };
        let mid = round_dec(mid_raw, self.precision).unwrap_or(mid_raw);
        let min_str = &line[ts_start..ts_start + 16];
        if min_str == self.cur_min_key {
            self.h = self.h.max(mid);
            self.l = self.l.min(mid);
            self.c = mid;
            self.v += 1.0;
        } else {
            let Some(min_ts) = parse_min_timestamp(min_str) else { return; };
            if self.has_cur {
                self.bars.push(Bar {
                    time: self.cur_min,
                    utc_time: None,
                    open: self.o,
                    high: self.h,
                    low: self.l,
                    close: self.c,
                    volume: self.v,
                });
            }
            self.cur_min_key.clear();
            self.cur_min_key.push_str(min_str);
            self.cur_min = min_ts;
            self.has_cur = true;
            self.o = mid;
            self.h = mid;
            self.l = mid;
            self.c = mid;
            self.v = 1.0;
        }
    }

    fn finish(mut self) -> Vec<Bar> {
        if !self.tail.is_empty() {
            let rem = std::mem::take(&mut self.tail);
            self.process_line(&rem);
        }
        if self.has_cur {
            self.bars.push(Bar {
                time: self.cur_min,
                utc_time: None,
                open: self.o,
                high: self.h,
                low: self.l,
                close: self.c,
                volume: self.v,
            });
        }
        self.bars
    }
}

fn parse_min_timestamp(s: &str) -> Option<i64> {
    if s.len() < 16 {
        return None;
    }
    let y: i32 = s[0..4].parse().ok()?;
    let m: u32 = s[5..7].parse().ok()?;
    let d: u32 = s[8..10].parse().ok()?;
    let hh: u32 = s[11..13].parse().ok()?;
    let mm: u32 = s[14..16].parse().ok()?;
    Utc.with_ymd_and_hms(y, m, d, hh, mm, 0)
        .single()
        .map(|dt| dt.timestamp())
}

/// Streams a single-entry ZIP from `url` and aggregates tick midpoints into 1m bars on the fly.
pub async fn stream_exness_zip_1m(http: &reqwest::Client, url: &str, precision: i32) -> Result<Vec<Bar>, ApiError> {
    let res = http
        .get(url)
        .header("User-Agent", EXNESS_UA)
        .timeout(Duration::from_secs(600))
        .send()
        .await
        .map_err(|e| ApiError::bad_gateway(format!("Exness fetch failed: {e}")))?;
    if res.status().as_u16() == 404 {
        return Ok(Vec::new());
    }
    if !res.status().is_success() {
        return Err(ApiError::bad_gateway(format!("Exness HTTP {}", res.status())));
    }
    let mut stream = res.bytes_stream();
    let mut header_buf: Vec<u8> = Vec::new();
    let mut header_parsed = false;
    let mut comp_method: u16 = 0;
    let mut decomp = Decompress::new(false);
    let mut out_buf = vec![0u8; 64 * 1024];
    let mut builder = TickBarBuilder::new(precision);

    let feed_payload = |method: u16, input: &[u8], decomp: &mut Decompress, out_buf: &mut [u8], builder: &mut TickBarBuilder| -> Result<(), ApiError> {
        if method == 0 {
            builder.consume_bytes(input);
            return Ok(());
        }
        let mut offset = 0usize;
        while offset < input.len() {
            let before_in = decomp.total_in();
            let before_out = decomp.total_out();
            let status = decomp
                .decompress(&input[offset..], out_buf, FlushDecompress::None)
                .map_err(|e| ApiError::bad_gateway(format!("Exness deflate error: {e}")))?;
            let read_in = (decomp.total_in() - before_in) as usize;
            let wrote_out = (decomp.total_out() - before_out) as usize;
            if wrote_out > 0 {
                builder.consume_bytes(&out_buf[..wrote_out]);
            }
            offset += read_in;
            if status == Status::StreamEnd {
                break;
            }
            if read_in == 0 && wrote_out == 0 {
                break;
            }
        }
        Ok(())
    };

    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| ApiError::bad_gateway(format!("Exness stream error: {e}")))?;
        if !header_parsed {
            header_buf.extend_from_slice(&chunk);
            if header_buf.len() >= 30 {
                comp_method = u16::from_le_bytes(header_buf[8..10].try_into().unwrap());
                let fn_len = u16::from_le_bytes(header_buf[26..28].try_into().unwrap()) as usize;
                let ex_len = u16::from_le_bytes(header_buf[28..30].try_into().unwrap()) as usize;
                let data_offset = 30 + fn_len + ex_len;
                if header_buf.len() >= data_offset {
                    if comp_method != 0 && comp_method != 8 {
                        return Err(ApiError::bad_gateway(format!(
                            "Unsupported Exness ZIP compression method {comp_method}"
                        )));
                    }
                    header_parsed = true;
                    let first = &header_buf[data_offset..];
                    if !first.is_empty() {
                        feed_payload(comp_method, first, &mut decomp, &mut out_buf, &mut builder)?;
                    }
                    header_buf.clear();
                    header_buf.shrink_to_fit();
                }
            }
        } else if !chunk.is_empty() {
            feed_payload(comp_method, &chunk, &mut decomp, &mut out_buf, &mut builder)?;
        }
    }
    if header_parsed && comp_method == 8 {
        loop {
            let before_out = decomp.total_out();
            let status = match decomp.decompress(&[], &mut out_buf, FlushDecompress::Finish) {
                Ok(st) => st,
                Err(_) => break,
            };
            let wrote = (decomp.total_out() - before_out) as usize;
            if wrote > 0 {
                builder.consume_bytes(&out_buf[..wrote]);
            }
            if status == Status::StreamEnd || wrote == 0 {
                break;
            }
        }
    }
    Ok(builder.finish())
}

async fn list_exness_dir(http: &reqwest::Client, base: &str, subpath: &str) -> Result<Vec<Value>, ApiError> {
    let res = http
        .get(format!("{base}/{subpath}"))
        .header("User-Agent", EXNESS_UA)
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| ApiError::bad_gateway(format!("Exness listing error: {e}")))?;
    if res.status().as_u16() == 404 {
        return Ok(Vec::new());
    }
    if !res.status().is_success() {
        return Err(ApiError::bad_gateway(format!("Exness listing HTTP {}", res.status())));
    }
    let val: Value = res.json().await.unwrap_or_else(|_| json!([]));
    Ok(val.as_array().cloned().unwrap_or_default())
}

pub struct ExnessService {
    http: reqwest::Client,
    base: String,
    first_bar_cache: RwLock<HashMap<String, i64>>,
    initial_top_up: RwLock<HashMap<String, i64>>,
}

impl ExnessService {
    pub fn new(http: reqwest::Client) -> Self {
        Self {
            http,
            base: EXNESS_BASE.to_string(),
            first_bar_cache: RwLock::new(HashMap::new()),
            initial_top_up: RwLock::new(HashMap::new()),
        }
    }

    pub async fn first_bar(&self, symbol: &str) -> Result<Option<i64>, ApiError> {
        let sym = to_exness_symbol(symbol);
        if sym.is_empty() {
            return Ok(None);
        }
        if let Some(&t) = self.first_bar_cache.read().await.get(&sym) {
            return Ok(Some(t));
        }
        let dirs = list_exness_dir(&self.http, &self.base, &format!("{}/", urlencoding::encode(&sym))).await?;
        let mut years: Vec<i32> = dirs
            .iter()
            .filter_map(|d| d.get("name").and_then(|v| v.as_str()).and_then(|s| s.parse::<i32>().ok()))
            .filter(|&y| (2005..=2100).contains(&y))
            .collect();
        years.sort();
        let first = years
            .first()
            .and_then(|&y| Utc.with_ymd_and_hms(y, 1, 1, 0, 0, 0).single())
            .map(|dt| dt.timestamp());
        if let Some(t) = first {
            self.first_bar_cache.write().await.insert(sym, t);
        }
        Ok(first)
    }

    pub async fn fetch_month(&self, symbol: &str, ym: &str, since: Option<i64>) -> Result<(Vec<Bar>, bool, usize), ApiError> {
        let sym = to_exness_symbol(symbol);
        let meta = exness_symbol_meta(&sym);
        let mut parts = ym.split('-');
        let y = parts.next().unwrap_or("2026");
        let m = parts.next().unwrap_or("01");
        let (_, end) = month_bounds(ym);
        let now = now_sec();
        let is_current = ym == month_of(now);

        if !is_current && end <= now - 3600 {
            let url = format!(
                "{}/{}/{y}/{m}/Exness_{}_{y}_{m}.zip",
                self.base,
                urlencoding::encode(&sym),
                urlencoding::encode(&sym)
            );
            let bars = match stream_exness_zip_1m(&self.http, &url, meta.precision).await {
                Ok(b) => b,
                Err(_) => stream_exness_zip_1m(&self.http, &url, meta.precision).await?,
            };
            let bytes = bars.len() * 60;
            return Ok((bars, true, bytes));
        }

        let entries = list_exness_dir(&self.http, &self.base, &format!("{}/{y}/{m}/", urlencoding::encode(&sym))).await?;
        let since_day = since
            .and_then(|s| Utc.timestamp_opt(s, 0).single())
            .map(|d| d.day())
            .unwrap_or(1);
        let mut days: Vec<String> = entries
            .iter()
            .filter(|e| e.get("type").and_then(|v| v.as_str()) == Some("directory"))
            .filter_map(|e| e.get("name").and_then(|v| v.as_str()))
            .filter(|n| n.len() == 2 && n.bytes().all(|b| b.is_ascii_digit()))
            .filter(|n| n.parse::<u32>().unwrap_or(0) >= since_day)
            .map(|s| s.to_string())
            .collect();
        days.sort();

        let mut by_time: BTreeMap<i64, Bar> = BTreeMap::new();
        for dd in days {
            let url = format!(
                "{}/{}/{y}/{m}/{dd}/Exness_{}_{y}_{m}_{dd}.zip",
                self.base,
                urlencoding::encode(&sym),
                urlencoding::encode(&sym)
            );
            let day_bars = stream_exness_zip_1m(&self.http, &url, meta.precision).await?;
            for b in day_bars {
                by_time.insert(b.time, b);
            }
        }
        let bars: Vec<Bar> = by_time.into_values().collect();
        let bytes = bars.len() * 60;
        Ok((bars, end <= now - 60, bytes))
    }

    async fn ensure_recent_days(&self, history: &Arc<HistoryService>, sym: &str, tf: &Timeframe, interval_id: &str) -> Vec<Bar> {
        if !tf.daily {
            return self.recent_intraday(history, sym, interval_id).await.unwrap_or_default();
        }
        let key = SeriesKey {
            provider: "exness".to_string(),
            symbol: sym.to_string(),
            interval: interval_id.to_string(),
        };
        let now = now_sec();
        let ym_now = month_of(now);
        let idx = history.store.index(&key).await;
        let cache_k = format!("{sym}|{interval_id}");
        let last_fetched = self.initial_top_up.read().await.get(&cache_k).copied().unwrap_or(0);
        let need_top_up = idx.months.get(&ym_now).is_none_or(|m| m.n == 0) || (now_ms() - last_fetched > 60_000);
        if need_top_up {
            self.initial_top_up.write().await.insert(cache_k, now_ms());
            let _ = history.ensure_month(&key, &ym_now).await;
        }
        let lookback_sec = if tf.daily {
            180 * DAY_SEC
        } else {
            (tf.sec * 400).clamp(7 * DAY_SEC, 45 * DAY_SEC)
        };
        let mut raw = history.store.range(&key, now - lookback_sec, now + DAY_SEC).await;
        if raw.len() >= if tf.daily { 14 } else { 20 } {
            return raw;
        }
        let ym_prev = prev_month(&ym_now);
        if !idx.months.get(&ym_prev).is_some_and(|m| m.complete) {
            let _ = history.ensure_month(&key, &ym_prev).await;
        }
        raw = history.store.range(&key, now - lookback_sec, now + DAY_SEC).await;
        if raw.len() < 14 && interval_id == "1h" {
            let start_ym = month_of(now - 365 * DAY_SEC);
            let mut months = months_between(&start_ym, &ym_now);
            months.reverse();
            for m in months.into_iter().take(3) {
                if !idx.months.get(&m).is_some_and(|x| x.complete) {
                    let _ = history.ensure_month(&key, &m).await;
                }
            }
            return history.store.range(&key, now - 120 * DAY_SEC, now + DAY_SEC).await;
        }
        raw
    }

    pub fn instruments(&self) -> Value {
        serde_json::to_value(all_exness_instruments()).unwrap_or_else(|_| json!([]))
    }

    async fn recent_intraday(&self, history: &Arc<HistoryService>, sym: &str, interval_id: &str) -> Result<Vec<Bar>, ApiError> {
        let key = SeriesKey { provider: "exness".into(), symbol: sym.into(), interval: "1m".into() };
        let now = now_sec();
        let cache_k = format!("{sym}|recent");
        let cached = history.store.range(&key, now - 45 * DAY_SEC, now + DAY_SEC).await;
        let last_fetched = self.initial_top_up.read().await.get(&cache_k).copied().unwrap_or(0);
        let mut raw = cached;
        if raw.is_empty() || now_ms() - last_fetched > 60_000 {
            let mut found = false;
            // Weekends and the first day of a month may only have data in the previous month.
            for ym in [month_of(now), prev_month(&month_of(now))] {
                let (y, m) = ym.split_once('-').unwrap();
                let entries = list_exness_dir(&self.http, &self.base, &format!("{}/{y}/{m}/", urlencoding::encode(sym))).await?;
                let mut days: Vec<&str> = entries.iter()
                    .filter(|e| e.get("type").and_then(Value::as_str) == Some("directory"))
                    .filter_map(|e| e.get("name").and_then(Value::as_str))
                    .filter(|d| d.len() == 2 && d.bytes().all(|b| b.is_ascii_digit()))
                    .collect();
                // Exness replaces old daily folders with a single monthly ZIP.
                if ym != month_of(now) && days.is_empty() && entries.iter().any(|e| e.get("name").and_then(Value::as_str).is_some_and(|n| n.ends_with(".zip"))) {
                    if raw.is_empty() {
                        history.ensure_month(&key, &ym).await?;
                        raw = history.store.read_month(&key, &ym).await;
                    }
                    found = !raw.is_empty();
                    if found { break; }
                }
                days.sort_unstable();
                for dd in days.into_iter().rev().take(7) {
                    let day = Utc.with_ymd_and_hms(y.parse().unwrap(), m.parse().unwrap(), dd.parse().unwrap(), 0, 0, 0)
                        .single().map(|d| d.timestamp());
                    let Some(day) = day.filter(|&d| d <= now) else { continue; };
                    let existing = history.store.range(&key, day, day + DAY_SEC).await;
                    let complete = history.store.index(&key).await.months.get(&ym).is_some_and(|m| m.complete);
                    let day_cache_k = format!("{sym}|{day}");
                    let day_cached = self.initial_top_up.read().await.contains_key(&day_cache_k);
                    let bars = if day + DAY_SEC <= now && !existing.is_empty() && (complete || day_cached) {
                        existing
                    } else {
                        let url = format!("{}/{}/{y}/{m}/{dd}/Exness_{}_{y}_{m}_{dd}.zip", self.base, urlencoding::encode(sym), urlencoding::encode(sym));
                        let bars = stream_exness_zip_1m(&self.http, &url, exness_symbol_meta(sym).precision).await?;
                        history.store.write_month(&key, &ym, &bars, complete).await;
                        if day + DAY_SEC <= now && !bars.is_empty() {
                            self.initial_top_up.write().await.insert(day_cache_k, now_ms());
                        }
                        bars
                    };
                    if !bars.is_empty() {
                        raw = bars;
                        found = true;
                        break;
                    }
                }
                if found { break; }
            }
            if found {
                self.initial_top_up.write().await.insert(cache_k, now_ms());
            }
        }
        if let Some(last) = raw.last() {
            let day = last.time.div_euclid(DAY_SEC) * DAY_SEC;
            raw.retain(|b| b.time >= day);
        }
        Ok(if interval_id == "1h" { aggregate_utc(&raw, &parse_tf("1h").unwrap()) } else { raw })
    }

    pub async fn chart(&self, history: &Arc<HistoryService>, symbol: &str, tf_str: &str) -> Result<Value, ApiError> {
        let tf = parse_tf(tf_str).ok_or_else(|| ApiError::bad_request("symbol and valid tf required"))?;
        if symbol.is_empty() {
            return Err(ApiError::bad_request("symbol and valid tf required"));
        }
        let ticker = to_exness_symbol(symbol);
        let plan = base_plan(&tf, "exness").ok_or_else(|| ApiError::bad_request("Unsupported Exness tf"))?;
        let raw = if tf.daily {
            self.ensure_recent_days(history, &ticker, &tf, &plan.base.id).await
        } else {
            self.recent_intraday(history, &ticker, &plan.base.id).await?
        };
        let is_agg = plan.agg_sec.is_some() || plan.agg_unit.is_some();
        let mut bars = if is_agg { aggregate_utc(&raw, &tf) } else { raw };
        if bars.len() > 1500 {
            bars = bars[bars.len() - 1500..].to_vec();
        }
        let meta = exness_symbol_meta(&ticker);
        Ok(json!({
            "bars": bars,
            "more": true,
            "meta": {
                "name": meta.name,
                "exchange": "Exness",
                "type": meta.kind,
                "precision": meta.precision,
                "tzOffset": 0,
            }
        }))
    }

    pub async fn older(
        &self,
        history: &Arc<HistoryService>,
        symbol: &str,
        tf_str: &str,
        forward: bool,
        from: Option<i64>,
        before: Option<i64>,
        count: usize,
    ) -> Result<Value, ApiError> {
        let tf = parse_tf(tf_str).ok_or_else(|| ApiError::bad_request("symbol and valid tf required"))?;
        if symbol.is_empty() {
            return Err(ApiError::bad_request("symbol and valid tf required"));
        }
        if forward && from.is_none() {
            return Err(ApiError::bad_request("from required"));
        }
        if !forward && before.is_none() {
            return Err(ApiError::bad_request("before required"));
        }
        let count = count.clamp(1, 50_000);
        let ticker = to_exness_symbol(symbol);
        let plan = base_plan(&tf, "exness").ok_or_else(|| ApiError::bad_request("Unsupported Exness tf"))?;
        let key = SeriesKey {
            provider: "exness".to_string(),
            symbol: ticker,
            interval: plan.base.id.clone(),
        };
        let raw_count = (count * plan.factor.max(1) as usize).min(50_000);
        let is_agg = plan.agg_sec.is_some() || plan.agg_unit.is_some();

        if forward {
            let r = history.window(&key, from.unwrap(), raw_count, false).await;
            let mut bars = if is_agg { aggregate_utc(&r.bars, &tf) } else { r.bars };
            if is_agg && r.more && bars.len() > 1 {
                bars.pop();
            }
            return Ok(json!({ "bars": bars, "more": r.more, "ask": r.ask }));
        }
        let bef = before.unwrap();
        let r = history.older(&key, bef, raw_count, from, false).await;
        let mut bars = if is_agg { aggregate_utc(&r.bars, &tf) } else { r.bars };
        bars.retain(|b| b.time < bef);
        Ok(json!({ "bars": bars, "done": r.done, "ask": r.ask }))
    }

    pub async fn quotes(&self, history: &Arc<HistoryService>, symbols: &[String]) -> Value {
        let mut out = Vec::new();
        let tf_1m = make_tf(1, TfUnit::Minute).unwrap();
        for s in symbols.iter().take(25) {
            let ticker = to_exness_symbol(s);
            if ticker.is_empty() {
                continue;
            }
            let meta = exness_symbol_meta(&ticker);
            let key_1m = SeriesKey {
                provider: "exness".to_string(),
                symbol: ticker.clone(),
                interval: "1m".to_string(),
            };
            let now = now_sec();
            let mut bars = history.store.range(&key_1m, now - 3 * DAY_SEC, now + DAY_SEC).await;
            if bars.is_empty() {
                bars = self.ensure_recent_days(history, &ticker, &tf_1m, "1m").await;
            }
            if let Some(last) = bars.last() {
                let day_start = last.time.div_euclid(DAY_SEC) * DAY_SEC;
                let open_bar = bars.iter().find(|b| b.time >= day_start).unwrap_or(&bars[0]);
                let change = if open_bar.open != 0.0 {
                    Some(((last.close - open_bar.open) / open_bar.open) * 100.0)
                } else {
                    None
                };
                out.push(json!({
                    "symbol": meta.full,
                    "price": last.close,
                    "change": change,
                    "precision": meta.precision,
                    "name": meta.name,
                }));
            }
        }
        Value::Array(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::Body, http::Uri, response::Response, routing::get, Router};
    use std::io::Write;
    use std::sync::Mutex;

    async fn check_initial_chart(previous_month: bool) {
        let now = now_sec();
        let day = if previous_month {
            month_bounds(&month_of(now)).0 - DAY_SEC
        } else {
            now.div_euclid(DAY_SEC) * DAY_SEC
        };
        let dt = Utc.timestamp_opt(day, 0).unwrap();
        let month_path = format!("/XAUUSD/{:04}/{:02}/", dt.year(), dt.month());
        let zip_name = if previous_month {
            format!("Exness_XAUUSD_{:04}_{:02}.zip", dt.year(), dt.month())
        } else {
            format!("Exness_XAUUSD_{:04}_{:02}_{:02}.zip", dt.year(), dt.month(), dt.day())
        };
        let zip_path = if previous_month { format!("{month_path}{zip_name}") } else { format!("{month_path}{:02}/{zip_name}", dt.day()) };
        let mut encoder = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
        write!(encoder, "\"exness\",\"XAUUSD\",\"{}\",2000,2002\n\"exness\",\"XAUUSD\",\"{}\",2002,2004\n", dt.format("%Y-%m-%d %H:%M:%S"), (dt + chrono::Duration::minutes(1)).format("%Y-%m-%d %H:%M:%S")).unwrap();
        let mut zip = vec![0; 30];
        zip[..4].copy_from_slice(&0x04034b50u32.to_le_bytes());
        zip[8..10].copy_from_slice(&8u16.to_le_bytes());
        zip.extend(encoder.finish().unwrap());
        let requests = Arc::new(Mutex::new(Vec::new()));
        let recorded = requests.clone();
        let app = Router::new().fallback(get(move |uri: Uri| {
            let requests = recorded.clone();
            let month_path = month_path.clone();
            let zip_path = zip_path.clone();
            let zip_name = zip_name.clone();
            let zip = zip.clone();
            async move {
                requests.lock().unwrap().push(uri.path().to_string());
                if uri.path() == zip_path {
                    Response::new(Body::from(zip))
                } else {
                    let rows = if uri.path() != month_path { json!([]) } else if previous_month {
                        json!([{ "name": zip_name, "type": "file" }])
                    } else { json!([{ "name": format!("{:02}", dt.day()), "type": "directory" }]) };
                    Response::new(Body::from(rows.to_string()))
                }
            }
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap(); });
        let http = reqwest::Client::new();
        let mut exness = ExnessService::new(http.clone());
        exness.base = base;
        let exness = Arc::new(exness);
        let dir = std::env::temp_dir().join(format!("tradereplay-exness-{}", rand::random::<u64>()));
        let history = HistoryService::open(&dir, http, exness.clone());
        let chart = exness.chart(&history, "EXNESS:XAUUSD", "1m").await.unwrap();
        assert_eq!(chart["bars"].as_array().unwrap().len(), 2);
        assert_eq!(chart["bars"][0]["time"], day);
        assert_eq!(chart["bars"][0]["close"], 2001.0);
        let n = requests.lock().unwrap().len();
        let again = exness.chart(&history, "EXNESS:XAUUSD", "1m").await.unwrap();
        assert_eq!(again["bars"], chart["bars"]);
        assert_eq!(requests.lock().unwrap().len(), n, "reopening must use cached candles");
        if previous_month {
            let window = exness.older(&history, "EXNESS:XAUUSD", "1m", true, Some(day), None, 2).await.unwrap();
            assert_eq!(window["bars"], chart["bars"], "a historical session must read candles from the downloaded month");
        }
        let paths = requests.lock().unwrap().clone();
        let zip_requests: Vec<_> = paths.iter().filter(|p| p.ends_with(".zip")).collect();
        assert_eq!(zip_requests.len(), 1, "reopening and loading a cached session must not repeat the archive download");
        if !previous_month {
            assert!(zip_requests[0].contains(&format!("/{:02}/Exness_", dt.day())));
        }
        server.abort();
        tokio::fs::remove_dir_all(dir).await.unwrap();
    }

    #[tokio::test]
    async fn initial_intraday_downloads_one_day_and_reuses_cache() {
        check_initial_chart(false).await;
    }

    #[tokio::test]
    async fn initial_intraday_falls_back_to_previous_month() {
        check_initial_chart(true).await;
    }
}
