// Authentication helpers for TradeReplay Pro: scrypt password hashing,
// opaque session tokens hashed at rest in SQLite, HttpOnly cookies, and rate limiting.

import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';

export const SESSION_COOKIE = 'tr_sid';
export const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hex] = parts;
  if (!/^[0-9a-f]{16,128}$/i.test(salt) || !/^[0-9a-f]{128}$/i.test(hex)) return false;
  try {
    const derived = scryptSync(String(password), salt, 64);
    const expected = Buffer.from(hex, 'hex');
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export const generateToken = () => randomBytes(32).toString('hex');
export const hashToken = (token) => createHash('sha256').update(String(token)).digest('hex');

export function getClientIp(req) {
  const raw = String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  const candidate = raw && raw.length <= 64 && /^[0-9a-fA-F.:]+$/.test(raw) ? raw : '';
  return candidate || String(req?.socket?.remoteAddress || 'local');
}

export function parseCookies(req) {
  const raw = req.headers.cookie;
  const out = {};
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}

export function readSessionToken(req) {
  const auth = String(req.headers.authorization || '');
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  const cookies = parseCookies(req);
  return cookies[SESSION_COOKIE] || '';
}

export function cookieHeader(token, req, maxAgeSec = Math.floor(SESSION_TTL_MS / 1000)) {
  const proto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const https = Boolean(req?.socket?.encrypted) || proto === 'https';
  return [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    https ? 'SameSite=None' : 'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
    ...(https ? ['Secure', 'Partitioned'] : []),
  ].join('; ');
}

export function clearCookieHeader(req) {
  return cookieHeader('', req, 0);
}

export function validateSignup({ username, email, password, displayName }) {
  const u = String(username || '').trim();
  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(u)) {
    return { error: 'Username must be 3-32 characters (letters, numbers, _, ., -).' };
  }
  const e = String(email || '').trim().toLowerCase();
  if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)) {
    return { error: 'Please enter a valid email address.' };
  }
  const pw = String(password || '');
  if (pw.length < 6 || pw.length > 128) {
    return { error: 'Password must be between 6 and 128 characters.' };
  }
  const dn = String(displayName || '').trim().slice(0, 48) || u;
  return { username: u, email: e || null, password: pw, displayName: dn };
}

/** Bounded sliding-window rate limiter factory. */
export function createRateLimiter({ windowMs = 5 * 60 * 1000, max = 12, maxKeys = 5000 } = {}) {
  const buckets = new Map();
  const prune = (now) => {
    if (buckets.size < 1000) return;
    for (const [k, list] of buckets) {
      const fresh = list.filter((t) => now - t < windowMs);
      if (fresh.length) buckets.set(k, fresh);
      else buckets.delete(k);
    }
    while (buckets.size > maxKeys) {
      const oldest = buckets.keys().next().value;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
  };
  return {
    check(key) {
      const now = Date.now();
      prune(now);
      const list = (buckets.get(key) || []).filter((t) => now - t < windowMs);
      if (list.length >= max) return false;
      if (list.length) buckets.set(key, list);
      else buckets.delete(key);
      return true;
    },
    hit(key) {
      const now = Date.now();
      prune(now);
      const list = (buckets.get(key) || []).filter((t) => now - t < windowMs);
      list.push(now);
      buckets.set(key, list);
    },
    clear(key) { buckets.delete(key); },
  };
}

// Bounded sliding-window limiter for failed logins (max 12 per 5 min per key).
const loginLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 12, maxKeys: 5000 });
export const checkLoginLimit = (key) => loginLimiter.check(key);
export const noteLoginFailure = (key) => loginLimiter.hit(key);
export const clearLoginFailures = (key) => loginLimiter.clear(key);
