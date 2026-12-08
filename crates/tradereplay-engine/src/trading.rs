use crate::db::TradeReplayDb;
use crate::metrics::compute_metrics;
use crate::paper::{OrderInput, PaperAccountState, DEFAULT_BALANCE, DEFAULT_LEVERAGE};
use crate::types::{now_ms, ApiError};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub fn session_id_from_scope(scope: &str) -> Option<&str> {
    scope.strip_prefix("replay:")
}

pub fn evaluate_prop_challenge(acct: &PaperAccountState, session: Option<&Value>) -> Value {
    let Some(sess) = session.and_then(|v| v.as_object()) else {
        return Value::Null;
    };
    if sess.get("mode").and_then(|v| v.as_str()) != Some("prop") {
        return Value::Null;
    }
    let start_balance = sess
        .get("balance")
        .and_then(|v| v.as_f64())
        .filter(|x| *x > 0.0)
        .unwrap_or(DEFAULT_BALANCE);
    let max_dd_pct = sess
        .get("maxDrawdownPct")
        .and_then(|v| v.as_f64())
        .filter(|x| *x > 0.0)
        .unwrap_or(10.0);
    let target_pct = sess
        .get("targetPct")
        .and_then(|v| v.as_f64())
        .filter(|x| *x > 0.0)
        .unwrap_or(8.0);
    let equity = acct.equity();
    let profit_pct = ((equity - start_balance) / start_balance) * 100.0;
    let drawdown_pct = ((start_balance - equity) / start_balance * 100.0).max(0.0);
    let status = if drawdown_pct >= max_dd_pct {
        "breached"
    } else if profit_pct >= target_pct {
        "passed"
    } else {
        "active"
    };
    let reason = match status {
        "breached" => Value::String(format!("Prop drawdown limit ({max_dd_pct}%) reached")),
        "passed" => Value::String(format!("Prop profit target (+{target_pct}%) achieved")),
        _ => Value::Null,
    };
    json!({
        "status": status,
        "startBalance": start_balance,
        "equity": equity,
        "profitPct": (profit_pct * 100.0).round() / 100.0,
        "drawdownPct": (drawdown_pct * 100.0).round() / 100.0,
        "maxDrawdownPct": max_dd_pct,
        "targetPct": target_pct,
        "reason": reason,
    })
}

fn load_account(db: &TradeReplayDb, user_id: &str, scope: &str) -> (PaperAccountState, Option<Value>) {
    let saved = db.get_paper_account(user_id, scope);
    let sid = session_id_from_scope(scope);
    let session = sid.and_then(|id| db.get_session(user_id, id));
    let override_settings = if saved.is_none() {
        session.as_ref().and_then(|s| s.as_object()).map(|o| {
            let mut m = serde_json::Map::new();
            if let Some(bal) = o.get("balance").and_then(|v| v.as_f64()).filter(|x| *x > 0.0) {
                m.insert("balance".into(), json!(bal));
            }
            if let Some(lev) = o.get("leverage").and_then(|v| v.as_f64()).filter(|x| *x > 0.0) {
                m.insert("leverage".into(), json!(lev));
            }
            if let Some(em) = o.get("enforceMargin").and_then(|v| v.as_bool()) {
                m.insert("enforceMargin".into(), json!(em));
            }
            Value::Object(m)
        })
    } else {
        None
    };
    let acct = PaperAccountState::from_saved(override_settings.as_ref(), saved.as_ref());
    (acct, session)
}

fn apply_client_margin_settings(acct: &mut PaperAccountState, leverage: Option<f64>, enforce_margin: Option<bool>) {
    if let Some(lev) = leverage.filter(|v| v.is_finite() && *v >= 1.0 && *v <= 500.0) {
        acct.settings.leverage = lev;
    } else if !acct.settings.leverage.is_finite() || acct.settings.leverage < 1.0 {
        acct.settings.leverage = DEFAULT_LEVERAGE;
    }
    if let Some(em) = enforce_margin {
        acct.settings.enforce_margin = em;
    }
}

fn map_executions(acct: &PaperAccountState, fills: &[crate::paper::Fill], order: Option<&crate::paper::Order>) -> Vec<Value> {
    let now = now_ms();
    let mut rows = Vec::new();
    for (idx, f) in fills.iter().enumerate() {
        if f.rejected == Some(true) {
            continue;
        }
        let trade_pnl = f.trade.as_ref().and_then(|tid| {
            acct.trades.iter().rev().find(|t| &t.id == tid).map(|t| t.pnl)
        });
        let fid = f
            .id
            .clone()
            .unwrap_or_else(|| format!("r{idx}_{}", now % 100_000));
        rows.push(json!({
            "id": format!("{now}-{fid}"),
            "orderId": f.order_id.clone().or_else(|| order.map(|o| o.id.clone())),
            "symbol": f.symbol,
            "side": f.side,
            "type": f.kind.clone().unwrap_or_else(|| "fill".to_string()),
            "qty": f.qty,
            "price": f.price,
            "sl": order.and_then(|o| o.sl),
            "tp": order.and_then(|o| o.tp),
            "beR": order.and_then(|o| o.be_r),
            "reason": f.reason,
            "pnl": trade_pnl,
            "createdAt": now,
        }));
    }
    rows
}

fn sync_session_trades(db: &TradeReplayDb, user_id: &str, session: Option<&Value>, acct: &PaperAccountState, fills: &[crate::paper::Fill]) -> Result<(), ApiError> {
    let Some(sess_obj) = session.and_then(|v| v.as_object()) else {
        return Ok(());
    };
    if fills.is_empty() {
        return Ok(());
    }
    let closed: Vec<_> = fills
        .iter()
        .filter_map(|f| f.trade.as_ref().and_then(|tid| acct.trades.iter().rev().find(|t| &t.id == tid)))
        .collect();
    if closed.is_empty() {
        return Ok(());
    }
    let mut existing = sess_obj
        .get("trades")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut seen: HashSet<String> = existing
        .iter()
        .filter_map(|t| t.get("id").and_then(|v| v.as_str()).map(|s| s.to_string()))
        .collect();
    let mut added = false;
    for tr in closed {
        if !seen.contains(&tr.id) {
            seen.insert(tr.id.clone());
            existing.push(serde_json::to_value(tr).unwrap_or(Value::Null));
            added = true;
        }
    }
    if added {
        let mut next = sess_obj.clone();
        next.insert("trades".into(), Value::Array(existing));
        next.insert("updatedAt".into(), json!(now_ms()));
        db.upsert_session(user_id, &Value::Object(next))?;
    }
    Ok(())
}

pub fn get_trading_snapshot(db: &TradeReplayDb, user_id: &str, scope: &str) -> Value {
    let (acct, session) = load_account(db, user_id, scope);
    json!({
        "scope": scope,
        "account": acct.to_json_value(),
        "stats": acct.stats(),
        "equity": acct.equity(),
        "openPnl": acct.open_pnl(),
        "propStatus": evaluate_prop_challenge(&acct, session.as_ref()),
    })
}

pub fn place_server_order(
    db: &TradeReplayDb,
    user_id: &str,
    scope: &str,
    body: &Value,
) -> Result<(bool, Value), ApiError> {
    let (mut acct, session) = load_account(db, user_id, scope);
    let lev = body.get("leverage").and_then(|v| v.as_f64());
    let enf = body.get("enforceMargin").and_then(|v| v.as_bool());
    apply_client_margin_settings(&mut acct, lev, enf);

    let prop = evaluate_prop_challenge(&acct, session.as_ref());
    if prop.get("status").and_then(|v| v.as_str()) == Some("breached") {
        let reason = prop.get("reason").and_then(|v| v.as_str()).unwrap_or("Prop account breached: trading disabled");
        return Ok((false, json!({ "ok": false, "error": reason, "propStatus": prop })));
    }

    let order_obj = body.get("order").filter(|v| v.is_object()).unwrap_or(body);
    let opt_num = |k: &str| -> Option<f64> {
        order_obj.get(k).and_then(|v| match v {
            Value::Number(n) => n.as_f64(),
            Value::String(s) if !s.is_empty() => s.parse().ok(),
            _ => None,
        })
    };
    let tags = order_obj
        .get("tags")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty())
                .take(12)
                .collect()
        })
        .unwrap_or_default();

    let input = OrderInput {
        symbol: order_obj.get("symbol").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        side: order_obj.get("side").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        order_type: order_obj.get("type").and_then(|v| v.as_str()).unwrap_or("market").to_string(),
        qty: opt_num("qty").unwrap_or(f64::NAN),
        price: opt_num("price"),
        sl: opt_num("sl"),
        tp: opt_num("tp"),
        be_r: opt_num("beR").filter(|x| *x > 0.0),
        tags,
    };
    let at_price = body
        .get("atPrice")
        .or_else(|| body.get("marketPrice"))
        .and_then(|v| v.as_f64());
    let at_time = body.get("time").cloned();

    let res = acct.place_order(input, at_price, at_time);
    if !res.ok {
        return Ok((false, json!({ "ok": false, "error": res.error, "propStatus": prop })));
    }
    let state = acct.to_json_value();
    db.save_paper_account(user_id, scope, &state)?;
    let exec_rows = map_executions(&acct, &res.fills, res.order.as_ref());
    db.record_executions(user_id, scope, &exec_rows)?;
    sync_session_trades(db, user_id, session.as_ref(), &acct, &res.fills)?;

    Ok((
        true,
        json!({
            "ok": true,
            "order": res.order,
            "fills": res.fills,
            "account": state,
            "propStatus": evaluate_prop_challenge(&acct, session.as_ref()),
        }),
    ))
}

pub fn close_server_position(
    db: &TradeReplayDb,
    user_id: &str,
    scope: &str,
    body: &Value,
) -> Result<(bool, Value), ApiError> {
    let (mut acct, session) = load_account(db, user_id, scope);
    let symbol = body.get("symbol").and_then(|v| v.as_str()).unwrap_or("");
    let at_price = body.get("atPrice").or_else(|| body.get("marketPrice")).and_then(|v| v.as_f64());
    let at_qty = body.get("qty").and_then(|v| v.as_f64());
    let at_time = body.get("time").cloned();
    let res = acct.close_position(symbol, at_price, at_qty, at_time);
    if !res.ok {
        return Ok((false, json!({ "ok": false, "error": res.error })));
    }
    let state = acct.to_json_value();
    db.save_paper_account(user_id, scope, &state)?;
    let exec_rows = map_executions(&acct, &res.fills, None);
    db.record_executions(user_id, scope, &exec_rows)?;
    sync_session_trades(db, user_id, session.as_ref(), &acct, &res.fills)?;
    Ok((
        true,
        json!({
            "ok": true,
            "fills": res.fills,
            "account": state,
            "propStatus": evaluate_prop_challenge(&acct, session.as_ref()),
        }),
    ))
}

pub fn cancel_server_order(db: &TradeReplayDb, user_id: &str, scope: &str, id: &str) -> Result<(bool, Value), ApiError> {
    let (mut acct, session) = load_account(db, user_id, scope);
    let ok = if id == "*" {
        acct.cancel_all(None);
        true
    } else {
        acct.cancel_order(id)
    };
    if !ok {
        return Ok((false, json!({ "ok": false, "error": "Order not found" })));
    }
    let state = acct.to_json_value();
    db.save_paper_account(user_id, scope, &state)?;
    Ok((
        true,
        json!({
            "ok": true,
            "account": state,
            "propStatus": evaluate_prop_challenge(&acct, session.as_ref()),
        }),
    ))
}

pub fn modify_server_order(
    db: &TradeReplayDb,
    user_id: &str,
    scope: &str,
    body: &Value,
) -> Result<(bool, Value), ApiError> {
    let (mut acct, session) = load_account(db, user_id, scope);
    let lev = body.get("leverage").and_then(|v| v.as_f64());
    let enf = body.get("enforceMargin").and_then(|v| v.as_bool());
    apply_client_margin_settings(&mut acct, lev, enf);
    let id = body.get("id").and_then(|v| v.as_str()).unwrap_or("");
    let changes = body.get("changes").cloned().unwrap_or_else(|| json!({}));
    let at_price = body.get("atPrice").or_else(|| body.get("marketPrice")).and_then(|v| v.as_f64());
    let at_time = body.get("time").cloned();

    let res = acct.modify_order(id, &changes, at_price, at_time);
    if !res.ok {
        return Ok((false, json!({ "ok": false, "error": res.error })));
    }
    let state = acct.to_json_value();
    db.save_paper_account(user_id, scope, &state)?;
    let exec_rows = map_executions(&acct, &res.fills, res.order.as_ref());
    db.record_executions(user_id, scope, &exec_rows)?;
    sync_session_trades(db, user_id, session.as_ref(), &acct, &res.fills)?;
    Ok((
        true,
        json!({
            "ok": true,
            "order": res.order,
            "fills": res.fills,
            "account": state,
            "propStatus": evaluate_prop_challenge(&acct, session.as_ref()),
        }),
    ))
}

pub fn set_server_bracket(
    db: &TradeReplayDb,
    user_id: &str,
    scope: &str,
    body: &Value,
) -> Result<(bool, Value), ApiError> {
    let (mut acct, session) = load_account(db, user_id, scope);
    let symbol = body.get("symbol").and_then(|v| v.as_str()).unwrap_or("");
    let parse_opt = |k: &str| -> Option<Option<f64>> {
        body.as_object()?.get(k).map(|v| match v {
            Value::Null => None,
            Value::String(s) if s.is_empty() => None,
            _ => v.as_f64(),
        })
    };
    let res = acct.set_bracket(symbol, parse_opt("sl"), parse_opt("tp"), parse_opt("beR"));
    if !res.ok {
        return Ok((false, json!({ "ok": false, "error": res.error })));
    }
    let state = acct.to_json_value();
    db.save_paper_account(user_id, scope, &state)?;
    Ok((
        true,
        json!({
            "ok": true,
            "account": state,
            "propStatus": evaluate_prop_challenge(&acct, session.as_ref()),
        }),
    ))
}

pub fn reset_server_account(
    db: &TradeReplayDb,
    user_id: &str,
    scope: &str,
    settings: Option<&Value>,
) -> Result<Value, ApiError> {
    let (prev, session) = load_account(db, user_id, scope);
    let mut merged = serde_json::to_value(&prev.settings).unwrap_or_else(|_| json!({}));
    if let (Some(m), Some(s)) = (merged.as_object_mut(), settings.and_then(|v| v.as_object())) {
        for (k, v) in s {
            m.insert(k.clone(), v.clone());
        }
    }
    let next = PaperAccountState::from_saved(Some(&merged), None);
    let state = next.to_json_value();
    db.save_paper_account(user_id, scope, &state)?;
    Ok(json!({
        "ok": true,
        "account": state,
        "propStatus": evaluate_prop_challenge(&next, session.as_ref()),
    }))
}

pub fn build_portfolio_analytics(db: &TradeReplayDb, user_id: &str, session_id: Option<&str>) -> Value {
    let sessions = db.list_sessions(user_id);
    let paper_map = db.list_paper_accounts(user_id);
    let mut trades = Vec::new();
    let mut start_balance = DEFAULT_BALANCE;

    if let Some(sid) = session_id {
        let s = sessions
            .iter()
            .find(|x| x.get("id").and_then(|v| v.as_str()) == Some(sid));
        let rp = paper_map.get(&format!("replay:{sid}"));
        if let Some(bal) = s.and_then(|x| x.get("balance").and_then(|v| v.as_f64())).filter(|b| *b > 0.0) {
            start_balance = bal;
        } else if s.is_some() {
            start_balance = 50_000.0;
        }
        if let Some(arr) = s.and_then(|x| x.get("trades").and_then(|v| v.as_array())) {
            trades.extend(arr.iter().cloned());
        }
        if let Some(arr) = rp.and_then(|x| x.get("trades").and_then(|v| v.as_array())) {
            trades.extend(arr.iter().cloned());
        }
    } else {
        for s in &sessions {
            if let Some(arr) = s.get("trades").and_then(|v| v.as_array()) {
                trades.extend(arr.iter().cloned());
            }
        }
        for p in paper_map.values() {
            if let Some(arr) = p.get("trades").and_then(|v| v.as_array()) {
                trades.extend(arr.iter().cloned());
            }
        }
        let base_sum: f64 = sessions
            .iter()
            .filter_map(|s| s.get("balance").and_then(|v| v.as_f64()))
            .filter(|b| *b > 0.0)
            .sum();
        if base_sum > 0.0 {
            start_balance = base_sum;
        } else if let Some(b) = paper_map
            .get("live")
            .and_then(|p| p.get("settings"))
            .and_then(|st| st.get("balance"))
            .and_then(|v| v.as_f64())
            .filter(|b| *b > 0.0)
        {
            start_balance = b;
        }
    }

    let metrics = compute_metrics(&trades, start_balance);
    let mut by_symbol_map: HashMap<String, (usize, usize, usize, f64)> = HashMap::new();
    if let Some(norm_trades) = metrics.get("trades").and_then(|v| v.as_array()) {
        for t in norm_trades {
            let sym = t.get("symbol").and_then(|v| v.as_str()).unwrap_or("—").to_string();
            let pnl = t.get("pnl").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let e = by_symbol_map.entry(sym).or_insert((0, 0, 0, 0.0));
            e.0 += 1;
            if pnl > 0.0 {
                e.1 += 1;
            } else if pnl < 0.0 {
                e.2 += 1;
            }
            e.3 += pnl;
        }
    }
    let mut by_symbol: Vec<Value> = by_symbol_map
        .into_iter()
        .map(|(symbol, (trades, wins, losses, net_pnl))| {
            json!({
                "symbol": symbol,
                "trades": trades,
                "wins": wins,
                "losses": losses,
                "netPnl": net_pnl,
            })
        })
        .collect();
    by_symbol.sort_by(|a, b| {
        let aa = a.get("netPnl").and_then(|v| v.as_f64()).unwrap_or(0.0).abs();
        let bb = b.get("netPnl").and_then(|v| v.as_f64()).unwrap_or(0.0).abs();
        bb.total_cmp(&aa)
    });

    json!({
        "metrics": metrics,
        "bySymbol": by_symbol,
        "sessionsCount": sessions.len(),
        "journalCount": db.list_journal(user_id).len(),
        "executionsCount": db.list_executions(user_id, 500).len(),
    })
}
