use crate::types::{gzip_bytes, now_ms, round_sig, ApiError, BOT_UA, USER_AGENT};
use crate::yahoo::YahooService;
use chrono::{TimeZone, Utc};
use chrono_tz::Tz;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::RwLock;

pub const RISK_FREE: f64 = 0.04;
pub const YAHOO_TTL_MS: i64 = 60 * 1000;
pub const DERIBIT_TTL_MS: i64 = 15 * 1000;
const UNUSUAL_RATIO: f64 = 2.0;
const DAY_SEC: f64 = 86_400.0;
const YEAR_SEC: f64 = 365.0 * DAY_SEC;
const MIN_T: f64 = 1.0 / (365.0 * 24.0);

#[derive(Debug, Clone)]
pub enum OptionsSourceQuery {
    Yahoo { full: String, ticker: String, expiry: Option<i64> },
    Deribit { full: String, currency: String, expiry: Option<i64> },
    NoneMsg { full: String, none: String },
}

pub fn crypto_base(pair: &str) -> String {
    let mut s = pair;
    if let Some((lhs, rhs)) = s.rsplit_once('_') {
        if !rhs.is_empty() && rhs.bytes().all(|b| b.is_ascii_digit()) {
            s = lhs;
        }
    }
    const QUOTES: &[&str] = &[
        "FDUSD", "USDT", "USDC", "BUSD", "TUSD", "USDP", "DAI", "USD", "EUR", "GBP", "TRY", "BRL", "JPY",
    ];
    for q in QUOTES {
        if let Some(stem) = s.strip_suffix(q) {
            let clean = stem.trim_end_matches(&['-', '/', '_'][..]);
            if !clean.is_empty() {
                return clean.to_string();
            }
        }
    }
    pair.to_string()
}

pub fn parse_options_query(symbol: Option<&str>, expiry: Option<&str>) -> Result<OptionsSourceQuery, ApiError> {
    let raw = symbol.unwrap_or("").trim().to_ascii_uppercase();
    if raw.is_empty() {
        return Err(ApiError::bad_request("bad symbol"));
    }
    let (src, ticker) = if let Some((l, r)) = raw.split_once(':') {
        if !(2..=10).contains(&l.len()) || !l.bytes().all(|b| b.is_ascii_uppercase()) {
            return Err(ApiError::bad_request("bad symbol"));
        }
        (l, r)
    } else {
        ("YAHOO", raw.as_str())
    };
    let valid_ticker = !ticker.is_empty()
        && ticker.len() <= 25
        && ticker
            .strip_prefix('^')
            .unwrap_or(ticker)
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'=' | b'-'));
    if !valid_ticker {
        return Err(ApiError::bad_request("bad symbol"));
    }
    let exp = if let Some(es) = expiry.filter(|s| !s.is_empty()) {
        if es.len() > 12 || !es.bytes().all(|b| b.is_ascii_digit()) {
            return Err(ApiError::bad_request("bad expiry"));
        }
        Some(es.parse::<i64>().map_err(|_| ApiError::bad_request("bad expiry"))?)
    } else {
        None
    };

    let full = format!("{src}:{ticker}");
    if src == "YAHOO" {
        if ticker == "BTC-USD" {
            return Ok(OptionsSourceQuery::Deribit { full, currency: "BTC".into(), expiry: exp });
        }
        if ticker == "ETH-USD" {
            return Ok(OptionsSourceQuery::Deribit { full, currency: "ETH".into(), expiry: exp });
        }
        return Ok(OptionsSourceQuery::Yahoo { full, ticker: ticker.into(), expiry: exp });
    }
    if !matches!(src, "BINANCE" | "BINANCEF" | "COINBASE" | "BYBIT" | "BYBITF" | "OKX" | "OKXF") {
        return Err(ApiError::bad_request("unknown source"));
    }
    let base = crypto_base(ticker);
    if base == "BTC" || base == "ETH" {
        Ok(OptionsSourceQuery::Deribit { full, currency: base, expiry: exp })
    } else {
        Ok(OptionsSourceQuery::NoneMsg {
            full,
            none: format!("Deribit lists options on Bitcoin and Ether only, so {base} has none here."),
        })
    }
}

pub fn norm_cdf(x: f64) -> f64 {
    let z = x.abs();
    let mut c = 0.0;
    if z <= 37.0 {
        let e = (-z * z / 2.0).exp();
        if z < 7.07106781186547 {
            let mut n = 3.52624965998911e-2 * z + 0.700383064443688;
            n = n * z + 6.37396220353165;
            n = n * z + 33.912866078383;
            n = n * z + 112.079291497871;
            n = n * z + 221.213596169931;
            n = n * z + 220.206867912376;
            let mut d = 8.83883476483184e-2 * z + 1.75566716318264;
            d = d * z + 16.064177579207;
            d = d * z + 86.7807322029461;
            d = d * z + 296.564248779674;
            d = d * z + 637.333633378831;
            d = d * z + 793.826512519948;
            d = d * z + 440.413735824752;
            c = (e * n) / d;
        } else {
            let mut b = z + 0.65;
            b = z + 4.0 / b;
            b = z + 3.0 / b;
            b = z + 2.0 / b;
            b = z + 1.0 / b;
            c = e / b / 2.506628274631;
        }
    }
    if x > 0.0 { 1.0 - c } else { c }
}

fn norm_pdf(x: f64) -> f64 {
    (-x * x / 2.0).exp() / (2.0 * std::f64::consts::PI).sqrt()
}

pub struct BsGreeks {
    pub price: f64,
    pub delta: f64,
    pub gamma: f64,
    pub theta: f64,
    pub vega: f64,
}

pub fn black_scholes(call: bool, s: f64, k: f64, t: f64, r: f64, iv: f64) -> Option<BsGreeks> {
    if !(s > 0.0 && k > 0.0 && t > 0.0 && iv > 0.0) {
        return None;
    }
    let sq = t.sqrt();
    let v = iv * sq;
    let d1 = ((s / k).ln() + (r + iv * iv / 2.0) * t) / v;
    let d2 = d1 - v;
    let disc = (-r * t).exp();
    let pdf = norm_pdf(d1);
    let price = if call {
        s * norm_cdf(d1) - k * disc * norm_cdf(d2)
    } else {
        k * disc * norm_cdf(-d2) - s * norm_cdf(-d1)
    };
    let theta_year = -(s * pdf * iv) / (2.0 * sq)
        + if call { -r * k * disc * norm_cdf(d2) } else { r * k * disc * norm_cdf(-d2) };
    Some(BsGreeks {
        price,
        delta: if call { norm_cdf(d1) } else { norm_cdf(d1) - 1.0 },
        gamma: pdf / (s * v),
        theta: theta_year / 365.0,
        vega: (s * pdf * sq) / 100.0,
    })
}

pub fn implied_vol(call: bool, s: f64, k: f64, t: f64, r: f64, price: f64) -> Option<f64> {
    if !(price > 0.0 && s > 0.0 && k > 0.0 && t > 0.0) {
        return None;
    }
    let disc = (-r * t).exp();
    let intrinsic = if call { (s - k * disc).max(0.0) } else { (k * disc - s).max(0.0) };
    let cap = if call { s } else { k * disc };
    if price <= intrinsic || price >= cap {
        return None;
    }
    let at = |iv: f64| black_scholes(call, s, k, t, r, iv).map(|g| g.price).unwrap_or(0.0);
    let (mut lo, mut hi) = (1e-4, 5.0);
    if at(hi) < price || at(lo) > price {
        return None;
    }
    for _ in 0..100 {
        if hi - lo <= 1e-7 {
            break;
        }
        let mid = (lo + hi) / 2.0;
        if at(mid) > price {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    Some((lo + hi) / 2.0)
}

fn yahoo_expires_at(t: i64) -> i64 {
    let est = t + 21 * 3600;
    if let (Some(dt), Ok(ny)) = (Utc.timestamp_opt(est, 0).single(), "America/New_York".parse::<Tz>()) {
        use chrono::Timelike;
        let h = dt.with_timezone(&ny).hour() as i64;
        return est - (h - 16) * 3600;
    }
    est
}

fn pick_expiry(expiries: &[(i64, i64)], want: Option<i64>, now_ms: i64) -> Option<i64> {
    if expiries.is_empty() {
        return None;
    }
    if let Some(w) = want {
        if let Some(from) = expiries.iter().position(|&(t, _)| t >= w) {
            if let Some(&(t, _)) = expiries[from..].iter().find(|&&(_, at)| at * 1000 > now_ms) {
                return Some(t);
            }
        }
        if expiries.iter().any(|&(t, _)| t == w) {
            return Some(w);
        }
        if let Some(&(t, _)) = expiries.iter().find(|&&(t, _)| t >= w) {
            return Some(t);
        }
        return expiries.last().map(|&(t, _)| t);
    }
    expiries
        .iter()
        .find(|&&(_, at)| at * 1000 > now_ms)
        .or_else(|| expiries.first())
        .map(|&(t, _)| t)
}

fn parse_deribit_name(name: &str) -> Option<(String, i64, f64, bool)> {
    let parts: Vec<&str> = name.split('-').collect();
    if parts.len() != 4 {
        return None;
    }
    let base = parts[0];
    let date_s = parts[1];
    let strike: f64 = parts[2].replace('d', ".").parse().ok()?;
    let call = match parts[3] {
        "C" => true,
        "P" => false,
        _ => return None,
    };
    if date_s.len() < 6 {
        return None;
    }
    let yr: i32 = 2000 + date_s[date_s.len() - 2..].parse::<i32>().ok()?;
    let mon_s = &date_s[date_s.len() - 5..date_s.len() - 2];
    let day: u32 = date_s[..date_s.len() - 5].parse().ok()?;
    let mon = match mon_s {
        "JAN" => 1, "FEB" => 2, "MAR" => 3, "APR" => 4, "MAY" => 5, "JUN" => 6,
        "JUL" => 7, "AUG" => 8, "SEP" => 9, "OCT" => 10, "NOV" => 11, "DEC" => 12,
        _ => return None,
    };
    let at = Utc.with_ymd_and_hms(yr, mon, day, 8, 0, 0).single()?.timestamp();
    Some((base.to_string(), at, strike, call))
}

#[derive(Clone)]
struct RawContract {
    symbol: String,
    last: Option<f64>,
    bid: Option<f64>,
    ask: Option<f64>,
    mark: Option<f64>,
    change: Option<f64>,
    volume: f64,
    oi: f64,
    iv_quoted: Option<f64>,
    traded: Option<i64>,
}

#[derive(Clone)]
struct NormalizedChain {
    source: String,
    symbol: String,
    delayed: bool,
    underlying: Value,
    forward: Option<f64>,
    spot_price: f64,
    expiries: Vec<(i64, i64)>,
    expiry: i64,
    expires_at: i64,
    multiplier: i64,
    unit: String,
    rows: Vec<(f64, Option<RawContract>, Option<RawContract>)>,
    none: Option<String>,
}

fn opt_pos(v: Option<&Value>) -> Option<f64> {
    v.and_then(|x| x.as_f64()).filter(|&n| n.is_finite() && n > 0.0)
}
fn opt_num(v: Option<&Value>) -> Option<f64> {
    v.and_then(|x| x.as_f64()).filter(|n| n.is_finite())
}
fn opt_cnt(v: Option<&Value>) -> f64 {
    opt_pos(v).unwrap_or(0.0)
}

fn normalize_yahoo_chain(json: &Value, symbol: &str, now_ms: i64) -> NormalizedChain {
    let ticker = symbol.strip_prefix("YAHOO:").unwrap_or(symbol);
    let res = json
        .get("optionChain")
        .and_then(|o| o.get("result"))
        .and_then(|a| a.get(0));
    let exps: Vec<(i64, i64)> = res
        .and_then(|r| r.get("expirationDates"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            let mut v: Vec<i64> = arr.iter().filter_map(|x| x.as_i64()).collect();
            v.sort();
            v.into_iter().map(|t| (t, yahoo_expires_at(t))).collect()
        })
        .unwrap_or_default();
    if res.is_none() || exps.is_empty() {
        let short = res
            .and_then(|r| r.get("quote"))
            .and_then(|q| q.get("shortName"))
            .and_then(|s| s.as_str());
        let what = if let Some(s) = short { format!("{ticker} ({s})") } else { ticker.to_string() };
        return NormalizedChain {
            source: "yahoo".into(),
            symbol: symbol.into(),
            delayed: true,
            underlying: json!({}),
            forward: None,
            spot_price: 0.0,
            expiries: Vec::new(),
            expiry: 0,
            expires_at: 0,
            multiplier: 100,
            unit: "shares".into(),
            rows: Vec::new(),
            none: Some(format!("{what} has no listed options here. Options cover US-listed stocks and ETFs (Yahoo) and Bitcoin and Ether (Deribit).")),
        };
    }
    let res = res.unwrap();
    let q = res.get("quote").cloned().unwrap_or_else(|| json!({}));
    let page = res.get("options").and_then(|a| a.get(0)).cloned().unwrap_or_else(|| json!({}));
    let expiry = page
        .get("expirationDate")
        .and_then(|v| v.as_i64())
        .or_else(|| pick_expiry(&exps, None, now_ms))
        .unwrap_or(exps[0].0);

    let mut by: std::collections::BTreeMap<i64, (f64, Option<RawContract>, Option<RawContract>)> = std::collections::BTreeMap::new();
    let parse_c = |o: &Value| RawContract {
        symbol: o.get("contractSymbol").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        last: opt_pos(o.get("lastPrice")),
        bid: opt_pos(o.get("bid")),
        ask: opt_pos(o.get("ask")),
        mark: None,
        change: opt_num(o.get("change")),
        volume: opt_cnt(o.get("volume")),
        oi: opt_cnt(o.get("openInterest")),
        iv_quoted: opt_num(o.get("impliedVolatility")),
        traded: o.get("lastTradeDate").and_then(|v| v.as_i64()),
    };
    for (arr_key, is_call) in [("calls", true), ("puts", false)] {
        if let Some(arr) = page.get(arr_key).and_then(|v| v.as_array()) {
            for o in arr {
                let Some(k) = opt_pos(o.get("strike")) else { continue; };
                if o.get("contractSymbol").and_then(|v| v.as_str()).is_none_or(|s| s.is_empty()) {
                    continue;
                }
                let k_key = (k * 1e6).round() as i64;
                let entry = by.entry(k_key).or_insert((k, None, None));
                if is_call {
                    entry.1 = Some(parse_c(o));
                } else {
                    entry.2 = Some(parse_c(o));
                }
            }
        }
    }
    let price = opt_num(q.get("regularMarketPrice")).unwrap_or(0.0);
    let underlying = json!({
        "symbol": res.get("underlyingSymbol").or_else(|| q.get("symbol")).and_then(|v| v.as_str()).unwrap_or(ticker),
        "name": q.get("longName").or_else(|| q.get("shortName")).and_then(|v| v.as_str()).unwrap_or(ticker),
        "price": opt_num(q.get("regularMarketPrice")),
        "currency": q.get("currency").and_then(|v| v.as_str()).unwrap_or("USD"),
        "change": opt_num(q.get("regularMarketChangePercent")),
        "marketState": q.get("marketState").and_then(|v| v.as_str()),
    });
    NormalizedChain {
        source: "yahoo".into(),
        symbol: symbol.into(),
        delayed: true,
        underlying,
        forward: None,
        spot_price: price,
        expiries: exps,
        expiry,
        expires_at: yahoo_expires_at(expiry),
        multiplier: 100,
        unit: "shares".into(),
        rows: by.into_values().collect(),
        none: None,
    }
}

fn normalize_deribit_chain(json: &Value, currency: &str, symbol: &str, expiry: Option<i64>, now_ms: i64) -> Result<NormalizedChain, ApiError> {
    let mut by_exp: std::collections::BTreeMap<i64, Vec<(f64, bool, Value)>> = std::collections::BTreeMap::new();
    let mut index: Option<f64> = None;
    for x in json.get("result").and_then(|v| v.as_array()).into_iter().flatten() {
        let Some(name) = x.get("instrument_name").and_then(|v| v.as_str()) else { continue; };
        let Some((base, at, strike, call)) = parse_deribit_name(name) else { continue; };
        if base != currency || at * 1000 <= now_ms {
            continue;
        }
        by_exp.entry(at).or_default().push((strike, call, x.clone()));
        if index.is_none() {
            index = opt_pos(x.get("estimated_delivery_price"));
        }
    }
    if by_exp.is_empty() {
        return Err(ApiError::bad_gateway(format!("Deribit returned no {currency} options")));
    }
    let expiries: Vec<(i64, i64)> = by_exp.keys().map(|&t| (t, t)).collect();
    let sel = pick_expiry(&expiries, expiry, now_ms).unwrap_or(expiries[0].0);
    let items = &by_exp[&sel];
    let mut fwds: Vec<f64> = items
        .iter()
        .filter_map(|(_, _, x)| opt_pos(x.get("underlying_price")))
        .collect();
    fwds.sort_by(|a, b| a.total_cmp(b));
    let forward = if fwds.is_empty() { index } else { Some(fwds[fwds.len() >> 1]) };
    let mut by: std::collections::BTreeMap<i64, (f64, Option<RawContract>, Option<RawContract>)> = std::collections::BTreeMap::new();
    for (strike, is_call, x) in items {
        let u = opt_pos(x.get("underlying_price")).or(forward);
        let usd = |v: Option<&Value>| match (opt_pos(v), u) {
            (Some(val), Some(uv)) => round_sig(Some(val * uv), 6),
            _ => None,
        };
        let c = RawContract {
            symbol: x.get("instrument_name").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            last: usd(x.get("last")),
            bid: usd(x.get("bid_price")),
            ask: usd(x.get("ask_price")),
            mark: usd(x.get("mark_price")),
            change: opt_num(x.get("price_change")),
            volume: opt_cnt(x.get("volume")),
            oi: opt_cnt(x.get("open_interest")),
            iv_quoted: opt_pos(x.get("mark_iv")).map(|v| v / 100.0),
            traded: None,
        };
        let k_key = (*strike * 1e6).round() as i64;
        let entry = by.entry(k_key).or_insert((*strike, None, None));
        if *is_call {
            entry.1 = Some(c);
        } else {
            entry.2 = Some(c);
        }
    }
    let spot = forward.or(index).unwrap_or(0.0);
    let cname = if currency == "BTC" { "Bitcoin" } else { "Ether" };
    Ok(NormalizedChain {
        source: "deribit".into(),
        symbol: symbol.into(),
        delayed: false,
        underlying: json!({
            "symbol": currency,
            "name": cname,
            "price": index.or(forward),
            "forward": forward,
            "currency": "USD",
        }),
        forward,
        spot_price: spot,
        expiries,
        expiry: sel,
        expires_at: sel,
        multiplier: 1,
        unit: currency.into(),
        rows: by.into_values().collect(),
        none: None,
    })
}

fn mid_of(c: &RawContract) -> Option<f64> {
    let (b, a) = (c.bid?, c.ask?);
    if b > 0.0 && a > 0.0 && a >= b {
        Some((b + a) / 2.0)
    } else {
        None
    }
}

fn analyze_chain(chain: &NormalizedChain, updated_ms: i64, now_ms: i64) -> Value {
    let r = if chain.source == "deribit" { 0.0 } else { RISK_FREE };
    let s = chain.forward.unwrap_or(chain.spot_price);
    let years = ((chain.expires_at as f64) * 1000.0 - now_ms as f64) / 1000.0 / YEAR_SEC;
    let t = years.max(MIN_T);
    let mut quoted = 0usize;

    let mut cv = 0.0;
    let mut pv = 0.0;
    let mut co = 0.0;
    let mut po = 0.0;
    let mut analyzed_rows = Vec::with_capacity(chain.rows.len());
    let mut atm_candidate: Option<(f64, bool, Option<f64>, Option<f64>, Option<f64>, Option<f64>)> = None;

    for (strike, call_opt, put_opt) in &chain.rows {
        let mut build_contract = |c_opt: Option<&RawContract>, call: bool| -> (Value, Option<f64>, Option<f64>) {
            let Some(c) = c_opt else { return (Value::Null, None, None); };
            let mid = mid_of(c);
            if mid.is_some() {
                quoted += 1;
            }
            let iv = if s > 0.0 {
                if chain.source == "deribit" {
                    c.iv_quoted.filter(|&v| v > 0.0).or_else(|| c.mark.and_then(|m| implied_vol(call, s, *strike, t, r, m)))
                } else if let Some(m) = mid {
                    c.iv_quoted.filter(|&v| (0.02..=5.0).contains(&v)).or_else(|| implied_vol(call, s, *strike, t, r, m))
                } else if let Some(last) = c.last.filter(|&l| l > 0.0) {
                    let then_t = c.traded
                        .filter(|&tr| tr > 0 && tr * 1000 < now_ms && chain.expires_at > tr)
                        .map(|tr| ((chain.expires_at - tr) as f64 / YEAR_SEC).max(MIN_T))
                        .unwrap_or(t);
                    implied_vol(call, s, *strike, then_t, r, last)
                } else {
                    None
                }
            } else {
                None
            };
            let g = iv.and_then(|v| black_scholes(call, s, *strike, t, r, v));
            let iv_sig = round_sig(iv, 4);
            let best_px = mid.or(c.mark).or(c.last);
            let val = json!({
                "symbol": c.symbol,
                "last": c.last,
                "bid": c.bid,
                "ask": c.ask,
                "mark": c.mark,
                "change": c.change,
                "volume": c.volume,
                "oi": c.oi,
                "traded": c.traded,
                "mid": round_sig(mid, 6),
                "iv": iv_sig,
                "itm": if s > 0.0 { if call { *strike < s } else { *strike > s } } else { false },
                "delta": round_sig(g.as_ref().map(|x| x.delta), 4),
                "gamma": round_sig(g.as_ref().map(|x| x.gamma), 4),
                "theta": round_sig(g.as_ref().map(|x| x.theta), 4),
                "vega": round_sig(g.as_ref().map(|x| x.vega), 4),
            });
            (val, iv_sig, best_px)
        };

        if let Some(c) = call_opt {
            cv += c.volume;
            co += c.oi;
        }
        if let Some(p) = put_opt {
            pv += p.volume;
            po += p.oi;
        }
        let both = call_opt.is_some() && put_opt.is_some();
        let (call_v, call_iv, call_px) = build_contract(call_opt.as_ref(), true);
        let (put_v, put_iv, put_px) = build_contract(put_opt.as_ref(), false);
        let take_atm = match &atm_candidate {
            None => true,
            Some((best_k, best_both, _, _, _, _)) => {
                (both && !best_both) || (both == *best_both && (*strike - s).abs() < (best_k - s).abs())
            }
        };
        if take_atm {
            atm_candidate = Some((*strike, both, call_iv, put_iv, call_px, put_px));
        }
        analyzed_rows.push(json!({ "strike": strike, "call": call_v, "put": put_v }));
    }

    let oi_missing = (co + po) == 0.0;
    let max_pain = if oi_missing {
        None
    } else {
        let mut best_k = None;
        let mut best_pay = f64::INFINITY;
        for (at_k, _, _) in &chain.rows {
            let mut pay = 0.0;
            for (k, c, p) in &chain.rows {
                if let Some(c) = c {
                    if *at_k > *k {
                        pay += c.oi * (*at_k - *k);
                    }
                }
                if let Some(p) = p {
                    if *at_k < *k {
                        pay += p.oi * (*k - *at_k);
                    }
                }
            }
            if pay < best_pay {
                best_pay = pay;
                best_k = Some(*at_k);
            }
        }
        best_k
    };

    let (atm_strike, _, c_iv, p_iv, c_px, p_px) = atm_candidate.unwrap_or((0.0, false, None, None, None, None));
    let ivs: Vec<f64> = [c_iv, p_iv].into_iter().flatten().filter(|&v| v > 0.0).collect();
    let atm_iv = if ivs.is_empty() { None } else { Some(ivs.iter().sum::<f64>() / ivs.len() as f64) };
    let straddle = c_px.zip(p_px).map(|(c, p)| c + p);
    let sigma = atm_iv.filter(|_| s > 0.0 && t > 0.0).map(|iv| s * iv * t.sqrt());

    let min_vol = if chain.source == "deribit" {
        if chain.unit == "ETH" { 50.0 } else { 5.0 }
    } else {
        100.0
    };
    let mut unusual = Vec::new();
    if !oi_missing {
        for r in &analyzed_rows {
            let strike = r["strike"].as_f64().unwrap_or(0.0);
            for (tp, k) in [("C", "call"), ("P", "put")] {
                let Some(c) = r.get(k).filter(|v| !v.is_null()) else { continue; };
                let vol = c["volume"].as_f64().unwrap_or(0.0);
                let oi = c["oi"].as_f64().unwrap_or(0.0);
                if vol < min_vol || vol < UNUSUAL_RATIO * oi {
                    continue;
                }
                let ratio = if oi > 0.0 { Some(vol / oi) } else { None };
                unusual.push((ratio.unwrap_or(f64::INFINITY), vol, json!({
                    "symbol": c["symbol"],
                    "type": tp,
                    "strike": strike,
                    "volume": vol,
                    "oi": oi,
                    "ratio": ratio,
                    "last": c["last"],
                    "iv": c["iv"],
                })));
            }
        }
        unusual.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| b.1.total_cmp(&a.1)));
        unusual.truncate(15);
    }

    let expiries_json: Vec<Value> = chain.expiries.iter().map(|&(t, at)| json!({ "t": t, "at": at })).collect();
    json!({
        "source": chain.source,
        "symbol": chain.symbol,
        "delayed": chain.delayed,
        "underlying": chain.underlying,
        "expiries": expiries_json,
        "expiry": chain.expiry,
        "expiresAt": chain.expires_at,
        "multiplier": chain.multiplier,
        "unit": chain.unit,
        "updated": updated_ms,
        "rate": r,
        "rows": analyzed_rows,
        "stats": {
            "spot": s,
            "days": round_sig(Some((years * 365.0).max(0.0)), 4),
            "atmStrike": if atm_strike > 0.0 { Some(atm_strike) } else { None },
            "atmIv": round_sig(atm_iv, 4),
            "straddle": round_sig(straddle, 6),
            "straddlePct": straddle.filter(|_| s > 0.0).and_then(|st| round_sig(Some((st / s) * 100.0), 4)),
            "sigmaMove": round_sig(sigma, 6),
            "sigmaPct": sigma.filter(|_| s > 0.0).and_then(|sg| round_sig(Some((sg / s) * 100.0), 4)),
            "pcVolume": round_sig(if cv > 0.0 { Some(pv / cv) } else { None }, 4),
            "pcOi": round_sig(if co > 0.0 { Some(po / co) } else { None }, 4),
            "callVolume": round_sig(Some(cv), 9),
            "putVolume": round_sig(Some(pv), 9),
            "callOi": round_sig(Some(co), 9),
            "putOi": round_sig(Some(po), 9),
            "maxPain": max_pain,
            "quoted": quoted,
            "oiMissing": oi_missing,
        },
        "unusual": unusual.into_iter().map(|x| x.2).collect::<Vec<_>>(),
    })
}

pub struct OptionsService {
    http: reqwest::Client,
    yahoo: Arc<YahooService>,
    chain_cache: RwLock<HashMap<String, (i64, i64, NormalizedChain)>>,
    body_cache: RwLock<HashMap<String, (i64, Vec<u8>)>>,
}

impl OptionsService {
    pub fn new(http: reqwest::Client, yahoo: Arc<YahooService>) -> Arc<Self> {
        Arc::new(Self {
            http,
            yahoo,
            chain_cache: RwLock::new(HashMap::new()),
            body_cache: RwLock::new(HashMap::new()),
        })
    }

    async fn fetch_yahoo_options(&self, ticker: &str, date: Option<i64>) -> Result<Value, ApiError> {
        for attempt in 0..2 {
            let sess = self.yahoo.get_yahoo_session(attempt > 0).await?;
            let mut url = format!(
                "https://query1.finance.yahoo.com/v7/finance/options/{}?crumb={}",
                urlencoding::encode(ticker),
                urlencoding::encode(&sess.crumb),
            );
            if let Some(d) = date {
                url.push_str(&format!("&date={d}"));
            }
            let r = self
                .http
                .get(&url)
                .header("User-Agent", USER_AGENT)
                .header("Cookie", &sess.cookie)
                .header("Accept", "application/json")
                .timeout(Duration::from_secs(15))
                .send()
                .await
                .map_err(|e| ApiError::bad_gateway(format!("Options fetch failed: {e}")))?;
            let st = r.status().as_u16();
            if (st == 401 || st == 403) && attempt == 0 {
                continue;
            }
            if st == 404 {
                return Ok(json!({ "optionChain": { "result": [] } }));
            }
            if !r.status().is_success() {
                return Err(ApiError::bad_gateway(format!("Couldn't load options from Yahoo (HTTP {st})")));
            }
            return r.json().await.map_err(|e| ApiError::bad_gateway(e.to_string()));
        }
        Err(ApiError::bad_gateway("Couldn't load options from Yahoo"))
    }

    async fn cached_yahoo_page(&self, ticker: &str, full: &str, date: Option<i64>) -> Result<(String, i64, NormalizedChain), ApiError> {
        let key = format!("yahoo:{ticker}:{}", date.map(|d| d.to_string()).unwrap_or_default());
        if let Some((t, ttl, ch)) = self.chain_cache.read().await.get(&key).cloned() {
            if now_ms() - t < ttl {
                return Ok((key, t, ch));
            }
        }
        match self.fetch_yahoo_options(ticker, date).await {
            Ok(j) => {
                let t = now_ms();
                let ch = normalize_yahoo_chain(&j, full, t);
                let mut w = self.chain_cache.write().await;
                if w.len() > 50 {
                    w.clear();
                }
                w.insert(key.clone(), (t, YAHOO_TTL_MS, ch.clone()));
                Ok((key, t, ch))
            }
            Err(e) => {
                if let Some((t, _, ch)) = self.chain_cache.read().await.get(&key).cloned() {
                    return Ok((key, t, ch));
                }
                Err(e)
            }
        }
    }

    pub async fn options_body(&self, symbol: Option<&str>, expiry: Option<&str>) -> Result<Vec<u8>, ApiError> {
        let q = parse_options_query(symbol, expiry)?;
        let now = now_ms();
        let (cache_key, updated_t, chain) = match q {
            OptionsSourceQuery::NoneMsg { full, none } => {
                let raw = serde_json::to_vec(&json!({ "symbol": full, "none": none })).unwrap();
                return Ok(gzip_bytes(&raw).unwrap_or(raw));
            }
            OptionsSourceQuery::Deribit { full, currency, expiry: exp } => {
                let key = format!("deribit:{currency}");
                let (t, chain) = if let Some((t, ttl, ch)) = self.chain_cache.read().await.get(&key).cloned() {
                    if now - t < ttl {
                        (t, ch)
                    } else {
                        self.load_deribit_and_cache(&key, &currency, &full, exp, now).await?
                    }
                } else {
                    self.load_deribit_and_cache(&key, &currency, &full, exp, now).await?
                };
                if exp.is_some() && chain.expiry != exp.unwrap() {
                    // re-normalize for requested expiry from cached json would require raw json; fetch deribit directly or normalize
                    let (_, nt, nch) = self.load_deribit_fresh(&currency, &full, exp, now).await?;
                    (format!("deribit:{full}:{}", nch.expiry), nt, nch)
                } else {
                    (format!("deribit:{full}:{}", chain.expiry), t, chain)
                }
            }
            OptionsSourceQuery::Yahoo { full, ticker, expiry: exp } => {
                if let Some(ex) = exp {
                    let direct = self.cached_yahoo_page(&ticker, &full, Some(ex)).await?;
                    if direct.2.none.is_none() {
                        let want = pick_expiry(&direct.2.expiries, Some(ex), now).unwrap_or(ex);
                        if want == ex {
                            direct
                        } else {
                            self.cached_yahoo_page(&ticker, &full, Some(want)).await?
                        }
                    } else {
                        self.resolve_yahoo_default(&ticker, &full, Some(ex), now).await?
                    }
                } else {
                    self.resolve_yahoo_default(&ticker, &full, None, now).await?
                }
            }
        };

        if let Some(none) = chain.none {
            let raw = serde_json::to_vec(&json!({ "symbol": chain.symbol, "none": none })).unwrap();
            return Ok(gzip_bytes(&raw).unwrap_or(raw));
        }
        if let Some((t, body)) = self.body_cache.read().await.get(&cache_key).cloned() {
            if t == updated_t {
                return Ok(body);
            }
        }
        let analyzed = analyze_chain(&chain, updated_t, now);
        let raw = serde_json::to_vec(&analyzed).unwrap_or_else(|_| b"{}".to_vec());
        let gz = gzip_bytes(&raw).unwrap_or(raw);
        let mut w = self.body_cache.write().await;
        if w.len() > 50 {
            w.clear();
        }
        w.insert(cache_key, (updated_t, gz.clone()));
        Ok(gz)
    }

    async fn load_deribit_fresh(&self, currency: &str, full: &str, exp: Option<i64>, now: i64) -> Result<(String, i64, NormalizedChain), ApiError> {
        let url = format!("https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency={currency}&kind=option");
        let r = self
            .http
            .get(&url)
            .header("User-Agent", BOT_UA)
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| ApiError::bad_gateway(format!("Couldn't load options from Deribit: {e}")))?;
        if !r.status().is_success() {
            return Err(ApiError::bad_gateway(format!("Couldn't load options from Deribit (HTTP {})", r.status())));
        }
        let j: Value = r.json().await.map_err(|e| ApiError::bad_gateway(e.to_string()))?;
        let ch = normalize_deribit_chain(&j, currency, full, exp, now)?;
        Ok((format!("deribit:{currency}"), now_ms(), ch))
    }

    async fn load_deribit_and_cache(&self, key: &str, currency: &str, full: &str, exp: Option<i64>, now: i64) -> Result<(i64, NormalizedChain), ApiError> {
        let (_, t, ch) = self.load_deribit_fresh(currency, full, exp, now).await?;
        let mut w = self.chain_cache.write().await;
        if w.len() > 50 {
            w.clear();
        }
        w.insert(key.to_string(), (t, DERIBIT_TTL_MS, ch.clone()));
        Ok((t, ch))
    }

    async fn resolve_yahoo_default(&self, ticker: &str, full: &str, exp: Option<i64>, now: i64) -> Result<(String, i64, NormalizedChain), ApiError> {
        let base = self.cached_yahoo_page(ticker, full, None).await?;
        if base.2.none.is_some() {
            return Ok(base);
        }
        let want = pick_expiry(&base.2.expiries, exp, now).unwrap_or(base.2.expiry);
        if want == base.2.expiry {
            return Ok(base);
        }
        self.cached_yahoo_page(ticker, full, Some(want)).await
    }
}
