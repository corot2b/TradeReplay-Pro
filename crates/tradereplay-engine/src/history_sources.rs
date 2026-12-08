use crate::history_store::month_bounds;
use crate::timeframes::{interval_sec, tz_offset};
use crate::types::{now_sec, ApiError, Bar, BOT_UA, DAY_SEC};
use axum::http::StatusCode;
use flate2::read::DeflateDecoder;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::io::Read;
use std::sync::Mutex;
use std::time::Duration;

pub const ALPACA_SINCE: i64 = 1_451_606_400; // 2016-01-01T00:00:00Z

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlpacaKeys {
    pub key_id: String,
    pub secret: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OandaKeys {
    pub token: String,
    pub env: String,
    pub account_id: Option<String>,
}

pub fn is_binance_provider(p: &str) -> bool {
    matches!(p, "binance" | "binancef")
}

pub fn binance_rest_hosts(provider: &str) -> &'static [&'static str] {
    if provider == "binancef" {
        &["https://fapi.binance.com"]
    } else {
        &["https://data-api.binance.vision", "https://api.binance.com"]
    }
}

pub fn binance_klines_path(provider: &str) -> &'static str {
    if provider == "binancef" {
        "/fapi/v1/klines"
    } else {
        "/api/v3/klines"
    }
}

pub fn binance_archive_url(provider: &str, symbol: &str, interval: &str, ym: &str) -> String {
    let arch = if provider == "binancef" { "futures/um" } else { "spot" };
    format!("https://data.binance.vision/data/{arch}/monthly/klines/{symbol}/{interval}/{symbol}-{interval}-{ym}.zip")
}

pub fn unzip_first(buf: &[u8]) -> Result<Vec<u8>, ApiError> {
    let eocd_sig = [0x50u8, 0x4b, 0x05, 0x06];
    let eocd = buf
        .windows(4)
        .rposition(|w| w == eocd_sig)
        .ok_or_else(|| ApiError::bad_gateway("Not a zip file"))?;
    if eocd + 20 > buf.len() {
        return Err(ApiError::bad_gateway("Bad zip header"));
    }
    let cd = u32::from_le_bytes(buf[eocd + 16..eocd + 20].try_into().unwrap()) as usize;
    if cd + 46 > buf.len() || &buf[cd..cd + 4] != b"PK\x01\x02" {
        return Err(ApiError::bad_gateway("Bad zip directory"));
    }
    let method = u16::from_le_bytes(buf[cd + 10..cd + 12].try_into().unwrap());
    let size = u32::from_le_bytes(buf[cd + 20..cd + 24].try_into().unwrap()) as usize;
    let local = u32::from_le_bytes(buf[cd + 42..cd + 46].try_into().unwrap()) as usize;
    if local + 30 > buf.len() || &buf[local..local + 4] != b"PK\x03\x04" {
        return Err(ApiError::bad_gateway("Bad zip entry"));
    }
    let name_len = u16::from_le_bytes(buf[local + 26..local + 28].try_into().unwrap()) as usize;
    let extra_len = u16::from_le_bytes(buf[local + 28..local + 30].try_into().unwrap()) as usize;
    let start = local + 30 + name_len + extra_len;
    if start + size > buf.len() {
        return Err(ApiError::bad_gateway("Truncated zip entry"));
    }
    let data = &buf[start..start + size];
    if method == 0 {
        return Ok(data.to_vec());
    }
    if method == 8 {
        let mut dec = DeflateDecoder::new(data);
        let mut out = Vec::new();
        dec.read_to_end(&mut out)
            .map_err(|e| ApiError::bad_gateway(format!("Zip inflate failed: {e}")))?;
        return Ok(out);
    }
    Err(ApiError::bad_gateway(format!("Unsupported zip compression {method}")))
}

pub fn parse_binance_csv(text: &str) -> Vec<Bar> {
    let mut out = Vec::new();
    for line in text.lines() {
        let mut f = line.split(',');
        let Some(t_raw) = f.next().and_then(|s| s.trim().parse::<f64>().ok()) else {
            continue;
        };
        let (Some(o), Some(h), Some(l), Some(c), Some(v)) = (
            f.next().and_then(|s| s.trim().parse::<f64>().ok()),
            f.next().and_then(|s| s.trim().parse::<f64>().ok()),
            f.next().and_then(|s| s.trim().parse::<f64>().ok()),
            f.next().and_then(|s| s.trim().parse::<f64>().ok()),
            f.next().and_then(|s| s.trim().parse::<f64>().ok()),
        ) else {
            continue;
        };
        if !t_raw.is_finite() {
            continue;
        }
        let time = if t_raw > 1e14 {
            (t_raw / 1e6).floor() as i64
        } else {
            (t_raw / 1e3).floor() as i64
        };
        out.push(Bar { time, utc_time: None, open: o, high: h, low: l, close: c, volume: v });
    }
    out
}

pub async fn binance_rest(
    http: &reqwest::Client,
    provider: &str,
    symbol: &str,
    interval: &str,
    start_sec: i64,
    end_sec: i64,
) -> Result<Vec<Bar>, ApiError> {
    let hosts = binance_rest_hosts(provider);
    let klines = binance_klines_path(provider);
    let step = interval_sec(interval);
    let mut out = Vec::new();
    let mut from = start_sec;
    while from < end_sec {
        let query = format!(
            "{klines}?symbol={}&interval={}&startTime={}&endTime={}&limit=1000",
            urlencoding::encode(symbol),
            urlencoding::encode(interval),
            from * 1000,
            end_sec * 1000 - 1
        );
        let rows: Vec<Vec<Value>> = get_json_hosts(http, hosts, &query).await?;
        let count = rows.len();
        let mut last_t = None;
        for k in rows {
            if k.len() < 6 {
                continue;
            }
            let Some(t_ms) = k[0].as_i64().or_else(|| k[0].as_f64().map(|x| x as i64)) else { continue; };
            let t = t_ms.div_euclid(1000);
            last_t = Some(t);
            let f = |v: &Value| -> f64 {
                v.as_f64()
                    .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
                    .unwrap_or(0.0)
            };
            out.push(Bar {
                time: t,
                utc_time: None,
                open: f(&k[1]),
                high: f(&k[2]),
                low: f(&k[3]),
                close: f(&k[4]),
                volume: f(&k[5]),
            });
        }
        if count < 1000 {
            break;
        }
        let Some(lt) = last_t else { break; };
        from = lt + step;
    }
    Ok(out)
}

pub async fn binance_first_bar(http: &reqwest::Client, provider: &str, symbol: &str, interval: &str) -> Result<Option<i64>, ApiError> {
    let hosts = binance_rest_hosts(provider);
    let klines = binance_klines_path(provider);
    let q = format!("{klines}?symbol={}&interval={}&startTime=0&limit=1", urlencoding::encode(symbol), urlencoding::encode(interval));
    let rows: Vec<Vec<Value>> = get_json_hosts(http, hosts, &q).await?;
    Ok(rows.first().and_then(|k| k.first()).and_then(|v| v.as_i64()).map(|ms| ms.div_euclid(1000)))
}

pub async fn binance_month(
    http: &reqwest::Client,
    provider: &str,
    symbol: &str,
    interval: &str,
    ym: &str,
) -> Result<(Vec<Bar>, bool, usize), ApiError> {
    let now = now_sec();
    let (start, end) = month_bounds(ym);
    if end > now - 3600 {
        let bars = binance_rest(http, provider, symbol, interval, start, end.min(now)).await?;
        let bytes = bars.len() * 60;
        let complete = end <= now - interval_sec(interval);
        return Ok((bars, complete, bytes));
    }
    let url = binance_archive_url(provider, symbol, interval, ym);
    let res = http
        .get(&url)
        .header("User-Agent", BOT_UA)
        .timeout(Duration::from_secs(120))
        .send()
        .await
        .map_err(|e| ApiError::bad_gateway(format!("Binance archive fetch: {e}")))?;
    if res.status().as_u16() == 404 {
        let bars = binance_rest(http, provider, symbol, interval, start, end).await?;
        let bytes = bars.len() * 60;
        return Ok((bars, true, bytes));
    }
    if !res.status().is_success() {
        return Err(ApiError::bad_gateway(format!("Binance archive: HTTP {}", res.status())));
    }
    let zip = res
        .bytes()
        .await
        .map_err(|e| ApiError::bad_gateway(format!("Binance archive bytes: {e}")))?;
    if let Ok(chk_res) = http
        .get(format!("{url}.CHECKSUM"))
        .header("User-Agent", BOT_UA)
        .timeout(Duration::from_secs(20))
        .send()
        .await
    {
        if chk_res.status().is_success() {
            if let Ok(txt) = chk_res.text().await {
                if let Some(want) = txt.split_whitespace().next().filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())) {
                    let mut h = Sha256::new();
                    h.update(&zip);
                    let got = hex::encode(h.finalize());
                    if got != want.to_ascii_lowercase() {
                        return Err(ApiError::bad_gateway("Binance archive: checksum mismatch"));
                    }
                }
            }
        }
    }
    let unzipped = unzip_first(&zip)?;
    let csv = String::from_utf8_lossy(&unzipped);
    Ok((parse_binance_csv(&csv), true, zip.len()))
}

async fn get_json_hosts<T: for<'de> Deserialize<'de>>(http: &reqwest::Client, hosts: &[&str], suffix: &str) -> Result<T, ApiError> {
    let mut last_err = ApiError::bad_gateway("Request failed");
    for h in hosts {
        let res = http
            .get(format!("{h}{suffix}"))
            .header("User-Agent", BOT_UA)
            .timeout(Duration::from_secs(20))
            .send()
            .await;
        match res {
            Ok(r) if r.status().is_success() => {
                return r
                    .json::<T>()
                    .await
                    .map_err(|e| ApiError::bad_gateway(format!("JSON decode error: {e}")));
            }
            Ok(r) => {
                let code = r.status().as_u16();
                last_err = ApiError::bad_gateway(format!("HTTP {code}"));
                if code == 400 {
                    break;
                }
            }
            Err(e) => last_err = ApiError::bad_gateway(e.to_string()),
        }
    }
    Err(last_err)
}

pub fn alpaca_symbol(yahoo: &str) -> Option<String> {
    let (left, right) = match yahoo.split_once('-') {
        Some((a, b)) if (1..=5).contains(&a.len()) && b.len() == 1 && a.bytes().all(|c| c.is_ascii_uppercase()) && b.bytes().all(|c| c.is_ascii_uppercase()) => {
            return Some(format!("{a}.{b}"));
        }
        None if (1..=5).contains(&yahoo.len()) && yahoo.bytes().all(|c| c.is_ascii_uppercase()) => (yahoo, ""),
        _ => return None,
    };
    let _ = right;
    Some(left.to_string())
}

pub fn in_us_session(t: i64, ext: bool) -> bool {
    let off = tz_offset("America/New_York", t).unwrap_or(-5 * 3600);
    let local = (t + off).rem_euclid(DAY_SEC);
    if ext {
        local >= 4 * 3600 && local < 20 * 3600
    } else {
        local >= 34_200 && local < 16 * 3600
    }
}

static ALPACA_PACER: Mutex<Vec<i64>> = Mutex::new(Vec::new());

async fn alpaca_pace() {
    loop {
        let wait_ms = {
            let now = crate::types::now_ms();
            let mut calls = ALPACA_PACER.lock().unwrap();
            calls.retain(|&t| now - t <= 60_000);
            if calls.len() < 190 {
                calls.push(now);
                None
            } else {
                Some((60_000 - (now - calls[0]) + 50).max(50) as u64)
            }
        };
        match wait_ms {
            None => return,
            Some(ms) => tokio::time::sleep(Duration::from_millis(ms)).await,
        }
    }
}

pub async fn alpaca_bars(
    http: &reqwest::Client,
    symbol: &str,
    start_sec: i64,
    end_sec: i64,
    keys: &AlpacaKeys,
) -> Result<Vec<Bar>, ApiError> {
    let now = now_sec();
    let end = end_sec.min(now - 16 * 60);
    let mut out = Vec::new();
    if end <= start_sec {
        return Ok(out);
    }
    let mut page: Option<String> = None;
    for _ in 0..500 {
        alpaca_pace().await;
        let start_iso = chrono::DateTime::from_timestamp(start_sec, 0)
            .unwrap_or_default()
            .to_rfc3339();
        let end_iso = chrono::DateTime::from_timestamp(end, 0)
            .unwrap_or_default()
            .to_rfc3339();
        let mut req_url = format!(
            "https://data.alpaca.markets/v2/stocks/{}/bars?timeframe=1Min&start={}&end={}&limit=10000&adjustment=split&feed=sip&sort=asc",
            urlencoding::encode(symbol),
            urlencoding::encode(&start_iso),
            urlencoding::encode(&end_iso),
        );
        if let Some(ref p) = page {
            req_url.push_str(&format!("&page_token={}", urlencoding::encode(p)));
        }
        let r = http
            .get(&req_url)
            .header("APCA-API-KEY-ID", &keys.key_id)
            .header("APCA-API-SECRET-KEY", &keys.secret)
            .header("User-Agent", BOT_UA)
            .timeout(Duration::from_secs(30))
            .send()
            .await
            .map_err(|e| ApiError::bad_gateway(format!("Alpaca fetch failed: {e}")))?;
        let code = r.status().as_u16();
        if code == 401 || code == 403 {
            return Err(ApiError::with_code(
                StatusCode::from_u16(code).unwrap(),
                "alpaca-auth",
                "Alpaca refused the key",
            ));
        }
        if code == 429 {
            tokio::time::sleep(Duration::from_secs(5)).await;
            continue;
        }
        if code == 422 || code == 404 {
            return Ok(out);
        }
        if !r.status().is_success() {
            return Err(ApiError::bad_gateway(format!("Alpaca: HTTP {code}")));
        }
        let j: Value = r
            .json()
            .await
            .map_err(|e| ApiError::bad_gateway(format!("Alpaca JSON: {e}")))?;
        if let Some(bars) = j.get("bars").and_then(|v| v.as_array()) {
            for b in bars {
                let Some(ts) = b.get("t").and_then(|v| v.as_str()).and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok()) else {
                    continue;
                };
                out.push(Bar {
                    time: ts.timestamp(),
                    utc_time: None,
                    open: b.get("o").and_then(|v| v.as_f64()).unwrap_or(0.0),
                    high: b.get("h").and_then(|v| v.as_f64()).unwrap_or(0.0),
                    low: b.get("l").and_then(|v| v.as_f64()).unwrap_or(0.0),
                    close: b.get("c").and_then(|v| v.as_f64()).unwrap_or(0.0),
                    volume: b.get("v").and_then(|v| v.as_f64()).unwrap_or(0.0),
                });
            }
        }
        page = j.get("next_page_token").and_then(|v| v.as_str()).map(|s| s.to_string());
        if page.is_none() {
            break;
        }
    }
    Ok(out)
}

pub async fn alpaca_month(
    http: &reqwest::Client,
    symbol: &str,
    ym: &str,
    keys: &AlpacaKeys,
) -> Result<(Vec<Bar>, bool, usize), ApiError> {
    let now = now_sec();
    let (start, end) = month_bounds(ym);
    let bars = alpaca_bars(http, symbol, start, end, keys).await?;
    let bytes = bars.len() * 60;
    Ok((bars, end <= now - 16 * 60, bytes))
}
