use crate::markets::{company_key, market_config, market_skip_matches, merge_markets, on_exchanges_query, MarketsService, MARKET_ORDER};
use crate::timeframes::tz_offset;
use crate::types::{now_ms, now_sec, ApiError, DAY_SEC, USER_AGENT};
use crate::yahoo::YahooService;
use chrono::{TimeZone, Utc};
use regex::Regex;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::sync::RwLock;

fn ny_time(y: i32, month: u32, d: u32, hh: u32, mm: u32) -> i64 {
    let guess = Utc.with_ymd_and_hms(y, month, d, hh, mm, 0).single().map(|dt| dt.timestamp()).unwrap_or(0);
    let off = tz_offset("America/New_York", guess).unwrap_or(-5 * 3600);
    guess - off
}

fn month_index(s: &str) -> Option<u32> {
    let low = s.to_ascii_lowercase();
    let prefix: String = low.chars().take(3).collect();
    match prefix.as_str() {
        "jan" => Some(1), "feb" => Some(2), "mar" => Some(3), "apr" => Some(4),
        "may" => Some(5), "jun" => Some(6), "jul" => Some(7), "aug" => Some(8),
        "sep" => Some(9), "oct" => Some(10), "nov" => Some(11), "dec" => Some(12),
        _ => None,
    }
}

pub fn parse_fomc(html: &str) -> Vec<Value> {
    let mut out = Vec::new();
    let year_re = Regex::new(r"(\d{4}) FOMC Meetings").unwrap();
    let item_re = Regex::new(r#"(?s)fomc-meeting__month[^>]*>\s*<strong>([^<]+)</strong>.*?fomc-meeting__date[^>]*>([^<]+)<"#).unwrap();
    let days_re = Regex::new(r"^(\d{1,2})-(\d{1,2})(\*?)").unwrap();

    for panel in html.split(r#"<div class="panel panel-default">"#).skip(1) {
        let Some(yc) = year_re.captures(panel) else { continue; };
        let Ok(year) = yc[1].parse::<i32>() else { continue; };
        for cap in item_re.captures_iter(panel) {
            let mon_str = cap[1].trim().split('/').next_back().unwrap_or("");
            let date_str = cap[2].trim();
            let Some(dcap) = days_re.captures(date_str) else { continue; };
            let Some(mi) = month_index(mon_str) else { continue; };
            let Ok(day2) = dcap[2].parse::<u32>() else { continue; };
            let sep = !dcap[3].is_empty();
            let t = ny_time(year, mi, day2, 14, 0);
            out.push((t, json!({
                "t": t,
                "name": "Fed interest rate decision",
                "tier": 3,
                "sep": sep,
                "fed": true,
            })));
        }
    }
    out.sort_by_key(|(t, _)| *t);
    out.into_iter().map(|(_, v)| v).collect()
}

pub fn econ_tier(name: &str, country: &str) -> i32 {
    static HIGH_RE: OnceLock<Regex> = OnceLock::new();
    let high_re = HIGH_RE.get_or_init(|| {
        Regex::new(r"(?i)^core cpi (mm|yy)|^cpi (mm|yy)|^ppi final demand mm|^core pce price index (mm|yy)|^pce price index (mm|yy)|non-?farm payrolls|^unemployment rate|^average earnings mm|^retail sales mm|^gdp (advance|2nd estimate|3rd estimate|final)|fed funds|fomc|rate decision|^ism (manufacturing|mfg) pmi|^ism n-?mfg pmi|^initial jobless cl|jolts job openings|^u mich sentiment|^consumer confidence").unwrap()
    });
    static MED_RE: OnceLock<Regex> = OnceLock::new();
    let med_re = MED_RE.get_or_init(|| {
        Regex::new(r"(?i)^core cpi index|^ppi ex ?food/energy mm|^durable goods|^housing starts number|^building permits: number|^existing home sales$|^new home sales-units|^industrial production mm|^philly fed business|^ny fed manufacturing|^adp national employ|^s&p global (mfg|svcs|comp)|^trade balance|^goods trade balance|^retail control|^import prices mm|^pending sales change|^chicago pmi|^eia wkly crude stk|^caseshiller 20 yy|^personal income mm|^consumption, adjusted mm|^u mich (1|5)-?yr inf|^cont jobless cl|^nahb housing|^leading index|^gdp (deflator|cons spending|sales)|^core pce prices|^corporate profits|^ism (manufacturing|mfg) prices|^ism n-?mfg (bus|price)|^atlanta fed gdpnow").unwrap()
    });
    static RATE_RE: OnceLock<Regex> = OnceLock::new();
    let rate_re = RATE_RE.get_or_init(|| {
        Regex::new(r"(?i)rate decision|bank rate|cash rate|refinancing rate|deposit (?:facility )?rate|policy (?:int(?:erest)? )?rate|key (?:policy )?rate|base rate|repo rate|selic|^interest rate|loan prime rate|riksbank rate|benchmark interest|fed funds|fomc").unwrap()
    });

    let n = name.trim().trim_end_matches('*').trim();
    if country == "US" {
        if high_re.is_match(n) { return 3; }
        if med_re.is_match(n) { return 2; }
        return 1;
    }
    let intl_high = rate_re.is_match(n)
        || n.to_ascii_lowercase().contains("unemployment rate")
        || n.to_ascii_lowercase().contains("pmi")
        || n.to_ascii_lowercase().contains("gdp")
        || n.to_ascii_lowercase().contains("cpi");
    if intl_high {
        let is_major = matches!(country, "US" | "EU" | "GB" | "DE" | "FR" | "JP" | "CN" | "CA" | "AU" | "NZ" | "CH");
        return if is_major || rate_re.is_match(n) { 3 } else { 2 };
    }
    let low = n.to_ascii_lowercase();
    if low.contains("inflation") || low.contains("retail sales") || low.contains("trade balance") || low.contains("industrial") {
        return 2;
    }
    1
}

fn event_name(raw: &str) -> String {
    let mut s = raw.trim().trim_end_matches('*').trim().to_string();
    for (pat, rep) in [
        ("MM", "MoM"), ("YY", "YoY"), ("QQ", "QoQ"), ("Clm", "Claims"),
        ("Wkly", "Weekly"), ("Stk", "Stocks"), ("Indx", "Index"), ("Exist.", "Existing"),
        ("Chg", "Change"), ("N-Mfg", "Services"), ("Mfg", "Manufacturing"), ("U Mich", "UMich"),
        ("Cont", "Continuing"), ("Build", "Building"), ("Prods", "Products"), ("Unem", "Unemployment"),
        ("Chng", "Change"), ("Confid.", "Confidence"), ("Grwth", "Growth"), ("Avg", "Average"), ("Wk", "Weekly"),
    ] {
        s = s.replace(pat, rep);
    }
    s
}

fn opt_num_val(v: Option<&Value>) -> Option<f64> {
    let x = v?;
    match x {
        Value::Number(n) => n.as_f64().filter(|f| f.is_finite()),
        Value::String(s) if !s.trim().is_empty() => s.trim().parse::<f64>().ok().filter(|f| f.is_finite()),
        _ => None,
    }
}

pub fn shape_econ(rows: &[Value], now: i64) -> Vec<Value> {
    let mut uniq: HashMap<String, Value> = HashMap::new();
    for r in rows {
        let c = r.get("country_code").and_then(|v| v.as_str()).unwrap_or("US").to_ascii_uppercase();
        let raw_name = r.get("econ_release").and_then(|v| v.as_str()).unwrap_or("");
        let name = event_name(raw_name);
        let Some(t) = r.get("startdatetime").and_then(|v| v.as_str()).and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok()).map(|d| d.timestamp()) else {
            continue;
        };
        if name.is_empty() {
            continue;
        }
        let period = r.get("period").and_then(|v| v.as_str()).filter(|&p| p != "N/A").unwrap_or("");
        let key = format!("{c}|{name}|{period}|{t}");
        uniq.insert(key, json!({
            "t": t,
            "c": c,
            "name": name,
            "period": period,
            "actual": opt_num_val(r.get("after_release_actual")),
            "forecast": opt_num_val(r.get("consensus_estimate")),
            "prior": opt_num_val(r.get("prior_release_actual")),
            "tier": econ_tier(raw_name, &c),
        }));
    }
    let mut groups: HashMap<String, Vec<Value>> = HashMap::new();
    for e in uniq.into_values() {
        let k = format!("{}|{}|{}", e["c"].as_str().unwrap_or(""), e["name"].as_str().unwrap_or(""), e["period"].as_str().unwrap_or(""));
        groups.entry(k).or_default().push(e);
    }
    let today = now.div_euclid(DAY_SEC) * DAY_SEC;
    let mut out = Vec::new();
    for (_, mut g) in groups {
        if g.len() < 3 || !g.iter().all(|e| e["t"].as_i64().unwrap_or(0) % DAY_SEC == 0) {
            out.extend(g);
            continue;
        }
        g.sort_by_key(|e| e["t"].as_i64().unwrap_or(0));
        if let Some(found) = g.iter().find(|e| !e["actual"].is_null()) {
            out.push(found.clone());
        } else {
            let mut chosen = g.iter().find(|e| e["t"].as_i64().unwrap_or(0) >= today).or_else(|| g.last()).unwrap().clone();
            chosen.as_object_mut().unwrap().insert("tbc".into(), json!(true));
            out.push(chosen);
        }
    }
    out.sort_by_key(|e| e["t"].as_i64().unwrap_or(0));
    out
}

pub struct CalendarService {
    http: reqwest::Client,
    yahoo: Arc<YahooService>,
    markets: Arc<MarketsService>,
    fomc_cache: RwLock<(i64, Vec<Value>)>,
    intl_cache: RwLock<(i64, Vec<Value>)>,
    cal_cache: RwLock<(i64, Option<Value>)>,
}

impl CalendarService {
    pub fn new(http: reqwest::Client, yahoo: Arc<YahooService>, markets: Arc<MarketsService>) -> Arc<Self> {
        Arc::new(Self {
            http,
            yahoo,
            markets,
            fomc_cache: RwLock::new((0, Vec::new())),
            intl_cache: RwLock::new((0, Vec::new())),
            cal_cache: RwLock::new((0, None)),
        })
    }

    async fn yahoo_calendar(&self, entity_id_type: &str, include_fields: &[&str], operands: &[Value], sort_field: &str, sort_type: &str, offset: usize) -> Result<Vec<Value>, ApiError> {
        for attempt in 0..2 {
            let sess = self.yahoo.get_yahoo_session(attempt > 0).await?;
            let url = format!(
                "https://query1.finance.yahoo.com/v1/finance/visualization?lang=en-US&region=US&crumb={}",
                urlencoding::encode(&sess.crumb)
            );
            let r = self
                .http
                .post(&url)
                .header("User-Agent", USER_AGENT)
                .header("Cookie", &sess.cookie)
                .json(&json!({
                    "entityIdType": entity_id_type,
                    "includeFields": include_fields,
                    "sortField": sort_field,
                    "sortType": sort_type,
                    "offset": offset,
                    "size": 250,
                    "query": { "operator": "and", "operands": operands },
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
                return Err(ApiError::bad_gateway(format!("Yahoo calendar HTTP {st}")));
            }
            let j: Value = r.json().await.map_err(|e| ApiError::bad_gateway(e.to_string()))?;
            let Some(doc) = j.get("finance").and_then(|f| f.get("result")).and_then(|r| r.get(0)).and_then(|x| x.get("documents")).and_then(|d| d.get(0)) else {
                return Ok(Vec::new());
            };
            let cols: Vec<String> = doc.get("columns").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|c| c.get("id").and_then(|s| s.as_str()).map(|x| x.to_string())).collect()).unwrap_or_default();
            let mut rows_out = Vec::new();
            for row in doc.get("rows").and_then(|v| v.as_array()).into_iter().flatten() {
                let Some(arr) = row.as_array() else { continue; };
                let mut m = serde_json::Map::new();
                for (i, c) in cols.iter().enumerate() {
                    if let Some(val) = arr.get(i) {
                        m.insert(c.clone(), val.clone());
                    }
                }
                rows_out.push(Value::Object(m));
            }
            return Ok(rows_out);
        }
        Err(ApiError::bad_gateway("Yahoo calendar failed"))
    }

    async fn fomc_decisions(&self) -> Vec<Value> {
        if now_ms() - self.fomc_cache.read().await.0 < 24 * 3600 * 1000 {
            return self.fomc_cache.read().await.1.clone();
        }
        if let Ok(r) = self.http.get("https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm").header("User-Agent", USER_AGENT).timeout(Duration::from_secs(15)).send().await {
            if r.status().is_success() {
                if let Ok(html) = r.text().await {
                    let events = parse_fomc(&html);
                    if !events.is_empty() {
                        *self.fomc_cache.write().await = (now_ms(), events.clone());
                        return events;
                    }
                }
            }
        }
        self.fomc_cache.write().await.0 = now_ms() - 23 * 3600 * 1000;
        self.fomc_cache.read().await.1.clone()
    }

    pub async fn calendar(&self) -> Result<Value, ApiError> {
        if let Some(ref body) = self.cal_cache.read().await.1 {
            if now_ms() - self.cal_cache.read().await.0 < 60_000 {
                return Ok(body.clone());
            }
        }
        let day_iso = |d: i64| {
            let dt = Utc.timestamp_opt(now_sec() + d * DAY_SEC, 0).single().unwrap();
            dt.format("%Y-%m-%d").to_string()
        };
        let range = vec![
            json!({ "operator": "gte", "operands": ["startdatetime", day_iso(-2)] }),
            json!({ "operator": "lte", "operands": ["startdatetime", day_iso(9)] }),
        ];
        const ECON_FIELDS: &[&str] = &["econ_release", "country_code", "startdatetime", "period", "after_release_actual", "consensus_estimate", "prior_release_actual", "originally_reported_actual"];
        const EARN_FIELDS: &[&str] = &["ticker", "companyshortname", "startdatetime", "startdatetimetype", "epsestimate", "epsactual", "epssurprisepct", "intradaymarketcap"];

        let mut econ_rows = Vec::new();
        let mut econ_ok = true;
        for off in (0..1500).step_by(250) {
            match self.yahoo_calendar("economic_event", ECON_FIELDS, &range, "startdatetime", "ASC", off).await {
                Ok(page) => {
                    let len = page.len();
                    econ_rows.extend(page);
                    if len < 250 { break; }
                }
                Err(_) => {
                    if econ_rows.is_empty() { econ_ok = false; }
                    break;
                }
            }
        }
        let mut earn_ops = range.clone();
        earn_ops.push(json!({ "operator": "eq", "operands": ["region", "us"] }));
        let earn_res = self.yahoo_calendar("sp_earnings", EARN_FIELDS, &earn_ops, "intradaymarketcap", "DESC", 0).await;
        if !econ_ok && earn_res.is_err() {
            return Err(ApiError::bad_gateway("Couldn't load the calendar"));
        }

        let fomc = self.fomc_decisions().await;
        let from = now_sec() - 2 * DAY_SEC;
        let to = now_sec() + 9 * DAY_SEC;
        let fed: Vec<Value> = fomc
            .iter()
            .filter(|e| e["t"].as_i64().is_some_and(|t| t >= from && t <= to))
            .map(|e| {
                let mut m = e.as_object().cloned().unwrap_or_default();
                m.insert("c".into(), json!("US"));
                Value::Object(m)
            })
            .collect();

        let has_fomc = !fomc.is_empty();
        let mut econ = shape_econ(&econ_rows, now_sec());
        if has_fomc {
            econ.retain(|e| {
                let c = e["c"].as_str().unwrap_or("");
                let name = e["name"].as_str().unwrap_or("").to_ascii_lowercase();
                !(c == "US" && (name.contains("fomc") || name.contains("fed funds")))
            });
        }
        econ.extend(fed);
        econ.sort_by_key(|e| e["t"].as_i64().unwrap_or(0));

        let listed: Option<HashSet<String>> = self.markets.load_universe("us-stocks").await.ok().map(|u| {
            u.rows.iter().filter_map(|r| r.get("s").and_then(|v| v.as_str()).map(|s| s.to_string())).collect()
        });
        let mut us_earnings = Vec::new();
        if let Ok(raw_earn) = earn_res {
            let mut seen = HashSet::new();
            for r in raw_earn {
                let Some(s) = r.get("ticker").and_then(|v| v.as_str()) else { continue; };
                if seen.contains(s) || listed.as_ref().is_some_and(|l| !l.contains(s)) {
                    continue;
                }
                let cap = r.get("intradaymarketcap").and_then(|v| v.as_f64()).unwrap_or(0.0);
                if cap < 1e9 { continue; }
                let Some(t) = r.get("startdatetime").and_then(|v| v.as_str()).and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok()).map(|d| d.timestamp()) else {
                    continue;
                };
                seen.insert(s.to_string());
                let when = match r.get("startdatetimetype").and_then(|v| v.as_str()) {
                    Some("BMO") => Value::String("bmo".into()),
                    Some("AMC") => Value::String("amc".into()),
                    _ => Value::Null,
                };
                us_earnings.push(json!({
                    "t": t,
                    "s": s,
                    "n": r.get("companyshortname").and_then(|v| v.as_str()).unwrap_or(""),
                    "when": when,
                    "est": opt_num_val(r.get("epsestimate")),
                    "act": opt_num_val(r.get("epsactual")),
                    "surprise": opt_num_val(r.get("epssurprisepct")),
                    "m": cap,
                    "c": "US",
                }));
            }
            us_earnings.truncate(250);
        }
        let intl = self.intl_earnings(&range, EARN_FIELDS).await;
        us_earnings.extend(intl);
        us_earnings.sort_by(|a, b| {
            a["t"].as_i64().unwrap_or(0).cmp(&b["t"].as_i64().unwrap_or(0))
                .then_with(|| b["m"].as_f64().unwrap_or(0.0).total_cmp(&a["m"].as_f64().unwrap_or(0.0)))
        });

        let body = json!({
            "updated": now_ms(),
            "econ": econ,
            "earnings": us_earnings,
        });
        *self.cal_cache.write().await = (now_ms(), Some(body.clone()));
        Ok(body)
    }

    async fn intl_earnings(&self, range: &[Value], fields: &[&str]) -> Vec<Value> {
        if now_ms() - self.intl_cache.read().await.0 < 15 * 60 * 1000 {
            return self.intl_cache.read().await.1.clone();
        }
        let fx = self.markets.fx_rates().await;
        let us = self.markets.get_us_countries().await;
        let mut by_code: HashMap<&'static str, Vec<Value>> = HashMap::new();
        for &code in MARKET_ORDER {
            let Some(mk) = market_config(code) else { continue; };
            let mut ops = range.to_vec();
            ops.push(on_exchanges_query(mk.ex));
            if let Ok(rows) = self.yahoo_calendar("sp_earnings", fields, &ops, "intradaymarketcap", "DESC", 0).await {
                let mut seen_s = HashSet::new();
                let mut seen_k = HashSet::new();
                let mut out = Vec::new();
                for r in rows {
                    let s = r.get("ticker").and_then(|v| v.as_str()).unwrap_or("");
                    let n = r.get("companyshortname").and_then(|v| v.as_str()).unwrap_or("");
                    let k = company_key(n);
                    if s.is_empty() || k.is_empty() || seen_s.contains(s) || seen_k.contains(&k) || market_skip_matches(mk, s) || crate::markets::is_foreign(n, code, us.as_deref()) {
                        continue;
                    }
                    let cap_raw = r.get("intradaymarketcap").and_then(|v| v.as_f64()).unwrap_or(0.0);
                    let Some(m) = crate::markets::to_usd(cap_raw, Some(mk.cur), &fx) else { continue; };
                    if m < 1e9 { continue; }
                    let Some(t) = r.get("startdatetime").and_then(|v| v.as_str()).and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok()).map(|d| d.timestamp()) else {
                        continue;
                    };
                    seen_s.insert(s.to_string());
                    seen_k.insert(k.clone());
                    out.push(json!({
                        "t": t, "s": s, "n": n, "when": Value::Null,
                        "est": opt_num_val(r.get("epsestimate")),
                        "act": opt_num_val(r.get("epsactual")),
                        "surprise": opt_num_val(r.get("epssurprisepct")),
                        "m": m, "c": code, "k": k,
                    }));
                }
                by_code.insert(code, out);
            }
        }
        let merged: Vec<Value> = merge_markets(&by_code, us.as_deref())
            .into_iter()
            .map(|mut v| {
                if let Some(o) = v.as_object_mut() { o.remove("k"); }
                v
            })
            .collect();
        *self.intl_cache.write().await = (now_ms(), merged.clone());
        merged
    }
}
