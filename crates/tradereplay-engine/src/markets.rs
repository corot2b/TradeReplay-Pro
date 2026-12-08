use crate::types::{gzip_bytes, now_ms, ApiError, USER_AGENT};
use crate::yahoo::YahooService;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::sync::RwLock;
use unicode_normalization::UnicodeNormalization;

pub struct MarketConfig {
    pub code: &'static str,
    pub ex: &'static [&'static str],
    pub cur: &'static str,
    pub home: &'static [&'static str],
    pub skip_re: Option<&'static str>,
}

pub const EURO_HOME: &[&str] = &[
    "Germany", "France", "Netherlands", "Italy", "Spain", "Belgium", "Ireland", "Luxembourg",
    "Austria", "Finland", "Portugal", "Greece",
];

pub const MARKET_ORDER: &[&str] = &[
    "GB", "NL", "FR", "IT", "ES", "SE", "CH", "DE", "JP", "HK", "CN", "KR", "TW", "IN", "CA", "AU",
    "BR",
];

pub const MARKETS: &[MarketConfig] = &[
    MarketConfig { code: "GB", ex: &["LSE"], cur: "GBp", home: &["United Kingdom", "Jersey", "Guernsey", "Isle of Man"], skip_re: Some(r"^0[A-Z0-9]{3}\.L$") },
    MarketConfig { code: "DE", ex: &["GER"], cur: "EUR", home: EURO_HOME, skip_re: None },
    MarketConfig { code: "FR", ex: &["PAR"], cur: "EUR", home: EURO_HOME, skip_re: None },
    MarketConfig { code: "NL", ex: &["AMS"], cur: "EUR", home: EURO_HOME, skip_re: None },
    MarketConfig { code: "IT", ex: &["MIL"], cur: "EUR", home: EURO_HOME, skip_re: Some(r"^1[A-Z]") },
    MarketConfig { code: "ES", ex: &["MCE"], cur: "EUR", home: EURO_HOME, skip_re: None },
    MarketConfig { code: "CH", ex: &["EBS"], cur: "CHF", home: &["Switzerland"], skip_re: None },
    MarketConfig { code: "SE", ex: &["STO"], cur: "SEK", home: &["Sweden"], skip_re: None },
    MarketConfig { code: "JP", ex: &["JPX"], cur: "JPY", home: &["Japan"], skip_re: None },
    MarketConfig { code: "HK", ex: &["HKG"], cur: "HKD", home: &["Hong Kong", "China"], skip_re: None },
    MarketConfig { code: "CN", ex: &["SHH", "SHZ"], cur: "CNY", home: &["China"], skip_re: None },
    MarketConfig { code: "KR", ex: &["KSC", "KOE"], cur: "KRW", home: &["South Korea"], skip_re: None },
    MarketConfig { code: "TW", ex: &["TAI", "TWO"], cur: "TWD", home: &["Taiwan"], skip_re: None },
    MarketConfig { code: "IN", ex: &["NSI"], cur: "INR", home: &["India"], skip_re: None },
    MarketConfig { code: "CA", ex: &["TOR"], cur: "CAD", home: &["Canada"], skip_re: None },
    MarketConfig { code: "AU", ex: &["ASX"], cur: "AUD", home: &["Australia", "New Zealand"], skip_re: None },
    MarketConfig { code: "BR", ex: &["SAO"], cur: "BRL", home: &["Brazil"], skip_re: Some(r"3[1-5]\.SA$") },
];

pub fn market_config(code: &str) -> Option<&'static MarketConfig> {
    MARKETS.iter().find(|m| m.code == code)
}

pub fn market_skip_matches(cfg: &MarketConfig, sym: &str) -> bool {
    let Some(pat) = cfg.skip_re else { return false; };
    let Ok(re) = Regex::new(pat) else { return false; };
    re.is_match(sym)
}

const HAVENS: &[&str] = &[
    "?", "Ireland", "Bermuda", "Cayman Islands", "Luxembourg", "Jersey", "Guernsey",
    "Isle of Man", "British Virgin Islands", "Bahamas", "Panama", "Marshall Islands",
    "Curacao", "Cyprus", "Monaco",
];

const KEY_DROP: &[&str] = &[
    "inc", "incorporated", "corp", "corporation", "co", "company", "companies", "ltd", "limited",
    "plc", "p", "l", "c", "sa", "s", "a", "se", "ag", "nv", "n", "v", "ab", "publ", "asa", "spa",
    "oyj", "kgaa", "sca", "holdings", "holding", "group", "the", "and", "of", "class", "common",
    "stock", "shares", "ordinary", "ads", "adr", "registry", "new", "york", "llc", "lp", "llp",
    "aktiengesellschaft",
];

pub fn company_key(name: &str) -> String {
    static PAREN_RE: OnceLock<Regex> = OnceLock::new();
    let re = PAREN_RE.get_or_init(|| Regex::new(r"(?i)\((?:[A-Z]{2}|the)\)").unwrap());
    let cleaned = re.replace_all(name, " ");
    let ascii: String = cleaned
        .nfkd()
        .filter(|c| !('\u{0300}'..='\u{036f}').contains(c))
        .collect::<String>()
        .to_ascii_lowercase();
    let normalized: String = ascii
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' })
        .collect();
    normalized
        .split_whitespace()
        .filter(|w| !KEY_DROP.contains(w))
        .take(3)
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn us_countries(rows: &[Value]) -> HashMap<String, HashSet<String>> {
    let mut map: HashMap<String, HashSet<String>> = HashMap::new();
    for r in rows {
        let n = r.get("n").and_then(|v| v.as_str()).unwrap_or("");
        let k = company_key(n);
        if k.is_empty() {
            continue;
        }
        let co = r.get("co").and_then(|v| v.as_str()).unwrap_or("United States").to_string();
        map.entry(k).or_default().insert(co);
    }
    map
}

pub fn is_foreign(name: &str, code: &str, us: Option<&HashMap<String, HashSet<String>>>) -> bool {
    let Some(us_map) = us else { return false; };
    let Some(set) = us_map.get(&company_key(name)) else { return false; };
    let Some(mk) = market_config(code) else { return false; };
    !set.iter().any(|c| mk.home.contains(&c.as_str()) || HAVENS.contains(&c.as_str()))
}

pub fn major_currency(c: &str) -> &str {
    match c {
        "GBp" | "GBX" => "GBP",
        "ZAc" => "ZAR",
        "ILA" => "ILS",
        _ => c,
    }
}

pub fn is_minor_currency(c: &str) -> bool {
    matches!(c, "GBp" | "GBX" | "ZAc" | "ILA")
}

pub fn fx_fallback_map() -> HashMap<String, f64> {
    HashMap::from([
        ("EUR".into(), 1.1), ("GBP".into(), 1.3), ("CHF".into(), 1.2), ("SEK".into(), 0.1),
        ("JPY".into(), 0.0065), ("HKD".into(), 0.128), ("CNY".into(), 0.14), ("KRW".into(), 0.0007),
        ("TWD".into(), 0.031), ("INR".into(), 0.011), ("CAD".into(), 0.71), ("AUD".into(), 0.66),
        ("BRL".into(), 0.18),
    ])
}

pub fn to_usd(v: f64, cur: Option<&str>, fx: &HashMap<String, f64>) -> Option<f64> {
    if !v.is_finite() {
        return None;
    }
    let Some(c) = cur.filter(|s| !s.is_empty()) else { return Some(v); };
    if c == "USD" {
        return Some(v);
    }
    let major = major_currency(c);
    let rate = fx.get(major).copied().or_else(|| fx_fallback_map().get(major).copied())?;
    Some(if is_minor_currency(c) { v / 100.0 } else { v } * rate)
}

pub fn quote_cap_usd(q: &Value, fx: &HashMap<String, f64>) -> Option<f64> {
    let m = q.get("marketCap").and_then(|v| v.as_f64())?;
    let cur = q.get("currency").and_then(|v| v.as_str()).map(major_currency);
    to_usd(m, cur, fx)
}

pub fn on_exchanges_query(ex: &[&str]) -> Value {
    if ex.len() > 1 {
        let ops: Vec<Value> = ex
            .iter()
            .map(|e| json!({ "operator": "eq", "operands": ["exchange", *e] }))
            .collect();
        json!({ "operator": "or", "operands": ops })
    } else {
        json!({ "operator": "eq", "operands": ["exchange", ex[0]] })
    }
}

pub fn shape_listings(
    quotes: &[Value],
    code: &str,
    fx: &HashMap<String, f64>,
    us: Option<&HashMap<String, HashSet<String>>>,
) -> Vec<Value> {
    let Some(mk) = market_config(code) else { return Vec::new(); };
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for q in quotes {
        let s = q.get("symbol").and_then(|v| v.as_str()).unwrap_or("");
        let n = q
            .get("longName")
            .or_else(|| q.get("shortName"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let k = company_key(n);
        if s.is_empty() || k.is_empty() || seen.contains(&k) || market_skip_matches(mk, s) {
            continue;
        }
        if let Some(qt) = q.get("quoteType").and_then(|v| v.as_str()) {
            if qt != "EQUITY" {
                continue;
            }
        }
        if is_foreign(n, code, us) {
            continue;
        }
        if let Some(qc) = q.get("currency").and_then(|v| v.as_str()) {
            if major_currency(qc) != major_currency(mk.cur) {
                continue;
            }
        }
        let mut q_with_cur = q.clone();
        if q_with_cur.get("currency").and_then(|v| v.as_str()).is_none() {
            if let Some(obj) = q_with_cur.as_object_mut() {
                obj.insert("currency".into(), Value::String(mk.cur.to_string()));
            }
        }
        let Some(m) = quote_cap_usd(&q_with_cur, fx) else { continue; };
        seen.insert(k.clone());
        out.push(json!({ "s": s, "n": n, "m": m, "c": code, "k": k }));
    }
    out.sort_by(|a, b| {
        b.get("m")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0)
            .total_cmp(&a.get("m").and_then(|v| v.as_f64()).unwrap_or(0.0))
    });
    out
}

pub fn merge_markets(by_code: &HashMap<&'static str, Vec<Value>>, us: Option<&HashMap<String, HashSet<String>>>) -> Vec<Value> {
    let is_home = |code: &str, k: &str| -> bool {
        let Some(us_map) = us else { return false; };
        let Some(set) = us_map.get(k) else { return false; };
        let Some(mk) = market_config(code) else { return false; };
        set.iter().any(|c| mk.home.contains(&c.as_str()))
    };
    let rank = |code: &str, k: &str| -> usize {
        let base = if is_home(code, k) { 0 } else { 100 };
        base + MARKET_ORDER.iter().position(|&c| c == code).unwrap_or(99)
    };
    let mut best: HashMap<String, &'static str> = HashMap::new();
    for &code in MARKET_ORDER {
        if let Some(rows) = by_code.get(code) {
            for r in rows {
                let k = r.get("k").and_then(|v| v.as_str()).unwrap_or("").to_string();
                if best.get(&k).is_none_or(|&prev| rank(code, &k) < rank(prev, &k)) {
                    best.insert(k, code);
                }
            }
        }
    }
    let mut out = Vec::new();
    for &code in MARKET_ORDER {
        if let Some(rows) = by_code.get(code) {
            for r in rows {
                let k = r.get("k").and_then(|v| v.as_str()).unwrap_or("");
                if best.get(k) == Some(&code) {
                    out.push(r.clone());
                }
            }
        }
    }
    out
}

pub fn to_yahoo_ticker(s: &str) -> String {
    let mut out = s.to_string();
    if let Some(base) = out.strip_suffix(".WS") {
        out = format!("{base}-WT");
    } else if let Some(base) = out.strip_suffix(".U") {
        out = format!("{base}-UN");
    } else if let Some(base) = out.strip_suffix(".R") {
        out = format!("{base}-RI");
    }
    out.replace('^', "-P").replace('/', "-")
}

fn parse_nasdaq_num(v: Option<&Value>) -> Option<f64> {
    let raw = match v? {
        Value::Number(n) => return n.as_f64().filter(|x| x.is_finite()),
        Value::String(s) => s.as_str(),
        _ => return None,
    };
    let cleaned: String = raw
        .chars()
        .filter(|&c| c != '$' && c != ',' && c != '%' && !c.is_whitespace())
        .collect();
    cleaned.parse::<f64>().ok().filter(|x| x.is_finite())
}

fn clean_nasdaq_name(n: &str) -> String {
    static NAME_RE: OnceLock<Regex> = OnceLock::new();
    let re = NAME_RE.get_or_init(|| {
        Regex::new(r"(?i)\s+(Common Stock|Ordinary Shares|Class [A-Z] (Common Stock|Ordinary Shares)|American Depositary Shares.*|Common Shares.*)$").unwrap()
    });
    re.replace(n, "").trim().to_string()
}

pub struct UniverseEntry {
    pub t: i64,
    pub rows: Vec<Value>,
    pub gz_body: Vec<u8>,
}

pub struct MarketsService {
    http: reqwest::Client,
    yahoo: Arc<YahooService>,
    universe_cache: RwLock<HashMap<String, Arc<UniverseEntry>>>,
    fx_cache: RwLock<(i64, HashMap<String, f64>)>,
    us_co: RwLock<(i64, Option<Arc<HashMap<String, HashSet<String>>>>)>,
    listing_cache: RwLock<HashMap<String, (i64, Vec<Value>)>>,
}

impl MarketsService {
    pub fn new(http: reqwest::Client, yahoo: Arc<YahooService>) -> Arc<Self> {
        Arc::new(Self {
            http,
            yahoo,
            universe_cache: RwLock::new(HashMap::new()),
            fx_cache: RwLock::new((0, fx_fallback_map())),
            us_co: RwLock::new((0, None)),
            listing_cache: RwLock::new(HashMap::new()),
        })
    }

    pub async fn load_universe(&self, id: &str) -> Result<Arc<UniverseEntry>, ApiError> {
        if let Some(hit) = self.universe_cache.read().await.get(id).cloned() {
            if now_ms() - hit.t < 10 * 60 * 1000 {
                return Ok(hit);
            }
        }
        let url = if id == "us-stocks" {
            "https://api.nasdaq.com/api/screener/stocks?tableonly=true&download=true"
        } else {
            "https://api.nasdaq.com/api/screener/etf?tableonly=true&download=true"
        };
        let res = self
            .http
            .get(url)
            .header("User-Agent", USER_AGENT)
            .header("Accept", "application/json, text/plain, */*")
            .header("Accept-Language", "en-US,en;q=0.9")
            .header("Origin", "https://www.nasdaq.com")
            .header("Referer", "https://www.nasdaq.com/")
            .timeout(Duration::from_secs(30))
            .send()
            .await;

        let fetch_result: Result<Vec<Value>, ApiError> = match res {
            Ok(r) if r.status().is_success() => match r.json::<Value>().await {
                Ok(j) => {
                    let rows_arr = j
                        .get("data")
                        .and_then(|d| d.get("rows").or_else(|| d.get("data").and_then(|x| x.get("rows"))))
                        .and_then(|v| v.as_array())
                        .cloned()
                        .unwrap_or_default();
                    let list: Vec<Value> = if id == "us-stocks" {
                        rows_arr
                            .iter()
                            .filter_map(|x| {
                                let sym = x.get("symbol").and_then(|v| v.as_str())?;
                                let s = to_yahoo_ticker(sym);
                                if s.is_empty() {
                                    return None;
                                }
                                let mut m = serde_json::Map::new();
                                m.insert("s".into(), Value::String(s));
                                m.insert("n".into(), Value::String(clean_nasdaq_name(x.get("name").and_then(|v| v.as_str()).unwrap_or(""))));
                                m.insert("p".into(), json!(parse_nasdaq_num(x.get("lastsale"))));
                                m.insert("c".into(), json!(parse_nasdaq_num(x.get("pctchange"))));
                                m.insert("v".into(), json!(parse_nasdaq_num(x.get("volume"))));
                                m.insert("m".into(), json!(parse_nasdaq_num(x.get("marketCap"))));
                                let sec = x.get("sector").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).unwrap_or("Other");
                                let ind = x.get("industry").and_then(|v| v.as_str()).unwrap_or("");
                                m.insert("sec".into(), Value::String(sec.to_string()));
                                m.insert("ind".into(), Value::String(ind.to_string()));
                                let co = x.get("country").and_then(|v| v.as_str()).unwrap_or("");
                                if co != "United States" {
                                    m.insert("co".into(), Value::String(if co.is_empty() { "?" } else { co }.to_string()));
                                }
                                Some(Value::Object(m))
                            })
                            .collect()
                    } else {
                        rows_arr
                            .iter()
                            .filter_map(|x| {
                                let sym = x.get("symbol").and_then(|v| v.as_str())?;
                                let s = to_yahoo_ticker(sym);
                                if s.is_empty() {
                                    return None;
                                }
                                Some(json!({
                                    "s": s,
                                    "n": x.get("companyName").and_then(|v| v.as_str()).unwrap_or(""),
                                    "p": parse_nasdaq_num(x.get("lastSalePrice")),
                                    "c": parse_nasdaq_num(x.get("percentageChange")),
                                }))
                            })
                            .collect()
                    };
                    if list.len() < 100 {
                        Err(ApiError::bad_gateway(format!("Nasdaq returned only {} rows", list.len())))
                    } else {
                        Ok(list)
                    }
                }
                Err(e) => Err(ApiError::bad_gateway(e.to_string())),
            },
            Ok(r) => Err(ApiError::bad_gateway(format!("Nasdaq HTTP {}", r.status()))),
            Err(e) => Err(ApiError::bad_gateway(e.to_string())),
        };

        match fetch_result {
            Ok(rows) => {
                let raw = serde_json::to_vec(&rows).unwrap_or_else(|_| b"[]".to_vec());
                let gz_body = gzip_bytes(&raw).unwrap_or(raw);
                let entry = Arc::new(UniverseEntry { t: now_ms(), rows, gz_body });
                self.universe_cache.write().await.insert(id.to_string(), entry.clone());
                Ok(entry)
            }
            Err(e) => {
                if let Some(hit) = self.universe_cache.read().await.get(id).cloned() {
                    return Ok(hit);
                }
                Err(ApiError::bad_gateway(format!("Couldn't load the market list: {}", e.message)))
            }
        }
    }

    pub async fn fx_rates(&self) -> HashMap<String, f64> {
        {
            let guard = self.fx_cache.read().await;
            if now_ms() - guard.0 < 3600 * 1000 {
                return guard.1.clone();
            }
        }
        let mut rates = self.fx_cache.read().await.1.clone();
        let pairs: Vec<String> = rates.keys().map(|c| format!("{c}USD=X")).collect();
        match self.yahoo.yahoo_quote_batch(&pairs, "regularMarketPrice").await {
            Ok(rows) => {
                for q in rows {
                    if let (Some(sym), Some(px)) = (
                        q.get("symbol").and_then(|v| v.as_str()),
                        q.get("regularMarketPrice").and_then(|v| v.as_f64()),
                    ) {
                        if px > 0.0 && sym.len() >= 3 {
                            rates.insert(sym[..3].to_string(), px);
                        }
                    }
                }
                *self.fx_cache.write().await = (now_ms(), rates.clone());
            }
            Err(_) => {
                self.fx_cache.write().await.0 = now_ms() - 55 * 60 * 1000;
            }
        }
        rates
    }

    pub async fn get_us_countries(&self) -> Option<Arc<HashMap<String, HashSet<String>>>> {
        if let Ok(u) = self.load_universe("us-stocks").await {
            let cur_t = self.us_co.read().await.0;
            if cur_t != u.t {
                let map = Arc::new(us_countries(&u.rows));
                *self.us_co.write().await = (u.t, Some(map.clone()));
                return Some(map);
            }
        }
        self.us_co.read().await.1.clone()
    }

    pub async fn market_listings(&self, code: &str) -> Vec<Value> {
        if let Some((t, rows)) = self.listing_cache.read().await.get(code).cloned() {
            if now_ms() - t < 12 * 3600 * 1000 {
                return rows;
            }
        }
        let Some(mk) = market_config(code) else { return Vec::new(); };
        let q = on_exchanges_query(mk.ex);
        match self.yahoo.yahoo_screener_query(&q, 0).await {
            Ok(quotes) => {
                let fx = self.fx_rates().await;
                let us = self.get_us_countries().await;
                let mut rows = shape_listings(&quotes, code, &fx, us.as_deref());
                rows.truncate(200);
                self.listing_cache.write().await.insert(code.to_string(), (now_ms(), rows.clone()));
                rows
            }
            Err(_) => {
                let prev = self
                    .listing_cache
                    .read()
                    .await
                    .get(code)
                    .map(|(_, r)| r.clone())
                    .unwrap_or_default();
                self.listing_cache
                    .write()
                    .await
                    .insert(code.to_string(), (now_ms() - 11 * 3600 * 1000, prev.clone()));
                prev
            }
        }
    }
}
