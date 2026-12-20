//! Multi-provider live & historical candle feed (pure Rust HTTP via reqwest/rustls):
//! - Crypto: Binance REST (`tradereplay_engine::history_sources::binance_rest`)
//! - Forex / Metals / Futures / Stocks / ETFs: Yahoo Finance v8 chart REST
//! - Local disk bar caching for instant offline replay
//! - Deterministic synthetic fallback when offline

use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, Sender};
use std::time::Duration;

use eframe::egui;
use serde_json::Value;
use tradereplay_engine::types::Bar;

use crate::model::{load_cached_bars, provider_for, save_cached_bars, Provider};

pub struct TfDef {
    pub label: &'static str,
    pub sec: i64,
}

pub const TIMEFRAMES: [TfDef; 6] = [
    TfDef { label: "1m", sec: 60 },
    TfDef { label: "5m", sec: 300 },
    TfDef { label: "15m", sec: 900 },
    TfDef { label: "1h", sec: 3600 },
    TfDef { label: "4h", sec: 14_400 },
    TfDef { label: "1d", sec: 86_400 },
];

pub fn secs_for(label: &str) -> i64 {
    TIMEFRAMES
        .iter()
        .find(|t| t.label == label)
        .map(|t| t.sec)
        .unwrap_or(3600)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DataSource {
    Live,
    Cached,
    Demo,
}

pub struct Msg {
    pub gen: u64,
    pub symbol: String,
    pub interval: String,
    pub bars: Vec<Bar>,
    pub source: DataSource,
    pub prepend: bool,
    pub error: Option<String>,
}

pub struct Feed {
    tx: Sender<Msg>,
    rx: Receiver<Msg>,
    ctx: egui::Context,
    pub gen: u64,
    pub loading: bool,
}

impl Feed {
    pub fn new(ctx: egui::Context) -> Self {
        let (tx, rx) = mpsc::channel();
        Self {
            tx,
            rx,
            ctx,
            gen: 0,
            loading: false,
        }
    }

    pub fn request(&mut self, root: Option<PathBuf>, symbol: &str, interval: &str) {
        self.gen += 1;
        self.loading = true;
        let gen = self.gen;
        let symbol = symbol.to_string();
        let interval = interval.to_string();
        let tx = self.tx.clone();
        let ctx = self.ctx.clone();
        let _ = std::thread::Builder::new()
            .name("backframe-feed".into())
            .spawn(move || {
                let msg = fetch(gen, root, symbol, interval, None);
                let _ = tx.send(msg);
                ctx.request_repaint();
            });
    }

    /// Fetch an older historical page strictly ending before `before_sec`.
    pub fn request_older(
        &mut self,
        root: Option<PathBuf>,
        symbol: &str,
        interval: &str,
        before_sec: i64,
    ) {
        let gen = self.gen;
        self.loading = true;
        let symbol = symbol.to_string();
        let interval = interval.to_string();
        let tx = self.tx.clone();
        let ctx = self.ctx.clone();
        let _ = std::thread::Builder::new()
            .name("backframe-feed-older".into())
            .spawn(move || {
                let msg = fetch(gen, root, symbol, interval, Some(before_sec));
                let _ = tx.send(msg);
                ctx.request_repaint();
            });
    }

    pub fn poll(&mut self) -> Option<Msg> {
        let mut out = None;
        while let Ok(msg) = self.rx.try_recv() {
            if msg.gen == self.gen {
                self.loading = false;
                out = Some(msg);
            }
        }
        out
    }
}

fn fetch(
    gen: u64,
    root: Option<PathBuf>,
    symbol: String,
    interval: String,
    before_sec: Option<i64>,
) -> Msg {
    let sec = secs_for(&interval);
    let provider = provider_for(&symbol);
    let now = chrono::Utc::now().timestamp();
    let end = before_sec.map(|b| b - sec).unwrap_or(now);
    let count = if provider == Provider::Yahoo {
        match interval.as_str() {
            "1m" => 900,
            "5m" | "15m" => 1200,
            _ => 1000,
        }
    } else {
        1000
    };
    let start = end - sec * count;

    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build();

    let result = match rt {
        Ok(rt) => rt.block_on(async {
            let client = reqwest::Client::builder()
                .user_agent("Mozilla/5.0 (Linux; Android 14) Backframe/0.2")
                .timeout(Duration::from_secs(20))
                .build()
                .map_err(|e| e.to_string())?;
            match provider {
                Provider::Binance => {
                    tradereplay_engine::history_sources::binance_rest(
                        &client, "binance", &symbol, &interval, start, end,
                    )
                    .await
                    .map_err(|e| e.to_string())
                }
                Provider::Yahoo => yahoo_rest(&client, &symbol, &interval, start, end).await,
            }
        }),
        Err(e) => Err(format!("runtime: {e}")),
    };

    match result {
        Ok(mut bars) => {
            bars.retain(|b| {
                b.open.is_finite()
                    && b.high.is_finite()
                    && b.low.is_finite()
                    && b.close.is_finite()
                    && b.low > 0.0
            });
            bars.sort_by_key(|b| b.time);
            bars.dedup_by_key(|b| b.time);
            if !bars.is_empty() {
                if before_sec.is_none() {
                    save_cached_bars(root.as_deref(), provider, &symbol, &interval, &bars);
                }
                return Msg {
                    gen,
                    symbol,
                    interval,
                    bars,
                    source: DataSource::Live,
                    prepend: before_sec.is_some(),
                    error: None,
                };
            }
            if before_sec.is_some() {
                return Msg {
                    gen,
                    symbol,
                    interval,
                    bars: Vec::new(),
                    source: DataSource::Live,
                    prepend: true,
                    error: Some("No older candles available".into()),
                };
            }
            fallback(gen, root, provider, symbol, interval, sec, "No candles returned".into())
        }
        Err(err) => {
            if before_sec.is_some() {
                return Msg {
                    gen,
                    symbol,
                    interval,
                    bars: Vec::new(),
                    source: DataSource::Live,
                    prepend: true,
                    error: Some(err),
                };
            }
            fallback(gen, root, provider, symbol, interval, sec, err)
        }
    }
}

fn fallback(
    gen: u64,
    root: Option<PathBuf>,
    provider: Provider,
    symbol: String,
    interval: String,
    sec: i64,
    err: String,
) -> Msg {
    if let Some(cached) = load_cached_bars(root.as_deref(), provider, &symbol, &interval) {
        return Msg {
            gen,
            symbol,
            interval,
            bars: cached,
            source: DataSource::Cached,
            prepend: false,
            error: Some(err),
        };
    }
    Msg {
        gen,
        bars: synthetic(&symbol, sec, 900),
        symbol,
        interval,
        source: DataSource::Demo,
        prepend: false,
        error: Some(err),
    }
}

/// Fetch real OHLCV candles from Yahoo Finance v8 chart API (Forex, Metals, Futures, Stocks, ETFs).
async fn yahoo_rest(
    client: &reqwest::Client,
    symbol: &str,
    interval: &str,
    start_sec: i64,
    end_sec: i64,
) -> Result<Vec<Bar>, String> {
    let (y_interval, agg_sec, max_lookback) = match interval {
        "1m" => ("1m", 60i64, 6 * 86_400),
        "5m" => ("5m", 300, 58 * 86_400),
        "15m" => ("15m", 900, 58 * 86_400),
        "1h" => ("60m", 3600, 720 * 86_400),
        "4h" => ("60m", 14_400, 720 * 86_400),
        "1d" => ("1d", 86_400, 3650 * 86_400),
        _ => ("60m", 3600, 720 * 86_400),
    };
    let clamped_start = start_sec.max(end_sec - max_lookback);
    if clamped_start >= end_sec {
        return Ok(Vec::new());
    }
    let encoded_sym = urlencoding::encode(symbol);
    let mut last_err = String::from("Yahoo request failed");

    for host in ["query1.finance.yahoo.com", "query2.finance.yahoo.com"] {
        let url = format!(
            "https://{host}/v8/finance/chart/{encoded_sym}?period1={clamped_start}&period2={end_sec}&interval={y_interval}&includePrePost=false"
        );
        let resp = match client.get(&url).header("Accept", "application/json").send().await {
            Ok(r) => r,
            Err(e) => {
                last_err = e.to_string();
                continue;
            }
        };
        if !resp.status().is_success() {
            last_err = format!("Yahoo HTTP {}", resp.status().as_u16());
            continue;
        }
        let json: Value = match resp.json().await {
            Ok(j) => j,
            Err(e) => {
                last_err = e.to_string();
                continue;
            }
        };
        let mut bars = parse_yahoo_chart(&json);
        if interval == "4h" {
            bars = aggregate_bars(&bars, agg_sec);
        }
        return Ok(bars);
    }
    Err(last_err)
}

pub fn parse_yahoo_chart(json: &Value) -> Vec<Bar> {
    let Some(res) = json
        .get("chart")
        .and_then(|c| c.get("result"))
        .and_then(|r| r.as_array())
        .and_then(|a| a.first())
    else {
        return Vec::new();
    };
    let Some(ts) = res.get("timestamp").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let Some(q) = res
        .get("indicators")
        .and_then(|i| i.get("quote"))
        .and_then(|a| a.as_array())
        .and_then(|a| a.first())
    else {
        return Vec::new();
    };
    let opens = q.get("open").and_then(|v| v.as_array());
    let highs = q.get("high").and_then(|v| v.as_array());
    let lows = q.get("low").and_then(|v| v.as_array());
    let closes = q.get("close").and_then(|v| v.as_array());
    let vols = q.get("volume").and_then(|v| v.as_array());

    let mut out = Vec::with_capacity(ts.len());
    for (i, t_val) in ts.iter().enumerate() {
        let Some(t) = t_val.as_i64() else { continue };
        let (Some(o), Some(h), Some(l), Some(c)) = (
            opens.and_then(|a| a.get(i)).and_then(|v| v.as_f64()),
            highs.and_then(|a| a.get(i)).and_then(|v| v.as_f64()),
            lows.and_then(|a| a.get(i)).and_then(|v| v.as_f64()),
            closes.and_then(|a| a.get(i)).and_then(|v| v.as_f64()),
        ) else {
            continue;
        };
        if !o.is_finite() || !h.is_finite() || !l.is_finite() || !c.is_finite() || l <= 0.0 {
            continue;
        }
        let v = vols
            .and_then(|a| a.get(i))
            .and_then(|v| v.as_f64())
            .filter(|x| x.is_finite() && *x >= 0.0)
            .unwrap_or(0.0);
        out.push(Bar {
            time: t,
            utc_time: Some(t),
            open: o,
            high: h.max(o.max(c)),
            low: l.min(o.min(c)),
            close: c,
            volume: v,
        });
    }
    out
}

pub fn aggregate_bars(bars: &[Bar], bucket_sec: i64) -> Vec<Bar> {
    let step = bucket_sec.max(60);
    let mut out: Vec<Bar> = Vec::new();
    for b in bars {
        let key = b.time.div_euclid(step) * step;
        if let Some(last) = out.last_mut().filter(|l| l.time == key) {
            last.high = last.high.max(b.high);
            last.low = last.low.min(b.low);
            last.close = b.close;
            last.volume += b.volume;
        } else {
            out.push(Bar {
                time: key,
                utc_time: Some(key),
                open: b.open,
                high: b.high,
                low: b.low,
                close: b.close,
                volume: b.volume,
            });
        }
    }
    out
}

fn synth_hash(mut x: u64) -> f64 {
    x ^= x >> 33;
    x = x.wrapping_mul(0xff51_afd7_ed55_8ccd);
    x ^= x >> 33;
    x = x.wrapping_mul(0xc4ce_b9fe_1a85_ec53);
    x ^= x >> 33;
    (x >> 11) as f64 / (1u64 << 53) as f64 - 0.5
}

fn synth_price(base: f64, sym_seed: u64, t: i64) -> f64 {
    let min = t.div_euclid(60) as f64;
    let trend = (min / 480.0).sin() * 0.035
        + (min / 140.0).cos() * 0.018
        + (min / 37.0).sin() * 0.007;
    let m0 = t.div_euclid(60);
    let frac = t.rem_euclid(60) as f64 / 60.0;
    let n0 = synth_hash(sym_seed ^ (m0 as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15));
    let n1 = synth_hash(sym_seed ^ ((m0 + 1) as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15));
    let noise = (n0 * (1.0 - frac) + n1 * frac) * 0.008;
    (base * (1.0 + trend + noise)).max(base * 0.25)
}

pub fn synthetic(symbol: &str, sec: i64, count: i64) -> Vec<Bar> {
    let base = match symbol {
        "ETHUSDT" => 3_050.0,
        "SOLUSDT" => 190.0,
        "BNBUSDT" => 640.0,
        "XRPUSDT" => 2.1,
        "DOGEUSDT" => 0.32,
        "ADAUSDT" => 0.85,
        "AVAXUSDT" => 38.0,
        "LINKUSDT" => 19.5,
        "EURUSD=X" => 1.085,
        "GBPUSD=X" => 1.265,
        "USDJPY=X" => 152.5,
        "AUDUSD=X" => 0.655,
        "USDCAD=X" => 1.385,
        "USDCHF=X" => 0.885,
        "NZDUSD=X" => 0.595,
        "GC=F" => 2_650.0,
        "SI=F" => 31.2,
        "CL=F" => 71.5,
        "NQ=F" => 20_800.0,
        "ES=F" => 5_950.0,
        "AAPL" => 235.0,
        "NVDA" => 140.0,
        "MSFT" => 420.0,
        "TSLA" => 340.0,
        "SPY" => 595.0,
        "QQQ" => 510.0,
        _ => 92_000.0,
    };
    let vol_base = if base > 100.0 { 12.0 } else { 900_000.0 };
    let sym_seed = symbol.bytes().fold(0x2545_F491_4F6C_DD1Du64, |acc, b| {
        acc.wrapping_mul(16_777_619) ^ b as u64
    });

    let step = sec.max(1);
    let now = chrono::Utc::now().timestamp();
    let end = now.div_euclid(step) * step;
    let start = end - step * (count - 1);
    let mut bars = Vec::with_capacity(count as usize);

    for i in 0..count {
        let t = start + i * step;
        let open = synth_price(base, sym_seed, t);
        let close = synth_price(base, sym_seed, t + step);
        let mut high = open.max(close);
        let mut low = open.min(close);
        for s in 1..16i64 {
            let p = synth_price(base, sym_seed, t + (step * s) / 16);
            high = high.max(p);
            low = low.min(p);
        }
        let r = synth_hash(sym_seed ^ (t as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15)).abs();
        let volume = vol_base * (0.35 + r * 2.2) * (step as f64 / 900.0).max(0.25);
        bars.push(Bar {
            time: t,
            utc_time: None,
            open,
            high,
            low,
            close,
            volume,
        });
    }
    bars
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_yahoo_chart_payload() {
        let payload = serde_json::json!({
            "chart": {
                "result": [{
                    "timestamp": [1700000000, 1700003600],
                    "indicators": {
                        "quote": [{
                            "open": [100.0, null],
                            "high": [105.0, null],
                            "low": [98.0, null],
                            "close": [103.0, null],
                            "volume": [1234, null]
                        }]
                    }
                }]
            }
        });
        let bars = parse_yahoo_chart(&payload);
        assert_eq!(bars.len(), 1);
        assert_eq!(bars[0].close, 103.0);
        assert_eq!(bars[0].volume, 1234.0);
    }

    #[test]
    fn aggregates_hourly_to_4h() {
        let bars: Vec<Bar> = (0..4)
            .map(|i| Bar {
                time: i * 3600,
                utc_time: None,
                open: 100.0 + i as f64,
                high: 105.0 + i as f64,
                low: 95.0 - i as f64,
                close: 101.0 + i as f64,
                volume: 10.0,
            })
            .collect();
        let agg = aggregate_bars(&bars, 14_400);
        assert_eq!(agg.len(), 1);
        assert_eq!(agg[0].open, 100.0);
        assert_eq!(agg[0].high, 108.0);
        assert_eq!(agg[0].low, 92.0);
        assert_eq!(agg[0].close, 104.0);
        assert_eq!(agg[0].volume, 40.0);
    }
}
