use crate::heatmap::HeatmapService;
use crate::markets::MarketsService;
use crate::types::{gzip_bytes, now_ms, now_sec, pct_diff, round_dec, ApiError, DAY_SEC, USER_AGENT};
use crate::yahoo::{YahooService, QUOTE_FIELDS};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{Mutex, RwLock};

const SCREENER_SIZE: usize = 3000;
const TECH_SIZE: usize = 1500;
const TECH_TTL_MS: i64 = 6 * 3600 * 1000;

fn sma(values: &[f64], len: usize, end: usize) -> Option<f64> {
    if end < len {
        return None;
    }
    let sum: f64 = values[end - len..end].iter().sum();
    Some(sum / len as f64)
}

pub fn rsi(closes: &[f64], len: usize) -> Option<f64> {
    if closes.len() <= len {
        return None;
    }
    let mut gain = 0.0;
    let mut loss = 0.0;
    for i in 1..=len {
        let d = closes[i] - closes[i - 1];
        if d > 0.0 {
            gain += d;
        } else {
            loss -= d;
        }
    }
    gain /= len as f64;
    loss /= len as f64;
    for i in (len + 1)..closes.len() {
        let d = closes[i] - closes[i - 1];
        gain = (gain * (len - 1) as f64 + d.max(0.0)) / len as f64;
        loss = (loss * (len - 1) as f64 + (-d).max(0.0)) / len as f64;
    }
    if loss == 0.0 {
        return Some(if gain == 0.0 { 50.0 } else { 100.0 });
    }
    Some(100.0 - 100.0 / (1.0 + gain / loss))
}

#[derive(Debug, Clone)]
pub struct TechData {
    pub rsi: Option<f64>,
    pub r1w: Option<f64>,
    pub r1m: Option<f64>,
    pub r3m: Option<f64>,
    pub cross: Option<Value>,
    pub hi20: Option<bool>,
    pub lo20: Option<bool>,
    pub streak: i32,
}

pub fn technicals(closes: &[f64]) -> Option<TechData> {
    let c: Vec<f64> = closes.iter().copied().filter(|x| x.is_finite()).collect();
    let n = c.len();
    if n < 2 {
        return None;
    }
    let last = c[n - 1];
    let ret = |k: usize| {
        if n > k {
            pct_diff(Some(last), Some(c[n - 1 - k]))
        } else {
            None
        }
    };
    let mut cross = None;
    if n >= 201 {
        for k in 0..20 {
            if n.saturating_sub(k + 1) < 200 {
                break;
            }
            let end = n - k;
            let above = sma(&c, 50, end).zip(sma(&c, 200, end)).is_some_and(|(a, b)| a > b);
            let was_above = sma(&c, 50, end - 1).zip(sma(&c, 200, end - 1)).is_some_and(|(a, b)| a > b);
            if above != was_above {
                cross = Some(json!({ "type": if above { "golden" } else { "death" }, "daysAgo": k }));
                break;
            }
        }
    }
    let prior20 = if n > 20 { Some(&c[n - 21..n - 1]) } else { None };
    let mut streak = 0i32;
    for i in (1..n).rev() {
        let diff = c[i] - c[i - 1];
        let d = if diff > 0.0 { 1 } else if diff < 0.0 { -1 } else { 0 };
        if d == 0 || (streak != 0 && streak.signum() != d) {
            break;
        }
        streak += d;
    }
    Some(TechData {
        rsi: rsi(&c, 14).and_then(|v| round_dec(v, 1)),
        r1w: ret(5).and_then(|v| round_dec(v, 2)),
        r1m: ret(21).and_then(|v| round_dec(v, 2)),
        r3m: ret(63).and_then(|v| round_dec(v, 2)),
        cross,
        hi20: prior20.map(|arr| last > arr.iter().copied().fold(f64::NEG_INFINITY, f64::max)),
        lo20: prior20.map(|arr| last < arr.iter().copied().fold(f64::INFINITY, f64::min)),
        streak,
    })
}

pub fn build_row(base: &Value, quote: Option<&Value>, tech: Option<&TechData>, now: i64) -> Value {
    let p_raw = quote
        .and_then(|q| q.get("regularMarketPrice").and_then(|v| v.as_f64()))
        .or_else(|| base.get("p").and_then(|v| v.as_f64()));
    let v_raw = quote
        .and_then(|q| q.get("regularMarketVolume").and_then(|v| v.as_f64()).filter(|&x| x > 0.0))
        .or_else(|| base.get("v").and_then(|v| v.as_f64()).filter(|&x| x > 0.0));
    let av = quote.and_then(|q| {
        q.get("averageDailyVolume10Day")
            .and_then(|v| v.as_f64())
            .filter(|&x| x > 0.0)
            .or_else(|| q.get("averageDailyVolume3Month").and_then(|v| v.as_f64()).filter(|&x| x > 0.0))
    });
    let sma50 = quote.and_then(|q| q.get("fiftyDayAverage").and_then(|v| v.as_f64()));
    let sma200 = quote.and_then(|q| q.get("twoHundredDayAverage").and_then(|v| v.as_f64()));
    let prev = quote.and_then(|q| q.get("regularMarketPreviousClose").and_then(|v| v.as_f64()));
    let open = quote.and_then(|q| q.get("regularMarketOpen").and_then(|v| v.as_f64()));
    let mkt_state = quote.and_then(|q| q.get("marketState").and_then(|v| v.as_str())).unwrap_or("");
    let ext = if mkt_state.starts_with("POST") {
        quote.and_then(|q| q.get("postMarketChangePercent").and_then(|v| v.as_f64()))
    } else if mkt_state.starts_with("PRE") {
        quote.and_then(|q| q.get("preMarketChangePercent").and_then(|v| v.as_f64()))
    } else {
        None
    };

    let hi52 = quote.and_then(|q| q.get("fiftyTwoWeekHigh").and_then(|v| v.as_f64()));
    let lo52 = quote.and_then(|q| q.get("fiftyTwoWeekLow").and_then(|v| v.as_f64()));
    let d50 = pct_diff(p_raw, sma50).and_then(|x| round_dec(x, 2));
    let d200 = pct_diff(p_raw, sma200).and_then(|x| round_dec(x, 2));
    let rv = match (av, v_raw) {
        (Some(a), Some(v)) if a != 0.0 => round_dec(v / a, 2),
        _ => None,
    };
    let gap = pct_diff(open, prev).and_then(|x| round_dec(x, 2));
    let er = quote.and_then(|q| {
        q.get("earningsTimestamp")
            .or_else(|| q.get("earningsTimestampStart"))
            .and_then(|v| v.as_i64())
    });

    let mut sig = Vec::new();
    if let (Some(p), Some(h52)) = (p_raw, hi52) {
        if p >= h52 * 0.998 {
            sig.push("new-high");
        } else if tech.and_then(|t| t.hi20) == Some(true) {
            sig.push("breakout");
        }
    } else if tech.and_then(|t| t.hi20) == Some(true) {
        sig.push("breakout");
    }
    if let (Some(p), Some(l52)) = (p_raw, lo52) {
        if p <= l52 * 1.002 {
            sig.push("new-low");
        } else if tech.and_then(|t| t.lo20) == Some(true) {
            sig.push("breakdown");
        }
    } else if tech.and_then(|t| t.lo20) == Some(true) {
        sig.push("breakdown");
    }
    if rv.is_some_and(|x| x >= 2.0) {
        sig.push("unusual-volume");
    }
    if gap.is_some_and(|x| x >= 3.0) {
        sig.push("gap-up");
    }
    if gap.is_some_and(|x| x <= -3.0) {
        sig.push("gap-down");
    }
    if d50.is_some_and(|x| x > 0.0) && sma50.zip(sma200).is_some_and(|(a, b)| a > b) {
        sig.push("uptrend");
    }
    if d50.is_some_and(|x| x < 0.0) && sma50.zip(sma200).is_some_and(|(a, b)| a < b) {
        sig.push("downtrend");
    }
    if let Some(t) = tech {
        if t.rsi.is_some_and(|r| r < 30.0) {
            sig.push("oversold");
        }
        if t.rsi.is_some_and(|r| r > 70.0) {
            sig.push("overbought");
        }
        if let Some(ref cr) = t.cross {
            let tp = cr.get("type").and_then(|v| v.as_str()).unwrap_or("");
            let da = cr.get("daysAgo").and_then(|v| v.as_u64()).unwrap_or(99);
            if tp == "golden" && da <= 10 {
                sig.push("golden-cross");
            }
            if tp == "death" && da <= 10 {
                sig.push("death-cross");
            }
        }
    }
    if let Some(e_ts) = er {
        if e_ts >= now - DAY_SEC && e_ts <= now + 7 * DAY_SEC {
            sig.push("earnings");
        }
    }

    let c_val = quote
        .and_then(|q| q.get("regularMarketChangePercent").and_then(|v| v.as_f64()))
        .or_else(|| base.get("c").and_then(|v| v.as_f64()))
        .and_then(|x| round_dec(x, 2));

    json!({
        "s": base.get("s").and_then(|v| v.as_str()).unwrap_or(""),
        "n": quote.and_then(|q| q.get("shortName").and_then(|v| v.as_str())).unwrap_or_else(|| base.get("n").and_then(|v| v.as_str()).unwrap_or("")),
        "sec": base.get("sec").and_then(|v| v.as_str()).unwrap_or(""),
        "ind": base.get("ind").and_then(|v| v.as_str()).unwrap_or(""),
        "p": p_raw.and_then(|x| round_dec(x, 4)),
        "c": c_val,
        "v": v_raw,
        "av": av,
        "rv": rv,
        "m": quote.and_then(|q| q.get("marketCap").and_then(|v| v.as_f64()).filter(|&x| x > 0.0)).or_else(|| base.get("m").and_then(|v| v.as_f64())),
        "gap": gap,
        "ext": ext.and_then(|x| round_dec(x, 2)),
        "d50": d50,
        "d200": d200,
        "h52": pct_diff(p_raw, hi52).and_then(|x| round_dec(x, 2)),
        "y1": quote.and_then(|q| q.get("fiftyTwoWeekChangePercent").and_then(|v| v.as_f64())).and_then(|x| round_dec(x, 2)),
        "pe": quote.and_then(|q| q.get("trailingPE").and_then(|v| v.as_f64())).and_then(|x| round_dec(x, 1)),
        "er": er,
        "rating": quote.and_then(|q| q.get("averageAnalystRating").and_then(|v| v.as_str())),
        "rsi": tech.and_then(|t| t.rsi),
        "r1w": tech.and_then(|t| t.r1w),
        "r1m": tech.and_then(|t| t.r1m),
        "r3m": tech.and_then(|t| t.r3m),
        "cross": tech.and_then(|t| t.cross.clone()),
        "streak": tech.map(|t| t.streak),
        "sig": sig,
    })
}

pub fn insights(rows: &[Value]) -> Value {
    let mut live_count = 0usize;
    let mut up = 0usize;
    let mut down = 0usize;
    let mut with50 = 0usize;
    let mut above50_n = 0usize;
    let mut with200 = 0usize;
    let mut above200_n = 0usize;
    struct SecAgg { n: usize, up: usize, down: usize, sum: f64, cap: f64, cap_sum: f64 }
    let mut by_sector: HashMap<String, SecAgg> = HashMap::new();
    let mut sig_counts: HashMap<&'static str, usize> = HashMap::new();

    for r in rows {
        if let Some(d50) = r.get("d50").and_then(|v| v.as_f64()) {
            with50 += 1;
            if d50 > 0.0 {
                above50_n += 1;
            }
        }
        if let Some(d200) = r.get("d200").and_then(|v| v.as_f64()) {
            with200 += 1;
            if d200 > 0.0 {
                above200_n += 1;
            }
        }
        if let Some(arr) = r.get("sig").and_then(|v| v.as_array()) {
            for tag in arr {
                if let Some(s) = tag.as_str() {
                    let key = match s {
                        "new-high" => Some("new-high"),
                        "new-low" => Some("new-low"),
                        "unusual-volume" => Some("unusual-volume"),
                        "gap-up" => Some("gap-up"),
                        "gap-down" => Some("gap-down"),
                        "earnings" => Some("earnings"),
                        _ => None,
                    };
                    if let Some(k) = key {
                        *sig_counts.entry(k).or_insert(0) += 1;
                    }
                }
            }
        }
        if let Some(c) = r.get("c").and_then(|v| v.as_f64()).filter(|x| x.is_finite()) {
            live_count += 1;
            if c > 0.0 { up += 1; } else if c < 0.0 { down += 1; }
            if let Some(sec) = r.get("sec").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                let g = by_sector.entry(sec.to_string()).or_insert(SecAgg { n: 0, up: 0, down: 0, sum: 0.0, cap: 0.0, cap_sum: 0.0 });
                g.n += 1;
                if c > 0.0 { g.up += 1; } else if c < 0.0 { g.down += 1; }
                g.sum += c;
                if let Some(m) = r.get("m").and_then(|v| v.as_f64()).filter(|&x| x > 0.0) {
                    g.cap += m;
                    g.cap_sum += c * m;
                }
            }
        }
    }

    let mut sectors: Vec<Value> = by_sector
        .into_iter()
        .filter(|(_, g)| g.n >= 5)
        .map(|(sec, g)| {
            let ch = if g.cap > 0.0 { g.cap_sum / g.cap } else { g.sum / g.n as f64 };
            json!({
                "sec": sec,
                "n": g.n,
                "up": g.up,
                "down": g.down,
                "change": round_dec(ch, 2),
            })
        })
        .collect();
    sectors.sort_by(|a, b| {
        b.get("change").and_then(|v| v.as_f64()).unwrap_or(-999.0)
            .total_cmp(&a.get("change").and_then(|v| v.as_f64()).unwrap_or(-999.0))
    });

    json!({
        "total": rows.len(),
        "up": up,
        "down": down,
        "flat": live_count.saturating_sub(up + down),
        "above50": if with50 > 0 { Some(((above50_n as f64 / with50 as f64) * 100.0).round() as usize) } else { None },
        "above200": if with200 > 0 { Some(((above200_n as f64 / with200 as f64) * 100.0).round() as usize) } else { None },
        "newHighs": sig_counts.get("new-high").copied().unwrap_or(0),
        "newLows": sig_counts.get("new-low").copied().unwrap_or(0),
        "unusualVolume": sig_counts.get("unusual-volume").copied().unwrap_or(0),
        "gapsUp": sig_counts.get("gap-up").copied().unwrap_or(0),
        "gapsDown": sig_counts.get("gap-down").copied().unwrap_or(0),
        "earnings": sig_counts.get("earnings").copied().unwrap_or(0),
        "sectors": sectors,
    })
}

pub struct ScreenerService {
    http: reqwest::Client,
    yahoo: Arc<YahooService>,
    markets: Arc<MarketsService>,
    quote_caches: RwLock<HashMap<String, (i64, HashMap<String, Value>, bool)>>,
    screener_cache: RwLock<HashMap<String, (i64, Vec<u8>)>>,
    tech_cache: Arc<RwLock<HashMap<String, (i64, TechData)>>>,
    tech_jobs: Arc<Mutex<HashSet<String>>>,
}

impl ScreenerService {
    pub fn new(http: reqwest::Client, yahoo: Arc<YahooService>, markets: Arc<MarketsService>) -> Arc<Self> {
        Arc::new(Self {
            http,
            yahoo,
            markets,
            quote_caches: RwLock::new(HashMap::new()),
            screener_cache: RwLock::new(HashMap::new()),
            tech_cache: Arc::new(RwLock::new(HashMap::new())),
            tech_jobs: Arc::new(Mutex::new(HashSet::new())),
        })
    }

    pub async fn find_recent_quote(&self, yahoo_sym: &str) -> Option<Value> {
        let now = now_ms();
        for (t, map, _) in self.quote_caches.read().await.values() {
            if now - *t < 120_000 {
                if let Some(q) = map.get(yahoo_sym) {
                    return Some(q.clone());
                }
            }
        }
        None
    }

    async fn screener_quotes(&self, market: &str, symbols: &[String]) -> (HashMap<String, Value>, bool) {
        if let Some((t, map, ok)) = self.quote_caches.read().await.get(market).cloned() {
            if now_ms() - t < 60_000 {
                return (map, ok);
            }
        }
        let mut map = HashMap::new();
        for chunk in symbols.chunks(200) {
            if let Ok(rows) = self.yahoo.yahoo_quote_batch(chunk, QUOTE_FIELDS).await {
                for q in rows {
                    if let Some(s) = q.get("symbol").and_then(|v| v.as_str()) {
                        map.insert(s.to_string(), q);
                    }
                }
            }
        }
        if map.is_empty() {
            if let Some((_, prev_map, ok)) = self.quote_caches.read().await.get(market).cloned() {
                if !prev_map.is_empty() {
                    return (prev_map, ok);
                }
            }
        }
        let ok = !map.is_empty();
        self.quote_caches.write().await.insert(market.to_string(), (now_ms(), map.clone(), ok));
        (map, ok)
    }

    fn spawn_technicals(&self, market: &str, symbols: Vec<String>) {
        let jobs = self.tech_jobs.clone();
        let cache = self.tech_cache.clone();
        let http = self.http.clone();
        let mkt = market.to_string();
        tokio::spawn(async move {
            {
                let mut g = jobs.lock().await;
                if g.contains(&mkt) {
                    return;
                }
                g.insert(mkt.clone());
            }
            let now = now_ms();
            let stale: Vec<String> = {
                let r = cache.read().await;
                symbols
                    .into_iter()
                    .filter(|s| r.get(s).is_none_or(|(t, _)| now - *t > TECH_TTL_MS))
                    .collect()
            };
            for chunk in stale.chunks(20) {
                for host in ["query1.finance.yahoo.com", "query2.finance.yahoo.com"] {
                    let url = format!(
                        "https://{host}/v7/finance/spark?symbols={}&range=1y&interval=1d",
                        urlencoding::encode(&chunk.join(","))
                    );
                    let Ok(resp) = http.get(&url).header("User-Agent", USER_AGENT).timeout(Duration::from_secs(15)).send().await else {
                        continue;
                    };
                    if !resp.status().is_success() {
                        continue;
                    }
                    let Ok(j) = resp.json::<Value>().await else { continue; };
                    if let Some(res) = j.get("spark").and_then(|s| s.get("result")).and_then(|r| r.as_array()) {
                        let mut w = cache.write().await;
                        for x in res {
                            let sym = x.get("symbol").and_then(|v| v.as_str()).unwrap_or("");
                            let closes: Vec<f64> = x
                                .get("response")
                                .and_then(|a| a.get(0))
                                .and_then(|r| r.get("indicators"))
                                .and_then(|i| i.get("quote"))
                                .and_then(|q| q.get(0))
                                .and_then(|c| c.get("close"))
                                .and_then(|v| v.as_array())
                                .map(|arr| arr.iter().filter_map(|v| v.as_f64()).collect())
                                .unwrap_or_default();
                            if let Some(td) = technicals(&closes) {
                                w.insert(sym.to_string(), (now_ms(), td));
                            }
                        }
                        break;
                    }
                }
            }
            jobs.lock().await.remove(&mkt);
        });
    }

    pub async fn screener(&self, heatmap: &Arc<HeatmapService>, market: &str) -> Result<Vec<u8>, ApiError> {
        if let Some((t, body)) = self.screener_cache.read().await.get(market).cloned() {
            if now_ms() - t < 30_000 {
                return Ok(body);
            }
        }
        let (top, money_cur, money_cap_cur, money_fx): (Vec<Value>, Option<String>, Option<String>, Option<f64>) = if market == "us" {
            let u = self.markets.load_universe("us-stocks").await?;
            let mut filtered: Vec<Value> = u
                .rows
                .iter()
                .filter(|r| {
                    r.get("m").and_then(|v| v.as_f64()).unwrap_or(0.0) > 0.0
                        && r.get("p").and_then(|v| v.as_f64()).unwrap_or(0.0) > 0.0
                })
                .cloned()
                .collect();
            filtered.sort_by(|a, b| {
                b["m"].as_f64().unwrap_or(0.0).total_cmp(&a["m"].as_f64().unwrap_or(0.0))
            });
            filtered.truncate(SCREENER_SIZE);
            (filtered, None, None, None)
        } else {
            let list = heatmap.market_stocks(market).await?;
            let fx_rates = self.markets.fx_rates().await;
            let fx = fx_rates.get(&list.cap_cur).copied();
            (list.rows, Some(list.cur), Some(list.cap_cur), fx)
        };

        let symbols: Vec<String> = top
            .iter()
            .filter_map(|r| r.get("s").and_then(|v| v.as_str()).map(|s| s.to_string()))
            .collect();
        let tech_total = TECH_SIZE.min(symbols.len());
        self.spawn_technicals(market, symbols[..tech_total].to_vec());
        let (q_map, q_ok) = self.screener_quotes(market, &symbols).await;
        let now = now_sec();
        let t_cache = self.tech_cache.read().await;
        let mut tech_done = 0usize;
        let rows: Vec<Value> = top
            .iter()
            .map(|b| {
                let s = b.get("s").and_then(|v| v.as_str()).unwrap_or("");
                let td = t_cache.get(s).map(|(_, d)| d);
                if td.is_some() {
                    tech_done += 1;
                }
                let mut row = build_row(b, q_map.get(s), td, now);
                if market != "us" {
                    if let Some(bn) = b.get("n").and_then(|v| v.as_str()).filter(|x| !x.is_empty()) {
                        row.as_object_mut().unwrap().insert("n".into(), Value::String(bn.to_string()));
                    }
                }
                row
            })
            .collect();
        drop(t_cache);
        let info = insights(&rows);
        let mut obj = json!({
            "updated": now_ms(),
            "market": market,
            "limited": !q_ok,
            "tech": { "done": tech_done, "total": tech_total },
            "insights": info,
            "rows": rows,
        });
        if let (Some(c), Some(cc)) = (money_cur, money_cap_cur) {
            let m = obj.as_object_mut().unwrap();
            m.insert("cur".into(), json!(c));
            m.insert("capCur".into(), json!(cc));
            m.insert("fx".into(), json!(money_fx));
        }
        let raw = serde_json::to_vec(&obj).unwrap_or_else(|_| b"{}".to_vec());
        let gz = gzip_bytes(&raw).unwrap_or(raw);
        self.screener_cache.write().await.insert(market.to_string(), (now_ms(), gz.clone()));
        Ok(gz)
    }
}
