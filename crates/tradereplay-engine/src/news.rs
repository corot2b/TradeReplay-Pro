use crate::markets::{company_key, merge_markets, MarketsService, MARKET_ORDER};
use crate::screener::ScreenerService;
use crate::types::{now_ms, now_sec, ApiError, USER_AGENT};
use crate::yahoo::{YahooService, QUOTE_FIELDS};
use regex::Regex;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::sync::RwLock;

#[derive(Clone)]
pub struct NewsFeed {
    pub id: &'static str,
    pub region: &'static str,
    pub source: &'static str,
    pub url: &'static str,
    pub weight: f64,
    pub topic: Option<&'static str>,
    pub ticker_cats: bool,
}

const FEEDS: &[NewsFeed] = &[
    NewsFeed { id: "cnbc-top", region: "us", source: "CNBC", url: "https://www.cnbc.com/id/100003114/device/rss/rss.html", weight: 1.1, topic: None, ticker_cats: false },
    NewsFeed { id: "cnbc-markets", region: "us", source: "CNBC", url: "https://www.cnbc.com/id/20910258/device/rss/rss.html", weight: 1.1, topic: None, ticker_cats: false },
    NewsFeed { id: "cnbc-earnings", region: "us", source: "CNBC", url: "https://www.cnbc.com/id/15839135/device/rss/rss.html", weight: 1.1, topic: Some("earnings"), ticker_cats: false },
    NewsFeed { id: "marketwatch", region: "us", source: "MarketWatch", url: "https://feeds.content.dowjones.io/public/rss/mw_topstories", weight: 1.0, topic: None, ticker_cats: false },
    NewsFeed { id: "nasdaq", region: "us", source: "Nasdaq", url: "https://www.nasdaq.com/feed/rssoutbound?category=Markets", weight: 0.8, topic: None, ticker_cats: false },
    NewsFeed { id: "investing", region: "us", source: "Investing.com", url: "https://www.investing.com/rss/news.rss", weight: 1.0, topic: None, ticker_cats: false },
    NewsFeed { id: "investing-stocks", region: "us", source: "Investing.com", url: "https://www.investing.com/rss/news_25.rss", weight: 1.0, topic: None, ticker_cats: false },
    NewsFeed { id: "seekingalpha", region: "us", source: "Seeking Alpha", url: "https://seekingalpha.com/market_currents.xml", weight: 0.9, topic: None, ticker_cats: true },
    NewsFeed { id: "benzinga", region: "us", source: "Benzinga", url: "https://www.benzinga.com/feed", weight: 0.9, topic: None, ticker_cats: false },
    NewsFeed { id: "coindesk", region: "us", source: "CoinDesk", url: "https://www.coindesk.com/arc/outboundfeeds/rss/", weight: 0.9, topic: Some("crypto"), ticker_cats: false },
    NewsFeed { id: "cointelegraph", region: "us", source: "Cointelegraph", url: "https://cointelegraph.com/rss", weight: 0.8, topic: Some("crypto"), ticker_cats: false },
    NewsFeed { id: "fed", region: "us", source: "Federal Reserve", url: "https://www.federalreserve.gov/feeds/press_all.xml", weight: 1.4, topic: Some("economy"), ticker_cats: false },
    NewsFeed { id: "ft-markets", region: "gb", source: "Financial Times", url: "https://www.ft.com/markets?format=rss", weight: 1.1, topic: None, ticker_cats: false },
    NewsFeed { id: "guardian-business", region: "gb", source: "The Guardian", url: "https://www.theguardian.com/uk/business/rss", weight: 1.0, topic: None, ticker_cats: false },
    NewsFeed { id: "bbc-business", region: "gb", source: "BBC", url: "https://feeds.bbci.co.uk/news/business/rss.xml", weight: 1.0, topic: None, ticker_cats: false },
    NewsFeed { id: "cityam", region: "gb", source: "City A.M.", url: "https://www.cityam.com/feed/", weight: 0.9, topic: None, ticker_cats: false },
    NewsFeed { id: "sky-business", region: "gb", source: "Sky News", url: "https://feeds.skynews.com/feeds/rss/business.xml", weight: 0.9, topic: None, ticker_cats: false },
    NewsFeed { id: "thisismoney", region: "gb", source: "This is Money", url: "https://www.thisismoney.co.uk/money/markets/index.rss", weight: 0.8, topic: None, ticker_cats: false },
    NewsFeed { id: "boe", region: "gb", source: "Bank of England", url: "https://www.bankofengland.co.uk/rss/news", weight: 1.2, topic: Some("economy"), ticker_cats: false },
    NewsFeed { id: "ft-europe", region: "eu", source: "Financial Times", url: "https://www.ft.com/europe?format=rss", weight: 1.1, topic: None, ticker_cats: false },
    NewsFeed { id: "cnbc-europe", region: "eu", source: "CNBC", url: "https://www.cnbc.com/id/19794221/device/rss/rss.html", weight: 1.1, topic: None, ticker_cats: false },
    NewsFeed { id: "irishtimes-business", region: "eu", source: "The Irish Times", url: "https://www.irishtimes.com/arc/outboundfeeds/feed-business/?outputType=xml", weight: 0.8, topic: None, ticker_cats: false },
    NewsFeed { id: "euronews-business", region: "eu", source: "Euronews", url: "https://www.euronews.com/rss?level=vertical&name=business", weight: 0.9, topic: None, ticker_cats: false },
    NewsFeed { id: "dw-business", region: "eu", source: "DW", url: "https://rss.dw.com/rdf/rss-en-bus", weight: 0.9, topic: None, ticker_cats: false },
    NewsFeed { id: "ecb", region: "eu", source: "European Central Bank", url: "https://www.ecb.europa.eu/rss/press.html", weight: 1.2, topic: Some("economy"), ticker_cats: false },
    NewsFeed { id: "cnbc-asia", region: "asia", source: "CNBC", url: "https://www.cnbc.com/id/19832390/device/rss/rss.html", weight: 1.1, topic: None, ticker_cats: false },
    NewsFeed { id: "scmp-business", region: "asia", source: "SCMP", url: "https://www.scmp.com/rss/92/feed", weight: 1.0, topic: None, ticker_cats: false },
    NewsFeed { id: "scmp-markets", region: "asia", source: "SCMP", url: "https://www.scmp.com/rss/12/feed", weight: 1.0, topic: None, ticker_cats: false },
    NewsFeed { id: "straitstimes-business", region: "asia", source: "The Straits Times", url: "https://www.straitstimes.com/news/business/rss.xml", weight: 0.9, topic: None, ticker_cats: false },
    NewsFeed { id: "japantoday-business", region: "asia", source: "Japan Today", url: "https://japantoday.com/category/business/feed", weight: 0.8, topic: None, ticker_cats: false },
    NewsFeed { id: "boj", region: "asia", source: "Bank of Japan", url: "https://www.boj.or.jp/en/rss/whatsnew.xml", weight: 1.0, topic: Some("economy"), ticker_cats: false },
    NewsFeed { id: "et-markets", region: "in", source: "The Economic Times", url: "https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms", weight: 1.0, topic: None, ticker_cats: false },
    NewsFeed { id: "mint-markets", region: "in", source: "Mint", url: "https://www.livemint.com/rss/markets", weight: 1.0, topic: None, ticker_cats: false },
    NewsFeed { id: "bs-markets", region: "in", source: "Business Standard", url: "https://www.business-standard.com/rss/markets-106.rss", weight: 1.0, topic: None, ticker_cats: false },
    NewsFeed { id: "globe-business", region: "ca", source: "The Globe and Mail", url: "https://www.theglobeandmail.com/arc/outboundfeeds/rss/category/business/", weight: 1.0, topic: None, ticker_cats: false },
    NewsFeed { id: "cbc-business", region: "ca", source: "CBC", url: "https://www.cbc.ca/webfeed/rss/rss-business", weight: 1.0, topic: None, ticker_cats: false },
    NewsFeed { id: "boc", region: "ca", source: "Bank of Canada", url: "https://www.bankofcanada.ca/content_type/press-releases/feed/", weight: 1.2, topic: Some("economy"), ticker_cats: false },
    NewsFeed { id: "abc-business", region: "au", source: "ABC News", url: "https://www.abc.net.au/news/feed/51892/rss.xml", weight: 1.0, topic: None, ticker_cats: false },
    NewsFeed { id: "smh-business", region: "au", source: "The Sydney Morning Herald", url: "https://www.smh.com.au/rss/business.xml", weight: 1.0, topic: None, ticker_cats: false },
    NewsFeed { id: "rba", region: "au", source: "Reserve Bank of Australia", url: "https://www.rba.gov.au/rss/rss-cb-media-releases.xml", weight: 1.2, topic: Some("economy"), ticker_cats: false },
    NewsFeed { id: "bloomberg-markets", region: "world", source: "Bloomberg", url: "https://feeds.bloomberg.com/markets/news.rss", weight: 1.2, topic: None, ticker_cats: false },
    NewsFeed { id: "bloomberg-economics", region: "world", source: "Bloomberg", url: "https://feeds.bloomberg.com/economics/news.rss", weight: 1.2, topic: Some("economy"), ticker_cats: false },
    NewsFeed { id: "cnbc-world", region: "world", source: "CNBC", url: "https://www.cnbc.com/id/100727362/device/rss/rss.html", weight: 1.1, topic: None, ticker_cats: false },
    NewsFeed { id: "investing-world", region: "world", source: "Investing.com", url: "https://www.investing.com/rss/news_287.rss", weight: 1.0, topic: None, ticker_cats: false },
    NewsFeed { id: "investing-economy", region: "world", source: "Investing.com", url: "https://www.investing.com/rss/news_14.rss", weight: 1.0, topic: Some("economy"), ticker_cats: false },
    NewsFeed { id: "fxstreet", region: "world", source: "FXStreet", url: "https://www.fxstreet.com/rss/news", weight: 0.8, topic: None, ticker_cats: false },
];

pub fn is_news_region(r: &str) -> bool {
    matches!(r, "world" | "us" | "gb" | "eu" | "asia" | "in" | "ca" | "au")
}

fn region_markets(r: &str) -> (&'static [&'static str], &'static str) {
    match r {
        "world" => (MARKET_ORDER, "US"),
        "gb" => (&["GB"], "GB"),
        "eu" => (&["DE", "FR", "NL", "IT", "ES", "CH", "SE"], "DE"),
        "asia" => (&["JP", "HK", "CN", "KR", "TW"], "HK"),
        "in" => (&["IN"], "IN"),
        "ca" => (&["CA"], "CA"),
        "au" => (&["AU"], "AU"),
        _ => (&[], "US"),
    }
}

fn symbol_region(sym: &str) -> &'static str {
    let suffix = sym.rsplit('.').next().unwrap_or("");
    match suffix {
        "L" => "gb",
        "DE" | "F" | "PA" | "AS" | "MI" | "MC" | "SW" | "ST" => "eu",
        "T" | "HK" | "SS" | "SZ" | "KS" | "KQ" | "TW" | "TWO" => "asia",
        "NS" | "BO" => "in",
        "TO" | "V" => "ca",
        "AX" => "au",
        _ => "us",
    }
}

fn crypto_meta(sym: &str) -> Option<(&'static str, &'static str, &'static [&'static str])> {
    Some(match sym {
        "BTC" => ("BINANCE:BTCUSDT", "BTC-USD", &["Bitcoin", "BTC"]),
        "ETH" => ("BINANCE:ETHUSDT", "ETH-USD", &["Ethereum", "Ether", "ETH"]),
        "SOL" => ("BINANCE:SOLUSDT", "SOL-USD", &["Solana"]),
        "XRP" => ("BINANCE:XRPUSDT", "XRP-USD", &["XRP", "Ripple"]),
        "DOGE" => ("BINANCE:DOGEUSDT", "DOGE-USD", &["Dogecoin"]),
        "ADA" => ("BINANCE:ADAUSDT", "ADA-USD", &["Cardano"]),
        "BNB" => ("BINANCE:BNBUSDT", "BNB-USD", &["BNB"]),
        _ => return None,
    })
}

fn crypto_by_quote(q: &str) -> Option<&'static str> {
    Some(match q {
        "BTC-USD" => "BTC",
        "ETH-USD" => "ETH",
        "SOL-USD" => "SOL",
        "XRP-USD" => "XRP",
        "DOGE-USD" => "DOGE",
        "ADA-USD" => "ADA",
        "BNB-USD" => "BNB",
        _ => return None,
    })
}

pub fn decode_html(s: &str) -> String {
    static CDATA_RE: OnceLock<Regex> = OnceLock::new();
    let mut out = CDATA_RE
        .get_or_init(|| Regex::new(r"(?s)<!\[CDATA\[(.*?)\]\]>").unwrap())
        .replace_all(s, "$1")
        .into_owned();
    static ENT_RE: OnceLock<Regex> = OnceLock::new();
    let ent_re = ENT_RE.get_or_init(|| Regex::new(r"(?i)&(#x[0-9a-f]+|#\d+|[a-z]+);").unwrap());
    for _ in 0..2 {
        out = ent_re
            .replace_all(&out, |caps: &regex::Captures| {
                let e = &caps[1];
                if !e.starts_with('#') {
                    return match e.to_ascii_lowercase().as_str() {
                        "amp" => "&",
                        "lt" => "<",
                        "gt" => ">",
                        "quot" => "\"",
                        "apos" => "'",
                        "nbsp" => " ",
                        "ndash" => "–",
                        "mdash" => "—",
                        "lsquo" => "‘",
                        "rsquo" => "’",
                        "ldquo" => "“",
                        "rdquo" => "”",
                        "hellip" => "…",
                        _ => return caps[0].to_string(),
                    }
                    .to_string();
                }
                let code = if e.len() > 2 && (e.as_bytes()[1] == b'x' || e.as_bytes()[1] == b'X') {
                    u32::from_str_radix(&e[2..], 16).ok()
                } else {
                    e[1..].parse::<u32>().ok()
                };
                code.and_then(char::from_u32)
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| caps[0].to_string())
            })
            .into_owned();
    }
    static TAG_RE: OnceLock<Regex> = OnceLock::new();
    let stripped = TAG_RE.get_or_init(|| Regex::new(r"<[^>]*>").unwrap()).replace_all(&out, "");
    stripped.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn parse_rss_date(s: &str) -> Option<i64> {
    let t = s.trim();
    if t.is_empty() {
        return None;
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc2822(t) {
        return Some(dt.timestamp());
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(t) {
        return Some(dt.timestamp());
    }
    chrono::NaiveDateTime::parse_from_str(t, "%Y-%m-%d %H:%M:%S")
        .or_else(|_| chrono::NaiveDateTime::parse_from_str(t, "%a, %d %b %Y %H:%M:%S GMT"))
        .ok()
        .map(|ndt| ndt.and_utc().timestamp())
}

#[derive(Clone)]
pub struct FeedItem {
    pub title: String,
    pub link: String,
    pub t: i64,
    pub source: String,
    pub feed: String,
    pub cats: Vec<String>,
    pub tickers: Option<Vec<String>>,
}

pub fn parse_feed(xml: &str, feed: &NewsFeed) -> Vec<FeedItem> {
    let atom = !xml.contains("<item") && xml.contains("<entry");
    let block_re = if atom {
        Regex::new(r"(?is)<entry[\s>](.*?)</entry>").unwrap()
    } else {
        Regex::new(r"(?is)<item[\s>](.*?)</item>").unwrap()
    };
    let field = |b: &str, tag: &str| -> String {
        let re = Regex::new(&format!(r"(?is)<{tag}(?:\s[^>]*)?>(.*?)</{tag}>")).unwrap();
        re.captures(b).map(|c| decode_html(&c[1])).unwrap_or_default()
    };
    let href_re = Regex::new(r#"(?i)<link[^>]*href="([^"]+)""#).unwrap();
    let cat_re = Regex::new(r"(?is)<category[^>]*>(.*?)</category>").unwrap();

    let mut out = Vec::new();
    for cap in block_re.captures_iter(xml) {
        let b = &cap[1];
        let title = field(b, "title");
        let link = if atom {
            href_re.captures(b).map(|c| decode_html(&c[1])).unwrap_or_default()
        } else {
            let l = field(b, "link");
            if l.is_empty() { field(b, "guid") } else { l }
        };
        let date_str = ["pubDate", "dc:date", "published", "updated"]
            .into_iter()
            .map(|tg| field(b, tg))
            .find(|s| !s.is_empty())
            .unwrap_or_default();
        let Some(t) = parse_rss_date(&date_str) else { continue; };
        if title.is_empty() || !(link.starts_with("http://") || link.starts_with("https://")) {
            continue;
        }
        let cats: Vec<String> = cat_re
            .captures_iter(b)
            .map(|c| decode_html(&c[1]))
            .filter(|s| !s.is_empty())
            .collect();
        out.push(FeedItem {
            title,
            link,
            t,
            source: feed.source.to_string(),
            feed: feed.id.to_string(),
            cats,
            tickers: None,
        });
    }
    out
}

fn is_not_ticker(t: &str) -> bool {
    matches!(
        t,
        "ICE" | "ALL" | "NOW" | "NET" | "WELL" | "LOW" | "KEY" | "ARE" | "CAT" | "FAST"
            | "AI" | "CEO" | "CFO" | "ETF" | "IPO" | "GDP" | "CPI" | "PPI" | "PCE"
            | "EPS" | "FDA" | "SEC" | "FTC" | "DOJ" | "EU" | "UK" | "US" | "USA"
            | "UN" | "IMF" | "EV" | "EVS" | "IT" | "TV" | "ON" | "BE" | "SO" | "ED"
            | "MA" | "MS" | "HD" | "KO" | "PM" | "AM" | "OR" | "IN" | "A" | "B"
            | "C" | "D" | "E" | "F" | "O" | "T" | "V" | "BIG" | "FUN" | "CME"
            | "CASH" | "LIFE" | "PLAY" | "RUN" | "TRUE" | "TECH" | "OPEN" | "GOOD"
            | "HOPE" | "NEXT" | "REAL" | "SAFE" | "SAVE" | "BEST" | "GAIN" | "PEAK"
            | "ASX" | "TSX" | "TSE" | "BSE" | "NSE" | "LSE" | "JSE" | "SGX" | "FTSE"
            | "DAX" | "CAC" | "HSI" | "IBEX" | "SMI"
    )
}

pub struct NameIndex {
    pub tickers: HashSet<String>,
    pub names: HashMap<String, String>,
    pub upper: HashSet<String>,
    pub crypto_names: HashMap<String, String>,
}

fn build_name_index(rows: &[Value], local: &[Value]) -> NameIndex {
    let local_syms: HashSet<String> = local.iter().filter_map(|r| r.get("s").and_then(|v| v.as_str()).map(|s| s.to_string())).collect();
    let local_keys: HashSet<String> = local.iter().filter_map(|r| {
        r.get("k").and_then(|v| v.as_str()).map(|s| s.to_string())
            .or_else(|| r.get("n").and_then(|v| v.as_str()).map(company_key))
    }).collect();
    let mut tickers: HashSet<String> = rows.iter().filter_map(|r| r.get("s").and_then(|v| v.as_str()).map(|s| s.to_string())).collect();
    tickers.extend(local_syms.iter().cloned());
    let mut largest: Vec<&Value> = rows
        .iter()
        .filter(|r| {
            let s = r.get("s").and_then(|v| v.as_str()).unwrap_or("");
            let n = r.get("n").and_then(|v| v.as_str()).unwrap_or("");
            let m = r.get("m").and_then(|v| v.as_f64()).unwrap_or(0.0);
            m > 0.0 && (local_keys.is_empty() || !local_keys.contains(&company_key(n))) && !s.is_empty()
        })
        .collect();
    largest.sort_by(|a, b| b["m"].as_f64().unwrap_or(0.0).total_cmp(&a["m"].as_f64().unwrap_or(0.0)));
    largest.truncate(500);

    let mut names = HashMap::new();
    for r in local {
        if let (Some(s), Some(n)) = (r.get("s").and_then(|v| v.as_str()), r.get("n").and_then(|v| v.as_str())) {
            let short = n.split(',').next().unwrap_or(n).trim().to_ascii_lowercase();
            if short.len() >= 3 {
                names.entry(short).or_insert_with(|| s.to_string());
            }
        }
    }
    for (alias, s) in [
        ("google", "GOOGL"), ("youtube", "GOOGL"), ("facebook", "META"), ("instagram", "META"),
        ("exxon", "XOM"), ("jpmorgan", "JPM"), ("tsmc", "TSM"), ("pepsi", "PEP"), ("disney", "DIS"),
        ("citi", "C"), ("citigroup", "C"), ("berkshire", "BRK-B"), ("goldman sachs", "GS"),
        ("morgan stanley", "MS"), ("wells fargo", "WFC"), ("bank of america", "BAC"), ("bofa", "BAC"),
    ] {
        if tickers.contains(s) {
            names.entry(alias.to_string()).or_insert_with(|| s.to_string());
        }
    }
    for r in &largest {
        if let (Some(s), Some(n)) = (r.get("s").and_then(|v| v.as_str()), r.get("n").and_then(|v| v.as_str())) {
            let clean = n.split(" Inc").next().unwrap_or(n).split(" Corp").next().unwrap_or(n).trim().to_ascii_lowercase();
            if clean.len() >= 4 {
                names.entry(clean).or_insert_with(|| s.to_string());
            }
        }
    }
    let upper: HashSet<String> = largest
        .iter()
        .filter_map(|r| r.get("s").and_then(|v| v.as_str()))
        .filter(|s| !is_not_ticker(s) && (s.len() >= 3 || matches!(*s, "GM" | "GE" | "BP")) && s.bytes().all(|b| b.is_ascii_uppercase()))
        .map(|s| s.to_string())
        .collect();
    let mut crypto_names = HashMap::new();
    for sym in ["BTC", "ETH", "SOL", "XRP", "DOGE", "ADA", "BNB"] {
        if let Some((_, _, list)) = crypto_meta(sym) {
            for &n in list {
                crypto_names.insert(n.to_ascii_lowercase(), sym.to_string());
            }
        }
    }
    NameIndex { tickers, names, upper, crypto_names }
}

fn find_tickers(title: &str, idx: &NameIndex, extra: &[String]) -> Vec<String> {
    static EXCH_RE: OnceLock<Regex> = OnceLock::new();
    static DOLLAR_RE: OnceLock<Regex> = OnceLock::new();
    static PAREN_RE: OnceLock<Regex> = OnceLock::new();
    static UPPER_RE: OnceLock<Regex> = OnceLock::new();
    let exch_re = EXCH_RE.get_or_init(|| Regex::new(r"(?i)\((?:NASDAQ|NYSE(?: American| Arca)?|AMEX|NYSEARCA|CBOE|OTC)\s*:\s*([A-Z][A-Z.-]{0,5})\)").unwrap());
    let dollar_re = DOLLAR_RE.get_or_init(|| Regex::new(r"\$([A-Z]{1,5})\b").unwrap());
    let paren_re = PAREN_RE.get_or_init(|| Regex::new(r"\(([A-Z]{1,5}(?:-[A-Z])?)\)").unwrap());
    let upper_re = UPPER_RE.get_or_init(|| Regex::new(r"\b([A-Z]{2,5})\b").unwrap());

    let mut found = Vec::new();
    let mut push = |s: &str| {
        if !s.is_empty() && !found.iter().any(|x| x == s) && (idx.tickers.contains(s) || crypto_meta(s).is_some()) {
            found.push(s.to_string());
        }
    };
    for s in extra { push(s); }
    for cap in exch_re.captures_iter(title) {
        push(&cap[1].to_ascii_uppercase().replace('.', "-"));
    }
    for cap in dollar_re.captures_iter(title) { push(&cap[1]); }
    for cap in paren_re.captures_iter(title) {
        if !is_not_ticker(&cap[1]) { push(&cap[1]); }
    }
    let title_low = title.to_ascii_lowercase();
    for (cname, sym) in &idx.crypto_names {
        if title_low.contains(cname) {
            push(sym);
        }
    }
    for cap in upper_re.captures_iter(title) {
        if idx.upper.contains(&cap[1]) { push(&cap[1]); }
    }
    found.truncate(4);
    found
}

fn headline_tokens(title: &str) -> HashSet<String> {
    let mut set = HashSet::new();
    for w in title.to_ascii_lowercase().split(|c: char| !c.is_ascii_alphanumeric() && c != '$' && c != '%') {
        if w.len() <= 2 { continue; }
        let stem = if w.len() > 4 && w.ends_with('s') && !w.ends_with("ss") { &w[..w.len() - 1] } else { w };
        if !matches!(stem, "the" | "and" | "for" | "with" | "from" | "that" | "this" | "says" | "new" | "stock" | "market") {
            set.insert(stem.to_string());
        }
    }
    set
}

fn keyword_weight(title: &str) -> f64 {
    static HIGH_RE: OnceLock<Regex> = OnceLock::new();
    static MED_RE: OnceLock<Regex> = OnceLock::new();
    let h = HIGH_RE.get_or_init(|| Regex::new(r"(?i)\b(fed|fomc|powell|rate cut|rate hike|inflation|cpi|jobs report|payrolls|unemployment|recession|tariffs?|sanctions?|war|default|bankrupt|crash|plunges|soars|surges|sell-?off|record high|breaking)\b").unwrap());
    let m = MED_RE.get_or_init(|| Regex::new(r"(?i)\b(earnings|results|beats?|misses|guidance|outlook|forecasts?|downgrades?|upgrades?|merger|buyout|ipo|lawsuit|fda|layoffs|oil|gold|bitcoin)\b").unwrap());
    let mut w = 1.0;
    if h.is_match(title) { w *= 1.8; }
    if m.is_match(title) { w *= 1.35; }
    w
}

pub struct NewsService {
    http: reqwest::Client,
    yahoo: Arc<YahooService>,
    markets: Arc<MarketsService>,
    screener: Arc<ScreenerService>,
    feed_cache: RwLock<HashMap<String, (i64, Vec<FeedItem>, Option<String>, Option<String>, bool)>>,
    move_cache: RwLock<HashMap<String, (i64, Value)>>,
    name_indexes: RwLock<HashMap<String, (i64, Arc<NameIndex>)>>,
    news_cache: RwLock<HashMap<String, (i64, Value)>>,
}

impl NewsService {
    pub fn new(http: reqwest::Client, yahoo: Arc<YahooService>, markets: Arc<MarketsService>, screener: Arc<ScreenerService>) -> Arc<Self> {
        Arc::new(Self {
            http,
            yahoo,
            markets,
            screener,
            feed_cache: RwLock::new(HashMap::new()),
            move_cache: RwLock::new(HashMap::new()),
            name_indexes: RwLock::new(HashMap::new()),
            news_cache: RwLock::new(HashMap::new()),
        })
    }

    async fn fetch_feed(&self, feed: &NewsFeed) -> (Vec<FeedItem>, bool) {
        if let Some((t, items, _, _, ok)) = self.feed_cache.read().await.get(feed.id).cloned() {
            if now_ms() - t < 60_000 {
                return (items, ok);
            }
        }
        let hit = self.feed_cache.read().await.get(feed.id).cloned();
        let mut req = self
            .http
            .get(feed.url)
            .header("User-Agent", USER_AGENT)
            .header("Accept", "application/rss+xml, application/atom+xml, application/xml, text/xml, */*")
            .timeout(Duration::from_secs(8));
        if let Some((_, _, Some(ref et), _, _)) = hit {
            req = req.header("If-None-Match", et);
        }
        if let Some((_, _, _, Some(ref lm), _)) = hit {
            req = req.header("If-Modified-Since", lm);
        }
        match req.send().await {
            Ok(r) if r.status().as_u16() == 304 => {
                if let Some((_, items, et, lm, _)) = hit {
                    self.feed_cache.write().await.insert(feed.id.to_string(), (now_ms(), items.clone(), et, lm, true));
                    return (items, true);
                }
            }
            Ok(r) if r.status().is_success() => {
                let etag = r.headers().get("etag").and_then(|v| v.to_str().ok()).map(|s| s.to_string());
                let lm = r.headers().get("last-modified").and_then(|v| v.to_str().ok()).map(|s| s.to_string());
                if let Ok(xml) = r.text().await {
                    let items = parse_feed(&xml, feed);
                    self.feed_cache.write().await.insert(feed.id.to_string(), (now_ms(), items.clone(), etag, lm, true));
                    return (items, true);
                }
            }
            _ => {}
        }
        let items = hit.as_ref().map(|x| x.1.clone()).unwrap_or_default();
        self.feed_cache.write().await.insert(feed.id.to_string(), (now_ms(), items.clone(), None, None, false));
        (items, false)
    }

    async fn get_name_index(&self, region: &str) -> Arc<NameIndex> {
        if let Some((t, idx)) = self.name_indexes.read().await.get(region).cloned() {
            if now_ms() - t < 10 * 60 * 1000 {
                return idx;
            }
        }
        let rows = self.markets.load_universe("us-stocks").await.map(|u| u.rows.clone()).unwrap_or_default();
        let (mkts, _) = region_markets(region);
        let mut by_code = HashMap::new();
        for &c in mkts {
            by_code.insert(c, self.markets.market_listings(c).await);
        }
        let local = if mkts.is_empty() {
            Vec::new()
        } else {
            let us = self.markets.get_us_countries().await;
            merge_markets(&by_code, us.as_deref())
        };
        let idx = Arc::new(build_name_index(&rows, &local));
        self.name_indexes.write().await.insert(region.to_string(), (now_ms(), idx.clone()));
        idx
    }

    async fn ticker_moves(&self, tickers: &[String]) -> HashMap<String, (Value, Option<f64>, Option<f64>)> {
        let fx = self.markets.fx_rates().await;
        let yahoo_sym = |s: &str| crypto_meta(s).map(|m| m.1.to_string()).unwrap_or_else(|| s.to_string());
        let mut missing = Vec::new();
        let mut seen = HashSet::new();
        for s in tickers {
            let ys = yahoo_sym(s);
            if !seen.insert(ys.clone()) { continue; }
            if self.screener.find_recent_quote(&ys).await.is_some() { continue; }
            if self.move_cache.read().await.get(&ys).is_some_and(|(t, _)| now_ms() - *t < 60_000) { continue; }
            missing.push(ys);
        }
        for chunk in missing.chunks(150) {
            if let Ok(quotes) = self.yahoo.yahoo_quote_batch(chunk, QUOTE_FIELDS).await {
                let mut w = self.move_cache.write().await;
                for q in quotes {
                    if let Some(sym) = q.get("symbol").and_then(|v| v.as_str()) {
                        w.insert(sym.to_string(), (now_ms(), q));
                    }
                }
            }
        }
        let mut out = HashMap::new();
        for s in tickers {
            let ys = yahoo_sym(s);
            let q = match self.screener.find_recent_quote(&ys).await {
                Some(q) => Some(q),
                None => self.move_cache.read().await.get(&ys).map(|(_, q)| q.clone()),
            };
            let m = q.as_ref().and_then(|qv| crate::markets::quote_cap_usd(qv, &fx));
            let c = q.as_ref().and_then(|qv| {
                if qv.get("marketState").and_then(|v| v.as_str()) == Some("PRE") {
                    qv.get("preMarketChangePercent").and_then(|v| v.as_f64())
                } else {
                    None
                }
                .or_else(|| qv.get("regularMarketChangePercent").and_then(|v| v.as_f64()))
            });
            let sess = q.as_ref().and_then(|qv| {
                if qv.get("marketState").and_then(|v| v.as_str()) == Some("PRE") && qv.get("preMarketChangePercent").and_then(|v| v.as_f64()).is_some() {
                    Some("pre")
                } else {
                    None
                }
            });
            let full = crypto_meta(s).map(|cm| cm.0.to_string()).unwrap_or_else(|| format!("YAHOO:{s}"));
            out.insert(s.clone(), (json!({ "full": full, "c": c, "session": sess }), c, m));
        }
        out
    }

    pub async fn news(&self, symbol: &str, region: &str) -> Result<Value, ApiError> {
        if !is_news_region(region) {
            return Err(ApiError::bad_request("bad region"));
        }
        if symbol.is_empty() {
            if let Some((t, body)) = self.news_cache.read().await.get(region).cloned() {
                if now_ms() - t < 20_000 {
                    return Ok(body);
                }
            }
        }
        let feeds: Vec<&NewsFeed> = if !symbol.is_empty() || region == "world" {
            FEEDS.iter().collect()
        } else {
            FEEDS.iter().filter(|f| f.region == region).collect()
        };
        let mut all_items = Vec::new();
        let mut ok_feeds = 0usize;
        for f in &feeds {
            let (items, ok) = self.fetch_feed(f).await;
            if ok { ok_feeds += 1; }
            all_items.extend(items);
        }
        let target_region = if symbol.is_empty() { region } else { symbol_region(symbol) };
        let index = self.get_name_index(target_region).await;

        let trending_raw: Vec<String> = if symbol.is_empty() {
            let (_, tr_country) = region_markets(region);
            self.yahoo
                .yahoo_get(&format!("/v1/finance/trending/{tr_country}?count=25"), 300_000)
                .await
                .ok()
                .and_then(|j| j["finance"]["result"][0]["quotes"].as_array().cloned())
                .map(|arr| arr.iter().filter_map(|q| q["symbol"].as_str().map(|s| s.to_string())).collect())
                .unwrap_or_default()
        } else {
            if let Ok(j) = self.yahoo.yahoo_get(&format!("/v1/finance/search?q={}&quotesCount=0&newsCount=25&listsCount=0", urlencoding::encode(symbol)), 60_000).await {
                for n in j["news"].as_array().into_iter().flatten() {
                    let Some(title) = n["title"].as_str() else { continue; };
                    let link = n["link"].as_str().unwrap_or("");
                    let Some(t) = n["providerPublishTime"].as_i64() else { continue; };
                    if !(link.starts_with("http://") || link.starts_with("https://")) { continue; }
                    let mut syms = vec![symbol.to_string()];
                    for rt in n["relatedTickers"].as_array().into_iter().flatten() {
                        if let Some(s) = rt.as_str() {
                            let mapped = crypto_by_quote(s).unwrap_or(s).to_string();
                            if (mapped == symbol || crypto_meta(&mapped).is_some() || index.tickers.contains(&mapped)) && !syms.contains(&mapped) {
                                syms.push(mapped);
                            }
                        }
                    }
                    all_items.push(FeedItem {
                        title: title.to_string(),
                        link: link.to_string(),
                        t,
                        source: n["publisher"].as_str().unwrap_or("Yahoo Finance").to_string(),
                        feed: "yahoo".to_string(),
                        cats: Vec::new(),
                        tickers: Some(syms),
                    });
                }
            }
            Vec::new()
        };

        let trending: Vec<String> = trending_raw
            .into_iter()
            .map(|s| crypto_by_quote(&s).map(|x| x.to_string()).unwrap_or(s))
            .filter(|s| crypto_meta(s).is_some() || index.tickers.contains(s))
            .take(12)
            .collect();

        let now = now_sec();
        let max_age_h = if symbol.is_empty() { 36 } else { 24 * 7 };
        all_items.retain(|x| x.t <= now + 600 && now - x.t <= max_age_h * 3600);
        all_items.sort_by(|a, b| b.t.cmp(&a.t));
        let mut seen_links = HashSet::new();
        let mut seen_titles = HashSet::new();
        let mut groups: Vec<(Vec<FeedItem>, Vec<String>, HashSet<String>)> = Vec::new();
        for item in all_items {
            let k1 = item.link.split(['?', '#']).next().unwrap_or(&item.link).to_string();
            let k2 = item.title.to_ascii_lowercase();
            if !seen_links.insert(k1) || !seen_titles.insert(k2) { continue; }
            let extra: Vec<String> = if FEEDS.iter().find(|f| f.id == item.feed).is_some_and(|f| f.ticker_cats) {
                item.cats.iter().map(|c| c.to_ascii_uppercase()).filter(|c| c.len() <= 5 && c.bytes().all(|b| b.is_ascii_uppercase())).collect()
            } else {
                Vec::new()
            };
            let tks = item.tickers.clone().unwrap_or_else(|| find_tickers(&item.title, &index, &extra));
            if !symbol.is_empty() && !tks.iter().any(|s| s == symbol) { continue; }
            let words = headline_tokens(&item.title);
            let matched = groups.iter_mut().find(|(members, g_tks, g_words)| {
                let first = &members[0];
                if (first.t - item.t).abs() > 12 * 3600 { return false; }
                let overlap = g_words.intersection(&words).count();
                let ratio = overlap as f64 / g_words.len().min(words.len()).max(1) as f64;
                if overlap >= 3 && ratio >= 0.5 { return true; }
                g_tks.iter().any(|s| tks.contains(s)) && overlap >= 3 && ratio >= 0.4
            });
            if let Some((members, _, _)) = matched {
                members.push(item);
            } else {
                groups.push((vec![item], tks, words));
            }
        }
        groups.truncate(400);

        let mut all_story_tks: HashSet<String> = trending.iter().cloned().collect();
        let mut stories_raw = Vec::new();
        for (members, first_tks, _) in groups {
            let lead = &members[0];
            let weight = members.iter().map(|m| FEEDS.iter().find(|f| f.id == m.feed).map(|f| f.weight).unwrap_or(1.0)).fold(1.0, f64::max);
            let tks = if !first_tks.is_empty() { first_tks } else { Vec::new() };
            for tk in &tks { all_story_tks.insert(tk.clone()); }
            let mut sources = Vec::new();
            let mut seen_src = HashSet::new();
            for m in &members {
                if seen_src.insert(m.source.clone()) {
                    sources.push(json!({ "source": m.source, "title": m.title, "link": m.link }));
                }
            }
            let feed_topic = FEEDS.iter().find(|f| f.id == lead.feed).and_then(|f| f.topic);
            let mut topics = HashSet::new();
            if let Some(tp) = feed_topic { topics.insert(tp); }
            if tks.iter().any(|s| crypto_meta(s).is_some()) { topics.insert("crypto"); }
            if tks.iter().any(|s| crypto_meta(s).is_none()) { topics.insert("stocks"); }
            stories_raw.push((lead.t, members.last().unwrap().t, lead.link.clone(), lead.title.clone(), lead.source.clone(), sources, tks, topics.into_iter().collect::<Vec<_>>(), weight));
        }

        let tk_list: Vec<String> = all_story_tks.into_iter().collect();
        let moves = self.ticker_moves(&tk_list).await;
        let tr_set: HashSet<&str> = trending.iter().map(|s| s.as_str()).collect();
        let mut scored: Vec<(f64, i64, Value)> = stories_raw
            .into_iter()
            .map(|(t, first, link, title, source, sources, tks, topics, weight)| {
                let age_h = ((now - t) as f64 / 3600.0).max(0.0);
                let mut sc = 0.5_f64.powf(age_h / 4.0) * (1.0 + 0.6 * (sources.len() - 1) as f64) * keyword_weight(&title) * weight;
                if !tks.is_empty() {
                    let max_sz = tks.iter().map(|tk| {
                        let m = moves.get(tk).and_then(|x| x.2);
                        match m { None => 1.0, Some(v) if v >= 2e11 => 1.25, Some(v) if v >= 1e10 => 1.1, Some(v) if v >= 1e9 => 1.0, Some(v) if v >= 3e8 => 0.75, _ => 0.5 }
                    }).fold(0.5, f64::max);
                    sc *= max_sz;
                }
                if tks.iter().any(|tk| tr_set.contains(tk.as_str())) { sc *= 1.3; }
                let score_round = (sc * 1000.0).round() / 1000.0;
                (score_round, t, json!({
                    "id": link, "title": title, "link": link, "t": t, "first": first,
                    "source": source, "sources": sources, "tickers": tks, "topics": topics, "score": score_round,
                }))
            })
            .collect();
        scored.sort_by(|a, b| b.0.total_cmp(&a.0));
        let bar = 1.6_f64.max(scored.get(9.min(scored.len().saturating_sub(1))).map(|x| x.0).unwrap_or(0.0));
        for (sc, t, val) in &mut scored {
            let hot = *sc >= bar;
            let brk = hot && now - *t < 1200;
            val.as_object_mut().unwrap().insert("hot".into(), json!(hot));
            val.as_object_mut().unwrap().insert("breaking".into(), json!(brk));
        }
        if !symbol.is_empty() {
            scored.sort_by(|a, b| b.1.cmp(&a.1));
        }
        scored.truncate(200);

        let mut used: HashSet<String> = trending.iter().cloned().collect();
        let stories: Vec<Value> = scored.into_iter().map(|(_, _, v)| {
            if let Some(arr) = v["tickers"].as_array() {
                for tk in arr { if let Some(s) = tk.as_str() { used.insert(s.to_string()); } }
            }
            v
        }).collect();
        let mut quotes_map = serde_json::Map::new();
        for s in used {
            if let Some((q, _, _)) = moves.get(&s) {
                quotes_map.insert(s, q.clone());
            }
        }
        let body = json!({
            "updated": now_ms(),
            "region": if symbol.is_empty() { Value::String(region.into()) } else { Value::Null },
            "symbol": if symbol.is_empty() { Value::Null } else { Value::String(symbol.into()) },
            "stories": stories,
            "trending": trending,
            "quotes": quotes_map,
            "feeds": { "ok": ok_feeds, "total": feeds.len() },
        });
        if symbol.is_empty() {
            self.news_cache.write().await.insert(region.to_string(), (now_ms(), body.clone()));
        }
        Ok(body)
    }
}
