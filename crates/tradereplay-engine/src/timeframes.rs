use crate::types::{Bar, DAY_SEC};
use chrono::{Datelike, TimeZone, Utc};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

const MONTH_SEC: i64 = 2_629_800;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TfUnit {
    Minute,
    Hour,
    Day,
    Week,
    Month,
}

impl TfUnit {
    pub fn as_str(&self) -> &'static str {
        match self {
            TfUnit::Minute => "m",
            TfUnit::Hour => "h",
            TfUnit::Day => "D",
            TfUnit::Week => "W",
            TfUnit::Month => "M",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Timeframe {
    pub id: String,
    pub n: i64,
    pub unit: TfUnit,
    pub sec: i64,
    pub daily: bool,
    pub label: String,
}

pub fn make_tf(n: i64, unit: TfUnit) -> Option<Timeframe> {
    if n < 1 {
        return None;
    }
    match unit {
        TfUnit::Minute => {
            if n > 1440 {
                return None;
            }
            if n % 60 == 0 {
                return make_tf(n / 60, TfUnit::Hour);
            }
        }
        TfUnit::Hour => {
            if n > 24 {
                return None;
            }
            if n == 24 {
                return make_tf(1, TfUnit::Day);
            }
        }
        TfUnit::Day => {
            if n > 365 {
                return None;
            }
        }
        TfUnit::Week => {
            if n > 52 {
                return None;
            }
        }
        TfUnit::Month => {
            if n > 12 {
                return None;
            }
        }
    }
    let unit_sec = match unit {
        TfUnit::Minute => 60,
        TfUnit::Hour => 3600,
        TfUnit::Day => DAY_SEC,
        TfUnit::Week => 7 * DAY_SEC,
        TfUnit::Month => MONTH_SEC,
    };
    let daily = matches!(unit, TfUnit::Day | TfUnit::Week | TfUnit::Month);
    let label = if daily {
        if n == 1 {
            unit.as_str().to_string()
        } else {
            format!("{n}{}", unit.as_str())
        }
    } else {
        let u = if unit == TfUnit::Hour { "H" } else { "m" };
        format!("{n}{u}")
    };
    Some(Timeframe {
        id: format!("{n}{}", unit.as_str()),
        n,
        unit,
        sec: n * unit_sec,
        daily,
        label,
    })
}

pub fn parse_tf(text: &str) -> Option<Timeframe> {
    let s: String = text.chars().filter(|c| !c.is_whitespace()).collect();
    if s.is_empty() {
        return None;
    }
    let split_idx = s.find(|c: char| !c.is_ascii_digit()).unwrap_or(s.len());
    let digits = &s[..split_idx];
    let word = &s[split_idx..];
    if digits.len() > 4 || word.len() > 7 || !word.chars().all(|c| c.is_ascii_alphabetic()) {
        return None;
    }
    if digits.is_empty() && word.is_empty() {
        return None;
    }
    let n: i64 = if digits.is_empty() { 1 } else { digits.parse().ok()? };
    let unit = if word.is_empty() {
        if digits.is_empty() {
            return None;
        }
        TfUnit::Minute
    } else if word == "m" {
        TfUnit::Minute
    } else if word == "M" {
        TfUnit::Month
    } else {
        match word.to_ascii_lowercase().as_str() {
            "min" | "mins" | "minute" | "minutes" => TfUnit::Minute,
            "h" | "hr" | "hrs" | "hour" | "hours" => TfUnit::Hour,
            "d" | "day" | "days" => TfUnit::Day,
            "w" | "wk" | "wks" | "week" | "weeks" => TfUnit::Week,
            "mo" | "mon" | "mos" | "mth" | "month" | "months" => TfUnit::Month,
            _ => return None,
        }
    };
    make_tf(n, unit)
}

#[derive(Debug, Clone)]
pub struct NativePlan {
    pub base: Timeframe,
    pub native: String,
    pub factor: i64,
    pub agg_sec: Option<i64>,
    pub agg_unit: Option<TfUnit>,
}

#[derive(Debug, Clone)]
pub struct YahooPlan {
    pub interval: String,
    pub full: bool,
    pub range: Option<String>,
    pub live: String,
    pub spacing: i64,
    pub daily: bool,
    pub aggregate: Option<i64>,
}

fn yahoo_days(base: &Timeframe) -> i64 {
    match base.id.as_str() {
        "1m" => 7,
        "1h" => 730,
        _ => 60,
    }
}

pub fn native_map(source: &str) -> Vec<(&'static str, &'static str)> {
    match source {
        "binance" | "binancef" => vec![
            ("1m", "1m"), ("3m", "3m"), ("5m", "5m"), ("15m", "15m"), ("30m", "30m"),
            ("1h", "1h"), ("2h", "2h"), ("4h", "4h"), ("6h", "6h"), ("8h", "8h"), ("12h", "12h"),
            ("1D", "1d"), ("1W", "1w"), ("1M", "1M"),
        ],
        "yahoo" => vec![
            ("1m", "1m"), ("2m", "2m"), ("5m", "5m"), ("15m", "15m"), ("30m", "30m"),
            ("1h", "60m"), ("1D", "1d"), ("1W", "1wk"), ("1M", "1mo"),
        ],
        "oanda" => vec![
            ("1m", "M1"), ("2m", "M2"), ("4m", "M4"), ("5m", "M5"), ("10m", "M10"), ("15m", "M15"), ("30m", "M30"),
            ("1h", "H1"), ("2h", "H2"), ("3h", "H3"), ("4h", "H4"), ("6h", "H6"), ("8h", "H8"), ("12h", "H12"),
            ("1D", "D"), ("1W", "W"), ("1M", "M"),
        ],
        "exness" => vec![("1m", "1m"), ("1h", "1h")],
        _ => vec![],
    }
}

pub fn base_plan(tf: &Timeframe, source: &str) -> Option<NativePlan> {
    let map = native_map(source);
    if let Some((_, nat)) = map.iter().find(|(id, _)| *id == tf.id) {
        return Some(NativePlan {
            base: tf.clone(),
            native: (*nat).to_string(),
            factor: 1,
            agg_sec: None,
            agg_unit: None,
        });
    }
    if tf.daily {
        let base_tf = if map.iter().any(|(id, _)| *id == "1D") {
            make_tf(1, TfUnit::Day)?
        } else {
            make_tf(1, TfUnit::Hour)?
        };
        let nat = map.iter().find(|(id, _)| *id == base_tf.id)?.1;
        return Some(NativePlan {
            factor: ((tf.sec as f64) / (base_tf.sec as f64)).round() as i64,
            base: base_tf,
            native: nat.to_string(),
            agg_sec: None,
            agg_unit: Some(tf.unit),
        });
    }
    let mut best: Option<(Timeframe, &'static str)> = None;
    for (id, nat) in map {
        let Some(b) = parse_tf(id) else { continue; };
        if b.daily || tf.sec % b.sec != 0 {
            continue;
        }
        let take = match &best {
            None => true,
            Some((prev, _)) => {
                if source == "yahoo" {
                    let rb = yahoo_days(&b);
                    let rp = yahoo_days(prev);
                    rb > rp || (rb == rp && b.sec > prev.sec)
                } else {
                    b.sec > prev.sec
                }
            }
        };
        if take {
            best = Some((b, nat));
        }
    }
    let (base, nat) = best?;
    Some(NativePlan {
        factor: tf.sec / base.sec,
        base,
        native: nat.to_string(),
        agg_sec: Some(tf.sec),
        agg_unit: None,
    })
}

pub fn yahoo_plan(tf: &Timeframe) -> Option<YahooPlan> {
    let plan = base_plan(tf, "yahoo")?;
    if tf.daily {
        let live = match tf.id.as_str() {
            "1D" => "5d",
            "1W" => "1mo",
            _ => "3mo",
        };
        let spacing = match tf.id.as_str() {
            "1D" => DAY_SEC,
            "1W" => 7 * DAY_SEC,
            _ => 28 * DAY_SEC,
        };
        return Some(YahooPlan {
            interval: plan.native,
            full: true,
            range: None,
            live: live.to_string(),
            spacing,
            daily: true,
            aggregate: None,
        });
    }
    let days = yahoo_days(&plan.base);
    Some(YahooPlan {
        interval: plan.native,
        full: false,
        range: Some(format!("{days}d")),
        live: if plan.base.sec >= 3600 { "5d" } else { "1d" }.to_string(),
        spacing: plan.base.sec,
        daily: false,
        aggregate: if plan.factor > 1 { Some(tf.sec) } else { None },
    })
}

/// UTC offset in seconds for IANA timezone on the UTC day holding `t`, or `fallback`.
pub fn tz_offset(tz_name: &str, t: i64) -> Option<i64> {
    let tz: Tz = tz_name.parse().ok()?;
    let day = t.div_euclid(DAY_SEC);
    let noon = day * DAY_SEC + 12 * 3600;
    let dt = Utc.timestamp_opt(noon, 0).single()?;
    use chrono::Offset;
    Some(dt.with_timezone(&tz).offset().fix().local_minus_utc() as i64)
}

pub fn offset_at(tz_name: Option<&str>, t: i64, fallback: i64) -> i64 {
    tz_name
        .and_then(|name| tz_offset(name, t))
        .unwrap_or(fallback)
}

pub fn chart_bucket_utc(tz_name: Option<&str>, fallback_off: i64, time: i64, source_time: i64, source_utc: i64) -> i64 {
    if time == source_time {
        return source_utc;
    }
    let estimate = source_utc + time - source_time;
    let utc = time - offset_at(tz_name, estimate, fallback_off);
    time - offset_at(tz_name, utc, fallback_off)
}

pub fn group_bars<F, U>(bars: &[Bar], bucket: F, utc_at: Option<U>) -> Vec<Bar>
where
    F: Fn(i64) -> i64,
    U: Fn(i64, &Bar) -> i64,
{
    let mut out: Vec<Bar> = Vec::new();
    for b in bars {
        let t = bucket(b.time);
        if let Some(cur) = out.last_mut().filter(|c| c.time == t) {
            cur.high = cur.high.max(b.high);
            cur.low = cur.low.min(b.low);
            cur.close = b.close;
            cur.volume += b.volume;
        } else {
            let utc_time = b.utc_time.map(|u| {
                if let Some(ref f) = utc_at {
                    f(t, b)
                } else {
                    u + t - b.time
                }
            });
            out.push(Bar {
                time: t,
                utc_time,
                open: b.open,
                high: b.high,
                low: b.low,
                close: b.close,
                volume: b.volume,
            });
        }
    }
    out
}

pub fn utc_bucket(t: i64, tf: &Timeframe) -> i64 {
    if tf.unit == TfUnit::Month {
        if let Some(dt) = Utc.timestamp_opt(t, 0).single() {
            if let Some(first) = Utc.with_ymd_and_hms(dt.year(), dt.month(), 1, 0, 0, 0).single() {
                return first.timestamp();
            }
        }
    }
    let day = t.div_euclid(DAY_SEC);
    if tf.unit == TfUnit::Week {
        let wd = (day + 3).rem_euclid(7);
        return (day - wd) * DAY_SEC;
    }
    day * DAY_SEC + ((t - day * DAY_SEC).div_euclid(tf.sec)) * tf.sec
}

pub fn aggregate_utc(bars: &[Bar], tf: &Timeframe) -> Vec<Bar> {
    if bars.is_empty() {
        return Vec::new();
    }
    let mut out = group_bars(bars, |t| utc_bucket(t, tf), None::<fn(i64, &Bar) -> i64>);
    if out.len() > 1 && out[0].time < bars[0].time {
        out.remove(0);
    }
    out
}

pub fn session_start(t: i64, open: Option<i64>, starts: Option<&[i64]>) -> Option<i64> {
    if let Some(st) = starts {
        if !st.is_empty() {
            let idx = st.partition_point(|&s| s <= t);
            if idx > 0 && t - st[idx - 1] < DAY_SEC {
                return Some(st[idx - 1]);
            }
        }
    }
    let op = open?;
    Some((t - op).div_euclid(DAY_SEC) * DAY_SEC + op)
}

pub fn aggregate_sessions<A, U>(bars: &[Bar], size: i64, anchor: Option<A>, trim_first: bool, utc_at: Option<U>) -> Vec<Bar>
where
    A: Fn(i64) -> Option<i64>,
    U: Fn(i64, &Bar) -> i64,
{
    if bars.is_empty() {
        return Vec::new();
    }
    let mut anchors: HashMap<i64, i64> = HashMap::new();
    let mut days: Vec<i64> = Vec::new();
    for b in bars {
        let d = b.time.div_euclid(DAY_SEC);
        if !anchors.contains_key(&d) {
            anchors.insert(d, b.time);
            days.push(d);
        }
    }
    if days.len() > 1 {
        let tod = |t: i64| t - t.div_euclid(DAY_SEC) * DAY_SEC;
        let first = anchors[&days[0]];
        let next = anchors[&days[1]];
        if tod(next) < tod(first) {
            anchors.insert(days[0], days[0] * DAY_SEC + tod(next));
        }
    }
    let bucket = |t: i64| -> i64 {
        let a = anchor
            .as_ref()
            .and_then(|f| f(t))
            .unwrap_or_else(|| anchors.get(&t.div_euclid(DAY_SEC)).copied().unwrap_or(t));
        a + (t - a).div_euclid(size) * size
    };
    let mut out = group_bars(bars, bucket, utc_at);
    if trim_first && out.len() > 1 && out[0].time < bars[0].time {
        out.remove(0);
    }
    out
}

pub fn interval_sec(iv: &str) -> i64 {
    let s = iv.trim();
    let num_end = s.find(|c: char| !c.is_ascii_digit()).unwrap_or(0);
    if num_end == 0 || num_end >= s.len() {
        return 60;
    }
    let n: i64 = s[..num_end].parse().unwrap_or(1);
    let unit = s.as_bytes()[num_end] as char;
    let mul = match unit {
        'm' => 60,
        'h' => 3600,
        'd' | 'D' => DAY_SEC,
        'w' | 'W' => 7 * DAY_SEC,
        'M' => MONTH_SEC,
        _ => 60,
    };
    n * mul
}
