use crate::ai::AiService;
use crate::auth::{
    clear_cookie_header, cookie_header, generate_token, hash_password, hash_token,
    read_session_token, validate_signup, verify_password, RateLimiter, SESSION_TTL_MS,
};
use crate::db::{AuthSessionRow, TradeReplayDb};
use crate::trading::{
    build_portfolio_analytics, cancel_server_order, close_server_position, get_trading_snapshot,
    close_all_server_positions, sync_server_fills,
    modify_server_order, place_server_order, reset_server_account, set_server_bracket,
};
use crate::types::{now_ms, ApiError};
use axum::body::Bytes;
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use rand::RngCore;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::Arc;

fn random_uuid() -> String {
    let mut b = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    format!(
        "{}-{}-{}-{}-{}",
        hex::encode(&b[0..4]),
        hex::encode(&b[4..6]),
        hex::encode(&b[6..8]),
        hex::encode(&b[8..10]),
        hex::encode(&b[10..16])
    )
}

pub fn extra_allowed_origins() -> HashSet<String> {
    std::env::var("TRADEREPLAY_ALLOWED_ORIGINS")
        .unwrap_or_default()
        .split(',')
        .map(|s| s.trim().trim_end_matches('/').to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect()
}

pub fn is_allowed_origin(origin: &str, host: &str) -> bool {
    if origin.is_empty() {
        return true;
    }
    let Ok(u) = url::Url::parse(origin) else { return false; };
    if u.scheme() == "tauri" {
        return true;
    }
    let u_host = u.host_str().unwrap_or("").to_ascii_lowercase();
    if u_host == "tauri.localhost" {
        return true;
    }
    let port_part = u.port().map(|p| format!(":{p}")).unwrap_or_default();
    let full_host = format!("{u_host}{port_part}");
    if !host.is_empty() && full_host == host.to_ascii_lowercase() {
        return true;
    }
    if u.scheme() == "http" && matches!(u_host.as_str(), "localhost" | "127.0.0.1" | "[::1]" | "::1") {
        return true;
    }
    let norm = format!("{}://{full_host}", u.scheme()).to_ascii_lowercase();
    norm == "https://corot2b.github.io" || extra_allowed_origins().contains(&norm)
}

pub fn cors_headers_for(req_headers: &HeaderMap) -> Vec<(HeaderName, HeaderValue)> {
    let Some(origin) = req_headers.get("origin").and_then(|v| v.to_str().ok()) else {
        return Vec::new();
    };
    let host = req_headers.get("host").and_then(|v| v.to_str().ok()).unwrap_or("");
    if !is_allowed_origin(origin, host) {
        return Vec::new();
    }
    let mut out = Vec::new();
    if let Ok(ov) = HeaderValue::from_str(origin) {
        out.push((HeaderName::from_static("access-control-allow-origin"), ov));
        out.push((HeaderName::from_static("vary"), HeaderValue::from_static("Origin")));
        out.push((HeaderName::from_static("access-control-allow-credentials"), HeaderValue::from_static("true")));
        out.push((HeaderName::from_static("access-control-allow-methods"), HeaderValue::from_static("GET, POST, PATCH, PUT, DELETE, OPTIONS")));
        out.push((HeaderName::from_static("access-control-allow-headers"), HeaderValue::from_static("Content-Type, X-TradeReplay, Authorization")));
        out.push((HeaderName::from_static("access-control-allow-private-network"), HeaderValue::from_static("true")));
    }
    out
}

pub fn same_origin_request(method: &Method, headers: &HeaderMap) -> bool {
    let host = headers.get("host").and_then(|v| v.to_str().ok()).unwrap_or("").to_ascii_lowercase();
    if host.is_empty() {
        return false;
    }
    let origin = headers.get("origin").and_then(|v| v.to_str().ok());
    if let Some(org) = origin {
        if !is_allowed_origin(org, &host) {
            return false;
        }
    }
    let sfs = headers.get("sec-fetch-site").and_then(|v| v.to_str().ok()).unwrap_or("").to_ascii_lowercase();
    if !sfs.is_empty() && sfs != "same-origin" && sfs != "none" {
        if origin.is_none_or(|o| !is_allowed_origin(o, &host)) {
            return false;
        }
    }
    if *method != Method::GET && *method != Method::OPTIONS {
        let has_xt = headers.get("x-tradereplay").and_then(|v| v.to_str().ok()) == Some("1");
        let has_auth = headers.get("authorization").is_some();
        if origin.is_none() && sfs.is_empty() && !has_xt && !has_auth {
            return false;
        }
    }
    true
}

fn send_json_cors(req_headers: &HeaderMap, status: StatusCode, body: Value, extra: Vec<(HeaderName, HeaderValue)>) -> Response {
    let mut resp = (status, axum::Json(body)).into_response();
    let hm = resp.headers_mut();
    hm.insert(HeaderName::from_static("cache-control"), HeaderValue::from_static("no-store"));
    for (k, v) in cors_headers_for(req_headers) {
        hm.insert(k, v);
    }
    for (k, v) in extra {
        hm.insert(k, v);
    }
    resp
}

fn sanitize_session_user(u: &AuthSessionRow) -> Value {
    json!({
        "id": u.user_id,
        "username": u.username,
        "email": u.email,
        "displayName": if u.display_name.is_empty() { &u.username } else { &u.display_name },
        "createdAt": u.created_at,
    })
}

fn parse_body_limit(bytes: &Bytes, max_bytes: usize) -> Result<Value, ApiError> {
    if bytes.len() > max_bytes {
        return Err(ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "Too large"));
    }
    if bytes.is_empty() {
        return Ok(json!({}));
    }
    serde_json::from_slice::<Value>(bytes).map_err(|_| ApiError::bad_request("Bad JSON"))
}

pub async fn handle_backend(
    db: &Arc<TradeReplayDb>,
    limiter: &Arc<RateLimiter>,
    ai: Option<&Arc<AiService>>,
    method: Method,
    path: &str,
    query: &str,
    headers: &HeaderMap,
    body_bytes: Bytes,
) -> Response {
    if !same_origin_request(&method, headers) {
        return send_json_cors(headers, StatusCode::FORBIDDEN, json!({ "error": "Forbidden" }), vec![]);
    }
    if method == Method::OPTIONS {
        let mut resp = StatusCode::NO_CONTENT.into_response();
        for (k, v) in cors_headers_for(headers) {
            resp.headers_mut().insert(k, v);
        }
        return resp;
    }

    let auth_user = || -> Option<AuthSessionRow> {
        let raw = read_session_token(headers);
        if raw.is_empty() {
            return None;
        }
        db.get_auth_session(&hash_token(&raw))
    };

    if let Some(sub) = path.strip_prefix("/api/auth/") {
        if sub == "me" && method == Method::GET {
            return match auth_user() {
                None => send_json_cors(headers, StatusCode::OK, json!({ "authenticated": false, "user": null }), vec![]),
                Some(s) => send_json_cors(headers, StatusCode::OK, json!({ "authenticated": true, "user": sanitize_session_user(&s) }), vec![]),
            };
        }
        if sub == "logout" && method == Method::POST {
            let raw = read_session_token(headers);
            if !raw.is_empty() {
                db.delete_auth_session(&hash_token(&raw));
            }
            let cookie = HeaderValue::from_str(&clear_cookie_header(headers)).unwrap_or_else(|_| HeaderValue::from_static(""));
            return send_json_cors(
                headers,
                StatusCode::OK,
                json!({ "ok": true }),
                vec![(HeaderName::from_static("set-cookie"), cookie)],
            );
        }
        if sub == "signup" && method == Method::POST {
            let body = match parse_body_limit(&body_bytes, 8 * 1024 * 1024) {
                Ok(v) => v,
                Err(e) => return send_json_cors(headers, e.status, json!({ "error": e.message }), vec![]),
            };
            let username = body.get("username").and_then(|v| v.as_str()).unwrap_or("");
            let email = body.get("email").and_then(|v| v.as_str());
            let password = body.get("password").and_then(|v| v.as_str()).unwrap_or("");
            let display_name = body.get("displayName").and_then(|v| v.as_str());
            let parsed = match validate_signup(username, email, password, display_name) {
                Ok(p) => p,
                Err(msg) => return send_json_cors(headers, StatusCode::BAD_REQUEST, json!({ "error": msg }), vec![]),
            };
            if db.find_user_by_login(&parsed.username).is_some() {
                return send_json_cors(headers, StatusCode::CONFLICT, json!({ "error": "That username is already taken." }), vec![]);
            }
            if let Some(ref em) = parsed.email {
                if db.find_user_by_login(em).is_some() {
                    return send_json_cors(headers, StatusCode::CONFLICT, json!({ "error": "That email is already registered." }), vec![]);
                }
            }
            let uid = format!("u_{}", random_uuid());
            let pw_hash = hash_password(&parsed.password);
            let user = match db.create_user_with_seed(
                &uid,
                &parsed.username,
                parsed.email.as_deref(),
                &parsed.display_name,
                &pw_hash,
                body.get("seed"),
            ) {
                Ok(u) => u,
                Err(e) => return send_json_cors(headers, e.status, json!({ "error": e.message }), vec![]),
            };
            let raw_tok = generate_token();
            if let Err(e) = db.create_auth_session(&hash_token(&raw_tok), &user.id, SESSION_TTL_MS) {
                return send_json_cors(headers, e.status, json!({ "error": e.message }), vec![]);
            }
            let cookie = HeaderValue::from_str(&cookie_header(&raw_tok, headers, SESSION_TTL_MS / 1000))
                .unwrap_or_else(|_| HeaderValue::from_static(""));
            return send_json_cors(
                headers,
                StatusCode::CREATED,
                json!({
                    "ok": true,
                    "user": {
                        "id": user.id,
                        "username": user.username,
                        "email": user.email,
                        "displayName": user.display_name,
                        "createdAt": user.created_at,
                    },
                    "token": raw_tok,
                }),
                vec![(HeaderName::from_static("set-cookie"), cookie)],
            );
        }
        if sub == "login" && method == Method::POST {
            let body = match parse_body_limit(&body_bytes, 8 * 1024 * 1024) {
                Ok(v) => v,
                Err(e) => return send_json_cors(headers, e.status, json!({ "error": e.message }), vec![]),
            };
            let login = body
                .get("login")
                .or_else(|| body.get("username"))
                .or_else(|| body.get("email"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let password = body.get("password").and_then(|v| v.as_str()).unwrap_or("");
            let limit_key = format!("local|{}", login.to_ascii_lowercase());
            if !limiter.check_login_limit(&limit_key) {
                return send_json_cors(
                    headers,
                    StatusCode::TOO_MANY_REQUESTS,
                    json!({ "error": "Too many failed login attempts. Try again in a few minutes." }),
                    vec![],
                );
            }
            let user = db.find_user_by_login(login);
            if user.as_ref().is_none_or(|u| !verify_password(password, &u.password_hash)) {
                limiter.note_login_failure(&limit_key);
                return send_json_cors(headers, StatusCode::UNAUTHORIZED, json!({ "error": "Invalid username/email or password." }), vec![]);
            }
            let u = user.unwrap();
            limiter.clear_login_failures(&limit_key);
            if let Some(seed) = body.get("mergeSeed").filter(|v| v.is_object()) {
                let _ = db.merge_guest_seed(&u.id, seed);
            }
            let raw_tok = generate_token();
            if let Err(e) = db.create_auth_session(&hash_token(&raw_tok), &u.id, SESSION_TTL_MS) {
                return send_json_cors(headers, e.status, json!({ "error": e.message }), vec![]);
            }
            let cookie = HeaderValue::from_str(&cookie_header(&raw_tok, headers, SESSION_TTL_MS / 1000))
                .unwrap_or_else(|_| HeaderValue::from_static(""));
            return send_json_cors(
                headers,
                StatusCode::OK,
                json!({
                    "ok": true,
                    "user": {
                        "id": u.id,
                        "username": u.username,
                        "email": u.email,
                        "displayName": if u.display_name.is_empty() { &u.username } else { &u.display_name },
                        "createdAt": u.created_at,
                    },
                    "token": raw_tok,
                }),
                vec![(HeaderName::from_static("set-cookie"), cookie)],
            );
        }
        return send_json_cors(headers, StatusCode::NOT_FOUND, json!({ "error": "Not found" }), vec![]);
    }

    if path == "/api/ai" || path.starts_with("/api/ai/") {
        let sub = path.strip_prefix("/api/ai").unwrap_or("").trim_start_matches('/');
        let user_key = auth_user().map(|s| s.user_id).unwrap_or_else(|| "local".to_string());
        if sub == "status" && method == Method::GET {
            let Some(ai_svc) = ai else {
                return send_json_cors(headers, StatusCode::OK, json!({ "ok": false, "error": "AI service not initialized." }), vec![]);
            };
            let force = query_param(query, "force").as_deref() == Some("1");
            return send_json_cors(headers, StatusCode::OK, ai_svc.status(force).await, vec![]);
        }
        if sub == "chat" && method == Method::POST {
            let Some(ai_svc) = ai else {
                return send_json_cors(headers, StatusCode::SERVICE_UNAVAILABLE, json!({ "error": "AI service not initialized." }), vec![]);
            };
            let body = match parse_body_limit(&body_bytes, 4 * 1024 * 1024) {
                Ok(v) => v,
                Err(e) => return send_json_cors(headers, e.status, json!({ "error": e.message }), vec![]),
            };
            return match ai_svc.chat(&user_key, &body).await {
                Ok(out) => send_json_cors(headers, StatusCode::OK, out, vec![]),
                Err(e) => send_json_cors(
                    headers,
                    e.status,
                    json!({ "error": e.message, "code": e.code.unwrap_or_else(|| "error".into()), "detail": e.detail }),
                    vec![],
                ),
            };
        }
        if sub == "opencode/chat" && method == Method::POST {
            let Some(ai_svc) = ai else {
                return send_json_cors(headers, StatusCode::SERVICE_UNAVAILABLE, json!({ "error": "AI service not initialized." }), vec![]);
            };
            let body = match parse_body_limit(&body_bytes, 4 * 1024 * 1024) {
                Ok(v) => v,
                Err(e) => return send_json_cors(headers, e.status, json!({ "error": e.message }), vec![]),
            };
            return match ai_svc.opencode_api_chat(&body).await {
                Ok(out) => send_json_cors(headers, StatusCode::OK, out, vec![]),
                Err(e) => send_json_cors(
                    headers,
                    e.status,
                    json!({ "error": e.message, "code": e.code.unwrap_or_else(|| "error".into()), "detail": e.detail }),
                    vec![],
                ),
            };
        }
        return send_json_cors(headers, StatusCode::NOT_FOUND, json!({ "error": "Not found" }), vec![]);
    }

    let Some(sess) = auth_user() else {
        return send_json_cors(headers, StatusCode::UNAUTHORIZED, json!({ "error": "Authentication required" }), vec![]);
    };
    let uid = sess.user_id.clone();

    if let Some(sub) = path.strip_prefix("/api/state/") {
        if sub == "bootstrap" && method == Method::GET {
            let mut snap = db.get_bootstrap(&uid);
            let analytics = build_portfolio_analytics(db, &uid, None);
            if let Some(m) = snap.as_object_mut() {
                m.insert("user".into(), sanitize_session_user(&sess));
                m.insert("analytics".into(), analytics);
            }
            return send_json_cors(headers, StatusCode::OK, snap, vec![]);
        }
        if (sub == "sync" || sub == "beacon") && method == Method::POST {
            let body = match parse_body_limit(&body_bytes, 8 * 1024 * 1024) {
                Ok(v) => v,
                Err(e) => return send_json_cors(headers, e.status, json!({ "error": e.message }), vec![]),
            };
            if let Err(e) = db.sync_snapshot(&uid, &body) {
                return send_json_cors(headers, e.status, json!({ "error": e.message }), vec![]);
            }
            return send_json_cors(headers, StatusCode::OK, json!({ "ok": true, "savedAt": now_ms() }), vec![]);
        }
        return send_json_cors(headers, StatusCode::NOT_FOUND, json!({ "error": "Not found" }), vec![]);
    }

    if path == "/api/sessions" || path.starts_with("/api/sessions/") {
        let rel = path.strip_prefix("/api/sessions").unwrap_or("").trim_start_matches('/');
        if rel.is_empty() && method == Method::GET {
            return send_json_cors(headers, StatusCode::OK, json!({ "sessions": db.list_sessions(&uid) }), vec![]);
        }
        if rel.is_empty() && method == Method::POST {
            let body = match parse_body_limit(&body_bytes, 1024 * 1024) {
                Ok(v) => v,
                Err(e) => return send_json_cors(headers, e.status, json!({ "error": e.message }), vec![]),
            };
            let name = body.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
            if name.is_empty() {
                return send_json_cors(headers, StatusCode::BAD_REQUEST, json!({ "error": "Session name is required." }), vec![]);
            }
            let bal = body.get("balance").and_then(|v| v.as_f64()).unwrap_or(0.0);
            if !bal.is_finite() || bal <= 0.0 {
                return send_json_cors(headers, StatusCode::BAD_REQUEST, json!({ "error": "Starting balance must be greater than zero." }), vec![]);
            }
            let mut next = body.as_object().cloned().unwrap_or_default();
            if next.get("id").and_then(|v| v.as_str()).is_none_or(|s| s.is_empty()) {
                next.insert("id".into(), json!(format!("s_{}", random_uuid())));
            }
            next.insert("name".into(), json!(name.chars().take(120).collect::<String>()));
            next.insert("mode".into(), json!(if next.get("mode").and_then(|v| v.as_str()) == Some("prop") { "prop" } else { "backtest" }));
            if !next.get("trades").is_some_and(|v| v.is_array()) {
                next.insert("trades".into(), json!([]));
            }
            next.entry("createdAt").or_insert_with(|| json!(now_ms()));
            next.insert("updatedAt".into(), json!(now_ms()));
            return match db.upsert_session(&uid, &Value::Object(next)) {
                Ok(Some(s)) => send_json_cors(headers, StatusCode::CREATED, json!({ "ok": true, "session": s }), vec![]),
                Ok(None) => send_json_cors(headers, StatusCode::BAD_REQUEST, json!({ "error": "Invalid session" }), vec![]),
                Err(e) => send_json_cors(headers, e.status, json!({ "error": e.message }), vec![]),
            };
        }
        let mut parts = rel.split('/');
        let id = urlencoding::decode(parts.next().unwrap_or("")).map(|s| s.into_owned()).unwrap_or_default();
        let sub_act = parts.next();
        if id.is_empty() {
            return send_json_cors(headers, StatusCode::NOT_FOUND, json!({ "error": "Not found" }), vec![]);
        }
        if sub_act == Some("checkpoint") && method == Method::POST {
            let body = match parse_body_limit(&body_bytes, 512 * 1024) {
                Ok(v) => v,
                Err(e) => return send_json_cors(headers, e.status, json!({ "error": e.message }), vec![]),
            };
            let Some(mut existing) = db.get_session(&uid, &id).and_then(|v| v.as_object().cloned()) else {
                return send_json_cors(headers, StatusCode::NOT_FOUND, json!({ "error": "Session not found" }), vec![]);
            };
            if let Some(b) = body.as_object() {
                for (k, v) in b { existing.insert(k.clone(), v.clone()); }
            }
            existing.insert("id".into(), json!(id));
            existing.insert("updatedAt".into(), json!(now_ms()));
            return match db.upsert_session(&uid, &Value::Object(existing)) {
                Ok(Some(s)) => send_json_cors(headers, StatusCode::OK, json!({ "ok": true, "session": s }), vec![]),
                _ => send_json_cors(headers, StatusCode::BAD_REQUEST, json!({ "error": "Save failed" }), vec![]),
            };
        }
        if method == Method::PATCH {
            let body = match parse_body_limit(&body_bytes, 1024 * 1024) {
                Ok(v) => v,
                Err(e) => return send_json_cors(headers, e.status, json!({ "error": e.message }), vec![]),
            };
            let mut existing = db.get_session(&uid, &id).and_then(|v| v.as_object().cloned()).unwrap_or_default();
            if let Some(b) = body.as_object() {
                for (k, v) in b { existing.insert(k.clone(), v.clone()); }
            }
            existing.insert("id".into(), json!(id));
            existing.insert("updatedAt".into(), json!(now_ms()));
            return match db.upsert_session(&uid, &Value::Object(existing)) {
                Ok(Some(s)) => send_json_cors(headers, StatusCode::OK, json!({ "ok": true, "session": s }), vec![]),
                _ => send_json_cors(headers, StatusCode::BAD_REQUEST, json!({ "error": "Save failed" }), vec![]),
            };
        }
        if method == Method::DELETE {
            let deleted = db.delete_session(&uid, &id);
            return send_json_cors(
                headers,
                if deleted { StatusCode::OK } else { StatusCode::NOT_FOUND },
                if deleted { json!({ "ok": true }) } else { json!({ "error": "Session not found" }) },
                vec![],
            );
        }
        return send_json_cors(headers, StatusCode::NOT_FOUND, json!({ "error": "Not found" }), vec![]);
    }

    if path == "/api/strategies" || path.starts_with("/api/strategies/") {
        let rel = path.strip_prefix("/api/strategies").unwrap_or("").trim_start_matches('/');
        let id = urlencoding::decode(rel).map(|s| s.into_owned()).unwrap_or_default();
        if id.is_empty() && method == Method::GET {
            return send_json_cors(headers, StatusCode::OK, json!({ "strategies": db.list_strategies(&uid) }), vec![]);
        }
        if id.is_empty() && method == Method::POST {
            let body = match parse_body_limit(&body_bytes, 65536) {
                Ok(v) => v,
                Err(e) => return send_json_cors(headers, e.status, json!({ "error": e.message }), vec![]),
            };
            let name = body.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
            if name.is_empty() {
                return send_json_cors(headers, StatusCode::BAD_REQUEST, json!({ "error": "Strategy name is required." }), vec![]);
            }
            let sid = body.get("id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(|s| s.to_string()).unwrap_or_else(|| format!("st_{}", random_uuid()));
            let rules = body.get("rules").and_then(|v| v.as_str()).unwrap_or("");
            return match db.upsert_strategy(&uid, &json!({ "id": sid, "name": name, "rules": rules })) {
                Ok(Some(st)) => send_json_cors(headers, StatusCode::CREATED, json!({ "ok": true, "strategy": st }), vec![]),
                _ => send_json_cors(headers, StatusCode::BAD_REQUEST, json!({ "error": "Save failed" }), vec![]),
            };
        }
        if !id.is_empty() && method == Method::DELETE {
            let ok = db.delete_strategy(&uid, &id);
            return send_json_cors(headers, if ok { StatusCode::OK } else { StatusCode::NOT_FOUND }, if ok { json!({ "ok": true }) } else { json!({ "error": "Strategy not found" }) }, vec![]);
        }
        return send_json_cors(headers, StatusCode::NOT_FOUND, json!({ "error": "Not found" }), vec![]);
    }

    if path == "/api/journal" || path.starts_with("/api/journal/") {
        let rel = path.strip_prefix("/api/journal").unwrap_or("").trim_start_matches('/');
        let id = urlencoding::decode(rel).map(|s| s.into_owned()).unwrap_or_default();
        if id.is_empty() && method == Method::GET {
            return send_json_cors(headers, StatusCode::OK, json!({ "journal": db.list_journal(&uid) }), vec![]);
        }
        if id.is_empty() && method == Method::POST {
            let body = match parse_body_limit(&body_bytes, 256 * 1024) {
                Ok(v) => v,
                Err(e) => return send_json_cors(headers, e.status, json!({ "error": e.message }), vec![]),
            };
            let mut m = body.as_object().cloned().unwrap_or_default();
            if m.get("id").and_then(|v| v.as_str()).is_none_or(|s| s.is_empty()) {
                let short = &random_uuid()[..6];
                m.insert("id".into(), json!(format!("j_{}_{}", now_ms(), short)));
            }
            return match db.upsert_journal(&uid, &Value::Object(m)) {
                Ok(Some(e)) => send_json_cors(headers, StatusCode::CREATED, json!({ "ok": true, "entry": e }), vec![]),
                _ => send_json_cors(headers, StatusCode::BAD_REQUEST, json!({ "error": "Save failed" }), vec![]),
            };
        }
        if !id.is_empty() && method == Method::PATCH {
            let body = match parse_body_limit(&body_bytes, 256 * 1024) {
                Ok(v) => v,
                Err(e) => return send_json_cors(headers, e.status, json!({ "error": e.message }), vec![]),
            };
            let mut m = db
                .list_journal(&uid)
                .into_iter()
                .find(|x| x.get("id").and_then(|v| v.as_str()) == Some(id.as_str()))
                .and_then(|v| v.as_object().cloned())
                .unwrap_or_default();
            if let Some(b) = body.as_object() {
                for (k, v) in b { m.insert(k.clone(), v.clone()); }
            }
            m.insert("id".into(), json!(id));
            return match db.upsert_journal(&uid, &Value::Object(m)) {
                Ok(Some(e)) => send_json_cors(headers, StatusCode::OK, json!({ "ok": true, "entry": e }), vec![]),
                _ => send_json_cors(headers, StatusCode::BAD_REQUEST, json!({ "error": "Save failed" }), vec![]),
            };
        }
        if !id.is_empty() && method == Method::DELETE {
            let ok = db.delete_journal(&uid, &id);
            return send_json_cors(headers, if ok { StatusCode::OK } else { StatusCode::NOT_FOUND }, if ok { json!({ "ok": true }) } else { json!({ "error": "Entry not found" }) }, vec![]);
        }
        return send_json_cors(headers, StatusCode::NOT_FOUND, json!({ "error": "Not found" }), vec![]);
    }

    if let Some(sub) = path.strip_prefix("/api/trading/") {
        let q_scope = query_param(query, "scope").unwrap_or_else(|| "live".to_string());
        if sub == "state" && method == Method::GET {
            return send_json_cors(headers, StatusCode::OK, get_trading_snapshot(db, &uid, &q_scope), vec![]);
        }
        if sub == "executions" && method == Method::GET {
            let limit = query_param(query, "limit").and_then(|s| s.parse().ok()).unwrap_or(200);
            return send_json_cors(headers, StatusCode::OK, json!({ "executions": db.list_executions(&uid, limit) }), vec![]);
        }
        if method != Method::POST {
            return send_json_cors(headers, StatusCode::METHOD_NOT_ALLOWED, json!({ "error": "Method not allowed" }), vec![]);
        }
        let limit = if sub == "sync-fills" { 8 * 1024 * 1024 } else { 256 * 1024 };
        let body = match parse_body_limit(&body_bytes, limit) {
            Ok(v) => v,
            Err(e) => return send_json_cors(headers, e.status, json!({ "error": e.message }), vec![]),
        };
        let scope = body.get("scope").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).unwrap_or(&q_scope);
        let res = match sub {
            "order" => place_server_order(db, &uid, scope, &body),
            "sync-fills" => sync_server_fills(db, &uid, scope, &body),
            "close-all" => close_all_server_positions(db, &uid, scope, &body),
            "close" => close_server_position(db, &uid, scope, &body),
            "cancel" => cancel_server_order(db, &uid, scope, body.get("id").and_then(|v| v.as_str()).unwrap_or("")),
            "modify" => modify_server_order(db, &uid, scope, &body),
            "bracket" => set_server_bracket(db, &uid, scope, &body),
            "reset" => match reset_server_account(db, &uid, scope, body.get("settings")) {
                Ok(val) => return send_json_cors(headers, StatusCode::OK, val, vec![]),
                Err(e) => Err(e),
            },
            _ => return send_json_cors(headers, StatusCode::NOT_FOUND, json!({ "error": "Not found" }), vec![]),
        };
        return match res {
            Ok((ok, out)) => send_json_cors(headers, if ok { StatusCode::OK } else { StatusCode::BAD_REQUEST }, out, vec![]),
            Err(e) => send_json_cors(headers, e.status, json!({ "error": e.message }), vec![]),
        };
    }

    if path == "/api/analytics" && method == Method::GET {
        let sid = query_param(query, "sessionId");
        return send_json_cors(headers, StatusCode::OK, build_portfolio_analytics(db, &uid, sid.as_deref()), vec![]);
    }

    send_json_cors(headers, StatusCode::NOT_FOUND, json!({ "error": "Not found" }), vec![])
}

pub fn query_param(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        if urlencoding::decode(k).ok().as_deref() == Some(key) {
            let val = v.replace('+', " ");
            return urlencoding::decode(&val).ok().map(|s| s.into_owned());
        }
    }
    None
}
