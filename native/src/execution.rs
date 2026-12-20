//! Deterministic replay bar execution wrapping `tradereplay_engine::paper::PaperAccountState`.
//! Evaluates pending Limit/Stop orders, SL/TP brackets, break-even moves, and MAE/MFE
//! strictly bar-by-bar with zero lookahead bias.

use serde_json::json;
use tradereplay_engine::paper::{OrderInput, PaperAccountState};
use tradereplay_engine::types::Bar;

#[derive(Debug, Clone)]
pub struct ExecEvent {
    pub message: String,
    pub positive: Option<bool>,
}

/// Risk-based position size calculator: `qty = (equity * risk_pct / 100) / |entry - sl|`.
pub fn risk_qty(equity: f64, risk_pct: f64, entry: f64, sl: f64) -> Option<f64> {
    if !equity.is_finite() || equity <= 0.0 || !risk_pct.is_finite() || risk_pct <= 0.0 {
        return None;
    }
    let dist = (entry - sl).abs();
    if !dist.is_finite() || dist <= 1e-12 {
        return None;
    }
    let qty = (equity * (risk_pct / 100.0)) / dist;
    if qty.is_finite() && qty > 0.0 {
        Some(qty)
    } else {
        None
    }
}

fn bar_time_json(sec: i64) -> serde_json::Value {
    json!(sec)
}

/// Extract the Unix second timestamp from a `Position.opened` JSON value.
fn opened_sec(pos_opened: Option<&serde_json::Value>) -> Option<i64> {
    let v = pos_opened?;
    let n = v.as_f64()?;
    if !n.is_finite() || n <= 0.0 {
        return None;
    }
    Some(if n > 1e12 { (n / 1000.0).floor() as i64 } else { n.floor() as i64 })
}

fn update_excursion(pos: &mut tradereplay_engine::paper::Position, price: f64) {
    let Some(rpu) = pos.risk_per_unit.filter(|v| *v > 0.0 && v.is_finite()) else {
        return;
    };
    if !price.is_finite() || pos.qty == 0.0 {
        return;
    }
    let dir = if pos.qty > 0.0 { 1.0 } else { -1.0 };
    let r = ((price - pos.avg) * dir) / rpu;
    if !r.is_finite() {
        return;
    }
    if pos.mae_r.is_none_or(|m| -r > m) {
        pos.mae_r = Some((-r).max(0.0));
    }
    if pos.mfe_r.is_none_or(|m| r > m) {
        pos.mfe_r = Some(r.max(0.0));
    }
}

/// Advance paper account execution across a single completed/revealed bar.
/// If a position was opened AT this exact bar (`opened == bar.time`), earlier wicks
/// inside the same bar are ignored so entries never suffer phantom same-bar hits.
pub fn step_bar(acct: &mut PaperAccountState, symbol: &str, bar: &Bar) -> Vec<ExecEvent> {
    let mut events = Vec::new();
    acct.last.insert(symbol.to_string(), bar.close);

    // 1. Evaluate pending Limit / Stop orders for this symbol.
    let pending: Vec<_> = acct
        .orders
        .iter()
        .filter(|o| o.symbol == symbol)
        .cloned()
        .collect();

    for order in pending {
        let Some(target) = order.price.filter(|p| p.is_finite() && *p > 0.0) else {
            continue;
        };
        let created_sec = opened_sec(order.created.as_ref());
        if created_sec == Some(bar.time) {
            // Do not trigger a pending order on the exact candle it was just created on.
            continue;
        }
        let fill_px = match (order.order_type.as_str(), order.side.as_str()) {
            ("limit", "buy") => {
                if bar.open <= target {
                    Some(bar.open)
                } else if bar.low <= target {
                    Some(target)
                } else {
                    None
                }
            }
            ("limit", "sell") => {
                if bar.open >= target {
                    Some(bar.open)
                } else if bar.high >= target {
                    Some(target)
                } else {
                    None
                }
            }
            ("stop", "buy") => {
                if bar.open >= target {
                    Some(bar.open)
                } else if bar.high >= target {
                    Some(target)
                } else {
                    None
                }
            }
            ("stop", "sell") => {
                if bar.open <= target {
                    Some(bar.open)
                } else if bar.low <= target {
                    Some(target)
                } else {
                    None
                }
            }
            _ => None,
        };

        if let Some(px) = fill_px {
            acct.cancel_order(&order.id);
            let reason = if order.order_type == "stop" { "Stop" } else { "Limit" };
            let _ = acct.fill(
                Some(&order.id),
                &order.symbol,
                &order.side,
                order.qty,
                order.sl,
                order.tp,
                order.be_r,
                &order.tags,
                px,
                Some(bar_time_json(bar.time)),
                reason,
            );
            events.push(ExecEvent {
                message: format!(
                    "{} {} filled {} @ {:.2}",
                    order.side.to_ascii_uppercase(),
                    reason,
                    symbol,
                    px
                ),
                positive: None,
            });
            // Track remaining bar excursion conservatively after fill, then allow SL/TP check.
            if let Some(pos) = acct.positions.get_mut(symbol) {
                let adverse = if pos.qty > 0.0 { bar.low } else { bar.high };
                let favorable = if pos.qty > 0.0 { bar.high } else { bar.low };
                update_excursion(pos, adverse);
                update_excursion(pos, favorable);
            }
        }
    }

    // 2. Evaluate active position bracket (SL, TP, Break-Even auto-move) and MAE/MFE.
    let Some(pos_snap) = acct.positions.get(symbol).cloned() else {
        return events;
    };
    let same_open_bar = opened_sec(pos_snap.opened.as_ref()) == Some(bar.time);
    let is_long = pos_snap.qty > 0.0;

    if same_open_bar {
        // Only mark current close so we don't retroactively hit an earlier intra-bar wick.
        if let Some(pos) = acct.positions.get_mut(symbol) {
            update_excursion(pos, bar.close);
        }
        return events;
    }

    // Conservative wick check: evaluate adverse price first (SL before TP if both touch same bar).
    if let Some(pos) = acct.positions.get_mut(symbol) {
        update_excursion(pos, bar.low);
        update_excursion(pos, bar.high);
    }

    let sl = pos_snap.sl;
    let tp = pos_snap.tp;

    let hit_sl = sl.and_then(|s| {
        if is_long {
            if bar.open <= s {
                Some(bar.open)
            } else if bar.low <= s {
                Some(s)
            } else {
                None
            }
        } else if bar.open >= s {
            Some(bar.open)
        } else if bar.high >= s {
            Some(s)
        } else {
            None
        }
    });

    let hit_tp = tp.and_then(|t| {
        if is_long {
            if bar.open >= t {
                Some(bar.open)
            } else if bar.high >= t {
                Some(t)
            } else {
                None
            }
        } else if bar.open <= t {
            Some(bar.open)
        } else if bar.low <= t {
            Some(t)
        } else {
            None
        }
    });

    if let Some(px) = hit_sl {
        let close_side = if is_long { "sell" } else { "buy" };
        let fills = acct.fill(
            None,
            symbol,
            close_side,
            pos_snap.qty.abs(),
            None,
            None,
            None,
            &[],
            px,
            Some(bar_time_json(bar.time)),
            "SL",
        );
        let pnl = fills
            .first()
            .and_then(|f| f.trade.as_ref())
            .and_then(|id| acct.trades.iter().find(|t| &t.id == id))
            .map(|t| t.pnl)
            .unwrap_or(0.0);
        events.push(ExecEvent {
            message: format!("SL hit {symbol} ({:+0.2})", pnl),
            positive: Some(pnl >= 0.0),
        });
        return events;
    }

    if let Some(px) = hit_tp {
        let close_side = if is_long { "sell" } else { "buy" };
        let fills = acct.fill(
            None,
            symbol,
            close_side,
            pos_snap.qty.abs(),
            None,
            None,
            None,
            &[],
            px,
            Some(bar_time_json(bar.time)),
            "TP",
        );
        let pnl = fills
            .first()
            .and_then(|f| f.trade.as_ref())
            .and_then(|id| acct.trades.iter().find(|t| &t.id == id))
            .map(|t| t.pnl)
            .unwrap_or(0.0);
        events.push(ExecEvent {
            message: format!("TP hit {symbol} ({:+0.2})", pnl),
            positive: Some(pnl >= 0.0),
        });
        return events;
    }

    // 3. Auto move Stop Loss to Break-Even when price reaches `be_r` multiples of initial risk.
    if let (Some(be_r), Some(rpu)) = (pos_snap.be_r, pos_snap.risk_per_unit) {
        if !pos_snap.be_moved && be_r > 0.0 && rpu > 0.0 {
            let favorable = if is_long { bar.high } else { bar.low };
            let reached_r = ((favorable - pos_snap.avg) * if is_long { 1.0 } else { -1.0 }) / rpu;
            if reached_r >= be_r {
                if let Some(pos) = acct.positions.get_mut(symbol) {
                    pos.sl = Some(pos.avg);
                    pos.be_moved = true;
                    events.push(ExecEvent {
                        message: format!("SL moved to Break-Even on {symbol}"),
                        positive: None,
                    });
                }
            }
        }
    }

    events
}

pub fn place_order(
    acct: &mut PaperAccountState,
    symbol: &str,
    side: &str,
    order_type: &str,
    qty: f64,
    price: Option<f64>,
    sl: Option<f64>,
    tp: Option<f64>,
    be_r: Option<f64>,
    cur_price: f64,
    cur_time: i64,
) -> Result<String, String> {
    let res = acct.place_order(
        OrderInput {
            symbol: symbol.to_string(),
            side: side.to_string(),
            order_type: order_type.to_string(),
            qty,
            price,
            sl,
            tp,
            be_r,
            tags: Vec::new(),
        },
        Some(cur_price),
        Some(bar_time_json(cur_time)),
    );
    if res.ok {
        if res.fills.is_empty() {
            Ok(format!(
                "{} {} order placed for {symbol}",
                side.to_ascii_uppercase(),
                order_type.to_ascii_uppercase()
            ))
        } else {
            Ok(format!(
                "Filled {} {qty:.4} {symbol} @ {cur_price:.2}",
                side.to_ascii_uppercase()
            ))
        }
    } else {
        Err(res.error.unwrap_or_else(|| "Order rejected".into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_acct() -> PaperAccountState {
        PaperAccountState::from_saved(
            Some(&json!({ "balance": 10_000.0, "commission": 0.0, "slippage": 0.0, "leverage": 50.0 })),
            None,
        )
    }

    #[test]
    fn buy_tp_fills_on_wick_and_counts_in_metrics() {
        let mut acct = mk_acct();
        place_order(&mut acct, "BTCUSDT", "buy", "market", 1.0, None, Some(95.0), Some(110.0), None, 100.0, 1000).unwrap();

        // Same bar must NOT trigger earlier high/low wick.
        let same_bar = Bar { time: 1000, utc_time: None, open: 100.0, high: 120.0, low: 80.0, close: 101.0, volume: 1.0 };
        let ev0 = step_bar(&mut acct, "BTCUSDT", &same_bar);
        assert!(ev0.is_empty());
        assert!(acct.positions.contains_key("BTCUSDT"));

        // Next bar wicks to 112 and closes back at 102 -> TP must fill at 110.
        let next_bar = Bar { time: 1900, utc_time: None, open: 101.0, high: 112.0, low: 99.0, close: 102.0, volume: 1.0 };
        let ev1 = step_bar(&mut acct, "BTCUSDT", &next_bar);
        assert_eq!(ev1.len(), 1);
        assert!(ev1[0].message.contains("TP hit"));
        assert!(!acct.positions.contains_key("BTCUSDT"));
        assert_eq!(acct.trades.len(), 1);
        assert!((acct.trades[0].pnl - 10.0).abs() < 1e-6);

        let raw: Vec<_> = acct.trades.iter().map(|t| serde_json::to_value(t).unwrap()).collect();
        let m = tradereplay_engine::metrics::compute_metrics(&raw, 10_000.0);
        assert!((m["netPnl"].as_f64().unwrap() - 10.0).abs() < 1e-6);
        assert_eq!(m["winCount"].as_u64(), Some(1));
    }

    #[test]
    fn gap_below_sl_fills_at_bar_open() {
        let mut acct = mk_acct();
        place_order(&mut acct, "BTCUSDT", "buy", "market", 2.0, None, Some(95.0), Some(115.0), None, 100.0, 1000).unwrap();
        let gap = Bar { time: 1900, utc_time: None, open: 90.0, high: 96.0, low: 89.0, close: 94.0, volume: 1.0 };
        let ev = step_bar(&mut acct, "BTCUSDT", &gap);
        assert!(ev[0].message.contains("SL hit"));
        assert!((acct.trades[0].exit - 90.0).abs() < 1e-6);
        assert!((acct.trades[0].pnl - (-20.0)).abs() < 1e-6);
    }

    #[test]
    fn pending_limit_fills_then_break_even_moves_sl() {
        let mut acct = mk_acct();
        place_order(&mut acct, "ETHUSDT", "buy", "limit", 1.0, Some(95.0), Some(90.0), Some(120.0), Some(1.0), 100.0, 1000).unwrap();
        assert_eq!(acct.orders.len(), 1);
        let fill_bar = Bar { time: 1900, utc_time: None, open: 99.0, high: 100.0, low: 94.0, close: 96.0, volume: 1.0 };
        step_bar(&mut acct, "ETHUSDT", &fill_bar);
        assert!(acct.orders.is_empty());
        assert!(acct.positions.contains_key("ETHUSDT"));

        // Reaches +1R (95 + 5 = 100) -> SL moves to entry 95.
        let be_bar = Bar { time: 2800, utc_time: None, open: 96.0, high: 101.0, low: 95.5, close: 99.0, volume: 1.0 };
        let ev = step_bar(&mut acct, "ETHUSDT", &be_bar);
        assert!(ev.iter().any(|e| e.message.contains("Break-Even")));
        assert_eq!(acct.positions["ETHUSDT"].sl, Some(95.0));
    }

    #[test]
    fn risk_qty_math_is_exact() {
        // 1% of $50,000 = $500 risk; entry 100, SL 95 ($5 distance) => 100 units
        assert!((risk_qty(50_000.0, 1.0, 100.0, 95.0).unwrap() - 100.0).abs() < 1e-9);
        assert!(risk_qty(50_000.0, 1.0, 100.0, 100.0).is_none());
    }
}
