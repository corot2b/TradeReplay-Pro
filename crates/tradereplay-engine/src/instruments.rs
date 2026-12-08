use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::RwLock;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExnessInstrument {
    pub full: String,
    pub ticker: String,
    pub name: String,
    pub exchange: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub sector: String,
    pub category: String,
    pub precision: i32,
    pub rank: i32,
    pub aliases: String,
}

fn ex_row(ticker: &str, name: &str, sector: &str, kind: &str, precision: i32, rank: i32, aliases: &str) -> ExnessInstrument {
    let category = match sector {
        "Forex" => "forex",
        "Indices" => "indices",
        "Crypto" => "crypto",
        _ => "futures",
    };
    ExnessInstrument {
        full: format!("EXNESS:{ticker}"),
        ticker: ticker.to_string(),
        name: name.to_string(),
        exchange: "Exness".to_string(),
        kind: kind.to_string(),
        sector: sector.to_string(),
        category: category.to_string(),
        precision,
        rank,
        aliases: aliases.to_string(),
    }
}

pub fn exness_catalog() -> Vec<ExnessInstrument> {
    vec![
        ex_row("XAUUSD", "Gold / US Dollar (Spot)", "Metals", "Spot Metal", 3, 1000, "gold xau spot gold xauusd oanda gold"),
        ex_row("XAGUSD", "Silver / US Dollar (Spot)", "Metals", "Spot Metal", 5, 920, "silver xag xagusd"),
        ex_row("XPTUSD", "Platinum / US Dollar", "Metals", "Spot Metal", 3, 740, "platinum xpt"),
        ex_row("XPDUSD", "Palladium / US Dollar", "Metals", "Spot Metal", 3, 720, "palladium xpd"),
        ex_row("XAUEUR", "Gold / Euro", "Metals", "Spot Metal", 3, 750, "gold eur"),
        ex_row("XAUGBP", "Gold / British Pound", "Metals", "Spot Metal", 3, 720, "gold gbp"),
        ex_row("XAUAUD", "Gold / Australian Dollar", "Metals", "Spot Metal", 3, 710, "gold aud"),
        ex_row("XAUHKD", "Gold / Hong Kong Dollar", "Metals", "Spot Metal", 2, 680, "gold hkd"),
        ex_row("EURUSD", "EUR / USD", "Forex", "Forex", 5, 980, "euro eurusd"),
        ex_row("GBPUSD", "GBP / USD", "Forex", "Forex", 5, 970, "cable gbpusd"),
        ex_row("USDJPY", "USD / JPY", "Forex", "Forex", 3, 965, "usdjpy yen"),
        ex_row("USDCHF", "USD / CHF", "Forex", "Forex", 5, 900, "usdchf swissy"),
        ex_row("AUDUSD", "AUD / USD", "Forex", "Forex", 5, 915, "audusd aussie"),
        ex_row("USDCAD", "USD / CAD", "Forex", "Forex", 5, 910, "usdcad loonie"),
        ex_row("NZDUSD", "NZD / USD", "Forex", "Forex", 5, 895, "nzdusd kiwi"),
        ex_row("EURJPY", "EUR / JPY", "Forex", "Forex", 3, 885, ""),
        ex_row("GBPJPY", "GBP / JPY", "Forex", "Forex", 3, 890, ""),
        ex_row("EURGBP", "EUR / GBP", "Forex", "Forex", 5, 880, ""),
        ex_row("EURAUD", "EUR / AUD", "Forex", "Forex", 5, 835, ""),
        ex_row("EURCAD", "EUR / CAD", "Forex", "Forex", 5, 830, ""),
        ex_row("GBPAUD", "GBP / AUD", "Forex", "Forex", 5, 845, ""),
        ex_row("AUDJPY", "AUD / JPY", "Forex", "Forex", 3, 855, ""),
        ex_row("CADJPY", "CAD / JPY", "Forex", "Forex", 3, 825, ""),
        ex_row("NZDJPY", "NZD / JPY", "Forex", "Forex", 3, 815, ""),
        ex_row("USTEC", "US Tech 100 (Nasdaq)", "Indices", "Index CFD", 2, 960, "nasdaq nas100 nas100usd ndx us100"),
        ex_row("US500", "US SPX 500", "Indices", "Index CFD", 2, 955, "sp500 spx spx500 spx500usd spy"),
        ex_row("US30", "US Wall St 30 (Dow)", "Indices", "Index CFD", 2, 950, "dow djia us30usd"),
        ex_row("DE30", "Germany 30 / 40 (DAX)", "Indices", "Index CFD", 2, 905, "dax de40"),
        ex_row("UK100", "UK 100 (FTSE)", "Indices", "Index CFD", 2, 880, "ftse"),
        ex_row("JP225", "Japan 225 (Nikkei)", "Indices", "Index CFD", 2, 870, "nikkei jp225usd"),
        ex_row("USOIL", "WTI Crude Oil", "Commodities", "Commodity CFD", 3, 930, "wti crude oil wtico"),
        ex_row("UKOIL", "Brent Crude Oil", "Commodities", "Commodity CFD", 3, 905, "brent oil bco"),
        ex_row("BTCUSD", "Bitcoin / US Dollar", "Crypto", "Crypto", 2, 890, "bitcoin btc"),
        ex_row("ETHUSD", "Ethereum / US Dollar", "Crypto", "Crypto", 2, 860, "ethereum eth"),
    ]
}

fn exness_alias(raw: &str) -> Option<&'static str> {
    Some(match raw {
        "GOLD" => "XAUUSD",
        "SILVER" => "XAGUSD",
        "PLATINUM" => "XPTUSD",
        "PALLADIUM" => "XPDUSD",
        "NAS100" | "NAS100USD" | "US100" => "USTEC",
        "SPX500" | "SPX500USD" | "SPX" => "US500",
        "US30USD" => "US30",
        "DE40" | "DE30EUR" => "DE30",
        "UK100GBP" => "UK100",
        "JP225USD" => "JP225",
        "WTICOUSD" | "WTI" => "USOIL",
        "BCOUSD" | "BRENT" => "UKOIL",
        _ => return None,
    })
}

pub fn to_exness_symbol(input: &str) -> String {
    let mut raw = input.trim().to_ascii_uppercase();
    if let Some((_, rhs)) = raw.split_once(':') {
        raw = rhs.to_string();
    }
    if raw.ends_with("=X") {
        raw.truncate(raw.len() - 2);
    }
    raw = raw
        .chars()
        .filter(|c| !matches!(c, ' ' | '\t' | '/' | '_' | '-'))
        .collect();
    if raw.is_empty() {
        return String::new();
    }
    if let Some(a) = exness_alias(&raw) {
        return a.to_string();
    }
    raw.chars().filter(|c| c.is_ascii_alphanumeric()).collect()
}

pub fn exness_symbol_meta(input: &str) -> ExnessInstrument {
    let ticker = to_exness_symbol(input);
    if let Some(hit) = exness_catalog().into_iter().find(|r| r.ticker == ticker) {
        return hit;
    }
    let is_jpy = ticker.ends_with("JPY");
    let is_metal = ticker.starts_with("XAU")
        || ticker.starts_with("XAG")
        || ticker.starts_with("XPT")
        || ticker.starts_with("XPD");
    let six_alpha = ticker.len() == 6 && ticker.bytes().all(|b| b.is_ascii_alphabetic());
    let sector = if is_metal {
        "Metals"
    } else if six_alpha {
        "Forex"
    } else {
        "CFDs"
    };
    ExnessInstrument {
        full: format!("EXNESS:{ticker}"),
        ticker: ticker.clone(),
        name: if six_alpha {
            format!("{} / {}", &ticker[..3], &ticker[3..])
        } else {
            ticker
        },
        exchange: "Exness".to_string(),
        kind: if is_metal {
            "Spot Metal"
        } else if sector == "Forex" {
            "Forex"
        } else {
            "CFD"
        }.to_string(),
        sector: sector.to_string(),
        category: if sector == "Forex" { "forex" } else { "futures" }.to_string(),
        precision: if is_metal { 3 } else if sector == "Forex" { if is_jpy { 3 } else { 5 } } else { 2 },
        rank: 100,
        aliases: String::new(),
    }
}

pub fn all_exness_instruments() -> Vec<ExnessInstrument> {
    let mut list = exness_catalog();
    list.sort_by(|a, b| b.rank.cmp(&a.rank).then_with(|| a.ticker.cmp(&b.ticker)));
    list
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OandaInstrument {
    pub full: String,
    pub ticker: String,
    pub instrument: String,
    pub name: String,
    pub exchange: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub sector: String,
    pub category: String,
    pub base_currency: String,
    pub quote_currency: String,
    pub precision: i32,
    pub rank: i32,
    pub aliases: String,
}

fn oa_row(instrument: &str, name: &str, sector: &str, kind: &str, precision: i32, rank: i32, aliases: &str) -> OandaInstrument {
    let ticker = instrument.replace('_', "");
    let mut parts = instrument.split('_');
    let base = parts.next().unwrap_or(&ticker).to_string();
    let quote = parts.next().unwrap_or("USD").to_string();
    let category = match sector {
        "Forex" => "forex",
        "Indices" => "indices",
        _ => "futures",
    };
    OandaInstrument {
        full: format!("OANDA:{ticker}"),
        ticker,
        instrument: instrument.to_string(),
        name: name.to_string(),
        exchange: "OANDA".to_string(),
        kind: kind.to_string(),
        sector: sector.to_string(),
        category: category.to_string(),
        base_currency: base,
        quote_currency: quote,
        precision,
        rank,
        aliases: aliases.to_string(),
    }
}

pub fn default_oanda_catalog() -> Vec<OandaInstrument> {
    vec![
        oa_row("XAU_USD", "Gold / US Dollar", "Metals", "Metal CFD", 3, 1000, "gold xau spot gold"),
        oa_row("XAG_USD", "Silver / US Dollar", "Metals", "Metal CFD", 5, 930, "silver xag spot silver"),
        oa_row("XPT_USD", "Platinum / US Dollar", "Metals", "Metal CFD", 3, 760, "platinum xpt"),
        oa_row("XPD_USD", "Palladium / US Dollar", "Metals", "Metal CFD", 3, 740, "palladium xpd"),
        oa_row("XCU_USD", "Copper / US Dollar", "Metals", "Metal CFD", 4, 730, "copper xcu"),
        oa_row("XAU_EUR", "Gold / Euro", "Metals", "Metal CFD", 3, 750, "gold eur"),
        oa_row("XAU_GBP", "Gold / British Pound", "Metals", "Metal CFD", 3, 720, "gold gbp"),
        oa_row("XAU_AUD", "Gold / Australian Dollar", "Metals", "Metal CFD", 3, 710, "gold aud"),
        oa_row("XAU_JPY", "Gold / Japanese Yen", "Metals", "Metal CFD", 0, 700, "gold jpy"),
        oa_row("XAU_CHF", "Gold / Swiss Franc", "Metals", "Metal CFD", 3, 680, "gold chf"),
        oa_row("XAU_XAG", "Gold / Silver Ratio", "Metals", "Metal CFD", 4, 670, "gold silver ratio"),
        oa_row("EUR_USD", "EUR / USD", "Forex", "Forex", 5, 990, "euro fiber eurusd"),
        oa_row("GBP_USD", "GBP / USD", "Forex", "Forex", 5, 980, "cable pound sterling gbpusd"),
        oa_row("USD_JPY", "USD / JPY", "Forex", "Forex", 3, 975, "ninja yen usdjpy"),
        oa_row("USD_CHF", "USD / CHF", "Forex", "Forex", 5, 910, "swissy franc usdchf"),
        oa_row("AUD_USD", "AUD / USD", "Forex", "Forex", 5, 925, "aussie audusd"),
        oa_row("USD_CAD", "USD / CAD", "Forex", "Forex", 5, 920, "loonie usdcad"),
        oa_row("NZD_USD", "NZD / USD", "Forex", "Forex", 5, 905, "kiwi nzdusd"),
        oa_row("EUR_JPY", "EUR / JPY", "Forex", "Forex", 3, 895, "yuppy"),
        oa_row("GBP_JPY", "GBP / JPY", "Forex", "Forex", 3, 900, "geppy dragon beast"),
        oa_row("EUR_GBP", "EUR / GBP", "Forex", "Forex", 5, 890, "chunnel"),
        oa_row("EUR_AUD", "EUR / AUD", "Forex", "Forex", 5, 845, ""),
        oa_row("EUR_CAD", "EUR / CAD", "Forex", "Forex", 5, 840, ""),
        oa_row("EUR_CHF", "EUR / CHF", "Forex", "Forex", 5, 835, ""),
        oa_row("EUR_NZD", "EUR / NZD", "Forex", "Forex", 5, 825, ""),
        oa_row("GBP_AUD", "GBP / AUD", "Forex", "Forex", 5, 855, ""),
        oa_row("GBP_CAD", "GBP / CAD", "Forex", "Forex", 5, 850, ""),
        oa_row("GBP_CHF", "GBP / CHF", "Forex", "Forex", 5, 830, ""),
        oa_row("GBP_NZD", "GBP / NZD", "Forex", "Forex", 5, 820, ""),
        oa_row("AUD_JPY", "AUD / JPY", "Forex", "Forex", 3, 865, ""),
        oa_row("AUD_CAD", "AUD / CAD", "Forex", "Forex", 5, 815, ""),
        oa_row("AUD_CHF", "AUD / CHF", "Forex", "Forex", 5, 810, ""),
        oa_row("AUD_NZD", "AUD / NZD", "Forex", "Forex", 5, 830, ""),
        oa_row("CAD_JPY", "CAD / JPY", "Forex", "Forex", 3, 835, ""),
        oa_row("CAD_CHF", "CAD / CHF", "Forex", "Forex", 5, 800, ""),
        oa_row("CHF_JPY", "CHF / JPY", "Forex", "Forex", 3, 820, ""),
        oa_row("NZD_JPY", "NZD / JPY", "Forex", "Forex", 3, 825, ""),
        oa_row("NZD_CAD", "NZD / CAD", "Forex", "Forex", 5, 795, ""),
        oa_row("NZD_CHF", "NZD / CHF", "Forex", "Forex", 5, 790, ""),
        oa_row("USD_MXN", "USD / MXN", "Forex", "Forex", 5, 770, "peso"),
        oa_row("USD_ZAR", "USD / ZAR", "Forex", "Forex", 5, 760, "rand"),
        oa_row("USD_TRY", "USD / TRY", "Forex", "Forex", 5, 755, "lira"),
        oa_row("USD_SGD", "USD / SGD", "Forex", "Forex", 5, 765, ""),
        oa_row("USD_HKD", "USD / HKD", "Forex", "Forex", 5, 750, ""),
        oa_row("USD_CNH", "USD / CNH", "Forex", "Forex", 5, 775, "yuan"),
        oa_row("USD_SEK", "USD / SEK", "Forex", "Forex", 5, 740, ""),
        oa_row("USD_NOK", "USD / NOK", "Forex", "Forex", 5, 740, ""),
        oa_row("USD_PLN", "USD / PLN", "Forex", "Forex", 5, 730, ""),
        oa_row("USD_DKK", "USD / DKK", "Forex", "Forex", 5, 710, ""),
        oa_row("USD_HUF", "USD / HUF", "Forex", "Forex", 3, 700, ""),
        oa_row("USD_CZK", "USD / CZK", "Forex", "Forex", 5, 700, ""),
        oa_row("EUR_TRY", "EUR / TRY", "Forex", "Forex", 5, 720, ""),
        oa_row("EUR_SEK", "EUR / SEK", "Forex", "Forex", 5, 715, ""),
        oa_row("EUR_NOK", "EUR / NOK", "Forex", "Forex", 5, 715, ""),
        oa_row("EUR_PLN", "EUR / PLN", "Forex", "Forex", 5, 710, ""),
        oa_row("EUR_ZAR", "EUR / ZAR", "Forex", "Forex", 5, 705, ""),
        oa_row("GBP_ZAR", "GBP / ZAR", "Forex", "Forex", 5, 695, ""),
        oa_row("NAS100_USD", "US Nas 100", "Indices", "Index CFD", 2, 970, "nasdaq ndx us100 nq nas100usd"),
        oa_row("SPX500_USD", "US SPX 500", "Indices", "Index CFD", 2, 965, "sp500 spx es spy us500"),
        oa_row("US30_USD", "US Wall St 30", "Indices", "Index CFD", 2, 960, "dow djia dji ym dow30"),
        oa_row("US2000_USD", "US Russ 2000", "Indices", "Index CFD", 2, 860, "russell rty iwm"),
        oa_row("DE30_EUR", "Germany 30 / 40", "Indices", "Index CFD", 2, 920, "dax de40 ger40"),
        oa_row("UK100_GBP", "UK 100", "Indices", "Index CFD", 2, 895, "ftse uk100"),
        oa_row("JP225_USD", "Japan 225 (USD)", "Indices", "Index CFD", 2, 875, "nikkei n225"),
        oa_row("JP225Y_JPY", "Japan 225 (JPY)", "Indices", "Index CFD", 1, 865, "nikkei jpy"),
        oa_row("FR40_EUR", "France 40", "Indices", "Index CFD", 2, 845, "cac40"),
        oa_row("EU50_EUR", "Europe 50", "Indices", "Index CFD", 2, 850, "stoxx50 eurostoxx"),
        oa_row("HK33_HKD", "Hong Kong 33", "Indices", "Index CFD", 1, 840, "hang seng hsi"),
        oa_row("AU200_AUD", "Australia 200", "Indices", "Index CFD", 2, 835, "asx200"),
        oa_row("CN50_USD", "China A50", "Indices", "Index CFD", 2, 830, ""),
        oa_row("SG30_SGD", "Singapore 30", "Indices", "Index CFD", 2, 790, ""),
        oa_row("ES35_EUR", "Spain 35", "Indices", "Index CFD", 2, 785, "ibex35"),
        oa_row("NL25_EUR", "Netherlands 25", "Indices", "Index CFD", 2, 780, "aex25"),
        oa_row("CH20_CHF", "Switzerland 20", "Indices", "Index CFD", 2, 785, "smi"),
        oa_row("CHINAH_HKD", "China H Shares", "Indices", "Index CFD", 1, 775, ""),
        oa_row("WTICO_USD", "West Texas Oil", "Commodities", "Commodity CFD", 3, 940, "usoil wti crude oil cl"),
        oa_row("BCO_USD", "Brent Crude Oil", "Commodities", "Commodity CFD", 3, 915, "ukoil brent oil"),
        oa_row("NATGAS_USD", "Natural Gas", "Commodities", "Commodity CFD", 4, 870, "ng natgas gas"),
        oa_row("SOYBN_USD", "Soybeans", "Commodities", "Commodity CFD", 3, 760, ""),
        oa_row("CORN_USD", "Corn", "Commodities", "Commodity CFD", 3, 760, ""),
        oa_row("WHEAT_USD", "Wheat", "Commodities", "Commodity CFD", 3, 760, ""),
        oa_row("SUGAR_USD", "Sugar", "Commodities", "Commodity CFD", 4, 750, ""),
        oa_row("USB10Y_USD", "US 10Y T-Note", "Bonds", "Bond CFD", 4, 830, "10y treasury zn"),
        oa_row("USB02Y_USD", "US 2Y T-Note", "Bonds", "Bond CFD", 4, 790, "2y treasury zt"),
        oa_row("USB05Y_USD", "US 5Y T-Note", "Bonds", "Bond CFD", 4, 790, "5y treasury zf"),
        oa_row("USB30Y_USD", "US T-Bond", "Bonds", "Bond CFD", 4, 810, "30y treasury zb"),
        oa_row("DE10YB_EUR", "Bund", "Bonds", "Bond CFD", 4, 815, "bund"),
        oa_row("UK10YB_GBP", "UK 10Y Gilt", "Bonds", "Bond CFD", 4, 795, "gilt"),
    ]
}

fn oanda_short_alias(s: &str) -> Option<&'static str> {
    Some(match s {
        "GOLD" => "XAU_USD",
        "SILVER" => "XAG_USD",
        "PLATINUM" => "XPT_USD",
        "PALLADIUM" => "XPD_USD",
        "COPPER" => "XCU_USD",
        "US100" | "NAS100" | "USTEC" | "NQ" => "NAS100_USD",
        "US500" | "SPX500" | "SPX" => "SPX500_USD",
        "US30" | "DJ30" | "DOW" => "US30_USD",
        "US2000" => "US2000_USD",
        "DE40" | "DE30" | "GER40" | "GER30" | "DAX" => "DE30_EUR",
        "UK100" | "FTSE100" => "UK100_GBP",
        "JP225" | "NIKKEI" => "JP225_USD",
        "USOIL" | "WTI" | "WTICOUSD" => "WTICO_USD",
        "UKOIL" | "BRENT" | "BCOUSD" => "BCO_USD",
        "NATGAS" => "NATGAS_USD",
        _ => return None,
    })
}

const KNOWN_QUOTES: &[&str] = &[
    "USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "NZD", "HKD", "SGD", "TRY", "ZAR", "MXN",
    "CNH", "SEK", "NOK", "PLN", "DKK", "HUF", "CZK", "XAG", "XAU",
];

pub fn oanda_sector_for(name: &str, api_type: &str) -> &'static str {
    let n = name.to_ascii_uppercase();
    let t = api_type.to_ascii_uppercase();
    if t == "METAL" || n.starts_with("XAU_") || n.starts_with("XAG_") || n.starts_with("XPT_") || n.starts_with("XPD_") || n.starts_with("XCU_") {
        return "Metals";
    }
    if t == "CURRENCY" {
        return "Forex";
    }
    if n.starts_with("USB") || n.starts_with("DE10YB") || n.starts_with("UK10YB") || n.starts_with("JP10YB") {
        return "Bonds";
    }
    if n.starts_with("WTICO_") || n.starts_with("BCO_") || n.starts_with("NATGAS_") || n.starts_with("SOYBN_") || n.starts_with("CORN_") || n.starts_with("WHEAT_") || n.starts_with("SUGAR_") {
        return "Commodities";
    }
    "Indices"
}

pub fn to_oanda_instrument(input: &str) -> String {
    let mut raw = input.trim().to_ascii_uppercase();
    if let Some(rest) = raw.strip_prefix("OANDA:") {
        raw = rest.to_string();
    }
    if raw.ends_with("=X") {
        raw.truncate(raw.len() - 2);
    }
    let mut normalized = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch == ' ' || ch == '/' {
            normalized.push('_');
        } else {
            normalized.push(ch);
        }
    }
    if normalized.is_empty() {
        return String::new();
    }
    if let Some(a) = oanda_short_alias(&normalized) {
        return a.to_string();
    }
    let plain = normalized.replace('_', "");
    if let Some(a) = oanda_short_alias(&plain) {
        return a.to_string();
    }
    let cat = default_oanda_catalog();
    if let Some(hit) = cat.iter().find(|e| e.instrument == normalized || e.ticker == plain || e.instrument == plain) {
        return hit.instrument.clone();
    }
    if normalized.contains('_')
        && normalized.split('_').all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_alphanumeric()))
    {
        return normalized;
    }
    if plain.len() == 6 && plain.bytes().all(|b| b.is_ascii_alphabetic()) {
        return format!("{}_{}", &plain[..3], &plain[3..]);
    }
    for q in KNOWN_QUOTES {
        if plain.ends_with(q) && plain.len() > q.len() {
            return format!("{}_{q}", &plain[..plain.len() - q.len()]);
        }
    }
    normalized
}

pub fn oanda_symbol_meta(input: &str) -> OandaInstrument {
    let instrument = to_oanda_instrument(input);
    let plain_in = input.trim().to_ascii_uppercase().trim_start_matches("OANDA:").replace('_', "");
    let cat = default_oanda_catalog();
    if let Some(hit) = cat.into_iter().find(|e| e.instrument == instrument || e.ticker == plain_in) {
        return hit;
    }
    let ticker = instrument.replace('_', "");
    let mut parts = instrument.split('_');
    let base = parts.next().unwrap_or(&ticker).to_string();
    let quote = parts.next().unwrap_or("USD").to_string();
    let is_jpy = quote == "JPY";
    let is_fx = base.len() == 3 && quote.len() == 3 && base.bytes().all(|b| b.is_ascii_alphabetic()) && quote.bytes().all(|b| b.is_ascii_alphabetic());
    let sector = oanda_sector_for(&instrument, if is_fx { "CURRENCY" } else { "CFD" });
    OandaInstrument {
        full: format!("OANDA:{ticker}"),
        ticker,
        instrument,
        name: format!("{base} / {quote}"),
        exchange: "OANDA".to_string(),
        kind: if sector == "Forex" {
            "Forex".to_string()
        } else {
            format!("{} CFD", sector.trim_end_matches('s'))
        },
        sector: sector.to_string(),
        category: if sector == "Forex" { "forex" } else if sector == "Indices" { "indices" } else { "futures" }.to_string(),
        base_currency: base,
        quote_currency: quote,
        precision: if sector == "Forex" { if is_jpy { 3 } else { 5 } } else { 2 },
        rank: 100,
        aliases: String::new(),
    }
}

pub struct OandaCatalogStore {
    by_instrument: RwLock<BTreeMap<String, OandaInstrument>>,
}

impl Default for OandaCatalogStore {
    fn default() -> Self {
        let mut map = BTreeMap::new();
        for item in default_oanda_catalog() {
            map.insert(item.instrument.clone(), item);
        }
        Self { by_instrument: RwLock::new(map) }
    }
}

impl OandaCatalogStore {
    pub fn all(&self) -> Vec<OandaInstrument> {
        let map = self.by_instrument.read().unwrap();
        let mut rows: Vec<_> = map.values().cloned().collect();
        rows.sort_by(|a, b| b.rank.cmp(&a.rank).then_with(|| a.ticker.cmp(&b.ticker)));
        rows
    }

    pub fn merge(&self, api_instruments: &[Value]) -> Vec<OandaInstrument> {
        let mut map = self.by_instrument.write().unwrap();
        for inst in api_instruments {
            let Some(obj) = inst.as_object() else { continue; };
            let code = obj
                .get("instrument")
                .or_else(|| obj.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_ascii_uppercase();
            if code.is_empty() || !code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
                continue;
            }
            let prev = map.get(&code).cloned();
            let api_type = obj.get("type").and_then(|v| v.as_str()).unwrap_or("");
            let sector = prev
                .as_ref()
                .map(|p| p.sector.clone())
                .or_else(|| obj.get("sector").and_then(|v| v.as_str()).map(|s| s.to_string()))
                .unwrap_or_else(|| oanda_sector_for(&code, api_type).to_string());
            let kind = prev
                .as_ref()
                .map(|p| p.kind.clone())
                .unwrap_or_else(|| if sector == "Forex" { "Forex".into() } else { format!("{} CFD", sector.trim_end_matches('s')) });
            let ticker = code.replace('_', "");
            let mut parts = code.split('_');
            let base = parts.next().unwrap_or(&ticker).to_string();
            let quote = parts.next().unwrap_or("USD").to_string();
            let precision = obj
                .get("displayPrecision")
                .or_else(|| obj.get("precision"))
                .and_then(|v| v.as_i64())
                .map(|n| n as i32)
                .unwrap_or_else(|| prev.as_ref().map(|p| p.precision).unwrap_or(5));
            let name = prev
                .as_ref()
                .map(|p| p.name.clone())
                .or_else(|| obj.get("displayName").and_then(|v| v.as_str()).map(|s| s.to_string()))
                .unwrap_or_else(|| format!("{base} / {quote}"));
            let category = prev
                .as_ref()
                .map(|p| p.category.clone())
                .unwrap_or_else(|| if sector == "Forex" { "forex" } else if sector == "Indices" { "indices" } else { "futures" }.to_string());
            let rank = prev
                .as_ref()
                .map(|p| p.rank)
                .or_else(|| obj.get("rank").and_then(|v| v.as_i64()).map(|n| n as i32))
                .unwrap_or(300);
            let aliases = prev
                .as_ref()
                .map(|p| p.aliases.clone())
                .unwrap_or_default();
            map.insert(
                code.clone(),
                OandaInstrument {
                    full: format!("OANDA:{ticker}"),
                    ticker,
                    instrument: code,
                    name,
                    exchange: "OANDA".to_string(),
                    kind,
                    sector,
                    category,
                    base_currency: base,
                    quote_currency: quote,
                    precision,
                    rank,
                    aliases,
                },
            );
        }
        let mut rows: Vec<_> = map.values().cloned().collect();
        rows.sort_by(|a, b| b.rank.cmp(&a.rank).then_with(|| a.ticker.cmp(&b.ticker)));
        rows
    }
}

pub fn metal_futures(query: &str) -> Vec<Value> {
    let trimmed = query.trim().to_ascii_uppercase().replace(['/', ' ', '\t'], "");
    let base = trimmed.strip_suffix("USD").unwrap_or(&trimmed);
    let hit = match base {
        "XAU" => Some(("GC=F", "Gold futures (COMEX)", "COMEX")),
        "XAG" => Some(("SI=F", "Silver futures (COMEX)", "COMEX")),
        "XPT" => Some(("PL=F", "Platinum futures (NYMEX)", "NYMEX")),
        "XPD" => Some(("PA=F", "Palladium futures (NYMEX)", "NYMEX")),
        _ => None,
    };
    match hit {
        Some((symbol, name, exchange)) => vec![json!({
            "symbol": symbol,
            "name": name,
            "exchange": exchange,
            "type": "Futures",
            "quoteType": "FUTURE",
            "alias": true,
        })],
        None => vec![],
    }
}
