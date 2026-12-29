use crate::history::HistoryService;
use crate::history_sources::OandaKeys;
use crate::history_store::{month_of, SeriesKey};
use crate::instruments::{oanda_symbol_meta, to_oanda_instrument, OandaCatalogStore};
use crate::timeframes::{aggregate_utc, base_plan, parse_tf, Timeframe};
use crate::types::{now_ms, now_sec, ApiError, Bar, BOT_UA, DAY_SEC};
use axum::http::StatusCode;
use axum::response::sse::{Event, KeepAlive, Sse};
use chrono::{Datelike, TimeZone, Utc};
use futures_util::stream::Stream;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, RwLock};

const DAY_REF_TTL_MS: i64 = 10 * 60 * 1000;
const INST_TTL_MS: i64 = 60 * 60 * 1000;

fn oanda_base_url(env: &str, kind: &str) -> &'static str {
    match (env, kind) {
        ("live", "stream") => "https://stream-fxtrade.oanda.com",
        ("live", _) => "https://api-fxtrade.oanda.com",
        (_, "stream") => "https://stream-fxpractice.oanda.com",
        _ => "https://api-fxpractice.oanda.com",
    }
}

pub fn oanda_gran_sec(gran: &str) -> i64 {
    match gran {
        "S5" => 5,
        "S10" => 10,
        "S15" => 15,
        "S30" => 30,
        "M1" => 60,
        "M2" => 120,
        "M4" => 240,
        "M5" => 300,
        "M10" => 600,
        "M15" => 900,
        "M30" => 1800,
        "H1" => 3600,
        "H2" => 7200,
        "H3" => 10800,
        "H4" => 14400,
        "H6" => 21600,
        "H8" => 28800,
        "H12" => 43200,
        "D" => 86400,
        "W" => 604800,
        "M" => 2_629_800,
        _ => 60,
    }
}

pub fn parse_oanda_time(raw: &Value) -> Option<i64> {
    if let Some(n) = raw.as_f64().filter(|x| x.is_finite()) {
        return Some(n.floor() as i64);
    }
    let s = raw.as_str()?.trim();
    if let Ok(n) = s.parse::<f64>() {
        if n.is_finite() {
            return Some(n.floor() as i64);
        }
    }
    chrono::DateTime::parse_from_rfc3339(s)
        .ok()
        .map(|d| d.timestamp())
}

pub fn normalize_oanda_bar_time(utc_sec: i64, unit: &str) -> i64 {
    if unit == "D" {
        return (utc_sec + 5 * 3600).div_euclid(DAY_SEC) * DAY_SEC;
    }
    if unit == "W" {
        let day = (utc_sec + 5 * 3600).div_euclid(DAY_SEC);
        let wd = (day + 3).rem_euclid(7);
        return (day - wd) * DAY_SEC;
    }
    if unit == "M" {
        if let Some(dt) = Utc.timestamp_opt(utc_sec + 4 * DAY_SEC, 0).single() {
            if let Some(first) = Utc.with_ymd_and_hms(dt.year(), dt.month(), 1, 0, 0, 0).single() {
                return first.timestamp();
            }
        }
    }
    utc_sec
}

pub fn parse_oanda_candles(json: &Value, include_incomplete: bool, unit: &str) -> Vec<(Bar, i64)> {
    let mut by_time: BTreeMap<i64, (Bar, i64)> = BTreeMap::new();
    let Some(arr) = json.get("candles").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    for c in arr {
        if !include_incomplete && c.get("complete").and_then(|v| v.as_bool()) == Some(false) {
            continue;
        }
        let Some(price) = c.get("mid").or_else(|| c.get("bid")).or_else(|| c.get("ask")) else {
            continue;
        };
        let Some(raw_time) = c.get("time").and_then(parse_oanda_time) else {
            continue;
        };
        let f = |k: &str| {
            price
                .get(k)
                .and_then(|v| v.as_str().and_then(|s| s.parse::<f64>().ok()).or_else(|| v.as_f64()))
                .unwrap_or(f64::NAN)
        };
        let (o, h, l, cl) = (f("o"), f("h"), f("l"), f("c"));
        if !cl.is_finite() {
            continue;
        }
        let vol = c.get("volume").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let time = normalize_oanda_bar_time(raw_time, unit);
        by_time.insert(
            time,
            (
                Bar { time, utc_time: None, open: o, high: h, low: l, close: cl, volume: vol },
                raw_time,
            ),
        );
    }
    by_time.into_values().collect()
}

pub async fn oanda_get_json(
    http: &reqwest::Client,
    token: &str,
    env: &str,
    path: &str,
    params: &[(&str, String)],
) -> Result<Value, ApiError> {
    let clean = token.trim();
    if clean.is_empty() {
        return Err(ApiError::with_code(
            StatusCode::UNAUTHORIZED,
            "NEEDS_KEY",
            "No OANDA API token configured",
        ));
    }
    let qs = if params.is_empty() {
        String::new()
    } else {
        let joined: Vec<String> = params
            .iter()
            .map(|(k, v)| format!("{}={}", urlencoding::encode(k), urlencoding::encode(v)))
            .collect();
        format!("?{}", joined.join("&"))
    };
    let url = format!("{}{path}{qs}", oanda_base_url(env, "rest"));
    let r = http
        .get(&url)
        .header("Authorization", format!("Bearer {clean}"))
        .header("Accept-Datetime-Format", "UNIX")
        .header("Accept", "application/json")
        .header("User-Agent", BOT_UA)
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|e| ApiError::bad_gateway(format!("OANDA HTTP error: {e}")))?;
    let status = r.status().as_u16();
    let json = r.json::<Value>().await.ok();
    if status >= 400 || json.is_none() {
        let msg = json
            .as_ref()
            .and_then(|j| j.get("errorMessage").and_then(|v| v.as_str()))
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("OANDA HTTP {status}"));
        if status == 401 || status == 403 {
            return Err(ApiError::with_code(
                StatusCode::from_u16(status).unwrap(),
                "oanda-auth",
                msg,
            ));
        }
        return Err(ApiError::new(
            StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY),
            msg,
        ));
    }
    Ok(json.unwrap())
}

pub async fn test_oanda_token(http: &reqwest::Client, token: &str, env: &str) -> Result<(String, String), String> {
    let clean = token.trim();
    if clean.is_empty() {
        return Err("missing".to_string());
    }
    let order: &[&str] = match env {
        "live" => &["live"],
        "practice" => &["practice"],
        _ => &["practice", "live"],
    };
    let mut last_err = "auth".to_string();
    for cand in order {
        match oanda_get_json(http, clean, cand, "/v3/accounts", &[]).await {
            Ok(j) => {
                if let Some(id) = j
                    .get("accounts")
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.first())
                    .and_then(|x| x.get("id"))
                    .and_then(|s| s.as_str())
                {
                    return Ok(((*cand).to_string(), id.to_string()));
                }
            }
            Err(e) => {
                if e.code.as_deref() != Some("oanda-auth") {
                    return Err(e.message);
                }
                last_err = "auth".to_string();
            }
        }
    }
    Err(last_err)
}

#[allow(clippy::too_many_arguments)]
pub async fn fetch_oanda_candles(
    http: &reqwest::Client,
    creds: &OandaKeys,
    instrument: &str,
    granularity: &str,
    unit: &str,
    from: Option<i64>,
    to: Option<i64>,
    count: usize,
    include_incomplete: bool,
) -> Result<Vec<Bar>, ApiError> {
    let daily = matches!(unit, "D" | "W" | "M");
    let mut base_params = vec![
        ("price", "M".to_string()),
        ("granularity", granularity.to_string()),
    ];
    if granularity.starts_with('H') || daily {
        base_params.push(("dailyAlignment", "17".to_string()));
        base_params.push(("alignmentTimezone", "America/New_York".to_string()));
    }
    if granularity == "W" {
        base_params.push(("weeklyAlignment", "Sunday".to_string()));
    }
    let path = format!("/v3/instruments/{}/candles", urlencoding::encode(instrument));

    if let (Some(f_sec), Some(t_sec)) = (from, to) {
        let mut by_time: BTreeMap<i64, Bar> = BTreeMap::new();
        let mut cursor = (f_sec - if daily { 5 * 3600 } else { 0 }).max(0);
        for _ in 0..24 {
            let mut params = base_params.clone();
            params.push(("from", cursor.to_string()));
            params.push(("count", "5000".to_string()));
            let j = oanda_get_json(http, &creds.token, &creds.env, &path, &params).await?;
            let rows = parse_oanda_candles(&j, include_incomplete, unit);
            if rows.is_empty() {
                break;
            }
            for (b, _) in &rows {
                if b.time >= f_sec && b.time < t_sec {
                    by_time.insert(b.time, b.clone());
                }
            }
            let last_raw = rows.last().unwrap().1;
            let last_norm = rows.last().unwrap().0.time;
            if last_norm >= t_sec || rows.len() < 4900 {
                break;
            }
            let next_cursor = last_raw + oanda_gran_sec(granularity);
            if next_cursor <= cursor {
                break;
            }
            cursor = next_cursor;
        }
        return Ok(by_time.into_values().collect());
    }

    let clamped = count.clamp(1, 5000);
    let mut params = base_params;
    params.push(("count", clamped.to_string()));
    if let Some(f_sec) = from {
        params.push(("from", (f_sec - if daily { 5 * 3600 } else { 0 }).max(0).to_string()));
    } else if let Some(t_sec) = to {
        params.push(("to", t_sec.max(1).to_string()));
    }
    let j = oanda_get_json(http, &creds.token, &creds.env, &path, &params).await?;
    Ok(parse_oanda_candles(&j, include_incomplete, unit)
        .into_iter()
        .map(|(b, _)| b)
        .collect())
}

pub struct OandaService {
    pub catalog: OandaCatalogStore,
    inst_cache: RwLock<Option<(i64, String, Option<String>, Value)>>,
    day_ref: RwLock<HashMap<String, (i64, Option<f64>, Option<f64>)>>,
    http: reqwest::Client,
}

impl OandaService {
    pub fn new(http: reqwest::Client) -> Self {
        Self {
            catalog: OandaCatalogStore::default(),
            inst_cache: RwLock::new(None),
            day_ref: RwLock::new(HashMap::new()),
            http,
        }
    }

    pub async fn clear_caches(&self) {
        *self.inst_cache.write().await = None;
        self.day_ref.write().await.clear();
    }

    pub fn oanda_key(symbol: &str, tf: &str, creds: Option<&OandaKeys>) -> Option<SeriesKey> {
        let _ = creds?;
        let (src, raw) = symbol.split_once(':')?;
        if src != "OANDA" {
            return None;
        }
        let instrument = to_oanda_instrument(raw);
        let parsed = parse_tf(tf)?;
        let plan = base_plan(&parsed, "oanda")?;
        if !instrument.is_empty() && plan.base.sec < 3600 {
            Some(SeriesKey {
                provider: "oanda".to_string(),
                symbol: instrument,
                interval: plan.base.id,
            })
        } else {
            None
        }
    }

    async fn ensure_account(&self, creds: &OandaKeys) -> Result<(String, String), ApiError> {
        if let Some(ref acct) = creds.account_id {
            return Ok((creds.env.clone(), acct.clone()));
        }
        test_oanda_token(&self.http, &creds.token, &creds.env)
            .await
            .map_err(|_| ApiError::with_code(StatusCode::UNAUTHORIZED, "NEEDS_KEY", "OANDA rejected API token"))
    }

    async fn day_reference(&self, creds: &OandaKeys, instrument: &str) -> (Option<f64>, Option<f64>) {
        if let Some((t, open, prev_close)) = self.day_ref.read().await.get(instrument).copied() {
            if now_ms() - t < DAY_REF_TTL_MS {
                return (open, prev_close);
            }
        }
        let res = match fetch_oanda_candles(&self.http, creds, instrument, "D", "D", None, None, 2, true).await {
            Ok(bars) => {
                let last = bars.last().map(|b| b.open);
                let prev = if bars.len() > 1 {
                    Some(bars[bars.len() - 2].close)
                } else {
                    last
                };
                (last, prev)
            }
            Err(_) => (None, None),
        };
        let mut w = self.day_ref.write().await;
        if w.len() > 500 {
            w.clear();
        }
        w.insert(instrument.to_string(), (now_ms(), res.0, res.1));
        res
    }

    pub async fn instruments(&self, creds: Option<&OandaKeys>) -> Value {
        let Some(c) = creds else {
            return json!({ "configured": false, "instruments": self.catalog.all() });
        };
        if let Some((t, ref env, ref acct_id, ref rows)) = *self.inst_cache.read().await {
            if acct_id.as_deref() == c.account_id.as_deref()
                && env == &c.env
                && now_ms() - t < INST_TTL_MS
            {
                return json!({ "configured": true, "instruments": rows });
            }
        }
        if let Ok((env, acct)) = self.ensure_account(c).await {
            if let Ok(j) = oanda_get_json(&self.http, &c.token, &env, &format!("/v3/accounts/{}/instruments", urlencoding::encode(&acct)), &[]).await {
                let list = j.get("instruments").and_then(|v| v.as_array()).cloned().unwrap_or_default();
                let merged = serde_json::to_value(self.catalog.merge(&list)).unwrap_or_else(|_| json!([]));
                *self.inst_cache.write().await = Some((now_ms(), env, Some(acct), merged.clone()));
                return json!({ "configured": true, "instruments": merged });
            }
        }
        json!({ "configured": true, "instruments": self.catalog.all() })
    }

    fn aggregate_if_needed(raw_bars: Vec<Bar>, tf: &Timeframe, is_agg: bool) -> Vec<Bar> {
        if !is_agg {
            return raw_bars;
        }
        aggregate_utc(&raw_bars, tf)
    }

    pub async fn chart(
        &self,
        history: Option<&Arc<HistoryService>>,
        creds: &OandaKeys,
        symbol: &str,
        tf_str: &str,
        live: bool,
    ) -> Result<Value, ApiError> {
        let tf = parse_tf(tf_str).ok_or_else(|| ApiError::bad_request("symbol and valid tf required"))?;
        if symbol.is_empty() {
            return Err(ApiError::bad_request("symbol and valid tf required"));
        }
        let instrument = to_oanda_instrument(symbol);
        let plan = base_plan(&tf, "oanda").ok_or_else(|| ApiError::bad_request("Unsupported OANDA tf"))?;
        let fetch_count = if live {
            ((plan.factor.max(1) * 4) as usize).clamp(5, 200)
        } else {
            ((plan.factor.max(1) * 500) as usize).clamp(500, 5000)
        };
        let raw = fetch_oanda_candles(
            &self.http,
            creds,
            &instrument,
            &plan.native,
            plan.base.unit.as_str(),
            None,
            None,
            fetch_count,
            true,
        )
        .await?;
        if !live && plan.base.sec < 3600 {
            if let Some(h) = history {
                let key = SeriesKey {
                    provider: "oanda".to_string(),
                    symbol: instrument.clone(),
                    interval: plan.base.id.clone(),
                };
                let cutoff = now_sec() - plan.base.sec;
                let mut by_month: HashMap<String, Vec<Bar>> = HashMap::new();
                for b in &raw {
                    if b.time <= cutoff {
                        by_month.entry(month_of(b.time)).or_default().push(b.clone());
                    }
                }
                for (ym, m_bars) in by_month {
                    h.store.write_month(&key, &ym, &m_bars, false).await;
                }
            }
        }
        let more = raw.len() >= fetch_count.saturating_sub(2);
        let bars = Self::aggregate_if_needed(raw, &tf, plan.agg_sec.is_some() || plan.agg_unit.is_some());
        let meta = oanda_symbol_meta(&instrument);
        Ok(json!({
            "bars": bars,
            "more": more,
            "instrument": instrument,
            "meta": {
                "name": meta.name,
                "exchange": "OANDA",
                "type": meta.kind,
                "precision": meta.precision,
                "tzOffset": 0,
            }
        }))
    }

    pub async fn older(
        &self,
        history: Option<&Arc<HistoryService>>,
        creds: &OandaKeys,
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
        let instrument = to_oanda_instrument(symbol);
        let plan = base_plan(&tf, "oanda").ok_or_else(|| ApiError::bad_request("Unsupported OANDA tf"))?;
        let is_agg = plan.agg_sec.is_some() || plan.agg_unit.is_some();

        if plan.base.sec < 3600 && !plan.base.daily {
            if let Some(h) = history {
                let disk_key = SeriesKey {
                    provider: "oanda".to_string(),
                    symbol: instrument.clone(),
                    interval: plan.base.id.clone(),
                };
                let target_t = if forward { from.unwrap() } else { (before.unwrap() - 1).max(0) };
                let target_ym = month_of(target_t);
                let idx = h.store.index(&disk_key).await;
                if idx.months.get(&target_ym).is_some_and(|m| m.complete) {
                    let hist_count = (count * plan.factor.max(1) as usize).min(50_000);
                    let r = if forward {
                        h.window(&disk_key, from.unwrap(), hist_count, false).await
                    } else {
                        h.older(&disk_key, before.unwrap(), hist_count, from, false).await
                    };
                    if !r.bars.is_empty() {
                        let mut bars = Self::aggregate_if_needed(r.bars, &tf, is_agg);
                        if is_agg && r.more && bars.len() > 1 {
                            bars.pop();
                        }
                        return Ok(json!({ "bars": bars, "more": r.more, "ask": r.ask }));
                    }
                }
            }
        }

        let fetch_count = (count * plan.factor.max(1) as usize).clamp(500, 5000);
        let raw = fetch_oanda_candles(
            &self.http,
            creds,
            &instrument,
            &plan.native,
            plan.base.unit.as_str(),
            if forward { from } else { None },
            if forward { None } else { before },
            fetch_count,
            forward,
        )
        .await?;
        let more = raw.len() >= fetch_count.saturating_sub(2);
        let mut bars = Self::aggregate_if_needed(raw, &tf, is_agg);
        if forward && is_agg && more && bars.len() > 1 {
            bars.pop();
        }
        if !forward {
            let bef = before.unwrap();
            bars.retain(|b| b.time < bef);
        }
        Ok(json!({ "bars": bars, "more": more, "ask": null }))
    }

    pub async fn books(&self, creds: &OandaKeys, symbol: &str) -> Result<Value, ApiError> {
        let instrument = to_oanda_instrument(symbol);
        if instrument.is_empty() { return Err(ApiError::bad_request("Unknown OANDA instrument")); }
        let base = format!("/v3/instruments/{}", urlencoding::encode(&instrument));
        let orders = format!("{base}/orderBook");
        let positions = format!("{base}/positionBook");
        let (ob, pb) = tokio::join!(
            oanda_get_json(&self.http, &creds.token, &creds.env, &orders, &[]),
            oanda_get_json(&self.http, &creds.token, &creds.env, &positions, &[]),
        );
        if pb.is_err() && ob.is_err() { return ob; }
        Ok(json!({"instrument": instrument,
                  "orderBook": ob.ok().and_then(|v| v.get("orderBook").cloned()),
                  "positionBook": pb.ok().and_then(|v| v.get("positionBook").cloned())}))
    }

    pub async fn quotes(&self, creds: &OandaKeys, symbols: &[String]) -> Result<Value, ApiError> {
        if symbols.is_empty() {
            return Ok(json!([]));
        }
        let (env, acct) = self.ensure_account(creds).await?;
        let mut insts: Vec<String> = Vec::new();
        let mut seen = HashSet::new();
        for s in symbols.iter().take(50) {
            let inst = to_oanda_instrument(s);
            if !inst.is_empty() && seen.insert(inst.clone()) {
                insts.push(inst);
            }
        }
        let mut rows = Vec::new();
        for chunk in insts.chunks(25) {
            let j = oanda_get_json(
                &self.http,
                &creds.token,
                &env,
                &format!("/v3/accounts/{}/pricing", urlencoding::encode(&acct)),
                &[("instruments", chunk.join(","))],
            )
            .await?;
            for p in j.get("prices").and_then(|v| v.as_array()).cloned().unwrap_or_default() {
                let Some(inst) = p.get("instrument").and_then(|v| v.as_str()) else { continue; };
                let bid = p.get("bids").and_then(|b| b.get(0)).and_then(|x| x.get("price"))
                    .or_else(|| p.get("closeoutBid"))
                    .and_then(|v| v.as_str().and_then(|s| s.parse::<f64>().ok()).or_else(|| v.as_f64()));
                let ask = p.get("asks").and_then(|a| a.get(0)).and_then(|x| x.get("price"))
                    .or_else(|| p.get("closeoutAsk"))
                    .and_then(|v| v.as_str().and_then(|s| s.parse::<f64>().ok()).or_else(|| v.as_f64()));
                let mid = match (bid, ask) {
                    (Some(b), Some(a)) => (b + a) / 2.0,
                    (Some(b), None) => b,
                    (None, Some(a)) => a,
                    _ => continue,
                };
                let (open, prev_close) = self.day_reference(creds, inst).await;
                let ref_px = prev_close.or(open);
                let change = ref_px.filter(|&r| r != 0.0).map(|r| ((mid - r) / r) * 100.0);
                let meta = oanda_symbol_meta(inst);
                rows.push(json!({
                    "symbol": meta.full,
                    "instrument": inst,
                    "price": mid,
                    "bid": bid.unwrap_or(mid),
                    "ask": ask.unwrap_or(mid),
                    "change": change,
                    "precision": meta.precision,
                    "name": meta.name,
                }));
            }
        }
        Ok(Value::Array(rows))
    }

    pub async fn stream_sse(
        &self,
        creds: OandaKeys,
        symbols: Vec<String>,
    ) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, ApiError> {
        let mut instruments = Vec::new();
        let mut seen = HashSet::new();
        for s in symbols.into_iter().take(25) {
            let inst = to_oanda_instrument(&s);
            if !inst.is_empty() && seen.insert(inst.clone()) {
                instruments.push(inst);
            }
        }
        if instruments.is_empty() {
            return Err(ApiError::bad_request("symbols required"));
        }
        let (env, acct) = self.ensure_account(&creds).await?;
        let mut refs = HashMap::new();
        for inst in &instruments {
            refs.insert(inst.clone(), self.day_reference(&creds, inst).await);
        }

        let (tx, rx) = mpsc::channel::<Event>(64);
        let http = self.http.clone();
        let token = creds.token.clone();
        let stream_url = format!(
            "{}/v3/accounts/{}/pricing/stream?instruments={}",
            oanda_base_url(&env, "stream"),
            urlencoding::encode(&acct),
            urlencoding::encode(&instruments.join(",")),
        );

        tokio::spawn(async move {
            use futures_util::StreamExt;
            let _ = tx.send(Event::default().comment("connected")).await;
            let Ok(res) = http
                .get(&stream_url)
                .header("Authorization", format!("Bearer {token}"))
                .header("Accept-Datetime-Format", "UNIX")
                .send()
                .await
            else {
                return;
            };
            if !res.status().is_success() {
                return;
            }
            let mut stream = res.bytes_stream();
            let mut buf = String::new();
            while let Some(chunk) = stream.next().await {
                let Ok(bytes) = chunk else { break; };
                buf.push_str(&String::from_utf8_lossy(&bytes));
                while let Some(nl) = buf.find('\n') {
                    let line = buf[..nl].trim().to_string();
                    buf.drain(..=nl);
                    if line.is_empty() {
                        continue;
                    }
                    let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue; };
                    if msg.get("type").and_then(|v| v.as_str()) != Some("PRICE") {
                        continue;
                    }
                    let bid = msg.get("bids").and_then(|b| b.get(0)).and_then(|x| x.get("price"))
                        .or_else(|| msg.get("closeoutBid"))
                        .and_then(|v| v.as_str().and_then(|s| s.parse::<f64>().ok()).or_else(|| v.as_f64()));
                    let ask = msg.get("asks").and_then(|a| a.get(0)).and_then(|x| x.get("price"))
                        .or_else(|| msg.get("closeoutAsk"))
                        .and_then(|v| v.as_str().and_then(|s| s.parse::<f64>().ok()).or_else(|| v.as_f64()));
                    let Some(mid) = (match (bid, ask) {
                        (Some(b), Some(a)) => Some((b + a) / 2.0),
                        (Some(b), None) => Some(b),
                        (None, Some(a)) => Some(a),
                        _ => None,
                    }) else { continue; };
                    let inst = msg.get("instrument").and_then(|v| v.as_str()).unwrap_or("");
                    let meta = oanda_symbol_meta(inst);
                    let base = refs.get(inst).and_then(|(o, p)| p.or(*o));
                    let change = base.filter(|&b| b != 0.0).map(|b| ((mid - b) / b) * 100.0);
                    let t = msg.get("time").and_then(parse_oanda_time);
                    let payload = json!({ "s": meta.full, "p": mid, "o": base, "c": change, "t": t }).to_string();
                    if tx.send(Event::default().data(payload)).await.is_err() {
                        return;
                    }
                }
            }
        });

        let out_stream = futures_util::stream::unfold(rx, |mut r| async move {
            r.recv().await.map(|ev| (Ok::<Event, Infallible>(ev), r))
        });
        Ok(Sse::new(out_stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(25)).text("ping")))
    }
}
