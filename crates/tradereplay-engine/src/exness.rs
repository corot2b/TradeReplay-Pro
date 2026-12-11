use crate::history::HistoryService;
use crate::history_store::{month_bounds, month_of, prev_month, SeriesKey};
use crate::instruments::{all_exness_instruments, exness_symbol_meta, to_exness_symbol};
use crate::timeframes::{aggregate_utc, base_plan, parse_tf, Timeframe};
use crate::types::{now_sec, round_dec, ApiError, Bar, DAY_SEC};
use chrono::{Datelike, TimeZone, Utc};
use flate2::{Decompress, FlushDecompress, Status};
use futures_util::StreamExt;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{Mutex, Notify, RwLock, Semaphore};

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
        let Some(c1) = line.find(',') else {
            return;
        };
        let Some(c2) = line[c1 + 1..].find(',').map(|x| c1 + 1 + x) else {
            return;
        };
        let Some(ts_q) = line[c2 + 1..].find('"').map(|x| c2 + 1 + x) else {
            return;
        };
        let ts_start = ts_q + 1;
        let Some(ts_end) = line[ts_start..].find('"').map(|x| ts_start + x) else {
            return;
        };
        if ts_end < ts_start + 16 || ts_end + 2 > line.len() {
            return;
        }
        let rest = &line[ts_end + 2..];
        let Some(comma) = rest.find(',') else {
            return;
        };
        let Ok(bid) = rest[..comma].trim().parse::<f64>() else {
            return;
        };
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
            let Some(min_ts) = parse_min_timestamp(min_str) else {
                return;
            };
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
pub async fn stream_exness_zip_1m(
    http: &reqwest::Client,
    url: &str,
    precision: i32,
) -> Result<Vec<Bar>, ApiError> {
    let mut bars = Vec::new();
    stream_exness_zip_pages(http, url, precision, |page, _| {
        bars.extend(page);
        std::future::ready(Ok(()))
    })
    .await?;
    Ok(bars)
}

async fn stream_exness_zip_pages<F, Fut>(
    http: &reqwest::Client,
    url: &str,
    precision: i32,
    mut publish: F,
) -> Result<(), ApiError>
where
    F: FnMut(Vec<Bar>, bool) -> Fut,
    Fut: std::future::Future<Output = Result<(), ApiError>>,
{
    let res = http
        .get(url)
        .header("User-Agent", EXNESS_UA)
        .timeout(Duration::from_secs(600))
        .send()
        .await
        .map_err(|e| ApiError::bad_gateway(format!("Exness fetch failed: {e}")))?;
    if res.status().as_u16() == 404 {
        return publish(Vec::new(), true).await;
    }
    if !res.status().is_success() {
        return Err(ApiError::bad_gateway(format!(
            "Exness HTTP {}",
            res.status()
        )));
    }
    let mut stream = res.bytes_stream();
    let mut header_buf: Vec<u8> = Vec::new();
    let mut header_parsed = false;
    let mut comp_method: u16 = 0;
    let mut decomp = Decompress::new(false);
    let mut out_buf = vec![0u8; 64 * 1024];
    let mut builder = TickBarBuilder::new(precision);

    let feed_payload = |method: u16,
                        input: &[u8],
                        decomp: &mut Decompress,
                        out_buf: &mut [u8],
                        builder: &mut TickBarBuilder|
     -> Result<(), ApiError> {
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
        let chunk =
            chunk_res.map_err(|e| ApiError::bad_gateway(format!("Exness stream error: {e}")))?;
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
        if !builder.bars.is_empty() {
            publish(std::mem::take(&mut builder.bars), false).await?;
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
    publish(builder.finish(), true).await
}

async fn list_exness_dir(
    http: &reqwest::Client,
    base: &str,
    subpath: &str,
) -> Result<Vec<Value>, ApiError> {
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
        return Err(ApiError::bad_gateway(format!(
            "Exness listing HTTP {}",
            res.status()
        )));
    }
    let val: Value = res.json().await.unwrap_or_else(|_| json!([]));
    Ok(val.as_array().cloned().unwrap_or_default())
}

#[derive(Default)]
struct ArchiveProgress {
    bars: Vec<Bar>,
    complete: bool,
    error: Option<String>,
}

struct ArchiveReader {
    progress: RwLock<ArchiveProgress>,
    changed: Notify,
    demand: Notify,
    until: AtomicI64,
    expired: AtomicBool,
    day: Option<i64>,
}

pub struct ExnessService {
    http: reqwest::Client,
    base: String,
    first_bar_cache: RwLock<HashMap<String, i64>>,
    readers: Arc<Mutex<HashMap<String, Arc<ArchiveReader>>>>,
    downloads: Arc<Semaphore>,
}

impl ExnessService {
    pub fn new(http: reqwest::Client) -> Self {
        Self {
            http,
            base: EXNESS_BASE.to_string(),
            first_bar_cache: RwLock::new(HashMap::new()),
            readers: Arc::new(Mutex::new(HashMap::new())),
            downloads: Arc::new(Semaphore::new(2)),
        }
    }

    // Keep the ZIP decoder alive between candle pages; later pages never restart its prefix.
    async fn reader(
        &self,
        history: &Arc<HistoryService>,
        sym: &str,
        day: Option<i64>,
        ym: &str,
        until: i64,
    ) -> Arc<ArchiveReader> {
        let (y, m) = ym.split_once('-').unwrap();
        let url = if let Some(day) = day {
            let dd = Utc.timestamp_opt(day, 0).unwrap().format("%d").to_string();
            format!(
                "{}/{}/{y}/{m}/{dd}/Exness_{}_{y}_{m}_{dd}.zip",
                self.base,
                urlencoding::encode(sym),
                urlencoding::encode(sym)
            )
        } else {
            format!(
                "{}/{}/{y}/{m}/Exness_{}_{y}_{m}.zip",
                self.base,
                urlencoding::encode(sym),
                urlencoding::encode(sym)
            )
        };
        let mut readers = self.readers.lock().await;
        if let Some(reader) = readers
            .get(&url)
            .filter(|r| !r.expired.load(Ordering::Relaxed))
        {
            reader.until.fetch_max(until, Ordering::Relaxed);
            reader.demand.notify_one();
            return reader.clone();
        }
        readers.retain(|_, r| !r.expired.load(Ordering::Relaxed));
        let reader = Arc::new(ArchiveReader {
            progress: RwLock::new(ArchiveProgress::default()),
            changed: Notify::new(),
            demand: Notify::new(),
            until: AtomicI64::new(until),
            expired: AtomicBool::new(false),
            day,
        });
        readers.insert(url.clone(), reader.clone());
        let (reader_task, history, http, slots, ym, sym, readers) = (
            reader.clone(),
            history.clone(),
            self.http.clone(),
            self.downloads.clone(),
            ym.to_string(),
            sym.to_string(),
            self.readers.clone(),
        );
        let key = SeriesKey {
            provider: "exness".into(),
            symbol: sym.to_string(),
            interval: "1m".into(),
        };
        let mut existing = history.store.read_month(&key, &ym).await;
        if let Some(day) = day {
            existing.retain(|b| b.time >= day && b.time < day + DAY_SEC);
        }
        reader.progress.write().await.bars = existing;
        let reader_url = url.clone();
        tokio::spawn(async move {
            let key = SeriesKey {
                provider: "exness".into(),
                symbol: sym.clone(),
                interval: "1m".into(),
            };
            let result = async {
                let permit = Arc::new(Mutex::new(Some(
                    slots
                        .clone()
                        .acquire_owned()
                        .await
                        .map_err(|_| ApiError::bad_gateway("Exness download closed"))?,
                )));
                let current_day = reader_task.day;
                stream_exness_zip_pages(
                    &http,
                    &url,
                    exness_symbol_meta(&sym).precision,
                    |bars, complete| {
                        let (reader, history, key, ym, permit, slots, current_day) = (
                            reader_task.clone(),
                            history.clone(),
                            key.clone(),
                            ym.clone(),
                            permit.clone(),
                            slots.clone(),
                            current_day,
                        );
                        async move {
                            let last = bars.last().map(|b| b.time);
                            {
                                let mut progress = reader.progress.write().await;
                                for bar in bars {
                                    match progress.bars.binary_search_by_key(&bar.time, |b| b.time)
                                    {
                                        Ok(i) => progress.bars[i] = bar,
                                        Err(i) => progress.bars.insert(i, bar),
                                    }
                                }
                                progress.complete = false;
                            }
                            // Wake page readers before pausing; they may already have enough bars.
                            reader.changed.notify_waiters();
                            if complete
                                || last.is_some_and(|t| t >= reader.until.load(Ordering::Relaxed))
                            {
                                let snapshot = reader.progress.read().await.bars.clone();
                                history
                                    .store
                                    .write_month(
                                        &key,
                                        &ym,
                                        &snapshot,
                                        complete && current_day.is_none(),
                                    )
                                    .await;
                                if complete {
                                    reader.progress.write().await.complete = true;
                                    reader.changed.notify_waiters();
                                    return Ok(());
                                }
                                // Pause network consumption once the requested page is available.
                                permit.lock().await.take();
                                loop {
                                    let notified = reader.demand.notified();
                                    if last.is_none_or(|t| t < reader.until.load(Ordering::Relaxed))
                                    {
                                        break;
                                    }
                                    if tokio::time::timeout(Duration::from_secs(30), notified)
                                        .await
                                        .is_err()
                                    {
                                        return Err(ApiError::bad_gateway("Exness reader idle"));
                                    }
                                }
                                *permit.lock().await =
                                    Some(slots.acquire_owned().await.map_err(|_| {
                                        ApiError::bad_gateway("Exness download closed")
                                    })?);
                            }
                            reader.changed.notify_waiters();
                            tokio::task::yield_now().await;
                            Ok(())
                        }
                    },
                )
                .await
            }
            .await;
            if let Err(error) = result {
                // Completed minutes remain usable even if a later network chunk fails.
                let snapshot = reader_task.progress.read().await.bars.clone();
                if !snapshot.is_empty() {
                    history.store.write_month(&key, &ym, &snapshot, false).await;
                }
                reader_task.progress.write().await.error = Some(error.message);
                reader_task.expired.store(true, Ordering::Relaxed);
            } else {
                // Retain a completed day briefly for polling, then release its memory.
                tokio::time::sleep(Duration::from_secs(60)).await;
                reader_task.expired.store(true, Ordering::Relaxed);
            }
            reader_task.changed.notify_waiters();
            let mut readers = readers.lock().await;
            if readers
                .get(&reader_url)
                .is_some_and(|r| Arc::ptr_eq(r, &reader_task))
            {
                readers.remove(&reader_url);
            }
        });
        reader
    }

    async fn page(
        &self,
        history: &Arc<HistoryService>,
        sym: &str,
        tf: &Timeframe,
        from: i64,
        before: Option<i64>,
        count: usize,
    ) -> Result<Value, ApiError> {
        let count = count.clamp(1, 256);
        let key = SeriesKey {
            provider: "exness".into(),
            symbol: sym.into(),
            interval: "1m".into(),
        };
        let now = now_sec();
        let mut cursor = from.max(1_420_070_400); // Exness archives start in 2015.
                                                  // A page visits at most one archive containing bars, skipping bounded market closures.
        for _ in 0..8 {
            if cursor > now || before.is_some_and(|b| cursor >= b) {
                return Ok(json!({"bars": [], "more": false, "done": true}));
            }
            let ym = month_of(cursor);
            let idx = history.store.index(&key).await;
            let cached = idx.months.get(&ym).is_some_and(|m| m.complete);
            let day = cursor.div_euclid(DAY_SEC) * DAY_SEC;
            let archive_day = if ym == month_of(now) { Some(day) } else { None };
            let end = archive_day
                .map(|d| d + DAY_SEC)
                .unwrap_or_else(|| month_bounds(&ym).1);
            if !cached && !history.get_settings().await.auto {
                return Ok(json!({"bars": [], "more": true, "done": false,
                    "ask": {"from": month_bounds(&ym).0, "to": month_bounds(&ym).1, "bytes": 50_000_000, "months": 1}}));
            }
            let limit = before.unwrap_or(end).min(end);
            let mut until = if before.is_some() {
                limit
            } else {
                (cursor + tf.sec.max(60) * (count as i64 + 1)).min(end)
            };
            let reader = if cached {
                None
            } else {
                Some(self.reader(history, sym, archive_day, &ym, until).await)
            };
            loop {
                // Register before reading so a published page cannot be missed.
                let mut notified = reader.as_ref().map(|r| Box::pin(r.changed.notified()));
                if let Some(n) = &mut notified {
                    n.as_mut().enable();
                }
                let (raw, complete, error) = if let Some(reader) = &reader {
                    let progress = reader.progress.read().await;
                    let start = progress.bars.partition_point(|b| b.time < cursor);
                    let end = reader
                        .day
                        .map(|d| progress.bars.partition_point(|b| b.time < d + DAY_SEC))
                        .unwrap_or(progress.bars.len());
                    (
                        progress.bars[start..end].to_vec(),
                        progress.complete,
                        progress.error.clone(),
                    )
                } else {
                    (history.store.read_month(&key, &ym).await, true, None)
                };
                let watermark = raw.last().map(|b| b.time).unwrap_or(0);
                let mut bars = aggregate_utc(&raw, tf);
                // Do not expose a partially ingested aggregate as a completed replay candle.
                if !complete {
                    bars.retain(|b| b.time + tf.sec <= watermark + 60);
                }
                let page_ready = complete || error.is_some() || watermark >= until;
                bars.retain(|b| b.time >= from && b.time < limit);
                if !page_ready {
                    bars.retain(|b| b.time + tf.sec <= watermark);
                }
                if before.is_some() && bars.len() > count {
                    bars = bars[bars.len() - count..].to_vec();
                } else {
                    bars.truncate(count);
                }
                // A partial page is only worth returning once it is full; otherwise keep
                // reading this archive until the batch (or its end) arrives.
                let short = !complete
                    && error.is_none()
                    && bars.len() < count
                    && reader.is_some()
                    && watermark < end;
                if !bars.is_empty() && page_ready && !short {
                    if !complete {
                        history.store.write_month(&key, &ym, &raw, false).await;
                    }
                    return Ok(
                        json!({"bars": bars, "more": true, "done": false, "loading": !complete}),
                    );
                }
                if let Some(error) = error {
                    return Err(ApiError::bad_gateway(error));
                }
                if complete {
                    break;
                }
                if page_ready {
                    if let Some(reader) = &reader {
                        // Sparse markets may need far more ticks than one page of minutes.
                        let need = count.saturating_sub(bars.len()).max(1) as i64;
                        until = watermark + tf.sec.max(60) * (need + 2);
                        reader.until.fetch_max(until, Ordering::Relaxed);
                        reader.demand.notify_one();
                    }
                }
                if let Some(notified) = notified {
                    tokio::time::timeout(Duration::from_secs(40), notified).await
                        .map_err(|_| ApiError::bad_gateway("Exness is slow to respond. Retry to continue the current candle download."))?;
                }
            }
            cursor = end;
        }
        Ok(json!({"bars": [], "more": false, "done": true}))
    }

    pub async fn first_bar(&self, symbol: &str) -> Result<Option<i64>, ApiError> {
        let sym = to_exness_symbol(symbol);
        if sym.is_empty() {
            return Ok(None);
        }
        if let Some(&t) = self.first_bar_cache.read().await.get(&sym) {
            return Ok(Some(t));
        }
        let dirs = list_exness_dir(
            &self.http,
            &self.base,
            &format!("{}/", urlencoding::encode(&sym)),
        )
        .await?;
        let mut years: Vec<i32> = dirs
            .iter()
            .filter_map(|d| {
                d.get("name")
                    .and_then(|v| v.as_str())
                    .and_then(|s| s.parse::<i32>().ok())
            })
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

    pub async fn fetch_month(
        &self,
        symbol: &str,
        ym: &str,
        since: Option<i64>,
    ) -> Result<(Vec<Bar>, bool, usize), ApiError> {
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

        let entries = list_exness_dir(
            &self.http,
            &self.base,
            &format!("{}/{y}/{m}/", urlencoding::encode(&sym)),
        )
        .await?;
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

    pub fn instruments(&self) -> Value {
        serde_json::to_value(all_exness_instruments()).unwrap_or_else(|_| json!([]))
    }

    pub async fn chart(
        &self,
        history: &Arc<HistoryService>,
        symbol: &str,
        tf_str: &str,
    ) -> Result<Value, ApiError> {
        let tf = parse_tf(tf_str)
            .ok_or_else(|| ApiError::bad_request("symbol and valid tf required"))?;
        if symbol.is_empty() {
            return Err(ApiError::bad_request("symbol and valid tf required"));
        }
        let ticker = to_exness_symbol(symbol);
        let now = now_sec();
        let key = SeriesKey {
            provider: "exness".into(),
            symbol: ticker.clone(),
            interval: "1m".into(),
        };
        // A few weeks of cached candles start the chart instantly, even across a month boundary.
        let raw = history
            .store
            .range(&key, now - 45 * DAY_SEC, now + DAY_SEC)
            .await;
        let mut result = if !raw.is_empty() {
            let mut bars = aggregate_utc(&raw, &tf);
            if bars.len() > 64 {
                bars = bars[bars.len() - 64..].to_vec();
            }
            json!({"bars": bars, "more": true})
        } else {
            let mut starts = Vec::new();
            for ym in [month_of(now), prev_month(&month_of(now))] {
                let (y, m) = ym.split_once('-').unwrap();
                let entries = list_exness_dir(
                    &self.http,
                    &self.base,
                    &format!("{}/{y}/{m}/", urlencoding::encode(&ticker)),
                )
                .await?;
                let mut days: Vec<i64> = entries
                    .iter()
                    .filter(|e| e.get("type").and_then(Value::as_str) == Some("directory"))
                    .filter_map(|e| e.get("name").and_then(Value::as_str)?.parse::<u32>().ok())
                    .filter_map(|d| {
                        Utc.with_ymd_and_hms(y.parse().ok()?, m.parse().ok()?, d, 0, 0, 0)
                            .single()
                            .map(|t| t.timestamp())
                    })
                    .filter(|&d| d <= now)
                    .collect();
                days.sort_unstable_by(|a, b| b.cmp(a));
                starts.extend(days.into_iter().take(7));
                if entries.iter().any(|e| {
                    e.get("name")
                        .and_then(Value::as_str)
                        .is_some_and(|n| n.ends_with(".zip"))
                }) {
                    starts.push(month_bounds(&ym).0);
                }
            }
            starts.sort_unstable_by(|a, b| b.cmp(a));
            starts.dedup();
            let mut result = json!({"bars": [], "more": false, "done": true});
            for from in starts.into_iter().take(8) {
                result = self.page(history, &ticker, &tf, from, None, 64).await?;
                if result["bars"]
                    .as_array()
                    .is_some_and(|bars| !bars.is_empty())
                {
                    break;
                }
            }
            if result["bars"].as_array().is_none_or(|bars| bars.is_empty()) {
                result = self.page(history, &ticker, &tf, now, None, 64).await?;
            }
            result
        };
        let meta = exness_symbol_meta(&ticker);
        result["meta"] = json!({
                "name": meta.name,
                "exchange": "Exness",
                "type": meta.kind,
                "precision": meta.precision,
                "tzOffset": 0,
        });
        Ok(result)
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
        let tf = parse_tf(tf_str)
            .ok_or_else(|| ApiError::bad_request("symbol and valid tf required"))?;
        if symbol.is_empty() {
            return Err(ApiError::bad_request("symbol and valid tf required"));
        }
        if forward && from.is_none() {
            return Err(ApiError::bad_request("from required"));
        }
        if !forward && before.is_none() {
            return Err(ApiError::bad_request("before required"));
        }
        let ticker = to_exness_symbol(symbol);
        let count = count.clamp(1, 256);
        let start = if forward {
            from.unwrap()
        } else {
            before
                .unwrap()
                .saturating_sub(tf.sec.max(60) * count as i64 * 2)
        };
        self.page(
            history,
            &ticker,
            &tf,
            start,
            if forward { None } else { before },
            count,
        )
        .await
    }

    pub async fn quotes(&self, history: &Arc<HistoryService>, symbols: &[String]) -> Value {
        let mut out = Vec::new();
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
            // Watchlist quotes must not compete with the chart for tick-archive downloads.
            let bars = history
                .store
                .range(&key_1m, now - 7 * DAY_SEC, now + DAY_SEC)
                .await;
            if let Some(last) = bars.last() {
                let day_start = last.time.div_euclid(DAY_SEC) * DAY_SEC;
                let open_bar = bars
                    .iter()
                    .find(|b| b.time >= day_start)
                    .unwrap_or(&bars[0]);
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
    use std::fmt::Write as FmtWrite;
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
            format!(
                "Exness_XAUUSD_{:04}_{:02}_{:02}.zip",
                dt.year(),
                dt.month(),
                dt.day()
            )
        };
        let zip_path = if previous_month {
            format!("{month_path}{zip_name}")
        } else {
            format!("{month_path}{:02}/{zip_name}", dt.day())
        };
        let mut encoder =
            flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
        write!(
            encoder,
            "\"exness\",\"XAUUSD\",\"{}\",2000,2002\n\"exness\",\"XAUUSD\",\"{}\",2002,2004\n",
            dt.format("%Y-%m-%d %H:%M:%S"),
            (dt + chrono::Duration::minutes(1)).format("%Y-%m-%d %H:%M:%S")
        )
        .unwrap();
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
                    let rows = if uri.path() != month_path {
                        json!([])
                    } else if previous_month {
                        json!([{ "name": zip_name, "type": "file" }])
                    } else {
                        json!([{ "name": format!("{:02}", dt.day()), "type": "directory" }])
                    };
                    Response::new(Body::from(rows.to_string()))
                }
            }
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let http = reqwest::Client::new();
        let mut exness = ExnessService::new(http.clone());
        exness.base = base;
        let exness = Arc::new(exness);
        let dir =
            std::env::temp_dir().join(format!("tradereplay-exness-{}", rand::random::<u64>()));
        let history = HistoryService::open(&dir, http, exness.clone());
        let chart = exness.chart(&history, "EXNESS:XAUUSD", "1m").await.unwrap();
        assert_eq!(chart["bars"].as_array().unwrap().len(), 2);
        assert_eq!(chart["bars"][0]["time"], day);
        assert_eq!(chart["bars"][0]["close"], 2001.0);
        let n = requests.lock().unwrap().len();
        let again = exness.chart(&history, "EXNESS:XAUUSD", "1m").await.unwrap();
        assert_eq!(again["bars"], chart["bars"]);
        assert_eq!(
            requests.lock().unwrap().len(),
            n,
            "reopening must use cached candles"
        );
        if previous_month {
            let window = exness
                .older(&history, "EXNESS:XAUUSD", "1m", true, Some(day), None, 2)
                .await
                .unwrap();
            assert_eq!(
                window["bars"], chart["bars"],
                "a historical session must read candles from the downloaded month"
            );
        }
        let paths = requests.lock().unwrap().clone();
        let zip_requests: Vec<_> = paths.iter().filter(|p| p.ends_with(".zip")).collect();
        assert_eq!(
            zip_requests.len(),
            1,
            "reopening and loading a cached session must not repeat the archive download"
        );
        if !previous_month {
            assert!(zip_requests[0].contains(&format!("/{:02}/Exness_", dt.day())));
        }
        server.abort();
        tokio::fs::remove_dir_all(dir).await.unwrap();
    }

    #[tokio::test]
    async fn historical_page_returns_before_archive_tail_and_resumes_for_next_batch() {
        let from = Utc
            .with_ymd_and_hms(2024, 1, 1, 0, 0, 0)
            .unwrap()
            .timestamp();
        let month_path = "/XAUUSD/2024/01/".to_string();
        let archive_path = "/XAUUSD/2024/01/Exness_XAUUSD_2024_01.zip".to_string();
        let mut csv = String::new();
        for i in 0..600 {
            let t = Utc.timestamp_opt(from + i * 60, 0).unwrap();
            writeln!(
                &mut csv,
                "\"exness\",\"XAUUSD\",\"{}\",{},{}",
                t.format("%Y-%m-%d %H:%M:%S"),
                2000 + i,
                2002 + i
            )
            .unwrap();
        }
        let mut encoder =
            flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
        encoder.write_all(csv.as_bytes()).unwrap();
        let compressed = encoder.finish().unwrap();
        let split = compressed.len() / 2;
        let mut header = vec![0; 30];
        header[..4].copy_from_slice(&0x04034b50u32.to_le_bytes());
        header[8..10].copy_from_slice(&8u16.to_le_bytes());
        header.extend_from_slice(&compressed[..split]);
        let tail = compressed[split..].to_vec();
        let requests = Arc::new(Mutex::new(Vec::<String>::new()));
        let recorded = requests.clone();
        let zip_path_for_route = archive_path.clone();
        let app = Router::new().fallback(get(move |uri: Uri| {
            let requests = recorded.clone();
            let path = uri.path().to_string();
            let zip_path = zip_path_for_route.clone();
            let header = header.clone();
            let tail = tail.clone();
            async move {
                requests.lock().unwrap().push(path.clone());
                if path == zip_path {
                    let first =
                        futures_util::stream::once(async move { Ok::<_, std::io::Error>(header) });
                    let second = futures_util::stream::once(async move {
                        tokio::time::sleep(Duration::from_secs(3)).await;
                        Ok::<_, std::io::Error>(tail)
                    });
                    Response::new(Body::from_stream(first.chain(second)))
                } else {
                    let rows = if path == month_path {
                        json!([{ "name": "Exness_XAUUSD_2024_01.zip", "type": "file" }])
                    } else {
                        json!([])
                    };
                    Response::new(Body::from(rows.to_string()))
                }
            }
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let http = reqwest::Client::new();
        let mut service = ExnessService::new(http.clone());
        service.base = base;
        let service = Arc::new(service);
        let dir =
            std::env::temp_dir().join(format!("tradereplay-exness-page-{}", rand::random::<u64>()));
        let history = HistoryService::open(&dir, http, service.clone());
        let started = std::time::Instant::now();
        let first = service
            .older(&history, "EXNESS:XAUUSD", "1m", true, Some(from), None, 64)
            .await
            .unwrap();
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "first page waited for the delayed archive tail: {:?}",
            started.elapsed()
        );
        assert_eq!(first["bars"].as_array().unwrap().len(), 64);
        assert_eq!(
            requests
                .lock()
                .unwrap()
                .iter()
                .filter(|p| p.ends_with(".zip"))
                .count(),
            1
        );
        let started = std::time::Instant::now();
        let second = service
            .older(
                &history,
                "EXNESS:XAUUSD",
                "1m",
                true,
                Some(from + 500 * 60),
                None,
                64,
            )
            .await
            .unwrap();
        assert!(
            started.elapsed() >= Duration::from_secs(2),
            "next page should resume the delayed tail"
        );
        assert_eq!(second["bars"].as_array().unwrap().len(), 64);
        assert_eq!(
            requests
                .lock()
                .unwrap()
                .iter()
                .filter(|p| p.ends_with(".zip"))
                .count(),
            1,
            "page requests must share one archive reader"
        );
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
