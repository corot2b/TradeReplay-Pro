// Frontend authentication gate, SQLite backend state hydration, incremental sync,
// server-backed trading actions, and zero-loss fast-quit sendBeacon/keepalive flushing.

import { apiUrl, dataMode, effectiveApiBase, isRemoteServer, reprobeDataMode, settings } from './env.js';
import { esc, runFlushHooks } from './util.js';

const AUTH_TOKEN_KEY = 'tradereplay.authToken';
const AUTH_BASE_KEY = 'tradereplay.authBase';
const SKIP_AUTH_KEY = 'tradereplay.skipAuth';
const LOCAL_ONLY_KEYS = new Set([
  'tradereplay.apiBase', 'tradereplay.lang', 'tradereplay.activeUser', 'tradereplay.hadAccount',
  AUTH_TOKEN_KEY, AUTH_BASE_KEY,
]);
const UNSYNCED_PREFIX = 'tradereplay.unsynced_';
const FAST_KEYS = new Set(['paper', 'sessions', 'journal', 'strategies', 'alerts', 'scripts', 'orderTags', 'chartSettingsTemplates']);
const isLocalOnlyKey = (k) => !k || LOCAL_ONLY_KEYS.has(k) || k.startsWith(UNSYNCED_PREFIX);

function normBase(base) {
  return String(base || '').replace('://127.0.0.1:', '://localhost:');
}

function readAuthToken() {
  try {
    const base = normBase(effectiveApiBase());
    const savedBase = localStorage.getItem(AUTH_BASE_KEY) || '';
    if (savedBase !== base) return '';
    return localStorage.getItem(AUTH_TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

function saveAuthToken(token) {
  try {
    if (token) {
      localStorage.setItem(AUTH_TOKEN_KEY, token);
      localStorage.setItem(AUTH_BASE_KEY, normBase(effectiveApiBase()));
    } else {
      localStorage.removeItem(AUTH_TOKEN_KEY);
      localStorage.removeItem(AUTH_BASE_KEY);
    }
  } catch {}
}

export function getAuthHeaders() {
  const tok = readAuthToken();
  return {
    'X-TradeReplay': '1',
    ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
  };
}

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
    credentials: isRemoteServer() ? 'omit' : 'same-origin',
    keepalive,
    cache: 'no-store',
    headers: {
      ...getAuthHeaders(),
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

  if (beacon && !isRemoteServer() && typeof navigator?.sendBeacon === 'function') {
    // Keep unsynced ledger intact for beacon writes in case reload's bootstrap races ahead of beacon delivery.
    const ok = navigator.sendBeacon(apiUrl('api/state/sync'), new Blob([json], { type: 'application/json' }));
    if (ok) return true;
  }

  const reqUserId = currentUser.id;
  const run = (async () => {
    try {
      const res = await fetch(apiUrl('api/state/sync'), {
        method: 'POST',
        credentials: isRemoteServer() ? 'omit' : 'same-origin',
        keepalive: true,
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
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

function showAuthGate({ remoteServer = false, baseUrl = '', serverOffline = false } = {}) {
  return new Promise((resolve) => {
    document.querySelector('#auth-overlay')?.remove();
    const wrap = document.createElement('section');
    wrap.id = 'auth-overlay';
    wrap.className = 'auth-overlay';
    wrap.setAttribute('aria-label', 'Sign in to TradeReplay Pro');
    let mode = 'login';
    let offline = Boolean(serverOffline);
    let activeBase = baseUrl || settings.apiBase.trim() || 'http://127.0.0.1:5173';
    const guestDataPresent = hasGuestData();

    const render = (errMsg = '') => {
      if (offline) {
        wrap.innerHTML = `
          <div class="auth-card" role="dialog" aria-modal="true" aria-labelledby="auth-title">
            <div class="auth-brand">
              <img src="logo-full.png" alt="" class="auth-logo" width="170" height="91">
              <span id="auth-title" class="auth-title-sr">TradeReplay Pro</span>
            </div>
            <p class="auth-sub">To log in and sync your charts, sessions, drawings and trades between GitHub and localhost, start your local server (<code>bash start.sh</code>) or enter its URL below.</p>
            <form class="auth-form auth-connect-form" novalidate>
              <label class="auth-field">
                <span>Local / Remote Server URL</span>
                <input name="serverUrl" type="url" required value="${esc(activeBase)}" placeholder="http://127.0.0.1:5173">
              </label>
              <p class="auth-error" role="alert" ${errMsg ? '' : 'hidden'}>${esc(errMsg)}</p>
              <button type="submit" class="auth-submit">Connect &amp; Log in</button>
              <button type="button" class="auth-skip-btn" data-auth-skip>Stay in offline browser mode</button>
            </form>
            <div class="auth-foot">When running offline without a server, your data saves only to this browser's localStorage.</div>
          </div>`;

        const cForm = wrap.querySelector('.auth-connect-form');
        const cErr = wrap.querySelector('.auth-error');
        const cBtn = wrap.querySelector('.auth-submit');
        wrap.querySelector('[data-auth-skip]')?.addEventListener('click', () => {
          try { sessionStorage.setItem(SKIP_AUTH_KEY, '1'); } catch {}
          wrap.remove();
          resolve(null);
        });
        cForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          cErr.hidden = true;
          const nextUrl = cForm.elements.serverUrl.value.trim().replace(/\/+$/, '');
          activeBase = nextUrl || 'http://127.0.0.1:5173';
          if (nextUrl && nextUrl !== 'http://127.0.0.1:5173' && nextUrl !== 'http://localhost:5173') {
            settings.set('apiBase', nextUrl);
          } else {
            settings.set('apiBase', '');
          }
          cBtn.disabled = true;
          cBtn.textContent = 'Connecting...';
          const probed = await reprobeDataMode();
          if (probed === 'server') {
            offline = false;
            remoteServer = isRemoteServer();
            activeBase = effectiveApiBase() || activeBase;
            try {
              const me = await jsonReq('api/auth/me');
              if (me.ok && me.data?.authenticated) {
                wrap.remove();
                resolve(me.data.user);
                return;
              }
            } catch {}
            render('');
          } else {
            cErr.textContent = `Could not reach TradeReplay server at ${activeBase}. Start it with "bash start.sh" or verify Server URL.`;
            cErr.hidden = false;
            cBtn.disabled = false;
            cBtn.textContent = 'Connect & Log in';
          }
        });
        return;
      }

      wrap.innerHTML = `
        <div class="auth-card" role="dialog" aria-modal="true" aria-labelledby="auth-title">
          <div class="auth-brand">
            <img src="logo-full.png" alt="" class="auth-logo" width="170" height="91">
            <span id="auth-title" class="auth-title-sr">TradeReplay Pro</span>
          </div>
          ${remoteServer ? `<div class="auth-server-pill">Server connected: <b>${esc(activeBase)}</b></div>` : ''}
          <p class="auth-sub">${mode === 'login' ? 'Sign in to sync your saved charts, drawings, sessions and trades between GitHub and localhost.' : 'Create an account to save all charts, sessions and trades to SQLite.'}</p>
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
            ${mode === 'login' && guestDataPresent ? `<label class="auth-merge-chk"><input type="checkbox" name="mergeGuest" checked><span>Keep &amp; merge this browser's existing sessions, trades &amp; drawings into account</span></label>` : ''}
            <p class="auth-error" role="alert" ${errMsg ? '' : 'hidden'}>${esc(errMsg)}</p>
            <button type="submit" class="auth-submit">${mode === 'login' ? 'Log in' : 'Create account'}</button>
            ${remoteServer ? `<button type="button" class="auth-skip-btn" data-auth-skip>Continue with browser storage only (skip sync)</button>` : ''}
          </form>
          <div class="auth-foot">Everything syncs automatically to your SQLite database, including instant save when closing the page.</div>
        </div>`;

      const form = wrap.querySelector('.auth-form');
      const userInp = form.elements.username;
      const errEl = wrap.querySelector('.auth-error');
      const submitBtn = wrap.querySelector('.auth-submit');

      wrap.querySelectorAll('[data-auth-tab]').forEach((b) => {
        b.addEventListener('click', () => { mode = b.dataset.authTab; render(''); });
      });
      wrap.querySelector('[data-auth-skip]')?.addEventListener('click', () => {
        try { sessionStorage.setItem(SKIP_AUTH_KEY, '1'); } catch {}
        wrap.remove();
        resolve(null);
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
        const mergeGuest = Boolean(form.elements.mergeGuest?.checked);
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
            ? { login: username, password, ...(mergeGuest && guestDataPresent ? { mergeSeed: collectLocalSeed() } : {}) }
            : { username, email: email || undefined, displayName: displayName || undefined, password, ...(guestDataPresent ? { seed: collectLocalSeed() } : {}) };
          const res = await jsonReq(endpoint, { method: 'POST', body });
          if (!res.ok) {
            errEl.textContent = res.data?.error || 'Authentication failed.';
            errEl.hidden = false;
            submitBtn.disabled = false;
            submitBtn.textContent = mode === 'login' ? 'Log in' : 'Create account';
            return;
          }
          try { sessionStorage.removeItem(SKIP_AUTH_KEY); } catch {}
          if (res.data?.token) saveAuthToken(res.data.token);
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
  const remote = isRemoteServer();
  const baseUrl = effectiveApiBase();
  const me = await jsonReq('api/auth/me');
  if (!me.ok || !me.data?.authenticated) {
    if (readAuthToken()) saveAuthToken('');
    let skipped = false;
    try { skipped = sessionStorage.getItem(SKIP_AUTH_KEY) === '1'; } catch {}
    if (remote && skipped) {
      serverEnabled = false;
      return null;
    }
    currentUser = await showAuthGate({ remoteServer: remote, baseUrl });
    if (!currentUser) {
      serverEnabled = false;
      return null;
    }
  } else {
    currentUser = me.data.user;
  }

  const boot = await jsonReq('api/state/bootstrap');
  if (!boot.ok && boot.status === 401) {
    saveAuthToken('');
    currentUser = await showAuthGate({ remoteServer: remote, baseUrl });
    if (!currentUser) {
      serverEnabled = false;
      return null;
    }
    const retryBoot = await jsonReq('api/state/bootstrap');
    if (retryBoot.ok && retryBoot.data?.user) {
      currentUser = retryBoot.data.user;
      const restored = hydrateLocalFromBootstrap(retryBoot.data);
      globalThis.__trSyncWrite = (fullKey, val) => queueKeyChange(fullKey, val);
      attachQuitFlushListeners();
      if (restored) flushBackendSync();
      return currentUser;
    }
  }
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

/** Opens login/connect modal on demand (from Profile menu, Settings, or Data sources). */
export async function openLoginModal() {
  try { sessionStorage.removeItem(SKIP_AUTH_KEY); } catch {}
  const mode = await reprobeDataMode();
  const remote = isRemoteServer() || (typeof location !== 'undefined' && !['localhost', '127.0.0.1', '::1'].includes(location.hostname));
  const user = await showAuthGate({
    remoteServer: remote,
    baseUrl: effectiveApiBase(),
    serverOffline: mode !== 'server',
  });
  if (!user) return null;
  currentUser = user;
  serverEnabled = true;
  const boot = await jsonReq('api/state/bootstrap');
  if (boot.ok && boot.data?.user) {
    hydrateLocalFromBootstrap(boot.data);
  }
  location.reload();
  return user;
}

export function exportWorkspaceSnapshot() {
  return {
    version: 2,
    exportedAt: Date.now(),
    ...collectLocalSeed(),
  };
}

/**
 * Merges or imports an exported workspace JSON (v1 or v2) into localStorage and queues SQLite sync.
 * Returns counts of merged items.
 */
export async function importWorkspaceSnapshot(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid workspace JSON file.');
  const putAndSync = (fullKey, val) => {
    const str = fullKey === 'tradereplay.chartMode' && typeof val === 'string' ? val : JSON.stringify(val);
    localStorage.setItem(fullKey, str);
    queueKeyChange(fullKey, val);
  };
  const mergeList = (key, incoming) => {
    if (!Array.isArray(incoming)) return 0;
    let cur = [];
    try { cur = JSON.parse(localStorage.getItem(`tradereplay.${key}`) || '[]'); } catch {}
    if (!Array.isArray(cur)) cur = [];
    const byId = new Map(cur.filter((x) => x && x.id != null).map((x) => [String(x.id), x]));
    let added = 0;
    for (const item of incoming) {
      if (!item || typeof item !== 'object') continue;
      const id = item.id != null ? String(item.id) : null;
      if (id && byId.has(id)) {
        const old = byId.get(id);
        const newer = (Number(item.updatedAt) || 0) >= (Number(old.updatedAt) || 0);
        if (newer) byId.set(id, { ...old, ...item });
      } else {
        const keyId = id || `${key[0]}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        byId.set(keyId, { ...item, id: keyId });
        added += 1;
      }
    }
    const merged = [...byId.values()];
    putAndSync(`tradereplay.${key}`, merged);
    return added || incoming.length;
  };

  const counts = {
    sessions: mergeList('sessions', raw.sessions),
    strategies: mergeList('strategies', raw.strategies),
    journal: mergeList('journal', raw.journal),
  };

  if (raw.paper && typeof raw.paper === 'object') {
    if (raw.paper.live && typeof raw.paper.live === 'object') {
      putAndSync('tradereplay.paper', raw.paper.live);
    }
    for (const [scope, st] of Object.entries(raw.paper)) {
      if (scope.startsWith('replay:') && st && typeof st === 'object') {
        putAndSync(`tradereplay.replayPaper_${scope.slice(7)}`, st);
      }
    }
  }
  if (raw.kv && typeof raw.kv === 'object') {
    for (const [k, v] of Object.entries(raw.kv)) {
      const fullKey = `tradereplay.${k}`;
      if (!isLocalOnlyKey(fullKey)) putAndSync(fullKey, v);
    }
  }
  if (serverEnabled && currentUser) await flushBackendSync({ beacon: false });
  return counts;
}

export async function logoutAccount() {
  const uid = currentUser?.id;
  await flushBackendSync({ beacon: false, quit: true });
  globalThis.__trLoggingOut = true;
  clearTimeout(syncTimer);
  clearPendingState();
  if (serverEnabled) {
    try { await jsonReq('api/auth/logout', { method: 'POST', body: {} }); } catch {}
  }
  try { sessionStorage.removeItem(SKIP_AUTH_KEY); } catch {}
  saveAuthToken('');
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
