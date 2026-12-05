// Frontend authentication gate, SQLite backend state hydration, incremental sync,
// server-backed trading actions, and zero-loss fast-quit sendBeacon/keepalive flushing.

import { apiUrl, dataMode } from './env.js';
import { esc, runFlushHooks } from './util.js';

const LOCAL_ONLY_KEYS = new Set(['tradereplay.apiBase', 'tradereplay.lang', 'tradereplay.activeUser', 'tradereplay.hadAccount']);
const UNSYNCED_PREFIX = 'tradereplay.unsynced_';
const FAST_KEYS = new Set(['paper', 'sessions', 'journal', 'strategies', 'alerts', 'scripts', 'orderTags', 'chartSettingsTemplates']);
const isLocalOnlyKey = (k) => !k || LOCAL_ONLY_KEYS.has(k) || k.startsWith(UNSYNCED_PREFIX);

let currentUser = null;
let serverEnabled = false;
let initialized = false;

const dirtyKv = new Map();
const deletedKv = new Set();
let dirtyStructured = {}; // { sessions?, strategies?, journal?, paper?: { live?, ... } }
let syncTimer = null;
let inflight = null;
let inFlushHooks = false;
let resyncPending = false;
let syncGen = 0;

function unsyncedKey(userId = currentUser?.id) {
  return userId ? `${UNSYNCED_PREFIX}${userId}` : null;
}

function readUnsynced(userId = currentUser?.id) {
  const k = unsyncedKey(userId);
  if (!k) return { kv: {}, structured: {} };
  try {
    const parsed = JSON.parse(localStorage.getItem(k) || 'null');
    return {
      kv: parsed?.kv && typeof parsed.kv === 'object' ? { ...parsed.kv } : {},
      structured: parsed?.structured && typeof parsed.structured === 'object' ? { ...parsed.structured } : {},
    };
  } catch {
    return { kv: {}, structured: {} };
  }
}

function writeUnsynced(state, userId = currentUser?.id) {
  const k = unsyncedKey(userId);
  if (!k) return;
  const hasKv = Object.keys(state.kv || {}).length > 0;
  const hasStruct = Object.keys(state.structured || {}).length > 0;
  try {
    if (hasKv || hasStruct) localStorage.setItem(k, JSON.stringify(state));
    else localStorage.removeItem(k);
  } catch {}
}

function markUnsynced(kind, key, gen) {
  if (!currentUser?.id) return;
  const state = readUnsynced(currentUser.id);
  if (kind === 'kv') state.kv[key] = gen;
  else state.structured[key] = gen;
  writeUnsynced(state, currentUser.id);
}

function clearConfirmedUnsynced(sentKvGens, sentStructGens, userId = currentUser?.id) {
  if (!userId) return;
  const state = readUnsynced(userId);
  for (const [k, gen] of Object.entries(sentKvGens || {})) {
    if ((state.kv[k] || 0) <= gen) delete state.kv[k];
  }
  for (const [k, gen] of Object.entries(sentStructGens || {})) {
    if ((state.structured[k] || 0) <= gen) delete state.structured[k];
  }
  writeUnsynced(state, userId);
}

function hasGuestData() {
  if (localStorage.getItem('tradereplay.activeUser') || localStorage.getItem('tradereplay.hadAccount')) return false;
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k?.startsWith('tradereplay.') || isLocalOnlyKey(k)) continue;
    if (k === 'tradereplay.sessions' || k === 'tradereplay.journal' || k === 'tradereplay.paper' || k.startsWith('tradereplay.drawings.')) {
      return true;
    }
  }
  return false;
}

function collectLocalSeed() {
  const seed = { kv: {}, paper: {} };
  for (let i = 0; i < localStorage.length; i++) {
    const full = localStorage.key(i);
    if (!full?.startsWith('tradereplay.') || isLocalOnlyKey(full)) continue;
    const raw = localStorage.getItem(full);
    let parsed;
    try { parsed = JSON.parse(raw); } catch { parsed = raw; }
    const key = full.slice('tradereplay.'.length);
    if (key === 'sessions') seed.sessions = Array.isArray(parsed) ? parsed : [];
    else if (key === 'strategies') seed.strategies = Array.isArray(parsed) ? parsed : [];
    else if (key === 'journal') seed.journal = Array.isArray(parsed) ? parsed : [];
    else if (key === 'paper' && parsed && typeof parsed === 'object') seed.paper.live = parsed;
    else if (key.startsWith('replayPaper_') && parsed && typeof parsed === 'object') seed.paper[`replay:${key.slice(12)}`] = parsed;
    else seed.kv[key] = parsed;
  }
  return seed;
}

function clearAccountStorage() {
  const toRemove = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith('tradereplay.') && !isLocalOnlyKey(k)) {
      toRemove.push(k);
    }
  }
  for (const k of toRemove) localStorage.removeItem(k);
}

function snapshotLocalUnsynced(userId) {
  const prevId = localStorage.getItem('tradereplay.activeUser');
  if (!userId || prevId !== userId) return null;
  const ledger = readUnsynced(userId);
  const kvKeys = Object.keys(ledger.kv);
  const structKeys = Object.keys(ledger.structured);
  if (!kvKeys.length && !structKeys.length) return null;
  const out = { kv: {}, structured: {}, paper: {} };
  for (const k of kvKeys) {
    out.kv[k] = localStorage.getItem(`tradereplay.${k}`);
  }
  for (const s of structKeys) {
    if (s === 'paper') {
      const liveRaw = localStorage.getItem('tradereplay.paper');
      if (liveRaw != null) out.paper.live = liveRaw;
      for (let i = 0; i < localStorage.length; i++) {
        const lk = localStorage.key(i);
        if (lk?.startsWith('tradereplay.replayPaper_')) {
          out.paper[`replay:${lk.slice('tradereplay.replayPaper_'.length)}`] = localStorage.getItem(lk);
        }
      }
    } else {
      const raw = localStorage.getItem(`tradereplay.${s}`);
      if (raw != null) out.structured[s] = raw;
    }
  }
  return out;
}

function hydrateLocalFromBootstrap(snap) {
  const savedUnsynced = snapshotLocalUnsynced(snap?.user?.id);
  clearAccountStorage();
  if (snap?.user?.id) {
    localStorage.setItem('tradereplay.activeUser', snap.user.id);
    localStorage.setItem('tradereplay.hadAccount', '1');
  }
  const put = (key, val) => {
    try {
      localStorage.setItem(`tradereplay.${key}`, typeof val === 'string' && key === 'chartMode' ? val : JSON.stringify(val));
    } catch {}
  };
  if (snap?.kv && typeof snap.kv === 'object') {
    for (const [k, v] of Object.entries(snap.kv)) {
      if (k === 'chartMode' && typeof v === 'string') {
        localStorage.setItem('tradereplay.chartMode', v);
        localStorage.setItem('tradereplay.mt5Mode', v);
      } else {
        put(k, v);
      }
    }
  }
  if (Array.isArray(snap?.sessions) && snap.sessions.length) put('sessions', snap.sessions);
  if (Array.isArray(snap?.strategies) && snap.strategies.length) put('strategies', snap.strategies);
  if (Array.isArray(snap?.journal)) put('journal', snap.journal);
  if (snap?.paper && typeof snap.paper === 'object') {
    if (snap.paper.live) put('paper', snap.paper.live);
    for (const [scope, st] of Object.entries(snap.paper)) {
      if (scope.startsWith('replay:') && st) put(`replayPaper_${scope.slice(7)}`, st);
    }
  }
  // Restore any local changes that had not finished syncing to SQLite before page reload/close.
  let restoredAny = false;
  if (savedUnsynced) {
    for (const [k, raw] of Object.entries(savedUnsynced.kv)) {
      restoredAny = true;
      if (raw == null) {
        localStorage.removeItem(`tradereplay.${k}`);
        deletedKv.add(k);
        dirtyKv.delete(k);
      } else {
        localStorage.setItem(`tradereplay.${k}`, raw);
        try { dirtyKv.set(k, k === 'chartMode' ? raw : JSON.parse(raw)); } catch { dirtyKv.set(k, raw); }
        deletedKv.delete(k);
      }
    }
    for (const [field, raw] of Object.entries(savedUnsynced.structured)) {
      restoredAny = true;
      localStorage.setItem(`tradereplay.${field}`, raw);
      try {
        const val = JSON.parse(raw);
        dirtyStructured[field] = Array.isArray(val) ? val : [];
      } catch {}
    }
    for (const [scope, raw] of Object.entries(savedUnsynced.paper)) {
      if (raw == null) continue;
      restoredAny = true;
      const lk = scope === 'live' ? 'tradereplay.paper' : `tradereplay.replayPaper_${scope.slice(7)}`;
      localStorage.setItem(lk, raw);
      try {
        const val = JSON.parse(raw);
        if (val && typeof val === 'object') (dirtyStructured.paper ??= {})[scope] = val;
      } catch {}
    }
  }
  // Apply hydrated theme immediately before app modules build DOM.
  try {
    const theme = JSON.parse(localStorage.getItem('tradereplay.theme') || 'null');
    if (theme === 'light') document.documentElement.dataset.theme = 'light';
    else document.documentElement.removeAttribute('data-theme');
  } catch {}
  return restoredAny;
}

async function jsonReq(path, { method = 'GET', body, keepalive = false } = {}) {
  const res = await fetch(apiUrl(path), {
    method,
    credentials: 'same-origin',
    keepalive,
    cache: 'no-store',
    headers: {
      'X-TradeReplay': '1',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

function buildPendingPayload() {
  const payload = {};
  let hasAnything = false;
  if (dirtyKv.size) {
    payload.kv = Object.fromEntries(dirtyKv.entries());
    hasAnything = true;
  }
  if (deletedKv.size) {
    payload.deletedKeys = [...deletedKv];
    hasAnything = true;
  }
  for (const field of ['sessions', 'strategies', 'journal']) {
    if (field in dirtyStructured) {
      payload[field] = dirtyStructured[field];
      hasAnything = true;
    }
  }
  if (dirtyStructured.paper && Object.keys(dirtyStructured.paper).length) {
    payload.paper = { ...dirtyStructured.paper };
    hasAnything = true;
  }
  return hasAnything ? payload : null;
}

function clearPendingState() {
  dirtyKv.clear();
  deletedKv.clear();
  dirtyStructured = {};
}

function restoreFailedSync(payload) {
  if (!payload) return;
  if (payload.kv) {
    for (const [k, v] of Object.entries(payload.kv)) {
      if (!dirtyKv.has(k) && !deletedKv.has(k)) dirtyKv.set(k, v);
    }
  }
  if (Array.isArray(payload.deletedKeys)) {
    for (const k of payload.deletedKeys) {
      if (!dirtyKv.has(k)) deletedKv.add(k);
    }
  }
  for (const field of ['sessions', 'strategies', 'journal']) {
    if (field in payload && !(field in dirtyStructured)) dirtyStructured[field] = payload[field];
  }
  if (payload.paper) {
    for (const [scope, st] of Object.entries(payload.paper)) {
      if (!dirtyStructured.paper?.[scope]) (dirtyStructured.paper ??= {})[scope] = st;
    }
  }
}

export function queueKeyChange(fullKey, value) {
  if (!serverEnabled || !currentUser) return;
  if (!fullKey?.startsWith('tradereplay.') || isLocalOnlyKey(fullKey)) return;
  const key = fullKey.slice('tradereplay.'.length);
  const gen = ++syncGen;

  if (key === 'sessions') {
    dirtyStructured.sessions = Array.isArray(value) ? value : [];
    markUnsynced('structured', 'sessions', gen);
  } else if (key === 'strategies') {
    dirtyStructured.strategies = Array.isArray(value) ? value : [];
    markUnsynced('structured', 'strategies', gen);
  } else if (key === 'journal') {
    dirtyStructured.journal = Array.isArray(value) ? value : [];
    markUnsynced('structured', 'journal', gen);
  } else if (key === 'paper' && value && typeof value === 'object') {
    (dirtyStructured.paper ??= {}).live = value;
    markUnsynced('structured', 'paper', gen);
  } else if (key.startsWith('replayPaper_') && value && typeof value === 'object') {
    (dirtyStructured.paper ??= {})[`replay:${key.slice(12)}`] = value;
    markUnsynced('structured', 'paper', gen);
  } else {
    deletedKv.delete(key);
    dirtyKv.set(key, value);
    markUnsynced('kv', key, gen);
  }

  if (inFlushHooks) return;
  const delay = key.startsWith('drawings.') ? 15 : FAST_KEYS.has(key) ? 35 : 150;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => { flushBackendSync(); }, delay);
}

export async function flushBackendSync({ beacon = false, quit = beacon } = {}) {
  clearTimeout(syncTimer);
  syncTimer = null;
  if (!serverEnabled || !currentUser) return true;
  if (inflight && !beacon) {
    resyncPending = true;
    return inflight;
  }

  // Flush all client-side debounced writers without triggering recursive sync timers.
  inFlushHooks = true;
  try {
    runFlushHooks({ quit });
  } finally {
    inFlushHooks = false;
  }

  const payload = buildPendingPayload();
  if (!payload) return true;

  const sentKvGens = {};
  const sentStructGens = {};
  const ledger = readUnsynced(currentUser.id);
  for (const k of Object.keys(payload.kv || {})) sentKvGens[k] = ledger.kv[k] ?? syncGen;
  for (const k of payload.deletedKeys || []) sentKvGens[k] = ledger.kv[k] ?? syncGen;
  for (const k of ['sessions', 'strategies', 'journal', 'paper']) {
    if (k in payload) sentStructGens[k] = ledger.structured[k] ?? syncGen;
  }

  const json = JSON.stringify(payload);
  clearPendingState();

  if (beacon && typeof navigator?.sendBeacon === 'function') {
    // Keep unsynced ledger intact for beacon writes in case reload's bootstrap races ahead of beacon delivery.
    const ok = navigator.sendBeacon(apiUrl('api/state/sync'), new Blob([json], { type: 'application/json' }));
    if (ok) return true;
  }

  const reqUserId = currentUser.id;
  const run = (async () => {
    try {
      const res = await fetch(apiUrl('api/state/sync'), {
        method: 'POST',
        credentials: 'same-origin',
        keepalive: true,
        headers: { 'Content-Type': 'application/json', 'X-TradeReplay': '1' },
        body: json,
      });
      if (res.ok) {
        clearConfirmedUnsynced(sentKvGens, sentStructGens, reqUserId);
        return true;
      }
      restoreFailedSync(payload);
      return false;
    } catch {
      restoreFailedSync(payload);
      return false;
    } finally {
      inflight = null;
      if (resyncPending || dirtyKv.size || deletedKv.size || Object.keys(dirtyStructured).length) {
        resyncPending = false;
        clearTimeout(syncTimer);
        syncTimer = setTimeout(() => { flushBackendSync(); }, 35);
      }
    }
  })();
  inflight = run;
  return run;
}

function showAuthGate() {
  return new Promise((resolve) => {
    document.querySelector('#auth-overlay')?.remove();
    const wrap = document.createElement('section');
    wrap.id = 'auth-overlay';
    wrap.className = 'auth-overlay';
    wrap.setAttribute('aria-label', 'Sign in to TradeReplay Pro');
    let mode = 'login';

    const render = (errMsg = '') => {
      wrap.innerHTML = `
        <div class="auth-card" role="dialog" aria-modal="true" aria-labelledby="auth-title">
          <div class="auth-brand">
            <img src="logo-full.png" alt="" class="auth-logo" width="170" height="91">
            <span id="auth-title" class="auth-title-sr">TradeReplay Pro</span>
          </div>
          <p class="auth-sub">${mode === 'login' ? 'Sign in to load your saved charts, drawings, sessions and trades.' : 'Create an account to save all charts, sessions and trades to SQLite.'}</p>
          <div class="auth-tabs" role="tablist">
            <button type="button" data-auth-tab="login" class="${mode === 'login' ? 'on' : ''}">Log in</button>
            <button type="button" data-auth-tab="signup" class="${mode === 'signup' ? 'on' : ''}">Create account</button>
          </div>
          <form class="auth-form" novalidate>
            <label class="auth-field">
              <span>${mode === 'login' ? 'Username or email' : 'Username'}</span>
              <input name="username" type="text" autocomplete="username" required placeholder="${mode === 'login' ? 'trader1 or you@mail.com' : 'trader1'}">
            </label>
            <label class="auth-field" ${mode === 'login' ? 'hidden' : ''}>
              <span>Email (optional)</span>
              <input name="email" type="email" autocomplete="email" placeholder="you@example.com">
            </label>
            <label class="auth-field" ${mode === 'login' ? 'hidden' : ''}>
              <span>Display name (optional)</span>
              <input name="displayName" type="text" autocomplete="name" placeholder="CoRoT2b Trader">
            </label>
            <label class="auth-field">
              <span>Password</span>
              <div class="auth-pw-wrap">
                <input name="password" type="password" autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}" required placeholder="${mode === 'login' ? 'Enter password' : 'At least 6 characters'}">
                <button type="button" class="auth-pw-toggle" data-pw-toggle>Show</button>
              </div>
            </label>
            <p class="auth-error" role="alert" ${errMsg ? '' : 'hidden'}>${esc(errMsg)}</p>
            <button type="submit" class="auth-submit">${mode === 'login' ? 'Log in' : 'Create account'}</button>
          </form>
          <div class="auth-foot">Everything syncs automatically to the server database, including instant save when closing the page.</div>
        </div>`;

      const form = wrap.querySelector('.auth-form');
      const userInp = form.elements.username;
      const errEl = wrap.querySelector('.auth-error');
      const submitBtn = wrap.querySelector('.auth-submit');

      wrap.querySelectorAll('[data-auth-tab]').forEach((b) => {
        b.addEventListener('click', () => { mode = b.dataset.authTab; render(''); });
      });
      wrap.querySelector('[data-pw-toggle]')?.addEventListener('click', (e) => {
        const pw = form.elements.password;
        const show = pw.type === 'password';
        pw.type = show ? 'text' : 'password';
        e.currentTarget.textContent = show ? 'Hide' : 'Show';
      });
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        errEl.hidden = true;
        const username = form.elements.username.value.trim();
        const password = form.elements.password.value;
        const email = form.elements.email.value.trim();
        const displayName = form.elements.displayName.value.trim();
        if (!username || !password) {
          errEl.textContent = 'Please enter your username and password.';
          errEl.hidden = false;
          return;
        }
        submitBtn.disabled = true;
        submitBtn.textContent = mode === 'login' ? 'Signing in...' : 'Creating account...';
        try {
          const endpoint = mode === 'login' ? 'api/auth/login' : 'api/auth/signup';
          const body = mode === 'login'
            ? { login: username, password }
            : { username, email: email || undefined, displayName: displayName || undefined, password, ...(hasGuestData() ? { seed: collectLocalSeed() } : {}) };
          const res = await jsonReq(endpoint, { method: 'POST', body });
          if (!res.ok) {
            errEl.textContent = res.data?.error || 'Authentication failed.';
            errEl.hidden = false;
            submitBtn.disabled = false;
            submitBtn.textContent = mode === 'login' ? 'Log in' : 'Create account';
            return;
          }
          wrap.remove();
          resolve(res.data.user);
        } catch {
          errEl.textContent = 'Could not reach the TradeReplay server.';
          errEl.hidden = false;
          submitBtn.disabled = false;
          submitBtn.textContent = mode === 'login' ? 'Log in' : 'Create account';
        }
      });
      userInp?.focus();
    };

    document.body.append(wrap);
    render();
  });
}

function attachQuitFlushListeners() {
  if (globalThis.__trFlushBound) return;
  globalThis.__trFlushBound = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushBackendSync({ beacon: true });
  });
  window.addEventListener('pagehide', () => flushBackendSync({ beacon: true }));
  window.addEventListener('beforeunload', () => flushBackendSync({ beacon: true }));
}

export async function bootstrapBackend() {
  if (initialized) return currentUser;
  initialized = true;
  const mode = await dataMode();
  if (mode !== 'server') return null;

  serverEnabled = true;
  const me = await jsonReq('api/auth/me');
  if (!me.ok || !me.data?.authenticated) {
    currentUser = await showAuthGate();
  } else {
    currentUser = me.data.user;
  }

  const boot = await jsonReq('api/state/bootstrap');
  let restoredUnsynced = false;
  if (boot.ok && boot.data?.user) {
    currentUser = boot.data.user;
    restoredUnsynced = hydrateLocalFromBootstrap(boot.data);
  }

  globalThis.__trSyncWrite = (fullKey, val) => queueKeyChange(fullKey, val);
  attachQuitFlushListeners();
  if (restoredUnsynced) flushBackendSync();
  return currentUser;
}

export const getCurrentUser = () => currentUser;
export const isBackendActive = () => serverEnabled && !!currentUser;

export async function logoutAccount() {
  const uid = currentUser?.id;
  await flushBackendSync({ beacon: false, quit: true });
  globalThis.__trLoggingOut = true;
  clearTimeout(syncTimer);
  clearPendingState();
  if (serverEnabled) {
    try { await jsonReq('api/auth/logout', { method: 'POST', body: {} }); } catch {}
  }
  currentUser = null;
  clearAccountStorage();
  if (uid) localStorage.removeItem(unsyncedKey(uid));
  localStorage.removeItem('tradereplay.activeUser');
  try { history.replaceState(null, '', location.pathname + location.search); } catch {}
  location.reload();
}

export async function backendTradingCall(action, body) {
  if (!isBackendActive()) return null;
  try {
    const res = await jsonReq(`api/trading/${action}`, { method: 'POST', body, keepalive: true });
    return res.data;
  } catch {
    return null;
  }
}

export async function fetchBackendAnalytics(sessionId = null) {
  if (!isBackendActive()) return null;
  try {
    const q = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : '';
    const res = await jsonReq(`api/analytics${q}`);
    return res.ok ? res.data : null;
  } catch {
    return null;
  }
}
