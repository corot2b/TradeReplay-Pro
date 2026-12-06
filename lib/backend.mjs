// Backend REST & sync router for TradeReplay Pro (Auth, SQLite Sync, Sessions, Journal,
// Strategies, Trading Engine, and Portfolio Analytics).

import { randomUUID } from 'node:crypto';
import {
  SESSION_TTL_MS, hashPassword, verifyPassword, generateToken, hashToken,
  readSessionToken, cookieHeader, clearCookieHeader, validateSignup,
  checkLoginLimit, noteLoginFailure, clearLoginFailures,
} from './auth.mjs';
import {
  getTradingSnapshot, placeServerOrder, closeServerPosition, cancelServerOrder,
  modifyServerOrder, setServerBracket, resetServerAccount, buildPortfolioAnalytics,
} from './trading-engine.mjs';

const JSON_TYPE = 'application/json; charset=utf-8';
const MAX_SYNC_BYTES = 8 * 1024 * 1024;

export function sameOriginRequest(req) {
  const host = String(req.headers.host || '').toLowerCase();
  if (!host) return false;
  const origin = req.headers.origin;
  if (origin) {
    try {
      if (new URL(origin).host.toLowerCase() !== host) return false;
    } catch {
      return false;
    }
  }
  const sfs = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (sfs && sfs !== 'same-origin' && sfs !== 'none') return false;
  // State-changing browser requests always carry Origin, Sec-Fetch-Site, X-TradeReplay, or Bearer token.
  if (req.method !== 'GET' && !origin && !sfs && req.headers['x-tradereplay'] !== '1' && !req.headers.authorization) {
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

export function createBackend({ db, readJson, sendPrivate, ai = null }) {
  const aiStreams = new Map(); // userId -> Set<ServerResponse>
  const broadcastAI = (userId, event, data) => {
    const set = aiStreams.get(userId);
    if (!set || !set.size) return;
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of set) {
      try { res.write(msg); } catch { set.delete(res); }
    }
  };
  const sendJsonAuth = (res, status, body, setCookie = null) => {
    const headers = { 'Content-Type': JSON_TYPE, 'Cache-Control': 'no-store' };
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
      sendPrivate(res, 401, { error: 'Authentication required' });
      return null;
    }
    return sess;
  };

  const sanitizeUser = (u) => ({
    id: u.id,
    username: u.username,
    email: u.email || null,
    displayName: u.display_name || u.username,
    createdAt: u.created_at,
  });

  async function handleAuth(url, req, res) {
    const sub = url.pathname.slice('/api/auth/'.length);

    if (sub === 'me' && req.method === 'GET') {
      const sess = authUser(req);
      if (!sess) return sendPrivate(res, 200, { authenticated: false, user: null });
      return sendPrivate(res, 200, { authenticated: true, user: sanitizeUser(sess) });
    }

    if (sub === 'logout' && req.method === 'POST') {
      const rawToken = readSessionToken(req);
      if (rawToken) db.deleteAuthSession(hashToken(rawToken));
      return sendJsonAuth(res, 200, { ok: true }, clearCookieHeader(req));
    }

    if (sub === 'signup' && req.method === 'POST') {
      const body = await readJson(req, MAX_SYNC_BYTES);
      const parsed = validateSignup(body);
      if (parsed.error) return sendPrivate(res, 400, { error: parsed.error });
      if (db.findUserByLogin(parsed.username)) {
        return sendPrivate(res, 409, { error: 'That username is already taken.' });
      }
      if (parsed.email && db.findUserByLogin(parsed.email)) {
        return sendPrivate(res, 409, { error: 'That email is already registered.' });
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
        if (body?.seed && typeof body.seed === 'object') {
          db.syncSnapshot(userId, body.seed);
        }
        return created;
      });
      const rawToken = generateToken();
      db.createAuthSession({ tokenHash: hashToken(rawToken), userId: user.id, ttlMs: SESSION_TTL_MS });
      return sendJsonAuth(
        res,
        201,
        { ok: true, user: sanitizeUser(user), token: rawToken },
        cookieHeader(rawToken, req),
      );
    }

    if (sub === 'login' && req.method === 'POST') {
      const body = await readJson(req, 32768);
      const login = String(body?.login || body?.username || body?.email || '').trim();
      const password = String(body?.password || '');
      const limitKey = `${req.socket.remoteAddress || 'local'}|${login.toLowerCase()}`;
      if (!checkLoginLimit(limitKey)) {
        return sendPrivate(res, 429, { error: 'Too many failed login attempts. Try again in a few minutes.' });
      }
      const user = db.findUserByLogin(login);
      if (!user || !verifyPassword(password, user.password_hash)) {
        noteLoginFailure(limitKey);
        return sendPrivate(res, 401, { error: 'Invalid username/email or password.' });
      }
      clearLoginFailures(limitKey);
      const rawToken = generateToken();
      db.createAuthSession({ tokenHash: hashToken(rawToken), userId: user.id, ttlMs: SESSION_TTL_MS });
      return sendJsonAuth(
        res,
        200,
        { ok: true, user: sanitizeUser(user), token: rawToken },
        cookieHeader(rawToken, req),
      );
    }

    return sendPrivate(res, 404, { error: 'Not found' });
  }

  async function handleState(url, req, res) {
    const sess = requireAuth(req, res);
    if (!sess) return;
    const sub = url.pathname.slice('/api/state/'.length);

    if (sub === 'bootstrap' && req.method === 'GET') {
      const snap = db.getBootstrap(sess.user_id);
      return sendPrivate(res, 200, {
        ...snap,
        user: sanitizeUser(snap.user || sess),
        analytics: buildPortfolioAnalytics(db, sess.user_id),
      });
    }

    if ((sub === 'sync' || sub === 'beacon') && req.method === 'POST') {
      const body = await readJson(req, MAX_SYNC_BYTES);
      db.syncSnapshot(sess.user_id, body);
      return sendPrivate(res, 200, { ok: true, savedAt: Date.now() });
    }

    return sendPrivate(res, 404, { error: 'Not found' });
  }

  async function handleSessions(url, req, res) {
    const sess = requireAuth(req, res);
    if (!sess) return;
    const rel = url.pathname.slice('/api/sessions'.length).replace(/^\/+/, '');

    if (!rel && req.method === 'GET') {
      return sendPrivate(res, 200, { sessions: db.listSessions(sess.user_id) });
    }
    if (!rel && req.method === 'POST') {
      const body = await readJson(req, 1024 * 1024);
      const name = String(body?.name || '').trim();
      if (!name) return sendPrivate(res, 400, { error: 'Session name is required.' });
      const balance = Number(body?.balance);
      if (!Number.isFinite(balance) || balance <= 0) {
        return sendPrivate(res, 400, { error: 'Starting balance must be greater than zero.' });
      }
      const created = db.upsertSession(sess.user_id, {
        ...body,
        id: body.id || `s_${randomUUID()}`,
        name: name.slice(0, 120),
        balance,
        mode: body.mode === 'prop' ? 'prop' : 'backtest',
        trades: Array.isArray(body.trades) ? body.trades : [],
        createdAt: Number(body.createdAt) || Date.now(),
        updatedAt: Date.now(),
      });
      return sendPrivate(res, 201, { ok: true, session: created });
    }
    const parts = rel.split('/');
    const id = decodeURIComponent(parts[0] || '');
    if (!id) return sendPrivate(res, 404, { error: 'Not found' });

    if (parts[1] === 'checkpoint' && req.method === 'POST') {
      const body = await readJson(req, 512 * 1024);
      const existing = db.getSession(sess.user_id, id);
      if (!existing) return sendPrivate(res, 404, { error: 'Session not found' });
      const updated = db.upsertSession(sess.user_id, { ...existing, ...body, id, updatedAt: Date.now() });
      return sendPrivate(res, 200, { ok: true, session: updated });
    }
    if (req.method === 'PATCH') {
      const body = await readJson(req, 1024 * 1024);
      const existing = db.getSession(sess.user_id, id) || { id };
      const updated = db.upsertSession(sess.user_id, { ...existing, ...body, id, updatedAt: Date.now() });
      return sendPrivate(res, 200, { ok: true, session: updated });
    }
    if (req.method === 'DELETE') {
      const deleted = db.deleteSession(sess.user_id, id);
      return sendPrivate(res, deleted ? 200 : 404, deleted ? { ok: true } : { error: 'Session not found' });
    }
    return sendPrivate(res, 404, { error: 'Not found' });
  }

  async function handleStrategies(url, req, res) {
    const sess = requireAuth(req, res);
    if (!sess) return;
    const id = decodeURIComponent(url.pathname.slice('/api/strategies'.length).replace(/^\/+/, ''));
    if (!id && req.method === 'GET') {
      return sendPrivate(res, 200, { strategies: db.listStrategies(sess.user_id) });
    }
    if (!id && req.method === 'POST') {
      const body = await readJson(req, 65536);
      const name = String(body?.name || '').trim();
      if (!name) return sendPrivate(res, 400, { error: 'Strategy name is required.' });
      const saved = db.upsertStrategy(sess.user_id, { id: body.id || `st_${randomUUID()}`, name, rules: body.rules || '' });
      return sendPrivate(res, 201, { ok: true, strategy: saved });
    }
    if (id && req.method === 'DELETE') {
      const ok = db.deleteStrategy(sess.user_id, id);
      return sendPrivate(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'Strategy not found' });
    }
    return sendPrivate(res, 404, { error: 'Not found' });
  }

  async function handleJournal(url, req, res) {
    const sess = requireAuth(req, res);
    if (!sess) return;
    const id = decodeURIComponent(url.pathname.slice('/api/journal'.length).replace(/^\/+/, ''));
    if (!id && req.method === 'GET') {
      return sendPrivate(res, 200, { journal: db.listJournal(sess.user_id) });
    }
    if (!id && req.method === 'POST') {
      const body = await readJson(req, 256 * 1024);
      const entry = db.upsertJournal(sess.user_id, { ...body, id: body.id || `j_${Date.now()}_${randomUUID().slice(0, 6)}` });
      return sendPrivate(res, 201, { ok: true, entry });
    }
    if (id && req.method === 'PATCH') {
      const body = await readJson(req, 256 * 1024);
      const existing = db.listJournal(sess.user_id).find((x) => x.id === id) || { id };
      const entry = db.upsertJournal(sess.user_id, { ...existing, ...body, id });
      return sendPrivate(res, 200, { ok: true, entry });
    }
    if (id && req.method === 'DELETE') {
      const ok = db.deleteJournal(sess.user_id, id);
      return sendPrivate(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'Entry not found' });
    }
    return sendPrivate(res, 404, { error: 'Not found' });
  }

  async function handleTrading(url, req, res) {
    const sess = requireAuth(req, res);
    if (!sess) return;
    const sub = url.pathname.slice('/api/trading/'.length);
    const scope = String(url.searchParams.get('scope') || 'live');

    if (sub === 'state' && req.method === 'GET') {
      return sendPrivate(res, 200, getTradingSnapshot(db, sess.user_id, scope));
    }
    if (sub === 'executions' && req.method === 'GET') {
      const limit = Number(url.searchParams.get('limit')) || 200;
      return sendPrivate(res, 200, { executions: db.listExecutions(sess.user_id, limit) });
    }
    if (req.method !== 'POST') return sendPrivate(res, 405, { error: 'Method not allowed' });

    const body = await readJson(req, 256 * 1024);
    const bodyScope = String(body?.scope || scope || 'live');
    const at = { price: body?.atPrice ?? body?.marketPrice, time: body?.time };

    if (sub === 'order') {
      const out = placeServerOrder(db, sess.user_id, bodyScope, body.order || body, at, body.leverage);
      return sendPrivate(res, out.ok ? 200 : 400, out);
    }
    if (sub === 'close') {
      const out = closeServerPosition(db, sess.user_id, bodyScope, body.symbol, at);
      return sendPrivate(res, out.ok ? 200 : 400, out);
    }
    if (sub === 'cancel') {
      const out = cancelServerOrder(db, sess.user_id, bodyScope, body.id);
      return sendPrivate(res, out.ok ? 200 : 400, out);
    }
    if (sub === 'modify') {
      const out = modifyServerOrder(db, sess.user_id, bodyScope, body.id, body.changes, at, body.leverage);
      return sendPrivate(res, out.ok ? 200 : 400, out);
    }
    if (sub === 'bracket') {
      const out = setServerBracket(db, sess.user_id, bodyScope, body);
      return sendPrivate(res, out.ok ? 200 : 400, out);
    }
    if (sub === 'reset') {
      const out = resetServerAccount(db, sess.user_id, bodyScope, body.settings || {});
      return sendPrivate(res, 200, out);
    }
    return sendPrivate(res, 404, { error: 'Not found' });
  }

  async function handleAI(url, req, res) {
    const sub = url.pathname.slice('/api/ai'.length).replace(/^\/+/, '');
    const sess = authUser(req);
    const userKey = sess?.user_id || req.socket.remoteAddress || 'local';

    if (sub === 'status' && req.method === 'GET') {
      if (!ai) return sendPrivate(res, 200, { ok: false, error: 'AI service not initialized.' });
      const force = url.searchParams.get('force') === '1';
      return sendPrivate(res, 200, await ai.status({ force }));
    }

    if (sub === 'chat' && req.method === 'POST') {
      if (!ai) return sendPrivate(res, 503, { error: 'AI service not initialized.' });
      try {
        const body = await readJson(req, 4 * 1024 * 1024);
        const out = await ai.chat(userKey, body);
        return sendPrivate(res, 200, out);
      } catch (e) {
        const status = e?.status || 500;
        return sendPrivate(res, status, { error: e.message || 'AI chat failed.', code: e.code || 'error', detail: e.detail || null });
      }
    }

    return sendPrivate(res, 404, { error: 'Not found' });
  }

  async function handle(url, req, res) {
    if (!sameOriginRequest(req)) {
      return sendPrivate(res, 403, { error: 'Forbidden' });
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-TradeReplay, Authorization',
      });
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
      return sendPrivate(res, 200, buildPortfolioAnalytics(db, sess.user_id, { sessionId }));
    }
    return sendPrivate(res, 404, { error: 'Not found' });
  }

  return { handle };
}
