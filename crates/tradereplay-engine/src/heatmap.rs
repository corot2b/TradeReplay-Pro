use crate::markets::{
    company_key, is_minor_currency, major_currency, market_config, market_skip_matches,
    on_exchanges_query, MarketsService,
};
use crate::screener::{technicals, TechData};
use crate::types::{gzip_bytes, now_ms, round_dec, ApiError, USER_AGENT};
use crate::yahoo::YahooService;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::sync::{Mutex, RwLock};

pub fn heatmap_market_name(market: &str) -> Option<&'static str> {
    Some(match market {
        "crypto" => "Crypto",
        "GB" => "United Kingdom",
        "DE" => "Germany",
        "FR" => "France",
        "NL" => "Netherlands",
        "IT" => "Italy",
        "ES" => "Spain",
        "CH" => "Switzerland",
        "SE" => "Sweden",
        "JP" => "Japan",
        "CN" => "China",
        "HK" => "Hong Kong",
        "KR" => "South Korea",
        "TW" => "Taiwan",
        "IN" => "India",
        "CA" => "Canada",
        "AU" => "Australia",
        "BR" => "Brazil",
        _ => return None,
    })
}

const SECTORS: &[&str] = &[
    "Technology", "Financial Services", "Healthcare", "Consumer Cyclical", "Industrials",
    "Communication Services", "Consumer Defensive", "Energy", "Basic Materials",
    "Real Estate", "Utilities",
];
const BINANCE_REST: &[&str] = &["https://data-api.binance.vision", "https://api.binance.com"];

fn is_haven(c: &str) -> bool {
    matches!(
        c,
        "?" | "Ireland" | "Bermuda" | "Cayman Islands" | "Luxembourg" | "Jersey"
            | "Guernsey" | "Isle of Man" | "British Virgin Islands" | "Bahamas"
            | "Panama" | "Marshall Islands" | "Curacao" | "Cyprus" | "Monaco"
    )
}

fn home_countries(code: &str) -> &'static [&'static str] {
    match code {
        "DE" => &["Germany"],
        "FR" => &["France", "Monaco"],
        "NL" => &["Netherlands"],
        "IT" => &["Italy"],
        "ES" => &["Spain"],
        _ => market_config(code).map(|m| m.home).unwrap_or(&[]),
    }
}

fn turnover(q: &Value) -> f64 {
    let cur = q.get("currency").and_then(|v| v.as_str()).unwrap_or("");
    let raw_p = q.get("regularMarketPrice").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let px = if is_minor_currency(cur) { raw_p / 100.0 } else { raw_p };
    let v = q
        .get("averageDailyVolume3Month")
        .or_else(|| q.get("averageDailyVolume10Day"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let cap = q.get("marketCap").and_then(|v| v.as_f64()).unwrap_or(0.0);
    if cap > 0.0 && px > 0.0 { (v * px) / cap } else { 0.0 }
}

pub fn shape_stocks(
    quotes: &[Value],
    code: &str,
    us: Option<&HashMap<String, HashSet<String>>>,
    sectors: Option<&HashMap<String, String>>,
) -> Vec<Value> {
    let Some(mk) = market_config(code) else { return Vec::new(); };
    let mut best: HashMap<String, (f64, Value)> = HashMap::new();
    for q in quotes {
        let s = q.get("symbol").and_then(|v| v.as_str()).unwrap_or("");
        let n = q
            .get("longName")
            .or_else(|| q.get("shortName"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if s.is_empty() || n.is_empty() || market_skip_matches(mk, s) {
            continue;
        }
        if let Some(qt) = q.get("quoteType").and_then(|v| v.as_str()) {
            if qt != "EQUITY" {
                continue;
            }
        }
        let low_n = n.to_ascii_lowercase();
        if ["fundo", "fund", "fii", "fiagro"].iter().any(|w| low_n.split(|c: char| !c.is_alphanumeric()).any(|tok| tok == *w)) {
            continue;
        }
        if let Some(qc) = q.get("currency").and_then(|v| v.as_str()) {
            if major_currency(qc) != major_currency(mk.cur) {
                continue;
            }
        }
        let m = q.get("marketCap").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let p = q.get("regularMarketPrice").and_then(|v| v.as_f64()).unwrap_or(0.0);
        if !(m > 0.0 && p > 0.0) {
            continue;
        }
        let t = turnover(q);
        let foreign = us.is_some_and(|u_map| {
            let k = company_key(n);
            u_map
                .get(&k)
                .or_else(|| u_map.get(&format!("{k} sponsored")))
                .is_some_and(|set| {
                    let h = home_countries(code);
                    !set.iter().any(|c| h.contains(&c.as_str()) || is_haven(c))
                })
        });
        if t < 4e-5 || (t < 3e-4 && foreign) {
            continue;
        }
        let k = {
            let ck = company_key(n);
            if ck.is_empty() { s.to_string() } else { ck }
        };
        if best.get(&k).is_none_or(|(prev_t, _)| t > *prev_t) {
            best.insert(k, (t, q.clone()));
        }
    }
    let mut rows: Vec<Value> = best
        .into_values()
        .map(|(_, q)| {
            let s = q["symbol"].as_str().unwrap_or("");
            let n = q
                .get("longName")
                .or_else(|| q.get("shortName"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let sec = sectors.and_then(|m| m.get(s)).map(|x| x.as_str()).unwrap_or("Other");
            json!({
                "s": s,
                "n": n,
                "sec": sec,
                "p": round_dec(q["regularMarketPrice"].as_f64().unwrap_or(0.0), 4),
                "c": q.get("regularMarketChangePercent").and_then(|v| v.as_f64()).and_then(|v| round_dec(v, 2)),
                "y1": q.get("fiftyTwoWeekChangePercent").and_then(|v| v.as_f64()).and_then(|v| round_dec(v, 2)),
                "m": q["marketCap"],
            })
        })
        .collect();
    rows.sort_by(|a, b| {
        b["m"].as_f64().unwrap_or(0.0).total_cmp(&a["m"].as_f64().unwrap_or(0.0))
    });
    rows
}

#[derive(Clone)]
struct BinancePairInfo {
    pair: String,
    price: Option<f64>,
    tags: Option<Vec<String>>,
}

fn is_pegged(coin: &Value, larger: &[(String, f64)], tags: Option<&[String]>) -> bool {
    if let Some(tg) = tags {
        if tg.iter().any(|t| matches!(t.as_str(), "stablecoin" | "bStocks" | "tCommodities")) {
            return true;
        }
    }
    let sym = coin.get("symbol").and_then(|v| v.as_str()).unwrap_or("").to_ascii_lowercase();
    let name = format!(
        "{} {}",
        coin.get("name").and_then(|v| v.as_str()).unwrap_or(""),
        coin.get("id").and_then(|v| v.as_str()).unwrap_or("").replace('-', " ")
    );
    static SYM_RE: OnceLock<Regex> = OnceLock::new();
    let sym_re = SYM_RE.get_or_init(|| Regex::new(r"(?i)usd|^eur|eur$|jpy|gbp|^xau|^pc\d+$").unwrap());
    static NAME_RE: OnceLock<Regex> = OnceLock::new();
    let name_re = NAME_RE.get_or_init(|| Regex::new(r"(?i)\b(wrapped|staked|restaked|bridged|liquid staking|binance-peg|peg|tokeni[sz]ed|xstocks?|bstocks?|fund|t-?bills?|treasur(?:y|ies)|money market|stablecoin|dollar|euro|gold|silver)\b").unwrap());
    if sym_re.is_match(&sym) || name_re.is_match(&name) {
        return true;
    }
    let abs_f = |k: &str| coin.get(k).and_then(|v| v.as_f64()).filter(|x| x.is_finite()).map(|x| x.abs());
    let d = abs_f("price_change_percentage_24h_in_currency").or_else(|| abs_f("price_change_percentage_24h"));
    let w = abs_f("price_change_percentage_7d_in_currency");
    let mo = abs_f("price_change_percentage_30d_in_currency");
    let y = abs_f("price_change_percentage_1y_in_currency");
    let known = [d, w, mo].into_iter().flatten().count();
    if known >= 2 && d.unwrap_or(0.0) < 0.35 && w.unwrap_or(0.0) < 0.8 && mo.unwrap_or(0.0) < 1.6 {
        return true;
    }
    let p = coin.get("current_price").and_then(|v| v.as_f64()).unwrap_or(0.0);
    if p > 0.8 && p < 1.6 && mo.is_some_and(|m| m < 5.0) && y.is_some_and(|yv| yv < 8.0) {
        return true;
    }
    p > 0.0
        && larger.iter().any(|(cs, cp)| {
            let ls = cs.to_ascii_lowercase();
            ls.len() >= 3 && ls != sym && sym.contains(&ls) && *cp > 0.0 && (p / *cp) > 0.7 && (p / *cp) < 1.5
        })
}

fn coin_category(id: &str, tags: Option<&[String]>) -> &'static str {
    if matches!(
        id,
        "binancecoin" | "leo-token" | "whitebit" | "okb" | "crypto-com-chain"
            | "bitget-token" | "kucoin-shares" | "gatechain-token" | "htx-dao"
            | "mx-token" | "btse-token" | "bnb48-club-token" | "bitmart-token"
            | "huobi-token" | "ftx-token"
    ) {
        return "Exchange tokens";
    }
    match id {
        "kaspa" | "xdce-crowd-sale" | "flare-networks" | "monad" | "pi-network" | "canton-network" | "mantle" => return "Layer 1 & 2",
        "bitcoin-cash-sv" | "ecash" | "monero" => return "Payments",
        "akash-network" | "grass" => return "AI",
        "aioz-network" => return "Infrastructure",
        "spx6900" | "memecore" => return "Meme",
        _ => {}
    }
    if let Some(tg) = tags {
        for (tag, grp) in [
            ("Meme", "Meme"),
            ("Payments", "Payments"),
            ("Layer1_Layer2", "Layer 1 & 2"),
            ("defi", "DeFi"),
            ("AI", "AI"),
            ("RWA", "Real-world assets"),
            ("Gaming", "Gaming & NFT"),
            ("NFT", "Gaming & NFT"),
            ("Infrastructure", "Infrastructure"),
            ("storage-zone", "Infrastructure"),
        ] {
            if tg.iter().any(|t| t == tag) {
                return grp;
            }
        }
    }
    "Other"
}

fn rank_tier(rank: usize) -> &'static str {
    if rank <= 10 { "Top 10" }
    else if rank <= 25 { "11–25" }
    else if rank <= 50 { "26–50" }
    else if rank <= 100 { "51–100" }
    else { "101+" }
}

pub struct MarketStocksResult {
    pub rows: Vec<Value>,
    pub cur: String,
    pub cap_cur: String,
}

pub struct HeatmapService {
    http: reqwest::Client,
    yahoo: Arc<YahooService>,
    markets: Arc<MarketsService>,
    sector_cache: RwLock<HashMap<String, (i64, HashMap<String, String>)>>,
    list_cache: RwLock<HashMap<String, (i64, Vec<Value>)>>,
    price_cache: RwLock<HashMap<String, (i64, HashMap<String, Value>)>>,
    tech_cache: Arc<RwLock<HashMap<String, (i64, TechData)>>>,
    tech_job: Arc<Mutex<bool>>,
    coin_cache: RwLock<(i64, Option<Vec<Value>>)>,
    pair_cache: RwLock<(i64, Option<HashMap<String, BinancePairInfo>>)>,
    coin3m: Arc<RwLock<HashMap<String, (i64, Option<f64>, bool)>>>,
    coin_job: Arc<Mutex<bool>>,
    body_cache: RwLock<HashMap<String, (i64, Vec<u8>)>>,
}

impl HeatmapService {
    pub fn new(http: reqwest::Client, yahoo: Arc<YahooService>, markets: Arc<MarketsService>) -> Arc<Self> {
        Arc::new(Self {
            http,
            yahoo,
            markets,
            sector_cache: RwLock::new(HashMap::new()),
            list_cache: RwLock::new(HashMap::new()),
            price_cache: RwLock::new(HashMap::new()),
            tech_cache: Arc::new(RwLock::new(HashMap::new())),
            tech_job: Arc::new(Mutex::new(false)),
            coin_cache: RwLock::new((0, None)),
            pair_cache: RwLock::new((0, None)),
            coin3m: Arc::new(RwLock::new(HashMap::new())),
            coin_job: Arc::new(Mutex::new(false)),
            body_cache: RwLock::new(HashMap::new()),
        })
    }

    async fn sector_map(&self, code: &str) -> HashMap<String, String> {
        if let Some((t, m)) = self.sector_cache.read().await.get(code).cloned() {
            if now_ms() - t < 24 * 3600 * 1000 {
                return m;
            }
        }
        let Some(mk) = market_config(code) else { return HashMap::new(); };
        let mut map = self
            .sector_cache
            .read()
            .await
            .get(code)
            .map(|(_, m)| m.clone())
            .unwrap_or_default();
        let mut failed = false;
        for &sector in SECTORS {
            let query = json!({
                "operator": "and",
                "operands": [
                    on_exchanges_query(mk.ex),
                    { "operator": "eq", "operands": ["sector", sector] }
                ]
            });
            match self.yahoo.yahoo_screener_query(&query, 0).await {
                Ok(quotes) => {
                    for q in quotes {
                        if let Some(s) = q.get("symbol").and_then(|v| v.as_str()) {
                            map.insert(s.to_string(), sector.to_string());
                        }
                    }
                }
                Err(_) => failed = true,
            }
        }
        let t = if failed { now_ms() - 24 * 3600 * 1000 + 10 * 60 * 1000 } else { now_ms() };
        self.sector_cache.write().await.insert(code.to_string(), (t, map.clone()));
        map
    }

    async fn listing(&self, code: &str) -> Result<Vec<Value>, ApiError> {
        if let Some((t, rows)) = self.list_cache.read().await.get(code).cloned() {
            if now_ms() - t < 6 * 3600 * 1000 {
                return Ok(rows);
            }
        }
        let Some(mk) = market_config(code) else {
            return Err(ApiError::bad_request("Unknown market"));
        };
        let query = on_exchanges_query(mk.ex);
        let first = self.yahoo.yahoo_screener_query(&query, 0).await;
        match first {
            Ok(mut quotes) => {
                if let Ok(second) = self.yahoo.yahoo_screener_query(&query, 250).await {
                    quotes.extend(second);
                }
                let us = self.markets.get_us_countries().await;
                let sectors = self.sector_map(code).await;
                let mut rows = shape_stocks(&quotes, code, us.as_deref(), Some(&sectors));
                let mut offset = 500;
                while rows.len() < 300 && offset <= 1250 {
                    let Ok(next) = self.yahoo.yahoo_screener_query(&query, offset).await else { break; };
                    let len = next.len();
                    quotes.extend(next);
                    rows = shape_stocks(&quotes, code, us.as_deref(), Some(&sectors));
                    if len < 250 {
                        break;
                    }
                    offset += 250;
                }
                if rows.len() < 10 {
                    if let Some((_, prev)) = self.list_cache.read().await.get(code).cloned() {
                        return Ok(prev);
                    }
                    return Err(ApiError::bad_gateway(format!(
                        "Couldn't load {} stocks from Yahoo: only {} stocks",
                        heatmap_market_name(code).unwrap_or(code),
                        rows.len()
                    )));
                }
                rows.truncate(500);
                self.list_cache.write().await.insert(code.to_string(), (now_ms(), rows.clone()));
                Ok(rows)
            }
            Err(e) => {
                if let Some((_, prev)) = self.list_cache.read().await.get(code).cloned() {
                    return Ok(prev);
                }
                Err(ApiError::bad_gateway(format!(
                    "Couldn't load {} stocks from Yahoo: {}",
                    heatmap_market_name(code).unwrap_or(code),
                    e.message
                )))
            }
        }
    }

    pub async fn market_stocks(&self, code: &str) -> Result<MarketStocksResult, ApiError> {
        let mk = market_config(code).ok_or_else(|| ApiError::bad_request("Unknown market"))?;
        let rows = self.listing(code).await?;
        Ok(MarketStocksResult {
            rows,
            cur: mk.cur.to_string(),
            cap_cur: major_currency(mk.cur).to_string(),
        })
    }

    async fn stock_prices(&self, code: &str, symbols: &[String]) -> HashMap<String, Value> {
        if let Some((t, m)) = self.price_cache.read().await.get(code).cloned() {
            if now_ms() - t < 60_000 {
                return m;
            }
        }
        let mut map = self
            .price_cache
            .read()
            .await
            .get(code)
            .map(|(_, m)| m.clone())
            .unwrap_or_default();
        let mut got = 0usize;
        for chunk in symbols.chunks(200) {
            if let Ok(rows) = self
                .yahoo
                .yahoo_quote_batch(chunk, "regularMarketPrice,regularMarketChangePercent,marketCap,fiftyTwoWeekChangePercent")
                .await
            {
                for q in rows {
                    let Some(sym) = q.get("symbol").and_then(|v| v.as_str()) else { continue; };
                    let mut x = serde_json::Map::new();
                    if let Some(p) = q.get("regularMarketPrice").and_then(|v| v.as_f64()).filter(|&v| v > 0.0) {
                        x.insert("p".into(), json!(round_dec(p, 4)));
                    }
                    if let Some(c) = q.get("regularMarketChangePercent").and_then(|v| v.as_f64()) {
                        x.insert("c".into(), json!(round_dec(c, 2)));
                    }
                    if let Some(y1) = q.get("fiftyTwoWeekChangePercent").and_then(|v| v.as_f64()) {
                        x.insert("y1".into(), json!(round_dec(y1, 2)));
                    }
                    if let Some(m) = q.get("marketCap").and_then(|v| v.as_f64()).filter(|&v| v > 0.0) {
                        x.insert("m".into(), json!(m));
                    }
                    map.insert(sym.to_string(), Value::Object(x));
                    got += 1;
                }
            }
        }
        let ts = if got == 0 { now_ms() - 45_000 } else { now_ms() };
        self.price_cache.write().await.insert(code.to_string(), (ts, map.clone()));
        map
    }

    fn spawn_stock_technicals(&self, symbols: Vec<String>) {
        let job_lock = self.tech_job.clone();
        let cache = self.tech_cache.clone();
        let http = self.http.clone();
        tokio::spawn(async move {
            {
                let mut g = job_lock.lock().await;
                if *g {
                    return;
                }
                *g = true;
            }
            let now = now_ms();
            let stale: Vec<String> = {
                let r = cache.read().await;
                symbols
                    .into_iter()
                    .filter(|s| r.get(s).is_none_or(|(t, _)| now - *t > 6 * 3600 * 1000))
                    .collect()
            };
            for chunk in stale.chunks(20) {
                for host in ["query1.finance.yahoo.com", "query2.finance.yahoo.com"] {
                    let url = format!(
                        "https://{host}/v7/finance/spark?symbols={}&range=1y&interval=1d",
                        urlencoding::encode(&chunk.join(","))
                    );
                    let Ok(r) = http.get(&url).header("User-Agent", USER_AGENT).timeout(Duration::from_secs(15)).send().await else { continue; };
                    if !r.status().is_success() { continue; }
                    let Ok(j) = r.json::<Value>().await else { continue; };
                    if let Some(res) = j.get("spark").and_then(|s| s.get("result")).and_then(|r| r.as_array()) {
                        let mut w = cache.write().await;
                        for x in res {
                            let sym = x.get("symbol").and_then(|v| v.as_str()).unwrap_or("");
                            let closes: Vec<f64> = x.get("response").and_then(|a| a.get(0))
                                .and_then(|r| r.get("indicators")).and_then(|i| i.get("quote")).and_then(|q| q.get(0)).and_then(|c| c.get("close"))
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
            *job_lock.lock().await = false;
        });
    }

    async fn stock_market(&self, code: &str) -> Result<Value, ApiError> {
        let mk = market_config(code).ok_or_else(|| ApiError::bad_request("Unknown market"))?;
        let base_rows = self.listing(code).await?;
        let symbols: Vec<String> = base_rows
            .iter()
            .filter_map(|r| r.get("s").and_then(|v| v.as_str()).map(|s| s.to_string()))
            .collect();
        let latest = self.stock_prices(code, &symbols).await;
        self.spawn_stock_technicals(symbols.clone());
        let tc = self.tech_cache.read().await;
        let done = symbols.iter().filter(|s| tc.contains_key(*s)).count();
        let rows: Vec<Value> = base_rows
            .into_iter()
            .map(|r| {
                let mut m = r.as_object().cloned().unwrap_or_default();
                let s = m.get("s").and_then(|v| v.as_str()).unwrap_or("").to_string();
                if let Some(ov) = latest.get(&s).and_then(|v| v.as_object()) {
                    for (k, v) in ov {
                        m.insert(k.clone(), v.clone());
                    }
                }
                if let Some((_, td)) = tc.get(&s) {
                    m.insert("r1w".into(), json!(td.r1w));
                    m.insert("r1m".into(), json!(td.r1m));
                    m.insert("r3m".into(), json!(td.r3m));
                } else {
                    m.insert("r1w".into(), Value::Null);
                    m.insert("r1m".into(), Value::Null);
                    m.insert("r3m".into(), Value::Null);
                }
                Value::Object(m)
            })
            .collect();
        Ok(json!({
            "cur": mk.cur,
            "capCur": major_currency(mk.cur),
            "grouping": "sector",
            "tech": { "done": done, "total": symbols.len() },
            "rows": rows,
        }))
    }

    async fn coin_list(&self) -> Result<Vec<Value>, ApiError> {
        {
            let guard = self.coin_cache.read().await;
            if let Some(ref c) = guard.1 {
                if now_ms() - guard.0 < 3 * 60 * 1000 {
                    return Ok(c.clone());
                }
            }
        }
        let url = "https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=1&sparkline=false&price_change_percentage=24h,7d,30d,1y";
        let res = self
            .http
            .get(url)
            .header("User-Agent", USER_AGENT)
            .header("Accept", "application/json")
            .timeout(Duration::from_secs(15))
            .send()
            .await;
        match res {
            Ok(r) if r.status().is_success() => {
                if let Ok(coins) = r.json::<Vec<Value>>().await {
                    if coins.len() >= 20 {
                        *self.coin_cache.write().await = (now_ms(), Some(coins.clone()));
                        return Ok(coins);
                    }
                }
            }
            _ => {}
        }
        if let Some(prev) = self.coin_cache.read().await.1.clone() {
            self.coin_cache.write().await.0 = now_ms() - 2 * 60 * 1000;
            return Ok(prev);
        }
        Err(ApiError::bad_gateway("Couldn't load crypto market caps from CoinGecko"))
    }

    async fn binance_pairs(&self) -> Option<HashMap<String, BinancePairInfo>> {
        {
            let guard = self.pair_cache.read().await;
            if now_ms() - guard.0 < 6 * 3600 * 1000 {
                return guard.1.clone();
            }
        }
        let mut pairs: Option<HashMap<String, BinancePairInfo>> = None;
        if let Ok(r) = self
            .http
            .get("https://www.binance.com/bapi/asset/v2/public/asset-service/product/get-products?includeEtf=true")
            .header("User-Agent", USER_AGENT)
            .timeout(Duration::from_secs(15))
            .send()
            .await
        {
            if let Ok(j) = r.json::<Value>().await {
                if let Some(list) = j.get("data").and_then(|v| v.as_array()) {
                    let mut m = HashMap::new();
                    for x in list {
                        let q = x.get("q").and_then(|v| v.as_str()).unwrap_or("");
                        let st = x.get("st").and_then(|v| v.as_str()).unwrap_or("");
                        let b = x.get("b").and_then(|v| v.as_str()).unwrap_or("");
                        if q != "USDT" || st != "TRADING" || b.is_empty() || !b.bytes().all(|c| c.is_ascii_alphanumeric()) {
                            continue;
                        }
                        let price = x.get("c").and_then(|v| v.as_str().and_then(|s| s.parse().ok()).or_else(|| v.as_f64()));
                        let tags = x.get("tags").and_then(|v| v.as_array()).map(|a| {
                            a.iter().filter_map(|t| t.as_str().map(|s| s.to_string())).collect()
                        });
                        m.insert(b.to_string(), BinancePairInfo { pair: format!("{b}USDT"), price, tags });
                    }
                    if m.len() >= 100 {
                        pairs = Some(m);
                    }
                }
            }
        }
        if pairs.is_none() {
            for host in BINANCE_REST {
                if let Ok(r) = self.http.get(format!("{host}/api/v3/ticker/price")).header("User-Agent", USER_AGENT).timeout(Duration::from_secs(15)).send().await {
                    if let Ok(list) = r.json::<Vec<Value>>().await {
                        let mut m = HashMap::new();
                        for x in list {
                            if let Some(sym) = x.get("symbol").and_then(|v| v.as_str()) {
                                if let Some(stem) = sym.strip_suffix("USDT") {
                                    if !stem.is_empty() && stem.bytes().all(|c| c.is_ascii_alphanumeric()) {
                                        let price = x.get("price").and_then(|v| v.as_str().and_then(|s| s.parse().ok()).or_else(|| v.as_f64()));
                                        m.insert(stem.to_string(), BinancePairInfo { pair: sym.to_string(), price, tags: None });
                                    }
                                }
                            }
                        }
                        if m.len() >= 100 {
                            pairs = Some(m);
                            break;
                        }
                    }
                }
            }
        }
        *self.pair_cache.write().await = (now_ms(), pairs.clone());
        pairs
    }

    fn spawn_coin_3m(&self, rows: Vec<(String, f64)>) {
        let job_lock = self.coin_job.clone();
        let cache = self.coin3m.clone();
        let http = self.http.clone();
        tokio::spawn(async move {
            {
                let mut g = job_lock.lock().await;
                if *g {
                    return;
                }
                *g = true;
            }
            let now = now_ms();
            let stale: Vec<(String, f64)> = {
                let r = cache.read().await;
                rows.into_iter()
                    .filter(|(f, _)| r.get(f).is_none_or(|(t, _, _)| now - *t > 6 * 3600 * 1000))
                    .collect()
            };
            for (full, _) in stale.iter().filter(|(f, _)| f.starts_with("BINANCE:")) {
                let sym = &full[8..];
                for host in BINANCE_REST {
                    let url = format!("{host}/api/v3/klines?symbol={sym}&interval=1d&limit=91");
                    let Ok(r) = http.get(&url).header("User-Agent", USER_AGENT).timeout(Duration::from_secs(12)).send().await else { continue; };
                    if !r.status().is_success() { continue; }
                    let Ok(k) = r.json::<Vec<Vec<Value>>>().await else { continue; };
                    let closes: Vec<f64> = k.iter().filter_map(|b| b.get(4).and_then(|v| v.as_str().and_then(|s| s.parse().ok()).or_else(|| v.as_f64()))).filter(|x| *x > 0.0).collect();
                    let r3m = if closes.len() >= 2 { round_dec(((closes.last().unwrap() - closes[0]) / closes[0]) * 100.0, 2) } else { None };
                    cache.write().await.insert(full.clone(), (now_ms(), r3m, true));
                    break;
                }
            }
            *job_lock.lock().await = false;
        });
    }

    async fn crypto_market(&self) -> Result<Value, ApiError> {
        let coins = self.coin_list().await?;
        let pairs = self.binance_pairs().await;
        let by_cat = pairs.as_ref().is_some_and(|m| m.values().any(|x| x.tags.is_some()));

        let mut larger: Vec<(String, f64)> = Vec::new();
        let mut seen = HashSet::new();
        let mut kept = Vec::new();
        for c in coins {
            let id = c.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let s_raw = c.get("symbol").and_then(|v| v.as_str()).unwrap_or("");
            let cap = c.get("market_cap").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let px = c.get("current_price").and_then(|v| v.as_f64()).unwrap_or(0.0);
            if id.is_empty() || s_raw.is_empty() || !(cap > 0.0 && px > 0.0) {
                continue;
            }
            let s = s_raw.to_ascii_uppercase();
            let bn = pairs.as_ref().and_then(|m| m.get(&s));
            let same = bn.is_some_and(|info| info.price.is_some_and(|bp| bp > 0.0 && (bp / px - 1.0).abs() < 0.05));
            let pegged = is_pegged(&c, &larger, if same { bn.and_then(|b| b.tags.as_deref()) } else { None });
            larger.push((s.clone(), px));
            if pegged || !seen.insert(s.clone()) {
                continue;
            }
            let full = if same {
                Some(format!("BINANCE:{}", bn.unwrap().pair))
            } else if s.bytes().all(|b| b.is_ascii_alphanumeric()) {
                Some(format!("YAHOO:{s}-USD"))
            } else {
                None
            };
            let rank = kept.len() + 1;
            let sec = if by_cat {
                coin_category(id, if same { bn.and_then(|b| b.tags.as_deref()) } else { None })
            } else {
                rank_tier(rank)
            };
            kept.push(json!({
                "s": s,
                "n": c.get("name").and_then(|v| v.as_str()).unwrap_or(&s),
                "full": full,
                "sec": sec,
                "p": px,
                "m": cap,
                "c": c.get("price_change_percentage_24h_in_currency").or_else(|| c.get("price_change_percentage_24h")).and_then(|v| v.as_f64()).and_then(|x| round_dec(x, 2)),
                "r1w": c.get("price_change_percentage_7d_in_currency").and_then(|v| v.as_f64()).and_then(|x| round_dec(x, 2)),
                "r1m": c.get("price_change_percentage_30d_in_currency").and_then(|v| v.as_f64()).and_then(|x| round_dec(x, 2)),
                "r3m": Value::Null,
                "y1": c.get("price_change_percentage_1y_in_currency").and_then(|v| v.as_f64()).and_then(|x| round_dec(x, 2)),
                "rank": rank,
            }));
        }
        let check_list: Vec<(String, f64)> = kept
            .iter()
            .filter_map(|r| Some((r.get("full")?.as_str()?.to_string(), r.get("p")?.as_f64()?)))
            .collect();
        self.spawn_coin_3m(check_list);
        let c3 = self.coin3m.read().await;
        let done = kept
            .iter()
            .filter(|r| r["full"].as_str().is_none_or(|f| c3.contains_key(f)))
            .count();
        let rows: Vec<Value> = kept
            .into_iter()
            .map(|mut r| {
                if let Some(f) = r["full"].as_str().map(|s| s.to_string()) {
                    if let Some((_, r3m, ok)) = c3.get(&f) {
                        r["r3m"] = json!(r3m);
                        if !ok {
                            r["full"] = Value::Null;
                        }
                    }
                }
                r
            })
            .collect();
        let total = rows.len();
        Ok(json!({
            "cur": "USD",
            "capCur": "USD",
            "grouping": if by_cat { "category" } else { "rank" },
            "tech": { "done": done, "total": total },
            "rows": rows,
        }))
    }

    pub async fn heatmap(&self, market: &str) -> Result<Vec<u8>, ApiError> {
        let Some(name) = heatmap_market_name(market) else {
            return Err(ApiError::bad_request("Unknown market"));
        };
        if let Some((t, body)) = self.body_cache.read().await.get(market).cloned() {
            if now_ms() - t < 15_000 {
                return Ok(body);
            }
        }
        let data = if market == "crypto" {
            self.crypto_market().await?
        } else {
            self.stock_market(market).await?
        };
        let mut obj = data.as_object().cloned().unwrap_or_default();
        obj.insert("updated".into(), json!(now_ms()));
        obj.insert("market".into(), json!(market));
        obj.insert("name".into(), json!(name));
        let raw = serde_json::to_vec(&Value::Object(obj)).unwrap_or_else(|_| b"{}".to_vec());
        let gz = gzip_bytes(&raw).unwrap_or(raw);
        self.body_cache.write().await.insert(market.to_string(), (now_ms(), gz.clone()));
        Ok(gz)
    }
}
