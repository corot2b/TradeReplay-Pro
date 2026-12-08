use axum::http::{HeaderMap, HeaderValue};
use serde_json::{json, Value};
use tradereplay_engine::auth::{hash_password, verify_password};
use tradereplay_engine::clean_bars::{clean_spikes_default, fix_fx_daily_closes, fix_fx_intraday_bars};
use tradereplay_engine::db::TradeReplayDb;
use tradereplay_engine::history_sources::{parse_binance_csv, unzip_first};
use tradereplay_engine::instruments::{exness_symbol_meta, oanda_symbol_meta, to_exness_symbol, to_oanda_instrument};
use tradereplay_engine::metrics::compute_metrics;
use tradereplay_engine::options::{black_scholes, implied_vol, parse_options_query, OptionsSourceQuery};
use tradereplay_engine::paper::{OrderInput, PaperAccountState};
use tradereplay_engine::server::{start_server, trusted_request};
use tradereplay_engine::timeframes::{base_plan, parse_tf, tz_offset, yahoo_plan};
use tradereplay_engine::types::Bar;

#[test]
fn scrypt_matches_node_reference_and_roundtrips() {
    let node_hash = "scrypt$deadbeefcafebabe0123456789abcdef$114b01f161ebcface2d6b9371596b81ee0e999bd671f314b9d1353b8c6f0cc448eead99e91cd7ba449c62dc58e86f0452ccb7ceadcad2b0623def8b019bd6968";
    assert!(verify_password("secret123", node_hash));
    assert!(!verify_password("wrong", node_hash));

    let rust_hash = hash_password("myStrongPass!");
    assert!(rust_hash.starts_with("scrypt$"));
    assert!(verify_password("myStrongPass!", &rust_hash));
    assert!(!verify_password("other", &rust_hash));
}

#[test]
fn sqlite_bootstrap_sync_and_merge_roundtrip() {
    let db = TradeReplayDb::open(None).expect("open in-memory db");
    let pw = hash_password("pw12345");
    let seed = json!({
        "kv": { "theme": "dark", "watchlist": ["EXNESS:XAUUSD"] },
        "sessions": [{
            "id": "s_1", "name": "Gold Backtest", "mode": "backtest",
            "symbol": "EXNESS:XAUUSD", "tf": "5m", "balance": 10000, "trades": []
        }],
        "strategies": [{ "id": "st_1", "name": "SMC", "rules": "Wait for BOS" }],
        "journal": [{ "id": "j_1", "pair": "XAUUSD", "note": "Good setup", "tags": ["A+"] }],
    });
    let user = db
        .create_user_with_seed("u_1", "trader1", Some("t1@example.com"), "Trader One", &pw, Some(&seed))
        .expect("create user");
    assert_eq!(user.username, "trader1");

    let boot = db.get_bootstrap("u_1");
    assert_eq!(boot["kv"]["theme"], "dark");
    assert_eq!(boot["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(boot["strategies"][0]["name"], "SMC");
    assert_eq!(boot["journal"][0]["pair"], "XAUUSD");

    // Non-destructive merge should keep existing keys and add new ones
    db.merge_guest_seed(
        "u_1",
        &json!({
            "kv": { "theme": "light", "layout": "1x1" },
            "strategies": [{ "id": "st_1", "name": "Overwrite", "rules": "Nope" }, { "id": "st_2", "name": "ORB", "rules": "Open" }]
        }),
    )
    .expect("merge seed");
    let boot2 = db.get_bootstrap("u_1");
    assert_eq!(boot2["kv"]["theme"], "dark");
    assert_eq!(boot2["kv"]["layout"], "1x1");
    assert_eq!(boot2["strategies"].as_array().unwrap().len(), 2);
}

#[test]
fn paper_account_10k_xauusd_short_2pct_and_metrics() {
    // 10k account, short stop 0.04 XAUUSD @ 2746.621 while market @ 2748.513 (~$10,986 notional > $10k)
    let mut acct = PaperAccountState::from_saved(
        Some(&json!({ "balance": 10000.0 })),
        None,
    );
    assert!(!acct.settings.enforce_margin);
    assert_eq!(acct.settings.leverage, 100.0);

    let res = acct.place_order(
        OrderInput {
            symbol: "EXNESS:XAUUSD".into(),
            side: "sell".into(),
            order_type: "stop".into(),
            qty: 0.04,
            price: Some(2746.621),
            sl: Some(2752.237),
            tp: Some(2736.25),
            be_r: None,
            tags: vec![],
        },
        Some(2748.513),
        Some(json!(1_730_000_000)),
    );
    assert!(res.ok, "order with default margin off must succeed: {:?}", res.error);
    assert_eq!(acct.orders.len(), 1);

    // Even with enforceMargin=true at 100x leverage, 10,000 * 100 = 1,000,000 buying power allows 4 * 2746.621 = 10,986.48
    let mut acct_margined = PaperAccountState::from_saved(
        Some(&json!({ "balance": 10000.0, "enforceMargin": true, "leverage": 100 })),
        None,
    );
    let res_m = acct_margined.place_order(
        OrderInput {
            symbol: "EXNESS:XAUUSD".into(),
            side: "sell".into(),
            order_type: "market".into(),
            qty: 4.0,
            price: None,
            sl: Some(2752.237),
            tp: Some(2736.25),
            be_r: None,
            tags: vec!["london".into()],
        },
        Some(2746.621),
        Some(json!(1_730_000_000)),
    );
    assert!(res_m.ok, "100x leveraged order should pass: {:?}", res_m.error);
    let close_res = acct_margined.close_position("EXNESS:XAUUSD", Some(2740.0), None, Some(json!(1_730_001_000)));
    assert!(close_res.ok);
    assert_eq!(acct_margined.trades.len(), 1);
    assert!(acct_margined.trades[0].pnl > 0.0);

    let trades_json: Vec<Value> = acct_margined
        .trades
        .iter()
        .map(|t| serde_json::to_value(t).unwrap())
        .collect();
    let m = compute_metrics(&trades_json, 10000.0);
    assert_eq!(m["winCount"], 1);
    assert_eq!(m["lossCount"], 0);
    assert_eq!(m["winRate"], 100.0);
    assert!(m["netPnl"].as_f64().unwrap() > 20.0);
}

#[test]
fn timeframes_tz_and_clean_bars_parity() {
    let tf = parse_tf("4h").expect("4h");
    assert_eq!(tf.sec, 14400);
    assert_eq!(tf.label, "4H");
    let yp = yahoo_plan(&tf).expect("yahoo 4h");
    assert_eq!(yp.interval, "60m");
    assert_eq!(yp.aggregate, Some(14400));

    let tf_ex = parse_tf("15m").expect("15m");
    let ep = base_plan(&tf_ex, "exness").expect("exness 15m");
    assert_eq!(ep.native, "1m");
    assert_eq!(ep.factor, 15);

    // Winter EST (-18000) vs Summer EDT (-14400) for America/New_York
    let winter_jan = 1_705_320_000; // 2024-01-15
    let summer_jul = 1_721_044_800; // 2024-07-15
    assert_eq!(tz_offset("America/New_York", winter_jan), Some(-18000));
    assert_eq!(tz_offset("America/New_York", summer_jul), Some(-14400));

    let mut fx_bars = vec![
        Bar { time: 100, utc_time: None, open: 1.10, high: 1.11, low: 1.09, close: 1.10, volume: 0.0 },
        Bar { time: 200, utc_time: None, open: 1.105, high: 1.12, low: 1.10, close: 1.105, volume: 0.0 },
        Bar { time: 300, utc_time: None, open: 1.11, high: 1.12, low: 1.105, close: 1.115, volume: 0.0 },
    ];
    fix_fx_daily_closes(&mut fx_bars);
    assert_eq!(fx_bars[0].close, 1.105);
    assert_eq!(fx_bars[1].close, 1.11);

    let mut intra = vec![
        Bar { time: 60, utc_time: None, open: 100.0, high: 101.0, low: 99.0, close: 100.5, volume: 1.0 },
        Bar { time: 120, utc_time: None, open: 102.0, high: 102.0, low: 102.0, close: 102.0, volume: 1.0 },
    ];
    fix_fx_intraday_bars(&mut intra, 180);
    assert_eq!(intra[1].open, 100.5);
    assert_eq!(intra[1].low, 100.5);

    let cleaned = clean_spikes_default(&fx_bars);
    assert_eq!(cleaned.len(), 3);
}

#[test]
fn instruments_options_and_zip_parsing() {
    assert_eq!(to_exness_symbol("EXNESS:GOLD"), "XAUUSD");
    assert_eq!(exness_symbol_meta("EXNESS:XAUUSD").precision, 3);
    assert_eq!(to_oanda_instrument("OANDA:XAUUSD"), "XAU_USD");
    assert_eq!(oanda_symbol_meta("OANDA:NAS100").instrument, "NAS100_USD");

    match parse_options_query(Some("BINANCE:BTCUSDT"), None).unwrap() {
        OptionsSourceQuery::Deribit { currency, .. } => assert_eq!(currency, "BTC"),
        _ => panic!("expected Deribit BTC"),
    }
    let g = black_scholes(true, 100.0, 100.0, 0.5, 0.04, 0.25).unwrap();
    let solved = implied_vol(true, 100.0, 100.0, 0.5, 0.04, g.price).unwrap();
    assert!((solved - 0.25).abs() < 1e-5);

    // Valid stored ZIP (compression method 0) containing one CSV line
    let csv = b"1704067200000,42000,42100,41950,42050,12.5\n";
    let mut zip = Vec::new();
    // Local file header (30 bytes + 0 name + 0 extra)
    zip.extend_from_slice(&0x04034b50u32.to_le_bytes());
    zip.extend_from_slice(&20u16.to_le_bytes());
    zip.extend_from_slice(&0u16.to_le_bytes());
    zip.extend_from_slice(&0u16.to_le_bytes()); // store (0)
    zip.extend_from_slice(&0u32.to_le_bytes());
    zip.extend_from_slice(&0u32.to_le_bytes());
    zip.extend_from_slice(&(csv.len() as u32).to_le_bytes());
    zip.extend_from_slice(&(csv.len() as u32).to_le_bytes());
    zip.extend_from_slice(&0u16.to_le_bytes());
    zip.extend_from_slice(&0u16.to_le_bytes());
    zip.extend_from_slice(csv);
    let cd_off = zip.len() as u32;
    // Central directory header (46 bytes)
    zip.extend_from_slice(&0x02014b50u32.to_le_bytes());
    zip.extend_from_slice(&20u16.to_le_bytes());
    zip.extend_from_slice(&20u16.to_le_bytes());
    zip.extend_from_slice(&0u16.to_le_bytes());
    zip.extend_from_slice(&0u16.to_le_bytes()); // method 0
    zip.extend_from_slice(&0u32.to_le_bytes());
    zip.extend_from_slice(&0u32.to_le_bytes());
    zip.extend_from_slice(&(csv.len() as u32).to_le_bytes());
    zip.extend_from_slice(&(csv.len() as u32).to_le_bytes());
    zip.extend_from_slice(&0u16.to_le_bytes());
    zip.extend_from_slice(&0u16.to_le_bytes());
    zip.extend_from_slice(&0u16.to_le_bytes());
    zip.extend_from_slice(&0u16.to_le_bytes());
    zip.extend_from_slice(&0u16.to_le_bytes());
    zip.extend_from_slice(&0u32.to_le_bytes());
    zip.extend_from_slice(&0u32.to_le_bytes()); // local offset = 0
    // EOCD (22 bytes)
    zip.extend_from_slice(&0x06054b50u32.to_le_bytes());
    zip.extend_from_slice(&0u16.to_le_bytes());
    zip.extend_from_slice(&0u16.to_le_bytes());
    zip.extend_from_slice(&1u16.to_le_bytes());
    zip.extend_from_slice(&1u16.to_le_bytes());
    zip.extend_from_slice(&46u32.to_le_bytes());
    zip.extend_from_slice(&cd_off.to_le_bytes());
    zip.extend_from_slice(&0u16.to_le_bytes());

    let out = unzip_first(&zip).expect("unzip stored");
    let bars = parse_binance_csv(&String::from_utf8(out).unwrap());
    assert_eq!(bars.len(), 1);
    assert_eq!(bars[0].time, 1704067200);
    assert_eq!(bars[0].close, 42050.0);
}

#[test]
fn trusted_request_allows_tauri_and_loopback() {
    let mut hm = HeaderMap::new();
    hm.insert("host", HeaderValue::from_static("127.0.0.1:5173"));
    hm.insert("x-tradereplay", HeaderValue::from_static("1"));
    hm.insert("origin", HeaderValue::from_static("http://tauri.localhost"));
    assert!(trusted_request(&hm));
    hm.insert("origin", HeaderValue::from_static("https://evil.example"));
    assert!(!trusted_request(&hm));
}

#[tokio::test]
async fn live_rust_server_auth_trading_cors_flow() {
    let mut handle = start_server("127.0.0.1", 0, None, None, None)
        .await
        .expect("start rust server");
    let base = format!("http://127.0.0.1:{}", handle.port);
    let client = reqwest::Client::new();

    let h = client
        .get(format!("{base}/api/health"))
        .header("Origin", "http://tauri.localhost")
        .send()
        .await
        .unwrap();
    assert_eq!(h.status().as_u16(), 200);
    assert_eq!(
        h.headers().get("access-control-allow-origin").and_then(|v| v.to_str().ok()),
        Some("http://tauri.localhost")
    );
    let hj: Value = h.json().await.unwrap();
    assert_eq!(hj["app"], "tradereplay-pro");
    assert_eq!(hj["engine"], "rust");

    let su = client
        .post(format!("{base}/api/auth/signup"))
        .header("Origin", "https://corot2b.github.io")
        .json(&json!({ "username": "alice", "password": "password123" }))
        .send()
        .await
        .unwrap();
    assert_eq!(su.status().as_u16(), 201);
    assert_eq!(
        su.headers().get("access-control-allow-origin").and_then(|v| v.to_str().ok()),
        Some("https://corot2b.github.io")
    );
    let suj: Value = su.json().await.unwrap();
    let token = suj["token"].as_str().unwrap().to_string();

    let ord = client
        .post(format!("{base}/api/trading/order"))
        .header("Authorization", format!("Bearer {token}"))
        .header("Origin", "http://tauri.localhost")
        .json(&json!({
            "scope": "live",
            "order": { "symbol": "EXNESS:XAUUSD", "side": "buy", "type": "market", "qty": 0.05 },
            "atPrice": 2700.0
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(ord.status().as_u16(), 200);
    let ordj: Value = ord.json().await.unwrap();
    assert_eq!(ordj["ok"], true);
    assert_eq!(ordj["fills"].as_array().unwrap().len(), 1);

    let analytics = client
        .get(format!("{base}/api/analytics"))
        .header("Authorization", format!("Bearer {token}"))
        .send()
        .await
        .unwrap();
    assert_eq!(analytics.status().as_u16(), 200);

    let lo = client
        .post(format!("{base}/api/auth/logout"))
        .header("Authorization", format!("Bearer {token}"))
        .header("Origin", "http://tauri.localhost")
        .send()
        .await
        .unwrap();
    assert_eq!(lo.status().as_u16(), 200);

    let me_after = client
        .get(format!("{base}/api/auth/me"))
        .header("Authorization", format!("Bearer {token}"))
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(me_after["authenticated"], false);

    handle.shutdown();
}
