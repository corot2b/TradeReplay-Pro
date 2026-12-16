use crate::history::HistoryService;
use crate::history_store::{month_bounds, month_of, prev_month, SeriesKey};
use crate::instruments::{all_exness_instruments, exness_symbol_meta, to_exness_symbol};
use crate::timeframes::{aggregate_utc, base_plan, parse_tf, utc_bucket, Timeframe};
use crate::types::{now_ms, now_sec, ApiError, Bar, DAY_SEC};
use bytes::Bytes;
use chrono::{Datelike, TimeZone, Utc};
use flate2::{Decompress, FlushDecompress, Status};
use futures_util::StreamExt;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, Mutex, Notify, RwLock, Semaphore};

const EXNESS_BASE: &str = "https://ticks.ex2archive.com/ticks";
const EXNESS_UA: &str = "TradeReplayPro/0.1 (market history reader)";
const FIRST_EXNESS_TS: i64 = 1_420_070_400; // 2015-01-01T00:00:00Z
const INITIAL_PROBE_BYTES: usize = 256 * 1024;
const PUBLISH_BATCH_BARS: usize = 64;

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

struct TickBarBuilder {
    round_factor: f64,
    cur_min_key: [u8; 16],
    cur_min: i64,
    has_cur: bool,
    o: f64,
    h: f64,
    l: f64,
    c: f64,
    v: f64,
    bars: Vec<Bar>,
    tail: Vec<u8>,
}

impl TickBarBuilder {
    fn new(precision: i32) -> Self {
        Self {
            round_factor: 10_f64.powi(precision.clamp(2, 6)),
            cur_min_key: [0u8; 16],
            cur_min: 0,
            has_cur: false,
            o: 0.0,
            h: 0.0,
            l: 0.0,
            c: 0.0,
            v: 0.0,
            bars: Vec::new(),
            tail: Vec::new(),
        }
    }

    #[inline]
    fn round_price(&self, val: f64) -> f64 {
        if val.is_finite() {
            (val * self.round_factor).round() / self.round_factor
        } else {
            val
        }
    }

    fn push_cur_bar(&mut self) {
        self.bars.push(Bar {
            time: self.cur_min,
            utc_time: None,
            open: self.round_price(self.o),
            high: self.round_price(self.h),
            low: self.round_price(self.l),
            close: self.round_price(self.c),
            volume: self.v,
        });
    }

    fn consume_bytes(&mut self, bytes: &[u8]) {
        if self.tail.is_empty() {
            let mut start = 0usize;
            while let Some(rel_nl) = bytes[start..].iter().position(|&b| b == b'\n') {
                let nl = start + rel_nl;
                let end = if nl > start && bytes[nl - 1] == b'\r' {
                    nl - 1
                } else {
                    nl
                };
                self.process_line(&bytes[start..end]);
                start = nl + 1;
            }
            if start < bytes.len() {
                self.tail.extend_from_slice(&bytes[start..]);
            }
            return;
        }
        let mut tail = std::mem::take(&mut self.tail);
        tail.extend_from_slice(bytes);
        let mut start = 0usize;
        while let Some(rel_nl) = tail[start..].iter().position(|&b| b == b'\n') {
            let nl = start + rel_nl;
            let end = if nl > start && tail[nl - 1] == b'\r' {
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

    fn process_line(&mut self, line: &[u8]) {
        if line.is_empty() || line.get(1) == Some(&b'E') {
            return; // header "Exness","Symbol","Timestamp","Bid","Ask"
        }
        let Some(c1) = line.iter().position(|&b| b == b',') else {
            return;
        };
        let Some(c2) = line[c1 + 1..].iter().position(|&b| b == b',').map(|x| c1 + 1 + x) else {
            return;
        };
        let Some(ts_q) = line[c2 + 1..].iter().position(|&b| b == b'"').map(|x| c2 + 1 + x) else {
            return;
        };
        let ts_start = ts_q + 1;
        let Some(ts_end) = line[ts_start..].iter().position(|&b| b == b'"').map(|x| ts_start + x) else {
            return;
        };
        if ts_end < ts_start + 16 || ts_end + 2 > line.len() {
            return;
        }
        let rest = &line[ts_end + 2..];
        let Some(comma) = rest.iter().position(|&b| b == b',') else {
            return;
        };
        let Ok(bid_str) = std::str::from_utf8(&rest[..comma]) else {
            return;
        };
        let Ok(bid) = bid_str.trim().parse::<f64>() else {
            return;
        };
        if !(bid >= 0.0) {
            return;
        }
        let mid = match std::str::from_utf8(&rest[comma + 1..]) {
            Ok(ask_s) => match ask_s.trim().parse::<f64>() {
                Ok(ask) if ask >= 0.0 => (bid + ask) * 0.5,
                _ => bid,
            },
            Err(_) => bid,
        };
        let min_bytes: [u8; 16] = match line[ts_start..ts_start + 16].try_into() {
            Ok(b) => b,
            Err(_) => return,
        };
        if self.has_cur && min_bytes == self.cur_min_key {
            if mid > self.h {
                self.h = mid;
            }
            if mid < self.l {
                self.l = mid;
            }
            self.c = mid;
            self.v += 1.0;
        } else {
            let Some(min_ts) = parse_min_timestamp(&min_bytes) else {
                return;
            };
            if self.has_cur {
                self.push_cur_bar();
            }
            self.cur_min_key = min_bytes;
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
            self.push_cur_bar();
        }
        self.bars
    }
}

#[inline]
fn parse_digits(s: &[u8]) -> Option<u32> {
    let mut v = 0u32;
    for &b in s {
        if !b.is_ascii_digit() {
            return None;
        }
        v = v * 10 + (b - b'0') as u32;
    }
    Some(v)
}

fn parse_min_timestamp(s: &[u8; 16]) -> Option<i64> {
    let y = parse_digits(&s[0..4])? as i32;
    let m = parse_digits(&s[5..7])?;
    let d = parse_digits(&s[8..10])?;
    let hh = parse_digits(&s[11..13])?;
    let mm = parse_digits(&s[14..16])?;
    Utc.with_ymd_and_hms(y, m, d, hh, mm, 0)
        .single()
        .map(|dt| dt.timestamp())
}

fn parse_content_range(header: &str) -> Option<(usize, usize, usize)> {
    let rest = header.strip_prefix("bytes ")?;
    let (range, total_str) = rest.split_once('/')?;
    let (start_s, end_s) = range.split_once('-')?;
    let start: usize = start_s.parse().ok()?;
    let end: usize = end_s.parse().ok()?;
    let total: usize = total_str.parse().ok()?;
    Some((start, end, total))
}

async fn fetch_range_chunk(
    http: &reqwest::Client,
    url: &str,
    start: usize,
    end: usize,
) -> Result<Bytes, ApiError> {
    let range_hdr = format!("bytes={start}-{end}");
    let expected = end - start + 1;
    let mut last_err = None;
    for attempt in 0..2 {
        let res = http
            .get(url)
            .header("User-Agent", EXNESS_UA)
            .header("Range", &range_hdr)
            .timeout(Duration::from_secs(30))
            .send()
            .await;
        match res {
            Ok(r) if r.status().as_u16() == 206 || r.status().is_success() => {
                match r.bytes().await {
                    Ok(b) if b.len() == expected => return Ok(b),
                    Ok(b) => last_err = Some(ApiError::bad_gateway(format!("Exness short chunk: {} != {expected}", b.len()))),
                    Err(e) => last_err = Some(ApiError::bad_gateway(format!("Exness chunk error: {e}"))),
                }
            }
            Ok(r) => {
                last_err = Some(ApiError::bad_gateway(format!("Exness chunk HTTP {}", r.status())));
            }
            Err(e) => {
                last_err = Some(ApiError::bad_gateway(format!("Exness chunk fetch failed: {e}")));
            }
        }
        if attempt == 0 {
            tokio::time::sleep(Duration::from_millis(120)).await;
        }
    }
    Err(last_err.unwrap_or_else(|| ApiError::bad_gateway("Exness chunk fetch failed")))
}

/// Streams a single-entry ZIP from `url` and aggregates tick midpoints into 1m bars on the fly.
pub async fn stream_exness_zip_1m(
    http: &reqwest::Client,
    url: &str,
    precision: i32,
) -> Result<Vec<Bar>, ApiError> {
    let mut bars = Vec::new();
    let cancel = AtomicBool::new(false);
    stream_exness_zip_pages(http, url, precision, &cancel, |page, _| {
        bars.extend(page);
        std::future::ready(Ok(()))
    })
    .await?;
    Ok(bars)
}

struct AbortWorkers<'a>(&'a AtomicBool, &'a Notify);
impl Drop for AbortWorkers<'_> {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
        self.1.notify_waiters();
    }
}

async fn stream_exness_zip_pages<F, Fut>(
    http: &reqwest::Client,
    url: &str,
    precision: i32,
    cancel: &AtomicBool,
    mut publish: F,
) -> Result<(), ApiError>
where
    F: FnMut(Vec<Bar>, bool) -> Fut,
    Fut: std::future::Future<Output = Result<(), ApiError>>,
{
    let res = http
        .get(url)
        .header("User-Agent", EXNESS_UA)
        .header("Range", format!("bytes=0-{}", INITIAL_PROBE_BYTES - 1))
        .timeout(Duration::from_secs(60))
        .send()
        .await
        .map_err(|e| ApiError::bad_gateway(format!("Exness fetch failed: {e}")))?;
    if res.status().as_u16() == 404 {
        return publish(Vec::new(), true).await;
    }
    if !res.status().is_success() {
        return Err(ApiError::bad_gateway(format!("Exness HTTP {}", res.status())));
    }

    let range_info = if res.status().as_u16() == 206 {
        res.headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(parse_content_range)
    } else {
        None
    };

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
            if status == Status::StreamEnd || (read_in == 0 && wrote_out == 0) {
                break;
            }
        }
        Ok(())
    };

    let feed_chunk = |chunk: &[u8],
                      header_buf: &mut Vec<u8>,
                      header_parsed: &mut bool,
                      comp_method: &mut u16,
                      decomp: &mut Decompress,
                      out_buf: &mut [u8],
                      builder: &mut TickBarBuilder|
     -> Result<(), ApiError> {
        if !*header_parsed {
            header_buf.extend_from_slice(chunk);
            if header_buf.len() >= 30 {
                *comp_method = u16::from_le_bytes(header_buf[8..10].try_into().unwrap());
                let fn_len = u16::from_le_bytes(header_buf[26..28].try_into().unwrap()) as usize;
                let ex_len = u16::from_le_bytes(header_buf[28..30].try_into().unwrap()) as usize;
                let data_offset = 30 + fn_len + ex_len;
                if header_buf.len() >= data_offset {
                    if *comp_method != 0 && *comp_method != 8 {
                        return Err(ApiError::bad_gateway(format!(
                            "Unsupported Exness ZIP compression method {}",
                            *comp_method
                        )));
                    }
                    *header_parsed = true;
                    let first = &header_buf[data_offset..];
                    if !first.is_empty() {
                        feed_payload(*comp_method, first, decomp, out_buf, builder)?;
                    }
                    header_buf.clear();
                    header_buf.shrink_to_fit();
                }
            }
        } else if !chunk.is_empty() {
            feed_payload(*comp_method, chunk, decomp, out_buf, builder)?;
        }
        Ok(())
    };

    if let Some((0, end, total_len)) = range_info {
        let first_bytes = res
            .bytes()
            .await
            .map_err(|e| ApiError::bad_gateway(format!("Exness stream error: {e}")))?;
        feed_chunk(
            &first_bytes,
            &mut header_buf,
            &mut header_parsed,
            &mut comp_method,
            &mut decomp,
            &mut out_buf,
            &mut builder,
        )?;
        if builder.bars.len() >= PUBLISH_BATCH_BARS {
            publish(std::mem::take(&mut builder.bars), false).await?;
        }

        let start_pos = end + 1;
        if start_pos < total_len {
            // ticks.ex2archive.com throttles each TCP socket (~130 KB/s); parallel range chunks scale ~8x.
            let chunk_size = if total_len > 8 * 1024 * 1024 {
                512 * 1024
            } else {
                256 * 1024
            };
            let remaining = total_len - start_pos;
            let total_chunks = remaining.div_ceil(chunk_size);
            let workers = (if total_len > 4 * 1024 * 1024 { 10 } else { 6 }).min(total_chunks);
            let max_ahead = 24usize;
            let next_idx = Arc::new(AtomicUsize::new(0));
            let consumer_idx = Arc::new(AtomicUsize::new(0));
            let consumed = Arc::new(Notify::new());
            let failed = Arc::new(AtomicBool::new(false));
            let _abort_workers = AbortWorkers(&failed, &consumed);
            let (tx, mut rx) = mpsc::channel::<(usize, Result<Bytes, ApiError>)>(max_ahead);

            for _ in 0..workers {
                let (http, url, next_idx, consumer_idx, consumed, failed, tx) = (
                    http.clone(),
                    url.to_string(),
                    next_idx.clone(),
                    consumer_idx.clone(),
                    consumed.clone(),
                    failed.clone(),
                    tx.clone(),
                );
                tokio::spawn(async move {
                    loop {
                        if failed.load(Ordering::Relaxed) {
                            break;
                        }
                        let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                        if idx >= total_chunks {
                            break;
                        }
                        loop {
                            let mut n = Box::pin(consumed.notified());
                            n.as_mut().enable();
                            if idx < consumer_idx.load(Ordering::Acquire) + max_ahead {
                                break;
                            }
                            if failed.load(Ordering::Relaxed) || tx.is_closed() {
                                return;
                            }
                            n.await;
                        }
                        let c_start = start_pos + idx * chunk_size;
                        let c_end = (c_start + chunk_size - 1).min(total_len - 1);
                        let res = fetch_range_chunk(&http, &url, c_start, c_end).await;
                        let is_err = res.is_err();
                        if tx.send((idx, res)).await.is_err() || is_err {
                            if is_err {
                                failed.store(true, Ordering::Relaxed);
                                consumed.notify_waiters();
                            }
                            break;
                        }
                    }
                });
            }
            drop(tx);

            let mut pending: BTreeMap<usize, Bytes> = BTreeMap::new();
            let mut expect = 0usize;
            while expect < total_chunks {
                if cancel.load(Ordering::Relaxed) {
                    failed.store(true, Ordering::Relaxed);
                    consumed.notify_waiters();
                    return Err(ApiError::bad_gateway("Exness download cancelled"));
                }
                let Some((idx, chunk_res)) = rx.recv().await else {
                    return Err(ApiError::bad_gateway("Exness stream ended unexpectedly"));
                };
                let chunk = match chunk_res {
                    Ok(b) => b,
                    Err(e) => {
                        failed.store(true, Ordering::Relaxed);
                        consumed.notify_waiters();
                        return Err(e);
                    }
                };
                pending.insert(idx, chunk);
                while let Some(next_chunk) = pending.remove(&expect) {
                    feed_chunk(
                        &next_chunk,
                        &mut header_buf,
                        &mut header_parsed,
                        &mut comp_method,
                        &mut decomp,
                        &mut out_buf,
                        &mut builder,
                    )?;
                    expect += 1;
                    consumer_idx.store(expect, Ordering::Release);
                    consumed.notify_waiters();
                    if builder.bars.len() >= PUBLISH_BATCH_BARS {
                        publish(std::mem::take(&mut builder.bars), false).await?;
                    }
                }
            }
        }
    } else {
        let mut stream = res.bytes_stream();
        while let Some(chunk_res) = stream.next().await {
            if cancel.load(Ordering::Relaxed) {
                return Err(ApiError::bad_gateway("Exness download cancelled"));
            }
            let chunk =
                chunk_res.map_err(|e| ApiError::bad_gateway(format!("Exness stream error: {e}")))?;
            feed_chunk(
                &chunk,
                &mut header_buf,
                &mut header_parsed,
                &mut comp_method,
                &mut decomp,
                &mut out_buf,
                &mut builder,
            )?;
            if builder.bars.len() >= PUBLISH_BATCH_BARS {
                publish(std::mem::take(&mut builder.bars), false).await?;
            }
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
    waiters: AtomicUsize,
    last_used: AtomicI64,
    cancelled: AtomicBool,
    expired: AtomicBool,
    day: Option<i64>,
}

struct WaitGuard<'a>(&'a ArchiveReader);
impl Drop for WaitGuard<'_> {
    fn drop(&mut self) {
        self.0.waiters.fetch_sub(1, Ordering::Relaxed);
    }
}

pub struct ExnessService {
    http: reqwest::Client,
    base: String,
    first_bar_cache: RwLock<HashMap<String, i64>>,
    dir_cache: RwLock<HashMap<String, (i64, Vec<Value>)>>,
    last_live_check: RwLock<HashMap<String, i64>>,
    completed_days: Arc<RwLock<HashSet<(String, i64)>>>,
    readers: Arc<Mutex<HashMap<String, Arc<ArchiveReader>>>>,
    downloads: Arc<Semaphore>,
}

impl ExnessService {
    pub fn new(http: reqwest::Client) -> Self {
        Self {
            http,
            base: EXNESS_BASE.to_string(),
            first_bar_cache: RwLock::new(HashMap::new()),
            dir_cache: RwLock::new(HashMap::new()),
            last_live_check: RwLock::new(HashMap::new()),
            completed_days: Arc::new(RwLock::new(HashSet::new())),
            readers: Arc::new(Mutex::new(HashMap::new())),
            downloads: Arc::new(Semaphore::new(2)),
        }
    }

    async fn list_dir_cached(&self, subpath: &str) -> Result<Vec<Value>, ApiError> {
        let now = now_ms();
        if let Some((at, entries)) = self.dir_cache.read().await.get(subpath) {
            if now - *at < 60_000 {
                return Ok(entries.clone());
            }
        }
        let entries = list_exness_dir(&self.http, &self.base, subpath).await?;
        self.dir_cache
            .write()
            .await
            .insert(subpath.to_string(), (now, entries.clone()));
        Ok(entries)
    }

    // Stream each archive into memory once, returning early pages while caching the full file.
    async fn reader(
        &self,
        history: &Arc<HistoryService>,
        sym: &str,
        day: Option<i64>,
        ym: &str,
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
            .filter(|r| !r.expired.load(Ordering::Relaxed) && !r.cancelled.load(Ordering::Relaxed))
        {
            reader.last_used.store(now_ms(), Ordering::Relaxed);
            return reader.clone();
        }
        readers.retain(|_, r| !r.expired.load(Ordering::Relaxed));
        if readers.len() >= 2 {
            // Cancel older unawaited background archive streams when switching to a different period.
            let mut candidates: Vec<_> = readers
                .iter()
                .filter(|(_, r)| r.waiters.load(Ordering::Relaxed) == 0 && !r.cancelled.load(Ordering::Relaxed))
                .map(|(u, r)| (r.last_used.load(Ordering::Relaxed), u.clone(), r.clone()))
                .collect();
            candidates.sort_by_key(|c| c.0);
            for (_, _, old) in candidates.into_iter().take(readers.len().saturating_sub(1)) {
                old.cancelled.store(true, Ordering::Relaxed);
            }
        }
        let reader = Arc::new(ArchiveReader {
            progress: RwLock::new(ArchiveProgress::default()),
            changed: Notify::new(),
            waiters: AtomicUsize::new(0),
            last_used: AtomicI64::new(now_ms()),
            cancelled: AtomicBool::new(false),
            expired: AtomicBool::new(false),
            day,
        });
        readers.insert(url.clone(), reader.clone());
        let (reader_task, history, http, slots, ym, sym, readers, completed_days) = (
            reader.clone(),
            history.clone(),
            self.http.clone(),
            self.downloads.clone(),
            ym.to_string(),
            sym.to_string(),
            self.readers.clone(),
            self.completed_days.clone(),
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
                let _permit = slots
                    .acquire_owned()
                    .await
                    .map_err(|_| ApiError::bad_gateway("Exness download closed"))?;
                let current_day = reader_task.day;
                stream_exness_zip_pages(
                    &http,
                    &url,
                    exness_symbol_meta(&sym).precision,
                    &reader_task.cancelled,
                    |bars, complete| {
                        let (reader, history, key, ym, current_day, completed_days, sym_name) = (
                            reader_task.clone(),
                            history.clone(),
                            key.clone(),
                            ym.clone(),
                            current_day,
                            completed_days.clone(),
                            sym.clone(),
                        );
                        async move {
                            {
                                let mut progress = reader.progress.write().await;
                                for bar in bars {
                                    if progress.bars.last().is_some_and(|last| bar.time > last.time) {
                                        progress.bars.push(bar);
                                    } else {
                                        match progress.bars.binary_search_by_key(&bar.time, |b| b.time) {
                                            Ok(i) => progress.bars[i] = bar,
                                            Err(i) => progress.bars.insert(i, bar),
                                        }
                                    }
                                }
                                progress.complete = false;
                            }
                            if complete {
                                // Persist before marking complete so immediate follow-up reads hit the cache.
                                let snapshot = reader.progress.read().await.bars.clone();
                                if !snapshot.is_empty() {
                                    history
                                        .store
                                        .write_month(&key, &ym, &snapshot, current_day.is_none())
                                        .await;
                                    if let Some(d) = current_day.filter(|&d| d + DAY_SEC <= now_sec() - 3600) {
                                        history.store.mark_day_complete(&key, &ym, d).await;
                                        completed_days.write().await.insert((sym_name, d));
                                    }
                                }
                                reader.progress.write().await.complete = true;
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
                let snapshot = reader_task.progress.read().await.bars.clone();
                if !snapshot.is_empty() {
                    history.store.write_month(&key, &ym, &snapshot, false).await;
                }
                reader_task.progress.write().await.error = Some(error.message);
                reader_task.expired.store(true, Ordering::Relaxed);
                reader_task.changed.notify_waiters();
            } else {
                reader_task.changed.notify_waiters();
                tokio::time::sleep(Duration::from_secs(60)).await;
                reader_task.expired.store(true, Ordering::Relaxed);
            }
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

    async fn current_month_days(&self, sym: &str, ym: &str) -> Result<(Vec<i64>, bool), ApiError> {
        let (y, m) = ym.split_once('-').unwrap();
        let entries = self
            .list_dir_cached(&format!("{}/{y}/{m}/", urlencoding::encode(sym)))
            .await?;
        let now = now_sec();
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
        days.sort_unstable();
        let has_month_zip = entries.iter().any(|e| {
            e.get("name")
                .and_then(Value::as_str)
                .is_some_and(|n| n.ends_with(".zip"))
        });
        Ok((days, has_month_zip))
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
        let count = count.clamp(1, 512);
        let key = SeriesKey {
            provider: "exness".into(),
            symbol: sym.into(),
            interval: "1m".into(),
        };
        let now = now_sec();
        let bucket_from = if before.is_some() {
            from.max(FIRST_EXNESS_TS)
        } else {
            utc_bucket(from, tf).min(from).max(FIRST_EXNESS_TS)
        };
        let mut cursor = bucket_from;
        for _ in 0..16 {
            if cursor > now || before.is_some_and(|b| cursor >= b) {
                return Ok(json!({"bars": [], "more": false, "done": true}));
            }
            let ym = month_of(cursor);
            let idx = history.store.index(&key).await;
            let mut cached = idx.months.get(&ym).is_some_and(|m| m.complete);
            let mut archive_day = None;
            let mut end = month_bounds(&ym).1;
            if !cached && ym == month_of(now) {
                let day = cursor.div_euclid(DAY_SEC) * DAY_SEC;
                let (days, has_month_zip) = self.current_month_days(sym, &ym).await?;
                if let Some(&next_day) = days.iter().find(|&&d| d >= day) {
                    cursor = cursor.max(next_day);
                    archive_day = Some(next_day);
                    end = next_day + DAY_SEC;
                    if idx.months.get(&ym).is_some_and(|m| m.complete_days.contains(&next_day)) {
                        cached = true;
                    }
                    if end <= now - 3600 && self.completed_days.read().await.contains(&(sym.to_string(), next_day)) {
                        cached = true;
                    }
                } else if has_month_zip {
                    archive_day = None;
                } else {
                    return Ok(json!({"bars": [], "more": false, "done": true}));
                }
            }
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
                let r = self.reader(history, sym, archive_day, &ym).await;
                r.waiters.fetch_add(1, Ordering::Relaxed);
                Some(r)
            };
            let _wait_guard = reader.as_ref().map(|r| WaitGuard(r));
            loop {
                let mut notified = reader.as_ref().map(|r| Box::pin(r.changed.notified()));
                if let Some(n) = &mut notified {
                    n.as_mut().enable();
                }
                let ready_snapshot = if let Some(reader) = &reader {
                    let progress = reader.progress.read().await;
                    let watermark = progress.bars.last().map(|b| b.time).unwrap_or(0);
                    let page_ready = progress.complete || progress.error.is_some() || watermark >= until;
                    if !page_ready {
                        None
                    } else {
                        let start = progress.bars.partition_point(|b| b.time < cursor);
                        let slice_end = reader
                            .day
                            .map(|d| progress.bars.partition_point(|b| b.time < d + DAY_SEC))
                            .unwrap_or(progress.bars.len());
                        Some((
                            progress.bars[start..slice_end].to_vec(),
                            progress.complete,
                            progress.error.clone(),
                            watermark,
                        ))
                    }
                } else {
                    let mut raw = history.store.read_month(&key, &ym).await;
                    if let Some(d) = archive_day {
                        raw.retain(|b| b.time >= cursor && b.time < d + DAY_SEC);
                    }
                    let watermark = raw.last().map(|b| b.time).unwrap_or(0);
                    Some((raw, true, None, watermark))
                };

                if let Some((raw, complete, error, watermark)) = ready_snapshot {
                    let mut bars = aggregate_utc(&raw, tf);
                    if !complete {
                        bars.retain(|b| b.time + tf.sec <= watermark + 60);
                    }
                    bars.retain(|b| b.time >= bucket_from && b.time < limit);
                    if !complete {
                        bars.retain(|b| b.time + tf.sec <= watermark);
                    }
                    if before.is_some() && bars.len() > count {
                        bars = bars[bars.len() - count..].to_vec();
                    } else {
                        bars.truncate(count);
                    }
                    let short = !complete
                        && error.is_none()
                        && bars.len() < count
                        && reader.is_some()
                        && watermark < end;
                    if !bars.is_empty() && !short {
                        return Ok(json!({
                            "bars": bars,
                            "more": true,
                            "done": false,
                            "loading": !complete
                        }));
                    }
                    if let Some(error) = error {
                        return Err(ApiError::bad_gateway(error));
                    }
                    if complete {
                        break;
                    }
                    let need = count.saturating_sub(bars.len()).max(1) as i64;
                    until = watermark + tf.sec.max(60) * (need + 2);
                }

                if let Some(notified) = notified {
                    tokio::time::timeout(Duration::from_secs(45), notified)
                        .await
                        .map_err(|_| {
                            ApiError::bad_gateway(
                                "Exness is slow to respond. Retry to continue the current candle download.",
                            )
                        })?;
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
        let dirs = list_exness_dir(&self.http, &self.base, &format!("{}/", urlencoding::encode(&sym))).await?;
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
        let raw = history
            .store
            .range(&key, now - 45 * DAY_SEC, now + DAY_SEC)
            .await;
        let last_checked = self
            .last_live_check
            .read()
            .await
            .get(&ticker)
            .copied()
            .unwrap_or(0);
        let fresh_enough = !raw.is_empty()
            && (now_ms() - last_checked < 60_000
                || raw.last().is_some_and(|b| b.time >= now - 120));
        let mut result = if fresh_enough {
            let mut bars = aggregate_utc(&raw, &tf);
            if bars.len() > 64 {
                bars = bars[bars.len() - 64..].to_vec();
            }
            json!({"bars": bars, "more": true})
        } else {
            let mut starts = Vec::new();
            for ym in [month_of(now), prev_month(&month_of(now))] {
                let (days, has_month_zip) = self.current_month_days(&ticker, &ym).await?;
                starts.extend(days.into_iter().rev().take(7));
                if has_month_zip {
                    starts.push(month_bounds(&ym).0);
                }
            }
            starts.sort_unstable_by(|a, b| b.cmp(a));
            starts.dedup();
            let mut result = json!({"bars": [], "more": false, "done": true});
            for from in starts.into_iter().take(8) {
                let candidate = self.page(history, &ticker, &tf, from, None, 64).await?;
                if candidate["bars"]
                    .as_array()
                    .is_some_and(|bars| !bars.is_empty())
                {
                    result = candidate;
                    break;
                }
            }
            if result["bars"]
                .as_array()
                .is_none_or(|bars| bars.is_empty())
            {
                if !raw.is_empty() {
                    let mut bars = aggregate_utc(&raw, &tf);
                    if bars.len() > 64 {
                        bars = bars[bars.len() - 64..].to_vec();
                    }
                    result = json!({"bars": bars, "more": true});
                } else {
                    result = self.page(history, &ticker, &tf, now, None, 64).await?;
                }
            }
            if result["bars"]
                .as_array()
                .is_some_and(|bars| !bars.is_empty())
            {
                self.last_live_check
                    .write()
                    .await
                    .insert(ticker.clone(), now_ms());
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
        let count = count.clamp(1, 512);
        if forward {
            return self
                .page(history, &ticker, &tf, from.unwrap(), None, count)
                .await;
        }
        let bef = before.unwrap();
        let floor = from.unwrap_or(FIRST_EXNESS_TS).max(FIRST_EXNESS_TS);
        let initial = tf.sec.max(60) * count as i64 * 2;
        let mut last = json!({"bars": [], "more": false, "done": true});
        for lookback in [initial, 4 * DAY_SEC, 14 * DAY_SEC, 40 * DAY_SEC] {
            let start = bef.saturating_sub(lookback).max(floor);
            let res = self
                .page(history, &ticker, &tf, start, Some(bef), count)
                .await?;
            let has_bars = res["bars"].as_array().is_some_and(|b| !b.is_empty());
            last = res;
            if has_bars || start <= floor {
                break;
            }
        }
        Ok(last)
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
    use axum::{body::Body, http::{HeaderMap, HeaderValue, StatusCode, Uri}, response::Response, routing::get, Router};
    use std::fmt::Write as FmtWrite;
    use std::io::Write;
    use std::sync::Mutex;

    fn make_deflated_zip(csv: &str) -> Vec<u8> {
        let mut encoder =
            flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
        encoder.write_all(csv.as_bytes()).unwrap();
        let mut zip = vec![0; 30];
        zip[..4].copy_from_slice(&0x04034b50u32.to_le_bytes());
        zip[8..10].copy_from_slice(&8u16.to_le_bytes());
        zip.extend(encoder.finish().unwrap());
        zip
    }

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
        let csv = format!(
            "\"exness\",\"XAUUSD\",\"{}\",2000,2002\n\"exness\",\"XAUUSD\",\"{}\",2002,2004\n",
            dt.format("%Y-%m-%d %H:%M:%S"),
            (dt + chrono::Duration::minutes(1)).format("%Y-%m-%d %H:%M:%S")
        );
        let zip = make_deflated_zip(&csv);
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
    async fn parallel_range_streams_large_archive_and_handles_weekend_older_gap() {
        let friday_close = Utc
            .with_ymd_and_hms(2024, 1, 5, 21, 50, 0)
            .unwrap()
            .timestamp();
        let monday_open = Utc
            .with_ymd_and_hms(2024, 1, 8, 0, 0, 0)
            .unwrap()
            .timestamp();
        let mut csv = String::new();
        for i in 0..10 {
            let t = Utc.timestamp_opt(friday_close + i * 60, 0).unwrap();
            writeln!(
                &mut csv,
                "\"exness\",\"XAUUSD\",\"{}\",2040,2042",
                t.format("%Y-%m-%d %H:%M:%S")
            )
            .unwrap();
        }
        // Pad CSV with high-entropy prices so compressed size exceeds INITIAL_PROBE_BYTES and exercises parallel Range chunks.
        let mut rng: u64 = 0x9e37_79b9_7f4a_7c15;
        for i in 0..32_000 {
            rng = rng.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            let spread = ((rng >> 24) % 900) as f64 * 0.001;
            let bid = 2000.0 + ((rng >> 32) % 100_000) as f64 * 0.001;
            let t = Utc.timestamp_opt(monday_open + (i / 10) * 60, 0).unwrap();
            writeln!(
                &mut csv,
                "\"exness\",\"XAUUSD\",\"{}.{:03}Z\",{bid:.3},{:.3}",
                t.format("%Y-%m-%d %H:%M:%S"),
                (i % 10) * 100,
                bid + spread
            )
            .unwrap();
        }
        let zip = Arc::new(make_deflated_zip(&csv));
        assert!(zip.len() > INITIAL_PROBE_BYTES + 10_000);
        let range_calls = Arc::new(AtomicUsize::new(0));
        let range_counter = range_calls.clone();
        let zip_route = zip.clone();
        let app = Router::new().fallback(get(move |uri: Uri, headers: HeaderMap| {
            let zip = zip_route.clone();
            let counter = range_counter.clone();
            async move {
                if uri.path() == "/XAUUSD/2024/01/Exness_XAUUSD_2024_01.zip" {
                    let total = zip.len();
                    if let Some(r) = headers.get("range").and_then(|v| v.to_str().ok()) {
                        counter.fetch_add(1, Ordering::Relaxed);
                        if let Some((s, e)) = r.strip_prefix("bytes=").and_then(|v| v.split_once('-')) {
                            let start: usize = s.parse().unwrap_or(0);
                            let end: usize = e.parse().unwrap_or(total - 1).min(total - 1);
                            let mut resp = Response::new(Body::from(zip[start..=end].to_vec()));
                            *resp.status_mut() = StatusCode::PARTIAL_CONTENT;
                            resp.headers_mut().insert(
                                "content-range",
                                HeaderValue::from_str(&format!("bytes {start}-{end}/{total}")).unwrap(),
                            );
                            return resp;
                        }
                    }
                    Response::new(Body::from((*zip).clone()))
                } else {
                    Response::new(Body::from(json!([]).to_string()))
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
            std::env::temp_dir().join(format!("tradereplay-exness-range-{}", rand::random::<u64>()));
        let history = HistoryService::open(&dir, http, service.clone());
        let older = service
            .older(&history, "EXNESS:XAUUSD", "1m", false, None, Some(monday_open), 10)
            .await
            .unwrap();
        let bars = older["bars"].as_array().unwrap();
        assert_eq!(bars.len(), 10, "older across weekend gap must widen lookback and find Friday bars");
        assert!(range_calls.load(Ordering::Relaxed) >= 2, "must stream via parallel Range chunks");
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
