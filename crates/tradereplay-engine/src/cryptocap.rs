use crate::types::{now_ms, now_sec, ApiError, BOT_UA, DAY_SEC};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Mutex;

const API: &str = "https://api.coinmarketcap.com/data-api/v3";
const START_TS: i64 = 1_367_107_200; // 2013-04-28T00:00:00Z
const ETH_ID: i64 = 1027;
const ETH_FROM: i64 = 1_438_905_600; // 2015-08-07
const USDT_ID: i64 = 825;
const USDT_FROM: i64 = 1_424_822_400; // 2015-02-25
const CHUNK_GLOBAL: i64 = 1500 * DAY_SEC;
const CHUNK_COIN: i64 = 540 * DAY_SEC;
const REFRESH_MS: i64 = 3600 * 1000;
const OVERLAP: i64 = 3 * DAY_SEC;

pub const CRYPTOCAP_IDS: &[&str] = &["TOTAL", "TOTAL2", "TOTAL3", "BTC.D", "ETH.D", "USDT.D"];

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CryptocapData {
    #[serde(default)]
    pub global: BTreeMap<i64, [f64; 2]>,
    #[serde(default)]
    pub eth: BTreeMap<i64, f64>,
    #[serde(default)]
    pub usdt: BTreeMap<i64, f64>,
}

fn day_of_iso(iso: &str) -> Option<i64> {
    let dt = chrono::DateTime::parse_from_rfc3339(iso).ok()?;
    Some(dt.timestamp().div_euclid(DAY_SEC) * DAY_SEC)
}

pub fn cryptocap_series(id: &str, data: &CryptocapData) -> Result<Vec<[f64; 2]>, ApiError> {
    if !CRYPTOCAP_IDS.contains(&id) {
        return Err(ApiError::not_found(format!("Unknown symbol CRYPTOCAP:{id}")));
    }
    let mut out = Vec::new();
    for (&t, &[total, btc_d]) in &data.global {
        let eth = data.eth.get(&t).copied();
        let usdt = data.usdt.get(&t).copied();
        let v = match id {
            "TOTAL" => Some(total),
            "BTC.D" => Some(btc_d),
            "TOTAL2" => Some(total * (1.0 - btc_d / 100.0)),
            "TOTAL3" => {
                if t < ETH_FROM || eth.is_some() {
                    Some(total * (1.0 - btc_d / 100.0) - eth.unwrap_or(0.0))
                } else {
                    None
                }
            }
            "ETH.D" => eth.map(|e| (e / total) * 100.0),
            "USDT.D" => usdt.map(|u| (u / total) * 100.0),
            _ => None,
        };
        if let Some(val) = v.filter(|x| x.is_finite() && *x > 0.0) {
            out.push([t as f64, val]);
        }
    }
    Ok(out)
}

pub struct CryptocapService {
    file: Option<PathBuf>,
    http: reqwest::Client,
    state: Mutex<(i64, Option<CryptocapData>)>,
    updating: Mutex<()>,
}

impl CryptocapService {
    pub fn new(dir: Option<&Path>, http: reqwest::Client) -> Arc<Self> {
        let file = dir.map(|d| d.join("cryptocap.json"));
        let initial = file
            .as_ref()
            .and_then(|p| std::fs::read(p).ok())
            .and_then(|b| serde_json::from_slice::<CryptocapData>(&b).ok());
        Arc::new(Self {
            file,
            http,
            state: Mutex::new((0, initial)),
            updating: Mutex::new(()),
        })
    }

    async fn get_cmc_data(&self, url: &str) -> Result<Value, ApiError> {
        let res = self
            .http
            .get(url)
            .header("User-Agent", BOT_UA)
            .header("Accept", "application/json")
            .timeout(Duration::from_secs(25))
            .send()
            .await
            .map_err(|_| ApiError::bad_gateway("CoinMarketCap is not reachable right now"))?;
        if !res.status().is_success() {
            return Err(ApiError::bad_gateway(format!("CoinMarketCap answered HTTP {}", res.status())));
        }
        let body: Value = res
            .json()
            .await
            .map_err(|_| ApiError::bad_gateway("CoinMarketCap: unexpected answer"))?;
        let code = body
            .get("status")
            .and_then(|s| s.get("error_code"))
            .map(|c| match c {
                Value::String(s) => s.as_str() == "0",
                Value::Number(n) => n.as_i64() == Some(0),
                _ => false,
            })
            .unwrap_or(true);
        if !code {
            let msg = body
                .get("status")
                .and_then(|s| s.get("error_message"))
                .and_then(|v| v.as_str())
                .unwrap_or("unexpected answer");
            return Err(ApiError::bad_gateway(format!("CoinMarketCap: {msg}")));
        }
        body.get("data")
            .cloned()
            .ok_or_else(|| ApiError::bad_gateway("CoinMarketCap: unexpected answer"))
    }

    async fn update(&self) -> Result<CryptocapData, ApiError> {
        let mut d = self
            .state
            .lock()
            .await
            .1
            .clone()
            .unwrap_or_default();
        let end = now_sec() + DAY_SEC;
        let since_global = d
            .global
            .keys()
            .next_back()
            .map(|&last| (last - OVERLAP).max(START_TS))
            .unwrap_or(START_TS);
        let mut a = since_global;
        while a < end {
            let b = (a + CHUNK_GLOBAL).min(end);
            let url = format!("{API}/global-metrics/quotes/historical?format=chart&interval=1d&timeStart={a}&timeEnd={b}");
            let data = self.get_cmc_data(&url).await?;
            let Some(quotes) = data.get("quotes").and_then(|v| v.as_array()) else {
                return Err(ApiError::bad_gateway("CoinMarketCap changed its market data: these symbols are unavailable for now"));
            };
            for q in quotes {
                let total = q.get("quote").and_then(|a| a.get(0)).and_then(|x| x.get("totalMarketCap")).and_then(|v| v.as_f64()).unwrap_or(0.0);
                let btc_d = q.get("btcDominance").and_then(|v| v.as_f64()).unwrap_or(0.0);
                if let (Some(ts), true) = (q.get("timestamp").and_then(|v| v.as_str()).and_then(day_of_iso), total > 0.0 && btc_d > 0.0 && btc_d < 100.0) {
                    d.global.insert(ts, [total, btc_d]);
                }
            }
            a += CHUNK_GLOBAL;
        }

        let fill_coin = |id: i64, first: i64, target: &mut BTreeMap<i64, f64>| {
            let since = target
                .keys()
                .next_back()
                .map(|&last| (last - OVERLAP).max(first))
                .unwrap_or(first);
            (id, since)
        };
        let (eth_id, eth_since) = fill_coin(ETH_ID, ETH_FROM, &mut d.eth);
        let (usdt_id, usdt_since) = fill_coin(USDT_ID, USDT_FROM, &mut d.usdt);
        for (cid, since, is_eth) in [(eth_id, eth_since, true), (usdt_id, usdt_since, false)] {
            let mut cur = since;
            while cur < end {
                let b = (cur + CHUNK_COIN).min(end);
                let url = format!("{API}/cryptocurrency/historical?id={cid}&convertId=2781&timeStart={cur}&timeEnd={b}&interval=1d");
                let data = self.get_cmc_data(&url).await?;
                let Some(quotes) = data.get("quotes").and_then(|v| v.as_array()) else {
                    return Err(ApiError::bad_gateway("CoinMarketCap changed its market data: these symbols are unavailable for now"));
                };
                let target = if is_eth { &mut d.eth } else { &mut d.usdt };
                for q in quotes {
                    let cap = q.get("quote").and_then(|x| x.get("marketCap")).and_then(|v| v.as_f64()).unwrap_or(0.0);
                    if let (Some(ts), true) = (q.get("timeOpen").and_then(|v| v.as_str()).and_then(day_of_iso), cap > 0.0) {
                        target.insert(ts, cap);
                    }
                }
                cur += CHUNK_COIN;
            }
        }
        if d.global.is_empty() {
            return Err(ApiError::bad_gateway("CoinMarketCap sent no market data"));
        }
        if let Some(ref f) = self.file {
            if let Some(parent) = f.parent() {
                let _ = tokio::fs::create_dir_all(parent).await;
            }
            let tmp = f.with_extension("json.tmp");
            if let Ok(bytes) = serde_json::to_vec(&d) {
                if tokio::fs::write(&tmp, bytes).await.is_ok() {
                    let _ = tokio::fs::rename(&tmp, f).await;
                }
            }
        }
        *self.state.lock().await = (now_ms(), Some(d.clone()));
        Ok(d)
    }

    pub async fn series(&self, id: &str) -> Result<Vec<[f64; 2]>, ApiError> {
        let up = id.trim().to_ascii_uppercase();
        if !CRYPTOCAP_IDS.contains(&up.as_str()) {
            return Err(ApiError::new(StatusCode::NOT_FOUND, format!("Unknown symbol CRYPTOCAP:{up}")));
        }
        {
            let guard = self.state.lock().await;
            if let Some(ref data) = guard.1 {
                if now_ms() - guard.0 < REFRESH_MS {
                    return cryptocap_series(&up, data);
                }
            }
        }
        let _u_guard = self.updating.lock().await;
        {
            let guard = self.state.lock().await;
            if let Some(ref data) = guard.1 {
                if now_ms() - guard.0 < REFRESH_MS {
                    return cryptocap_series(&up, data);
                }
            }
        }
        let data = match self.update().await {
            Ok(d) => d,
            Err(e) => {
                let mut guard = self.state.lock().await;
                if let Some(kept) = guard.1.clone() {
                    guard.0 = now_ms();
                    kept
                } else {
                    return Err(e);
                }
            }
        };
        cryptocap_series(&up, &data)
    }
}
