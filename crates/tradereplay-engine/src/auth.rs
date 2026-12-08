use crate::types::now_ms;
use axum::http::HeaderMap;
use rand::RngCore;
use scrypt::{scrypt, Params};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::Mutex;

pub const SESSION_COOKIE: &str = "tr_sid";
pub const SESSION_TTL_MS: i64 = 30 * 24 * 3600 * 1000;

fn random_hex(num_bytes: usize) -> String {
    let mut buf = vec![0u8; num_bytes];
    rand::thread_rng().fill_bytes(&mut buf);
    hex::encode(buf)
}

/// Compatible byte-for-byte with Node `crypto.scryptSync(password, saltHexString, 64)` (`N=16384, r=8, p=1`).
pub fn hash_password(password: &str) -> String {
    let salt = random_hex(16);
    let params = Params::new(14, 8, 1, 64).expect("valid scrypt params");
    let mut out = [0u8; 64];
    scrypt(password.as_bytes(), salt.as_bytes(), &params, &mut out).expect("scrypt");
    format!("scrypt${salt}${}", hex::encode(out))
}

pub fn verify_password(password: &str, stored: &str) -> bool {
    let parts: Vec<&str> = stored.split('$').collect();
    if parts.len() != 3 || parts[0] != "scrypt" {
        return false;
    }
    let salt = parts[1];
    let Ok(expected) = hex::decode(parts[2]) else {
        return false;
    };
    if expected.len() != 64 {
        return false;
    }
    let Ok(params) = Params::new(14, 8, 1, 64) else {
        return false;
    };
    let mut derived = [0u8; 64];
    if scrypt(password.as_bytes(), salt.as_bytes(), &params, &mut derived).is_err() {
        return false;
    }
    constant_time_eq(&derived, &expected)
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn generate_token() -> String {
    random_hex(32)
}

pub fn hash_token(token: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(token.as_bytes());
    hex::encode(hasher.finalize())
}

pub fn parse_cookies(headers: &HeaderMap) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let Some(raw) = headers.get("cookie").and_then(|v| v.to_str().ok()) else {
        return out;
    };
    for part in raw.split(';') {
        if let Some(idx) = part.find('=') {
            if idx == 0 {
                continue;
            }
            let k = part[..idx].trim();
            let v = part[idx + 1..].trim();
            let decoded = urlencoding::decode(v).map(|s| s.into_owned()).unwrap_or_else(|_| v.to_string());
            out.insert(k.to_string(), decoded);
        }
    }
    out
}

pub fn read_session_token(headers: &HeaderMap) -> String {
    if let Some(auth) = headers.get("authorization").and_then(|v| v.to_str().ok()) {
        if auth.len() >= 7 && auth[..7].eq_ignore_ascii_case("bearer ") {
            return auth[7..].trim().to_string();
        }
    }
    parse_cookies(headers).get(SESSION_COOKIE).cloned().unwrap_or_default()
}

pub fn cookie_header(token: &str, headers: &HeaderMap, max_age_sec: i64) -> String {
    let https = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .map(|s| s == "https")
        .unwrap_or(false);
    let mut parts = vec![
        format!("{}={}", SESSION_COOKIE, urlencoding::encode(token)),
        "Path=/".to_string(),
        "HttpOnly".to_string(),
        "SameSite=Lax".to_string(),
        format!("Max-Age={max_age_sec}"),
    ];
    if https {
        parts.push("Secure".to_string());
    }
    parts.join("; ")
}

pub fn clear_cookie_header(headers: &HeaderMap) -> String {
    cookie_header("", headers, 0)
}

pub struct ValidatedSignup {
    pub username: String,
    pub email: Option<String>,
    pub password: String,
    pub display_name: String,
}

pub fn validate_signup(username: &str, email: Option<&str>, password: &str, display_name: Option<&str>) -> Result<ValidatedSignup, String> {
    let u = username.trim();
    if !(3..=32).contains(&u.len()) || !u.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-')) {
        return Err("Username must be 3-32 characters (letters, numbers, _, ., -).".to_string());
    }
    let e = email.unwrap_or("").trim().to_ascii_lowercase();
    if !e.is_empty() {
        let valid_email = e.split_once('@').is_some_and(|(local, dom)| {
            !local.is_empty()
                && !local.chars().any(char::is_whitespace)
                && dom.contains('.')
                && dom.rsplit_once('.').is_some_and(|(h, tld)| !h.is_empty() && tld.len() >= 2 && !dom.chars().any(char::is_whitespace))
        });
        if !valid_email {
            return Err("Please enter a valid email address.".to_string());
        }
    }
    if password.chars().count() < 6 || password.chars().count() > 128 {
        return Err("Password must be between 6 and 128 characters.".to_string());
    }
    let dn = display_name.unwrap_or("").trim().chars().take(48).collect::<String>();
    Ok(ValidatedSignup {
        username: u.to_string(),
        email: if e.is_empty() { None } else { Some(e) },
        password: password.to_string(),
        display_name: if dn.is_empty() { u.to_string() } else { dn },
    })
}

pub struct RateLimiter {
    attempts: Mutex<HashMap<String, Vec<i64>>>,
}

impl Default for RateLimiter {
    fn default() -> Self {
        Self {
            attempts: Mutex::new(HashMap::new()),
        }
    }
}

impl RateLimiter {
    pub fn check_login_limit(&self, key: &str) -> bool {
        let now = now_ms();
        let mut map = self.attempts.lock().unwrap();
        let list = map.entry(key.to_string()).or_default();
        list.retain(|&t| now - t < 5 * 60 * 1000);
        list.len() < 12
    }

    pub fn note_login_failure(&self, key: &str) {
        let now = now_ms();
        let mut map = self.attempts.lock().unwrap();
        let list = map.entry(key.to_string()).or_default();
        list.retain(|&t| now - t < 5 * 60 * 1000);
        list.push(now);
    }

    pub fn clear_login_failures(&self, key: &str) {
        self.attempts.lock().unwrap().remove(key);
    }
}
