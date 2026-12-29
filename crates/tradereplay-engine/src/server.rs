use crate::ai::AiService;
use crate::auth::{constant_time_eq, RateLimiter};
use crate::backend::{cors_headers_for, handle_backend, is_allowed_origin, query_param};
use crate::calendar::CalendarService;
use crate::community::CommunityService;
use crate::cryptocap::CryptocapService;
use crate::db::TradeReplayDb;
use crate::exness::{exness_key, ExnessService};
use crate::heatmap::{heatmap_market_name, HeatmapService};
use crate::history::HistoryService;
use crate::history_sources::{alpaca_bars, alpaca_symbol, is_binance_provider, AlpacaKeys};
use crate::history_store::SeriesKey;
use crate::markets::MarketsService;
use crate::news::{is_news_region, NewsService};
use crate::oanda::{test_oanda_token, OandaService};
use crate::options::OptionsService;
use crate::screener::ScreenerService;
use crate::timeframes::{base_plan, parse_tf, yahoo_plan};
use crate::types::{now_ms, now_sec, ApiError, APP_NAME, DAY_SEC, VERSION};
use crate::yahoo::YahooService;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use axum::Router;
use rand::RngCore;
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::net::TcpListener;
use tokio::sync::{oneshot, RwLock};

const PAGE_CSP: &str = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: data:; font-src 'self' data:; connect-src 'self' https: http://localhost:* http://127.0.0.1:* http://[::1]:* ws://localhost:* ws://127.0.0.1:* wss://stream.binance.com:9443 wss://ws-feed.exchange.coinbase.com wss://stream.bybit.com wss://ws.okx.com:8443 wss://ws.twelvedata.com wss://streamer.finance.yahoo.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const SCRIPT_WORKER_CSP: &str = "default-src 'none'; script-src 'self'; connect-src 'none'";

#[derive(Clone, Default)]
struct Mt5State {
    connected: bool,
    updated_at: Option<i64>,
    account: Option<Value>,
    positions: Vec<Value>,
    deals: Vec<Value>,
    last_error: Option<String>,
    notice: Option<String>,
    connector_at: Option<i64>,
}

pub struct AppState {
    pub public_dir: Option<PathBuf>,
    pub db: Arc<TradeReplayDb>,
    pub limiter: Arc<RateLimiter>,
    pub ai: Arc<AiService>,
    pub history: Option<Arc<HistoryService>>,
    pub exness: Arc<ExnessService>,
    pub oanda: Arc<OandaService>,
    pub yahoo: Arc<YahooService>,
    pub markets: Arc<MarketsService>,
    pub heatmap: Arc<HeatmapService>,
    pub screener: Arc<ScreenerService>,
    pub options: Arc<OptionsService>,
    pub news: Arc<NewsService>,
    pub calendar: Arc<CalendarService>,
    pub cryptocap: Arc<CryptocapService>,
    pub community: Arc<CommunityService>,
    mt5_token: String,
    mt5_account_file: Option<PathBuf>,
    mt5_account: RwLock<Option<Value>>,
    mt5_state: RwLock<Mt5State>,
}

impl AppState {
    pub fn new(root_dir: Option<&Path>, public_dir: Option<&Path>, data_dir: Option<&Path>) -> Result<Arc<Self>, ApiError> {
        let http = reqwest::Client::builder()
            .cookie_store(true)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let db = Arc::new(TradeReplayDb::open(data_dir)?);
        let limiter = Arc::new(RateLimiter::default());
        let ai = Arc::new(AiService::from_env(root_dir));
        let exness = Arc::new(ExnessService::new(http.clone()));
        let oanda = Arc::new(OandaService::new(http.clone()));
        let history = data_dir.map(|d| HistoryService::open(d, http.clone(), exness.clone()));
        let yahoo = YahooService::new(http.clone());
        let markets = MarketsService::new(http.clone(), yahoo.clone());
        let heatmap = HeatmapService::new(http.clone(), yahoo.clone(), markets.clone());
        let screener = ScreenerService::new(http.clone(), yahoo.clone(), markets.clone());
        let options = OptionsService::new(http.clone(), yahoo.clone());
        let news = NewsService::new(http.clone(), yahoo.clone(), markets.clone(), screener.clone());
        let calendar = CalendarService::new(http.clone(), yahoo.clone(), markets.clone());
        let cryptocap = CryptocapService::new(data_dir, http.clone());
        let community = CommunityService::new(root_dir, http);

        let mut token_bytes = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut token_bytes);
        let mut mt5_token = hex::encode(token_bytes);
        let mut mt5_account_file = None;
        let mut mt5_account = None;
        if let Some(dir) = data_dir {
            let tok_path = dir.join("mt5-token.txt");
            if let Ok(saved) = std::fs::read_to_string(&tok_path) {
                let s = saved.trim();
                if s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()) {
                    mt5_token = s.to_ascii_lowercase();
                } else {
                    let _ = std::fs::write(&tok_path, &mt5_token);
                }
            } else {
                let _ = std::fs::create_dir_all(dir);
                let _ = std::fs::write(&tok_path, &mt5_token);
            }
            let acct_file = dir.join("mt5-account.json");
            if let Ok(raw) = std::fs::read_to_string(&acct_file) {
                if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                    if val.get("server").and_then(|v| v.as_str()).is_some() && val.get("login").is_some() {
                        mt5_account = Some(val);
                    }
                }
            }
            mt5_account_file = Some(acct_file);
        }

        Ok(Arc::new(Self {
            public_dir: public_dir.map(|p| p.to_path_buf()),
            db,
            limiter,
            ai,
            history,
            exness,
            oanda,
            yahoo,
            markets,
            heatmap,
            screener,
            options,
            news,
            calendar,
            cryptocap,
            community,
            mt5_token,
            mt5_account_file,
            mt5_account: RwLock::new(mt5_account),
            mt5_state: RwLock::new(Mt5State::default()),
        }))
    }
}

pub struct ServerHandle {
    pub port: u16,
    pub state: Arc<AppState>,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

impl ServerHandle {
    pub fn shutdown(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
    }
}

pub fn router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/", any(dispatch_request))
        .route("/{*rest}", any(dispatch_request))
        .with_state(state)
}

pub async fn start_server(
    host: &str,
    preferred_port: u16,
    root_dir: Option<&Path>,
    public_dir: Option<&Path>,
    data_dir: Option<&Path>,
) -> Result<ServerHandle, ApiError> {
    let state = AppState::new(root_dir, public_dir, data_dir)?;
    let app = router(state.clone());
    let addr_str = format!("{host}:{preferred_port}");
    let listener = match TcpListener::bind(&addr_str).await {
        Ok(l) => l,
        Err(_) if preferred_port != 0 => TcpListener::bind(format!("{host}:0"))
            .await
            .map_err(|e| ApiError::bad_gateway(format!("Bind failed: {e}")))?,
        Err(e) => return Err(ApiError::bad_gateway(format!("Bind failed: {e}"))),
    };
    let port = listener
        .local_addr()
        .map_err(|e| ApiError::bad_gateway(format!("Local addr error: {e}")))?
        .port();
    let (tx, rx) = oneshot::channel::<()>();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(async {
                let _ = rx.await;
            })
            .await;
    });
    Ok(ServerHandle { port, state, shutdown_tx: Some(tx) })
}

pub fn build_cors_json(req_headers: &HeaderMap, status: StatusCode, body: Value) -> Response {
    let mut resp = (status, axum::Json(body)).into_response();
    let hm = resp.headers_mut();
    hm.insert(HeaderName::from_static("cache-control"), HeaderValue::from_static("no-store"));
    hm.insert(HeaderName::from_static("access-control-allow-origin"), HeaderValue::from_static("*"));
    hm.insert(HeaderName::from_static("access-control-allow-private-network"), HeaderValue::from_static("true"));
    for (k, v) in cors_headers_for(req_headers) {
        hm.insert(k, v);
    }
    resp
}

fn build_private_json(req_headers: &HeaderMap, status: StatusCode, body: Value) -> Response {
    let mut resp = (status, axum::Json(body)).into_response();
    let hm = resp.headers_mut();
    hm.insert(HeaderName::from_static("cache-control"), HeaderValue::from_static("no-store"));
    for (k, v) in cors_headers_for(req_headers) {
        hm.insert(k, v);
    }
    resp
}

fn build_gz_response(status: StatusCode, gz: Vec<u8>, cache_ctrl: &'static str) -> Response {
    let mut resp = (status, gz).into_response();
    let hm = resp.headers_mut();
    hm.insert(HeaderName::from_static("content-type"), HeaderValue::from_static("application/json; charset=utf-8"));
    hm.insert(HeaderName::from_static("content-encoding"), HeaderValue::from_static("gzip"));
    hm.insert(HeaderName::from_static("cache-control"), HeaderValue::from_static(cache_ctrl));
    hm.insert(HeaderName::from_static("access-control-allow-origin"), HeaderValue::from_static("*"));
    hm.insert(HeaderName::from_static("access-control-allow-private-network"), HeaderValue::from_static("true"));
    resp
}

pub fn trusted_request(headers: &HeaderMap) -> bool {
    if headers.get("x-tradereplay").and_then(|v| v.to_str().ok()) != Some("1") {
        return false;
    }
    let host = headers.get("host").and_then(|v| v.to_str().ok()).unwrap_or("").to_ascii_lowercase();
    let hostname = host.rsplit_once(':').filter(|(_, p)| p.bytes().all(|b| b.is_ascii_digit())).map(|(h, _)| h).unwrap_or(&host);
    let is_ip_or_local = hostname == "localhost"
        || hostname.parse::<std::net::Ipv4Addr>().is_ok()
        || (hostname.starts_with('[') && hostname.ends_with(']'));
    if !is_ip_or_local {
        return false;
    }
    let Some(origin) = headers.get("origin").and_then(|v| v.to_str().ok()) else {
        return true;
    };
    let Ok(u) = url::Url::parse(origin) else { return false; };
    if u.scheme() == "tauri" || u.host_str().is_some_and(|h| h.eq_ignore_ascii_case("tauri.localhost")) {
        return true;
    }
    is_allowed_origin(origin, &host)
}

fn is_backend_path(p: &str) -> bool {
    p.starts_with("/api/auth/")
        || p.starts_with("/api/state/")
        || p == "/api/sessions"
        || p.starts_with("/api/sessions/")
        || p == "/api/strategies"
        || p.starts_with("/api/strategies/")
        || p == "/api/journal"
        || p.starts_with("/api/journal/")
        || p.starts_with("/api/trading/")
        || p == "/api/analytics"
        || p.starts_with("/api/analytics/")
        || p == "/api/ai"
        || p.starts_with("/api/ai/")
}

async fn dispatch_request(
    State(state): State<Arc<AppState>>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let path = uri.path();
    let query = uri.query().unwrap_or("");
    let history_post = method == Method::POST && path.starts_with("/api/history/");
    let tts_post = method == Method::POST && path == "/api/tts";
    let mt5_any = path.starts_with("/api/mt5/");
    let backend_route = is_backend_path(path);

    if method != Method::GET && method != Method::OPTIONS && !history_post && !tts_post && !mt5_any && !backend_route {
        return StatusCode::METHOD_NOT_ALLOWED.into_response();
    }
    if path.starts_with("/api/") {
        return handle_api(&state, method, path, query, &headers, body).await;
    }
    serve_static(&state, path).await
}

async fn handle_api(
    state: &Arc<AppState>,
    method: Method,
    path: &str,
    query: &str,
    headers: &HeaderMap,
    body: Bytes,
) -> Response {
    if is_backend_path(path) {
        return handle_backend(&state.db, &state.limiter, Some(&state.ai), method, path, query, headers, body).await;
    }
    if method == Method::OPTIONS {
        let mut resp = StatusCode::NO_CONTENT.into_response();
        let hm = resp.headers_mut();
        hm.insert(HeaderName::from_static("access-control-allow-origin"), HeaderValue::from_static("*"));
        hm.insert(HeaderName::from_static("access-control-allow-private-network"), HeaderValue::from_static("true"));
        hm.insert(HeaderName::from_static("access-control-allow-methods"), HeaderValue::from_static("GET, POST, OPTIONS"));
        hm.insert(HeaderName::from_static("access-control-allow-headers"), HeaderValue::from_static("Content-Type, X-TradeReplay, Authorization"));
        for (k, v) in cors_headers_for(headers) {
            hm.insert(k, v);
        }
        return resp;
    }
    if path == "/api/health" {
        let mut features = vec![
            "yahoo", "stream", "universe", "screener", "stock-screener",
            "news", "calendar", "cryptocap", "mt5-readonly", "backend", "auth", "sqlite",
        ];
        if state.history.is_some() {
            features.push("history");
        }
        return build_cors_json(headers, StatusCode::OK, json!({
            "app": APP_NAME,
            "version": VERSION,
            "engine": "rust",
            "features": features,
        }));
    }
    if path == "/api/tts/voices" && method == Method::GET {
        let proxy = std::env::var("TRADEREPLAY_TTS_URL")
            .ok()
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| s.starts_with("http://") || s.starts_with("https://"));
        let voices = json!([
            { "id": "eleanor", "name": "Eleanor", "gender": "Female", "description": "Somber historian · calm, articulate", "sampleUrl": "/tts-samples/eleanor.wav" },
            { "id": "edith", "name": "Edith", "gender": "Female", "description": "Soft, gentle storyteller", "sampleUrl": "/tts-samples/edith.wav" },
            { "id": "otis", "name": "Otis", "gender": "Male", "description": "Warm, deep rumbling baritone", "sampleUrl": "/tts-samples/otis.wav" },
            { "id": "frank", "name": "Frank", "gender": "Male", "description": "Grizzled, gravelly veteran", "sampleUrl": "/tts-samples/frank.wav" }
        ]);
        if let Some(base) = proxy {
            let client = reqwest::Client::new();
            if let Ok(r) = client.get(format!("{base}/api/tts/voices")).send().await {
                if r.status().is_success() {
                    if let Ok(v) = r.json::<Value>().await {
                        return build_cors_json(headers, StatusCode::OK, v);
                    }
                }
            }
        }
        return build_cors_json(headers, StatusCode::OK, json!({
            "available": false,
            "engine": "KittenML/kitten-tts-2-pico",
            "backend": "connect a Backframe web server URL in Voice settings",
            "sampleRate": 24000,
            "defaultVoice": "otis",
            "voices": voices,
        }));
    }
    if path == "/api/tts" && method == Method::POST {
        let proxy = std::env::var("TRADEREPLAY_TTS_URL")
            .ok()
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| s.starts_with("http://") || s.starts_with("https://"));
        if let Some(base) = proxy {
            let client = reqwest::Client::new();
            match client
                .post(format!("{base}/api/tts"))
                .header("content-type", "application/json")
                .body(body.to_vec())
                .send()
                .await
            {
                Ok(r) if r.status().is_success() => {
                    if let Ok(wav) = r.bytes().await {
                        let mut resp = Response::new(axum::body::Body::from(wav));
                        *resp.status_mut() = StatusCode::OK;
                        let hm = resp.headers_mut();
                        hm.insert(HeaderName::from_static("content-type"), HeaderValue::from_static("audio/wav"));
                        hm.insert(HeaderName::from_static("cache-control"), HeaderValue::from_static("no-store"));
                        hm.insert(HeaderName::from_static("access-control-allow-origin"), HeaderValue::from_static("*"));
                        return resp;
                    }
                }
                _ => {}
            }
        }
        return build_cors_json(headers, StatusCode::SERVICE_UNAVAILABLE, json!({
            "error": "Local ONNX TTS runtime is not bundled in the app engine. Set a Voice Server URL in Atlas → Voice or use Browser Voice."
        }));
    }
    if path == "/api/mt5/status" {
        if !trusted_request(headers) {
            return build_private_json(headers, StatusCode::FORBIDDEN, json!({ "error": "Forbidden" }));
        }
        let st = state.mt5_state.read().await.clone();
        let acct = state.mt5_account.read().await.clone();
        let host = headers.get("host").and_then(|v| v.to_str().ok()).unwrap_or("127.0.0.1:5173");
        return build_private_json(headers, StatusCode::OK, json!({
            "connected": st.connected,
            "updatedAt": st.updated_at,
            "account": st.account,
            "positions": st.positions,
            "deals": st.deals,
            "lastError": st.last_error,
            "notice": st.notice,
            "connectorAt": st.connector_at,
            "hasAccount": acct.is_some(),
            "accountUpdatedAt": acct.as_ref().and_then(|a| a.get("updatedAt")).cloned().unwrap_or(Value::Null),
            "token": state.mt5_token,
            "pushUrl": format!("http://{host}/api/mt5/push"),
        }));
    }
    if path == "/api/mt5/account" {
        if !trusted_request(headers) {
            return build_private_json(headers, StatusCode::FORBIDDEN, json!({ "error": "Forbidden" }));
        }
        if method == Method::GET {
            let guard = state.mt5_account.read().await;
            let Some(ref acct) = *guard else {
                return build_private_json(headers, StatusCode::OK, json!({ "account": null }));
            };
            let auth = headers.get("authorization").and_then(|v| v.to_str().ok()).unwrap_or("").trim_start_matches("Bearer ").trim();
            if constant_time_eq(auth.as_bytes(), state.mt5_token.as_bytes()) {
                return build_private_json(headers, StatusCode::OK, json!({ "account": acct }));
            }
            let mut rest = acct.as_object().cloned().unwrap_or_default();
            rest.remove("password");
            rest.remove("passwordAt");
            return build_private_json(headers, StatusCode::OK, json!({ "account": Value::Object(rest) }));
        }
        if method == Method::DELETE {
            *state.mt5_account.write().await = None;
            if let Some(ref f) = state.mt5_account_file {
                let _ = tokio::fs::remove_file(f).await;
            }
            *state.mt5_state.write().await = Mt5State::default();
            return build_private_json(headers, StatusCode::OK, json!({ "ok": true }));
        }
        if method == Method::POST {
            let Ok(b) = serde_json::from_slice::<Value>(&body) else {
                return build_private_json(headers, StatusCode::BAD_REQUEST, json!({ "error": "Bad JSON" }));
            };
            let platform = b.get("platform").and_then(|v| v.as_str()).filter(|&p| p == "MT4" || p == "MT5");
            let server = b.get("server").and_then(|v| v.as_str()).unwrap_or("").trim();
            let login = b.get("login").map(|v| match v {
                Value::String(s) => s.trim().to_string(),
                Value::Number(n) => n.to_string(),
                _ => String::new(),
            }).unwrap_or_default();
            let pw = b.get("password").and_then(|v| v.as_str()).unwrap_or("");
            if platform.is_none() || server.is_empty() || server.len() > 128 || login.is_empty() || login.len() > 40 || !login.bytes().all(|c| c.is_ascii_digit()) || pw.is_empty() || pw.len() > 128 {
                return build_private_json(headers, StatusCode::BAD_REQUEST, json!({ "error": "Invalid account" }));
            }
            let acct = json!({
                "platform": platform.unwrap(),
                "server": server,
                "login": login,
                "password": pw,
                "passwordAt": now_ms(),
                "startDate": b.get("startDate").and_then(|v| v.as_str()),
                "updatedAt": now_ms(),
            });
            if let Some(ref f) = state.mt5_account_file {
                let _ = tokio::fs::write(f, serde_json::to_vec(&acct).unwrap_or_default()).await;
            }
            *state.mt5_account.write().await = Some(acct);
            *state.mt5_state.write().await = Mt5State::default();
            return build_private_json(headers, StatusCode::OK, json!({ "ok": true }));
        }
    }
    if path == "/api/mt5/push" && method == Method::POST {
        let auth = headers.get("authorization").and_then(|v| v.to_str().ok()).unwrap_or("");
        let token_part = auth.strip_prefix("Bearer ").or_else(|| auth.strip_prefix("bearer ")).unwrap_or(auth).trim();
        if !constant_time_eq(token_part.as_bytes(), state.mt5_token.as_bytes()) {
            return build_cors_json(headers, StatusCode::UNAUTHORIZED, json!({ "error": "Unauthorized" }));
        }
        let Ok(b) = serde_json::from_slice::<Value>(&body) else {
            return build_cors_json(headers, StatusCode::BAD_REQUEST, json!({ "error": "Bad JSON" }));
        };
        let mut st = state.mt5_state.write().await;
        if let Some(err) = b.get("error").and_then(|v| v.as_str()).filter(|_| b.get("account").is_none()) {
            st.connected = false;
            st.updated_at = None;
            st.last_error = Some(err.chars().take(300).collect());
            st.notice = None;
            st.connector_at = Some(now_ms());
            return build_cors_json(headers, StatusCode::OK, json!({ "ok": true, "reported": true }));
        }
        if let Some(notice) = b.get("notice").and_then(|v| v.as_str()).filter(|_| b.get("account").is_none()) {
            st.last_error = None;
            st.notice = Some(notice.chars().take(200).collect());
            st.connector_at = Some(now_ms());
            return build_cors_json(headers, StatusCode::OK, json!({ "ok": true, "reported": true }));
        }
        let (Some(acct), Some(pos), Some(deals)) = (
            b.get("account").cloned(),
            b.get("positions").and_then(|v| v.as_array()).cloned(),
            b.get("deals").and_then(|v| v.as_array()).cloned(),
        ) else {
            return build_cors_json(headers, StatusCode::BAD_REQUEST, json!({ "error": "Invalid MT5 snapshot" }));
        };
        st.connected = true;
        st.updated_at = Some(now_ms());
        st.account = Some(acct);
        st.positions = pos;
        st.deals = deals;
        st.last_error = None;
        st.notice = None;
        st.connector_at = Some(now_ms());
        return build_cors_json(headers, StatusCode::OK, json!({ "ok": true, "updatedAt": st.updated_at }));
    }

    if path.starts_with("/api/history/") {
        if !trusted_request(headers) {
            return build_private_json(headers, StatusCode::FORBIDDEN, json!({ "error": "Forbidden" }));
        }
        let Some(ref h) = state.history else {
            return build_private_json(headers, StatusCode::NOT_FOUND, json!({ "error": "Downloaded history is off on this server" }));
        };
        let route = &path["/api/history/".len()..];
        if method == Method::POST {
            let Ok(b) = serde_json::from_slice::<Value>(&body) else {
                return build_private_json(headers, StatusCode::BAD_REQUEST, json!({ "error": "Bad JSON" }));
            };
            if route == "settings" {
                let mut patch = b.clone();
                if let Some(alp) = b.get("alpaca").filter(|v| v.is_object()) {
                    let kid = alp.get("keyId").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
                    let sec = alp.get("secret").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
                    let http = reqwest::Client::new();
                    let now = now_sec();
                    match alpaca_bars(&http, "AAPL", now - 7 * DAY_SEC, now, &AlpacaKeys { key_id: kid, secret: sec }).await {
                        Ok(bars) if !bars.is_empty() => {}
                        Ok(_) => {
                            let mut st = h.status().await;
                            st.as_object_mut().unwrap().insert("alpacaError".into(), json!("empty"));
                            return build_private_json(headers, StatusCode::OK, st);
                        }
                        Err(e) => {
                            let mut st = h.status().await;
                            let err = if e.code.as_deref() == Some("alpaca-auth") { "auth".to_string() } else { e.message };
                            st.as_object_mut().unwrap().insert("alpacaError".into(), json!(err));
                            return build_private_json(headers, StatusCode::OK, st);
                        }
                    }
                }
                if let Some(oa) = b.get("oanda") {
                    state.oanda.clear_caches().await;
                    if oa.is_object() {
                        let tok = oa.get("token").and_then(|v| v.as_str()).unwrap_or("");
                        let env = oa.get("env").and_then(|v| v.as_str()).unwrap_or("auto");
                        let http = reqwest::Client::new();
                        match test_oanda_token(&http, tok, env).await {
                            Ok((verified_env, acct_id)) => {
                                patch.as_object_mut().unwrap().insert("oanda".into(), json!({
                                    "token": tok.trim(),
                                    "env": verified_env,
                                    "accountId": acct_id,
                                }));
                            }
                            Err(err) => {
                                let mut st = h.status().await;
                                st.as_object_mut().unwrap().insert("oandaError".into(), json!(err));
                                return build_private_json(headers, StatusCode::OK, st);
                            }
                        }
                    }
                }
                return match h.update_settings(&patch).await {
                    Ok(st) => build_private_json(headers, StatusCode::OK, st),
                    Err(e) => build_private_json(headers, e.status, json!({ "error": e.message })),
                };
            }
            if route == "prefetch" {
                let sym = b.get("symbol").and_then(|v| v.as_str()).unwrap_or("");
                let tf = b.get("tf").and_then(|v| v.as_str()).unwrap_or("1D");
                let pp = b.get("prepost").and_then(|v| v.as_bool()).unwrap_or(false);
                if let Some(key) = resolve_download_key(state, sym, tf).await {
                    h.prefetch(key).await;
                }
                if let Some(("YAHOO", ticker)) = sym.split_once(':') {
                    if let Some(parsed) = parse_tf(tf) {
                        if !parsed.daily && yahoo_plan(&parsed).is_some_and(|p| p.interval == "1m") && h.get_settings().await.auto {
                            let y = state.yahoo.clone();
                            let hc = h.clone();
                            let tk = ticker.to_string();
                            tokio::spawn(async move { y.backfill_1m(&hc, &tk, pp).await });
                        }
                    }
                }
                return build_private_json(headers, StatusCode::OK, json!({ "ok": true }));
            }
            if route == "download" {
                let sym = b.get("symbol").and_then(|v| v.as_str()).unwrap_or("");
                let tf = b.get("tf").and_then(|v| v.as_str()).unwrap_or("1D");
                let Some(key) = resolve_download_key(state, sym, tf).await else {
                    return build_private_json(headers, StatusCode::BAD_REQUEST, json!({ "error": "This chart has no history to download" }));
                };
                let from = b.get("from").and_then(|v| v.as_i64());
                let to = b.get("to").and_then(|v| v.as_i64());
                let job = h.download(key, from, to, false).await;
                return build_private_json(headers, StatusCode::OK, json!({ "id": job.id }));
            }
            if route == "cancel" {
                let id = b.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
                return build_private_json(headers, StatusCode::OK, json!({ "ok": h.cancel(id).await }));
            }
            if route == "delete" {
                let sym = b.get("symbol").and_then(|v| v.as_str()).filter(|s| !s.is_empty());
                return build_private_json(headers, StatusCode::OK, h.remove(sym).await);
            }
            return build_private_json(headers, StatusCode::NOT_FOUND, json!({ "error": "Not found" }));
        }

        if route == "status" {
            return build_private_json(headers, StatusCode::OK, h.status().await);
        }
        let forward = query_param(query, "forward").as_deref() == Some("1");
        let before = query_param(query, "before").and_then(|s| s.parse::<i64>().ok())
            .or_else(|| if forward { Some(now_sec() + DAY_SEC) } else { None });
        let Some(before_val) = before else {
            return build_private_json(headers, StatusCode::BAD_REQUEST, json!({ "error": "before required" }));
        };
        let from = query_param(query, "from").and_then(|s| s.parse::<i64>().ok());
        if forward && from.is_none() {
            return build_private_json(headers, StatusCode::BAD_REQUEST, json!({ "error": "from required" }));
        }
        let count = query_param(query, "count").and_then(|s| s.parse::<usize>().ok()).unwrap_or(1500).clamp(1, 50_000);
        let sym = query_param(query, "symbol").unwrap_or_default();
        let tf = query_param(query, "tf").unwrap_or_else(|| "1D".into());
        if route == "bars" {
            let Some(key) = crypto_key(&sym, &tf) else {
                return build_private_json(headers, StatusCode::BAD_REQUEST, json!({ "error": "No downloaded history for this chart" }));
            };
            let r = if forward {
                h.window(&key, from.unwrap(), count, false).await
            } else {
                h.older(&key, before_val, count, from, false).await
            };
            let arr: Vec<[f64; 6]> = r.bars.iter().map(|b| [b.time as f64, b.open, b.high, b.low, b.close, b.volume]).collect();
            let mut out = json!({ "bars": arr, "done": r.done, "more": r.more, "ask": r.ask });
            if let Some(err) = r.error {
                out.as_object_mut().unwrap().insert("error".into(), json!(err));
                out.as_object_mut().unwrap().insert("errorCode".into(), json!(r.error_code));
            }
            return build_private_json(headers, StatusCode::OK, out);
        }
        if route == "older" {
            let Some(("YAHOO", ticker)) = sym.split_once(':') else {
                return build_private_json(headers, StatusCode::BAD_REQUEST, json!({ "error": "symbol required" }));
            };
            let pp = query_param(query, "prepost").as_deref() == Some("1");
            return build_private_json(
                headers,
                StatusCode::OK,
                state.yahoo.older(h, ticker, &tf, pp, before_val, count, from, forward).await,
            );
        }
        return build_private_json(headers, StatusCode::NOT_FOUND, json!({ "error": "Not found" }));
    }

    if path.starts_with("/api/oanda/") {
        let route = &path["/api/oanda/".len()..];
        let creds = match state.history {
            Some(ref h) => h.get_settings().await.oanda,
            None => None,
        };
        if route == "instruments" {
            return build_cors_json(headers, StatusCode::OK, state.oanda.instruments(creds.as_ref()).await);
        }
        if route == "stream" {
            if !trusted_request_relaxed_host(headers) {
                return build_private_json(headers, StatusCode::FORBIDDEN, json!({ "error": "Forbidden" }));
            }
            let Some(c) = creds else {
                return build_private_json(headers, StatusCode::UNAUTHORIZED, json!({ "error": "No OANDA API token configured", "code": "NEEDS_KEY" }));
            };
            let syms: Vec<String> = query_param(query, "symbols").unwrap_or_default().split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
            return match state.oanda.stream_sse(c, syms).await {
                Ok(sse) => {
                    let mut resp = sse.into_response();
                    for (k, v) in cors_headers_for(headers) { resp.headers_mut().insert(k, v); }
                    resp
                }
                Err(e) => build_private_json(headers, e.status, json!({ "error": e.message, "code": e.code })),
            };
        }
        if !trusted_request(headers) {
            return build_private_json(headers, StatusCode::FORBIDDEN, json!({ "error": "Forbidden" }));
        }
        let Some(c) = creds else {
            return build_private_json(headers, StatusCode::UNAUTHORIZED, json!({ "error": "OANDA charts need a free OANDA Practice (or Live) API token.", "code": "NEEDS_KEY" }));
        };
        let res = match route {
            "books" => {
                let sym = query_param(query, "symbol").unwrap_or_default();
                state.oanda.books(&c, &sym).await
            }
            "chart" => {
                let sym = query_param(query, "symbol").unwrap_or_default();
                let tf = query_param(query, "tf").unwrap_or_else(|| "1h".into());
                let live = query_param(query, "live").as_deref() == Some("1");
                state.oanda.chart(state.history.as_ref(), &c, &sym, &tf, live).await
            }
            "older" => {
                let sym = query_param(query, "symbol").unwrap_or_default();
                let tf = query_param(query, "tf").unwrap_or_else(|| "1h".into());
                let forward = query_param(query, "forward").as_deref() == Some("1");
                let from = query_param(query, "from").and_then(|s| s.parse().ok());
                let before = query_param(query, "before").and_then(|s| s.parse().ok());
                let count = query_param(query, "count").and_then(|s| s.parse().ok()).unwrap_or(1500);
                state.oanda.older(state.history.as_ref(), &c, &sym, &tf, forward, from, before, count).await
            }
            "quotes" => {
                let syms: Vec<String> = query_param(query, "symbols").unwrap_or_default().split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
                state.oanda.quotes(&c, &syms).await
            }
            _ => Err(ApiError::not_found("Not found")),
        };
        return match res {
            Ok(v) => build_private_json(headers, StatusCode::OK, v),
            Err(e) => build_private_json(headers, e.status, json!({ "error": e.message, "code": e.code })),
        };
    }

    if path.starts_with("/api/exness/") {
        let route = &path["/api/exness/".len()..];
        if route == "instruments" {
            return build_cors_json(headers, StatusCode::OK, state.exness.instruments());
        }
        let Some(ref h) = state.history else {
            return build_cors_json(headers, StatusCode::NOT_FOUND, json!({ "error": "Downloaded history is disabled on this server" }));
        };
        match route {
            "chart" => {
                let sym = query_param(query, "symbol").unwrap_or_default();
                let tf = query_param(query, "tf").unwrap_or_else(|| "15m".into());
                return match state.exness.chart(h, &sym, &tf).await {
                    Ok(v) => build_cors_json(headers, StatusCode::OK, v),
                    Err(e) => build_cors_json(headers, e.status, json!({ "error": e.message })),
                };
            }
            "older" => {
                let sym = query_param(query, "symbol").unwrap_or_default();
                let tf = query_param(query, "tf").unwrap_or_else(|| "15m".into());
                let forward = query_param(query, "forward").as_deref() == Some("1");
                let from = query_param(query, "from").and_then(|s| s.parse().ok());
                let before = query_param(query, "before").and_then(|s| s.parse().ok());
                let count = query_param(query, "count").and_then(|s| s.parse().ok()).unwrap_or(1500);
                return match state.exness.older(h, &sym, &tf, forward, from, before, count).await {
                    Ok(v) => build_cors_json(headers, StatusCode::OK, v),
                    Err(e) => build_cors_json(headers, e.status, json!({ "error": e.message })),
                };
            }
            "quotes" => {
                let syms: Vec<String> = query_param(query, "symbols").unwrap_or_default().split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
                return build_cors_json(headers, StatusCode::OK, state.exness.quotes(h, &syms).await);
            }
            _ => return build_cors_json(headers, StatusCode::NOT_FOUND, json!({ "error": "Not found" })),
        }
    }

    if path == "/api/yahoo/stream" {
        let syms: Vec<String> = query_param(query, "symbols").unwrap_or_default().split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
        let sse = state.yahoo.stream_sse(syms).await;
        let mut resp = sse.into_response();
        resp.headers_mut().insert(HeaderName::from_static("access-control-allow-origin"), HeaderValue::from_static("*"));
        resp.headers_mut().insert(HeaderName::from_static("access-control-allow-private-network"), HeaderValue::from_static("true"));
        return resp;
    }

    if path == "/api/universe/us-stocks" || path == "/api/universe/us-etfs" {
        let id = &path["/api/universe/".len()..];
        return match state.markets.load_universe(id).await {
            Ok(u) => build_gz_response(StatusCode::OK, u.gz_body.clone(), "public, max-age=300"),
            Err(e) => build_cors_json(headers, e.status, json!({ "error": e.message })),
        };
    }

    if path == "/api/yahoo/chart" {
        let Some(sym) = query_param(query, "symbol").filter(|s| !s.is_empty()) else {
            return build_cors_json(headers, StatusCode::BAD_REQUEST, json!({ "error": "symbol required" }));
        };
        let tf = query_param(query, "tf").unwrap_or_else(|| "1D".into());
        let live = query_param(query, "live").as_deref() == Some("1");
        let pp = query_param(query, "prepost").as_deref() == Some("1");
        return match state.yahoo.chart(state.history.as_ref(), &sym, &tf, live, pp).await {
            Ok(v) => build_cors_json(headers, StatusCode::OK, v),
            Err(e) => build_cors_json(headers, e.status, json!({ "error": e.message })),
        };
    }

    if path == "/api/yahoo/quotes" {
        let syms: Vec<String> = query_param(query, "symbols").unwrap_or_default().split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).take(200).collect();
        return build_cors_json(headers, StatusCode::OK, state.yahoo.quotes(&syms).await);
    }

    if path == "/api/yahoo/screener" {
        let id = query_param(query, "id").unwrap_or_else(|| "most_actives".into());
        return match state.yahoo.screener_preset(&id).await {
            Ok(v) => build_cors_json(headers, StatusCode::OK, v),
            Err(e) => build_cors_json(headers, e.status, json!({ "error": e.message })),
        };
    }

    if path == "/api/yahoo/search" {
        let q = query_param(query, "q").unwrap_or_default();
        if q.trim().is_empty() {
            return build_cors_json(headers, StatusCode::OK, json!([]));
        }
        return match state.yahoo.search(q.trim()).await {
            Ok(v) => build_cors_json(headers, StatusCode::OK, v),
            Err(e) => build_cors_json(headers, e.status, json!({ "error": e.message })),
        };
    }

    if path == "/api/screener" {
        let mkt = query_param(query, "market").unwrap_or_else(|| "us".into());
        if mkt != "us" && (heatmap_market_name(&mkt).is_none() || mkt == "crypto") {
            return build_cors_json(headers, StatusCode::BAD_REQUEST, json!({ "error": "Unknown market" }));
        }
        return match state.screener.screener(&state.heatmap, &mkt).await {
            Ok(gz) => build_gz_response(StatusCode::OK, gz, "no-store"),
            Err(e) => build_cors_json(headers, e.status, json!({ "error": e.message })),
        };
    }

    if path == "/api/heatmap" {
        let mkt = query_param(query, "market").unwrap_or_default();
        return match state.heatmap.heatmap(&mkt).await {
            Ok(gz) => build_gz_response(StatusCode::OK, gz, "no-store"),
            Err(e) => build_cors_json(headers, e.status, json!({ "error": e.message })),
        };
    }

    if path == "/api/options" {
        let sym = query_param(query, "symbol");
        let exp = query_param(query, "expiry");
        return match state.options.options_body(sym.as_deref(), exp.as_deref()).await {
            Ok(gz) => build_gz_response(StatusCode::OK, gz, "no-store"),
            Err(e) => build_cors_json(headers, e.status, json!({ "error": e.message })),
        };
    }

    if path == "/api/news" {
        let sym = query_param(query, "symbol").unwrap_or_default().trim().to_ascii_uppercase();
        if !sym.is_empty() && (sym.len() > 12 || !sym.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'^' | b'='))) {
            return build_cors_json(headers, StatusCode::BAD_REQUEST, json!({ "error": "bad symbol" }));
        }
        let region = query_param(query, "region").unwrap_or_else(|| "us".into());
        if !is_news_region(&region) {
            return build_cors_json(headers, StatusCode::BAD_REQUEST, json!({ "error": "bad region" }));
        }
        return match state.news.news(&sym, &region).await {
            Ok(v) => build_cors_json(headers, StatusCode::OK, v),
            Err(e) => build_cors_json(headers, e.status, json!({ "error": e.message })),
        };
    }

    if path == "/api/calendar" {
        return match state.calendar.calendar().await {
            Ok(v) => build_cors_json(headers, StatusCode::OK, v),
            Err(e) => build_cors_json(headers, e.status, json!({ "error": e.message })),
        };
    }

    if path == "/api/cryptocap" {
        let id = query_param(query, "id").unwrap_or_default().to_ascii_uppercase();
        return match state.cryptocap.series(&id).await {
            Ok(bars) => build_cors_json(headers, StatusCode::OK, json!({ "id": id, "bars": bars })),
            Err(e) => build_cors_json(headers, e.status, json!({ "error": e.message })),
        };
    }

    if let Some(rel) = path.strip_prefix("/api/community/") {
        return match state.community.get_file(rel).await {
            Ok(body_str) => {
                let ctype = if rel.ends_with(".json") { "application/json; charset=utf-8" } else { "text/plain; charset=utf-8" };
                let mut resp = (StatusCode::OK, body_str).into_response();
                let hm = resp.headers_mut();
                hm.insert(HeaderName::from_static("content-type"), HeaderValue::from_static(ctype));
                hm.insert(HeaderName::from_static("x-content-type-options"), HeaderValue::from_static("nosniff"));
                hm.insert(HeaderName::from_static("cache-control"), HeaderValue::from_static("no-store"));
                hm.insert(HeaderName::from_static("access-control-allow-origin"), HeaderValue::from_static("*"));
                hm.insert(HeaderName::from_static("access-control-allow-private-network"), HeaderValue::from_static("true"));
                resp
            }
            Err(e) => build_cors_json(headers, e.status, json!({ "error": e.message })),
        };
    }

    build_cors_json(headers, StatusCode::NOT_FOUND, json!({ "error": "Not found" }))
}

fn trusted_request_relaxed_host(headers: &HeaderMap) -> bool {
    let host = headers.get("host").and_then(|v| v.to_str().ok()).unwrap_or("").to_ascii_lowercase();
    let hostname = host.rsplit_once(':').filter(|(_, p)| p.bytes().all(|b| b.is_ascii_digit())).map(|(h, _)| h).unwrap_or(&host);
    let ok_host = hostname == "localhost"
        || hostname.parse::<std::net::Ipv4Addr>().is_ok()
        || (hostname.starts_with('[') && hostname.ends_with(']'));
    if !ok_host {
        return false;
    }
    let Some(origin) = headers.get("origin").and_then(|v| v.to_str().ok()) else {
        return true;
    };
    is_allowed_origin(origin, &host)
}

fn crypto_key(symbol: &str, tf_str: &str) -> Option<SeriesKey> {
    let (src, ticker) = symbol.split_once(':')?;
    let prov = src.to_ascii_lowercase();
    let tf = parse_tf(tf_str)?;
    if !is_binance_provider(&prov) || tf.daily || !(2..=30).contains(&ticker.len()) || !ticker.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit()) {
        return None;
    }
    let plan = base_plan(&tf, "binance")?;
    if plan.base.sec < 3600 {
        Some(SeriesKey { provider: prov, symbol: ticker.to_string(), interval: plan.native })
    } else {
        None
    }
}

async fn resolve_download_key(state: &Arc<AppState>, symbol: &str, tf: &str) -> Option<SeriesKey> {
    if let Some(c) = crypto_key(symbol, tf) {
        return Some(c);
    }
    if let Some(e) = exness_key(symbol, tf) {
        return Some(e);
    }
    let oa_creds = state.history.as_ref()?.get_settings().await.oanda;
    if let Some(o) = OandaService::oanda_key(symbol, tf, oa_creds.as_ref()) {
        return Some(o);
    }
    let (src, ticker) = symbol.split_once(':')?;
    if src != "YAHOO" {
        return None;
    }
    let has_alpaca = state.history.as_ref()?.get_settings().await.alpaca.is_some();
    if !has_alpaca {
        return None;
    }
    let asym = alpaca_symbol(ticker)?;
    let (sym_type, cur) = state.yahoo.get_info_fields(ticker).await?;
    if cur == "USD" && (sym_type.contains("EQUITY") || sym_type.contains("ETF")) {
        Some(SeriesKey { provider: "alpaca".into(), symbol: asym, interval: "1m".into() })
    } else {
        None
    }
}

async fn serve_static(state: &Arc<AppState>, req_path: &str) -> Response {
    let Some(ref public_dir) = state.public_dir else {
        return (StatusCode::NOT_FOUND, "Static UI not configured").into_response();
    };
    let rel = if req_path == "/" { "/index.html" } else { req_path };
    let decoded = urlencoding::decode(rel).map(|s| s.into_owned()).unwrap_or_default();
    let trimmed = decoded.trim_start_matches('/');
    if trimmed.contains("..") {
        return StatusCode::FORBIDDEN.into_response();
    }
    let candidate = public_dir.join(trimmed);
    let Ok(canon_base) = std::fs::canonicalize(public_dir) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Ok(canon_file) = std::fs::canonicalize(&candidate) else {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    };
    if !canon_file.starts_with(&canon_base) || !canon_file.is_file() {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    }
    let Ok(bytes) = tokio::fs::read(&canon_file).await else {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    };
    let ext = canon_file.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    let mime = match ext.as_str() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "png" => "image/png",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "wasm" => "application/wasm",
        "wav" => "audio/wav",
        _ => "application/octet-stream",
    };
    let mut resp = (StatusCode::OK, bytes).into_response();
    let hm = resp.headers_mut();
    hm.insert(HeaderName::from_static("content-type"), HeaderValue::from_static(mime));
    hm.insert(HeaderName::from_static("cache-control"), HeaderValue::from_static("no-cache"));
    if canon_file.file_name().and_then(|s| s.to_str()) == Some("script-worker.js") {
        hm.insert(HeaderName::from_static("content-security-policy"), HeaderValue::from_static(SCRIPT_WORKER_CSP));
    } else if ext == "html" {
        hm.insert(HeaderName::from_static("content-security-policy"), HeaderValue::from_static(PAGE_CSP));
    }
    let _: Option<SocketAddr> = None;
    resp
}
