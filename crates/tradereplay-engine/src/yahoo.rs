use crate::clean_bars::{clean_spikes_default, fix_fx_daily_closes, fix_fx_intraday_bars};
use crate::history::HistoryService;
use crate::history_sources::in_us_session;
use crate::history_store::{month_of, SeriesKey};
use crate::instruments::metal_futures;
use crate::timeframes::{
    aggregate_sessions, chart_bucket_utc, offset_at, parse_tf, session_start, yahoo_plan,
};
use crate::types::{now_ms, now_sec, ApiError, Bar, DAY_SEC, USER_AGENT};
use axum::http::StatusCode;
use axum::response::sse::{Event, KeepAlive, Sse};
use base64::Engine;
use futures_util::{SinkExt, Stream, StreamExt};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{broadcast, Mutex, RwLock};

const YAHOO_HOSTS: [&str; 2] = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"];
const YAHOO_STREAM_URL: &str = "wss://streamer.finance.yahoo.com/?version=2";

pub const QUOTE_FIELDS: &str = "shortName,regularMarketPrice,regularMarketChangePercent,regularMarketVolume,regularMarketOpen,regularMarketPreviousClose,averageDailyVolume10Day,averageDailyVolume3Month,marketCap,fiftyDayAverage,twoHundredDayAverage,fiftyTwoWeekHigh,fiftyTwoWeekLow,fiftyTwoWeekChangePercent,trailingPE,earningsTimestamp,earningsTimestampStart,averageAnalystRating,preMarketChangePercent,postMarketChangePercent,marketState";

#[derive(Debug, Clone)]
pub struct YahooSession {
    pub cookie: String,
    pub crumb: String,
    pub t: i64,
}

#[derive(Debug, Clone)]
struct YahooInfo {
    tz: Option<String>,
    off: i64,
    session_open: Option<i64>,
    sym_type: String,
    currency: String,
}

#[derive(Debug, Clone)]
pub struct StreamTick {
    pub s: String,
    pub p: f64,
    pub t: i64,
    pub m: i64,
    pub v: Option<i64>,
}

pub struct YahooService {
    http: reqwest::Client,
    cache: RwLock<HashMap<String, (i64, Value)>>,
    session: Mutex<Option<YahooSession>>,
    info: RwLock<HashMap<String, YahooInfo>>,
    backfilled: Mutex<HashMap<String, i64>>,
    stream_tx: broadcast::Sender<StreamTick>,
    stream_refs: Arc<Mutex<HashMap<String, usize>>>,
    ws_cmd_tx: Mutex<Option<tokio::sync::mpsc::UnboundedSender<Vec<String>>>>,
}

impl YahooService {
    pub fn new(http: reqwest::Client) -> Arc<Self> {
        let (stream_tx, _) = broadcast::channel(512);
        Arc::new(Self {
            http,
            cache: RwLock::new(HashMap::new()),
            session: Mutex::new(None),
            info: RwLock::new(HashMap::new()),
            backfilled: Mutex::new(HashMap::new()),
            stream_tx,
            stream_refs: Arc::new(Mutex::new(HashMap::new())),
            ws_cmd_tx: Mutex::new(None),
        })
    }

    pub async fn yahoo_get(&self, path_and_query: &str, ttl_ms: i64) -> Result<Value, ApiError> {
        let hit = self.cache.read().await.get(path_and_query).cloned();
        if let Some((t, ref data)) = hit {
            if now_ms() - t < ttl_ms {
                return Ok(data.clone());
            }
        }
        let mut last_err = ApiError::bad_gateway("Yahoo request failed");
        for host in YAHOO_HOSTS {
            let url = format!("https://{host}{path_and_query}");
            let r = self
                .http
                .get(&url)
                .header("User-Agent", USER_AGENT)
                .header("Accept", "application/json")
                .timeout(Duration::from_secs(12))
                .send()
                .await;
            match r {
                Ok(resp) => {
                    let status = resp.status().as_u16();
                    let data = resp.json::<Value>().await.ok();
                    if status >= 400 || data.is_none() {
                        let msg = data
                            .as_ref()
                            .and_then(|d| {
                                d.get("chart")
                                    .and_then(|c| c.get("error"))
                                    .or_else(|| d.get("finance").and_then(|f| f.get("error")))
                                    .and_then(|e| e.get("description"))
                                    .and_then(|v| v.as_str())
                            })
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| format!("Yahoo HTTP {status}"));
                        last_err = ApiError::new(
                            if status == 404 { StatusCode::NOT_FOUND } else { StatusCode::BAD_GATEWAY },
                            msg,
                        );
                        if status == 404 {
                            break;
                        }
                        continue;
                    }
                    let val = data.unwrap();
                    let mut w = self.cache.write().await;
                    if w.len() > 400 {
                        w.clear();
                    }
                    w.insert(path_and_query.to_string(), (now_ms(), val.clone()));
                    return Ok(val);
                }
                Err(e) => {
                    last_err = ApiError::bad_gateway(e.to_string());
                }
            }
        }
        if let Some((_, data)) = hit {
            if last_err.status != StatusCode::NOT_FOUND {
                return Ok(data);
            }
        }
        Err(last_err)
    }

    pub async fn get_yahoo_session(&self, force: bool) -> Result<YahooSession, ApiError> {
        let mut guard = self.session.lock().await;
        if !force {
            if let Some(ref s) = *guard {
                if now_ms() - s.t < 6 * 3600 * 1000 {
                    return Ok(s.clone());
                }
            }
        }
        let no_redir = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(10))
            .build()
            .unwrap_or_else(|_| self.http.clone());
        let r = no_redir
            .get("https://fc.yahoo.com")
            .header("User-Agent", USER_AGENT)
            .send()
            .await
            .map_err(|e| ApiError::bad_gateway(format!("Yahoo session error: {e}")))?;
        let cookies: Vec<String> = r
            .headers()
            .get_all("set-cookie")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .filter_map(|s| s.split(';').next())
            .map(|s| s.to_string())
            .collect();
        let cookie = cookies.join("; ");
        if cookie.is_empty() {
            return Err(ApiError::bad_gateway("No Yahoo session"));
        }
        let c = self
            .http
            .get("https://query1.finance.yahoo.com/v1/test/getcrumb")
            .header("User-Agent", USER_AGENT)
            .header("Cookie", &cookie)
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .map_err(|e| ApiError::bad_gateway(format!("Yahoo crumb error: {e}")))?;
        let ok = c.status().is_success();
        let crumb = c.text().await.unwrap_or_default().trim().to_string();
        if !ok || crumb.is_empty() || crumb.len() > 40 || crumb.chars().any(|ch| matches!(ch, '<' | '{') || ch.is_whitespace()) {
            return Err(ApiError::bad_gateway("No Yahoo crumb"));
        }
        let sess = YahooSession {
            cookie,
            crumb,
            t: now_ms(),
        };
        *guard = Some(sess.clone());
        Ok(sess)
    }

    pub async fn yahoo_quote_batch(&self, symbols: &[String], fields: &str) -> Result<Vec<Value>, ApiError> {
        if symbols.is_empty() {
            return Ok(Vec::new());
        }
        for attempt in 0..2 {
            let sess = self.get_yahoo_session(attempt > 0).await?;
            let url = format!(
                "https://query1.finance.yahoo.com/v7/finance/quote?symbols={}&fields={}&crumb={}",
                urlencoding::encode(&symbols.join(",")),
                urlencoding::encode(fields),
                urlencoding::encode(&sess.crumb),
            );
            let r = self
                .http
                .get(&url)
                .header("User-Agent", USER_AGENT)
                .header("Cookie", &sess.cookie)
                .timeout(Duration::from_secs(15))
                .send()
                .await
                .map_err(|e| ApiError::bad_gateway(format!("Yahoo quotes error: {e}")))?;
            let st = r.status().as_u16();
            if (st == 401 || st == 403) && attempt == 0 {
                continue;
            }
            if !r.status().is_success() {
                return Err(ApiError::bad_gateway(format!("Yahoo quotes HTTP {st}")));
            }
            let j: Value = r.json().await.map_err(|e| ApiError::bad_gateway(e.to_string()))?;
            return Ok(j
                .get("quoteResponse")
                .and_then(|q| q.get("result"))
                .and_then(|x| x.as_array())
                .cloned()
                .unwrap_or_default());
        }
        Err(ApiError::bad_gateway("Yahoo quotes failed"))
    }

    pub async fn yahoo_screener_query(&self, query: &Value, offset: usize) -> Result<Vec<Value>, ApiError> {
        for attempt in 0..2 {
            let sess = self.get_yahoo_session(attempt > 0).await?;
            let url = format!(
                "https://query1.finance.yahoo.com/v1/finance/screener?lang=en-US&region=US&formatted=false&crumb={}",
                urlencoding::encode(&sess.crumb)
            );
            let r = self
                .http
                .post(&url)
                .header("User-Agent", USER_AGENT)
                .header("Cookie", &sess.cookie)
                .json(&json!({
                    "size": 250,
                    "offset": offset,
                    "sortField": "intradaymarketcap",
                    "sortType": "DESC",
                    "quoteType": "EQUITY",
                    "query": query,
                    "userId": "",
                    "userIdType": "guid",
                }))
                .timeout(Duration::from_secs(15))
                .send()
                .await
                .map_err(|e| ApiError::bad_gateway(e.to_string()))?;
            let st = r.status().as_u16();
            if (st == 401 || st == 403) && attempt == 0 {
                continue;
            }
            if !r.status().is_success() {
                return Err(ApiError::bad_gateway(format!("Yahoo screener HTTP {st}")));
            }
            let j: Value = r.json().await.map_err(|e| ApiError::bad_gateway(e.to_string()))?;
            return Ok(j
                .get("finance")
                .and_then(|f| f.get("result"))
                .and_then(|r| r.get(0))
                .and_then(|x| x.get("quotes"))
                .and_then(|q| q.as_array())
                .cloned()
                .unwrap_or_default());
        }
        Err(ApiError::bad_gateway("Yahoo screener failed"))
    }

    pub async fn quotes(&self, symbols: &[String]) -> Value {
        let mut out = Vec::new();
        for chunk in symbols.chunks(20) {
            let q = format!(
                "/v7/finance/spark?symbols={}&range=1d&interval=1d",
                urlencoding::encode(&chunk.join(","))
            );
            let Ok(j) = self.yahoo_get(&q, 15_000).await else { continue; };
            let Some(results) = j.get("spark").and_then(|s| s.get("result")).and_then(|r| r.as_array()) else {
                continue;
            };
            for r in results {
                let sym = r.get("symbol").and_then(|v| v.as_str()).unwrap_or("");
                let m = r.get("response").and_then(|a| a.get(0)).and_then(|x| x.get("meta"));
                let Some(meta) = m else { continue; };
                let Some(price) = meta.get("regularMarketPrice").and_then(|v| v.as_f64()).filter(|p| p.is_finite()) else {
                    continue;
                };
                let prev = meta
                    .get("chartPreviousClose")
                    .or_else(|| meta.get("previousClose"))
                    .and_then(|v| v.as_f64())
                    .filter(|p| p.is_finite());
                let change = prev.filter(|&p| p != 0.0).map(|p| ((price - p) / p) * 100.0);
                let precision = meta.get("priceHint").and_then(|v| v.as_i64()).unwrap_or(2);
                let name = meta
                    .get("shortName")
                    .or_else(|| meta.get("longName"))
                    .and_then(|v| v.as_str())
                    .unwrap_or(sym);
                let exchange = meta
                    .get("fullExchangeName")
                    .or_else(|| meta.get("exchangeName"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                out.push(json!({
                    "symbol": sym,
                    "name": name,
                    "price": price,
                    "prevClose": prev,
                    "change": change,
                    "precision": precision,
                    "exchange": exchange,
                }));
            }
        }
        Value::Array(out)
    }

    pub async fn screener_preset(&self, id: &str) -> Result<Value, ApiError> {
        if id == "trending" {
            let j = self.yahoo_get("/v1/finance/trending/US?count=25", 120_000).await?;
            let syms: Vec<String> = j
                .get("finance")
                .and_then(|f| f.get("result"))
                .and_then(|r| r.get(0))
                .and_then(|x| x.get("quotes"))
                .and_then(|q| q.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|q| q.get("symbol").and_then(|s| s.as_str()).map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();
            return Ok(self.quotes(&syms).await);
        }
        const VALID: &[&str] = &[
            "day_gainers", "day_losers", "most_actives", "small_cap_gainers",
            "undervalued_growth_stocks", "growth_technology_stocks", "undervalued_large_caps",
            "aggressive_small_caps", "most_shorted_stocks", "top_mutual_funds", "portfolio_anchors",
            "solid_large_growth_funds", "conservative_foreign_funds", "high_yield_bond",
        ];
        if !VALID.contains(&id) {
            return Err(ApiError::bad_request("Unknown screener"));
        }
        let j = self
            .yahoo_get(&format!("/v1/finance/screener/predefined/saved?scrIds={id}&count=50"), 120_000)
            .await?;
        let rows: Vec<Value> = j
            .get("finance")
            .and_then(|f| f.get("result"))
            .and_then(|r| r.get(0))
            .and_then(|x| x.get("quotes"))
            .and_then(|q| q.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|q| {
                        let sym = q.get("symbol").and_then(|s| s.as_str())?;
                        let price = q.get("regularMarketPrice").and_then(|v| v.as_f64()).filter(|x| x.is_finite())?;
                        Some(json!({
                            "symbol": sym,
                            "name": q.get("shortName").or_else(|| q.get("longName")).and_then(|v| v.as_str()).unwrap_or(sym),
                            "price": price,
                            "change": q.get("regularMarketChangePercent").and_then(|v| v.as_f64()),
                            "precision": q.get("priceHint").and_then(|v| v.as_i64()).unwrap_or(2),
                            "exchange": q.get("fullExchangeName").and_then(|v| v.as_str()).unwrap_or(""),
                        }))
                    })
                    .collect()
            })
            .unwrap_or_default();
        Ok(Value::Array(rows))
    }

    pub async fn search(&self, q: &str) -> Result<Value, ApiError> {
        let j = self
            .yahoo_get(
                &format!(
                    "/v1/finance/search?q={}&quotesCount=25&newsCount=0&listsCount=0&enableFuzzyQuery=false",
                    urlencoding::encode(q)
                ),
                300_000,
            )
            .await?;
        let rows: Vec<Value> = j
            .get("quotes")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter(|x| x.get("symbol").and_then(|s| s.as_str()).is_some_and(|s| !s.is_empty()))
                    .filter(|x| x.get("quoteType").and_then(|s| s.as_str()) != Some("OPTION"))
                    .map(|x| {
                        let sym = x["symbol"].as_str().unwrap();
                        json!({
                            "symbol": sym,
                            "name": x.get("shortname").or_else(|| x.get("longname")).and_then(|v| v.as_str()).unwrap_or(sym),
                            "exchange": x.get("exchDisp").or_else(|| x.get("exchange")).and_then(|v| v.as_str()).unwrap_or(""),
                            "type": x.get("typeDisp").or_else(|| x.get("quoteType")).and_then(|v| v.as_str()).unwrap_or(""),
                            "quoteType": x.get("quoteType").and_then(|v| v.as_str()).unwrap_or(""),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let mut extra = metal_futures(q);
        let extra_syms: HashSet<String> = extra
            .iter()
            .filter_map(|e| e.get("symbol").and_then(|s| s.as_str()).map(|s| s.to_string()))
            .collect();
        for r in rows {
            if let Some(s) = r.get("symbol").and_then(|v| v.as_str()) {
                if !extra_syms.contains(s) {
                    extra.push(r);
                }
            }
        }
        Ok(Value::Array(extra))
    }

    fn normalize_chart(&self, json: &Value, interval: &str, spacing: i64, daily: bool, prepost: bool, aggregate: Option<i64>) -> Result<(Value, Vec<Bar>, Option<String>, i64, Option<i64>, String, String), ApiError> {
        let Some(res) = json.get("chart").and_then(|c| c.get("result")).and_then(|r| r.get(0)) else {
            let msg = json
                .get("chart")
                .and_then(|c| c.get("error"))
                .and_then(|e| e.get("description"))
                .and_then(|v| v.as_str())
                .unwrap_or("No data");
            return Err(ApiError::not_found(msg));
        };
        let m = res.get("meta").and_then(|v| v.as_object());
        let ts = res.get("timestamp").and_then(|v| v.as_array());
        let q = res
            .get("indicators")
            .and_then(|i| i.get("quote"))
            .and_then(|a| a.get(0));
        let off = m.and_then(|o| o.get("gmtoffset")).and_then(|v| v.as_i64()).unwrap_or(0);
        let tz = m
            .and_then(|o| o.get("exchangeTimezoneName"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let inst_type = m.and_then(|o| o.get("instrumentType")).and_then(|v| v.as_str()).unwrap_or("").to_string();
        let currency = m.and_then(|o| o.get("currency")).and_then(|v| v.as_str()).unwrap_or("").to_string();

        let mut raw_bars: Vec<Bar> = Vec::new();
        if let (Some(timestamps), Some(quote)) = (ts, q) {
            let opens = quote.get("open").and_then(|v| v.as_array());
            let highs = quote.get("high").and_then(|v| v.as_array());
            let lows = quote.get("low").and_then(|v| v.as_array());
            let closes = quote.get("close").and_then(|v| v.as_array());
            let vols = quote.get("volume").and_then(|v| v.as_array());
            for (i, t_val) in timestamps.iter().enumerate() {
                let Some(ut) = t_val.as_i64() else { continue; };
                let (Some(o), Some(h), Some(l), Some(c)) = (
                    opens.and_then(|a| a.get(i)).and_then(|v| v.as_f64()),
                    highs.and_then(|a| a.get(i)).and_then(|v| v.as_f64()),
                    lows.and_then(|a| a.get(i)).and_then(|v| v.as_f64()),
                    closes.and_then(|a| a.get(i)).and_then(|v| v.as_f64()),
                ) else {
                    continue;
                };
                if !(o.is_finite() && h.is_finite() && l.is_finite() && c.is_finite()) {
                    continue;
                }
                let mut t = ut + offset_at(tz.as_deref(), ut, off);
                if daily {
                    t = t.div_euclid(DAY_SEC) * DAY_SEC;
                }
                let v = vols.and_then(|a| a.get(i)).and_then(|v| v.as_f64()).unwrap_or(0.0);
                raw_bars.push(Bar {
                    time: t,
                    utc_time: Some(ut),
                    open: o,
                    high: h,
                    low: l,
                    close: c,
                    volume: v,
                });
            }
        }
        raw_bars.sort_by_key(|b| b.time);

        let mut merged: Vec<Bar> = Vec::new();
        for b in raw_bars {
            if let Some(prev) = merged.last_mut().filter(|p| b.time - p.time < spacing) {
                prev.high = prev.high.max(b.high);
                prev.low = prev.low.min(b.low);
                prev.close = b.close;
                prev.volume = prev.volume.max(b.volume);
            } else {
                merged.push(b);
            }
        }
        let mut bars = if !daily {
            let mut filtered = Vec::with_capacity(merged.len());
            for i in 0..merged.len() {
                let b = &merged[i];
                let prev_vol = filtered.last().map(|p: &Bar| p.volume).unwrap_or(0.0);
                let next_day = merged.get(i + 1).map(|n| n.time.div_euclid(DAY_SEC));
                let is_close_print = b.volume == 0.0
                    && b.open == b.close
                    && b.high == b.low
                    && prev_vol > 0.0
                    && next_day != Some(b.time.div_euclid(DAY_SEC));
                if is_close_print {
                    if let Some(prev) = filtered.last_mut() {
                        prev.close = b.close;
                        prev.high = prev.high.max(b.close);
                        prev.low = prev.low.min(b.close);
                    }
                } else {
                    filtered.push(b.clone());
                }
            }
            let mut cleaned = clean_spikes_default(&filtered);
            if inst_type == "CURRENCY" {
                let step = interval_num_sec(interval);
                fix_fx_intraday_bars(&mut cleaned, if step > 0 { step * 3 } else { i64::MAX });
            }
            cleaned
        } else {
            if interval == "1d" && inst_type == "CURRENCY" {
                fix_fx_daily_closes(&mut merged);
            }
            merged
        };

        let (starts, sess_open) = if daily {
            (Vec::new(), None)
        } else {
            session_opens(m, off, prepost)
        };
        let base = bars.clone();
        if let Some(agg_size) = aggregate {
            bars = aggregate_sessions(
                &bars,
                agg_size,
                if starts.is_empty() {
                    None
                } else {
                    Some(|t: i64| session_start(t, None, Some(&starts)))
                },
                false,
                Some(|t: i64, src: &Bar| {
                    chart_bucket_utc(tz.as_deref(), off, t, src.time, src.utc_time.unwrap_or(src.time))
                }),
            );
        }
        let meta = json!({
            "symbol": m.and_then(|o| o.get("symbol")).and_then(|v| v.as_str()).unwrap_or(""),
            "name": m.and_then(|o| o.get("longName").or_else(|| o.get("shortName"))).and_then(|v| v.as_str()).unwrap_or(""),
            "currency": currency,
            "exchange": m.and_then(|o| o.get("fullExchangeName").or_else(|| o.get("exchangeName"))).and_then(|v| v.as_str()).unwrap_or(""),
            "type": inst_type,
            "precision": m.and_then(|o| o.get("priceHint")).and_then(|v| v.as_i64()).unwrap_or(2),
            "price": m.and_then(|o| o.get("regularMarketPrice")).and_then(|v| v.as_f64()),
            "tzOffset": off,
            "sessionOpen": sess_open,
        });
        let out = json!({ "meta": meta, "bars": bars });
        Ok((out, base, tz, off, sess_open, inst_type, currency))
    }

    pub async fn chart(
        self: &Arc<Self>,
        history: Option<&Arc<HistoryService>>,
        symbol: &str,
        tf_str: &str,
        live: bool,
        prepost: bool,
    ) -> Result<Value, ApiError> {
        let tf = parse_tf(tf_str).ok_or_else(|| ApiError::bad_request(format!("Unsupported timeframe {tf_str}")))?;
        let cfg = yahoo_plan(&tf).ok_or_else(|| ApiError::bad_request(format!("Unsupported timeframe {tf_str}")))?;
        let include_pp = prepost && !cfg.daily;
        let from_minutes = !cfg.daily && cfg.interval != "1m";
        let is_opt = is_option_symbol(symbol);
        if from_minutes && is_opt {
            let one_range = if live { "1d" } else { "7d" };
            let minute = self
                .yahoo_get(
                    &format!("/v8/finance/chart/{}?interval=1m&range={one_range}&includePrePost=false", urlencoding::encode(symbol)),
                    if live { 8000 } else { 60_000 },
                )
                .await?;
            let size = cfg.aggregate.unwrap_or(cfg.spacing);
            let (val, _, _, _, _, _, _) = self.normalize_chart(&minute, "1m", 60, false, false, if size > 60 { Some(size) } else { None })?;
            return Ok(val);
        }

        let mut qs = format!(
            "interval={}&includePrePost={}",
            cfg.interval,
            if include_pp { "true" } else { "false" }
        );
        if live {
            qs.push_str(&format!("&range={}", cfg.live));
        } else if cfg.full {
            let p2 = (now_sec() / 60) * 60;
            qs.push_str(&format!("&period1=0&period2={p2}"));
        } else if let Some(ref rg) = cfg.range {
            qs.push_str(&format!("&range={rg}"));
        }
        let j = self
            .yahoo_get(&format!("/v8/finance/chart/{}?{qs}", urlencoding::encode(symbol)), if live { 8000 } else { 60_000 })
            .await?;
        let (mut out, base, tz, off, sess_open, sym_type, currency) =
            self.normalize_chart(&j, &cfg.interval, cfg.spacing, cfg.daily, include_pp, cfg.aggregate)?;

        self.info.write().await.insert(
            symbol.to_string(),
            YahooInfo { tz: tz.clone(), off, session_open: sess_open, sym_type: sym_type.clone(), currency: currency.clone() },
        );

        if let Some(h) = history {
            if !cfg.daily && !base.is_empty() {
                let cutoff = now_sec() - cfg.spacing;
                let interval = format!("{}{}", cfg.interval, if include_pp { "+ext" } else { "" });
                let key = SeriesKey { provider: "yahoo".to_string(), symbol: symbol.to_string(), interval };
                let mut by_month: HashMap<String, Vec<Bar>> = HashMap::new();
                for b in &base {
                    let utc = b.utc_time.unwrap_or_else(|| b.time - off);
                    if utc <= cutoff || !live {
                        let mut stored = b.clone();
                        stored.time = utc;
                        stored.utc_time = None;
                        by_month.entry(month_of(utc)).or_default().push(stored);
                    }
                }
                let h_clone = h.clone();
                tokio::spawn(async move {
                    for (ym, bars) in by_month {
                        h_clone.store.write_month(&key, &ym, &bars, false).await;
                    }
                });
            }
        }

        if from_minutes && out.get("bars").and_then(|b| b.as_array()).is_none_or(|a| a.is_empty()) && sym_type == "OPTION" {
            let one_range = if live { "1d" } else { "7d" };
            if let Ok(minute) = self
                .yahoo_get(
                    &format!("/v8/finance/chart/{}?interval=1m&range={one_range}&includePrePost=false", urlencoding::encode(symbol)),
                    if live { 8000 } else { 60_000 },
                )
                .await
            {
                let size = cfg.aggregate.unwrap_or(cfg.spacing);
                if let Ok((opt_val, _, _, _, _, _, _)) = self.normalize_chart(&minute, "1m", 60, false, false, if size > 60 { Some(size) } else { None }) {
                    if let Some(bars) = opt_val.get("bars").cloned() {
                        out.as_object_mut().unwrap().insert("bars".into(), bars);
                    }
                }
            }
        }
        Ok(out)
    }

    pub async fn backfill_1m(self: &Arc<Self>, history: &Arc<HistoryService>, symbol: &str, prepost: bool) {
        let id = format!("{symbol}|{prepost}");
        {
            let mut b = self.backfilled.lock().await;
            if b.get(&id).is_some_and(|&t| now_ms() - t < 6 * 3600 * 1000) {
                return;
            }
            b.insert(id, now_ms());
        }
        let now = (now_sec() / 60) * 60;
        let mut start = now - 29 * DAY_SEC;
        let key = SeriesKey {
            provider: "yahoo".to_string(),
            symbol: symbol.to_string(),
            interval: format!("1m{}", if prepost { "+ext" } else { "" }),
        };
        while start < now - 7 * DAY_SEC + 60 {
            let p2 = (start + 7 * DAY_SEC).min(now);
            let url = format!(
                "/v8/finance/chart/{}?interval=1m&includePrePost={}&period1={start}&period2={p2}",
                urlencoding::encode(symbol),
                if prepost { "true" } else { "false" }
            );
            if let Ok(j) = self.yahoo_get(&url, 3_600_000).await {
                if let Ok((_, base, _, off, _, _, _)) = self.normalize_chart(&j, "1m", 60, false, prepost, None) {
                    let mut by_month: HashMap<String, Vec<Bar>> = HashMap::new();
                    for mut b in base {
                        let utc = b.utc_time.unwrap_or(b.time - off);
                        b.time = utc;
                        b.utc_time = None;
                        by_month.entry(month_of(utc)).or_default().push(b);
                    }
                    for (ym, bars) in by_month {
                        history.store.write_month(&key, &ym, &bars, false).await;
                    }
                }
            }
            start += 7 * DAY_SEC;
        }
    }

    pub async fn older(
        self: &Arc<Self>,
        history: &Arc<HistoryService>,
        symbol: &str,
        tf_str: &str,
        prepost: bool,
        before: i64,
        count: usize,
        from: Option<i64>,
        forward: bool,
    ) -> Value {
        let Some(tf) = parse_tf(tf_str) else { return json!({ "bars": [], "done": true, "ask": null }); };
        let Some(cfg) = yahoo_plan(&tf) else { return json!({ "bars": [], "done": true, "ask": null }); };
        if cfg.daily {
            return json!({ "bars": [], "done": true, "ask": null });
        }
        if !self.info.read().await.contains_key(symbol) {
            let _ = self.chart(Some(history), symbol, tf_str, true, prepost).await;
        }
        let Some(info) = self.info.read().await.get(symbol).cloned() else {
            return json!({ "bars": [], "done": true, "ask": null });
        };
        let to_utc = |c: i64| c - offset_at(info.tz.as_deref(), c - info.off, info.off);
        let to_chart = |b: Bar| Bar {
            utc_time: Some(b.time),
            time: b.time + offset_at(info.tz.as_deref(), b.time, info.off),
            ..b
        };

        let settings = history.get_settings().await;
        let alp_sym = if settings.alpaca.is_some()
            && info.currency == "USD"
            && (info.sym_type.contains("EQUITY") || info.sym_type.contains("ETF"))
        {
            crate::history_sources::alpaca_symbol(symbol)
        } else {
            None
        };

        let before_utc = to_utc(before);
        let from_utc = from.map(to_utc);
        let mut alp_err: Option<(String, Option<String>)> = None;
        let mut used_alpaca = false;

        let (mut bars, r_done, r_more, ask, err_pair) = if let Some(asym) = alp_sym.clone() {
            let akey = SeriesKey { provider: "alpaca".into(), symbol: asym, interval: "1m".into() };
            let need = ((count as f64) * (tf.sec as f64 / 60.0) * if prepost { 1.3 } else { 2.6 }).ceil() as usize;
            let res = if forward {
                history.window(&akey, from_utc.unwrap_or(0), need, false).await
            } else {
                history.older(&akey, before_utc, need, from_utc, false).await
            };
            if res.error_code.as_deref() == Some("alpaca-auth") {
                alp_err = res.error.map(|e| (e, res.error_code));
                (Vec::new(), false, false, None, None)
            } else {
                used_alpaca = true;
                let mins: Vec<Bar> = res
                    .bars
                    .into_iter()
                    .filter(|b| in_us_session(b.time, prepost))
                    .map(to_chart)
                    .collect();
                let open = if prepost { 4 * 3600 } else { 34_200 };
                let out = if tf.sec > 60 {
                    aggregate_sessions(
                        &mins,
                        tf.sec,
                        Some(|x: i64| session_start(x, Some(open), None)),
                        true,
                        Some(|t: i64, src: &Bar| {
                            chart_bucket_utc(info.tz.as_deref(), info.off, t, src.time, src.utc_time.unwrap_or(src.time))
                        }),
                    )
                } else {
                    mins
                };
                (out, res.done, res.more, res.ask, res.error.map(|e| (e, res.error_code)))
            }
        } else {
            (Vec::new(), false, false, None, None)
        };

        let (r_done, r_more, ask, err_pair) = if used_alpaca {
            (r_done, r_more, ask, err_pair)
        } else {
            let ykey = SeriesKey {
                provider: "yahoo".into(),
                symbol: symbol.into(),
                interval: format!("{}{}", cfg.interval, if prepost { "+ext" } else { "" }),
            };
            let mult = cfg.aggregate.map(|a| (a / cfg.spacing).max(1) as usize).unwrap_or(1);
            let res = if forward {
                history.window(&ykey, from_utc.unwrap_or(0), count * mult, false).await
            } else {
                history.older(&ykey, before_utc, count * mult, from_utc, false).await
            };
            let base: Vec<Bar> = res.bars.into_iter().map(to_chart).collect();
            bars = if let Some(agg) = cfg.aggregate {
                aggregate_sessions(
                    &base,
                    agg,
                    info.session_open.map(|op| move |x: i64| session_start(x, Some(op), None)),
                    true,
                    Some(|t: i64, src: &Bar| {
                        chart_bucket_utc(info.tz.as_deref(), info.off, t, src.time, src.utc_time.unwrap_or(src.time))
                    }),
                )
            } else {
                base
            };
            (res.done, res.more, res.ask, alp_err.or_else(|| res.error.map(|e| (e, res.error_code))))
        };

        let is_us_eq = info.currency == "USD"
            && (info.sym_type.contains("EQUITY") || info.sym_type.contains("ETF"))
            && crate::history_sources::alpaca_symbol(symbol).is_some();
        let hint = if !used_alpaca && settings.alpaca.is_none() && is_us_eq {
            Some("alpaca")
        } else {
            None
        };
        let source = if used_alpaca { "alpaca" } else { "yahoo" };

        if forward {
            let f_ct = from.unwrap_or(0);
            bars.retain(|b| b.time >= f_ct);
            if bars.len() > count {
                bars.truncate(count);
            }
            if r_more && tf.sec > 60 && bars.len() > 1 {
                bars.pop();
            }
            let mut obj = json!({ "bars": bars, "more": r_more, "ask": ask, "source": source, "hint": hint });
            if let Some((e, code)) = err_pair {
                obj.as_object_mut().unwrap().insert("error".into(), json!(e));
                obj.as_object_mut().unwrap().insert("errorCode".into(), json!(code));
            }
            return obj;
        }
        bars.retain(|b| b.time < before);
        if from.is_none() && bars.len() > count {
            bars = bars[bars.len() - count..].to_vec();
        }
        let mut obj = json!({ "bars": bars, "done": r_done, "ask": ask, "source": source, "hint": hint });
        if let Some((e, code)) = err_pair {
            obj.as_object_mut().unwrap().insert("error".into(), json!(e));
            obj.as_object_mut().unwrap().insert("errorCode".into(), json!(code));
        }
        obj
    }

    pub async fn get_info_fields(&self, symbol: &str) -> Option<(String, String)> {
        self.info.read().await.get(symbol).map(|i| (i.sym_type.clone(), i.currency.clone()))
    }

    pub async fn stream_sse(self: &Arc<Self>, symbols: Vec<String>) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
        let sym_set: HashSet<String> = symbols.into_iter().take(100).collect();
        self.ensure_ws_connected(&sym_set).await;
        let rx = self.stream_tx.subscribe();
        let refs = self.stream_refs.clone();
        let cmd_guard = self.ws_cmd_tx.lock().await.clone();
        let tracked = sym_set.clone();

        struct DropGuard {
            tracked: HashSet<String>,
            refs: Arc<Mutex<HashMap<String, usize>>>,
            cmd_tx: Option<tokio::sync::mpsc::UnboundedSender<Vec<String>>>,
        }
        impl Drop for DropGuard {
            fn drop(&mut self) {
                let tracked = std::mem::take(&mut self.tracked);
                let refs = self.refs.clone();
                let cmd_tx = self.cmd_tx.clone();
                tokio::spawn(async move {
                    let mut map = refs.lock().await;
                    let mut gone = Vec::new();
                    for s in tracked {
                        if let Some(n) = map.get_mut(&s) {
                            if *n <= 1 {
                                map.remove(&s);
                                gone.push(s);
                            } else {
                                *n -= 1;
                            }
                        }
                    }
                    if !gone.is_empty() {
                        if let Some(tx) = cmd_tx {
                            let _ = tx.send(gone.into_iter().map(|s| format!("-{s}")).collect());
                        }
                    }
                });
            }
        }
        let guard = DropGuard { tracked, refs, cmd_tx: cmd_guard };
        let sym_filter = sym_set;
        let s = futures_util::stream::unfold((rx, guard, sym_filter), |(mut rx, guard, sym_filter)| async move {
            loop {
                match rx.recv().await {
                    Ok(tick) => {
                        if sym_filter.contains(&tick.s) {
                            let mut obj = json!({ "s": tick.s, "p": tick.p, "t": tick.t, "m": tick.m });
                            if let Some(v) = tick.v {
                                obj.as_object_mut().unwrap().insert("v".into(), json!(v));
                            }
                            let ev = Event::default().data(obj.to_string());
                            return Some((Ok::<Event, Infallible>(ev), (rx, guard, sym_filter)));
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => return None,
                }
            }
        });
        Sse::new(s).keep_alive(KeepAlive::new().interval(Duration::from_secs(20)).text("ping"))
    }

    async fn ensure_ws_connected(self: &Arc<Self>, symbols: &HashSet<String>) {
        let mut fresh = Vec::new();
        {
            let mut map = self.stream_refs.lock().await;
            for s in symbols {
                let n = map.entry(s.clone()).or_insert(0);
                if *n == 0 {
                    fresh.push(s.clone());
                }
                *n += 1;
            }
        }
        let mut cmd_guard = self.ws_cmd_tx.lock().await;
        if let Some(ref tx) = *cmd_guard {
            if !fresh.is_empty() {
                let _ = tx.send(fresh);
            }
            return;
        }
        let (cmd_tx, mut cmd_rx) = tokio::sync::mpsc::unbounded_channel::<Vec<String>>();
        *cmd_guard = Some(cmd_tx);
        drop(cmd_guard);

        let refs = self.stream_refs.clone();
        let stream_tx = self.stream_tx.clone();
        tokio::spawn(async move {
            let mut retry = 0u32;
            loop {
                let has_refs = !refs.lock().await.is_empty();
                if !has_refs {
                    tokio::time::sleep(Duration::from_secs(2)).await;
                    if refs.lock().await.is_empty() {
                        break;
                    }
                }
                match tokio_tungstenite::connect_async(YAHOO_STREAM_URL).await {
                    Ok((ws_stream, _)) => {
                        retry = 0;
                        let (mut write, mut read) = ws_stream.split();
                        let initial: Vec<String> = refs.lock().await.keys().cloned().collect();
                        if !initial.is_empty() {
                            let msg = json!({ "subscribe": initial }).to_string();
                            let _ = write.send(tokio_tungstenite::tungstenite::Message::Text(msg.into())).await;
                        }
                        loop {
                            tokio::select! {
                                Some(cmds) = cmd_rx.recv() => {
                                    let mut sub = Vec::new();
                                    let mut unsub = Vec::new();
                                    for c in cmds {
                                        if let Some(u) = c.strip_prefix('-') {
                                            unsub.push(u.to_string());
                                        } else {
                                            sub.push(c);
                                        }
                                    }
                                    if !sub.is_empty() {
                                        let m = json!({ "subscribe": sub }).to_string();
                                        let _ = write.send(tokio_tungstenite::tungstenite::Message::Text(m.into())).await;
                                    }
                                    if !unsub.is_empty() {
                                        let m = json!({ "unsubscribe": unsub }).to_string();
                                        let _ = write.send(tokio_tungstenite::tungstenite::Message::Text(m.into())).await;
                                    }
                                }
                                next_msg = read.next() => {
                                    match next_msg {
                                        Some(Ok(msg)) => {
                                            if let Ok(txt) = msg.into_text() {
                                                if let Ok(j) = serde_json::from_str::<Value>(&txt) {
                                                    if let Some(b64) = j.get("message").and_then(|v| v.as_str()) {
                                                        if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b64) {
                                                            if let Some(tick) = decode_pricing(&bytes) {
                                                                let _ = stream_tx.send(tick);
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                        _ => break,
                                    }
                                }
                            }
                        }
                    }
                    Err(_) => {
                        retry = (retry + 1).min(5);
                        tokio::time::sleep(Duration::from_secs(1u64 << retry)).await;
                    }
                }
            }
        });
    }
}

fn is_option_symbol(s: &str) -> bool {
    let bytes = s.as_bytes();
    let Some(pos) = bytes.iter().position(|b| b.is_ascii_digit()) else { return false; };
    if pos == 0 || pos > 6 || !bytes[..pos].iter().all(|b| b.is_ascii_uppercase() || *b == b'.') {
        return false;
    }
    let rem = &bytes[pos..];
    rem.len() == 15
        && rem[..6].iter().all(|b| b.is_ascii_digit())
        && (rem[6] == b'C' || rem[6] == b'P')
        && rem[7..].iter().all(|b| b.is_ascii_digit())
}

fn interval_num_sec(iv: &str) -> i64 {
    let num: i64 = iv.trim_end_matches(|c: char| c.is_ascii_alphabetic()).parse().unwrap_or(0);
    let mul = match iv.chars().last() {
        Some('m') => 60,
        Some('h') => 3600,
        _ => 0,
    };
    num * mul
}

fn session_opens(meta: Option<&serde_json::Map<String, Value>>, off: i64, prepost: bool) -> (Vec<i64>, Option<i64>) {
    let Some(m) = meta else { return (Vec::new(), None); };
    let option = m.get("instrumentType").and_then(|v| v.as_str()) == Some("OPTION");
    let at = |p: &Value| -> Option<i64> {
        let s = p.get("start").and_then(|v| v.as_i64())?;
        if let Some(e) = p.get("end").and_then(|v| v.as_i64()) {
            if e <= s {
                return None;
            }
        }
        if !option {
            return Some(s + off);
        }
        let g = p.get("gmtoffset").and_then(|v| v.as_i64()).unwrap_or(off);
        Some((s + g).div_euclid(DAY_SEC) * DAY_SEC + 34_200 - g + off)
    };
    let mut by_day: BTreeMap<i64, i64> = BTreeMap::new();
    let mut collect_periods = |v: &Value| {
        if let Some(arr) = v.as_array() {
            for item in arr {
                if item.is_array() {
                    for sub in item.as_array().unwrap() {
                        if let Some(s) = at(sub) {
                            let d = s.div_euclid(DAY_SEC);
                            by_day.entry(d).and_modify(|e| { if *e > s { *e = s; } }).or_insert(s);
                        }
                    }
                } else if let Some(s) = at(item) {
                    let d = s.div_euclid(DAY_SEC);
                    by_day.entry(d).and_modify(|e| { if *e > s { *e = s; } }).or_insert(s);
                }
            }
        }
    };
    if let Some(tp) = m.get("tradingPeriods") {
        if tp.is_array() {
            collect_periods(tp);
        } else if let Some(obj) = tp.as_object() {
            if prepost && !option {
                if let Some(pre) = obj.get("pre") {
                    collect_periods(pre);
                }
            }
            if let Some(reg) = obj.get("regular") {
                collect_periods(reg);
            }
        }
    }
    let cur = m.get("currentTradingPeriod");
    let today = if prepost && !option {
        cur.and_then(|c| c.get("pre")).and_then(at)
    } else {
        None
    }
    .or_else(|| cur.and_then(|c| c.get("regular")).and_then(at));
    let starts: Vec<i64> = by_day.into_values().collect();
    let open = today.map(|t| t.rem_euclid(DAY_SEC));
    (starts, open)
}

pub fn decode_pricing(buf: &[u8]) -> Option<StreamTick> {
    let mut i = 0usize;
    let read_varint = |idx: &mut usize| -> Option<u64> {
        let mut r = 0u64;
        let mut shift = 0u32;
        while *idx < buf.len() {
            let b = buf[*idx];
            *idx += 1;
            r |= ((b & 0x7f) as u64) << shift;
            if b & 0x80 == 0 || shift >= 56 {
                return Some(r);
            }
            shift += 7;
        }
        None
    };
    let zigzag = |v: u64| -> i64 { ((v >> 1) as i64) ^ -((v & 1) as i64) };

    let mut sym: Option<String> = None;
    let mut price: Option<f64> = None;
    let mut t_ms: Option<i64> = None;
    let mut m_val: i64 = 0;
    let mut vol: Option<i64> = None;

    while i < buf.len() {
        let key = read_varint(&mut i)?;
        let field = key >> 3;
        let wire = key & 7;
        match wire {
            0 => {
                let v = read_varint(&mut i)?;
                match field {
                    3 => t_ms = Some(zigzag(v)),
                    7 => m_val = v as i64,
                    9 => vol = Some(zigzag(v)),
                    _ => {}
                }
            }
            1 => {
                if i + 8 > buf.len() {
                    break;
                }
                i += 8;
            }
            2 => {
                let len = read_varint(&mut i)? as usize;
                if i + len > buf.len() {
                    break;
                }
                if field == 1 {
                    sym = Some(String::from_utf8_lossy(&buf[i..i + len]).into_owned());
                }
                i += len;
            }
            5 => {
                if i + 4 > buf.len() {
                    break;
                }
                let f = f32::from_le_bytes(buf[i..i + 4].try_into().unwrap()) as f64;
                if field == 2 && f.is_finite() {
                    let s = format!("{f:.6e}");
                    price = s.parse::<f64>().ok().or(Some(f));
                }
                i += 4;
            }
            _ => break,
        }
    }

    Some(StreamTick {
        s: sym?,
        p: price?,
        t: t_ms.unwrap_or_else(now_ms),
        m: m_val,
        v: vol,
    })
}
