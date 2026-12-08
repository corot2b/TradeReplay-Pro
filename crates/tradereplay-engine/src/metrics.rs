use chrono::{DateTime, Datelike, TimeZone, Timelike, Utc, Weekday};
use chrono_tz::Tz;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};

const DAY_MS: i64 = 86_400_000;
const WEEKDAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const SESSIONS: [(&str, &str, u32, u32); 4] = [
    ("out", "Out of session", 21, 24),
    ("asia", "Asia", 0, 7),
    ("london", "London", 7, 12),
    ("newyork", "New York", 12, 21),
];
const MAE_BINS: [&str; 16] = [
    "0.0", "0.2", "0.4", "0.6", "0.8", "1.0", "1.2", "1.4",
    "1.6", "1.8", "2.0", "2.2", "2.4", "2.6", "2.8", ">=3.0",
];
const MONTH_NAMES: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

fn to_millis(val: Option<&Value>) -> i64 {
    let Some(v) = val else { return 0; };
    let n = match v {
        Value::Number(n) => n.as_f64().unwrap_or(0.0),
        Value::String(s) => s.parse::<f64>().unwrap_or(0.0),
        _ => 0.0,
    };
    if !n.is_finite() || n <= 0.0 {
        return 0;
    }
    if n > 1e12 {
        n.round() as i64
    } else {
        (n * 1000.0).round() as i64
    }
}

#[derive(Debug, Clone)]
struct NormTrade {
    index: usize,
    id: String,
    symbol: String,
    side: &'static str,
    qty: f64,
    entry: Option<f64>,
    exit: Option<f64>,
    pnl: f64,
    pnl_pct: Option<f64>,
    open_time: i64,
    close_time: i64,
    duration_ms: Option<i64>,
    risk: Option<f64>,
    mae_r: Option<f64>,
    mfe_r: Option<f64>,
    tags: Vec<String>,
    reason: Value,
    strategy: Value,
    session_id: Value,
    session_name: Value,
    session_mode: Value,
}

impl NormTrade {
    fn to_json(&self) -> Value {
        json!({
            "index": self.index,
            "id": self.id,
            "symbol": self.symbol,
            "side": self.side,
            "qty": self.qty,
            "entry": self.entry,
            "exit": self.exit,
            "pnl": self.pnl,
            "pnlPct": self.pnl_pct,
            "openTime": self.open_time,
            "closeTime": self.close_time,
            "durationMs": self.duration_ms,
            "risk": self.risk,
            "maeR": self.mae_r,
            "mfeR": self.mfe_r,
            "tags": self.tags,
            "reason": self.reason,
            "strategy": self.strategy,
            "sessionId": self.session_id,
            "sessionName": self.session_name,
            "sessionMode": self.session_mode,
        })
    }
}

#[derive(Debug, Clone, Copy)]
struct TzParts {
    year: i32,
    month: u32,
    day: u32,
    weekday: usize,
    hour: u32,
    minute: u32,
}

fn tz_parts(ms: i64, time_zone: &str) -> TzParts {
    let dt_utc: DateTime<Utc> = Utc.timestamp_millis_opt(ms).single().unwrap_or_else(|| Utc.timestamp_millis_opt(0).unwrap());
    let tz: Option<Tz> = if time_zone.is_empty() || time_zone == "UTC" || time_zone == "Etc/UTC" || time_zone == "local" {
        None
    } else {
        time_zone.parse().ok()
    };
    let (year, month, day, wd, hour, minute) = match tz {
        Some(t) => {
            let local = dt_utc.with_timezone(&t);
            (local.year(), local.month(), local.day(), local.weekday(), local.hour(), local.minute())
        }
        None => (dt_utc.year(), dt_utc.month(), dt_utc.day(), dt_utc.weekday(), dt_utc.hour(), dt_utc.minute()),
    };
    let weekday = match wd {
        Weekday::Sun => 0,
        Weekday::Mon => 1,
        Weekday::Tue => 2,
        Weekday::Wed => 3,
        Weekday::Thu => 4,
        Weekday::Fri => 5,
        Weekday::Sat => 6,
    };
    TzParts { year, month, day, weekday, hour, minute }
}

fn session_of_hour(hour: u32) -> &'static str {
    SESSIONS
        .iter()
        .find(|&&(_, _, from, to)| hour >= from && hour < to)
        .map(|&(id, _, _, _)| id)
        .unwrap_or("out")
}

#[derive(Debug, Clone, Default)]
struct Bucket {
    total: usize,
    wins: usize,
    losses: usize,
    be: usize,
    pos: f64,
    neg: f64,
    pnl: f64,
    r_sum: f64,
    r_count: usize,
}

impl Bucket {
    fn add(&mut self, t: &NormTrade, outcome: &str) {
        self.total += 1;
        self.pnl += t.pnl;
        match outcome {
            "win" => {
                self.wins += 1;
                self.pos += t.pnl;
            }
            "loss" => {
                self.losses += 1;
                self.neg += -t.pnl;
            }
            _ => {
                self.be += 1;
            }
        }
        if let Some(risk) = t.risk.filter(|r| *r > 0.0) {
            self.r_sum += t.pnl / risk;
            self.r_count += 1;
        }
    }

    fn finish_with(&self, mut obj: serde_json::Map<String, Value>) -> Value {
        let decided = self.wins + self.losses;
        let pct = if decided > 0 { Some((self.wins as f64 / decided as f64) * 100.0) } else { None };
        let avg = if self.total > 0 { self.pnl / self.total as f64 } else { 0.0 };
        let avg_rr = if self.r_count > 0 { Some(self.r_sum / self.r_count as f64) } else { None };
        let pf = if self.neg > 0.0 {
            Some(self.pos / self.neg)
        } else {
            None
        };
        obj.insert("total".into(), json!(self.total));
        obj.insert("wins".into(), json!(self.wins));
        obj.insert("losses".into(), json!(self.losses));
        obj.insert("be".into(), json!(self.be));
        obj.insert("pos".into(), json!(self.pos));
        obj.insert("neg".into(), json!(self.neg));
        obj.insert("pnl".into(), json!(self.pnl));
        obj.insert("rSum".into(), json!(self.r_sum));
        obj.insert("rCount".into(), json!(self.r_count));
        obj.insert("pct".into(), json!(pct));
        obj.insert("avg".into(), json!(avg));
        obj.insert("avgRR".into(), json!(avg_rr));
        obj.insert("profitFactor".into(), json!(pf));
        Value::Object(obj)
    }
}

fn month_label(key: &str) -> String {
    let mut parts = key.split('-');
    let y = parts.next().unwrap_or("1970");
    let m: usize = parts.next().and_then(|s| s.parse().ok()).unwrap_or(1);
    let m_name = MONTH_NAMES.get(m.saturating_sub(1)).copied().unwrap_or("Jan");
    let yy = y.get(y.len().saturating_sub(2)..).unwrap_or(y);
    format!("{m_name} '{yy}")
}

fn date_label(key: &str) -> String {
    let mut parts = key.split('-');
    let _y = parts.next();
    let m: usize = parts.next().and_then(|s| s.parse().ok()).unwrap_or(1);
    let d: u32 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(1);
    let m_name = MONTH_NAMES.get(m.saturating_sub(1)).copied().unwrap_or("Jan");
    format!("{m_name} {d}")
}

fn resample_curve(points: &[Value], bucket_ms: i64) -> Vec<Value> {
    if bucket_ms <= 0 || points.len() <= 2 {
        return points.to_vec();
    }
    let mut map: BTreeMap<i64, Value> = BTreeMap::new();
    for pt in points {
        let t = pt.get("t").and_then(|v| v.as_i64()).unwrap_or(0);
        let key = if t != 0 { t.div_euclid(bucket_ms) * bucket_ms } else { 0 };
        map.insert(key, pt.clone());
    }
    let out: Vec<Value> = map.into_values().collect();
    if out.len() >= 2 { out } else { points.to_vec() }
}

fn std_dev(list: &[f64]) -> f64 {
    if list.len() < 2 {
        return 0.0;
    }
    let mean = list.iter().sum::<f64>() / list.len() as f64;
    let var = list.iter().map(|x| (x - mean).powi(2)).sum::<f64>() / (list.len() - 1) as f64;
    var.sqrt()
}

pub fn compute_metrics(raw_trades: &[Value], start_balance: f64) -> Value {
    let time_zone = "UTC";
    let be_threshold = 0.0_f64;

    let mut normalized: Vec<NormTrade> = raw_trades
        .iter()
        .enumerate()
        .filter_map(|(i, raw)| {
            let obj = raw.as_object()?;
            let pnl = obj.get("pnl").and_then(|v| v.as_f64()).filter(|v| v.is_finite())?;
            let close_time = to_millis(
                obj.get("exitTime")
                    .or_else(|| obj.get("closeTime"))
                    .or_else(|| obj.get("time"))
                    .or_else(|| obj.get("closedAt")),
            );
            let open_raw = to_millis(
                obj.get("entryTime")
                    .or_else(|| obj.get("openTime"))
                    .or_else(|| obj.get("openedAt")),
            );
            let open_time = if open_raw != 0 { open_raw } else { close_time };
            let side_s = obj.get("side").and_then(|v| v.as_str()).unwrap_or("").to_ascii_lowercase();
            let side = if side_s == "sell" || side_s == "short" { "sell" } else { "buy" };
            let risk = obj
                .get("risk")
                .or_else(|| obj.get("initialRisk"))
                .and_then(|v| v.as_f64())
                .filter(|r| r.is_finite() && *r > 0.0);
            let mae_r = obj.get("maeR").and_then(|v| v.as_f64()).filter(|v| v.is_finite());
            let mfe_r = obj.get("mfeR").and_then(|v| v.as_f64()).filter(|v| v.is_finite());
            let pnl_pct = obj.get("pnlPct").and_then(|v| v.as_f64()).filter(|v| v.is_finite());
            let tags = match obj.get("tags") {
                Some(Value::Array(arr)) => arr
                    .iter()
                    .filter_map(|x| x.as_str().map(|s| s.trim().to_string()))
                    .filter(|s| !s.is_empty())
                    .collect(),
                Some(Value::String(s)) => s
                    .split(',')
                    .map(|x| x.trim().to_string())
                    .filter(|x| !x.is_empty())
                    .collect(),
                _ => Vec::new(),
            };
            let duration_ms = if open_time > 0 && close_time >= open_time {
                Some(close_time - open_time)
            } else {
                None
            };
            let id = obj
                .get("id")
                .or_else(|| obj.get("ticket"))
                .and_then(|v| match v {
                    Value::String(s) => Some(s.clone()),
                    Value::Number(n) => Some(n.to_string()),
                    _ => None,
                })
                .unwrap_or_else(|| format!("t{i}"));

            Some(NormTrade {
                index: i,
                id,
                symbol: obj.get("symbol").and_then(|v| v.as_str()).unwrap_or("—").to_string(),
                side,
                qty: obj.get("qty").or_else(|| obj.get("volume")).and_then(|v| v.as_f64()).unwrap_or(0.0),
                entry: obj.get("entry").and_then(|v| v.as_f64()),
                exit: obj.get("exit").and_then(|v| v.as_f64()),
                pnl,
                pnl_pct,
                open_time,
                close_time,
                duration_ms,
                risk,
                mae_r,
                mfe_r,
                tags,
                reason: obj.get("reason").cloned().unwrap_or(Value::Null),
                strategy: obj.get("strategy").cloned().unwrap_or(Value::Null),
                session_id: obj.get("sessionId").cloned().unwrap_or(Value::Null),
                session_name: obj.get("sessionName").cloned().unwrap_or(Value::Null),
                session_mode: obj.get("sessionMode").cloned().unwrap_or(Value::Null),
            })
        })
        .collect();

    normalized.sort_by(|a, b| a.close_time.cmp(&b.close_time).then_with(|| a.index.cmp(&b.index)));
    let mut seen = HashSet::new();
    let trades: Vec<NormTrade> = normalized
        .into_iter()
        .filter(|t| seen.insert(t.id.clone()))
        .collect();

    let start_bal = if start_balance.is_finite() && start_balance > 0.0 {
        start_balance
    } else {
        0.0
    };
    let outcome_of = |t: &NormTrade| -> &'static str {
        if be_threshold > 0.0 && t.pnl.abs() <= be_threshold {
            "be"
        } else if t.pnl > 0.0 {
            "win"
        } else if t.pnl < 0.0 {
            "loss"
        } else {
            "be"
        }
    };

    let mut wins = Vec::new();
    let mut losses = Vec::new();
    let mut breakeven = Vec::new();
    for t in &trades {
        match outcome_of(t) {
            "win" => wins.push(t),
            "loss" => losses.push(t),
            _ => breakeven.push(t),
        }
    }

    let gross_profit: f64 = trades.iter().filter(|t| t.pnl > 0.0).map(|t| t.pnl).sum();
    let gross_loss: f64 = trades.iter().filter(|t| t.pnl < 0.0).map(|t| t.pnl).sum::<f64>().abs();
    let net_pnl: f64 = trades.iter().map(|t| t.pnl).sum();
    let win_sum: f64 = wins.iter().map(|t| t.pnl).sum();
    let loss_abs_sum: f64 = losses.iter().map(|t| t.pnl).sum::<f64>().abs();
    let avg_win = if !wins.is_empty() { win_sum / wins.len() as f64 } else { 0.0 };
    let avg_loss = if !losses.is_empty() { loss_abs_sum / losses.len() as f64 } else { 0.0 };
    let profit_factor = if gross_loss > 0.0 { Some(gross_profit / gross_loss) } else { None };
    let win_rate = if wins.len() + losses.len() > 0 {
        Some((wins.len() as f64 / (wins.len() + losses.len()) as f64) * 100.0)
    } else {
        None
    };
    let expectancy = if !trades.is_empty() { net_pnl / trades.len() as f64 } else { 0.0 };
    let payoff_ratio = if avg_loss > 0.0 { Some(avg_win / avg_loss) } else { None };

    let mut equity_pts = vec![start_bal];
    let mut pnl_pts = vec![0.0];
    let mut dd_series = vec![0.0];
    let mut dd_money_series = vec![0.0];
    let mut dd_labels = vec!["Start".to_string()];
    let first_t = trades
        .first()
        .map(|t| if t.open_time > 0 { t.open_time } else { t.close_time })
        .filter(|&x| x > 0)
        .unwrap_or_else(crate::types::now_ms);
    let mut curve_points = vec![json!({
        "t": first_t,
        "pnl": 0.0,
        "equity": start_bal,
        "label": "Start",
    })];

    struct Ep {
        peak: f64,
        trough_money: f64,
        trough_pct: f64,
        trough_time: i64,
        recovery_time: Option<i64>,
    }
    let mut episodes: Vec<Ep> = Vec::new();
    let mut open_ep: Option<Ep> = None;
    let mut equity = start_bal;
    let mut cum_pnl = 0.0;
    let mut peak = start_bal;
    let mut max_dd_money = 0.0_f64;
    let mut max_dd_pct = 0.0_f64;
    let mut trade_ret_pcts: HashMap<String, f64> = HashMap::new();

    for t in &trades {
        let pre_eq = if equity > 0.0 { equity } else { start_bal };
        let ret_pct = if pre_eq > 0.0 { (t.pnl / pre_eq) * 100.0 } else { t.pnl_pct.unwrap_or(0.0) };
        trade_ret_pcts.insert(t.id.clone(), ret_pct);
        equity += t.pnl;
        cum_pnl += t.pnl;
        equity_pts.push(equity);
        pnl_pts.push(cum_pnl);

        let ts = if t.close_time > 0 { t.close_time } else { t.open_time };
        let cp = tz_parts(ts, time_zone);
        let lbl = if t.close_time > 0 {
            let mn = MONTH_NAMES.get((cp.month as usize).saturating_sub(1)).copied().unwrap_or("Jan");
            format!("{mn} {} · {:02}:{:02}", cp.day, cp.hour, cp.minute)
        } else {
            t.symbol.clone()
        };
        dd_labels.push(lbl.clone());
        curve_points.push(json!({ "t": ts, "pnl": cum_pnl, "equity": equity, "label": lbl }));

        if equity > peak {
            peak = equity;
        }
        let dd_money = equity - peak;
        let dd_pct = if peak > 0.0 { (dd_money / peak) * 100.0 } else { 0.0 };
        dd_series.push(dd_pct);
        dd_money_series.push(dd_money);
        if -dd_money > max_dd_money {
            max_dd_money = -dd_money;
        }
        if -dd_pct > max_dd_pct {
            max_dd_pct = -dd_pct;
        }
        if dd_money < 0.0 {
            match open_ep {
                None => {
                    open_ep = Some(Ep { peak, trough_money: dd_money, trough_pct: dd_pct, trough_time: t.close_time, recovery_time: None });
                }
                Some(ref mut ep) if dd_money < ep.trough_money => {
                    ep.trough_money = dd_money;
                    ep.trough_pct = dd_pct;
                    ep.trough_time = t.close_time;
                }
                _ => {}
            }
        } else if let Some(mut ep) = open_ep.take() {
            ep.recovery_time = Some(t.close_time);
            episodes.push(ep);
        }
    }
    if let Some(ep) = open_ep {
        episodes.push(ep);
    }

    let closed_eps: Vec<&Ep> = episodes.iter().filter(|e| e.recovery_time.is_some()).collect();
    let avg_dd_pct = if episodes.is_empty() { 0.0 } else { episodes.iter().map(|e| -e.trough_pct).sum::<f64>() / episodes.len() as f64 };
    let avg_dd_money = if episodes.is_empty() { 0.0 } else { episodes.iter().map(|e| -e.trough_money).sum::<f64>() / episodes.len() as f64 };
    let avg_recovery_days = if closed_eps.is_empty() {
        None
    } else {
        Some(closed_eps.iter().map(|e| (e.recovery_time.unwrap() - e.trough_time).max(0) as f64 / DAY_MS as f64).sum::<f64>() / closed_eps.len() as f64)
    };
    let equity_high = equity_pts.iter().copied().fold(start_bal, f64::max);
    let equity_low = equity_pts.iter().copied().fold(start_bal, f64::min);

    // Buckets
    let mut by_symbol: BTreeMap<String, Bucket> = BTreeMap::new();
    let mut buy_bucket = Bucket::default();
    let mut sell_bucket = Bucket::default();
    let mut by_hour: BTreeMap<u32, Bucket> = BTreeMap::new();
    let mut by_weekday: Vec<Bucket> = vec![Bucket::default(); 7];
    let mut by_month: BTreeMap<String, Bucket> = BTreeMap::new();
    let mut by_date: BTreeMap<String, (usize, Bucket)> = BTreeMap::new();
    let mut by_session: HashMap<&'static str, Bucket> = HashMap::new();
    for &(id, _, _, _) in &SESSIONS {
        by_session.insert(id, Bucket::default());
    }

    struct YearBucket {
        year: i32,
        months: [(f64, usize, Option<f64>); 12],
        ytd_pnl: f64,
        start_eq: f64,
    }
    let mut by_year_map: BTreeMap<i32, YearBucket> = BTreeMap::new();
    let mut running_eq_month = start_bal;

    for t in &trades {
        let o = outcome_of(t);
        by_symbol.entry(t.symbol.clone()).or_default().add(t, o);
        if t.side == "buy" {
            buy_bucket.add(t, o);
        } else {
            sell_bucket.add(t, o);
        }
        let op_ts = if t.open_time > 0 { t.open_time } else { t.close_time };
        let op = tz_parts(op_ts, time_zone);
        by_hour.entry(op.hour).or_default().add(t, o);
        by_weekday[op.weekday].add(t, o);
        by_session.get_mut(session_of_hour(op.hour)).unwrap().add(t, o);

        let cl_ts = if t.close_time > 0 { t.close_time } else { t.open_time };
        let cl = tz_parts(cl_ts, time_zone);
        let ym_key = format!("{}-{:02}", cl.year, cl.month);
        by_month.entry(ym_key).or_default().add(t, o);
        let date_key = format!("{}-{:02}-{:02}", cl.year, cl.month, cl.day);
        let entry = by_date.entry(date_key).or_insert((cl.weekday, Bucket::default()));
        entry.1.add(t, o);

        let yr = by_year_map.entry(cl.year).or_insert(YearBucket {
            year: cl.year,
            months: [(0.0, 0, None); 12],
            ytd_pnl: 0.0,
            start_eq: running_eq_month,
        });
        let m_idx = (cl.month as usize).saturating_sub(1).min(11);
        if yr.months[m_idx].2.is_none() {
            yr.months[m_idx].2 = Some(if running_eq_month > 0.0 { running_eq_month } else { start_bal });
        }
        yr.months[m_idx].0 += t.pnl;
        yr.months[m_idx].1 += 1;
        yr.ytd_pnl += t.pnl;
        running_eq_month += t.pnl;
    }

    let by_year: Vec<Value> = by_year_map
        .into_values()
        .rev()
        .map(|yr| {
            let months_json: Vec<Value> = yr
                .months
                .iter()
                .enumerate()
                .map(|(m_idx, &(pnl, count, seq))| {
                    let pct_initial = if count > 0 && start_bal > 0.0 { Some((pnl / start_bal) * 100.0) } else { None };
                    let pct_current = if count > 0 && seq.is_some_and(|e| e > 0.0) { Some((pnl / seq.unwrap()) * 100.0) } else { None };
                    json!({
                        "month": m_idx + 1,
                        "pnl": pnl,
                        "trades": count,
                        "startEq": seq,
                        "pctInitial": pct_initial,
                        "pctCurrent": pct_current,
                    })
                })
                .collect();
            json!({
                "year": yr.year,
                "ytdPnl": yr.ytd_pnl,
                "ytdPctInitial": if start_bal > 0.0 { Some((yr.ytd_pnl / start_bal) * 100.0) } else { None },
                "ytdPctCurrent": if yr.start_eq > 0.0 { Some((yr.ytd_pnl / yr.start_eq) * 100.0) } else { None },
                "months": months_json,
            })
        })
        .collect();

    let by_month_rows: Vec<Value> = by_month
        .iter()
        .map(|(k, b)| {
            let mut m = serde_json::Map::new();
            m.insert("key".into(), json!(k));
            m.insert("label".into(), json!(month_label(k)));
            b.finish_with(m)
        })
        .collect();

    let mut calendar_obj = serde_json::Map::new();
    let mut by_date_rows: Vec<Value> = Vec::new();
    for (k, (wd, b)) in &by_date {
        let mut m = serde_json::Map::new();
        m.insert("key".into(), json!(k));
        m.insert("label".into(), json!(date_label(k)));
        m.insert("weekday".into(), json!(WEEKDAYS[*wd]));
        let row = b.finish_with(m);
        calendar_obj.insert(k.clone(), row.clone());
        by_date_rows.push(row);
    }

    let best_day = by_date_rows
        .iter()
        .filter(|r| r.get("total").and_then(|v| v.as_u64()).unwrap_or(0) > 0)
        .max_by(|a, b| a["pnl"].as_f64().unwrap_or(0.0).total_cmp(&b["pnl"].as_f64().unwrap_or(0.0)))
        .cloned();
    let worst_day = by_date_rows
        .iter()
        .filter(|r| r.get("total").and_then(|v| v.as_u64()).unwrap_or(0) > 0)
        .min_by(|a, b| a["pnl"].as_f64().unwrap_or(0.0).total_cmp(&b["pnl"].as_f64().unwrap_or(0.0)))
        .cloned();

    let by_weekday_rows: Vec<Value> = by_weekday
        .iter()
        .enumerate()
        .map(|(i, b)| {
            let mut m = serde_json::Map::new();
            m.insert("label".into(), json!(WEEKDAYS[i]));
            b.finish_with(m)
        })
        .collect();
    let best_weekday = by_weekday_rows
        .iter()
        .filter(|r| r.get("total").and_then(|v| v.as_u64()).unwrap_or(0) > 0)
        .max_by(|a, b| a["pnl"].as_f64().unwrap_or(0.0).total_cmp(&b["pnl"].as_f64().unwrap_or(0.0)))
        .cloned();
    let worst_weekday = by_weekday_rows
        .iter()
        .filter(|r| r.get("total").and_then(|v| v.as_u64()).unwrap_or(0) > 0)
        .min_by(|a, b| a["pnl"].as_f64().unwrap_or(0.0).total_cmp(&b["pnl"].as_f64().unwrap_or(0.0)))
        .cloned();

    let anchor_ms = trades
        .last()
        .map(|t| if t.close_time > 0 { t.close_time } else { t.open_time })
        .unwrap_or_else(crate::types::now_ms);
    let anchor_p = tz_parts(anchor_ms, time_zone);
    let anchor_day_key = format!("{}-{:02}-{:02}", anchor_p.year, anchor_p.month, anchor_p.day);
    let anchor_month_key = format!("{}-{:02}", anchor_p.year, anchor_p.month);
    let week_ago_ms = anchor_ms - 7 * DAY_MS;
    let day_pnl = calendar_obj.get(&anchor_day_key).and_then(|r| r.get("pnl")).and_then(|v| v.as_f64()).unwrap_or(0.0);
    let week_pnl: f64 = trades
        .iter()
        .filter(|t| (if t.close_time > 0 { t.close_time } else { t.open_time }) >= week_ago_ms)
        .map(|t| t.pnl)
        .sum();
    let month_pnl = by_month.get(&anchor_month_key).map(|b| b.pnl).unwrap_or(0.0);

    // Streaks
    let mut win_runs = Vec::new();
    let mut loss_runs = Vec::new();
    let mut cur_type: Option<&'static str> = None;
    let mut cur_len = 0usize;
    for t in &trades {
        let o = outcome_of(t);
        if o == "be" {
            if let Some(tp) = cur_type.take() {
                if tp == "win" { win_runs.push(cur_len); } else { loss_runs.push(cur_len); }
            }
            cur_len = 0;
        } else if cur_type == Some(o) {
            cur_len += 1;
        } else {
            if let Some(tp) = cur_type.take() {
                if tp == "win" { win_runs.push(cur_len); } else { loss_runs.push(cur_len); }
            }
            cur_type = Some(o);
            cur_len = 1;
        }
    }
    let last_streak = cur_type.map(|tp| json!({ "type": tp, "length": cur_len }));
    if let Some(tp) = cur_type {
        if tp == "win" { win_runs.push(cur_len); } else { loss_runs.push(cur_len); }
    }
    let mean_len = |v: &[usize]| if v.is_empty() { 0.0 } else { v.iter().sum::<usize>() as f64 / v.len() as f64 };

    // R & MAE / MFE
    let r_values: Vec<f64> = trades.iter().filter_map(|t| t.risk.map(|r| t.pnl / r)).collect();
    let avg_r = if r_values.is_empty() { None } else { Some(r_values.iter().sum::<f64>() / r_values.len() as f64) };
    let max_r = r_values.iter().copied().reduce(f64::max);
    let win_r: Vec<f64> = wins.iter().filter_map(|t| t.risk.map(|r| t.pnl / r)).collect();
    let avg_win_r = if win_r.is_empty() { None } else { Some(win_r.iter().sum::<f64>() / win_r.len() as f64) };
    let max_win_r = win_r.iter().copied().reduce(f64::max);

    let mfe_values: Vec<f64> = trades.iter().filter_map(|t| t.mfe_r).collect();
    let ideal_avg_rr = if mfe_values.is_empty() { None } else { Some(mfe_values.iter().sum::<f64>() / mfe_values.len() as f64) };
    let max_ideal_rr = mfe_values.iter().copied().reduce(f64::max);

    let could_have: Vec<f64> = losses.iter().filter_map(|t| t.mfe_r.filter(|x| *x > 0.0)).collect();
    let mae_trades: Vec<f64> = trades.iter().filter_map(|t| t.mae_r).collect();
    let mut mae_counts = [0usize; 16];
    for &mae in &mae_trades {
        let idx = ((mae.max(0.0) / 0.2 + 1e-9).floor() as usize).min(15);
        mae_counts[idx] += 1;
    }
    let mae_hist: Vec<Value> = MAE_BINS
        .iter()
        .zip(mae_counts)
        .map(|(&label, count)| json!({ "label": label, "count": count }))
        .collect();
    let win_mae: Vec<f64> = wins.iter().filter_map(|t| t.mae_r).collect();

    let win_ret_pcts: Vec<f64> = wins.iter().map(|t| *trade_ret_pcts.get(&t.id).unwrap_or(&0.0)).collect();
    let loss_ret_pcts: Vec<f64> = losses.iter().map(|t| *trade_ret_pcts.get(&t.id).unwrap_or(&0.0)).collect();
    let win_sizes: Vec<f64> = wins.iter().map(|t| t.pnl).collect();
    let loss_sizes: Vec<f64> = losses.iter().map(|t| -t.pnl).collect();
    let all_dur: Vec<f64> = trades.iter().filter_map(|t| t.duration_ms.filter(|&d| d > 0).map(|d| d as f64)).collect();
    let win_dur: Vec<f64> = wins.iter().filter_map(|t| t.duration_ms.filter(|&d| d > 0).map(|d| d as f64)).collect();
    let loss_dur: Vec<f64> = losses.iter().filter_map(|t| t.duration_ms.filter(|&d| d > 0).map(|d| d as f64)).collect();
    let mean_opt = |arr: &[f64]| if arr.is_empty() { None } else { Some(arr.iter().sum::<f64>() / arr.len() as f64) };

    let mut by_sym_rows: Vec<Value> = by_symbol
        .into_iter()
        .map(|(sym, b)| {
            let mut m = serde_json::Map::new();
            m.insert("label".into(), json!(sym));
            b.finish_with(m)
        })
        .collect();
    by_sym_rows.sort_by(|a, b| b["total"].as_u64().cmp(&a["total"].as_u64()));

    let by_hour_rows: Vec<Value> = by_hour
        .into_iter()
        .map(|(h, b)| {
            let mut m = serde_json::Map::new();
            m.insert("hour".into(), json!(h));
            m.insert("label".into(), json!(format!("{h:02}:00")));
            b.finish_with(m)
        })
        .collect();

    let by_sess_rows: Vec<Value> = SESSIONS
        .iter()
        .map(|&(id, label, _, _)| {
            let mut m = serde_json::Map::new();
            m.insert("id".into(), json!(id));
            m.insert("label".into(), json!(label));
            by_session[id].finish_with(m)
        })
        .collect();

    let mut out = serde_json::Map::new();
    out.insert("trades".into(), json!(trades.iter().map(|t| t.to_json()).collect::<Vec<_>>()));
    out.insert("wins".into(), json!(wins.iter().map(|t| t.to_json()).collect::<Vec<_>>()));
    out.insert("losses".into(), json!(losses.iter().map(|t| t.to_json()).collect::<Vec<_>>()));
    out.insert("breakeven".into(), json!(breakeven.iter().map(|t| t.to_json()).collect::<Vec<_>>()));
    out.insert("startBalance".into(), json!(start_bal));
    out.insert("beThreshold".into(), json!(be_threshold));
    out.insert("timeZone".into(), json!(time_zone));
    out.insert("netPnl".into(), json!(net_pnl));
    out.insert("pnl".into(), json!(net_pnl));
    out.insert("pct".into(), json!(if start_bal > 0.0 { (net_pnl / start_bal) * 100.0 } else { 0.0 }));
    out.insert("balance".into(), json!(start_bal + net_pnl));
    out.insert("grossProfit".into(), json!(gross_profit));
    out.insert("grossLoss".into(), json!(gross_loss));
    out.insert("profitFactor".into(), json!(profit_factor));
    out.insert("profitFactorLabel".into(), json!(profit_factor.map(|x| format!("{x:.2}")).unwrap_or_else(|| "—".to_string())));
    out.insert("winRate".into(), json!(win_rate));
    out.insert("winCount".into(), json!(wins.len()));
    out.insert("lossCount".into(), json!(losses.len()));
    out.insert("beCount".into(), json!(breakeven.len()));
    out.insert("avgWin".into(), json!(avg_win));
    out.insert("avgLoss".into(), json!(avg_loss));
    out.insert("payoffRatio".into(), json!(payoff_ratio));
    out.insert("expectancy".into(), json!(expectancy));
    out.insert("bestTrade".into(), json!(wins.iter().map(|t| t.pnl).reduce(f64::max).unwrap_or(0.0)));
    out.insert("worstTrade".into(), json!(losses.iter().map(|t| t.pnl).reduce(f64::min).unwrap_or(0.0)));
    out.insert("bestWinPct".into(), json!(win_ret_pcts.iter().copied().reduce(f64::max).unwrap_or(0.0)));
    out.insert("avgWinPct".into(), json!(mean_opt(&win_ret_pcts).unwrap_or(0.0)));
    out.insert("worstLossPct".into(), json!(loss_ret_pcts.iter().copied().reduce(f64::min).unwrap_or(0.0)));
    out.insert("avgLossPct".into(), json!(mean_opt(&loss_ret_pcts).unwrap_or(0.0)));
    out.insert("equityPts".into(), json!(equity_pts));
    out.insert("pnlPts".into(), json!(pnl_pts));
    out.insert("ddSeries".into(), json!(dd_series));
    out.insert("ddMoneySeries".into(), json!(dd_money_series));
    out.insert("ddLabels".into(), json!(dd_labels));
    out.insert(
        "ddEpisodes".into(),
        json!(episodes.iter().map(|e| json!({
            "peak": e.peak,
            "troughMoney": e.trough_money,
            "troughPct": e.trough_pct,
            "troughTime": e.trough_time,
            "recoveryTime": e.recovery_time,
        })).collect::<Vec<_>>()),
    );
    out.insert("curveAll".into(), json!(curve_points));
    out.insert("curveDay".into(), json!(resample_curve(&curve_points, DAY_MS)));
    out.insert("curveHour".into(), json!(resample_curve(&curve_points, 3_600_000)));
    out.insert("curve15m".into(), json!(resample_curve(&curve_points, 900_000)));
    out.insert("maxDdPct".into(), json!(max_dd_pct));
    out.insert("maxDdMoney".into(), json!(max_dd_money));
    out.insert("avgDdPct".into(), json!(avg_dd_pct));
    out.insert("avgDdMoney".into(), json!(avg_dd_money));
    out.insert("currentDdPct".into(), json!(dd_series.last().copied().unwrap_or(0.0)));
    out.insert("currentDdMoney".into(), json!(dd_money_series.last().copied().unwrap_or(0.0)));
    out.insert("avgRecoveryDays".into(), json!(avg_recovery_days));
    out.insert("ddFrequency".into(), json!(episodes.len()));
    out.insert("equityHigh".into(), json!(equity_high));
    out.insert("equityLow".into(), json!(equity_low));
    out.insert("maxWinStreak".into(), json!(win_runs.iter().copied().max().unwrap_or(0)));
    out.insert("maxLossStreak".into(), json!(loss_runs.iter().copied().max().unwrap_or(0)));
    out.insert("avgWinStreak".into(), json!(mean_len(&win_runs)));
    out.insert("avgLossStreak".into(), json!(mean_len(&loss_runs)));
    out.insert("currentStreak".into(), json!(last_streak));
    out.insert("byHour".into(), json!(by_hour_rows));
    out.insert("byWeekday".into(), json!(by_weekday_rows));
    out.insert("byMonth".into(), json!(by_month_rows));
    out.insert("byDate".into(), json!(by_date_rows));
    out.insert("byYear".into(), json!(by_year));
    out.insert("bySession".into(), json!(by_sess_rows));
    out.insert("bySymbol".into(), json!(by_sym_rows));
    out.insert("buyPct".into(), json!(if trades.is_empty() { 0.0 } else { (buy_bucket.total as f64 / trades.len() as f64) * 100.0 }));
    out.insert("sellPct".into(), json!(if trades.is_empty() { 0.0 } else { (sell_bucket.total as f64 / trades.len() as f64) * 100.0 }));
    out.insert(
        "sideStats".into(),
        json!({
            "buy": buy_bucket.finish_with(serde_json::Map::new()),
            "sell": sell_bucket.finish_with(serde_json::Map::new()),
        }),
    );
    out.insert("bestDay".into(), json!(best_day));
    out.insert("worstDay".into(), json!(worst_day));
    out.insert("bestWeekday".into(), json!(best_weekday));
    out.insert("worstWeekday".into(), json!(worst_weekday));
    out.insert("calendar".into(), Value::Object(calendar_obj));
    out.insert("dayPnl".into(), json!(day_pnl));
    out.insert("weekPnl".into(), json!(week_pnl));
    out.insert("monthPnl".into(), json!(month_pnl));
    out.insert("rCount".into(), json!(r_values.len()));
    out.insert("avgR".into(), json!(avg_r));
    out.insert("maxR".into(), json!(max_r));
    out.insert("avgWinR".into(), json!(avg_win_r));
    out.insert("maxWinR".into(), json!(max_win_r));
    out.insert("rSeries".into(), json!(r_values));
    out.insert("idealAvgRR".into(), json!(ideal_avg_rr));
    out.insert("maxIdealRR".into(), json!(max_ideal_rr));
    out.insert("idealRSeries".into(), json!(mfe_values));
    out.insert("couldHaveProfitBeCount".into(), json!(could_have.len()));
    out.insert("couldHaveProfitMaxIdealRR".into(), json!(could_have.iter().copied().reduce(f64::max)));
    out.insert("couldHaveSeries".into(), json!(could_have));
    out.insert("maeHistogram".into(), json!(mae_hist));
    out.insert("maeCount".into(), json!(mae_trades.len()));
    out.insert(
        "winDrawdown".into(),
        json!({
            "count": win_mae.len(),
            "avgRR": mean_opt(&win_mae),
            "minRR": win_mae.iter().copied().reduce(f64::min),
            "maxRR": win_mae.iter().copied().reduce(f64::max),
        }),
    );
    out.insert("winStdDev".into(), json!(std_dev(&win_sizes)));
    out.insert("lossStdDev".into(), json!(std_dev(&loss_sizes)));
    out.insert("avgHoldMs".into(), json!(mean_opt(&all_dur)));
    out.insert("avgWinHoldMs".into(), json!(mean_opt(&win_dur)));
    out.insert("avgLossHoldMs".into(), json!(mean_opt(&loss_dur)));
    Value::Object(out)
}
