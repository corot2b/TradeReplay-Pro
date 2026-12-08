use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub const DEFAULT_BALANCE: f64 = 100_000.0;
pub const DEFAULT_LEVERAGE: f64 = 100.0;
const EPS: f64 = 1e-9;

fn round_dec(v: f64, d: i32) -> f64 {
    let f = 10_f64.powi(d);
    (v * f).round() / f
}

fn fmt_money(v: f64) -> String {
    let rounded = (v * 100.0).round() / 100.0;
    let abs = rounded.abs();
    let int_part = abs.trunc() as u64;
    let frac = ((abs - int_part as f64) * 100.0).round() as u64;
    let s = int_part.to_string();
    let mut with_commas = String::with_capacity(s.len() + s.len() / 3);
    for (idx, ch) in s.chars().rev().enumerate() {
        if idx > 0 && idx % 3 == 0 {
            with_commas.push(',');
        }
        with_commas.push(ch);
    }
    let rev: String = with_commas.chars().rev().collect();
    let sign = if rounded < 0.0 { "-" } else { "" };
    if frac == 0 {
        format!("{sign}{rev}")
    } else {
        let trim_frac = format!("{frac:02}");
        format!("{sign}{rev}.{}", trim_frac.trim_end_matches('0'))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperSettings {
    #[serde(default = "default_balance")]
    pub balance: f64,
    #[serde(default)]
    pub commission: f64,
    #[serde(default)]
    pub slippage: f64,
    #[serde(default = "default_leverage")]
    pub leverage: f64,
    #[serde(default)]
    pub enforce_margin: bool,
}

fn default_balance() -> f64 {
    DEFAULT_BALANCE
}
fn default_leverage() -> f64 {
    DEFAULT_LEVERAGE
}

impl Default for PaperSettings {
    fn default() -> Self {
        Self {
            balance: DEFAULT_BALANCE,
            commission: 0.0,
            slippage: 0.0,
            leverage: DEFAULT_LEVERAGE,
            enforce_margin: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Position {
    pub qty: f64,
    pub avg: f64,
    #[serde(default)]
    pub sl: Option<f64>,
    #[serde(default)]
    pub tp: Option<f64>,
    #[serde(default)]
    pub opened: Option<Value>,
    #[serde(default)]
    pub comm: f64,
    #[serde(default)]
    pub risk_per_unit: Option<f64>,
    #[serde(default)]
    pub be_r: Option<f64>,
    #[serde(default)]
    pub be_moved: bool,
    #[serde(default)]
    pub mae_r: Option<f64>,
    #[serde(default)]
    pub mfe_r: Option<f64>,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Order {
    pub id: String,
    pub symbol: String,
    pub side: String,
    #[serde(rename = "type", default = "default_order_type")]
    pub order_type: String,
    pub qty: f64,
    #[serde(default)]
    pub price: Option<f64>,
    #[serde(default)]
    pub sl: Option<f64>,
    #[serde(default)]
    pub tp: Option<f64>,
    #[serde(default)]
    pub be_r: Option<f64>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub created: Option<Value>,
}

fn default_order_type() -> String {
    "market".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClosedTrade {
    pub id: String,
    pub symbol: String,
    pub side: String,
    pub qty: f64,
    pub entry: f64,
    pub exit: f64,
    pub pnl: f64,
    pub pnl_pct: f64,
    #[serde(default)]
    pub entry_time: Option<Value>,
    #[serde(default)]
    pub exit_time: Option<Value>,
    pub reason: String,
    #[serde(default)]
    pub risk: Option<f64>,
    #[serde(default)]
    pub mae_r: Option<f64>,
    #[serde(default)]
    pub mfe_r: Option<f64>,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fill {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub order_id: Option<String>,
    pub symbol: String,
    pub side: String,
    #[serde(default)]
    pub qty: f64,
    #[serde(default)]
    pub price: f64,
    #[serde(default)]
    pub time: Option<Value>,
    pub reason: String,
    #[serde(default)]
    pub commission: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trade: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rejected: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperAccountState {
    pub settings: PaperSettings,
    pub cash: f64,
    pub positions: HashMap<String, Position>,
    pub orders: Vec<Order>,
    pub trades: Vec<ClosedTrade>,
    pub fills: Vec<Fill>,
    pub last: HashMap<String, f64>,
    pub seq: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountStats {
    pub trades: usize,
    pub win_rate: Option<f64>,
    pub profit_factor: Option<f64>,
    pub avg_win: Option<f64>,
    pub avg_loss: Option<f64>,
    pub net: f64,
}

#[derive(Debug, Clone)]
pub struct OrderInput {
    pub symbol: String,
    pub side: String,
    pub order_type: String,
    pub qty: f64,
    pub price: Option<f64>,
    pub sl: Option<f64>,
    pub tp: Option<f64>,
    pub be_r: Option<f64>,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct PaperActionResult {
    pub ok: bool,
    pub error: Option<String>,
    pub order: Option<Order>,
    pub fills: Vec<Fill>,
}

impl PaperAccountState {
    pub fn from_saved(settings_override: Option<&Value>, saved: Option<&Value>) -> Self {
        let mut s = PaperSettings::default();
        let saved_obj = saved.and_then(|v| v.as_object());
        let raw_saved = saved_obj
            .and_then(|o| o.get("settings"))
            .and_then(|v| v.as_object());
        let ov_obj = settings_override.and_then(|v| v.as_object());

        let apply_settings = |target: &mut PaperSettings, src: &serde_json::Map<String, Value>| {
            if let Some(v) = src.get("balance").and_then(|x| x.as_f64()).filter(|x| x.is_finite()) {
                target.balance = v;
            }
            if let Some(v) = src.get("commission").and_then(|x| x.as_f64()).filter(|x| x.is_finite()) {
                target.commission = v;
            }
            if let Some(v) = src.get("slippage").and_then(|x| x.as_f64()).filter(|x| x.is_finite()) {
                target.slippage = v;
            }
            if let Some(v) = src.get("leverage").and_then(|x| x.as_f64()).filter(|x| x.is_finite()) {
                target.leverage = v;
            }
            if let Some(v) = src.get("enforceMargin").and_then(|x| x.as_bool()) {
                target.enforce_margin = v;
            }
        };

        if let Some(rs) = raw_saved {
            apply_settings(&mut s, rs);
        }
        if let Some(ov) = ov_obj {
            apply_settings(&mut s, ov);
        }
        let saved_enforce_missing = raw_saved.is_none_or(|rs| !rs.contains_key("enforceMargin"));
        let ov_enforce_missing = ov_obj.is_none_or(|ov| !ov.contains_key("enforceMargin"));
        if saved_enforce_missing && ov_enforce_missing {
            s.enforce_margin = false;
        }
        let saved_lev_1 = raw_saved
            .and_then(|rs| rs.get("leverage").and_then(|x| x.as_f64()))
            .is_some_and(|l| (l - 1.0).abs() < 1e-9);
        let ov_lev_missing = ov_obj.is_none_or(|ov| !ov.contains_key("leverage"));
        if saved_lev_1 && saved_enforce_missing && ov_lev_missing {
            s.leverage = DEFAULT_LEVERAGE;
        }
        s.leverage = if s.leverage.is_finite() {
            s.leverage.clamp(1.0, 500.0)
        } else {
            DEFAULT_LEVERAGE
        };

        let cash = saved_obj
            .and_then(|o| o.get("cash"))
            .and_then(|v| v.as_f64())
            .filter(|x| x.is_finite())
            .unwrap_or(s.balance);
        let positions = saved_obj
            .and_then(|o| o.get("positions"))
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or_default();
        let orders = saved_obj
            .and_then(|o| o.get("orders"))
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or_default();
        let trades = saved_obj
            .and_then(|o| o.get("trades"))
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or_default();
        let fills = saved_obj
            .and_then(|o| o.get("fills"))
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or_default();
        let last = saved_obj
            .and_then(|o| o.get("last"))
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or_default();
        let seq = saved_obj
            .and_then(|o| o.get("seq"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0);

        Self {
            settings: s,
            cash,
            positions,
            orders,
            trades,
            fills,
            last,
            seq,
        }
    }

    pub fn to_json_value(&self) -> Value {
        let mut copy = self.clone();
        if copy.trades.len() > 500 {
            copy.trades = copy.trades[copy.trades.len() - 500..].to_vec();
        }
        if copy.fills.len() > 1000 {
            copy.fills = copy.fills[copy.fills.len() - 1000..].to_vec();
        }
        serde_json::to_value(copy).unwrap_or_else(|_| serde_json::json!({}))
    }

    pub fn unrealized(&self, symbol: &str) -> f64 {
        let Some(p) = self.positions.get(symbol) else { return 0.0; };
        let Some(&px) = self.last.get(symbol).filter(|x| x.is_finite()) else { return 0.0; };
        (px - p.avg) * p.qty
    }

    pub fn open_pnl(&self) -> f64 {
        self.positions.keys().map(|sym| self.unrealized(sym)).sum()
    }

    pub fn equity(&self) -> f64 {
        self.cash + self.open_pnl()
    }

    pub fn exposure(&self, except: Option<&str>) -> f64 {
        let mut x = 0.0;
        for (sym, p) in &self.positions {
            if except == Some(sym.as_str()) {
                continue;
            }
            let px = self.last.get(sym).copied().unwrap_or(p.avg);
            x += p.qty.abs() * px;
        }
        x
    }

    pub fn stats(&self) -> AccountStats {
        let wins: Vec<&ClosedTrade> = self.trades.iter().filter(|x| x.pnl > 0.0).collect();
        let losses: Vec<&ClosedTrade> = self.trades.iter().filter(|x| x.pnl < 0.0).collect();
        let win_sum: f64 = wins.iter().map(|x| x.pnl).sum();
        let loss_sum: f64 = losses.iter().map(|x| x.pnl).sum();
        let net: f64 = self.trades.iter().map(|x| x.pnl).sum();
        AccountStats {
            trades: self.trades.len(),
            win_rate: if wins.len() + losses.len() > 0 {
                Some((wins.len() as f64 / (wins.len() + losses.len()) as f64) * 100.0)
            } else {
                None
            },
            profit_factor: if !losses.is_empty() && loss_sum != 0.0 {
                Some(win_sum / -loss_sum)
            } else {
                None
            },
            avg_win: if !wins.is_empty() {
                Some(win_sum / wins.len() as f64)
            } else {
                None
            },
            avg_loss: if !losses.is_empty() {
                Some(loss_sum / losses.len() as f64)
            } else {
                None
            },
            net,
        }
    }

    fn slip(&self, side: &str, price: f64) -> f64 {
        let s = self.settings.slippage / 100.0;
        if s != 0.0 {
            round_dec(price * if side == "buy" { 1.0 + s } else { 1.0 - s }, 12)
        } else {
            price
        }
    }

    fn check_bracket(&self, side: &str, ref_px: Option<f64>, sl: Option<f64>, tp: Option<f64>, existing: bool) -> Option<String> {
        if let Some(s) = sl {
            if !s.is_finite() || s <= 0.0 {
                return Some("Stop loss price must be positive.".to_string());
            }
        }
        if let Some(t) = tp {
            if !t.is_finite() || t <= 0.0 {
                return Some("Take profit price must be positive.".to_string());
            }
        }
        let Some(r) = ref_px.filter(|v| v.is_finite()) else { return None; };
        if side == "buy" {
            if sl.is_some_and(|s| s >= r) {
                return Some(if existing {
                    "For a long position, stop loss must be below the current price."
                } else {
                    "For a buy order, stop loss must be below the entry price."
                }.to_string());
            }
            if tp.is_some_and(|t| t <= r) {
                return Some(if existing {
                    "For a long position, take profit must be above the current price."
                } else {
                    "For a buy order, take profit must be above the entry price."
                }.to_string());
            }
        } else {
            if sl.is_some_and(|s| s <= r) {
                return Some(if existing {
                    "For a short position, stop loss must be above the current price."
                } else {
                    "For a sell order, stop loss must be above the entry price."
                }.to_string());
            }
            if tp.is_some_and(|t| t >= r) {
                return Some(if existing {
                    "For a short position, take profit must be below the current price."
                } else {
                    "For a sell order, take profit must be below the entry price."
                }.to_string());
            }
        }
        None
    }

    fn check_buying_power(&self, symbol: &str, side: &str, qty: f64, price: f64) -> Option<String> {
        if !self.settings.enforce_margin {
            return None;
        }
        let cur = self.positions.get(symbol).map(|p| p.qty).unwrap_or(0.0);
        let next = cur + if side == "buy" { qty } else { -qty };
        if next.abs() <= cur.abs() + EPS {
            return None;
        }
        let needed = self.exposure(Some(symbol)) + next.abs() * price;
        let power = self.equity().max(0.0) * self.settings.leverage;
        if needed > power + EPS {
            return Some(format!(
                "Not enough buying power: positions would total {}, the account allows {} (equity × leverage {}).",
                fmt_money(needed),
                fmt_money(power),
                self.settings.leverage
            ));
        }
        None
    }

    fn track_excursion(&mut self, symbol: &str, price: f64) {
        let Some(p) = self.positions.get_mut(symbol) else { return; };
        let Some(rpu) = p.risk_per_unit.filter(|v| *v > 0.0 && v.is_finite()) else { return; };
        if !price.is_finite() || p.qty == 0.0 {
            return;
        }
        let dir = if p.qty > 0.0 { 1.0 } else { -1.0 };
        let r = ((price - p.avg) * dir) / rpu;
        if !r.is_finite() {
            return;
        }
        if p.mae_r.is_none_or(|m| -r > m) {
            p.mae_r = Some((-r).max(0.0));
        }
        if p.mfe_r.is_none_or(|m| r > m) {
            p.mfe_r = Some(r.max(0.0));
        }
    }

    pub fn place_order(&mut self, o: OrderInput, at_price: Option<f64>, at_time: Option<Value>) -> PaperActionResult {
        if o.symbol.is_empty() {
            return PaperActionResult { ok: false, error: Some("No symbol.".into()), order: None, fills: vec![] };
        }
        if o.side != "buy" && o.side != "sell" {
            return PaperActionResult { ok: false, error: Some("Side must be buy or sell.".into()), order: None, fills: vec![] };
        }
        if !matches!(o.order_type.as_str(), "market" | "limit" | "stop") {
            return PaperActionResult { ok: false, error: Some("Unsupported order type.".into()), order: None, fills: vec![] };
        }
        if !o.qty.is_finite() || o.qty <= 0.0 {
            return PaperActionResult { ok: false, error: Some("Quantity must be greater than zero.".into()), order: None, fills: vec![] };
        }
        if o.order_type != "market" && !o.price.is_some_and(|p| p.is_finite() && p > 0.0) {
            let msg = if o.order_type == "stop" {
                "Stop order requires a trigger price."
            } else {
                "Limit order requires a limit price."
            };
            return PaperActionResult { ok: false, error: Some(msg.into()), order: None, fills: vec![] };
        }
        if let Some(p) = at_price.filter(|v| v.is_finite()) {
            self.last.insert(o.symbol.clone(), p);
        }
        let now = at_price.filter(|v| v.is_finite()).or_else(|| self.last.get(&o.symbol).copied());
        if o.order_type == "market" && now.is_none() {
            return PaperActionResult { ok: false, error: Some("No market price available yet.".into()), order: None, fills: vec![] };
        }

        let marketable = o.order_type == "market"
            || now.is_some_and(|n| {
                let p = o.price.unwrap_or(0.0);
                if o.order_type == "limit" {
                    if o.side == "buy" { n <= p } else { n >= p }
                } else if o.side == "buy" {
                    n >= p
                } else {
                    n <= p
                }
            });

        let ref_px = if marketable { now } else { o.price };
        if let Some(bad) = self.check_bracket(&o.side, ref_px, o.sl, o.tp, false) {
            return PaperActionResult { ok: false, error: Some(bad), order: None, fills: vec![] };
        }

        self.seq += 1;
        let order = Order {
            id: format!("o{}", self.seq),
            symbol: o.symbol.clone(),
            side: o.side.clone(),
            order_type: o.order_type.clone(),
            qty: o.qty,
            price: if o.order_type == "market" { None } else { o.price },
            sl: o.sl,
            tp: o.tp,
            be_r: o.be_r.filter(|x| *x > 0.0),
            tags: o.tags,
            created: at_time.clone(),
        };

        if marketable {
            let now_px = now.unwrap();
            let fill_at = if o.order_type == "limit" {
                now_px
            } else {
                self.slip(&o.side, now_px)
            };
            if let Some(err) = self.check_buying_power(&o.symbol, &o.side, o.qty, fill_at) {
                return PaperActionResult { ok: false, error: Some(err), order: None, fills: vec![] };
            }
            let reason = match o.order_type.as_str() {
                "limit" => "Limit",
                "stop" => "Stop",
                _ => "Market",
            };
            let fills = self.fill(
                Some(&order.id),
                &order.symbol,
                &order.side,
                order.qty,
                order.sl,
                order.tp,
                order.be_r,
                &order.tags,
                fill_at,
                at_time,
                reason,
            );
            return PaperActionResult { ok: true, error: None, order: Some(order), fills };
        }

        if let Some(err) = self.check_buying_power(&o.symbol, &o.side, o.qty, o.price.unwrap()) {
            return PaperActionResult { ok: false, error: Some(err), order: None, fills: vec![] };
        }
        self.orders.push(order.clone());
        PaperActionResult { ok: true, error: None, order: Some(order), fills: vec![] }
    }

    pub fn cancel_order(&mut self, id: &str) -> bool {
        let before = self.orders.len();
        self.orders.retain(|o| o.id != id);
        self.orders.len() < before
    }

    pub fn cancel_all(&mut self, symbol: Option<&str>) {
        if let Some(sym) = symbol {
            self.orders.retain(|o| o.symbol != sym);
        } else {
            self.orders.clear();
        }
    }

    pub fn modify_order(&mut self, id: &str, changes: &Value, at_price: Option<f64>, at_time: Option<Value>) -> PaperActionResult {
        let Some(orig) = self.orders.iter().find(|o| o.id == id).cloned() else {
            return PaperActionResult { ok: false, error: Some("Order not found.".into()), order: None, fills: vec![] };
        };
        let obj = changes.as_object();
        let opt_num = |k: &str, fallback: Option<f64>| -> Option<f64> {
            match obj.and_then(|m| m.get(k)) {
                None => fallback,
                Some(Value::Null) => None,
                Some(Value::String(s)) if s.is_empty() => None,
                Some(v) => v.as_f64(),
            }
        };
        let qty = obj
            .and_then(|m| m.get("qty"))
            .and_then(|v| v.as_f64())
            .unwrap_or(orig.qty);
        let price = opt_num("price", orig.price);
        let sl = opt_num("sl", orig.sl);
        let tp = opt_num("tp", orig.tp);
        let be_r = opt_num("beR", orig.be_r);

        if !qty.is_finite() || qty <= 0.0 {
            return PaperActionResult { ok: false, error: Some("Quantity must be greater than zero.".into()), order: None, fills: vec![] };
        }
        if !price.is_some_and(|p| p.is_finite() && p > 0.0) {
            return PaperActionResult { ok: false, error: Some("Order price must be positive.".into()), order: None, fills: vec![] };
        }
        if let Some(bad) = self.check_bracket(&orig.side, price, sl, tp, false) {
            return PaperActionResult { ok: false, error: Some(bad), order: None, fills: vec![] };
        }
        self.cancel_order(id);
        let mut res = self.place_order(
            OrderInput {
                symbol: orig.symbol.clone(),
                side: orig.side.clone(),
                order_type: orig.order_type.clone(),
                qty,
                price,
                sl,
                tp,
                be_r,
                tags: orig.tags.clone(),
            },
            at_price,
            at_time,
        );
        if !res.ok {
            self.orders.push(orig);
            return res;
        }
        if let Some(ref mut new_o) = res.order {
            if let Some(placed) = self.orders.iter_mut().find(|o| o.id == new_o.id) {
                placed.id = orig.id.clone();
            }
            new_o.id = orig.id.clone();
        }
        for f in &mut res.fills {
            f.order_id = Some(orig.id.clone());
        }
        res
    }

    pub fn set_bracket(&mut self, symbol: &str, sl: Option<Option<f64>>, tp: Option<Option<f64>>, be_r: Option<Option<f64>>) -> PaperActionResult {
        let Some(p) = self.positions.get(symbol).cloned() else {
            return PaperActionResult { ok: false, error: Some("No open position for that symbol.".into()), order: None, fills: vec![] };
        };
        let next_sl = match sl {
            Some(v) => v,
            None => p.sl,
        };
        let next_tp = match tp {
            Some(v) => v,
            None => p.tp,
        };
        let ref_px = self.last.get(symbol).copied().unwrap_or(p.avg);
        if let Some(bad) = self.check_bracket(if p.qty > 0.0 { "buy" } else { "sell" }, Some(ref_px), next_sl, next_tp, true) {
            return PaperActionResult { ok: false, error: Some(bad), order: None, fills: vec![] };
        }
        let pos = self.positions.get_mut(symbol).unwrap();
        pos.sl = next_sl;
        pos.tp = next_tp;
        if next_sl.is_none() {
            pos.be_moved = false;
        }
        if let Some(br) = be_r {
            pos.be_r = br.filter(|x| x.is_finite() && *x > 0.0);
        }
        if pos.risk_per_unit.is_none() {
            if let Some(s) = next_sl {
                pos.risk_per_unit = Some((pos.avg - s).abs());
            }
        }
        PaperActionResult { ok: true, error: None, order: None, fills: vec![] }
    }

    pub fn close_position(&mut self, symbol: &str, at_price: Option<f64>, at_qty: Option<f64>, at_time: Option<Value>) -> PaperActionResult {
        let Some(p) = self.positions.get(symbol).cloned() else {
            return PaperActionResult { ok: false, error: Some("No open position for that symbol.".into()), order: None, fills: vec![] };
        };
        if let Some(px) = at_price.filter(|x| x.is_finite()) {
            self.last.insert(symbol.to_string(), px);
        }
        let Some(&px) = self.last.get(symbol).filter(|x| x.is_finite()) else {
            return PaperActionResult { ok: false, error: Some("No price to close at.".into()), order: None, fills: vec![] };
        };
        let qty = p.qty.abs().min(at_qty.filter(|q| q.is_finite() && *q > 0.0).unwrap_or(f64::INFINITY));
        let side = if p.qty > 0.0 { "sell" } else { "buy" };
        let fill_px = self.slip(side, px);
        let fills = self.fill(None, symbol, side, qty, None, None, None, &[], fill_px, at_time, "Close");
        PaperActionResult { ok: true, error: None, order: None, fills }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn fill(
        &mut self,
        order_id: Option<&str>,
        symbol: &str,
        side: &str,
        orig_qty: f64,
        sl: Option<f64>,
        tp: Option<f64>,
        be_r: Option<f64>,
        tags: &[String],
        price: f64,
        time: Option<Value>,
        reason: &str,
    ) -> Vec<Fill> {
        self.track_excursion(symbol, price);
        let mut qty = orig_qty;
        let sgn = if side == "buy" { 1.0 } else { -1.0 };
        let commission = round_dec((qty * price).abs() * (self.settings.commission / 100.0), 8);
        self.cash = round_dec(self.cash - commission, 10);
        self.last.entry(symbol.to_string()).or_insert(price);
        self.seq += 1;
        let fill_id = format!("f{}", self.seq);
        let mut fill = Fill {
            id: Some(fill_id),
            order_id: order_id.map(|s| s.to_string()),
            symbol: symbol.to_string(),
            side: side.to_string(),
            qty,
            price,
            time: time.clone(),
            reason: reason.to_string(),
            commission,
            trade: None,
            kind: None,
            rejected: None,
        };

        let existing_opposite = self
            .positions
            .get(symbol)
            .is_some_and(|p| p.qty != 0.0 && p.qty.signum() != sgn);

        if existing_opposite {
            let mut p = self.positions.remove(symbol).unwrap();
            let close = qty.min(p.qty.abs());
            let dir = p.qty.signum();
            let gross = (price - p.avg) * close * dir;
            let share = close / p.qty.abs();
            let entry_comm = p.comm * share;
            let exit_comm = commission * (close / orig_qty);
            self.cash = round_dec(self.cash + gross, 10);
            self.seq += 1;
            let trade_id = format!("t{}", self.seq);
            let trade = ClosedTrade {
                id: trade_id.clone(),
                symbol: symbol.to_string(),
                side: if dir > 0.0 { "long" } else { "short" }.to_string(),
                qty: close,
                entry: p.avg,
                exit: price,
                pnl: round_dec(gross - entry_comm - exit_comm, 8),
                pnl_pct: ((price - p.avg) / p.avg) * 100.0 * dir,
                entry_time: p.opened.clone(),
                exit_time: time.clone(),
                reason: reason.to_string(),
                risk: p.risk_per_unit.map(|rpu| round_dec(rpu * close, 8)),
                mae_r: p.risk_per_unit.and(p.mae_r).filter(|x| x.is_finite()).map(|x| round_dec(x, 4)),
                mfe_r: p.risk_per_unit.and(p.mfe_r).filter(|x| x.is_finite()).map(|x| round_dec(x, 4)),
                tags: p.tags.clone(),
            };
            self.trades.push(trade);
            fill.trade = Some(trade_id);
            p.comm -= entry_comm;
            p.qty = round_dec(p.qty - dir * close, 10);
            qty = round_dec(qty - close, 10);
            if p.qty.abs() >= EPS {
                self.positions.insert(symbol.to_string(), p);
            }
            if qty < EPS {
                self.fills.push(fill.clone());
                return vec![fill];
            }
            let new_p = Position {
                qty: 0.0,
                avg: price,
                sl: None,
                tp: None,
                opened: time.clone(),
                comm: commission * (qty / orig_qty),
                risk_per_unit: None,
                be_r: None,
                be_moved: false,
                mae_r: None,
                mfe_r: None,
                tags: Vec::new(),
            };
            self.positions.insert(symbol.to_string(), new_p);
        } else if let Some(p) = self.positions.get_mut(symbol) {
            p.comm += commission;
        } else {
            let new_p = Position {
                qty: 0.0,
                avg: price,
                sl: None,
                tp: None,
                opened: time,
                comm: commission,
                risk_per_unit: None,
                be_r: None,
                be_moved: false,
                mae_r: None,
                mfe_r: None,
                tags: Vec::new(),
            };
            self.positions.insert(symbol.to_string(), new_p);
        }

        let p = self.positions.get_mut(symbol).unwrap();
        let next = round_dec(p.qty + sgn * qty, 10);
        p.avg = (p.qty.abs() * p.avg + qty * price) / next.abs();
        p.qty = next;
        if let Some(br) = be_r {
            p.be_r = Some(br);
            p.be_moved = false;
        }
        if !tags.is_empty() {
            let mut set: HashSet<String> = p.tags.iter().cloned().collect();
            for t in tags {
                if set.insert(t.clone()) {
                    p.tags.push(t.clone());
                }
            }
        }
        if let Some(s) = sl {
            p.sl = Some(s);
            if p.risk_per_unit.is_none() {
                p.risk_per_unit = Some((price - s).abs());
            }
        }
        if let Some(t) = tp {
            p.tp = Some(t);
        }

        self.fills.push(fill.clone());
        vec![fill]
    }
}
