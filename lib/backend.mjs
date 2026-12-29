// Backend REST & sync router for TradeReplay Pro (Auth, SQLite Sync, Sessions, Journal,
// Strategies, Trading Engine, and Portfolio Analytics).

import { randomUUID } from 'node:crypto';
import {
  SESSION_TTL_MS, hashPassword, verifyPassword, generateToken, hashToken,
  readSessionToken, cookieHeader, clearCookieHeader, validateSignup,
  getClientIp, createRateLimiter,
  checkLoginLimit, noteLoginFailure, clearLoginFailures,
} from './auth.mjs';
import {
  getTradingSnapshot, placeServerOrder, closeServerPosition, closeAllServerPositions,
  syncServerFills, cancelServerOrder, modifyServerOrder, setServerBracket,
  resetServerAccount, buildPortfolioAnalytics,
} from './trading-engine.mjs';
import { runOpenCodeApiChat } from './ai.mjs';

const JSON_TYPE = 'application/json; charset=utf-8';
const MAX_SYNC_BYTES = 8 * 1024 * 1024;
const DEFAULT_ALLOWED_ORIGINS = new Set(['https://corot2b.github.io']);
const EXTRA_ALLOWED_ORIGINS = new Set(
  String(process.env.TRADEREPLAY_ALLOWED_ORIGINS || '')
    .split(',')
    .map((x) => x.trim().replace(/\/+$/, '').toLowerCase())
    .filter(Boolean),
);

const DUMMY_PASSWORD_HASH = hashPassword('__backframe_timing_equalizer__');

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};
const signupLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 12, maxKeys: 5000 });
const sensitiveAuthLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 12, maxKeys: 5000 });
const aiChatLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 20, maxKeys: 5000 });
const aiVaultLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 12, maxKeys: 5000 });

function isPlainObj(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function isValidTimezone(tz) {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function sanitizeSessionPatch(input, existing = null) {
  if (!isPlainObj(input)) return { error: 'Session payload must be an object.' };
  const out = {};
  if (input.name !== undefined) {
    const name = String(input.name || '').trim();
    if (!name) return { error: 'Session name cannot be empty.' };
    out.name = name.slice(0, 120);
  }
  if (input.mode !== undefined) {
    out.mode = input.mode === 'prop' ? 'prop' : 'backtest';
  }
  if (input.symbol !== undefined) {
    const sym = String(input.symbol || '').trim();
    if (sym) out.symbol = sym.slice(0, 64);
  }
  if (input.tf !== undefined) {
    const tf = String(input.tf || '').trim();
    if (tf) out.tf = tf.slice(0, 16);
  }
  if (input.balance !== undefined) {
    const balance = Number(input.balance);
    if (!Number.isFinite(balance) || balance <= 0 || balance > 1e12) {
      return { error: 'Starting balance must be greater than zero.' };
    }
    out.balance = balance;
  }
  if (input.targetPct !== undefined && input.targetPct !== null && input.targetPct !== '') {
    const n = Number(input.targetPct);
    if (!Number.isFinite(n) || n <= 0 || n > 1000) return { error: 'Target percent must be a valid positive number.' };
    out.targetPct = n;
  }
  if (input.maxDrawdownPct !== undefined && input.maxDrawdownPct !== null && input.maxDrawdownPct !== '') {
    const n = Number(input.maxDrawdownPct);
    if (!Number.isFinite(n) || n <= 0 || n > 100) return { error: 'Max drawdown percent must be between 0 and 100.' };
    out.maxDrawdownPct = n;
  }
  if (input.leverage !== undefined && input.leverage !== null && input.leverage !== '') {
    const n = Number(input.leverage);
    if (!Number.isFinite(n) || n < 1 || n > 500) return { error: 'Leverage must be between 1 and 500.' };
    out.leverage = n;
  }
  if (input.enforceMargin !== undefined) out.enforceMargin = Boolean(input.enforceMargin);
  if (input.strategy !== undefined) out.strategy = String(input.strategy || '').slice(0, 200);
  if (input.description !== undefined) out.description = String(input.description || '').slice(0, 500);
  if (input.startDate !== undefined) out.startDate = input.startDate === null ? null : String(input.startDate).slice(0, 40);
  if (input.endDate !== undefined) out.endDate = input.endDate === null ? null : String(input.endDate).slice(0, 40);
  if (input.cursor !== undefined) out.cursor = Number.isFinite(Number(input.cursor)) ? Number(input.cursor) : null;
  if (input.lastBarTime !== undefined) out.lastBarTime = Number.isFinite(Number(input.lastBarTime)) ? Number(input.lastBarTime) : null;
  if (input.replayTime !== undefined) out.replayTime = Number.isFinite(Number(input.replayTime)) ? Number(input.replayTime) : null;
  if (input.status !== undefined) out.status = String(input.status || '').slice(0, 32);
  if (input.equity !== undefined && Number.isFinite(Number(input.equity))) out.equity = Number(input.equity);
  if (input.trades !== undefined) {
    if (!Array.isArray(input.trades)) return { error: 'Trades must be an array.' };
    out.trades = input.trades.filter((t) => isPlainObj(t) && Number.isFinite(Number(t.pnl))).slice(0, 5000);
  }
  if (input.meta !== undefined && isPlainObj(input.meta)) out.meta = input.meta;
  if (input.drawings !== undefined && Array.isArray(input.drawings)) out.drawings = input.drawings.slice(0, 2000);
  if (input.chartState !== undefined && isPlainObj(input.chartState)) out.chartState = input.chartState;
  if (input.view !== undefined && isPlainObj(input.view)) out.view = input.view;
  if (input.settings !== undefined && isPlainObj(input.settings)) out.settings = input.settings;
  if (existing) {
    return {
      value: {
        ...existing,
        ...out,
        id: existing.id,
        createdAt: Number(existing.createdAt) || Date.now(),
        updatedAt: Date.now(),
      },
    };
  }
  return { value: out };
}

function effectiveHost(req) {
  const raw = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').split(',')[0].trim().toLowerCase();
  return raw;
}

function safeDecode(value) {
  try { return decodeURIComponent(String(value || '')); } catch { return ''; }
}

export function isAllowedOrigin(origin, host = '') {
  if (!origin) return true;
  try {
    const u = new URL(origin);
    const norm = `${u.protocol}//${u.host}`.toLowerCase();
    if (u.protocol === 'tauri:' || u.hostname.toLowerCase() === 'tauri.localhost') return true;
    if (host && u.host.toLowerCase() === String(host).toLowerCase()) return true;
    return DEFAULT_ALLOWED_ORIGINS.has(norm) || EXTRA_ALLOWED_ORIGINS.has(norm);
  } catch {
    return false;
  }
}

export function corsHeadersFor(req) {
  const origin = req?.headers?.origin;
  const host = effectiveHost(req);
  if (!origin || !isAllowedOrigin(origin, host)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    Vary: 'Origin',
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-TradeReplay, Authorization',
  };
}

export function sameOriginRequest(req) {
  const host = effectiveHost(req);
  if (!host) return false;
  const origin = req.headers.origin;
  if (origin && !isAllowedOrigin(origin, host)) return false;
  const sfs = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (sfs && sfs !== 'same-origin' && sfs !== 'none') {
    if (!origin || !isAllowedOrigin(origin, host)) return false;
  }
  if (req.method !== 'GET' && req.method !== 'OPTIONS' && !origin && !sfs && req.headers['x-tradereplay'] !== '1' && !req.headers.authorization) {
    return false;
  }
  return true;
}

export function isBackendPath(pathname) {
  return pathname.startsWith('/api/auth/')
    || pathname.startsWith('/api/state/')
    || pathname === '/api/sessions' || pathname.startsWith('/api/sessions/')
    || pathname === '/api/strategies' || pathname.startsWith('/api/strategies/')
    || pathname === '/api/journal' || pathname.startsWith('/api/journal/')
    || pathname.startsWith('/api/trading/')
    || pathname === '/api/analytics' || pathname.startsWith('/api/analytics/')
    || pathname === '/api/ai' || pathname.startsWith('/api/ai/');
}

export function createBackend({ db, readJson, sendPrivate, ai = null, aiVault = null, aiMemory = null }) {
  const aiStreams = new Map(); // userId -> Set<ServerResponse>
  const broadcastAI = (userId, event, data) => {
    const set = aiStreams.get(userId);
    if (!set || !set.size) return;
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of set) {
      try { res.write(msg); } catch { set.delete(res); }
    }
  };
  const sendPrivateCors = (req, res, status, body, extra = {}) => {
    sendPrivate(res, status, body, { ...corsHeadersFor(req), ...extra });
  };
  const sendJsonAuth = (req, res, status, body, setCookie = null) => {
    const headers = { 'Content-Type': JSON_TYPE, 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...corsHeadersFor(req) };
    if (setCookie) headers['Set-Cookie'] = setCookie;
    res.writeHead(status, headers);
    res.end(JSON.stringify(body));
  };

  const authUser = (req) => {
    const rawToken = readSessionToken(req);
    if (!rawToken) return null;
    return db.getAuthSession(hashToken(rawToken));
  };

  const requireAuth = (req, res) => {
    const sess = authUser(req);
    if (!sess) {
      sendPrivateCors(req, res, 401, { error: 'Authentication required' });
      return null;
    }
    return sess;
  };

  /** Non-destructive merge used when linking offline browser data into an existing SQLite user. */
  const mergeGuestSeed = (userId, seed) => {
    if (!seed || typeof seed !== 'object') return;
    db.withTx(() => {
      if (seed.kv && typeof seed.kv === 'object') {
        const curKv = db.getKvAll(userId);
        const missing = {};
        for (const [k, v] of Object.entries(seed.kv)) {
          if (!(k in curKv)) missing[k] = v;
        }
        if (Object.keys(missing).length) db.syncSnapshot(userId, { kv: missing });
      }
      if (Array.isArray(seed.sessions)) {
        const existingIds = new Set(db.listSessions(userId).map((x) => String(x.id)));
        for (const s of seed.sessions) {
          if (s?.id && !existingIds.has(String(s.id))) db.upsertSession(userId, s);
        }
      }
      if (Array.isArray(seed.strategies)) {
        const existingIds = new Set(db.listStrategies(userId).map((x) => String(x.id)));
        for (const st of seed.strategies) {
          if (st?.id && !existingIds.has(String(st.id))) db.upsertStrategy(userId, st);
        }
      }
      if (Array.isArray(seed.journal)) {
        const existingIds = new Set(db.listJournal(userId).map((x) => String(x.id)));
        for (const j of seed.journal) {
          if (j?.id && !existingIds.has(String(j.id))) db.upsertJournal(userId, j);
        }
      }
      if (seed.paper && typeof seed.paper === 'object') {
        const existingPaper = db.listPaperAccounts(userId);
        for (const [scope, st] of Object.entries(seed.paper)) {
          if (st && typeof st === 'object' && !existingPaper[scope]) db.savePaperAccount(userId, scope, st);
        }
      }
    });
  };

  const sanitizeUser = (u) => ({
    id: u.id,
    username: u.username,
    email: u.email || null,
    displayName: u.display_name || u.username,
    avatarUrl: u.avatar_url || null,
    timezone: u.timezone || 'UTC',
    deleteScheduledAt: u.delete_scheduled_at || null,
    createdAt: u.created_at,
  });

  const isSafeAvatarDataUrl = (val) => {
    if (typeof val !== 'string') return false;
    if (val.length > 450000) return false;
    return /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(val);
  };

  async function handleAuth(url, req, res) {
    const sub = url.pathname.slice('/api/auth/'.length).replace(/^\/+|\/+$/g, '');

    if (sub === 'me' && req.method === 'GET') {
      const sess = authUser(req);
      if (!sess) return sendPrivateCors(req, res, 200, { authenticated: false, user: null });
      return sendPrivateCors(req, res, 200, { authenticated: true, user: sanitizeUser(sess) });
    }

    if (sub === 'logout' && req.method === 'POST') {
      const rawToken = readSessionToken(req);
      if (rawToken) db.deleteAuthSession(hashToken(rawToken));
      return sendJsonAuth(req, res, 200, { ok: true }, clearCookieHeader(req));
    }

    if (sub === 'signup' && req.method === 'POST') {
      const ip = getClientIp(req);
      if (!signupLimiter.check(ip)) {
        return sendPrivateCors(req, res, 429, { error: 'Too many signup attempts. Please try again later.' });
      }
      signupLimiter.hit(ip);
      const body = await readJson(req, MAX_SYNC_BYTES);
      const parsed = validateSignup(body);
      if (parsed.error) return sendPrivateCors(req, res, 400, { error: parsed.error });
      if (db.findUserByLogin(parsed.username)) {
        return sendPrivateCors(req, res, 409, { error: 'That username is already taken.' });
      }
      if (parsed.email && db.findUserByLogin(parsed.email)) {
        return sendPrivateCors(req, res, 409, { error: 'That email is already registered.' });
      }
      const userId = `u_${randomUUID()}`;
      const passwordHash = hashPassword(parsed.password);
      const user = db.withTx(() => {
        const created = db.createUser({
          id: userId,
          username: parsed.username,
          email: parsed.email,
          displayName: parsed.displayName,
          passwordHash,
        });
        if (isPlainObj(body?.seed)) {
          db.syncSnapshot(userId, body.seed);
        }
        return created;
      });
      const rawToken = generateToken();
      db.createAuthSession({ tokenHash: hashToken(rawToken), userId: user.id, ttlMs: SESSION_TTL_MS });
      return sendJsonAuth(
        req,
        res,
        201,
        { ok: true, user: sanitizeUser(user), token: rawToken },
        cookieHeader(rawToken, req),
      );
    }

    if (sub === 'login' && req.method === 'POST') {
      const body = await readJson(req, MAX_SYNC_BYTES);
      const login = String(body?.login || body?.username || body?.email || '').trim();
      const password = String(body?.password || '');
      const limitKey = `${getClientIp(req)}|${login.toLowerCase()}`;
      if (!checkLoginLimit(limitKey)) {
        return sendPrivateCors(req, res, 429, { error: 'Too many failed login attempts. Try again in a few minutes.' });
      }
      const user = db.findUserByLogin(login);
      const valid = user
        ? verifyPassword(password, user.password_hash)
        : (verifyPassword(password, DUMMY_PASSWORD_HASH), false);
      if (!user || !valid) {
        noteLoginFailure(limitKey);
        return sendPrivateCors(req, res, 401, { error: 'Invalid username/email or password.' });
      }
      clearLoginFailures(limitKey);
      if (isPlainObj(body?.mergeSeed)) {
        mergeGuestSeed(user.id, body.mergeSeed);
      }
      const rawToken = generateToken();
      db.createAuthSession({ tokenHash: hashToken(rawToken), userId: user.id, ttlMs: SESSION_TTL_MS });
      return sendJsonAuth(
        req,
        res,
        200,
        { ok: true, user: sanitizeUser(user), token: rawToken },
        cookieHeader(rawToken, req),
      );
    }

    if (sub === 'profile' && req.method === 'POST') {
      const sess = requireAuth(req, res);
      if (!sess) return;
      const body = await readJson(req, 600 * 1024);
      const patch = {};
      if (body?.displayName !== undefined) {
        const dn = String(body.displayName).trim();
        if (!dn || dn.length > 48) return sendPrivateCors(req, res, 400, { error: 'Nickname must be between 1 and 48 characters.' });
        patch.displayName = dn;
      }
      if (body?.timezone !== undefined) {
        const tz = String(body.timezone).trim();
        if (!tz || tz.length > 64 || !isValidTimezone(tz)) return sendPrivateCors(req, res, 400, { error: 'Invalid timezone.' });
        patch.timezone = tz;
      }
      if (body?.avatarUrl !== undefined) {
        if (body.avatarUrl === null || body.avatarUrl === '') {
          patch.avatarUrl = null;
        } else if (isSafeAvatarDataUrl(body.avatarUrl)) {
          patch.avatarUrl = body.avatarUrl;
        } else {
          return sendPrivateCors(req, res, 400, { error: 'Profile photo must be a PNG, JPEG, or WebP image under 350 KB.' });
        }
      }
      const updated = db.updateUserProfile(sess.user_id, patch);
      return sendPrivateCors(req, res, 200, { ok: true, user: sanitizeUser(updated) });
    }

    if (sub === 'password' && req.method === 'POST') {
      const sess = requireAuth(req, res);
      if (!sess) return;
      const limitKey = `pw|${getClientIp(req)}|${sess.user_id}`;
      if (!sensitiveAuthLimiter.check(limitKey)) {
        return sendPrivateCors(req, res, 429, { error: 'Too many attempts. Please try again in a few minutes.' });
      }
      const body = await readJson(req, 64 * 1024);
      const oldPassword = String(body?.oldPassword || '');
      const newPassword = String(body?.newPassword || '');
      const confirmPassword = String(body?.confirmPassword || '');
      if (!oldPassword || !newPassword) {
        return sendPrivateCors(req, res, 400, { error: 'Enter your old password and a new password.' });
      }
      if (newPassword.length < 6 || newPassword.length > 128) {
        return sendPrivateCors(req, res, 400, { error: 'New password must be between 6 and 128 characters.' });
      }
      if (confirmPassword && newPassword !== confirmPassword) {
        return sendPrivateCors(req, res, 400, { error: 'New password and confirmation do not match.' });
      }
      const user = db.findUserAuthById(sess.user_id);
      if (!user || !verifyPassword(oldPassword, user.password_hash)) {
        sensitiveAuthLimiter.hit(limitKey);
        return sendPrivateCors(req, res, 401, { error: 'Your old password is incorrect.' });
      }
      sensitiveAuthLimiter.clear(limitKey);
      const newToken = generateToken();
      db.withTx(() => {
        db.updateUserPassword(sess.user_id, hashPassword(newPassword));
        db.deleteOtherAuthSessions(sess.user_id, null);
        db.createAuthSession({ tokenHash: hashToken(newToken), userId: sess.user_id, ttlMs: SESSION_TTL_MS });
      });
      return sendJsonAuth(req, res, 200, { ok: true, token: newToken }, cookieHeader(newToken, req));
    }

    if (sub === 'delete' && req.method === 'POST') {
      const sess = requireAuth(req, res);
      if (!sess) return;
      const limitKey = `del|${getClientIp(req)}|${sess.user_id}`;
      if (!sensitiveAuthLimiter.check(limitKey)) {
        return sendPrivateCors(req, res, 429, { error: 'Too many attempts. Please try again in a few minutes.' });
      }
      const body = await readJson(req, 64 * 1024);
      const password = String(body?.password || '');
      const user = db.findUserAuthById(sess.user_id);
      if (!user || !verifyPassword(password, user.password_hash)) {
        sensitiveAuthLimiter.hit(limitKey);
        return sendPrivateCors(req, res, 401, { error: 'Enter your current password to schedule account deletion.' });
      }
      sensitiveAuthLimiter.clear(limitKey);
      const scheduledAt = Date.now() + 72 * 3600 * 1000;
      const updated = db.scheduleUserDeletion(sess.user_id, scheduledAt);
      return sendPrivateCors(req, res, 200, { ok: true, user: sanitizeUser(updated), deleteScheduledAt: scheduledAt });
    }

    if (sub === 'cancel-delete' && req.method === 'POST') {
      const sess = requireAuth(req, res);
      if (!sess) return;
      const updated = db.cancelUserDeletion(sess.user_id);
      return sendPrivateCors(req, res, 200, { ok: true, user: sanitizeUser(updated) });
    }

    if (sub === 'reset' && req.method === 'POST') {
      const sess = requireAuth(req, res);
      if (!sess) return;
      const body = await readJson(req, 64 * 1024);
      const keepIndicators = Boolean(body?.keepIndicators);
      db.resetUserAccountData(sess.user_id, { keepIndicators });
      return sendPrivateCors(req, res, 200, { ok: true, keepIndicators });
    }

    return sendPrivateCors(req, res, 404, { error: 'Not found' });
  }

  async function handleState(url, req, res) {
    const sess = requireAuth(req, res);
    if (!sess) return;
    const sub = url.pathname.slice('/api/state/'.length).replace(/^\/+|\/+$/g, '');

    if (sub === 'bootstrap' && req.method === 'GET') {
      const snap = db.getBootstrap(sess.user_id);
      return sendPrivateCors(req, res, 200, {
        ...snap,
        user: sanitizeUser(snap.user || sess),
        analytics: buildPortfolioAnalytics(db, sess.user_id),
      });
    }

    if ((sub === 'sync' || sub === 'beacon') && req.method === 'POST') {
      const body = await readJson(req, MAX_SYNC_BYTES);
      db.syncSnapshot(sess.user_id, body);
      return sendPrivateCors(req, res, 200, { ok: true, savedAt: Date.now() });
    }

    return sendPrivateCors(req, res, 404, { error: 'Not found' });
  }

  async function handleSessions(url, req, res) {
    const sess = requireAuth(req, res);
    if (!sess) return;
    const rel = url.pathname.slice('/api/sessions'.length).replace(/^\/+/, '');

    if (!rel && req.method === 'GET') {
      return sendPrivateCors(req, res, 200, { sessions: db.listSessions(sess.user_id) });
    }
    if (!rel && req.method === 'POST') {
      const body = await readJson(req, 1024 * 1024);
      const parsed = sanitizeSessionPatch(body, null);
      if (parsed.error) return sendPrivateCors(req, res, 400, { error: parsed.error });
      const data = parsed.value;
      if (!data.name) return sendPrivateCors(req, res, 400, { error: 'Session name is required.' });
      if (!Number.isFinite(data.balance) || data.balance <= 0) {
        return sendPrivateCors(req, res, 400, { error: 'Starting balance must be greater than zero.' });
      }
      const sid = typeof body?.id === 'string' && /^[a-zA-Z0-9_.-]{1,80}$/.test(body.id) ? body.id : `s_${randomUUID()}`;
      const created = db.upsertSession(sess.user_id, {
        ...data,
        id: sid,
        mode: data.mode === 'prop' ? 'prop' : 'backtest',
        trades: Array.isArray(data.trades) ? data.trades : [],
        createdAt: Number(body?.createdAt) || Date.now(),
        updatedAt: Date.now(),
      });
      return sendPrivateCors(req, res, 201, { ok: true, session: created });
    }
    const parts = rel.split('/');
    const id = safeDecode(parts[0] || '');
    if (!id || id.length > 80) return sendPrivateCors(req, res, 400, { error: 'Invalid session id' });

    if (parts[1] === 'checkpoint' && req.method === 'POST') {
      const body = await readJson(req, 512 * 1024);
      const existing = db.getSession(sess.user_id, id);
      if (!existing) return sendPrivateCors(req, res, 404, { error: 'Session not found' });
      const parsed = sanitizeSessionPatch(body, existing);
      if (parsed.error) return sendPrivateCors(req, res, 400, { error: parsed.error });
      const updated = db.upsertSession(sess.user_id, parsed.value);
      return sendPrivateCors(req, res, 200, { ok: true, session: updated });
    }
    if (req.method === 'PATCH') {
      const body = await readJson(req, 1024 * 1024);
      const existing = db.getSession(sess.user_id, id) || { id, createdAt: Date.now() };
      const parsed = sanitizeSessionPatch(body, existing);
      if (parsed.error) return sendPrivateCors(req, res, 400, { error: parsed.error });
      const updated = db.upsertSession(sess.user_id, parsed.value);
      return sendPrivateCors(req, res, 200, { ok: true, session: updated });
    }
    if (req.method === 'DELETE') {
      const deleted = db.deleteSession(sess.user_id, id);
      return sendPrivateCors(req, res, deleted ? 200 : 404, deleted ? { ok: true } : { error: 'Session not found' });
    }
    return sendPrivateCors(req, res, 404, { error: 'Not found' });
  }

  async function handleStrategies(url, req, res) {
    const sess = requireAuth(req, res);
    if (!sess) return;
    const rawId = url.pathname.slice('/api/strategies'.length).replace(/^\/+/, '');
    const id = safeDecode(rawId);
    if (rawId && !id) return sendPrivateCors(req, res, 400, { error: 'Invalid strategy id' });
    if (!id && req.method === 'GET') {
      return sendPrivateCors(req, res, 200, { strategies: db.listStrategies(sess.user_id) });
    }
    if (!id && req.method === 'POST') {
      const body = await readJson(req, 65536);
      const name = String(body?.name || '').trim();
      if (!name) return sendPrivateCors(req, res, 400, { error: 'Strategy name is required.' });
      const saved = db.upsertStrategy(sess.user_id, { id: body.id || `st_${randomUUID()}`, name, rules: body.rules || '' });
      return sendPrivateCors(req, res, 201, { ok: true, strategy: saved });
    }
    if (id && req.method === 'DELETE') {
      const ok = db.deleteStrategy(sess.user_id, id);
      return sendPrivateCors(req, res, ok ? 200 : 404, ok ? { ok: true } : { error: 'Strategy not found' });
    }
    return sendPrivateCors(req, res, 404, { error: 'Not found' });
  }

  async function handleJournal(url, req, res) {
    const sess = requireAuth(req, res);
    if (!sess) return;
    const rawId = url.pathname.slice('/api/journal'.length).replace(/^\/+/, '');
    const id = safeDecode(rawId);
    if (rawId && !id) return sendPrivateCors(req, res, 400, { error: 'Invalid journal id' });
    if (!id && req.method === 'GET') {
      return sendPrivateCors(req, res, 200, { journal: db.listJournal(sess.user_id) });
    }
    if (!id && req.method === 'POST') {
      const body = await readJson(req, 256 * 1024);
      const entry = db.upsertJournal(sess.user_id, { ...body, id: body.id || `j_${Date.now()}_${randomUUID().slice(0, 6)}` });
      return sendPrivateCors(req, res, 201, { ok: true, entry });
    }
    if (id && req.method === 'PATCH') {
      const body = await readJson(req, 256 * 1024);
      const existing = db.listJournal(sess.user_id).find((x) => x.id === id) || { id };
      const entry = db.upsertJournal(sess.user_id, { ...existing, ...body, id });
      return sendPrivateCors(req, res, 200, { ok: true, entry });
    }
    if (id && req.method === 'DELETE') {
      const ok = db.deleteJournal(sess.user_id, id);
      return sendPrivateCors(req, res, ok ? 200 : 404, ok ? { ok: true } : { error: 'Entry not found' });
    }
    return sendPrivateCors(req, res, 404, { error: 'Not found' });
  }

  async function handleTrading(url, req, res) {
    const sess = requireAuth(req, res);
    if (!sess) return;
    const sub = url.pathname.slice('/api/trading/'.length).replace(/^\/+|\/+$/g, '');
    const scope = String(url.searchParams.get('scope') || 'live');

    if (sub === 'state' && req.method === 'GET') {
      return sendPrivateCors(req, res, 200, getTradingSnapshot(db, sess.user_id, scope));
    }
    if (sub === 'executions' && req.method === 'GET') {
      const limit = Number(url.searchParams.get('limit')) || 200;
      const filterScope = url.searchParams.get('scope') || null;
      return sendPrivateCors(req, res, 200, { executions: db.listExecutions(sess.user_id, limit, filterScope) });
    }
    if (req.method !== 'POST') return sendPrivateCors(req, res, 405, { error: 'Method not allowed' });

    const body = await readJson(req, sub === 'sync-fills' ? MAX_SYNC_BYTES : 1024 * 1024);
    if (!isPlainObj(body)) return sendPrivateCors(req, res, 400, { error: 'Request body must be an object.' });
    const bodyScope = String(body?.scope || scope || 'live').slice(0, 128);
    const at = { price: body?.atPrice ?? body?.marketPrice, time: body?.time, atPrices: body?.atPrices };

    if (sub === 'order') {
      const orderInput = body.order !== undefined ? body.order : body;
      if (!isPlainObj(orderInput)) return sendPrivateCors(req, res, 400, { error: 'Order payload must be an object.' });
      const out = placeServerOrder(db, sess.user_id, bodyScope, orderInput, at, body.leverage, body.enforceMargin);
      return sendPrivateCors(req, res, out.ok ? 200 : 400, out);
    }
    if (sub === 'close') {
      const out = closeServerPosition(db, sess.user_id, bodyScope, body.symbol, at);
      return sendPrivateCors(req, res, out.ok ? 200 : 400, out);
    }
    if (sub === 'close-all') {
      const out = closeAllServerPositions(db, sess.user_id, bodyScope, at);
      return sendPrivateCors(req, res, out.ok ? 200 : 400, out);
    }
    if (sub === 'sync-fills') {
      const out = syncServerFills(db, sess.user_id, bodyScope, body);
      return sendPrivateCors(req, res, out.ok ? 200 : 400, out);
    }
    if (sub === 'cancel') {
      const out = cancelServerOrder(db, sess.user_id, bodyScope, body.id);
      return sendPrivateCors(req, res, out.ok ? 200 : 400, out);
    }
    if (sub === 'modify') {
      const out = modifyServerOrder(db, sess.user_id, bodyScope, body.id, body.changes, at, body.leverage, body.enforceMargin);
      return sendPrivateCors(req, res, out.ok ? 200 : 400, out);
    }
    if (sub === 'bracket') {
      const out = setServerBracket(db, sess.user_id, bodyScope, body);
      return sendPrivateCors(req, res, out.ok ? 200 : 400, out);
    }
    if (sub === 'reset') {
      const out = resetServerAccount(db, sess.user_id, bodyScope, body.settings || {});
      return sendPrivateCors(req, res, 200, out);
    }
    return sendPrivateCors(req, res, 404, { error: 'Not found' });
  }

  async function handleAI(url, req, res) {
    const sub = url.pathname.slice('/api/ai'.length).replace(/^\/+|\/+$/g, '');
    const sess = authUser(req);
    const clientIp = getClientIp(req);
    const userKey = sess?.user_id || clientIp;
    const vaultUnlocked = Boolean(aiVault && aiVault.isUnlockedForIp(clientIp));
    const vaultStatusForIp = () => (aiVault ? aiVault.getStatus({ ip: clientIp }) : null);
    const vaultCredsForIp = () => {
      if (vaultUnlocked && aiVault) return aiVault.getEffectiveCredentials();
      const envKey = String(process.env.OPENROUTER_API_KEY || '').trim();
      return { apiKey: envKey, provider: 'openrouter', model: 'openrouter/free', traderName: '', language: 'en', source: envKey ? 'env' : 'none' };
    };

    // ---- Encrypted AI Vault routes (<dataDir>/ai-vault.enc) ----
    if (sub === 'vault/status' && req.method === 'GET') {
      if (!aiVault) return sendPrivateCors(req, res, 200, { exists: false, unlocked: false, hasKey: false, keySource: 'none', provider: 'openrouter', keyless: false });
      return sendPrivateCors(req, res, 200, vaultStatusForIp());
    }

    if (sub === 'vault/messages' && req.method === 'GET') {
      if (!aiVault || !vaultUnlocked) return sendPrivateCors(req, res, 423, { error: 'Unlock the encrypted AI vault first.' });
      return sendPrivateCors(req, res, 200, { status: vaultStatusForIp(), messages: aiVault.getMessages(), notes: aiVault.getNotes() });
    }

    if (sub === 'vault/setup' && req.method === 'POST') {
      if (!aiVault) return sendPrivateCors(req, res, 503, { error: 'AI Vault not available.' });
      try {
        const body = await readJson(req, 256 * 1024);
        if (!isPlainObj(body)) return sendPrivateCors(req, res, 400, { error: 'Invalid payload.' });
        const status = aiVault.setup({
          passcode: body.passcode,
          apiKey: body.apiKey,
          model: body.model,
          provider: body.provider,
          opencodeEndpoint: body.opencodeEndpoint,
          traderName: body.traderName,
          language: body.language,
          overwrite: body.overwrite === true,
          ip: clientIp,
        });
        return sendPrivateCors(req, res, 200, { status, messages: aiVault.getMessages(), notes: aiVault.getNotes() });
      } catch (e) {
        return sendPrivateCors(req, res, e?.status || 400, { error: e.message || 'Vault setup failed.' });
      }
    }

    if (sub === 'vault/unlock' && req.method === 'POST') {
      if (!aiVault) return sendPrivateCors(req, res, 503, { error: 'AI Vault not available.' });
      if (!aiVaultLimiter.check(userKey)) {
        return sendPrivateCors(req, res, 429, { error: 'Too many failed unlock attempts. Wait 10 minutes and try again, or reset the vault in Settings.' });
      }
      try {
        const body = await readJson(req, 64 * 1024);
        const out = aiVault.unlock(body?.passcode, { ip: clientIp });
        aiVaultLimiter.clear(userKey);
        return sendPrivateCors(req, res, 200, out);
      } catch (e) {
        aiVaultLimiter.hit(userKey);
        return sendPrivateCors(req, res, e?.status || 401, { error: e.message || 'Unlock failed.' });
      }
    }

    if (sub === 'vault/update' && req.method === 'POST') {
      if (!aiVault) return sendPrivateCors(req, res, 503, { error: 'AI Vault not available.' });
      if (!vaultUnlocked) return sendPrivateCors(req, res, 423, { error: 'Unlock the encrypted AI vault first.' });
      try {
        const body = await readJson(req, 256 * 1024);
        if (!isPlainObj(body)) return sendPrivateCors(req, res, 400, { error: 'Invalid payload.' });
        const status = aiVault.update(body);
        return sendPrivateCors(req, res, 200, { status, notes: aiVault.getNotes() });
      } catch (e) {
        return sendPrivateCors(req, res, e?.status || 400, { error: e.message || 'Update failed.' });
      }
    }

    if (sub === 'vault/note' && req.method === 'POST') {
      if (!aiVault || !vaultUnlocked) return sendPrivateCors(req, res, 423, { error: 'Unlock the encrypted AI vault first.' });
      try {
        const body = await readJson(req, 32 * 1024);
        const note = aiVault.addNote(body?.text);
        if (!note) return sendPrivateCors(req, res, 400, { error: 'Note text is required.' });
        return sendPrivateCors(req, res, 200, { note, notes: aiVault.getNotes() });
      } catch (e) {
        return sendPrivateCors(req, res, e?.status || 400, { error: e.message || 'Could not save note.' });
      }
    }

    if (sub === 'vault/note/delete' && req.method === 'POST') {
      if (!aiVault || !vaultUnlocked) return sendPrivateCors(req, res, 423, { error: 'Unlock the encrypted AI vault first.' });
      try {
        const body = await readJson(req, 32 * 1024);
        const notes = aiVault.removeNote(String(body?.id || ''));
        return sendPrivateCors(req, res, 200, { notes });
      } catch (e) {
        return sendPrivateCors(req, res, e?.status || 400, { error: e.message || 'Could not delete note.' });
      }
    }

    if (sub === 'vault/clear-chat' && req.method === 'POST') {
      if (!aiVault) return sendPrivateCors(req, res, 503, { error: 'AI Vault not available.' });
      if (!vaultUnlocked) return sendPrivateCors(req, res, 423, { error: 'Unlock the encrypted AI vault first.' });
      try {
        return sendPrivateCors(req, res, 200, { status: aiVault.clearMessages() });
      } catch (e) {
        return sendPrivateCors(req, res, e?.status || 400, { error: e.message || 'Could not clear chat.' });
      }
    }

    if (sub === 'vault/lock' && req.method === 'POST') {
      if (!aiVault) return sendPrivateCors(req, res, 200, { unlocked: false });
      return sendPrivateCors(req, res, 200, { status: aiVault.lock() });
    }

    if (sub === 'vault/reset' && req.method === 'POST') {
      if (!aiVault) return sendPrivateCors(req, res, 503, { error: 'AI Vault not available.' });
      try {
        const body = await readJson(req, 16 * 1024).catch(() => ({}));
        if (body?.confirm !== true) {
          return sendPrivateCors(req, res, 400, { error: 'Explicit reset confirmation required.' });
        }
        aiVault.destroy();
        aiVaultLimiter.clear(userKey);
        return sendPrivateCors(req, res, 200, { status: vaultStatusForIp() });
      } catch (e) {
        return sendPrivateCors(req, res, e?.status || 500, { error: e.message || 'Could not reset vault.' });
      }
    }

    if (sub === 'vault/export' && req.method === 'GET') {
      if (!aiVault) return sendPrivateCors(req, res, 503, { error: 'AI Vault not available.' });
      try {
        return sendPrivateCors(req, res, 200, aiVault.exportEnvelope());
      } catch (e) {
        return sendPrivateCors(req, res, e?.status || 404, { error: e.message || 'No vault file to export.' });
      }
    }

    if (sub === 'vault/import' && req.method === 'POST') {
      if (!aiVault) return sendPrivateCors(req, res, 503, { error: 'AI Vault not available.' });
      if (!aiVaultLimiter.check(userKey)) {
        return sendPrivateCors(req, res, 429, { error: 'Too many attempts. Wait 10 minutes and try again.' });
      }
      try {
        const body = await readJson(req, 4 * 1024 * 1024);
        const out = aiVault.importEnvelope(body?.envelope, body?.passcode, { ip: clientIp });
        aiVaultLimiter.clear(userKey);
        return sendPrivateCors(req, res, 200, out);
      } catch (e) {
        aiVaultLimiter.hit(userKey);
        return sendPrivateCors(req, res, e?.status || 400, { error: e.message || 'Import failed.' });
      }
    }

    // ---- Persistent AI Memory Folder routes (memory/) ----
    if (sub === 'memory' && req.method === 'GET') {
      return sendPrivateCors(req, res, 200, aiMemory ? aiMemory.getSnapshot() : {
        dirName: 'memory/', persistent: false, files: [], profile: {}, rules: [], levels: {}, recentConversations: [],
        counts: { rules: 0, symbols: 0, conversations: 0 },
      });
    }
    if (sub === 'memory/rule' && req.method === 'POST') {
      if (!aiMemory) return sendPrivateCors(req, res, 503, { error: 'AI memory store unavailable.' });
      const body = await readJson(req, 32 * 1024).catch(() => ({}));
      const text = String(body?.text || '').trim();
      if (!text) return sendPrivateCors(req, res, 400, { error: 'Rule text is required.' });
      const saved = aiMemory.addRule(text);
      if (aiVault?.isUnlocked()) aiVault.addNote(text);
      return sendPrivateCors(req, res, 200, { saved, memory: aiMemory.getSnapshot() });
    }
    if (sub === 'memory/rule/delete' && req.method === 'POST') {
      if (!aiMemory) return sendPrivateCors(req, res, 503, { error: 'AI memory store unavailable.' });
      const body = await readJson(req, 16 * 1024).catch(() => ({}));
      const ok = aiMemory.removeRule(body?.index != null ? Number(body.index) : String(body?.text || ''));
      return sendPrivateCors(req, res, ok ? 200 : 404, { ok, memory: aiMemory.getSnapshot() });
    }
    if (sub === 'memory/clear' && req.method === 'POST') {
      if (!aiMemory) return sendPrivateCors(req, res, 503, { error: 'AI memory store unavailable.' });
      const body = await readJson(req, 16 * 1024).catch(() => ({}));
      const scope = ['rules', 'levels', 'conversations', 'all'].includes(body?.scope) ? body.scope : 'all';
      return sendPrivateCors(req, res, 200, { memory: aiMemory.clear(scope) });
    }

    // ---- Interactive AI Companion (Atlas) routes ----
    if (sub === 'companion/greet' && req.method === 'POST') {
      if (!ai) return sendPrivateCors(req, res, 200, { text: 'Hey! I\'m Atlas — open your chart or ask me anything.', live: false });
      try {
        const body = await readJson(req, 256 * 1024).catch(() => ({}));
        const creds = vaultCredsForIp();
        const notes = vaultUnlocked ? aiVault.getNotes() : [];
        const appContext = isPlainObj(body?.appContext) ? body.appContext : null;
        const memoryBlock = aiMemory ? aiMemory.getCompactPromptBlock({ symbol: appContext?.chart?.symbol }) : '';
        if (aiMemory) aiMemory.updateProfile({ traderName: creds.traderName, language: creds.language });
        const out = await ai.companionGreeting({
          apiKey: creds.apiKey,
          model: creds.model,
          provider: creds.provider,
          traderName: creds.traderName,
          language: body?.language || creds.language,
          notes,
          memoryBlock,
          appContext,
        });
        return sendPrivateCors(req, res, 200, { ...out, vaultStatus: vaultStatusForIp() });
      } catch {
        return sendPrivateCors(req, res, 200, { text: 'Hey! I\'m Atlas — ready to check your charts and trades.', live: false });
      }
    }

    if (sub === 'companion/checkin' && req.method === 'POST') {
      if (!ai) return sendPrivateCors(req, res, 200, { text: '', live: false, skipped: true });
      try {
        const body = await readJson(req, 256 * 1024).catch(() => ({}));
        const creds = vaultCredsForIp();
        const notes = vaultUnlocked ? aiVault.getNotes() : [];
        const eventType = String(body?.eventType || 'idle').slice(0, 32);
        const eventDetail = String(body?.eventDetail || '').slice(0, 300);
        const appContext = isPlainObj(body?.appContext) ? body.appContext : null;
        const memoryBlock = aiMemory ? aiMemory.getCompactPromptBlock({ symbol: appContext?.chart?.symbol }) : '';
        const out = await ai.companionCheckIn({
          apiKey: creds.apiKey,
          model: creds.model,
          provider: creds.provider,
          traderName: creds.traderName,
          language: body?.language || creds.language,
          notes,
          memoryBlock,
          eventType,
          eventDetail,
          appContext,
        });
        if (out?.text && vaultUnlocked) {
          aiVault.appendMessages([{
            role: 'assistant',
            content: out.text,
            model: out.model || 'Atlas · Live Check-in',
            ts: Date.now(),
          }]);
        }
        return sendPrivateCors(req, res, 200, { ...out, vaultStatus: vaultStatusForIp() });
      } catch {
        return sendPrivateCors(req, res, 200, { text: '', live: false, skipped: true });
      }
    }

    if (sub === 'companion/chat' && req.method === 'POST') {
      if (!ai) return sendPrivateCors(req, res, 503, { error: 'AI service not initialized.' });
      if (!aiChatLimiter.check(userKey)) {
        return sendPrivateCors(req, res, 429, { error: 'Too many AI requests. Please wait a moment and try again.' });
      }
      aiChatLimiter.hit(userKey);
      try {
        const body = await readJson(req, 2 * 1024 * 1024);
        if (!isPlainObj(body) || typeof body.message !== 'string' || !body.message.trim()) {
          return sendPrivateCors(req, res, 400, { error: 'Message text is required.' });
        }
        const userText = body.message.trim().slice(0, 4000);
        const creds = vaultCredsForIp();
        if (creds.provider !== 'opencode' && !creds.apiKey) {
          return sendPrivateCors(req, res, 400, {
            error: aiVault?.exists() && !vaultUnlocked
              ? 'Your encrypted vault is locked. Unlock it in Vault or Settings first.'
              : creds.provider === 'opencode-api'
                ? 'Add your OpenCode Console or Go API key (oc_sk_...) in Settings or the Encrypted Vault tab to chat.'
                : 'Add your OpenRouter API key in Settings or the Encrypted Vault tab to chat.',
            code: 'missing_api_key',
          });
        }
        const appContext = isPlainObj(body.appContext) ? body.appContext : null;
        const chartSym = appContext?.chart?.symbol || '';
        const chartTf = appContext?.chart?.tf || '';
        const history = vaultUnlocked
          ? [...aiVault.getMessages().map((m) => ({ role: m.role, content: m.content })), { role: 'user', content: userText }]
          : (Array.isArray(body.messages) ? [...body.messages, { role: 'user', content: userText }] : [{ role: 'user', content: userText }]);
        const notes = vaultUnlocked ? aiVault.getNotes() : [];
        const memoryBlock = aiMemory ? aiMemory.getCompactPromptBlock({ symbol: chartSym }) : '';
        const reply = await ai.companionChat(userKey, {
          apiKey: creds.apiKey,
          model: creds.model,
          provider: creds.provider,
          opencodeEndpoint: creds.opencodeEndpoint,
          opencodeSessionId: creds.opencodeSessionId,
          traderName: creds.traderName,
          language: creds.language,
          notes,
          memoryBlock,
          messages: history,
          appContext,
        });

        // Save rules, marked chart levels/spots, and Q&A summary into persistent memory/ folder.
        const persistedNotes = [];
        if (aiMemory) {
          aiMemory.updateProfile({ traderName: creds.traderName, language: creds.language });
          aiMemory.recordExchange({ userText, assistantText: reply.text, symbol: chartSym, tf: chartTf });
          for (const act of reply.actions || []) {
            if (act.type === 'remember_note' && act.note) aiMemory.addRule(act.note);
            if (chartSym && (act.type === 'draw_hline' || act.type === 'draw_circle' || act.type === 'draw_cross' || act.type === 'draw_arrow')) {
              aiMemory.recordLevel({ symbol: chartSym, tf: chartTf, kind: act.type.replace('draw_', ''), price: act.price, label: act.label });
            }
            if (chartSym && act.type === 'draw_zone') {
              aiMemory.recordLevel({ symbol: chartSym, tf: chartTf, kind: 'zone', price: (act.top + act.bottom) / 2, label: act.label });
            }
          }
        }
        if (vaultUnlocked) {
          for (const act of reply.actions || []) {
            if (act.type === 'remember_note' && act.note) {
              const saved = aiVault.addNote(act.note);
              if (saved) persistedNotes.push(saved);
            }
          }
          aiVault.appendMessages([
            { role: 'user', content: userText, ts: Date.now() },
            {
              role: 'assistant',
              content: reply.text,
              model: reply.model,
              ts: Date.now(),
              actions: (reply.actions || []).map((a) => ({ label: a.type.replace(/_/g, ' '), ok: true })),
            },
          ]);
        }

        return sendPrivateCors(req, res, 200, {
          ...reply,
          savedNotes: persistedNotes,
          vaultStatus: vaultStatusForIp(),
          notes: vaultUnlocked ? aiVault.getNotes() : [],
          memory: aiMemory ? aiMemory.getSnapshot() : null,
        });
      } catch (e) {
        return sendPrivateCors(req, res, e?.status || 500, {
          error: e.message || 'AI companion failed.',
          code: e.code || 'error',
        });
      }
    }

    if (sub === 'opencode/chat' && req.method === 'POST') {
      if (!aiChatLimiter.check(userKey)) {
        return sendPrivateCors(req, res, 429, { error: 'Too many AI requests. Please wait a moment and try again.' });
      }
      aiChatLimiter.hit(userKey);
      try {
        const body = await readJson(req, 4 * 1024 * 1024);
        if (!isPlainObj(body) || !Array.isArray(body.messages)) {
          return sendPrivateCors(req, res, 400, { error: 'Invalid OpenCode API request payload.' });
        }
        const out = await runOpenCodeApiChat({
          apiKey: body.apiKey,
          endpoint: body.endpoint,
          model: body.model,
          sessionId: body.sessionId,
          messages: body.messages,
          temperature: body.temperature,
          maxTokens: body.max_tokens,
        });
        return sendPrivateCors(req, res, 200, out);
      } catch (e) {
        return sendPrivateCors(req, res, e?.status || 500, {
          error: e.message || 'OpenCode API request failed.',
          code: e.code || 'error',
        });
      }
    }

    // ---- Analytics Coach routes (automatically shares encrypted vault credentials!) ----
    if (sub === 'status' && req.method === 'GET') {
      if (!ai) return sendPrivateCors(req, res, 200, { ok: false, error: 'AI service not initialized.' });
      const force = url.searchParams.get('force') === '1';
      const creds = vaultCredsForIp();
      const st = await ai.status({ force, apiKey: creds.apiKey, model: creds.model, provider: creds.provider });
      const vaultExists = Boolean(aiVault?.exists());
      if (!st.ok && vaultExists && !vaultUnlocked) {
        return sendPrivateCors(req, res, 200, {
          ...st,
          keySource: 'locked',
          vaultExists: true,
          vaultUnlocked: false,
          error: 'Unlock your encrypted vault (Atlas or Settings) to use Ask AI.',
        });
      }
      return sendPrivateCors(req, res, 200, {
        ...st,
        provider: st.provider || creds.provider || 'openrouter',
        keyless: st.keyless === true || creds.provider === 'opencode',
        keySource: creds.source || 'none',
        vaultExists,
        vaultUnlocked,
        error: st.ok
          ? null
          : creds.provider === 'opencode'
            ? (st.error || 'OpenCode CLI is not available on this server.')
            : creds.provider === 'opencode-api'
              ? 'Add your OpenCode Console or Go API key (oc_sk_...) in Settings → Atlas AI & Encrypted Vault.'
              : 'Add your OpenRouter API key in Settings → Atlas AI & Encrypted Vault.',
      });
    }

    if (sub === 'chat' && req.method === 'POST') {
      if (!ai) return sendPrivateCors(req, res, 503, { error: 'AI service not initialized.' });
      if (!aiChatLimiter.check(userKey)) {
        return sendPrivateCors(req, res, 429, { error: 'Too many AI requests. Please wait a moment and try again.' });
      }
      aiChatLimiter.hit(userKey);
      try {
        const body = await readJson(req, 4 * 1024 * 1024);
        if (!isPlainObj(body) || !Array.isArray(body.messages) || !body.messages.every((m) => isPlainObj(m))) {
          return sendPrivateCors(req, res, 400, { error: 'Invalid AI chat messages payload.' });
        }
        const creds = vaultCredsForIp();
        if (creds.provider !== 'opencode' && !creds.apiKey && aiVault?.exists() && !vaultUnlocked) {
          return sendPrivateCors(req, res, 423, { error: 'Unlock your encrypted AI vault in Atlas or Settings first.' });
        }
        const out = await ai.chat(userKey, body, {
          apiKey: creds.apiKey,
          model: creds.model,
          provider: creds.provider,
          opencodeEndpoint: creds.opencodeEndpoint,
          opencodeSessionId: creds.opencodeSessionId,
        });
        return sendPrivateCors(req, res, 200, out);
      } catch (e) {
        const status = e?.status || 500;
        return sendPrivateCors(req, res, status, { error: e.message || 'AI chat failed.', code: e.code || 'error', detail: e.detail || null });
      }
    }

    return sendPrivateCors(req, res, 404, { error: 'Not found' });
  }

  async function handle(url, req, res) {
    if (!sameOriginRequest(req)) {
      return sendPrivateCors(req, res, 403, { error: 'Forbidden' });
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeadersFor(req));
      return res.end();
    }
    if (url.pathname.startsWith('/api/auth/')) return handleAuth(url, req, res);
    if (url.pathname.startsWith('/api/state/')) return handleState(url, req, res);
    if (url.pathname === '/api/sessions' || url.pathname.startsWith('/api/sessions/')) return handleSessions(url, req, res);
    if (url.pathname === '/api/strategies' || url.pathname.startsWith('/api/strategies/')) return handleStrategies(url, req, res);
    if (url.pathname === '/api/journal' || url.pathname.startsWith('/api/journal/')) return handleJournal(url, req, res);
    if (url.pathname.startsWith('/api/trading/')) return handleTrading(url, req, res);
    if (url.pathname === '/api/ai' || url.pathname.startsWith('/api/ai/')) return handleAI(url, req, res);
    if (url.pathname === '/api/analytics' && req.method === 'GET') {
      const sess = requireAuth(req, res);
      if (!sess) return;
      const sessionId = url.searchParams.get('sessionId') || null;
      return sendPrivateCors(req, res, 200, buildPortfolioAnalytics(db, sess.user_id, { sessionId }));
    }
    return sendPrivateCors(req, res, 404, { error: 'Not found' });
  }

  return { handle };
}
