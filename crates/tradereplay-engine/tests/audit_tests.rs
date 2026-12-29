use serde_json::json;
use tradereplay_engine::db::TradeReplayDb;
use tradereplay_engine::paper::PaperAccountState;
use tradereplay_engine::trading::{
    build_portfolio_analytics, close_all_server_positions, evaluate_prop_challenge,
    place_server_order, sync_server_fills,
};

fn db() -> TradeReplayDb {
    let db = TradeReplayDb::open(None).unwrap();
    db.create_user_with_seed("u", "audit", None, "Test", "unused", None)
        .unwrap();
    db
}

#[test]
fn trailing_drawdown_matches_dashboard_and_survives_recovery() {
    let session = json!({"mode":"prop", "balance":1000, "maxDrawdownPct":10,
                         "trades":[{"pnl":100},{"pnl":-120},{"pnl":100}]});
    let acct = PaperAccountState::from_saved(None, Some(&json!({"cash":1080})));
    let result = evaluate_prop_challenge(&acct, Some(&session));
    assert_eq!(result["status"], "breached");
    assert_eq!(result["drawdownPct"], 10.91);
}

#[test]
fn session_merge_keeps_scoped_closes_and_prunes_deleted_accounts() {
    let db = db();
    let initial = json!({"sessions":[
        {"id":"a","updatedAt":20,"cursor":{"clock":300},"trades":[{"id":"a:t1","pnl":5}]},
        {"id":"b","updatedAt":20,"trades":[{"id":"t1","pnl":5}]}],
        "paper":{"replay:a":{"trades":[{"id":"t1","pnl":5},{"id":"t2","pnl":5}]}}});
    db.sync_snapshot("u", &initial).unwrap();
    assert_eq!(
        build_portfolio_analytics(&db, "u", None)["metrics"]["netPnl"].as_f64(),
        Some(15.0)
    );
    let stale = json!({"sessions":[{"id":"a","updatedAt":10,"cursor":{"clock":120},"trades":[]}],
                       "paper":{"replay:a":{"trades":[]}}});
    db.sync_snapshot("u", &stale).unwrap();
    assert_eq!(db.get_session("u", "a").unwrap()["cursor"]["clock"], 300);
    assert_eq!(
        build_portfolio_analytics(&db, "u", None)["metrics"]["netPnl"].as_f64(),
        Some(10.0)
    );
    db.sync_snapshot("u", &json!({"sessions":[],"paper":initial["paper"]}))
        .unwrap();
    assert!(db.get_paper_account("u", "replay:a").is_none());
}

#[test]
fn passive_sync_and_close_all_round_trip_commissions_and_deduplicate_retries() {
    let db = db();
    let acct = PaperAccountState::from_saved(Some(&json!({"balance":1000,"commission":1})), None);
    db.save_paper_account("u", "live", &acct.to_json_value())
        .unwrap();
    for symbol in ["ONE", "TWO"] {
        let body =
            json!({"order":{"symbol":symbol,"side":"buy","qty":1,"type":"market"},"atPrice":100});
        assert!(place_server_order(&db, "u", "live", &body).unwrap().0);
    }
    let (_, result) = close_all_server_positions(&db, "u", "live", &json!({"price":100})).unwrap();
    assert_eq!(result["account"]["cash"].as_f64(), Some(996.0));
    assert_eq!(
        result["account"]["trades"][0]["pnlPct"].as_f64(),
        Some(-2.0)
    );
    for _ in 0..2 {
        assert!(sync_server_fills(&db, "u", "live", &result).unwrap().0);
    }
    assert_eq!(db.list_executions("u", 20).len(), 4);
    let mut history = result["account"].clone();
    history["trades"] = json!(vec![history["trades"][0].clone(); 501]);
    let account = PaperAccountState::from_saved(None, Some(&history));
    assert_eq!(
        account.to_json_value()["trades"].as_array().unwrap().len(),
        501
    );
}
