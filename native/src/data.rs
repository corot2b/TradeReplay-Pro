//! Candle feed: Binance REST with a deterministic synthetic fallback, plus
//! session persistence in the app-private data directory.

use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, Sender};
use std::time::Duration;

use eframe::egui;
use serde::{Deserialize, Serialize};
use tradereplay_engine::types::Bar;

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
        .unwrap_or(900)
}

pub const SYMBOLS: [&str; 6] = [
    "BTCUSDT",
    "ETHUSDT",
    "SOLUSDT",
    "BNBUSDT",
    "XRPUSDT",
    "DOGEUSDT",
];

#[derive(Clone, Serialize, Deserialize)]
pub struct Session {
    pub symbol: String,
    pub interval: String,
}

impl Default for Session {
    fn default() -> Self {
        Self {
            symbol: "BTCUSDT".to_string(),
            interval: "15m".to_string(),
        }
    }
}

pub fn data_root(explicit: Option<PathBuf>) -> Option<PathBuf> {
    if let Some(p) = explicit {
        return Some(p);
    }
    if let Ok(v) = std::env::var("BACKFRAME_DATA") {
        if !v.is_empty() {
            return Some(PathBuf::from(v));
        }
    }
    if let Ok(v) = std::env::var("XDG_DATA_HOME") {
        if !v.is_empty() {
            return Some(PathBuf::from(v).join("backframe"));
        }
    }
    std::env::var("HOME")
        .ok()
        .map(|h| PathBuf::from(h).join(".local/share/backframe"))
}

pub fn load_session(root: Option<&Path>) -> Session {
    let Some(root) = root else {
        return Session::default();
    };
    std::fs::read(root.join("storage").join("session.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

pub fn save_session(root: Option<&Path>, session: &Session) {
    let Some(root) = root else {
        return;
    };
    let dir = root.join("storage");
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    if let Ok(bytes) = serde_json::to_vec_pretty(session) {
        let _ = std::fs::write(dir.join("session.json"), bytes);
    }
}

pub struct Msg {
    pub gen: u64,
    pub symbol: String,
    pub interval: String,
    pub bars: Vec<Bar>,
    pub live: bool,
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

    pub fn request(&mut self, symbol: &str, interval: &str) {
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
                let msg = fetch(gen, symbol, interval);
                let _ = tx.send(msg);
                ctx.request_repaint();
            });
    }

    /// Returns the newest message for the current request generation.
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

fn fetch(gen: u64, symbol: String, interval: String) -> Msg {
    let sec = secs_for(&interval);
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build();

    let result = match rt {
        Ok(rt) => rt.block_on(async {
            let client = reqwest::Client::builder()
                .user_agent("Mozilla/5.0 (Linux; Android 14) Backframe/0.1")
                .timeout(Duration::from_secs(25))
                .build()
                .map_err(|e| e.to_string())?;
            let now = chrono::Utc::now().timestamp();
            let start = now - sec * 900;
            tradereplay_engine::history_sources::binance_rest(
                &client, "binance", &symbol, &interval, start, now,
            )
            .await
            .map_err(|e| e.to_string())
        }),
        Err(e) => Err(format!("runtime: {e}")),
    };

    match result {
        Ok(mut bars) => {
            bars.sort_by_key(|b| b.time);
            bars.dedup_by_key(|b| b.time);
            let live = !bars.is_empty();
            let error = if bars.is_empty() {
                Some("No candles returned".to_string())
            } else {
                None
            };
            if bars.is_empty() {
                bars = synthetic(&symbol, sec, 900);
            }
            Msg {
                gen,
                symbol,
                interval,
                bars,
                live,
                error,
            }
        }
        Err(error) => Msg {
            gen,
            bars: synthetic(&symbol, sec, 900),
            symbol,
            interval,
            live: false,
            error: Some(error),
        },
    }
}

fn synthetic(symbol: &str, sec: i64, count: i64) -> Vec<Bar> {
    let base = match symbol {
        "ETHUSDT" => 3_050.0,
        "SOLUSDT" => 190.0,
        "BNBUSDT" => 640.0,
        "XRPUSDT" => 2.1,
        "DOGEUSDT" => 0.32,
        _ => 92_000.0,
    };
    let vol_base = if base > 100.0 { 12.0 } else { 900_000.0 };

    let now = chrono::Utc::now().timestamp();
    let start = now - sec * (count - 1);
    let mut seed = 0x2545_F491_4F6C_DD1Du64;
    let mut price = base;
    let mut bars = Vec::with_capacity(count as usize);

    for i in 0..count {
        seed = seed
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        let r = ((seed >> 11) as f64 / (1u64 << 53) as f64) - 0.5;
        let open = price;
        let close = (open * (1.0 + r * 0.012)).max(base * 0.25);
        let high = open.max(close) * (1.0 + r.abs() * 0.004);
        let low = open.min(close) * (1.0 - r.abs() * 0.004);
        let volume = vol_base * (0.35 + r.abs() * 2.2);
        bars.push(Bar {
            time: start + i * sec,
            utc_time: None,
            open,
            high,
            low,
            close,
            volume,
        });
        price = close;
    }
    bars
}
