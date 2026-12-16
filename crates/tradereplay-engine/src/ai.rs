use crate::types::{now_ms, ApiError};
use axum::http::StatusCode;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

const DEFAULT_AI_URL: &str = "https://openrouter.ai/api";
const DEFAULT_AI_MODEL: &str = "openrouter/free";
const DEFAULT_TIMEOUT_MS: u64 = 120_000;
const MAX_MESSAGE_CHARS: usize = 3000;
const MAX_CONTEXT_CHARS: usize = 14000;
const MAX_MESSAGES: usize = 12;

const FALLBACK_AGENT_PROMPT: &str = "\
You are TradeReplay Pro's Trading Improvement Coach.
You analyze the trader's verified statistics from Trader Statistics and answer concisely.
Format answers strictly with:
- **What is working:**
- **What needs attention:**
- **What to fix first:**
Only cite numbers, symbols, and sessions that appear in the provided statistics.";

fn clean_text(v: &str, max_len: usize) -> String {
    let stripped: String = v
        .chars()
        .filter(|&c| c == '\n' || c == '\r' || c == '\t' || (!c.is_control()))
        .collect();
    stripped.trim().chars().take(max_len).collect()
}

fn fmt_num(v: Option<f64>, digits: usize) -> String {
    match v.filter(|x| x.is_finite()) {
        Some(n) => format!("{n:.digits$}"),
        None => "—".to_string(),
    }
}

fn fmt_signed_money(v: Option<f64>) -> String {
    let Some(n) = v.filter(|x| x.is_finite()) else {
        return "—".to_string();
    };
    let sign = if n < 0.0 {
        "-"
    } else if n > 0.0 {
        "+"
    } else {
        ""
    };
    format!("{sign}${:.2}", n.abs())
}

fn fmt_abs_money(v: Option<f64>) -> String {
    match v.filter(|x| x.is_finite()) {
        Some(n) => format!("${:.2}", n.abs()),
        None => "—".to_string(),
    }
}

fn fmt_bucket(b: &Value) -> String {
    let label = b.get("label").and_then(|v| v.as_str()).unwrap_or("—");
    let trades = b.get("trades").and_then(|v| v.as_u64()).unwrap_or(0);
    let wr = b
        .get("winRatePct")
        .and_then(|v| v.as_f64())
        .map(|w| format!("{w:.1}% WR"))
        .unwrap_or_else(|| "WR n/a".to_string());
    let pnl = fmt_signed_money(b.get("pnl").and_then(|v| v.as_f64()));
    format!("{label} ({trades} trades, {wr}, {pnl})")
}

pub fn derive_observations(ctx: Option<&Value>) -> Vec<String> {
    let Some(c) = ctx.and_then(|v| v.as_object()) else {
        return Vec::new();
    };
    let s = c.get("summary").and_then(|v| v.as_object());
    let total = s
        .and_then(|o| o.get("totalTrades"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let losses = s
        .and_then(|o| o.get("losses"))
        .and_then(|v| v.as_u64())
        .unwrap_or_else(|| {
            if s.and_then(|o| o.get("avgLoss"))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0)
                > 0.0
            {
                1
            } else {
                0
            }
        });
    let mut notes = Vec::new();
    if total == 0 {
        notes.push("Zero closed trades recorded in this scope.".to_string());
        return notes;
    }
    if total < 10 {
        notes.push(format!(
            "Small sample size ({total} trades < 10) limits statistical confidence."
        ));
    }
    if losses == 0 {
        notes.push(
            "Zero losing trades recorded in this scope yet; loss/drawdown edge is untested."
                .to_string(),
        );
    }
    let avg_loss = s
        .and_then(|o| o.get("avgLoss"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let avg_win = s
        .and_then(|o| o.get("avgWin"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    if losses > 0 && avg_loss > avg_win {
        notes.push(format!(
            "Average loss (${avg_loss:.2}) is larger than average win (${avg_win:.2})."
        ));
    }
    if s.and_then(|o| o.get("avgR"))
        .and_then(|v| v.as_f64())
        .is_none()
    {
        notes.push("Initial stop-loss / risk per trade is missing on these trades, so R-multiples cannot be verified.".to_string());
    }
    if let Some(ws) = c.get("worstSession") {
        if ws.get("pnl").and_then(|v| v.as_f64()).unwrap_or(0.0) < 0.0 {
            let lbl = ws.get("label").and_then(|v| v.as_str()).unwrap_or("—");
            let pnl = ws.get("pnl").and_then(|v| v.as_f64());
            notes.push(format!(
                "Worst session {lbl} is net negative ({}).",
                fmt_signed_money(pnl)
            ));
        }
    }
    if let Some(ws) = c.get("worstSymbol") {
        if ws.get("pnl").and_then(|v| v.as_f64()).unwrap_or(0.0) < 0.0 {
            let lbl = ws.get("label").and_then(|v| v.as_str()).unwrap_or("—");
            let pnl = ws.get("pnl").and_then(|v| v.as_f64());
            notes.push(format!(
                "Weakest symbol {lbl} is net negative ({}).",
                fmt_signed_money(pnl)
            ));
        }
    }
    notes
}

fn format_snapshot(ctx: Option<&Value>) -> Result<String, ApiError> {
    let Some(c) = ctx.filter(|v| v.is_object()) else {
        return Ok(String::new());
    };
    let raw = serde_json::to_string(c).unwrap_or_else(|_| "{}".into());
    if raw.len() > MAX_CONTEXT_CHARS {
        return Err(ApiError::with_code(
            StatusCode::PAYLOAD_TOO_LARGE,
            "context_too_large",
            "Analytics context is too large.",
        ));
    }
    let s = c.get("summary").and_then(|v| v.as_object());
    let total = s
        .and_then(|o| o.get("totalTrades"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let pf = match s
        .and_then(|o| o.get("profitFactor"))
        .and_then(|v| v.as_f64())
    {
        Some(v) => format!("{v:.2}"),
        None => "N/A (no losses)".to_string(),
    };
    let wr = match s.and_then(|o| o.get("winRatePct")).and_then(|v| v.as_f64()) {
        Some(v) => format!("{v:.1}%"),
        None => "N/A".to_string(),
    };
    let scope = c
        .get("scope")
        .and_then(|v| v.as_str())
        .unwrap_or("Selected analytics scope");
    let net_s = fmt_signed_money(s.and_then(|o| o.get("netPnl")).and_then(|v| v.as_f64()));
    let exp_s = fmt_signed_money(s.and_then(|o| o.get("expectancy")).and_then(|v| v.as_f64()));
    let dd_s = fmt_num(
        s.and_then(|o| o.get("maxDrawdownPct"))
            .and_then(|v| v.as_f64()),
        2,
    );
    let avg_win_s = fmt_abs_money(s.and_then(|o| o.get("avgWin")).and_then(|v| v.as_f64()));
    let avg_loss_s = fmt_abs_money(s.and_then(|o| o.get("avgLoss")).and_then(|v| v.as_f64()));
    let avg_r_s = match s.and_then(|o| o.get("avgR")).and_then(|v| v.as_f64()) {
        Some(r) => format!("{r:.2}R"),
        None => "not recorded".to_string(),
    };

    let mut lines = vec![
        format!("Trader Statistics ({scope}):"),
        format!("- Closed trades: {total} | Win rate: {wr} | Profit factor: {pf} | Net P&L: {net_s} | Expectancy: {exp_s}/trade | Max DD: -{dd_s}%"),
        format!("- Avg win: {avg_win_s} | Avg loss: {avg_loss_s} | Avg R: {avg_r_s}"),
    ];
    if let Some(bs) = c.get("bestSymbol").filter(|v| !v.is_null()) {
        lines.push(format!("- Best symbol: {}", fmt_bucket(bs)));
    }
    if let Some(ws) = c.get("worstSymbol").filter(|v| !v.is_null()) {
        lines.push(format!("- Worst symbol: {}", fmt_bucket(ws)));
    }
    if let Some(bs) = c.get("bestSession").filter(|v| !v.is_null()) {
        lines.push(format!("- Best session: {}", fmt_bucket(bs)));
    }
    if let Some(ws) = c.get("worstSession").filter(|v| !v.is_null()) {
        lines.push(format!("- Worst session: {}", fmt_bucket(ws)));
    }
    if let Some(recent) = c.get("recentTrades").and_then(|v| v.as_array()) {
        let slice = &recent[recent.len().saturating_sub(8)..];
        if !slice.is_empty() {
            let items: Vec<String> = slice
                .iter()
                .enumerate()
                .map(|(i, t)| {
                    let sym = t.get("symbol").and_then(|v| v.as_str()).unwrap_or("");
                    let side = t
                        .get("side")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_ascii_uppercase();
                    let pnl = fmt_signed_money(t.get("pnl").and_then(|v| v.as_f64()));
                    let r_part = t
                        .get("r")
                        .and_then(|v| match v {
                            Value::Number(n) => n.as_f64().map(|x| format!("{x}R")),
                            _ => None,
                        })
                        .unwrap_or_else(|| "R n/a".to_string());
                    let sess = t
                        .get("session")
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.is_empty())
                        .map(|s| format!(" · {s}"))
                        .unwrap_or_default();
                    format!("{}) {sym} {side} {pnl} ({r_part}{sess})", i + 1)
                })
                .collect();
            lines.push(format!("- Recent trades: {}", items.join("; ")));
        }
    }
    let obs = derive_observations(ctx);
    if !obs.is_empty() {
        lines.push("Observations:".to_string());
        for o in obs {
            lines.push(format!("- {o}"));
        }
    }
    Ok(lines.join("\n"))
}

fn build_grounded_reply(ctx: Option<&Value>, question: &str) -> String {
    let Some(c) = ctx.and_then(|v| v.as_object()) else {
        return "Open an Analytics scope with closed trades and ask again to get feedback on your stats.".to_string();
    };
    let s = c.get("summary").and_then(|v| v.as_object());
    let total = s
        .and_then(|o| o.get("totalTrades"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let scope = c
        .get("scope")
        .and_then(|v| v.as_str())
        .unwrap_or("Selected analytics scope");
    if total == 0 {
        return format!(
            "- **What is working:** Scope **{scope}** is ready, with 0 closed trades so far.\n\
             - **What needs attention:** There is no closed-trade data yet to measure win rate, drawdown, or session edge.\n\
             - **What to fix first:** Open a chart in Replay, place trades with a defined Stop Loss and Take Profit, and close at least 10 trades before reviewing metrics."
        );
    }
    let wr = s
        .and_then(|o| o.get("winRatePct"))
        .and_then(|v| v.as_f64())
        .map(|w| format!("{w:.1}%"))
        .unwrap_or_else(|| "—".to_string());
    let pf = s
        .and_then(|o| o.get("profitFactor"))
        .and_then(|v| v.as_f64())
        .map(|x| format!("{x:.2}"))
        .unwrap_or_else(|| "— (0 losses)".to_string());
    let net = fmt_signed_money(s.and_then(|o| o.get("netPnl")).and_then(|v| v.as_f64()));
    let dd = format!(
        "{}%",
        fmt_num(
            s.and_then(|o| o.get("maxDrawdownPct"))
                .and_then(|v| v.as_f64()),
            2
        )
    );
    let losses = s
        .and_then(|o| o.get("losses"))
        .and_then(|v| v.as_u64())
        .unwrap_or_else(|| {
            if s.and_then(|o| o.get("avgLoss"))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0)
                > 0.0
            {
                1
            } else {
                0
            }
        });
    let best_sym = c.get("bestSymbol").filter(|v| !v.is_null()).map(fmt_bucket);
    let best_sess = c
        .get("bestSession")
        .filter(|v| !v.is_null())
        .map(fmt_bucket);
    let worst_sym = c
        .get("worstSymbol")
        .filter(|v| v.get("pnl").and_then(|x| x.as_f64()).unwrap_or(0.0) < 0.0)
        .map(fmt_bucket);
    let worst_sess = c
        .get("worstSession")
        .filter(|v| v.get("pnl").and_then(|x| x.as_f64()).unwrap_or(0.0) < 0.0)
        .map(fmt_bucket);
    let avg_win = fmt_abs_money(s.and_then(|o| o.get("avgWin")).and_then(|v| v.as_f64()));
    let avg_loss = fmt_abs_money(s.and_then(|o| o.get("avgLoss")).and_then(|v| v.as_f64()));

    let q_low = question.to_ascii_lowercase();
    let plural = if total == 1 { "" } else { "s" };
    if q_low.contains("loss") || q_low.contains("drawdown") {
        let loss_line = if losses == 0 {
            format!("You have **0 losing trades** and **-{dd} max drawdown** across {total} trade{plural} (Net {net}), so no losses have occurred yet.")
        } else {
            format!("Average loss is **{avg_loss}** vs average win **{avg_win}**, with **-{dd} max drawdown**.")
        };
        return format!(
            "- **What is working:** Net P&L is **{net}** ({total} trade{plural}, {wr} WR, PF {pf}).\n\
             - **What needs attention:** {loss_line}\n\
             - **What to fix first:** Define initial stop-loss before entry and cap per-trade risk."
        );
    }

    let mut att = Vec::new();
    if total < 10 {
        att.push(format!(
            "Sample size is only **{total} trade{plural}** (under 10 trades)"
        ));
    }
    if losses > 0
        && s.and_then(|o| o.get("avgLoss"))
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0)
            > s.and_then(|o| o.get("avgWin"))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0)
    {
        att.push(format!(
            "Average loss ({avg_loss}) exceeds average win ({avg_win})"
        ));
    }
    if let Some(ws) = &worst_sym {
        att.push(format!("Worst symbol is {ws}"));
    }
    if let Some(ws) = &worst_sess {
        att.push(format!("Worst session is {ws}"));
    }
    let att_str = if att.is_empty() {
        "Keep monitoring risk-adjusted expectancy and consistency across sessions.".to_string()
    } else {
        format!("{}.", att.join("; "))
    };
    let best_note = best_sym
        .map(|b| {
            format!(
                " — best symbol {b}{}",
                best_sess
                    .map(|s| format!("; best session {s}"))
                    .unwrap_or_default()
            )
        })
        .unwrap_or_default();
    format!(
        "- **What is working:** {total} trade{plural} with **{wr} win rate**, **PF {pf}**, **{net} net P&L**, and **-{dd} max drawdown**{best_note}.\n\
         - **What needs attention:** {att_str}\n\
         - **What to fix first:** 1) Set an initial Stop Loss on every trade so R-multiples track accurately; 2) Keep risk per trade consistent across the next 10-20 trades."
    )
}

pub struct AiService {
    base_url: String,
    provider_pref: String,
    model: String,
    api_key: String,
    timeout_ms: u64,
    agent_prompt: String,
    http: reqwest::Client,
    status_cache: tokio::sync::Mutex<Option<(i64, Value)>>,
    busy: Mutex<HashSet<String>>,
}

impl AiService {
    pub fn from_env(root_dir: Option<&Path>) -> Self {
        let base_url = DEFAULT_AI_URL.to_string();
        let provider_pref = "openrouter".to_string();
        let model = DEFAULT_AI_MODEL.to_string();
        let api_key = std::env::var("OPENROUTER_API_KEY")
            .unwrap_or_default()
            .trim()
            .chars()
            .take(400)
            .collect();
        let timeout_ms = std::env::var("TRADEREPLAY_AI_TIMEOUT_MS")
            .ok()
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(DEFAULT_TIMEOUT_MS)
            .clamp(1000, 600_000);

        let agent_prompt = root_dir
            .map(|r| r.join("AGENT.md"))
            .and_then(|p: PathBuf| std::fs::read_to_string(p).ok())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| FALLBACK_AGENT_PROMPT.to_string());

        let http = reqwest::Client::builder()
            .timeout(Duration::from_millis(timeout_ms))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            base_url,
            provider_pref,
            model,
            api_key,
            timeout_ms,
            agent_prompt,
            http,
            status_cache: tokio::sync::Mutex::new(None),
            busy: Mutex::new(HashSet::new()),
        }
    }

    fn host_of(&self) -> String {
        url::Url::parse(&self.base_url)
            .ok()
            .and_then(|u| {
                u.host_str().map(|h| match u.port() {
                    Some(p) => format!("{h}:{p}"),
                    None => h.to_string(),
                })
            })
            .unwrap_or_else(|| self.base_url.clone())
    }

    async fn fetch_json(
        &self,
        req_path: &str,
        method: reqwest::Method,
        body: Option<Value>,
        timeout_ms: u64,
    ) -> Result<(StatusCode, Value, String), String> {
        if self.base_url.is_empty() {
            return Err("TRADEREPLAY_AI_URL is empty.".to_string());
        }
        let mut req = self
            .http
            .request(method, format!("{}{req_path}", self.base_url))
            .timeout(Duration::from_millis(timeout_ms));
        if !self.api_key.is_empty() {
            req = req.header("Authorization", format!("Bearer {}", self.api_key));
        }
        if let Some(b) = body {
            req = req.json(&b);
        }
        let res = req.send().await.map_err(|e| e.to_string())?;
        let status = StatusCode::from_u16(res.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
        let text = res.text().await.map_err(|e| e.to_string())?;
        let json = serde_json::from_str::<Value>(&text).unwrap_or(Value::Null);
        Ok((status, json, text))
    }

    async fn discover(&self) -> Value {
        if self.base_url.is_empty() {
            return json!({
                "ok": false, "provider": null, "host": "disabled",
                "model": self.model, "models": [], "modelPresent": false,
                "error": "TRADEREPLAY_AI_URL is empty.",
            });
        }
        if self.provider_pref == "openrouter" {
            let ready = !self.api_key.is_empty();
            return json!({
                "ok": ready, "provider": "openrouter", "host": self.host_of(),
                "model": self.model, "models": [self.model], "modelPresent": ready,
                "error": if ready { Value::Null } else { Value::String("Set OPENROUTER_API_KEY on the Backframe server to enable AI Coach.".to_string()) },
            });
        }
        let try_ollama = || async {
            let (st, j, _) = self
                .fetch_json("/api/tags", reqwest::Method::GET, None, 3000)
                .await?;
            if !st.is_success() {
                return Err(format!("Ollama returned {st}"));
            }
            let models: Vec<String> = j
                .get("models")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|m| {
                            m.get("name")
                                .or_else(|| m.get("model"))
                                .and_then(|x| x.as_str())
                        })
                        .map(|s| s.to_string())
                        .collect()
                })
                .unwrap_or_default();
            Ok::<_, String>(("ollama".to_string(), models))
        };
        let try_openai = || async {
            let (st, j, _) = self
                .fetch_json("/v1/models", reqwest::Method::GET, None, 3000)
                .await?;
            if !st.is_success() {
                return Err(format!("/v1/models returned {st}"));
            }
            let models: Vec<String> = j
                .get("data")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|m| m.get("id").and_then(|x| x.as_str()))
                        .map(|s| s.to_string())
                        .collect()
                })
                .unwrap_or_default();
            Ok::<_, String>(("openai".to_string(), models))
        };

        let mut failures = Vec::new();
        let found = match self.provider_pref.as_str() {
            "ollama" => match try_ollama().await {
                Ok(v) => Some(v),
                Err(e) => {
                    failures.push(e);
                    None
                }
            },
            "openai" => match try_openai().await {
                Ok(v) => Some(v),
                Err(e) => {
                    failures.push(e);
                    None
                }
            },
            _ => match try_ollama().await {
                Ok(v) => Some(v),
                Err(e) => {
                    failures.push(e);
                    match try_openai().await {
                        Ok(v) => Some(v),
                        Err(e2) => {
                            failures.push(e2);
                            None
                        }
                    }
                }
            },
        };

        let Some((provider, models)) = found else {
            return json!({
                "ok": false,
                "provider": null,
                "host": self.host_of(),
                "model": self.model,
                "models": [],
                "modelPresent": false,
                "error": "Local AI server is offline. Run `ollama serve`.",
                "detail": failures.first().cloned(),
            });
        };

        let mut model = self.model.clone();
        let is_present = |id: &str| {
            models
                .iter()
                .any(|m| m == id || m.starts_with(&format!("{id}:")))
        };
        if !is_present(&model) && !models.is_empty() {
            model = models
                .iter()
                .find(|m| m.to_ascii_lowercase().contains("gemma"))
                .cloned()
                .unwrap_or_else(|| models[0].clone());
        }
        let present = is_present(&model);
        json!({
            "ok": present,
            "provider": provider,
            "host": self.host_of(),
            "model": model,
            "models": models.into_iter().take(30).collect::<Vec<_>>(),
            "modelPresent": present,
            "error": if present { Value::Null } else { Value::String(format!("Model \"{model}\" is not pulled. Run: ollama pull {model}")) },
        })
    }

    pub async fn status(&self, force: bool) -> Value {
        if !force {
            let guard = self.status_cache.lock().await;
            if let Some((at, val)) = guard.as_ref() {
                if now_ms() - *at < 8000 {
                    return val.clone();
                }
            }
        }
        let st = self.discover().await;
        *self.status_cache.lock().await = Some((now_ms(), st.clone()));
        st
    }

    pub async fn chat(&self, user_key: &str, body: &Value) -> Result<Value, ApiError> {
        let key = if user_key.is_empty() {
            "local"
        } else {
            user_key
        };
        {
            let mut b = self.busy.lock().unwrap();
            if b.contains(key) {
                return Err(ApiError::with_code(
                    StatusCode::TOO_MANY_REQUESTS,
                    "busy",
                    "The previous AI request is still running.",
                ));
            }
            b.insert(key.to_string());
        }
        let res = self.chat_inner(body).await;
        self.busy.lock().unwrap().remove(key);
        res
    }

    async fn chat_inner(&self, body: &Value) -> Result<Value, ApiError> {
        let st = self.status(false).await;
        if st.get("ok").and_then(|v| v.as_bool()) != Some(true) {
            let msg = st
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("The AI model is offline.");
            return Err(ApiError::with_code(
                StatusCode::SERVICE_UNAVAILABLE,
                "model_offline",
                msg,
            ));
        }
        let Some(raw_msgs) = body.get("messages").and_then(|v| v.as_array()) else {
            return Err(ApiError::with_code(
                StatusCode::BAD_REQUEST,
                "bad_messages",
                "A message is required.",
            ));
        };
        let slice_start = raw_msgs.len().saturating_sub(MAX_MESSAGES);
        let mut messages: Vec<(String, String)> = Vec::new();
        for m in &raw_msgs[slice_start..] {
            let Some(role) = m.get("role").and_then(|v| v.as_str()) else {
                continue;
            };
            let Some(content) = m.get("content").and_then(|v| v.as_str()) else {
                continue;
            };
            if !matches!(role, "user" | "assistant") || content.trim().is_empty() {
                continue;
            }
            messages.push((role.to_string(), clean_text(content, MAX_MESSAGE_CHARS)));
        }
        if messages.is_empty() {
            return Err(ApiError::with_code(
                StatusCode::BAD_REQUEST,
                "bad_messages",
                "A message is required.",
            ));
        }

        let context = body.get("context").filter(|v| !v.is_null());
        let snapshot = format_snapshot(context)?;
        let last_question = messages.last().unwrap().1.clone();
        let model = st
            .get("model")
            .and_then(|v| v.as_str())
            .unwrap_or(&self.model);
        let provider = st
            .get("provider")
            .and_then(|v| v.as_str())
            .unwrap_or("ollama");
        let is_tiny = model.to_ascii_lowercase().contains("0.5b")
            || model.to_ascii_lowercase().contains("1b")
            || model.to_ascii_lowercase().contains("1.5b")
            || model.to_ascii_lowercase().contains("270m");

        let user_prompt = if snapshot.is_empty() {
            last_question.clone()
        } else {
            format!(
                "{snapshot}\n\nQuestion: {last_question}\nAnswer using \"- **What is working:**\", \"- **What needs attention:**\", and \"- **What to fix first:**\" citing only the numbers above."
            )
        };

        let mut payload_msgs = Vec::new();
        if is_tiny {
            payload_msgs.push(json!({ "role": "user", "content": format!("{}\n\n{user_prompt}", self.agent_prompt) }));
        } else {
            payload_msgs.push(json!({ "role": "system", "content": self.agent_prompt }));
            for (r, c) in &messages[..messages.len() - 1] {
                payload_msgs.push(json!({ "role": r, "content": c }));
            }
            payload_msgs.push(json!({ "role": "user", "content": user_prompt }));
        }

        let temp = body
            .get("temperature")
            .and_then(|v| v.as_f64())
            .unwrap_or(if is_tiny { 0.15 } else { 0.25 })
            .clamp(0.0, 1.0);

        let started = now_ms();
        let mut reply = if provider == "ollama" {
            let (status, j, text) = self
                .fetch_json(
                    "/api/chat",
                    reqwest::Method::POST,
                    Some(json!({
                        "model": model,
                        "messages": payload_msgs,
                        "stream": false,
                        "options": { "temperature": temp, "num_ctx": 3072 },
                    })),
                    self.timeout_ms,
                )
                .await
                .map_err(|e| ApiError::bad_gateway(format!("AI request failed: {e}")))?;
            if !status.is_success() {
                let err_m = j.get("error").and_then(|v| v.as_str()).unwrap_or(&text);
                return Err(ApiError::with_code(
                    StatusCode::BAD_GATEWAY,
                    "model_error",
                    format!("Model error ({status}): {}", clean_text(err_m, 500)),
                ));
            }
            j.get("message")
                .and_then(|m| m.get("content"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string()
        } else {
            let (status, j, text) = self
                .fetch_json(
                    "/v1/chat/completions",
                    reqwest::Method::POST,
                    Some(json!({
                        "model": model,
                        "messages": payload_msgs,
                        "temperature": temp,
                        "stream": false,
                    })),
                    self.timeout_ms,
                )
                .await
                .map_err(|e| ApiError::bad_gateway(format!("AI request failed: {e}")))?;
            if !status.is_success() {
                let err_m = j
                    .get("error")
                    .and_then(|e| e.get("message"))
                    .and_then(|v| v.as_str())
                    .unwrap_or(&text);
                return Err(ApiError::with_code(
                    StatusCode::BAD_GATEWAY,
                    "model_error",
                    format!("Model error ({status}): {}", clean_text(err_m, 500)),
                ));
            }
            j.get("choices")
                .and_then(|c| c.get(0))
                .and_then(|x| x.get("message"))
                .and_then(|m| m.get("content"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string()
        };

        let low = reply.to_ascii_lowercase();
        let missing_sections = is_tiny
            && !(low.contains("what is working")
                || low.contains("what needs attention")
                || low.contains("what to fix"));
        if reply.trim().is_empty() || missing_sections {
            reply = build_grounded_reply(context, &last_question);
        }
        Ok(json!({
            "text": reply.trim(),
            "model": model,
            "provider": provider,
            "latencyMs": now_ms() - started,
        }))
    }
}
