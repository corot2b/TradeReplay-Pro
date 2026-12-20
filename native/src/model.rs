//! Pure-Rust domain models & app-private JSON persistence for Backframe Android.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tradereplay_engine::paper::{PaperAccountState, PaperSettings};
use tradereplay_engine::types::Bar;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Binance,
    Yahoo,
}

impl Provider {
    pub fn as_str(&self) -> &'static str {
        match self {
            Provider::Binance => "binance",
            Provider::Yahoo => "yahoo",
        }
    }

    pub fn infer(symbol: &str) -> Self {
        let s = symbol.trim().to_ascii_uppercase();
        if s.ends_with("USDT") || s.ends_with("BUSD") || s.ends_with("USDC") {
            Provider::Binance
        } else {
            Provider::Yahoo
        }
    }
}

#[derive(Debug, Clone)]
pub struct MarketItem {
    pub symbol: &'static str,
    pub label: &'static str,
    pub category: &'static str,
    pub provider: Provider,
}

pub const MARKETS: &[MarketItem] = &[
    // Crypto (Binance live REST)
    MarketItem { symbol: "BTCUSDT", label: "Bitcoin / USDT", category: "Crypto", provider: Provider::Binance },
    MarketItem { symbol: "ETHUSDT", label: "Ethereum / USDT", category: "Crypto", provider: Provider::Binance },
    MarketItem { symbol: "SOLUSDT", label: "Solana / USDT", category: "Crypto", provider: Provider::Binance },
    MarketItem { symbol: "BNBUSDT", label: "BNB / USDT", category: "Crypto", provider: Provider::Binance },
    MarketItem { symbol: "XRPUSDT", label: "XRP / USDT", category: "Crypto", provider: Provider::Binance },
    MarketItem { symbol: "DOGEUSDT", label: "Dogecoin / USDT", category: "Crypto", provider: Provider::Binance },
    MarketItem { symbol: "ADAUSDT", label: "Cardano / USDT", category: "Crypto", provider: Provider::Binance },
    MarketItem { symbol: "AVAXUSDT", label: "Avalanche / USDT", category: "Crypto", provider: Provider::Binance },
    MarketItem { symbol: "LINKUSDT", label: "Chainlink / USDT", category: "Crypto", provider: Provider::Binance },
    // Forex (Yahoo Finance REST)
    MarketItem { symbol: "EURUSD=X", label: "EUR / USD", category: "Forex", provider: Provider::Yahoo },
    MarketItem { symbol: "GBPUSD=X", label: "GBP / USD", category: "Forex", provider: Provider::Yahoo },
    MarketItem { symbol: "USDJPY=X", label: "USD / JPY", category: "Forex", provider: Provider::Yahoo },
    MarketItem { symbol: "AUDUSD=X", label: "AUD / USD", category: "Forex", provider: Provider::Yahoo },
    MarketItem { symbol: "USDCAD=X", label: "USD / CAD", category: "Forex", provider: Provider::Yahoo },
    MarketItem { symbol: "USDCHF=X", label: "USD / CHF", category: "Forex", provider: Provider::Yahoo },
    MarketItem { symbol: "NZDUSD=X", label: "NZD / USD", category: "Forex", provider: Provider::Yahoo },
    // Metals & Futures (Yahoo Finance REST)
    MarketItem { symbol: "GC=F", label: "Gold Futures", category: "Metals", provider: Provider::Yahoo },
    MarketItem { symbol: "SI=F", label: "Silver Futures", category: "Metals", provider: Provider::Yahoo },
    MarketItem { symbol: "CL=F", label: "Crude Oil WTI", category: "Futures", provider: Provider::Yahoo },
    MarketItem { symbol: "NQ=F", label: "Nasdaq 100 Futures", category: "Futures", provider: Provider::Yahoo },
    MarketItem { symbol: "ES=F", label: "S&P 500 Futures", category: "Futures", provider: Provider::Yahoo },
    // Stocks & ETFs (Yahoo Finance REST)
    MarketItem { symbol: "AAPL", label: "Apple Inc.", category: "Stocks", provider: Provider::Yahoo },
    MarketItem { symbol: "NVDA", label: "NVIDIA Corp.", category: "Stocks", provider: Provider::Yahoo },
    MarketItem { symbol: "MSFT", label: "Microsoft Corp.", category: "Stocks", provider: Provider::Yahoo },
    MarketItem { symbol: "TSLA", label: "Tesla Inc.", category: "Stocks", provider: Provider::Yahoo },
    MarketItem { symbol: "SPY", label: "SPDR S&P 500 ETF", category: "ETFs", provider: Provider::Yahoo },
    MarketItem { symbol: "QQQ", label: "Invesco QQQ ETF", category: "ETFs", provider: Provider::Yahoo },
];

pub fn provider_for(symbol: &str) -> Provider {
    MARKETS
        .iter()
        .find(|m| m.symbol.eq_ignore_ascii_case(symbol))
        .map(|m| m.provider)
        .unwrap_or_else(|| Provider::infer(symbol))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BacktestSession {
    pub id: String,
    pub name: String,
    pub symbol: String,
    #[serde(default = "default_interval")]
    pub interval: String,
    #[serde(default = "default_balance")]
    pub start_balance: f64,
    #[serde(default)]
    pub commission: f64,
    #[serde(default)]
    pub slippage: f64,
    #[serde(default = "default_leverage")]
    pub leverage: f64,
    #[serde(default = "default_true")]
    pub replay_enabled: bool,
    #[serde(default)]
    pub cursor_time: Option<i64>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
    #[serde(default)]
    pub notes: String,
}

fn default_interval() -> String {
    "1h".to_string()
}
fn default_balance() -> f64 {
    25_000.0
}
fn default_leverage() -> f64 {
    50.0
}
fn default_true() -> bool {
    true
}

impl BacktestSession {
    pub fn new(id: String, name: String, symbol: String, interval: String, start_balance: f64) -> Self {
        let now = chrono::Utc::now().timestamp();
        Self {
            id,
            name,
            symbol,
            interval,
            start_balance: start_balance.max(100.0),
            commission: 0.04,
            slippage: 0.0,
            leverage: 50.0,
            replay_enabled: true,
            cursor_time: None,
            created_at: now,
            updated_at: now,
            notes: String::new(),
        }
    }

    pub fn paper_settings(&self) -> PaperSettings {
        PaperSettings {
            balance: self.start_balance,
            commission: self.commission,
            slippage: self.slippage,
            leverage: self.leverage.clamp(1.0, 500.0),
            enforce_margin: false,
        }
    }
}

pub fn default_sessions() -> Vec<BacktestSession> {
    let now = chrono::Utc::now().timestamp();
    vec![
        BacktestSession {
            id: "btc-swing".into(),
            name: "BTC/USDT Swing Replay".into(),
            symbol: "BTCUSDT".into(),
            interval: "1h".into(),
            start_balance: 25_000.0,
            commission: 0.04,
            slippage: 0.0,
            leverage: 50.0,
            replay_enabled: true,
            cursor_time: None,
            created_at: now - 3600,
            updated_at: now,
            notes: "Trend continuation & pullback practice".into(),
        },
        BacktestSession {
            id: "eurusd-london".into(),
            name: "EUR/USD London Breakout".into(),
            symbol: "EURUSD=X".into(),
            interval: "15m".into(),
            start_balance: 100_000.0,
            commission: 0.01,
            slippage: 0.0,
            leverage: 100.0,
            replay_enabled: true,
            cursor_time: None,
            created_at: now - 7200,
            updated_at: now - 100,
            notes: "Asian range sweep & NY continuation".into(),
        },
        BacktestSession {
            id: "gold-ny".into(),
            name: "Gold (GC=F) NY Session".into(),
            symbol: "GC=F".into(),
            interval: "1h".into(),
            start_balance: 50_000.0,
            commission: 0.02,
            slippage: 0.0,
            leverage: 50.0,
            replay_enabled: true,
            cursor_time: None,
            created_at: now - 10800,
            updated_at: now - 200,
            notes: "Liquidity sweep & EMA pullback".into(),
        },
    ]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndicatorConfig {
    pub ema_fast_on: bool,
    pub ema_fast: usize,
    pub ema_mid_on: bool,
    pub ema_mid: usize,
    pub ema_slow_on: bool,
    pub ema_slow: usize,
    pub sma_on: bool,
    pub sma_period: usize,
    pub bb_on: bool,
    pub bb_period: usize,
    pub bb_mult: f64,
    pub vwap_on: bool,
    pub rsi_on: bool,
    pub rsi_period: usize,
    pub macd_on: bool,
    pub volume_on: bool,
}

impl Default for IndicatorConfig {
    fn default() -> Self {
        Self {
            ema_fast_on: true,
            ema_fast: 20,
            ema_mid_on: true,
            ema_mid: 50,
            ema_slow_on: false,
            ema_slow: 200,
            sma_on: false,
            sma_period: 20,
            bb_on: false,
            bb_period: 20,
            bb_mult: 2.0,
            vwap_on: false,
            rsi_on: true,
            rsi_period: 14,
            macd_on: false,
            volume_on: true,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DrawTool {
    Cursor,
    TrendLine,
    HLine,
    Rect,
    Fib,
    LongPos,
    ShortPos,
}

impl DrawTool {
    pub const ALL: [DrawTool; 7] = [
        DrawTool::Cursor,
        DrawTool::TrendLine,
        DrawTool::HLine,
        DrawTool::Rect,
        DrawTool::Fib,
        DrawTool::LongPos,
        DrawTool::ShortPos,
    ];

    pub fn label(&self) -> &'static str {
        match self {
            DrawTool::Cursor => "Pan",
            DrawTool::TrendLine => "Line",
            DrawTool::HLine => "H-Line",
            DrawTool::Rect => "Box",
            DrawTool::Fib => "Fib",
            DrawTool::LongPos => "Long RR",
            DrawTool::ShortPos => "Short RR",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Anchor {
    pub time: i64,
    pub price: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Drawing {
    pub id: u64,
    pub kind: DrawTool,
    pub a: Anchor,
    pub b: Anchor,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntry {
    pub trade_id: String,
    pub session_id: String,
    pub setup: String,
    pub note: String,
    pub rating: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Prefs {
    pub active_session_id: String,
    pub dark_theme: bool,
    pub default_risk_pct: f64,
    pub replay_speed: f32,
    pub indicators: IndicatorConfig,
}

impl Default for Prefs {
    fn default() -> Self {
        Self {
            active_session_id: "btc-swing".into(),
            dark_theme: true,
            default_risk_pct: 1.0,
            replay_speed: 60.0,
            indicators: IndicatorConfig::default(),
        }
    }
}

// --- Safe file-name sanitization & atomic JSON persistence ---

fn safe_slug(s: &str) -> String {
    s.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect()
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

fn write_json<T: Serialize>(path: &Path, val: &T) {
    if let Some(parent) = path.parent() {
        if std::fs::create_dir_all(parent).is_err() {
            return;
        }
    }
    if let Ok(bytes) = serde_json::to_vec(val) {
        let tmp = path.with_extension("json.tmp");
        if std::fs::write(&tmp, &bytes).is_ok() {
            let _ = std::fs::rename(&tmp, path);
        } else {
            let _ = std::fs::write(path, &bytes);
        }
    }
}

fn read_json<T: for<'de> Deserialize<'de>>(path: &Path) -> Option<T> {
    let bytes = std::fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub fn load_prefs(root: Option<&Path>) -> Prefs {
    root.and_then(|r| read_json(&r.join("storage").join("prefs.json")))
        .unwrap_or_default()
}

pub fn save_prefs(root: Option<&Path>, prefs: &Prefs) {
    if let Some(r) = root {
        write_json(&r.join("storage").join("prefs.json"), prefs);
    }
}

pub fn load_sessions(root: Option<&Path>) -> Vec<BacktestSession> {
    let loaded: Option<Vec<BacktestSession>> =
        root.and_then(|r| read_json(&r.join("storage").join("sessions.json")));
    match loaded {
        Some(list) if !list.is_empty() => list,
        _ => default_sessions(),
    }
}

pub fn save_sessions(root: Option<&Path>, sessions: &[BacktestSession]) {
    if let Some(r) = root {
        write_json(&r.join("storage").join("sessions.json"), &sessions);
    }
}

pub fn load_paper(root: Option<&Path>, session: &BacktestSession) -> PaperAccountState {
    let settings_val = serde_json::to_value(session.paper_settings()).ok();
    let saved_val: Option<serde_json::Value> = root.and_then(|r| {
        read_json(
            &r.join("storage")
                .join(format!("paper_{}.json", safe_slug(&session.id))),
        )
    });
    PaperAccountState::from_saved(settings_val.as_ref(), saved_val.as_ref())
}

pub fn save_paper(root: Option<&Path>, session_id: &str, acct: &PaperAccountState) {
    if let Some(r) = root {
        let val = acct.to_json_value();
        write_json(
            &r.join("storage")
                .join(format!("paper_{}.json", safe_slug(session_id))),
            &val,
        );
    }
}

pub fn delete_paper(root: Option<&Path>, session_id: &str) {
    if let Some(r) = root {
        let p = r
            .join("storage")
            .join(format!("paper_{}.json", safe_slug(session_id)));
        let _ = std::fs::remove_file(p);
    }
}

pub fn load_drawings(root: Option<&Path>, symbol: &str) -> Vec<Drawing> {
    root.and_then(|r| {
        read_json(
            &r.join("storage")
                .join(format!("drawings_{}.json", safe_slug(symbol))),
        )
    })
    .unwrap_or_default()
}

pub fn save_drawings(root: Option<&Path>, symbol: &str, items: &[Drawing]) {
    if let Some(r) = root {
        write_json(
            &r.join("storage")
                .join(format!("drawings_{}.json", safe_slug(symbol))),
            &items,
        );
    }
}

pub fn load_journal(root: Option<&Path>) -> HashMap<String, JournalEntry> {
    root.and_then(|r| read_json(&r.join("storage").join("journal.json")))
        .unwrap_or_default()
}

pub fn save_journal(root: Option<&Path>, map: &HashMap<String, JournalEntry>) {
    if let Some(r) = root {
        write_json(&r.join("storage").join("journal.json"), map);
    }
}

pub fn load_cached_bars(root: Option<&Path>, provider: Provider, symbol: &str, interval: &str) -> Option<Vec<Bar>> {
    let r = root?;
    let p = r.join("cache").join(format!(
        "{}_{}_{}.json",
        provider.as_str(),
        safe_slug(symbol),
        safe_slug(interval)
    ));
    let bars: Vec<Bar> = read_json(&p)?;
    if bars.is_empty() { None } else { Some(bars) }
}

pub fn save_cached_bars(root: Option<&Path>, provider: Provider, symbol: &str, interval: &str, bars: &[Bar]) {
    if let Some(r) = root {
        let p = r.join("cache").join(format!(
            "{}_{}_{}.json",
            provider.as_str(),
            safe_slug(symbol),
            safe_slug(interval)
        ));
        write_json(&p, &bars);
    }
}

pub fn clear_cache(root: Option<&Path>) {
    if let Some(r) = root {
        let _ = std::fs::remove_dir_all(r.join("cache"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_inference_handles_crypto_fx_metals_stocks() {
        assert_eq!(provider_for("BTCUSDT"), Provider::Binance);
        assert_eq!(provider_for("EURUSD=X"), Provider::Yahoo);
        assert_eq!(provider_for("GC=F"), Provider::Yahoo);
        assert_eq!(provider_for("AAPL"), Provider::Yahoo);
        assert_eq!(provider_for("SOLUSDC"), Provider::Binance);
    }

    #[test]
    fn default_sessions_have_unique_ids() {
        let list = default_sessions();
        assert!(list.len() >= 3);
        let mut seen = std::collections::HashSet::new();
        for s in list {
            assert!(seen.insert(s.id));
            assert!(s.start_balance > 0.0);
        }
    }

    #[test]
    fn safe_slug_strips_special_chars() {
        assert_eq!(safe_slug("EURUSD=X"), "EURUSD_X");
        assert_eq!(safe_slug("GC=F"), "GC_F");
        assert_eq!(safe_slug("a/b:c"), "a_b_c");
    }
}
