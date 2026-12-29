// Frontend authentication gate, SQLite backend state hydration, incremental sync,
// server-backed trading actions, and zero-loss fast-quit sendBeacon/keepalive flushing.

import { apiUrl, dataMode, effectiveApiBase, isRemoteServer, reprobeDataMode, settings } from './env.js';
import { applyStorageChanges } from './workspace-snapshot.js';
import { esc, runFlushHooks } from './util.js';

const AUTH_TOKEN_KEY = 'tradereplay.authToken';
const AUTH_BASE_KEY = 'tradereplay.authBase';
const SKIP_AUTH_KEY = 'tradereplay.skipAuth';
const LOCAL_PROFILE_KEY = 'tradereplay.profile';
const LOCAL_ONLY_KEYS = new Set([
  'tradereplay.apiBase', 'tradereplay.lang', 'tradereplay.activeUser', 'tradereplay.hadAccount',
  AUTH_TOKEN_KEY, AUTH_BASE_KEY, LOCAL_PROFILE_KEY,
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
    if (token && isRemoteServer()) {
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
let retryMs = 0;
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
  // Browsers bound all in-flight keepalive bodies to about 64 KiB combined.
  // The durable unsynced ledger remains until a regular request is confirmed.
  const smallExit = quit && new Blob([json]).size <= 60 * 1024;
  clearPendingState();

  if (beacon && smallExit && !isRemoteServer() && typeof navigator?.sendBeacon === 'function') {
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
        keepalive: smallExit,
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: json,
      });
      if (res.ok) {
        retryMs = 0;
        clearConfirmedUnsynced(sentKvGens, sentStructGens, reqUserId);
        return true;
      }
      if (currentUser?.id !== reqUserId) return false;
      retryMs = Math.min(30000, retryMs ? retryMs * 2 : 1000);
      restoreFailedSync(payload);
      return false;
    } catch {
      if (currentUser?.id !== reqUserId) return false;
      retryMs = Math.min(30000, retryMs ? retryMs * 2 : 1000);
      restoreFailedSync(payload);
      return false;
    } finally {
      inflight = null;
      if (resyncPending || dirtyKv.size || deletedKv.size || Object.keys(dirtyStructured).length) {
        resyncPending = false;
        clearTimeout(syncTimer);
        syncTimer = setTimeout(() => { flushBackendSync(); }, retryMs || 35);
      }
    }
  })();
  inflight = run;
  return run;
}

function showAuthGate({ remoteServer = false, baseUrl = '', serverOffline = false, initialMode = 'login' } = {}) {
  return new Promise((resolve) => {
    document.querySelector('#auth-overlay')?.remove();
    const wrap = document.createElement('section');
    wrap.id = 'auth-overlay';
    wrap.className = 'auth-overlay';
    wrap.setAttribute('aria-label', 'Sign in to Backframe');
    let mode = initialMode === 'signup' ? 'signup' : 'login';
    let offline = Boolean(serverOffline);
    let activeBase = baseUrl || settings.apiBase.trim() || 'http://127.0.0.1:5173';
    const guestDataPresent = hasGuestData();
    let videoCtrl = null;
    let closed = false;

    const closeModal = (result = null) => {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onEsc);
      try {
        videoCtrl?.pause?.();
        if (videoCtrl) { videoCtrl.removeAttribute('src'); videoCtrl.load?.(); }
      } catch {}
      videoCtrl = null;
      wrap.remove();
      resolve(result);
    };

    const onEsc = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeModal(null);
      }
    };
    document.addEventListener('keydown', onEsc);
    wrap.addEventListener('mousedown', (e) => {
      if (e.target === wrap) closeModal(null);
    });

    const mountVideoPanel = () => {
      try { videoCtrl?.pause?.(); } catch {}
      const video = wrap.querySelector('.auth-video-el');
      if (!video) return;
      videoCtrl = video;
      video.muted = true;
      const playPromise = video.play?.();
      if (playPromise && typeof playPromise.catch === 'function') playPromise.catch(() => {});
      const toggleBtn = wrap.querySelector('.auth-video-toggle');
      const syncLabel = () => { if (toggleBtn) toggleBtn.textContent = video.paused ? 'Play' : 'Pause'; };
      video.addEventListener('play', syncLabel);
      video.addEventListener('pause', syncLabel);
      toggleBtn?.addEventListener('click', () => {
        if (video.paused) {
          const p = video.play?.();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } else {
          video.pause();
        }
        syncLabel();
      });
    };

    const render = (errMsg = '') => {
      const isSignup = mode === 'signup';
      const mediaTitle = isSignup ? 'Build your trading edge' : 'Welcome back, trader';
      const mediaSub = isSignup
        ? 'Create your profile to save sessions, replay charts, analytics, and journal entries across every visit.'
        : 'Sign in to access your synced backtesting sessions, drawings, performance metrics, and trade journal.';
      const badgeText = isSignup ? 'NEW PROFILE' : 'SECURE SIGN IN';

      if (offline) {
        wrap.innerHTML = `
          <div class="auth-card auth-split-card" role="dialog" aria-modal="true" aria-labelledby="auth-title">
            <button type="button" class="auth-close-x" data-auth-close aria-label="Close">×</button>
            <div class="auth-media">
              <video class="auth-video-el" src="assets/videos/auth-bg.mp4" autoplay muted loop playsinline preload="auto" aria-hidden="true"></video>
              <div class="auth-media-scrim" aria-hidden="true"></div>
              <div class="auth-media-top">
                <span class="auth-live-badge"><span class="auth-live-dot"></span><span>${badgeText}</span></span>
                <button type="button" class="auth-video-toggle">Pause</button>
              </div>
              <div class="auth-media-copy">
                <h3>Connect your Backframe server</h3>
                <p>Enter your server URL to sign in and sync your charts, sessions, drawings, and trades.</p>
              </div>
            </div>
            <div class="auth-pane">
              <div class="auth-brand">
                <img src="logo-mark.svg" alt="" class="auth-logo" width="34" height="34">
                <span id="auth-title" class="auth-title-text">Backframe</span>
              </div>
              <p class="auth-sub">To log in and sync your workspace, enter your Backframe server URL below or stay in on-device mode.</p>
              <form class="auth-form auth-connect-form" novalidate>
                <label class="auth-field">
                  <span>Local / Remote Server URL</span>
                  <input name="serverUrl" type="url" required value="${esc(activeBase)}" placeholder="http://127.0.0.1:5173">
                </label>
                <p class="auth-error" role="alert" ${errMsg ? '' : 'hidden'}>${esc(errMsg)}</p>
                <button type="submit" class="auth-submit">Connect &amp; Log in</button>
                <button type="button" class="auth-skip-btn" data-auth-skip>Stay in offline browser mode</button>
              </form>
              <div class="auth-foot">When running offline without a server, your data saves to this device.</div>
            </div>
          </div>`;

        mountVideoPanel();
        wrap.querySelector('[data-auth-close]')?.addEventListener('click', () => closeModal(null));
        const cForm = wrap.querySelector('.auth-connect-form');
        const cErr = wrap.querySelector('.auth-error');
        const cBtn = wrap.querySelector('.auth-submit');
        wrap.querySelector('[data-auth-skip]')?.addEventListener('click', () => {
          try { sessionStorage.setItem(SKIP_AUTH_KEY, '1'); } catch {}
          closeModal(null);
        });
        cForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          cErr.hidden = true;
          const nextUrl = cForm.elements.serverUrl.value.trim().replace(/\/+$/, '');
          if (nextUrl) {
            let parsedUrl = null;
            try { parsedUrl = new URL(nextUrl); } catch {}
            if (!parsedUrl || !['http:', 'https:'].includes(parsedUrl.protocol)) {
              cErr.textContent = 'Server URL must start with http:// or https://.';
              cErr.hidden = false;
              return;
            }
          }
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
                closeModal(me.data.user);
                return;
              }
            } catch {}
            render('');
          } else {
            cErr.textContent = `Could not reach Backframe server at ${activeBase}. Verify the Server URL.`;
            cErr.hidden = false;
            cBtn.disabled = false;
            cBtn.textContent = 'Connect & Log in';
          }
        });
        return;
      }

      wrap.innerHTML = `
        <div class="auth-card auth-split-card" role="dialog" aria-modal="true" aria-labelledby="auth-title">
          <button type="button" class="auth-close-x" data-auth-close aria-label="Close">×</button>
          <div class="auth-media">
            <video class="auth-video-el" src="assets/videos/auth-bg.mp4" autoplay muted loop playsinline preload="auto" aria-hidden="true"></video>
            <div class="auth-media-scrim" aria-hidden="true"></div>
            <div class="auth-media-top">
              <span class="auth-live-badge"><span class="auth-live-dot ${isSignup ? 'signup' : ''}"></span><span>${badgeText}</span></span>
              <button type="button" class="auth-video-toggle">Pause</button>
            </div>
            <div class="auth-media-copy">
              <h3>${mediaTitle}</h3>
              <p>${mediaSub}</p>
            </div>
          </div>
          <div class="auth-pane">
            <div class="auth-brand">
              <img src="logo-mark.svg" alt="" class="auth-logo" width="34" height="34">
              <span id="auth-title" class="auth-title-text">Backframe</span>
            </div>
            ${remoteServer ? `<div class="auth-server-pill">Server connected: <b>${esc(activeBase)}</b></div>` : ''}
            <p class="auth-sub">${isSignup ? 'Create your account to save all charts, sessions, profile &amp; trades.' : 'Log in to access your saved charts, drawings, sessions and trades.'}</p>
            <div class="auth-tabs" role="tablist">
              <button type="button" data-auth-tab="login" class="${!isSignup ? 'on' : ''}">Log in</button>
              <button type="button" data-auth-tab="signup" class="${isSignup ? 'on' : ''}">Create account</button>
            </div>
            <form class="auth-form" novalidate>
              <label class="auth-field">
                <span>${!isSignup ? 'Username or email' : 'Username'}</span>
                <input name="username" type="text" autocomplete="username" required placeholder="${!isSignup ? 'trader1 or you@mail.com' : 'trader1'}">
              </label>
              <label class="auth-field" ${!isSignup ? 'hidden' : ''}>
                <span>Email (optional)</span>
                <input name="email" type="email" autocomplete="email" placeholder="you@example.com">
              </label>
              <label class="auth-field" ${!isSignup ? 'hidden' : ''}>
                <span>Nickname (optional)</span>
                <input name="displayName" type="text" autocomplete="name" placeholder="Trader Nickname">
              </label>
              <label class="auth-field">
                <span>Password</span>
                <div class="auth-pw-wrap">
                  <input name="password" type="password" autocomplete="${!isSignup ? 'current-password' : 'new-password'}" required placeholder="${!isSignup ? 'Enter password' : 'At least 6 characters'}">
                  <button type="button" class="auth-pw-toggle" data-pw-toggle>Show</button>
                </div>
              </label>
              ${!isSignup && guestDataPresent ? `<label class="auth-merge-chk"><input type="checkbox" name="mergeGuest" checked><span>Keep &amp; merge this browser's existing sessions, trades &amp; drawings into account</span></label>` : ''}
              <p class="auth-error" role="alert" ${errMsg ? '' : 'hidden'}>${esc(errMsg)}</p>
              <button type="submit" class="auth-submit">${!isSignup ? 'Log in' : 'Create account'}</button>
              <button type="button" class="auth-skip-btn" data-auth-skip>Continue without signing in</button>
            </form>
            <div class="auth-foot">Your charts, drawings, and account settings sync automatically.</div>
          </div>
        </div>`;

      mountVideoPanel();
      const form = wrap.querySelector('.auth-form');
      const userInp = form.elements.username;
      const errEl = wrap.querySelector('.auth-error');
      const submitBtn = wrap.querySelector('.auth-submit');

      wrap.querySelector('[data-auth-close]')?.addEventListener('click', () => closeModal(null));
      wrap.querySelectorAll('[data-auth-tab]').forEach((b) => {
        b.addEventListener('click', () => {
          mode = b.dataset.authTab === 'signup' ? 'signup' : 'login';
          render('');
        });
      });
      wrap.querySelector('[data-auth-skip]')?.addEventListener('click', () => {
        try { sessionStorage.setItem(SKIP_AUTH_KEY, '1'); } catch {}
        closeModal(null);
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
          if (res.data?.user) {
            saveLocalProfilePrefs({
              displayName: res.data.user.displayName,
              avatarUrl: res.data.user.avatarUrl || null,
              timezone: res.data.user.timezone || 'UTC',
            });
          }
          closeModal(res.data.user);
        } catch {
          errEl.textContent = 'Could not reach the Backframe server.';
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

export async function bootstrapBackend({ onNeedAuth } = {}) {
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
    if (skipped) {
      serverEnabled = false;
      return null;
    }
    // Dismiss the boot splash before displaying the login/signup gate (loader z-index is higher than auth overlay).
    try { onNeedAuth?.(); } catch {}
    let hadAccount = false;
    try { hadAccount = Boolean(localStorage.getItem('tradereplay.hadAccount')); } catch {}
    const user = await showAuthGate({
      remoteServer: remote,
      baseUrl,
      serverOffline: false,
      initialMode: hadAccount ? 'login' : 'signup',
    });
    if (!user) {
      try { sessionStorage.setItem(SKIP_AUTH_KEY, '1'); } catch {}
      serverEnabled = false;
      return null;
    }
    currentUser = user;
    serverEnabled = true;
  } else {
    currentUser = me.data.user;
  }

  const boot = await jsonReq('api/state/bootstrap');
  if (!boot.ok && boot.status === 401) {
    saveAuthToken('');
    currentUser = null;
    serverEnabled = false;
    return null;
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

export function getLocalProfilePrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(LOCAL_PROFILE_KEY) || '{}');
    return {
      displayName: typeof raw?.displayName === 'string' ? raw.displayName : '',
      avatarUrl: typeof raw?.avatarUrl === 'string' && /^data:image\/(png|jpeg|webp);base64,/.test(raw.avatarUrl) ? raw.avatarUrl : null,
      timezone: typeof raw?.timezone === 'string' && raw.timezone ? raw.timezone : 'UTC',
    };
  } catch {
    return { displayName: '', avatarUrl: null, timezone: 'UTC' };
  }
}

export function saveLocalProfilePrefs(patch = {}) {
  const cur = getLocalProfilePrefs();
  const next = { ...cur, ...patch };
  try { localStorage.setItem(LOCAL_PROFILE_KEY, JSON.stringify(next)); } catch {}
  return next;
}

export async function updateAccountProfile(patch = {}) {
  saveLocalProfilePrefs(patch);
  if (isBackendActive()) {
    const res = await jsonReq('api/auth/profile', { method: 'POST', body: patch });
    if (!res.ok) throw new Error(res.data?.error || 'Could not update profile.');
    if (res.data?.user) {
      currentUser = res.data.user;
      saveLocalProfilePrefs({
        displayName: res.data.user.displayName,
        avatarUrl: res.data.user.avatarUrl || null,
        timezone: res.data.user.timezone || 'UTC',
      });
    }
    return currentUser;
  }
  return getLocalProfilePrefs();
}

export async function changeAccountPassword({ oldPassword, newPassword, confirmPassword }) {
  if (!isBackendActive()) throw new Error('Please log in to change your account password.');
  const res = await jsonReq('api/auth/password', {
    method: 'POST',
    body: { oldPassword, newPassword, confirmPassword },
  });
  if (!res.ok) throw new Error(res.data?.error || 'Could not change password.');
  if (res.data?.token) saveAuthToken(res.data.token);
  return true;
}

export async function scheduleAccountDeletion({ password }) {
  if (!isBackendActive()) throw new Error('Please log in to delete your account.');
  const res = await jsonReq('api/auth/delete', { method: 'POST', body: { password } });
  if (!res.ok) throw new Error(res.data?.error || 'Could not schedule account deletion.');
  if (res.data?.user) currentUser = res.data.user;
  return res.data;
}

export async function cancelAccountDeletion() {
  if (!isBackendActive()) throw new Error('Please log in first.');
  const res = await jsonReq('api/auth/cancel-delete', { method: 'POST', body: {} });
  if (!res.ok) throw new Error(res.data?.error || 'Could not cancel deletion.');
  if (res.data?.user) currentUser = res.data.user;
  return res.data;
}

export async function resetAccountWorkspace({ keepIndicators = false } = {}) {
  if (isBackendActive()) {
    const res = await jsonReq('api/auth/reset', { method: 'POST', body: { keepIndicators } });
    if (!res.ok) throw new Error(res.data?.error || 'Could not reset account.');
  }
  clearTimeout(syncTimer);
  clearPendingState();
  const kept = {};
  if (keepIndicators) {
    for (const k of ['tradereplay.scripts', 'tradereplay.indicators']) {
      const v = localStorage.getItem(k);
      if (v != null) kept[k] = v;
    }
  }
  const themeVal = localStorage.getItem('tradereplay.theme');
  clearAccountStorage();
  if (themeVal != null) localStorage.setItem('tradereplay.theme', themeVal);
  for (const [k, v] of Object.entries(kept)) localStorage.setItem(k, v);
  if (currentUser?.id) {
    const uk = unsyncedKey(currentUser.id);
    if (uk) localStorage.removeItem(uk);
  }
  return true;
}

/** Opens login/signup/connect modal on demand (from Dashboard topbar, Profile menu, or Settings). */
export async function openLoginModal(initialMode = 'login') {
  try { sessionStorage.removeItem(SKIP_AUTH_KEY); } catch {}
  const mode = await reprobeDataMode();
  const remote = isRemoteServer() || (typeof location !== 'undefined' && !['localhost', '127.0.0.1', '::1'].includes(location.hostname));
  const user = await showAuthGate({
    remoteServer: remote,
    baseUrl: effectiveApiBase(),
    serverOffline: mode !== 'server',
    initialMode,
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
  const staged = new Map();
  const putAndSync = (fullKey, val) => {
    const str = fullKey === 'tradereplay.chartMode' && typeof val === 'string' ? val : JSON.stringify(val);
    staged.set(fullKey, { str, val });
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
        if (newer) {
          const merged = { ...old, ...item };
          if (JSON.stringify(old) !== JSON.stringify(merged)) {
            byId.set(id, merged);
            added++;
          }
        }
      } else {
        const keyId = id || `${key[0]}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        byId.set(keyId, { ...item, id: keyId });
        added += 1;
      }
    }
    const merged = [...byId.values()];
    if (added) putAndSync(`tradereplay.${key}`, merged);
    return added;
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
  applyStorageChanges(localStorage, [...staged].map(([key, { str }]) => [key, str]));
  for (const [key, { val }] of staged) queueKeyChange(key, val);
  if (serverEnabled && currentUser && !await flushBackendSync({ beacon: false })) {
    throw new Error('Imported locally. Server sync is pending; keep the backup.');
  }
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
    const res = await jsonReq(`api/trading/${action}`, { method: 'POST', body });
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
